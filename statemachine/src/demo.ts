import type { EventResult, MachineApi, ProcessSnapshot, Transition } from './api.js';

export const FIRST_SCHEMA = `1:login:2
2:show:2
2:logout:1`;

export const SECOND_SCHEMA = `1:login:3
2:show:3
2:logout:1
3:show:3
3:input:2
3:logout:1`;

// State (Состояние). Состояние решает, как обработать событие.
// Поведение задаётся таблицей переходов из файла.
class State {
  readonly id: string;
  private readonly targets = new Map<string, State>();

  constructor(id: string) {
    this.id = id;
  }

  addTransition(event: string, target: State): boolean {
    if (this.targets.has(event)) return false;
    this.targets.set(event, target);
    return true;
  }

  next(event: string): State | undefined {
    return this.targets.get(event);
  }

  transitions(): Transition[] {
    return Array.from(this.targets, ([event, target]) => ({ event, target: target.id }));
  }
}

// Загрузчик схемы. Собирает Map состояний по ID и заполняет Map переходов
// внутри каждого State. Первый источник становится начальным состоянием.
function parseSchema(source: string): State {
  const states = new Map<string, State>();
  const stateById = (id: string): State => {
    let state = states.get(id);
    if (!state) {
      state = new State(id);
      states.set(id, state);
    }
    return state;
  };

  let initial: State | undefined;
  for (const [index, rawLine] of source.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line) continue;

    const fields = line.split(':').map(field => field.trim());
    const [from, event, to] = fields;
    if (fields.length !== 3 || !from || !event || !to) {
      throw new Error('Строка ' + (index + 1) + '. Ожидается источник:событие:таргет.');
    }

    const state = stateById(from);
    if (!state.addTransition(event, stateById(to))) {
      throw new Error('Строка ' + (index + 1) + '. Событие уже задано для этого состояния.');
    }
    initial ??= state;
  }

  if (!initial) throw new Error('Файл схемы пуст.');
  return initial;
}

// Процесс хранит своё состояние и версию. Граф можно безопасно разделять
// между процессами, поскольку после разбора файла переходы не меняются.
class DemoProcess {
  private readonly id: string;
  private readonly schemaVersion: number;
  private state: State;

  constructor(id: string, schemaVersion: number, initial: State) {
    this.id = id;
    this.schemaVersion = schemaVersion;
    this.state = initial;
  }

  // Проверка события происходит в текущем State. Если найден таргет,
  // меняется только состояние этого процесса, а граф схемы остаётся общим.
  work(event: string): EventResult {
    const target = this.state.next(event);
    if (target) this.state = target;
    return { accepted: target !== undefined, process: this.snapshot() };
  }

  // Снимок передаёт интерфейсу только данные, нужные для отрисовки.
  snapshot(): ProcessSnapshot {
    return {
      id: this.id,
      schemaVersion: this.schemaVersion,
      stateId: this.state.id,
      transitions: this.state.transitions()
    };
  }
}

// Исполнитель одной версии схемы. Он владеет созданными им процессами.
// Два экземпляра этого класса могут одновременно работать по разным графам.
class SchemaExecutor {
  readonly version: number;
  private readonly initial: State;
  private readonly processes = new Map<string, DemoProcess>();

  constructor(version: number, source: string) {
    this.version = version;
    this.initial = parseSchema(source);
  }

  start(id: string): ProcessSnapshot {
    const process = new DemoProcess(id, this.version, this.initial);
    this.processes.set(id, process);
    return process.snapshot();
  }

  work(processId: string, event: string): EventResult {
    const process = this.processes.get(processId);
    if (!process) throw new Error('Процесс не найден.');
    return process.work(event);
  }
}

// Strangler Fig (Душитель). Этот фасад стоит между интерфейсом и
// исполнителями версий схемы. Он переводит новые процессы на новую версию
// сразу после загрузки, а существующие обслуживает прежний исполнитель.
export class DemoMachineApi implements MachineApi {
  private activeExecutor = new SchemaExecutor(1, FIRST_SCHEMA);

  // Ключ — ID процесса, значение — исполнитель, который его создал.
  // Ссылки удерживают старых исполнителей, пока их процессы доступны в демо.
  private readonly routes = new Map<string, SchemaExecutor>();

  async start(): Promise<ProcessSnapshot> {
    // Маршрут создания всегда ведёт к активной версии.
    const id = String(this.routes.size + 1);
    const executor = this.activeExecutor;
    const process = executor.start(id);
    this.routes.set(id, executor);
    return process;
  }

  async sendEvent(processId: string, event: string): Promise<EventResult> {
    // Маршрут события определяется по ID процесса, даже после загрузки схемы.
    const executor = this.routes.get(processId);
    if (!executor) throw new Error('Процесс не найден.');
    return executor.work(processId, event);
  }

  async reloadSchema(source: string): Promise<{ schemaVersion: number }> {
    // Сначала строим и проверяем новый граф. Если разбор выбросит ошибку,
    // присваивание ниже не выполнится. Таблица маршрутов уже созданных
    // процессов при загрузке новой версии не меняется.
    const next = new SchemaExecutor(this.activeExecutor.version + 1, source);
    this.activeExecutor = next;
    return { schemaVersion: next.version };
  }
}

export interface Transition {
  readonly event: string;
  readonly target: string;
}

export interface MachineState {
  readonly id: string;
  readonly label: string;
  readonly transitions: readonly Transition[];
}

export interface MachineSchema {
  readonly id: string;
  readonly title: string;
  readonly initial: string;
  readonly states: readonly MachineState[];
}

export interface SchemaRevision {
  readonly id: string;
  readonly number: number;
  readonly schema: MachineSchema;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(path: string, message: string): never {
  throw new Error(`${path} — ${message}`);
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(path, 'ожидается объект');
  }
  return value as Record<string, unknown>;
}

function name(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value || value !== value.trim()) {
    fail(path, 'ожидается непустая строка без пробелов по краям');
  }
  return value;
}

// Типы TypeScript исчезают при сборке. Здесь проверяем данные, которые пришли из файла или хранилища.
export function validateSchema(input: unknown): MachineSchema {
  const schema = object(input, 'Схема');
  const id = name(schema.id, 'id');
  const title = name(schema.title, 'title');
  const initial = name(schema.initial, 'initial');
  if (!Array.isArray(schema.states) || schema.states.length === 0) {
    fail('states', 'ожидается непустой массив состояний');
  }

  const stateIds = new Set<string>();
  const states = schema.states.map((value: unknown, index): MachineState => {
    const path = `states[${index}]`;
    const state = object(value, path);
    const stateId = name(state.id, `${path}.id`);
    const label = name(state.label, `${path}.label`);
    if (stateIds.has(stateId)) fail(`${path}.id`, `повтор состояния «${stateId}»`);
    stateIds.add(stateId);
    if (!Array.isArray(state.transitions)) fail(`${path}.transitions`, 'ожидается массив');

    const events = new Set<string>();
    const transitions = state.transitions.map((entry: unknown, position): Transition => {
      const transitionPath = `${path}.transitions[${position}]`;
      const transition = object(entry, transitionPath);
      const event = name(transition.event, `${transitionPath}.event`);
      const target = name(transition.target, `${transitionPath}.target`);
      if (events.has(event)) fail(`${transitionPath}.event`, `повтор события «${event}»`);
      events.add(event);
      return Object.freeze({ event, target });
    });

    return Object.freeze({ id: stateId, label, transitions: Object.freeze(transitions) });
  });

  // После первого прохода известны все ID, включая цели, объявленные ниже по файлу.
  if (!stateIds.has(initial)) fail('initial', `состояние «${initial}» отсутствует`);
  for (const [index, state] of states.entries()) {
    for (const [position, transition] of state.transitions.entries()) {
      if (!stateIds.has(transition.target)) {
        fail(`states[${index}].transitions[${position}].target`,
          `состояние «${transition.target}» отсутствует`);
      }
    }
  }

  return Object.freeze({ id, title, initial, states: Object.freeze(states) });
}

export function parseSchema(text: string): MachineSchema {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`Некорректный JSON. ${errorMessage(error)}`, { cause: error });
  }
  return validateSchema(data);
}

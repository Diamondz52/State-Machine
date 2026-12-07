import { StateGraph } from './graph.js';
import type { MachineGateway, SessionSnapshot } from './gateway.js';
import { HttpMachineGateway, MachineApiError } from './http-gateway.js';
import { LocalGateway } from './local-gateway.js';
import { REVISION_KEY, RevisionRepository } from './revisions.js';
import type { EventResult } from './machine.js';
import { errorMessage, parseSchema, validateSchema } from './schema.js';
import type { MachineSchema, MachineState, SchemaRevision } from './schema.js';

// Проверяем соответствие HTML и кода при запуске, в том числе типы полей формы.
function byId(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Элемент #${id} отсутствует.`);
  return element;
}

function control<T extends HTMLElement>(id: string, type: new () => T): T {
  const element = byId(id);
  if (!(element instanceof type)) throw new Error(`Элемент #${id} имеет неверный тип.`);
  return element;
}

const controls = {
  clients: byId('clients-list'),
  newClient: control('new-client', HTMLButtonElement),
  reloadClient: control('reload-client', HTMLButtonElement),
  sendEvent: control('send-event', HTMLButtonElement),
  fillPayload: control('fill-payload', HTMLButtonElement),
  eventForm: control('event-form', HTMLFormElement),
  eventName: control('event-name', HTMLInputElement),
  eventPayload: control('event-payload', HTMLTextAreaElement),
  result: byId('event-result'),
  schemaFile: control('schema-file', HTMLInputElement),
  schemaText: control('schema-text', HTMLTextAreaElement),
  schemaResult: byId('schema-result'),
  publish: control('publish-schema', HTMLButtonElement),
  validateSchema: control('validate-schema', HTMLButtonElement),
  loadExample: control('load-example', HTMLButtonElement),
  system: byId('system-message'),
};
const sections = { runner: byId('runner-view'), admin: byId('admin-view') };
const navButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];
const clock = new Intl.DateTimeFormat('ru-RU', { timeStyle: 'medium' });
const graph = new StateGraph(byId('graph-scroll'), byId('graph'), control('graph-edges', HTMLCanvasElement), byId('graph-nodes'));

const statusLabels: Record<EventResult['status'], string> = {
  accepted: 'Принято',
  illegal: 'Illegal',
  'invalid-payload': 'Invalid payload',
};

type View = keyof typeof sections;
type NoticeType = '' | 'error' | 'success';
interface ViewClient {
  readonly number: number;
  session: SessionSnapshot;
  needsSync: boolean;
}

const clients: ViewClient[] = [];
// Observer: публикация активной версии уведомляет карточку схемы и подсказку клиента.
const revisionUpdates = new EventTarget();
let gateway: MachineGateway;
let active: SchemaRevision;
let selected: ViewClient;
let activeRead = 0;
let runnerBusy = false;

function notice(element: HTMLElement, type: NoticeType = '', message = ''): void {
  element.classList.remove('notice-error', 'notice-success');
  if (type) element.classList.add(`notice-${type}`);
  element.textContent = message;
  element.hidden = !message;
}

const versionLabel = (revision: SchemaRevision) => `v${revision.number}`;
const clientLabel = (client: ViewClient) => `Клиент ${String(client.number).padStart(2, '0')}`;

function currentState(session: SessionSnapshot): MachineState {
  const state = session.revision.schema.states.find(candidate => candidate.id === session.stateId);
  if (!state) throw new Error('Текущее состояние отсутствует в схеме клиента.');
  return state;
}

// Вставляем пользовательский текст как текст, чтобы он не превращался в HTML.
function makeElement<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  className?: string,
  content?: string,
): HTMLElementTagNameMap[Tag] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}

function openView(nextView: View): void {
  for (const [key, section] of Object.entries(sections)) section.hidden = key !== nextView;
  for (const button of navButtons) {
    if (button.dataset.view === nextView) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  if (nextView === 'runner') graph.render(selected.session.revision.schema, currentState(selected.session));
}

function renderClients(): void {
  controls.clients.replaceChildren(...clients.map(client => {
    const button = makeElement('button', 'client-button');
    button.type = 'button';
    button.disabled = runnerBusy;
    button.setAttribute('aria-pressed', client === selected ? 'true' : 'false');
    button.append(
      makeElement('span', 'client-name', clientLabel(client)),
      makeElement('span', 'client-version', versionLabel(client.session.revision)),
    );
    button.addEventListener('click', () => {
      if (selected !== client) {
        selectClient(client);
        controls.clients.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      }
      openView('runner');
    });
    return button;
  }));
}

function renderActive(): void {
  const revision = active;
  const { schema } = revision;
  const version = versionLabel(revision);
  byId('active-version').textContent = version;
  byId('admin-version').textContent = version;
  byId('published-title').textContent = schema.title;
  byId('published-id').textContent = schema.id;
  byId('published-initial').textContent = schema.initial;
  byId('published-count').textContent = String(schema.states.length);
}

function renderSessionUpdate(): void {
  const prompt = byId('session-update');
  prompt.hidden = selected.session.revision.id === active.id;
  prompt.textContent = `Доступна ${versionLabel(active)}. Примените её кнопкой перезагрузки.`;
}

function setActive(revision: SchemaRevision): void {
  if (gateway instanceof HttpMachineGateway && revision.number < active.number) return;
  activeRead++;
  if (active.id === revision.id) return;
  active = revision;
  revisionUpdates.dispatchEvent(new Event('change'));
}

// Поздний ответ старого запроса не должен затереть результат публикации или более свежего чтения.
async function synchronize(reportErrors = false): Promise<void> {
  const read = ++activeRead;
  try {
    const revision = await gateway.readActive();
    if (read !== activeRead) return;
    setActive(revision);
    if (gateway instanceof HttpMachineGateway) connectionStatus('ready');
    if (reportErrors) notice(controls.system);
  } catch (error) {
    if (gateway instanceof HttpMachineGateway && read === activeRead) connectionStatus('error', 'Нет связи с API');
    if (reportErrors && read === activeRead) notice(controls.system, 'error', errorMessage(error));
  }
}

function renderHistory(entries: readonly EventResult[]): void {
  const history = [...entries].reverse();
  byId('history-count').textContent = String(history.length);
  byId('history-empty').hidden = history.length > 0;
  byId('history-scroll').hidden = history.length === 0;
  const rows = document.createDocumentFragment();
  for (const entry of history) {
    const row = makeElement('tr');
    const values = [
      clock.format(new Date(entry.at)),
      entry.event || 'Без имени',
      entry.status === 'accepted' ? `${entry.from} → ${entry.to}` : entry.from,
      entry.rawPayload || '—',
      statusLabels[entry.status],
    ];
    for (const [index, value] of values.entries()) {
      const cell = makeElement('td');
      cell.append(index === 0
        ? value
        : index === 4
          ? makeElement('span', `result-chip ${entry.status}`, value)
          : makeElement('code', index === 3 ? 'history-payload' : '', value));
      row.append(cell);
    }
    rows.append(row);
  }
  byId('history-rows').replaceChildren(rows);
}

function renderMachine(): void {
  const { session } = selected;
  const { schema } = session.revision;
  const current = currentState(session);
  const available = current.transitions;
  byId('session-name').textContent = clientLabel(selected);
  byId('session-version').textContent = versionLabel(session.revision);
  byId('map-subtitle').textContent = `${schema.title} · ${schema.id}`;
  byId('state-count').textContent = `${schema.states.length} сост.`;
  byId('current-label').textContent = current.label;
  byId('current-id').textContent = current.id;
  byId('event-count').textContent = String(available.length);
  const firstEvent = available[0];
  controls.eventName.placeholder = firstEvent ? `Например, ${firstEvent.event}` : 'Введите имя события';
  const buttons = available.map(({ event, target }) => {
    const button = makeElement('button', 'event-chip');
    const targetLabel = schema.states.find(state => state.id === target)?.label ?? target;
    button.append(makeElement('code', '', event), makeElement('small', '', targetLabel));
    button.setAttribute('aria-label', event);
    button.type = 'button';
    button.disabled = runnerBusy;
    button.title = `${event} → ${target}`;
    button.addEventListener('click', () => {
      controls.eventName.value = event;
      renderEventPreview();
      controls.eventName.focus();
    });
    return button;
  });
  const empty = makeElement('span', 'muted', 'Исходящих событий нет. Можно перезапустить клиента кнопкой «Перезагрузить схему».');
  byId('available-events').replaceChildren(...(buttons.length ? buttons : [empty]));
  graph.render(schema, current);
  renderHistory(session.history);
  renderEventPreview();
}

// Подсказка объясняет ожидаемый результат. Финальное решение принимает исполнитель или API.
function renderEventPreview(): void {
  const event = controls.eventName.value.trim();
  const current = currentState(selected.session);
  const transition = current.transitions.find(candidate => candidate.event === event);
  const preview = byId('event-preview');
  const payload = controls.eventPayload.value.trim();
  let validPayload = true;
  try {
    if (payload) JSON.parse(payload);
  } catch {
    validPayload = false;
  }
  controls.eventName.setAttribute('aria-invalid', String(Boolean(event) && !transition));
  controls.eventPayload.setAttribute('aria-invalid', String(!validPayload));
  byId('payload-help').textContent = validPayload
    ? 'Payload в JSON. Можно оставить пустым.'
    : 'В JSON ошибка. Проверьте кавычки и скобки или очистите поле.';
  preview.dataset.status = '';
  if (!event) {
    preview.textContent = 'Выберите событие выше или введите его имя.';
  } else if (!transition) {
    preview.dataset.status = 'invalid';
    preview.textContent = `Событие «${event}» недоступно в ${current.id}. При отправке получите Illegal.`;
  } else if (!validPayload) {
    preview.dataset.status = 'invalid';
    preview.textContent = 'Исправьте данные события. Сейчас отправка вернёт Invalid payload.';
  } else {
    const target = selected.session.revision.schema.states.find(state => state.id === transition.target);
    preview.dataset.status = 'valid';
    preview.textContent = `По этой схеме переход будет в «${target?.label ?? transition.target}».`;
  }
  for (const button of byId('available-events').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.getAttribute('aria-label') === event));
  }
}

function selectClient(client: ViewClient): void {
  selected = client;
  controls.eventForm.reset();
  notice(controls.result);
  renderClients();
  renderMachine();
  renderSessionUpdate();
}

function addClient(session: SessionSnapshot): void {
  const client = { number: clients.length + 1, session, needsSync: false };
  clients.push(client);
  selectClient(client);
}

function setRunnerBusy(busy: boolean): void {
  runnerBusy = busy;
  for (const button of [controls.newClient, controls.reloadClient, controls.sendEvent, controls.fillPayload, ...navButtons,
    ...controls.clients.querySelectorAll('button'), ...byId('available-events').querySelectorAll('button')]) {
    button.disabled = busy;
  }
  controls.eventName.readOnly = busy;
  controls.eventPayload.readOnly = busy;
  controls.eventForm.setAttribute('aria-busy', String(busy));
  controls.sendEvent.textContent = busy ? 'Обрабатываем…' : 'Отправить событие';
}

async function runClientAction(action: () => Promise<void>): Promise<void> {
  if (runnerBusy) return;
  setRunnerBusy(true);
  try {
    await action();
  } finally {
    setRunnerBusy(false);
  }
}

function replaceSession(session: SessionSnapshot): void {
  selected.session = session;
  selected.needsSync = false;
  renderClients();
  renderMachine();
  renderSessionUpdate();
}

async function recoverSession(error: unknown): Promise<void> {
  const message = errorMessage(error);
  if (!(error instanceof MachineApiError) || !error.uncertain) {
    notice(controls.result, 'error', message);
    return;
  }

  // При обрыве запрос мог выполниться. Уточняем состояние чтением, без повторной отправки.
  selected.needsSync = true;
  try {
    replaceSession(await gateway.readSession(selected.session.id));
    notice(controls.result, 'error', `${message} Состояние уточнено. Проверьте журнал перед повтором.`);
  } catch {
    notice(controls.result, 'error', `${message} Результат неизвестен. Повторное нажатие «Отправить событие» сначала обновит состояние.`);
  }
}

function setEditorBusy(busy: boolean): void {
  controls.publish.disabled = busy;
  controls.validateSchema.disabled = busy;
  controls.schemaFile.disabled = busy;
  controls.loadExample.disabled = busy;
  controls.schemaText.readOnly = busy;
  byId('schema-form').setAttribute('aria-busy', String(busy));
}

function bindControls(example: MachineSchema): void {
  controls.eventName.addEventListener('input', renderEventPreview);
  controls.eventPayload.addEventListener('input', renderEventPreview);
  controls.fillPayload.addEventListener('click', () => {
    controls.eventPayload.value = JSON.stringify({ comment: 'На проверку' }, null, 2);
    renderEventPreview();
    controls.eventPayload.focus();
  });
  controls.validateSchema.addEventListener('click', () => {
    try {
      const schema = parseSchema(controls.schemaText.value);
      notice(controls.schemaResult, 'success', `Схема «${schema.title}» корректна. Состояний — ${schema.states.length}. Теперь её можно опубликовать.`);
    } catch (error) {
      notice(controls.schemaResult, 'error', errorMessage(error));
    }
  });
  controls.schemaText.addEventListener('input', () => notice(controls.schemaResult));
  controls.newClient.addEventListener('click', () => void runClientAction(async () => {
    try {
      addClient(await gateway.connect());
      notice(controls.system);
      void synchronize();
    } catch (error) {
      notice(controls.system, 'error', errorMessage(error));
    }
  }));
  controls.reloadClient.addEventListener('click', () => void runClientAction(async () => {
    try {
      const session = await gateway.reconnect(selected.session.id);
      replaceSession(session);
      controls.eventForm.reset();
      renderEventPreview();
      notice(controls.result, 'success', `Клиент переподключён к ${versionLabel(session.revision)}. Журнал сброшен.`);
      notice(controls.system);
      void synchronize();
    } catch (error) {
      await recoverSession(error);
    }
  }));

  // Форма передаёт в автомат исходный ввод. Решение о переходе принимает dispatch().
  controls.eventForm.addEventListener('submit', event => {
    event.preventDefault();
    const { value: name } = controls.eventName;
    const { value: payload } = controls.eventPayload;
    void runClientAction(async () => {
      try {
        const id = selected.session.id;
        if (selected.needsSync) {
          replaceSession(await gateway.readSession(id));
          notice(controls.result, '', 'Состояние обновлено. Проверьте журнал перед отправкой.');
          return;
        }
        const { session, result } = await gateway.dispatch(id, name, payload);
        replaceSession(session);
        if (result.status === 'accepted') {
          notice(controls.result, 'success', `Принято · ${result.from} → ${result.to}`);
          controls.eventForm.reset();
          renderEventPreview();
        } else if (result.status === 'illegal') {
          const description = result.event ? `Событие «${result.event}» недоступно в ${result.from}.` : 'Укажите имя события.';
          notice(controls.result, 'error', `Illegal · ${description}`);
        } else {
          notice(controls.result, 'error', 'Invalid payload · Введите корректный JSON или оставьте поле пустым.');
        }
      } catch (error) {
        await recoverSession(error);
      }
    });
  });

  controls.loadExample.addEventListener('click', () => {
    controls.schemaText.value = JSON.stringify(example, null, 2);
    notice(controls.schemaResult, '', 'Пример загружен в редактор.');
  });

  // Чтение файла заполняет только редактор. Публикация выполняется отдельной кнопкой.
  controls.schemaFile.addEventListener('change', async () => {
    const file = controls.schemaFile.files?.item(0);
    if (!file) return;

    setEditorBusy(true);
    try {
      if (!/\.(json|txt)$/i.test(file.name)) throw new Error('Выберите файл .json или .txt.');
      controls.schemaText.value = await file.text();
      notice(controls.schemaResult, '', `Файл «${file.name}» загружен в редактор.`);
    } catch (error) {
      notice(controls.schemaResult, 'error', errorMessage(error));
    } finally {
      controls.schemaFile.value = '';
      setEditorBusy(false);
    }
  });

  byId('schema-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (controls.publish.disabled) return;
    setEditorBusy(true);
    try {
      const revision = await gateway.publish(parseSchema(controls.schemaText.value));
      setActive(revision);
      notice(controls.system);
      notice(controls.schemaResult, 'success', `Схема ${versionLabel(revision)} опубликована.`);
    } catch (error) {
      if (error instanceof MachineApiError && error.uncertain) {
        notice(controls.schemaResult, 'error', `${error.message} Проверьте активную версию перед повторной публикацией.`);
        void synchronize();
      } else {
        notice(controls.schemaResult, 'error', errorMessage(error));
      }
    } finally {
      setEditorBusy(false);
    }
  });

}

async function getExample(file: string): Promise<MachineSchema> {
  const response = await fetch(new URL(`../examples/${file}`, import.meta.url));
  if (!response.ok) throw new Error(`Файл ${file} недоступен.`);
  return validateSchema(await response.json());
}

async function start(): Promise<void> {
  const [config, example] = await Promise.all([
    fetch('./config.json', { cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('Не удалось прочитать конфигурацию.');
      const value = await response.json() as { apiBaseUrl?: unknown } | null;
      if (typeof value?.apiBaseUrl !== 'string') throw new Error('В конфигурации ожидается строка apiBaseUrl.');
      return value.apiBaseUrl.trim();
    }),
    getExample('order-v2.json'),
  ]);
  let firstSession: SessionSnapshot;
  if (config) {
    const address = new URL(config, window.location.href).href;
    gateway = new HttpMachineGateway(address);
    connectionStatus('pending', 'Подключаемся к API…');
    firstSession = await gateway.connect();
    const refresh = () => { if (!document.hidden) void synchronize(); };
    window.setInterval(refresh, 10_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
  } else {
    const local = new LocalGateway(new RevisionRepository({
      seed: await getExample('order-v1.json'),
      storage: {
        getItem: key => localStorage.getItem(key),
        setItem: (key, value) => localStorage.setItem(key, value),
      },
      lock: async task => {
        if (!navigator.locks) throw new Error('Для публикации откройте приложение в современном браузере через localhost.');
        return navigator.locks.request(REVISION_KEY, task);
      },
      makeId: () => crypto.randomUUID(),
    }));
    gateway = local;
    firstSession = local.start();
    if (local.startupWarning) notice(controls.system, 'error', local.startupWarning);
    window.addEventListener('storage', event => {
      if (event.key === REVISION_KEY || event.key === null) void synchronize(true);
    });
  }
  active = firstSession.revision;
  addClient(firstSession);
  revisionUpdates.dispatchEvent(new Event('change'));
  controls.schemaText.value = JSON.stringify(active.schema, null, 2);
  bindControls(example);
  openView('runner');
  for (const button of navButtons) button.disabled = false;
  connectionStatus('ready');
  if (config) void synchronize();
}

function connectionStatus(status: 'pending' | 'ready' | 'error', label?: string): void {
  const indicator = byId('connection-mode');
  indicator.dataset.status = status;
  indicator.textContent = label ?? (gateway instanceof HttpMachineGateway ? 'Серверный режим' : 'Локальный режим');
}

revisionUpdates.addEventListener('change', renderActive);
revisionUpdates.addEventListener('change', renderSessionUpdate);

for (const button of navButtons) {
  button.addEventListener('click', () => {
    const view = button.dataset.view;
    if (view === 'runner' || view === 'admin') openView(view);
  });
}
byId('retry-start').addEventListener('click', () => window.location.reload());

try {
  await start();
} catch (error) {
  notice(controls.system, 'error', `Не удалось запустить State Machine. ${errorMessage(error)}`);
  connectionStatus('error', 'Ошибка подключения');
  byId('retry-start').hidden = false;
} finally {
  byId('loading').hidden = true;
}

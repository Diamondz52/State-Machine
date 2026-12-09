import { HttpMachineApi } from './api.js';
import type { ProcessSnapshot } from './api.js';
import { DemoMachineApi, SECOND_SCHEMA } from './demo.js';
import { API_BASE_URL } from './config.js';

// Здесь выбирается стратегия работы с машиной.
const api = API_BASE_URL ? new HttpMachineApi(API_BASE_URL) : new DemoMachineApi();

// Observer (Наблюдатель). Обработчики сохраняют снимки от исполнителя и
// вызывают notify(). Событие change запускает render() внизу этого файла.
const changes = new EventTarget();
const processes = new Map<string, ProcessSnapshot>();
let selectedId = '';
let schemaVersion: number | undefined = API_BASE_URL ? undefined : 1;
let busy = false;
let message = '';
let hasError = false;

// ID элементов берутся из public/index.html. Состояние хранится выше,
// а эти ссылки используются только для чтения ввода и отрисовки.
const startButton = document.querySelector<HTMLButtonElement>('#start')!;
const processSelect = document.querySelector<HTMLSelectElement>('#process')!;
const activeVersion = document.querySelector('#active-version')!;
const mode = document.querySelector('#mode')!;
const stateId = document.querySelector('#state-id')!;
const processVersion = document.querySelector('#process-version')!;
const transitions = document.querySelector('#transitions')!;
const eventForm = document.querySelector<HTMLFormElement>('#event-form')!;
const eventInput = document.querySelector<HTMLInputElement>('#event')!;
const sendButton = document.querySelector<HTMLButtonElement>('#send')!;
const schemaInput = document.querySelector<HTMLInputElement>('#schema-file')!;
const loadButton = document.querySelector<HTMLButtonElement>('#load-schema')!;
const sampleButton = document.querySelector<HTMLButtonElement>('#sample')!;
const feedback = document.querySelector<HTMLElement>('#feedback')!;

// Обновляем ID, список событий и статус из последнего снимка процесса.
function render(): void {
  const process = processes.get(selectedId);
  stateId.textContent = process?.stateId ?? '—';
  processVersion.textContent = String(process?.schemaVersion ?? '—');
  activeVersion.textContent = String(schemaVersion ?? '—');

  const options = Array.from(processes.values(), item =>
    new Option('Процесс ' + item.id + ' · схема ' + item.schemaVersion, item.id)
  );
  processSelect.replaceChildren(...(options.length ? options : [new Option('Нет процессов', '')]));
  processSelect.value = selectedId;
  processSelect.disabled = busy || !options.length;

  const rows = (process?.transitions ?? []).map(({ event, target }) => {
    const row = document.createElement('tr');
    row.insertCell().textContent = event;
    row.insertCell().textContent = target;
    return row;
  });
  if (!rows.length) {
    const row = document.createElement('tr');
    const cell = row.insertCell();
    cell.colSpan = 2;
    cell.textContent = process ? 'В этом состоянии нет переходов.' : 'Запустите процесс.';
    rows.push(row);
  }
  transitions.replaceChildren(...rows);

  startButton.disabled = busy;
  schemaInput.disabled = busy;
  loadButton.disabled = busy || !schemaInput.files?.length;
  sampleButton.disabled = busy;
  eventInput.disabled = busy || !process;
  sendButton.disabled = busy || !process;
  feedback.textContent = message;
  feedback.dataset.error = String(hasError);
}

function notify(): void {
  changes.dispatchEvent(new Event('change'));
}

// Пока запрос выполняется, блокируем повторное действие в этой вкладке.
async function run(action: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  message = '';
  hasError = false;
  notify();

  try {
    await action();
  } catch (error) {
    message = error instanceof Error ? error.message : 'Не удалось выполнить действие.';
    hasError = true;
  } finally {
    busy = false;
    notify();
  }
}

async function loadSchema(source: string): Promise<void> {
  const result = await api.reloadSchema(source);
  schemaVersion = result.schemaVersion;
  message = 'Схема ' + schemaVersion + ' загружена для новых процессов.';
}

// Обработчики кнопок и формы.
startButton.addEventListener('click', () => void run(async () => {
  const process = await api.start();
  processes.set(process.id, process);
  selectedId = process.id;
  schemaVersion = process.schemaVersion;
  eventInput.value = '';
  message = 'Запущен процесс ' + process.id + '.';
}));

processSelect.addEventListener('change', () => {
  selectedId = processSelect.value;
  eventInput.value = '';
  message = '';
  hasError = false;
  notify();
});

eventForm.addEventListener('submit', event => {
  event.preventDefault();
  const input = eventInput.value.trim();
  if (!selectedId) return;
  if (!input) {
    message = 'Введите имя события.';
    hasError = true;
    notify();
    return;
  }

  void run(async () => {
    const previousState = processes.get(selectedId)?.stateId;
    // Отправляем также неизвестные события. Решение принимает исполнитель.
    const result = await api.sendEvent(selectedId, input);
    processes.set(selectedId, result.process);
    hasError = !result.accepted;
    if (!result.accepted) {
      message = 'Событие «' + input + '» недопустимо в состоянии ' + result.process.stateId + '.';
      return;
    }

    eventInput.value = '';
    message = previousState === result.process.stateId
      ? 'Событие принято. Машина осталась в состоянии ' + result.process.stateId + '.'
      : 'Переход из состояния ' + previousState + ' в состояние ' + result.process.stateId + '.';
  }).then(() => eventInput.focus());
});

schemaInput.addEventListener('change', notify);
loadButton.addEventListener('click', () => {
  const file = schemaInput.files?.[0];
  if (!file) return;
  void run(async () => {
    await loadSchema(await file.text());
    schemaInput.value = '';
  });
});
sampleButton.addEventListener('click', () => void run(() => loadSchema(SECOND_SCHEMA)));

changes.addEventListener('change', render);
mode.textContent = API_BASE_URL ? 'Подключение по HTTP' : 'Деморежим';
notify();

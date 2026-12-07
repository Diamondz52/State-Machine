import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { MachineGateway, SessionSnapshot } from '../src/gateway.js';
import { LocalGateway } from '../src/local-gateway.js';
import { RevisionRepository } from '../src/revisions.js';
import { parseSchema } from '../src/schema.js';

// Сценарий защиты обращается к тому же MachineGateway, что и веб-интерфейс.
// Хранилище в памяти обеспечивает повторяемый показ v1 → v2 при каждом запуске.
const [firstSchema, secondSchema] = await Promise.all(
  ['order-v1.json', 'order-v2.json'].map(async file =>
    parseSchema(await readFile(new URL(`../../examples/${file}`, import.meta.url), 'utf8'))),
);
const stored = new Map<string, string>();
let sequence = 0;
let publicationQueue = Promise.resolve();
const gateway: MachineGateway = new LocalGateway(new RevisionRepository({
  seed: firstSchema,
  storage: {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => { stored.set(key, value); },
  },
  lock: task => {
    const publication = publicationQueue.then(task);
    publicationQueue = publication.then(() => {}, () => {});
    return publication;
  },
  makeId: () => `demo-revision-${++sequence}`,
}));

function showSessions(sessions: Record<string, SessionSnapshot>): void {
  console.table(Object.entries(sessions).map(([name, session]) => ({
    'Клиент': name,
    'Сессия': session.id,
    'Версия': `v${session.revision.number}`,
    'Состояние': session.stateId,
    'Записей в журнале': session.history.length,
  })));
}

console.log('\nState Machine · сценарий защиты\n');
console.log('1. Создаём клиентов A и B на v1. Доводим A до approved.');
let clientA = await gateway.connect();
let clientB = await gateway.connect();
assert.notEqual(clientA.id, clientB.id);
await gateway.dispatch(clientA.id, 'submit', '{"comment":"На согласование"}');
clientA = (await gateway.dispatch(clientA.id, 'approve', '')).session;
assert.equal(clientA.stateId, 'approved');
assert.equal(clientB.stateId, 'draft');
showSessions({ A: clientA, B: clientB });

console.log('2. Публикуем v2. В approved появился переход archive → archived.');
const revision = await gateway.publish(secondSchema);
assert.equal(revision.number, 2);
clientA = await gateway.readSession(clientA.id);
clientB = await gateway.readSession(clientB.id);
assert.equal(clientA.revision.number, 1);
assert.equal(clientB.revision.number, 1);
console.log('Активная схема v2. Оба старых подключения сохраняют v1.');
showSessions({ A: clientA, B: clientB });

console.log('3. Проверяем новое событие archive в старой сессии A.');
const rejected = await gateway.dispatch(clientA.id, 'archive', '');
assert.equal(rejected.result.status, 'illegal');
assert.equal(rejected.session.stateId, 'approved');
console.log('A · archive · Illegal · состояние approved сохранено.');
console.log('Старый клиент B продолжает выполнять события своей схемы.');
clientB = (await gateway.dispatch(clientB.id, 'submit', '')).session;
assert.equal(clientB.revision.number, 1);
assert.equal(clientB.stateId, 'review');

console.log('\n4. Новый клиент C получает v2 и проходит до archived.');
let clientC = await gateway.connect();
assert.equal(clientC.revision.number, 2);
for (const event of ['submit', 'approve', 'archive']) {
  const { session, result } = await gateway.dispatch(clientC.id, event, '');
  assert.equal(result.status, 'accepted');
  clientC = session;
  console.log(`C · ${event} · принято · ${clientC.stateId}`);
}
assert.equal(clientC.stateId, 'archived');
showSessions({ A: await gateway.readSession(clientA.id), B: clientB, C: clientC });

console.log('5. Переподключаем только A к активной схеме.');
const previousId = clientA.id;
clientA = await gateway.reconnect(clientA.id);
clientB = await gateway.readSession(clientB.id);
clientC = await gateway.readSession(clientC.id);
assert.equal(clientA.id, previousId);
assert.equal(clientA.revision.number, 2);
assert.equal(clientA.stateId, 'draft');
assert.equal(clientA.history.length, 0);
assert.equal(clientB.revision.number, 1);
assert.equal(clientB.stateId, 'review');
assert.equal(clientC.stateId, 'archived');
showSessions({ A: clientA, B: clientB, C: clientC });

console.log('6. Проверяем порядок отказов при payload из одной незакрытой скобки.');
const illegal = await gateway.dispatch(clientA.id, 'approve', '{');
assert.equal(illegal.result.status, 'illegal');
const invalidPayload = await gateway.dispatch(clientA.id, 'submit', '{');
assert.equal(invalidPayload.result.status, 'invalid-payload');
assert.equal(invalidPayload.session.stateId, 'draft');
console.log('approve → Illegal, submit → Invalid payload. Состояние draft сохранено.');

console.log('\nGoF-паттерны для показа кода');
console.table([
  { 'Паттерн': 'Prototype', 'Файл': 'src/machine.ts', 'Метод': 'StateMachine.clone(), MachinePrototype.clone()' },
  { 'Паттерн': 'Iterator', 'Файл': 'src/machine.ts', 'Метод': 'availableEvents(), обход в dispatch()' },
  { 'Паттерн': 'Adapter', 'Файл': 'src/local-gateway.ts', 'Метод': 'LocalGateway.dispatch(), #snapshot()' },
  { 'Паттерн': 'Observer', 'Файл': 'src/app.ts', 'Метод': 'revisionUpdates, две подписки на change в UI' },
]);
console.log('Все проверки сценария пройдены. Порядок выступления описан в docs/DEFENSE.md.\n');

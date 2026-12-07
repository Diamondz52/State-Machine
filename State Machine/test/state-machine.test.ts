import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { MachinePrototype } from '../src/machine.js';
import type { EventResult } from '../src/machine.js';
import { ConnectionHub, REVISION_KEY, RevisionRepository } from '../src/revisions.js';
import { parseSchema, validateSchema } from '../src/schema.js';
import type { SchemaRevision, Transition } from '../src/schema.js';

const example = (file: string) => readFile(new URL(`../../examples/${file}`, import.meta.url), 'utf8');
const [seedText, archiveText] = await Promise.all([example('order-v1.json'), example('order-v2.json')]);
const seed = parseSchema(seedText);
const archive = parseSchema(archiveText);

// Вместо localStorage используем коллекцию в памяти, блокировку заменяем очередью.
function repositoryFor(entries = new Map<string, string>()) {
  let lastId = 0;
  let queue = Promise.resolve();
  return new RevisionRepository({
    seed,
    storage: {
      getItem: key => entries.get(key) ?? null,
      setItem: (key, value) => { entries.set(key, value); },
    },
    lock: task => {
      const result = queue.then(task);
      queue = result.then(() => {}, () => {});
      return result;
    },
    makeId: () => `revision-${++lastId}`,
  });
}

function targetOf(result: EventResult): string {
  assert.ok(result.status === 'accepted', 'Ожидался принятый переход.');
  return result.to;
}

test('проверка схемы отклоняет отсутствующие цели и неоднозначные переходы', () => {
  assert.equal(parseSchema(`\uFEFF${seedText}`).initial, 'draft');
  assert.throws(() => parseSchema('{ broken'), /Некорректный JSON/);
  assert.throws(() => validateSchema({ ...seed, initial: 'missing' }), /initial/);
  assert.throws(() => validateSchema({ ...seed, states: [...seed.states, seed.states[0]] }), /повтор состояния/);
  const draft = seed.states[0];
  const withTransitions = (transitions: Transition[]) => ({ ...seed, states: [{ ...draft, transitions }, ...seed.states.slice(1)] });
  assert.throws(() => validateSchema(withTransitions([
    { event: 'submit', target: 'review' },
    { event: 'submit', target: 'approved' },
  ])), /повтор события/);
  assert.throws(() => validateSchema(withTransitions([{ event: 'submit', target: 'missing' }])), /target/);
  assert.ok(Object.isFrozen(seed.states[0].transitions[0]));
});

test('клоны независимо хранят состояние, переходы и журнал', () => {
  const prototype = new MachinePrototype(repositoryFor().seed);
  const first = prototype.clone();
  const second = prototype.clone();
  assert.deepEqual([...first.availableEvents()].map(({ event }) => event), ['submit']);
  assert.equal(first.dispatch('  submit  ', '{"comment":"готово"}').status, 'accepted');
  assert.equal(first.current.id, 'review');
  assert.deepEqual([...first.availableEvents()].map(({ event }) => event), ['approve', 'revise', 'reject']);
  assert.equal(second.current.id, 'draft');
  assert.equal(second.history.length, 0);
  assert.equal(targetOf(first.dispatch('revise')), 'draft');
  assert.equal(first.history[0].rawPayload, '{"comment":"готово"}');
  assert.equal(targetOf(first.history[1]), 'draft');
});

test('Prototype копирует существующий автомат с независимым продолжением истории', () => {
  const original = new MachinePrototype(repositoryFor().seed).clone();
  original.dispatch('submit', '{"comment":"Общая предыстория"}');
  const copy = original.clone();
  assert.notEqual(copy, original);
  assert.equal(copy.revision, original.revision);
  assert.equal(copy.current.id, 'review');
  assert.deepEqual(copy.history, original.history);

  copy.dispatch('reject');
  original.dispatch('approve');
  assert.equal(copy.current.id, 'rejected');
  assert.equal(original.current.id, 'approved');
  assert.equal(copy.history.length, 2);
  assert.equal(original.history.length, 2);
  assert.equal(copy.history[1].event, 'reject');
  assert.equal(original.history[1].event, 'approve');
});

test('Illegal проверяется первым, payload имеет свою ошибку, а конечный узел отклоняет события', () => {
  const machine = new MachinePrototype(repositoryFor().seed).clone();
  assert.equal(machine.dispatch('approve', '{').status, 'illegal');
  assert.equal(machine.dispatch('SUBMIT').status, 'illegal');
  assert.equal(machine.dispatch(' ').status, 'illegal');
  assert.equal(machine.dispatch('submit', '{').status, 'invalid-payload');
  assert.equal(machine.current.id, 'draft');
  assert.equal(machine.dispatch('submit', 'null').rawPayload, 'null');
  assert.equal(targetOf(machine.dispatch('reject', '[1]')), 'rejected');
  assert.deepEqual([...machine.availableEvents()], []);
  assert.equal(machine.dispatch('submit').status, 'illegal');
  assert.equal(machine.current.id, 'rejected');
  assert.equal(machine.history.length, 7);
});

test('петля принимается, а недостижимый узел считается допустимым', () => {
  const schema = validateSchema({
    id: 'example',
    title: 'Петля',
    initial: '__proto__',
    states: [
      { id: '__proto__', label: 'Начало', transitions: [{ event: 'repeat', target: '__proto__' }] },
      { id: 'unused', label: 'Отдельное состояние', transitions: [] },
    ],
  });
  const machine = new MachinePrototype({ id: 'loop', number: 1, schema }).clone();
  assert.equal(targetOf(machine.dispatch('repeat', '0')), '__proto__');
  assert.equal(machine.current.id, '__proto__');
});

test('публикация сохраняет версии старых клиентов до ручного переподключения', async () => {
  const entries = new Map();
  const repository = repositoryFor(entries);
  const hub = new ConnectionHub(repository.read());
  const secondTab = new ConnectionHub(repository.read());
  const old = hub.connect();
  const untouched = hub.connect();
  const oldInSecondTab = secondTab.connect();
  old.machine.dispatch('submit');
  old.machine.dispatch('approve');
  const revision = await repository.publish(archive);
  hub.activate(revision);
  secondTab.activate(repository.read());

  assert.equal(old.machine.revision.number, 1);
  assert.equal(old.machine.current.id, 'approved');
  assert.equal(old.machine.dispatch('archive').status, 'illegal');
  assert.equal(oldInSecondTab.machine.revision.number, 1);
  const fresh = secondTab.connect();
  assert.equal(fresh.machine.revision.number, 2);
  fresh.machine.dispatch('submit');
  fresh.machine.dispatch('approve');
  assert.equal(targetOf(fresh.machine.dispatch('archive')), 'archived');

  const reloaded = hub.reconnect(old.id);
  assert.equal(reloaded.id, old.id);
  assert.equal(reloaded.machine.revision.number, 2);
  assert.equal(reloaded.machine.current.id, 'draft');
  assert.deepEqual(reloaded.machine.history, []);
  assert.deepEqual(hub.clients, [reloaded, untouched]);
  assert.equal(untouched.machine.revision.number, 1);
});

test('ошибочная схема сохраняет прежнюю активную версию', async () => {
  const repository = repositoryFor();
  const revision = await repository.publish(archive);
  await assert.rejects(repository.publish({ ...seed, states: [] }), /states/);
  assert.deepEqual(repository.read(), revision);
});

test('одновременные публикации получают разные номера по порядку блокировки', async () => {
  const repository = repositoryFor();
  const [first, second] = await Promise.all([repository.publish(archive), repository.publish(seed)]);
  assert.equal(first.number, 2);
  assert.equal(second.number, 3);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(repository.read(), second);
});

test('корректная публикация восстанавливает повреждённую запись', async () => {
  const entries = new Map([[REVISION_KEY, 'invalid']]);
  const repository = repositoryFor(entries);
  assert.throws(() => repository.read(), /повреждена/);
  assert.equal((await repository.publish(archive)).number, 2);
  assert.equal(repository.read().schema.states.length, 5);
});

test('ошибка записи в хранилище сохраняет активную версию', async () => {
  const previous: SchemaRevision = { id: 'previous', number: 2, schema: seed };
  const repository = new RevisionRepository({
    seed,
    storage: {
      getItem: () => JSON.stringify(previous),
      setItem: () => { throw new Error('Нет места в хранилище.'); },
    },
    lock: async task => task(),
    makeId: () => 'next',
  });
  await assert.rejects(repository.publish(archive), /Нет места/);
  assert.deepEqual(repository.read(), previous);
});

test('переподключение к той же версии сбрасывает только выбранного клиента', () => {
  const hub = new ConnectionHub(repositoryFor().seed);
  const client = hub.connect();
  const other = hub.connect();
  client.machine.dispatch('submit');
  other.machine.dispatch('submit');
  const rebuilt = hub.reconnect(client.id);
  assert.equal(rebuilt.machine.current.id, 'draft');
  assert.equal(rebuilt.machine.history.length, 0);
  assert.equal(other.machine.current.id, 'review');
  assert.equal(other.machine.history.length, 1);
});

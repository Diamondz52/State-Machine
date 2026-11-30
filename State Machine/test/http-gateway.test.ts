import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import type { SessionSnapshot } from '../src/gateway.js';
import { HttpMachineGateway, MachineApiError } from '../src/http-gateway.js';
import { parseSchema } from '../src/schema.js';

const schema = parseSchema(await readFile(new URL('../../examples/order-v1.json', import.meta.url), 'utf8'));
const revision = { id: 'revision-1', number: 1, schema };
const initial: SessionSnapshot = { id: 'session_01', revision, stateId: 'draft', history: [] };

test('HTTP-адаптер использует договорённые маршруты, статусы и JSON-тела', async () => {
  const illegal = {
    status: 'illegal', event: 'approve', from: 'draft', rawPayload: '{', at: '2026-11-30T15:00:00.000Z',
  } as const;
  const rejected = { ...initial, history: [illegal] };
  const nextRevision = { ...revision, number: 2, id: 'revision-2' };
  const reconnected = { ...initial, revision: nextRevision };
  const calls = [
    ['GET', '/schemas/active', undefined, 200, revision],
    ['POST', '/sessions', {}, 201, initial],
    ['POST', '/sessions/session_01/events', { event: ' approve ', payloadText: ' { ' }, 200, rejected],
    ['GET', '/sessions/session_01', undefined, 200, rejected],
    ['POST', '/schemas', { schema }, 201, nextRevision],
    ['POST', '/sessions/session_01/reconnect', {}, 200, reconnected],
  ] as const;
  let index = 0;
  const request: typeof fetch = async (input, init) => {
    const [method, path, body, status, value] = calls[index++];
    assert.equal(input, `https://example.test/api/v1${path}`);
    assert.equal(init?.method, method);
    assert.equal(init?.credentials, 'include');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.body, body === undefined ? undefined : JSON.stringify(body));
    return Response.json(value, { status });
  };
  const gateway = new HttpMachineGateway('https://example.test/api/v1/', request);
  assert.deepEqual(await gateway.readActive(), revision);
  assert.deepEqual(await gateway.connect(), initial);
  assert.deepEqual(await gateway.dispatch(initial.id, ' approve ', ' { '), { session: rejected, result: illegal });
  assert.deepEqual(await gateway.readSession(initial.id), rejected);
  assert.deepEqual(await gateway.publish(schema), nextRevision);
  assert.deepEqual(await gateway.reconnect(initial.id), reconnected);
  assert.equal(index, calls.length);
});

test('HTTP-адаптер отличает 403 от ответа с неизвестным результатом', async () => {
  const forbidden = new HttpMachineGateway('https://example.test/api/v1', async () =>
    Response.json({ error: { code: 'FORBIDDEN', message: 'Доступ только у администратора.' } }, { status: 403 }));
  await assert.rejects(forbidden.publish(schema), (error: unknown) =>
    error instanceof MachineApiError && error.status === 403 && !error.uncertain && /администратора/.test(error.message));

  let calls = 0;
  const unavailable = new HttpMachineGateway('https://example.test/api/v1', async () => {
    calls++;
    throw new Error('Connection reset');
  });
  await assert.rejects(unavailable.dispatch(initial.id, 'submit', ''), (error: unknown) =>
    error instanceof MachineApiError && error.uncertain);
  assert.equal(calls, 1, 'Неоднозначный POST автоматически не повторяется');
});

test('HTTP-адаптер отклоняет несовместимые ответы до обновления интерфейса', async () => {
  const gateway = (value: unknown, status = 200) =>
    new HttpMachineGateway('https://example.test/api/v1', async () => Response.json(value, { status }));
  await assert.rejects(gateway({ ...initial, stateId: 'missing' }, 201).connect(), /состояние или журнал/);
  await assert.rejects(gateway({ ...initial, stateId: 'review' }, 201).connect(), /начального состояния/);
  await assert.rejects(gateway({ ...initial, id: 'other_session' }).readSession(initial.id), /другую сессию/);
  await assert.rejects(gateway(initial).dispatch(initial.id, 'submit', ''), /не содержит результат/);
  await assert.rejects(gateway(revision, 201).readActive(), /Ожидается HTTP 200/);
});

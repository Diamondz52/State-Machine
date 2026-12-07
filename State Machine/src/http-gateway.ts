import type { EventResponse, MachineGateway, SessionSnapshot } from './gateway.js';
import type { EventResult } from './machine.js';
import { validateSchema } from './schema.js';
import type { MachineSchema, SchemaRevision } from './schema.js';

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Ожидался JSON-объект.');
  }
  return value as JsonRecord;
}

function string(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Ожидалась строка.');
  return value;
}

function revisionFrom(value: unknown): SchemaRevision {
  const { id, number, schema } = record(value);
  if (typeof id !== 'string' || !id || typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) {
    throw new Error('Некорректные реквизиты версии схемы.');
  }
  return { id, number, schema: validateSchema(schema) };
}

function eventFrom(value: unknown, states: ReadonlySet<string>): EventResult {
  const { status, event, from, to, rawPayload, at } = record(value);
  const attempt = { event: string(event), from: string(from), rawPayload: string(rawPayload), at: string(at) };
  if (!states.has(attempt.from) || !Number.isFinite(Date.parse(attempt.at))) {
    throw new Error('Некорректное исходное состояние или время события.');
  }
  if (status === 'accepted' && typeof to === 'string' && states.has(to)) return { ...attempt, status, to };
  if ((status === 'illegal' || status === 'invalid-payload') && to === undefined) return { ...attempt, status };
  throw new Error('Некорректный результат события.');
}

function sessionFrom(value: unknown): SessionSnapshot {
  const { id, revision, stateId, history } = record(value);
  const sessionId = string(id);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) throw new Error('Некорректный ID сессии.');
  const snapshot = revisionFrom(revision);
  const states = new Set(snapshot.schema.states.map(state => state.id));
  if (typeof stateId !== 'string' || !states.has(stateId) || !Array.isArray(history)) {
    throw new Error('Некорректное состояние или журнал сессии.');
  }
  return { id: sessionId, revision: snapshot, stateId, history: history.map(entry => eventFrom(entry, states)) };
}

function initialSession(session: SessionSnapshot): SessionSnapshot {
  if (session.history.length || session.stateId !== session.revision.schema.initial) {
    throw new Error('Новая сессия должна начаться с начального состояния и пустого журнала.');
  }
  return session;
}

export class MachineApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }

  get uncertain(): boolean {
    return this.status === undefined || this.status === 408 || this.status >= 500;
  }
}

// Адаптер HTTP API к тому же MachineGateway.
// Внешние JSON-ответы проходят проверку перед передачей интерфейсу.
export class HttpMachineGateway implements MachineGateway {
  #root: string;

  constructor(base: string, private readonly request: typeof fetch = globalThis.fetch.bind(globalThis)) {
    const url = new URL(base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('Укажите HTTP(S)-адрес API без логина, пароля, параметров и фрагмента.');
    }
    this.#root = url.href.replace(/\/+$/, '');
  }

  readActive(): Promise<SchemaRevision> {
    return this.#fetch('/schemas/active', 200, revisionFrom);
  }

  publish(schema: MachineSchema): Promise<SchemaRevision> {
    return this.#fetch('/schemas', 201, revisionFrom, { schema });
  }

  connect(): Promise<SessionSnapshot> {
    return this.#fetch('/sessions', 201, value => initialSession(sessionFrom(value)), {});
  }

  readSession(id: string): Promise<SessionSnapshot> {
    return this.#fetch(this.#sessionPath(id), 200, value => this.#forSession(id, value));
  }

  reconnect(id: string): Promise<SessionSnapshot> {
    return this.#fetch(`${this.#sessionPath(id)}/reconnect`, 200, value => initialSession(this.#forSession(id, value)), {});
  }

  dispatch(id: string, name: string, payloadText: string): Promise<EventResponse> {
    // Передаём исходный текст. Порядок проверки события и payload определяет сервер.
    return this.#fetch(`${this.#sessionPath(id)}/events`, 200, value => {
      const session = this.#forSession(id, value);
      const result = session.history.at(-1);
      if (!result || result.event !== name.trim() || result.rawPayload !== payloadText.trim()
        || session.stateId !== (result.status === 'accepted' ? result.to : result.from)) {
        throw new Error('Ответ не содержит результат отправленного события.');
      }
      return { session, result };
    }, { event: name, payloadText });
  }

  #sessionPath(id: string): string {
    return `/sessions/${encodeURIComponent(id)}`;
  }

  #forSession(id: string, value: unknown): SessionSnapshot {
    const session = sessionFrom(value);
    if (session.id !== id) throw new Error('API вернул другую сессию.');
    return session;
  }

  async #fetch<T>(path: string, expected: number, decode: (value: unknown) => T, body?: object): Promise<T> {
    const method = body === undefined ? 'GET' : 'POST';
    let response: Response;
    let value: unknown;
    try {
      response = await this.request(`${this.#root}${path}`, {
        method,
        headers: body ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'include',
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      value = await response.json().catch(() => undefined);
    } catch {
      throw new MachineApiError('Нет ответа от API. Проверьте подключение и настройки сервера.');
    }
    if (!response.ok) {
      const error = value && typeof value === 'object' ? Reflect.get(value, 'error') : undefined;
      const message = error && typeof error === 'object' ? Reflect.get(error, 'message') : undefined;
      throw new MachineApiError(
        typeof message === 'string' && message ? message : `Ошибка API (HTTP ${response.status}).`,
        response.status,
      );
    }
    try {
      if (response.status !== expected) throw new Error(`Ожидается HTTP ${expected}, получен ${response.status}.`);
      return decode(value);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new MachineApiError(`Некорректный ответ API на ${method} ${path}. ${detail}`);
    }
  }
}

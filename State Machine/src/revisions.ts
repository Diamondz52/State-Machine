import { MachinePrototype } from './machine.js';
import type { StateMachine } from './machine.js';
import { validateSchema } from './schema.js';
import type { SchemaRevision } from './schema.js';

// Сохраняем старый ключ, чтобы браузер прочитал опубликованные версии предыдущей сборки.
export const REVISION_KEY = 'state-lab.active-revision.v1';

class InvalidStoredRevision extends Error {}

interface RevisionOptions {
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  lock: (task: () => SchemaRevision) => Promise<SchemaRevision>;
  makeId: () => string;
  seed: unknown;
}

export class RevisionRepository {
  readonly seed: SchemaRevision;
  #storage: RevisionOptions['storage'];
  #lock: RevisionOptions['lock'];
  #makeId: RevisionOptions['makeId'];

  constructor({ storage, lock, makeId, seed }: RevisionOptions) {
    this.#storage = storage;
    this.#lock = lock;
    this.#makeId = makeId;
    this.seed = Object.freeze({ id: 'initial', number: 1, schema: validateSchema(seed) });
  }

  read(): SchemaRevision {
    const stored = this.#storage.getItem(REVISION_KEY);
    if (stored === null) return this.seed;

    try {
      const { id, number, schema } = JSON.parse(stored) as Record<string, unknown>;
      if (typeof id !== 'string' || !id || typeof number !== 'number' || !Number.isSafeInteger(number) || number < 2) {
        throw new Error('Некорректный идентификатор или номер версии.');
      }
      return Object.freeze({ id, number, schema: validateSchema(schema) });
    } catch (error) {
      throw new InvalidStoredRevision('Сохранённая схема повреждена. Опубликуйте корректную схему.', {
        cause: error,
      });
    }
  }

  async publish(input: unknown): Promise<SchemaRevision> {
    const schema = validateSchema(input);
    // Чтение номера и запись идут под одной блокировкой, общей для вкладок этого адреса.
    return this.#lock(() => {
      let previous: SchemaRevision;
      try {
        previous = this.read();
      } catch (error) {
        if (!(error instanceof InvalidStoredRevision)) throw error;
        previous = this.seed;
      }

      const number = previous.number + 1;
      if (!Number.isSafeInteger(number)) throw new Error('Достигнут предел номеров версий.');
      const revision = Object.freeze({ id: this.#makeId(), number, schema });
      this.#storage.setItem(REVISION_KEY, JSON.stringify(revision));
      return revision;
    });
  }
}

export interface Client {
  readonly id: number;
  readonly machine: StateMachine;
}

export class ConnectionHub {
  #prototype: MachinePrototype;
  #active: SchemaRevision;
  #clients = new Map<number, Client>();
  #lastClientId = 0;

  constructor(revision: SchemaRevision) {
    this.#active = revision;
    this.#prototype = new MachinePrototype(revision);
  }

  get active(): SchemaRevision {
    return this.#active;
  }

  get clients(): Client[] {
    return [...this.#clients.values()];
  }

  // Поэтапная замена схемы (в задании — «душитель»).
  // Новые подключения клонируют новый образец, старые экземпляры сохраняют свою ревизию.
  activate(revision: SchemaRevision): void {
    if (this.#active.id === revision.id) return;
    this.#active = revision;
    this.#prototype = new MachinePrototype(revision);
  }

  connect(): Client {
    const client = Object.freeze({ id: ++this.#lastClientId, machine: this.#prototype.clone() });
    this.#clients.set(client.id, client);
    return client;
  }

  // Ручное переподключение заменяет только выбранный экземпляр, сохраняя номер клиента.
  reconnect(id: number): Client {
    if (!this.#clients.has(id)) throw new Error('Клиент отключён.');
    const client = Object.freeze({ id, machine: this.#prototype.clone() });
    this.#clients.set(id, client);
    return client;
  }
}

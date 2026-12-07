import type { EventResponse, MachineGateway, SessionSnapshot } from './gateway.js';
import { ConnectionHub, RevisionRepository } from './revisions.js';
import type { Client } from './revisions.js';
import { errorMessage } from './schema.js';
import type { MachineSchema, SchemaRevision } from './schema.js';

export class SessionNotFoundError extends Error {
  constructor() {
    super('Клиент отключён.');
  }
}

// GoF Adapter (объектный адаптер).
// Преобразует синхронные объекты ConnectionHub/StateMachine и числовые ID
// в асинхронный MachineGateway со строковым ID и DTO SessionSnapshot.
export class LocalGateway implements MachineGateway {
  #hub: ConnectionHub;
  readonly startupWarning?: string;

  constructor(private readonly repository: RevisionRepository) {
    let revision = repository.seed;
    try {
      revision = repository.read();
    } catch (error) {
      this.startupWarning = errorMessage(error);
    }
    this.#hub = new ConnectionHub(revision);
  }

  // Первый клиент может работать со встроенной схемой даже при повреждении хранилища.
  start(): SessionSnapshot {
    return this.#snapshot(this.#hub.connect());
  }

  async readActive(): Promise<SchemaRevision> {
    return this.repository.read();
  }

  publish(schema: MachineSchema): Promise<SchemaRevision> {
    return this.repository.publish(schema);
  }

  async connect(): Promise<SessionSnapshot> {
    this.#hub.activate(this.repository.read());
    return this.#snapshot(this.#hub.connect());
  }

  async readSession(id: string): Promise<SessionSnapshot> {
    return this.#snapshot(this.#client(id));
  }

  async reconnect(id: string): Promise<SessionSnapshot> {
    const client = this.#client(id);
    this.#hub.activate(this.repository.read());
    return this.#snapshot(this.#hub.reconnect(client.id));
  }

  async dispatch(id: string, name: string, payloadText: string): Promise<EventResponse> {
    const client = this.#client(id);
    const result = client.machine.dispatch(name, payloadText);
    return { session: this.#snapshot(client), result };
  }

  #client(id: string): Client {
    const client = this.#hub.clients.find(candidate => String(candidate.id) === id);
    if (!client) throw new SessionNotFoundError();
    return client;
  }

  // Место адаптации доменного объекта Client к данным для интерфейса.
  #snapshot({ id, machine }: Client): SessionSnapshot {
    return {
      id: String(id),
      revision: machine.revision,
      stateId: machine.current.id,
      history: machine.history,
    };
  }
}

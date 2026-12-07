import type { EventResult } from './machine.js';
import type { MachineSchema, SchemaRevision } from './schema.js';

// Снимок, который интерфейс может отобразить в обоих режимах.
export interface SessionSnapshot {
  readonly id: string;
  readonly revision: SchemaRevision;
  readonly stateId: string;
  readonly history: readonly EventResult[];
}

export interface EventResponse {
  readonly session: SessionSnapshot;
  readonly result: EventResult;
}

// Целевой интерфейс GoF Adapter. UI использует один контракт для обоих источников.
// Публичные методы асинхронны и возвращают снимки, пригодные для отображения.
export interface MachineGateway {
  readActive(): Promise<SchemaRevision>;
  publish(schema: MachineSchema): Promise<SchemaRevision>;
  connect(): Promise<SessionSnapshot>;
  readSession(id: string): Promise<SessionSnapshot>;
  reconnect(id: string): Promise<SessionSnapshot>;
  dispatch(id: string, name: string, payloadText: string): Promise<EventResponse>;
}

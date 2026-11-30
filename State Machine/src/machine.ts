import type { MachineState, SchemaRevision, Transition } from './schema.js';

interface EventAttempt {
  readonly event: string;
  readonly from: string;
  readonly rawPayload: string;
  readonly at: string;
}

export type EventResult = EventAttempt & (
  | { readonly status: 'accepted'; readonly to: string }
  | { readonly status: 'illegal' | 'invalid-payload' }
);

// Прототип хранит настройки одной версии и создаёт независимый автомат для каждого клиента.
export class MachinePrototype {
  constructor(private readonly revision: SchemaRevision) {}

  clone(): StateMachine {
    return new StateMachine(this.revision);
  }
}

export class StateMachine {
  #states: ReadonlyMap<string, MachineState>;
  #currentId: string;
  #history: EventResult[] = [];

  constructor(readonly revision: SchemaRevision) {
    this.#states = new Map(revision.schema.states.map(state => [state.id, state]));
    this.#currentId = revision.schema.initial;
  }

  get current(): MachineState {
    const current = this.#states.get(this.#currentId);
    if (!current) throw new Error(`Состояние «${this.#currentId}» отсутствует в схеме.`);
    return current;
  }

  get history(): readonly EventResult[] {
    return this.#history.slice();
  }

  // Итератор отдаёт переходы текущего узла в порядке, заданном схемой.
  *availableEvents(): IterableIterator<Transition> {
    yield* this.current.transitions;
  }

  dispatch(name: string, payloadText = ''): EventResult {
    const event = name.trim();
    const from = this.#currentId;
    let target: string | undefined;
    for (const transition of this.availableEvents()) {
      if (transition.event !== event) continue;
      target = transition.target;
      break;
    }
    const rawPayload = payloadText.trim();
    const attempt = { event, from, rawPayload, at: new Date().toISOString() };

    // Имя проверяем раньше payload. Любое недоступное событие получает Illegal.
    if (target === undefined) {
      return this.#record({ ...attempt, status: 'illegal' });
    }

    if (rawPayload) {
      try {
        JSON.parse(rawPayload);
      } catch {
        return this.#record({ ...attempt, status: 'invalid-payload' });
      }
    }

    // Меняем состояние только после обеих проверок.
    this.#currentId = target;
    return this.#record({ ...attempt, status: 'accepted', to: target });
  }

  #record(attempt: EventResult): EventResult {
    const entry = Object.freeze(attempt);
    this.#history.push(entry);
    return entry;
  }
}

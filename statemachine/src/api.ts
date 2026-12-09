// Общие данные для деморежима, интерфейса и будущего бэкенда.
export interface Transition {
  event: string;
  target: string;
}

export interface ProcessSnapshot {
  id: string;
  schemaVersion: number;
  stateId: string;
  transitions: Transition[];
}

export interface EventResult {
  accepted: boolean;
  process: ProcessSnapshot;
}

// Strategy (Стратегия). UI использует один интерфейс для двух режимов.
export interface MachineApi {
  start(): Promise<ProcessSnapshot>;
  sendEvent(processId: string, event: string): Promise<EventResult>;
  reloadSchema(source: string): Promise<{ schemaVersion: number }>;
}

export class HttpMachineApi implements MachineApi {
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  start(): Promise<ProcessSnapshot> {
    // Сервер создаёт процесс по актуальной схеме и выдаёт его ID.
    return this.post('/processes');
  }

  sendEvent(processId: string, event: string): Promise<EventResult> {
    // ID позволяет серверу выбрать исполнителя версии этого процесса.
    return this.post('/processes/' + encodeURIComponent(processId) + '/events', { event });
  }

  reloadSchema(source: string): Promise<{ schemaVersion: number }> {
    // Передаём текст схемы. Сервер проверяет его и переключает новые запуски.
    return this.post('/schema', { source });
  }

  private async post<T>(path: string, data?: object): Promise<T> {
    const response = await fetch(this.baseUrl + path, {
      method: 'POST',
      headers: data ? { 'Content-Type': 'application/json' } : undefined,
      body: data ? JSON.stringify(data) : undefined
    });

    if (!response.ok) {
      const error = await response.json().catch(() => null);
      const message = error?.message;
      throw new Error(typeof message === 'string' ? message : 'Ошибка сервера (' + response.status + ').');
    }

    return response.json();
  }
}

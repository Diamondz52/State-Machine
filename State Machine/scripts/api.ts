import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { LocalGateway, SessionNotFoundError } from '../src/local-gateway.js';
import { RevisionRepository } from '../src/revisions.js';
import { errorMessage, validateSchema } from '../src/schema.js';
import type { MachineSchema } from '../src/schema.js';

class RequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }).end(JSON.stringify(value));
}

async function readObject(request: IncomingMessage): Promise<Record<string, unknown>> {
  const mediaType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    throw new RequestError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Передайте тело запроса в JSON.');
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes <= 1024 * 1024) chunks.push(buffer);
  }
  if (bytes > 1024 * 1024) {
    throw new RequestError(413, 'REQUEST_TOO_LARGE', 'Тело запроса превышает 1 МиБ.');
  }

  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'INVALID_JSON', 'В теле запроса некорректный JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new RequestError(400, 'INVALID_BODY', 'Тело запроса должно быть объектом JSON.');
  }
  return body as Record<string, unknown>;
}

function publishedSchema(body: Record<string, unknown>): MachineSchema {
  if (!Object.hasOwn(body, 'schema')) {
    throw new RequestError(400, 'INVALID_BODY', 'Передайте поле schema.');
  }
  try {
    return validateSchema(body.schema);
  } catch (error) {
    throw new RequestError(422, 'INVALID_SCHEMA', errorMessage(error));
  }
}

// Один экземпляр движка на серверный процесс. Хаб хранит отдельный автомат на каждую сессию.
export function createMachineApi(seed: unknown) {
  const stored = new Map<string, string>();
  const gateway = new LocalGateway(new RevisionRepository({
    seed,
    storage: {
      getItem: key => stored.get(key) ?? null,
      setItem: (key, value) => { stored.set(key, value); },
    },
    // В одном процессе синхронное чтение и запись внутри task выполняются без переключения.
    lock: async task => task(),
    makeId: randomUUID,
  }));

  return async (request: IncomingMessage, response: ServerResponse, route: string): Promise<void> => {
    const match = /^\/api\/v1\/sessions\/([A-Za-z0-9_-]{1,128})(?:\/(events|reconnect))?$/.exec(route);
    const sessionId = match?.[1];
    const action = match?.[2];
    const { method } = request;

    try {
      if (route === '/api/v1/schemas/active' || (sessionId && !action)) {
        response.setHeader('Allow', 'GET');
        if (method !== 'GET') throw new RequestError(405, 'METHOD_NOT_ALLOWED', 'Используйте GET.');
        sendJson(response, 200, sessionId ? await gateway.readSession(sessionId) : await gateway.readActive());
        return;
      }

      const publish = route === '/api/v1/schemas';
      const connect = route === '/api/v1/sessions';
      if (!publish && !connect && !action) throw new RequestError(404, 'ROUTE_NOT_FOUND', 'Маршрут не найден.');
      if (method !== 'POST') {
        response.setHeader('Allow', 'POST');
        throw new RequestError(405, 'METHOD_NOT_ALLOWED', 'Используйте POST.');
      }

      const body = await readObject(request);
      if (publish) {
        sendJson(response, 201, await gateway.publish(publishedSchema(body)));
      } else if (action === 'events' && sessionId) {
        if (typeof body.event !== 'string' || typeof body.payloadText !== 'string') {
          throw new RequestError(400, 'INVALID_BODY', 'Поля event и payloadText должны быть строками.');
        }
        const { session } = await gateway.dispatch(sessionId, body.event, body.payloadText);
        sendJson(response, 200, session);
      } else {
        if (Object.keys(body).length) throw new RequestError(400, 'INVALID_BODY', 'Ожидается пустой объект JSON.');
        if (sessionId) sendJson(response, 200, await gateway.reconnect(sessionId));
        else sendJson(response, 201, await gateway.connect());
      }
    } catch (error) {
      if (error instanceof RequestError) {
        sendJson(response, error.status, { error: { code: error.code, message: error.message } });
      } else if (error instanceof SessionNotFoundError) {
        sendJson(response, 404, { error: { code: 'SESSION_NOT_FOUND', message: error.message } });
      } else {
        sendJson(response, 500, { error: { code: 'INTERNAL_ERROR', message: 'Не удалось обработать запрос.' } });
      }
    }
  };
}

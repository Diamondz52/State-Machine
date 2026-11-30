import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

// Сервер раздаёт фронтенд. Режим исполнения задаёт строка apiBaseUrl в config.json.
const files = new Map<string, [string, string]>([
  ['/', ['../../index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['../../index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['../../styles.css', 'text/css; charset=utf-8']],
  ['/src/app.js', ['../src/app.js', 'text/javascript; charset=utf-8']],
  ['/src/graph.js', ['../src/graph.js', 'text/javascript; charset=utf-8']],
  ['/src/schema.js', ['../src/schema.js', 'text/javascript; charset=utf-8']],
  ['/src/machine.js', ['../src/machine.js', 'text/javascript; charset=utf-8']],
  ['/src/revisions.js', ['../src/revisions.js', 'text/javascript; charset=utf-8']],
  ['/src/gateway.js', ['../src/gateway.js', 'text/javascript; charset=utf-8']],
  ['/src/local-gateway.js', ['../src/local-gateway.js', 'text/javascript; charset=utf-8']],
  ['/src/http-gateway.js', ['../src/http-gateway.js', 'text/javascript; charset=utf-8']],
  ['/examples/order-v1.json', ['../../examples/order-v1.json', 'application/json; charset=utf-8']],
  ['/examples/order-v2.json', ['../../examples/order-v2.json', 'application/json; charset=utf-8']],
]);

const port = Number(process.env.STATE_MACHINE_PORT ?? 5173);
const host = '127.0.0.1';
const config = JSON.stringify({ apiBaseUrl: process.env.STATE_MACHINE_API_BASE_URL?.trim() ?? '' });
const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  const route = (request.url ?? '').split('?')[0];
  if (route === '/config.json') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(request.method === 'HEAD' ? undefined : config);
    return;
  }
  const entry = files.get(route);
  if (!entry) {
    response.writeHead(404).end();
    return;
  }

  const [path, type] = entry;
  try {
    const content = await readFile(new URL(path, import.meta.url));
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch {
    response.writeHead(500).end();
  }
});

server.listen(port, host, () => {
  const address = server.address();
  if (address && typeof address === 'object') console.log(`State Machine · http://${host}:${address.port}`);
});

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createMachineApi } from './api.js';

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
  ['/docs/BACKEND_HANDOFF.md', ['../../docs/BACKEND_HANDOFF.md', 'text/markdown; charset=utf-8']],
  ['/docs/openapi.json', ['../../docs/openapi.json', 'application/json; charset=utf-8']],
]);

const port = Number(process.env.STATE_MACHINE_PORT ?? 5173);
const host = '127.0.0.1';
const bundledApi = process.argv.includes('--with-api')
  ? createMachineApi(JSON.parse(await readFile(new URL('../../examples/order-v1.json', import.meta.url), 'utf8')))
  : undefined;
const apiBaseUrl = bundledApi ? '/api/v1' : process.env.STATE_MACHINE_API_BASE_URL?.trim() ?? '';
const config = JSON.stringify({ apiBaseUrl });
const server = createServer(async (request, response) => {
  const route = (request.url ?? '').split('?')[0];
  if (bundledApi && (route === '/api/v1' || route.startsWith('/api/v1/'))) {
    await bundledApi(request, response, route);
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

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

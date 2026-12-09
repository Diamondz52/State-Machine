import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

// Локальная раздача собранных файлов. API машины здесь отсутствует.
const contentTypes = new Map([
  ['.html', 'text/html'],
  ['.css', 'text/css'],
  ['.js', 'text/javascript']
]);
const port = Number(process.env.PORT ?? 5173);
const host = '127.0.0.1';

createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  const file = pathname === '/' ? 'index.html' : basename(pathname);
  const contentType = contentTypes.get(extname(file));

  if (!contentType || (pathname !== '/' && pathname !== '/' + file)) {
    response.writeHead(404).end();
    return;
  }

  try {
    const body = await readFile(join('dist', file));
    response.writeHead(200, {
      'Content-Type': contentType + '; charset=utf-8',
      'Cache-Control': 'no-store'
    }).end(body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(port, host, () => {
  console.log('Откройте http://' + host + ':' + port);
});

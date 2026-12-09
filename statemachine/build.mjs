import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

// Сборка без зависимостей. Браузер получает обычные JS-модули.
await mkdir('dist', { recursive: true });
await cp('public', 'dist', { recursive: true });
for (const file of await readdir('src')) {
  if (!file.endsWith('.ts')) continue;
  const source = await readFile('src/' + file, 'utf8');
  await writeFile('dist/' + file.replace(/\.ts$/, '.js'), stripTypeScriptTypes(source));
}

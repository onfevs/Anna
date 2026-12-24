import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Vercel recibe includeFiles como un único patrón de texto', async () => {
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const pattern = config.functions['api/index.js'].includeFiles;
  assert.equal(typeof pattern, 'string');
  for (const dependency of ['@tesseract.js-data/spa', 'tesseract.js', 'tesseract.js-core', '@napi-rs/canvas']) {
    assert.ok(pattern.includes(dependency), dependency);
  }
});

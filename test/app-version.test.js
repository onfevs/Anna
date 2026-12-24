import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import packageInfo from '../package.json' with { type: 'json' };
import { APP_VERSION } from '../lib/version.js';
import app from '../lib/app.js';

test('la versión visible y la del servicio provienen del paquete', async () => {
  assert.equal(APP_VERSION, packageInfo.version);
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /class="app-version-badge" data-app-version/);
  assert.doesNotMatch(html, /ANNA Monitor v\d/);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal((await response.json()).version, packageInfo.version);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

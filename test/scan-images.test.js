import test from 'node:test';
import assert from 'node:assert/strict';
import app from '../lib/app.js';

test('rechaza dominios ajenos y lotes de imágenes inválidos', async () => {
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/scan-images`;
  try {
    for (const body of [
      { url: 'https://example.com/a.pdf', pages: [1], titles: ['FAF-143'] },
      { url: 'https://www.anm.gov.co/a.pdf', pages: [1, 2, 3, 4], titles: ['FAF-143'] },
      { url: 'https://www.anm.gov.co/a.pdf', pages: [1], titles: ['<script>'] }
    ]) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      assert.equal(response.status, 400);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

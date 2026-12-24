import test from 'node:test';
import assert from 'node:assert/strict';
import { ocrMatches } from '../lib/ocr.js';

test('reconoce placas completas en tablas escaneadas', () => {
  const text = 'FAF-143, FAF - 144, FAF-14C\nGE3–11572X';
  for (const title of ['FAF-143', 'FAF-144', 'FAF-14C', 'GE3-11572X']) {
    assert.equal(ocrMatches(text, title), true, title);
  }
});

test('evita coincidencias parciales o vacías', () => {
  assert.equal(ocrMatches('FAF-1430 GE3-11572X', 'FAF-143'), false);
  assert.equal(ocrMatches('GE3-11572X', 'GE3-11572'), false);
  assert.equal(ocrMatches('FAF-143', ''), false);
});

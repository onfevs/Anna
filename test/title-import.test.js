import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOrderedTitleList } from '../src/title-import.js';

test('clasifica los últimos 16 códigos como títulos', () => {
  const codes = Array.from({ length: 18 }, (_, i) => `ABC-${String(i + 1).padStart(3, '0')}`);
  const result = parseOrderedTitleList(codes.join(','));
  assert.equal(result.titles.length, 18);
  assert.equal(result.configs[codes[1]].tipo, 'Aplicación');
  assert.equal(result.configs[codes[2]].tipo, 'Título');
  assert.equal(result.configs[codes.at(-1)].tipo, 'Título');
});

test('rechaza duplicados y deja intactos otros formatos', () => {
  assert.throws(() => parseOrderedTitleList(Array(18).fill('ABC-001').join(',')), /repetidas/);
  assert.equal(parseOrderedTitleList('Placa;Titular;Tipo'), null);
});

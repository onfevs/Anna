import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanMineName, loadMineNames, MAX_MINE_NAME_LENGTH } from '../src/mine-names.js';

test('asigna El Alemán a la placa indicada cuando aún no tiene nombre guardado', () => {
  assert.equal(loadMineNames('{}', ['G6139005']).get('G6139005'), 'El Alemán');
  assert.equal(loadMineNames('{}', ['G6-139005']).get('G6-139005'), 'El Alemán');
});

test('conserva cambios y permite quitar el nombre sin restaurar el predeterminado', () => {
  const saved = JSON.stringify({ G6139005: '', 'ABC-123': 'Mina Norte' });
  const names = loadMineNames(saved, ['G6139005', 'ABC-123']);
  assert.equal(names.get('G6139005'), '');
  assert.equal(names.get('ABC-123'), 'Mina Norte');
  assert.equal(loadMineNames(saved, []).get('ABC-123'), 'Mina Norte');
  assert.deepEqual([...loadMineNames('contenido inválido', ['ABC-123'])], []);
});

test('limpia nombres y limita su longitud', () => {
  assert.equal(cleanMineName('  El\n Alemán  '), 'El Alemán');
  assert.equal(cleanMineName('x'.repeat(100)).length, MAX_MINE_NAME_LENGTH);
  assert.equal(cleanMineName({}), '');
});

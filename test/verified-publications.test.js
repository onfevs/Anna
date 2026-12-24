import test from 'node:test';
import assert from 'node:assert/strict';
import { verifiedNotifications } from '../lib/verified-publications.js';

test('recupera el Estado 114 verificado sin ejecutar OCR', () => {
  for (const [title, page] of [['FAF-143', '4'], ['FAF-144', '4'], ['FAF-14C', '4'], ['GE3-11572X', '5']]) {
    const [notification] = verifiedNotifications(title, 2025);
    assert.equal(notification['Número'], '114');
    assert.equal(notification['Página del PDF'], page);
    assert.equal(notification['Punto atención regional'], 'Cali');
  }
  assert.deepEqual(verifiedNotifications('FAF-1430', 2025), []);
  assert.deepEqual(verifiedNotifications('FAF-143', 2027), []);
});

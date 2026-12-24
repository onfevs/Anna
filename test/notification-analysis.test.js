import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDisposition, dispositionText, addCalendarMonths, estimateDeadline, termLabel } from '../lib/notification-analysis.js';
import { verifiedNotifications } from '../lib/verified-publications.js';

test('el requerimiento de celdas conserva el mes y su origen', () => {
  const [notification] = verifiedNotifications('FAF-143', 2025);
  const { action, terms } = analyzeDisposition(notification['Detalle informado']);
  assert.match(action, /adicionar o devolver/);
  assert.deepEqual(terms, [{ amount: 1, unit: 'month', kind: '', basis: 'notification' }]);
  assert.equal(termLabel(terms[0]), '1 mes');
  assert.deepEqual(estimateDeadline('2026-12-24', terms[0]), {
    nominal: '2027-01-24', adjusted: '2027-01-25'
  });
});

test('no extrae fechas ni plazos de referencias de otros campos', () => {
  assert.deepEqual(analyzeDisposition('Placa verificada en la página indicada del Estado oficial.'), { action: '', terms: [] });
  assert.deepEqual(analyzeDisposition('Placa localizada en el documento oficial.'), { action: '', terms: [] });
  assert.equal(dispositionText('Estado publicado el 19 de mayo. Placa verificada.'), '');
  const text = dispositionText('Antecedentes del 19 de mayo. RESUELVE: Requerir la entrega en el término de diez (10) días hábiles desde la notificación.');
  assert.deepEqual(analyzeDisposition(text).terms, [{ amount: 10, unit: 'day', kind: 'business', basis: 'notification' }]);
});

test('distingue días calendario y hábiles y considera festivos nacionales', () => {
  assert.deepEqual(estimateDeadline('2026-12-24', { amount: 2, unit: 'day', kind: 'business' }), {
    nominal: '2026-12-29', adjusted: '2026-12-29'
  });
  assert.deepEqual(estimateDeadline('2026-12-24', { amount: 2, unit: 'day', kind: 'calendar' }), {
    nominal: '2026-12-26', adjusted: '2026-12-26'
  });
  assert.equal(estimateDeadline('2026-12-24', { amount: 30, unit: 'day', kind: '' }), null);
  assert.equal(addCalendarMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addCalendarMonths('2026-02-30', 1), null);
});

test('no inventa plazos por mencionar celdas ni acepta cantidades contradictorias', () => {
  assert.deepEqual(analyzeDisposition('Se informa sobre las celdas parcialmente ocupadas.').terms, []);
  assert.deepEqual(analyzeDisposition('Requerir respuesta en el término de dos (3) meses.').terms, []);
  assert.equal(verifiedNotifications('FAF-144', 2025)[0]['Detalle informado'], undefined);
});

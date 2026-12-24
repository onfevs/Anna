import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeDisposition, dispositionText, addCalendarMonths, estimateDeadline, termLabel, buildDeadlineSummary,
  isPlaceholderSummary, isLegacyGeneratedSummary
} from '../lib/notification-analysis.js';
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

test('descarta placeholders y resúmenes fabricados por el lector anterior', () => {
  const [faf143] = verifiedNotifications('FAF-143', 2025);
  assert.equal(isPlaceholderSummary('Placa verificada en la página indicada del Estado oficial.'), true);
  assert.equal(isPlaceholderSummary('Placa localizada en la publicación oficial.'), true);
  assert.equal(isPlaceholderSummary(faf143['Detalle informado']), false);
  assert.equal(isLegacyGeneratedSummary(faf143['Detalle informado']), false);
  assert.equal(isLegacyGeneratedSummary(
    'Auto PARME No. 2420: REQUERIR a los titulares mineros relacionados para que manifiesten su interés de adicionar o devolver las porciones de celdas parcialmente ocupadas, dentro del término de un (1) mes.'
  ), true);
});

test('reconoce el origen del plazo antes del término y evita falsos positivos', () => {
  assert.deepEqual(
    analyzeDisposition('REQUERIR dentro del día siguiente a la notificación en el término de diez (10) días hábiles.').terms,
    [{ amount: 10, unit: 'day', kind: 'business', basis: 'notification-next' }]
  );
  assert.deepEqual(
    analyzeDisposition('A partir de la notificación, el titular contará con quince (15) días para allegar documentos.').terms,
    [{ amount: 15, unit: 'day', kind: '', basis: 'notification' }]
  );
  assert.deepEqual(
    analyzeDisposition('Conforme al artículo 30 de la Ley 142 de 1994 y a la Resolución 3361 de 2025, informe sobre las celdas.').terms,
    []
  );
});

test('restaura la estructura anterior del plazo con vencimiento y contador', () => {
  const { terms } = analyzeDisposition('RESUELVE: REQUERIR al titular que dentro del término de treinta (30) días desde la publicación presente respuesta.');
  assert.deepEqual(terms, [{ amount: 30, unit: 'day', kind: '', basis: 'publication' }]);

  const overdue = buildDeadlineSummary({ terms, publicationDate: '2026-05-19', today: '2026-07-01' });
  assert.match(overdue.html, /<strong>Plazo detectado:<\/strong> 30 días desde la publicación del 19 de may de 2026\./);
  assert.match(overdue.html, /<li>Si son <strong>días calendario<\/strong>: <span class="overdue">¡Vencido!<\/span> \(era el 18 de jun de 2026\)\.<\/li>/);
  assert.match(overdue.html, /<li>Si son <strong>días hábiles<\/strong>: <span class="overdue">¡Vencido!<\/span> \(era el 30 de jun de 2026\)\.<\/li>/);
  assert.match(overdue.html, /Las fechas exactas pueden variar por festivos de ley\./);
  assert.equal(overdue.plain, 'Plazo: 30 días desde la publicación del 19 de may de 2026. Calendario: vencido (18 de jun de 2026). Hábiles: vencido (30 de jun de 2026).');

  const upcoming = buildDeadlineSummary({ terms, publicationDate: '2026-05-19', today: '2026-06-01' });
  assert.match(upcoming.html, /Si son <strong>días calendario<\/strong>: vence aprox\. el <strong>18 de jun de 2026<\/strong> \(faltan 17 días\)\./);
  assert.match(upcoming.html, /Si son <strong>días hábiles<\/strong>: vence aprox\. el <strong>30 de jun de 2026<\/strong> \(faltan 29 días\)\./);
  assert.doesNotMatch(upcoming.html, /class="overdue"/);

  const dueToday = buildDeadlineSummary({ terms, publicationDate: '2026-05-19', today: '2026-06-18' });
  assert.match(dueToday.html, /Si son <strong>días calendario<\/strong>: vence hoy <strong>18 de jun de 2026<\/strong> \(último día\)\./);

  const oneLeft = buildDeadlineSummary({
    terms: [{ amount: 1, unit: 'day', kind: 'calendar', basis: 'publication' }],
    publicationDate: '2026-05-19',
    today: '2026-05-19'
  });
  assert.match(oneLeft.html, /vence aprox\. el <strong>20 de may de 2026<\/strong> \(falta 1 día\)\./);
  assert.match(oneLeft.plain, /vence 20 de may de 2026 \(falta 1 día\)/);
  assert.doesNotMatch(oneLeft.html, /último día/);
});

test('FAF-143 muestra el mes de fecha a fecha y el siguiente día hábil', () => {
  const [notification] = verifiedNotifications('FAF-143', 2025);
  const { terms } = analyzeDisposition(notification['Detalle informado']);
  const summary = buildDeadlineSummary({
    terms,
    publicationDate: '2026-12-24',
    isStateNotification: true,
    today: '2026-12-24'
  });
  assert.match(summary.html, /<strong>Plazo detectado:<\/strong> 1 mes desde la publicación del 24 de dic de 2026\./);
  assert.doesNotMatch(summary.html, /aprox\. 30|feb de 2027/);
  assert.match(summary.html, /De <strong>fecha a fecha<\/strong>: vence el <strong>24 de ene de 2027<\/strong> \(faltan 31 días\)\./);
  assert.match(summary.html, /Siguiente día hábil: vence el <strong>25 de ene de 2027<\/strong> \(faltan 32 días\)\./);
  assert.match(summary.html, /La notificación por estado se entiende surtida el día de publicación \(ANM\)\./);
  assert.match(summary.plain, /Plazo: 1 mes desde la publicación del 24 de dic de 2026\. De fecha a fecha: vence 24 de ene de 2027 \(faltan 31 días\)\./);
});

test('detecta todos los términos de días o meses y distingue su clase', () => {
  assert.deepEqual(
    analyzeDisposition('REQUERIR al titular que dentro del término de un (1) mes y diez (10) días hábiles contados a partir de la notificación presente los documentos.').terms,
    [
      { amount: 1, unit: 'month', kind: '', basis: 'notification' },
      { amount: 10, unit: 'day', kind: 'business', basis: 'notification' }
    ]
  );
  assert.deepEqual(
    analyzeDisposition('REQUERIR al titular que en un plazo no mayor a veinte (20) días presente los documentos.').terms,
    [{ amount: 20, unit: 'day', kind: '', basis: '' }]
  );
  assert.deepEqual(
    analyzeDisposition('REQUERIR al titular que dentro del término de veinticuatro (24) días calendario presente el recurso.').terms,
    [{ amount: 24, unit: 'day', kind: 'calendar', basis: '' }]
  );
  assert.deepEqual(
    analyzeDisposition('REQUERIR al titular que dentro del término de cinco (5) días contados a partir del día siguiente a la publicación presente el recurso.').terms,
    [{ amount: 5, unit: 'day', kind: '', basis: 'publication-next' }]
  );
});

test('los días hábiles explícitos consideran festivos y los calendario trasladan el fin de semana', () => {
  const business = buildDeadlineSummary({
    terms: [{ amount: 2, unit: 'day', kind: 'business', basis: 'publication' }],
    publicationDate: '2026-12-24',
    today: '2026-12-24'
  });
  assert.match(business.html, /<li>Si son <strong>días hábiles<\/strong>: vence aprox\. el <strong>29 de dic de 2026<\/strong> \(faltan 5 días\)\.<\/li>/);
  assert.doesNotMatch(business.html, /días calendario/);

  const calendar = buildDeadlineSummary({
    terms: [{ amount: 2, unit: 'day', kind: 'calendar', basis: 'publication' }],
    publicationDate: '2026-12-24',
    today: '2026-12-24'
  });
  assert.match(calendar.html, /<li>Si son <strong>días calendario<\/strong>: vence aprox\. el <strong>28 de dic de 2026<\/strong> \(faltan 4 días\)\.<\/li>/);
  assert.doesNotMatch(calendar.html, /días hábiles/);
});

test('detecta el plazo de requerimientos por estado como FG2-083', () => {
  const text = 'ARTÍCULO PRIMERO. - REQUERIR a la sociedad proponente ANGLOGOLD ASHANTI COLOMBIA S.A. S. identificada con NIT. No. 830127076-7 actualmente denominada MINEROS TOLIMA S.A.S. , para que dentro del término perentorio de TREINTA (30) DÍAS , contados a partir del día siguiente a la notificación por estado del presente acto administrativo, AJUSTE EL ÁREA, “para eliminar todas las celdas que presenten superposición con el título ARE-THV-08011X en once (11) celdas”.';
  const { terms } = analyzeDisposition(text);
  assert.deepEqual(terms, [{ amount: 30, unit: 'day', kind: '', basis: 'notification-next' }]);
  const summary = buildDeadlineSummary({
    terms,
    publicationDate: '2026-10-02',
    isStateNotification: true,
    today: '2026-12-24'
  });
  assert.match(summary.html, /<strong>Plazo detectado:<\/strong> 30 días desde el día siguiente a la publicación del 02 de oct de 2026\./);
  assert.match(summary.html, /Si son <strong>días calendario<\/strong>: <span class="overdue">¡Vencido!<\/span> \(era el 02 de nov de 2026\)\./);
  assert.match(summary.html, /La notificación por estado se entiende surtida el día de publicación \(ANM\)\./);
});

test('el plazo cuenta desde el día siguiente cuando el texto lo indica', () => {
  const summary = buildDeadlineSummary({
    terms: [{ amount: 5, unit: 'day', kind: '', basis: 'notification-next' }],
    publicationDate: '2026-12-24',
    isStateNotification: true,
    today: '2026-12-24'
  });
  assert.match(summary.html, /<strong>Plazo detectado:<\/strong> 5 días desde el día siguiente a la publicación del 24 de dic de 2026\./);
  assert.match(summary.html, /Si son <strong>días calendario<\/strong>: vence aprox\. el <strong>30 de dic de 2026<\/strong> \(faltan 6 días\)\./);
});

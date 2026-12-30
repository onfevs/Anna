import test from 'node:test';
import assert from 'node:assert/strict';
import { plateInText, parseNotificationsTable } from '../lib/anm.js';
import { matchPlates, safeDocumentUrl, getPublicationPage, clearPublicationCache, isGroupListing } from '../lib/publications.js';
import { filterPublicationRows } from '../src/publications.js';

test('LI9-10591 coincide como placa completa, sin confundir prefijos', () => {
  const plates = 'JJA-16402X, OG2-083617, LI9-10591, B7560005';
  assert.equal(plateInText(plates, 'LI9-10591'), true);
  assert.equal(plateInText(plates, 'LI9-1059'), false);
  assert.deepEqual(matchPlates(plates, ['LI9-10591', 'LI9-1059', 'B7560005']), ['LI9-10591', 'B7560005']);
});

test('reconoce listados grupales que pueden contener placas sin nombrarlas en la fila', () => {
  for (const text of [
    'TITULARES MINEROS',
    'FAF-143, FAF-144 Y VARIOS',
    'VARIOS',
    'AUTO MASIVO',
    '47999',
    'MINERALES CAMINO REAL SAS',
    'NORTEAMÉRICA NORTHERN COLOMBIA'
  ]) {
    assert.equal(isGroupListing(text), true, text);
  }
  assert.equal(isGroupListing('LI9-10591'), false);
  assert.equal(isGroupListing('JJA-16402X, OG2-083617, LI9-10591, B7560005'), false);
});

test('solo admite enlaces oficiales HTTPS', () => {
  assert.equal(safeDocumentUrl('https://evil.example/file.pdf'), '');
  assert.equal(safeDocumentUrl('http://www.anm.gov.co/file.pdf'), '');
  assert.equal(safeDocumentUrl('https://saportalanm.blob.core.windows.net/private/file.pdf'), '');
  assert.ok(safeDocumentUrl('https://saportalanm.blob.core.windows.net/public-files/estado.pdf'));
});

function table(dates, next) {
  const headers = ['Fecha de publicación', 'Placa título minero', 'Tipo notificación', 'Número', 'Punto atención regional', 'Documento'];
  return `<table><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>
    ${dates.map((date, i) => `<tr><td>${date}</td><td>LI9-10591</td><td>Estado</td><td>PARME-087-${i}</td><td>Medellín</td><td><a href="https://www.anm.gov.co/test.pdf">PDF</a></td></tr>`).join('')}
    </tbody></table>${next ? '<a rel="next" href="?page=1">Siguiente</a>' : ''}`;
}

test('busca el mes de publicación y pagina sin usar el mes de liberación', async () => {
  const originalFetch = globalThis.fetch;
  const dates = [
    ['2026-12-24', '2026-10-01'],
    ['2026-06-30', '2026-06-29'],
    ['2026-06-01', '2026-05-31'],
    ['2026-01-30']
  ];
  try {
    clearPublicationCache();
    globalThis.fetch = async (input) => {
      const url = new URL(input);
      assert.equal(url.searchParams.has('field_mes_liberacion_de_area_value'), false);
      const page = Number(url.searchParams.get('page') || 0);
      return new Response(table(dates[page] || [], page < dates.length - 1));
    };
    const first = await getPublicationPage(2026, 6, 0);
    assert.deepEqual(first.rows.map(r => r.date), dates[1]);
    assert.equal(first.hasNext, true);
    const second = await getPublicationPage(2026, 6, 1);
    assert.deepEqual(second.rows.map(r => r.date), ['2026-06-01']);
    assert.equal(second.hasNext, false);
    assert.equal(parseNotificationsTable(table(['2026-12-24'], false)).rows[0]['Placa título minero'], 'LI9-10591');
  } finally {
    globalThis.fetch = originalFetch;
    clearPublicationCache();
  }
});

test('filtra publicaciones por día y ciudad sin alterar el listado completo', () => {
  const rows = [
    { date: '2026-12-31', regional: 'Valledupar', type: 'Estado', number: '1', plates: 'LI9-10591' },
    { date: '2026-12-31', regional: 'Medellín', type: 'Estado', number: '2', plates: 'FAF-143' },
    { date: '2026-12-31', regional: 'Valledupar', type: 'Aviso', number: '3', plates: 'ABC-123' },
    { date: '2026-12-30', regional: 'Valledupar', type: 'Edicto', number: '4', plates: 'XYZ-789' },
  ];
  assert.deepEqual(filterPublicationRows(rows, { day: '2026-12-31', regional: 'Valledupar' }).map(r => r.number), ['1', '3']);
  assert.deepEqual(filterPublicationRows(rows, { day: '2026-12-31' }).map(r => r.number), ['1', '2', '3']);
  assert.deepEqual(filterPublicationRows(rows, { regional: 'Valledupar' }).map(r => r.number), ['1', '3', '4']);
  assert.equal(filterPublicationRows(rows).length, 4);
  assert.equal(filterPublicationRows(rows, { day: '2026-12-31', regional: 'Cali' }).length, 0);
  assert.deepEqual(filterPublicationRows(rows, { day: '2026-12-31', regional: 'Valledupar', query: 'aviso' }).map(r => r.number), ['3']);
});

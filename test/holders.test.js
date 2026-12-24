import test from 'node:test';
import assert from 'node:assert/strict';
import { clearHolderCache, getHolderCatalog, holderMatches, WATCHED_HOLDERS } from '../lib/holders.js';
import { verifiedNotifications } from '../lib/verified-publications.js';
import { loadMineNames } from '../src/mine-names.js';
import { identifyHolder, matchLoadedHolders } from '../src/holder-identity.js';

test('identifica solo placas cargadas y reconoce ambos titulares', () => {
  const loaded = ['IL316201', 'RE3-09563X', 'SKG-09551'];
  const records = [
    { code: 'IL3-16201', kind: 'Título' },
    { code: 'RE3-09563X', kind: 'Solicitud' },
    { code: 'FAF-143', kind: 'Título' },
    { code: 'SKG-09551', kind: 'Solicitud' }
  ];
  const matches = matchLoadedHolders(loaded, records);
  assert.equal(matches.length, 3);
  assert.deepEqual(loaded, ['IL316201', 'RE3-09563X', 'SKG-09551']);
  assert.deepEqual(matches.map(([, r]) => r.kind), ['Título', 'Solicitud', 'Solicitud']);
  assert.equal(identifyHolder('(47999) SOCIEDAD EXPLORACIONES NORTHERN COLOMBIA S.A.S.').id, '47999');
  assert.equal(identifyHolder('(63480) MINERALES CAMINO REAL SAS').id, '63480');
});

test('reconoce nombres públicos con identificadores y puntuación', () => {
  assert.equal(holderMatches('(47999) SOCIEDAD EXPLORACIONES NORTHERN COLOMBIA S.A.S.', WATCHED_HOLDERS[0]), true);
  assert.equal(holderMatches('(63480) MINERALES CAMINO REAL SAS', WATCHED_HOLDERS[1]), true);
  assert.equal(holderMatches('MINERALES CAMINO REALISTA SAS', WATCHED_HOLDERS[1]), false);
});

test('consulta títulos y solicitudes y conserva los resultados parciales ante errores', async () => {
  clearHolderCache();
  const fetcher = async (url) => {
    const layer = new URL(url).pathname;
    if (layer.includes('Titulos_mineros')) return { ok: true, json: async () => ({
      features: [{ attributes: { codigo_exp: 'IL3-16201', solicitante: '(9001937491) SOCIEDAD EXPLORACIONES NORTHERN COLOMBIA S.A.S.' } }]
    }) };
    if (new URL(url).searchParams.get('where').includes('CAMINO REAL')) throw new Error('sin conexión');
    return { ok: true, json: async () => ({
      features: [{ attributes: { codigo_expediente: 'RE3-09563X', solicitantes_o_titulares: '(47999) SOCIEDAD EXPLORACIONES NORTHERN COLOMBIA S.A.S.' } }]
    }) };
  };
  const catalog = await getHolderCatalog({ fetcher });
  assert.equal(catalog.complete, false);
  assert.equal(catalog.records.length, 2);
  assert.equal(catalog.records.find((r) => r.code === 'RE3-09563X').kind, 'Solicitud');
  assert.equal(catalog.warnings.length, 1);
  clearHolderCache();
});

test('conserva ambas clasificaciones cuando la ANM publica el mismo código en las dos capas', async () => {
  clearHolderCache();
  const fetcher = async (url) => {
    const query = new URL(url);
    const northern = query.searchParams.get('where').includes('NORTHERN');
    const title = query.pathname.includes('Titulos_mineros');
    const attributes = title
      ? { codigo_exp: 'IL3-16201', solicitante: '(9001937491) SOCIEDAD EXPLORACIONES NORTHERN COLOMBIA S.A.S.' }
      : { codigo_expediente: 'IL3-16201', solicitantes_o_titulares: '(47999) SOCIEDAD EXPLORACIONES NORTHERN COLOMBIA S.A.S.' };
    return { ok: true, json: async () => ({ features: northern ? [{ attributes }] : [] }) };
  };
  try {
    const catalog = await getHolderCatalog({ fetcher });
    assert.deepEqual(catalog.records[0].kinds, ['Título', 'Solicitud']);
  } finally {
    clearHolderCache();
  }
});

test('Estado 114 incluye IL3-16201 en página 6 y conserva nombres editables', () => {
  const [notification] = verifiedNotifications('IL3-16201', 2025);
  assert.equal(notification['Página del PDF'], '6');
  assert.equal(notification['Punto atención regional'], 'Cali');
  const names = loadMineNames('{"LI9-10591":"Mi nombre"}', ['SGL-09001', 'G6139005', 'IJN-11331', 'LI9-10591']);
  assert.equal(names.get('SGL-09001'), 'Margarita');
  assert.equal(names.get('G6139005'), 'El Alemán');
  assert.equal(names.get('IJN-11331'), 'Guintar Niverengo');
  assert.equal(names.get('LI9-10591'), 'Mi nombre');
});

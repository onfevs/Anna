import { TtlCache, memoize, mapLimit } from './cache.js';
import { WATCHED_HOLDERS, holderMatches } from '../src/holder-identity.js';
export { WATCHED_HOLDERS, holderMatches };

// Identificadores de solicitante publicados por ANNA. La capa de títulos
// puede presentar un identificador diferente, por lo que también se verifica el nombre.
const BASE = 'https://gisanm.anm.gov.co/server/rest/services/Hosted/';
const cache = new TtlCache({ ttlMs: 30 * 60_000, maxEntries: 1 });
const inFlight = new Map();
const layers = [
  { name: 'Titulos_mineros', code: 'codigo_exp', owner: 'solicitante', status: 'estado_exp', kind: 'Título' },
  { name: 'Solicitudes_ARES_ANNA', code: 'codigo_expediente', owner: 'solicitantes_o_titulares', status: 'titulo_estado', kind: 'Solicitud' },
];

async function readLayer(layer, holder, fetcher) {
  const records = [];
  const fields = [layer.code, layer.owner, layer.status].join(',');
  for (let offset = 0; offset < 100_000; offset += 1000) {
    const url = new URL(`${BASE}${layer.name}/FeatureServer/0/query`);
    const params = {
      where: `UPPER(${layer.owner}) LIKE '%${holder.match}%'`,
      outFields: fields, returnGeometry: 'false', f: 'json',
      resultOffset: String(offset), resultRecordCount: '1000',
    };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await fetcher(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('Fuente ANM no disponible');
    const data = await response.json();
    if (data.error || !Array.isArray(data.features)) throw new Error('Respuesta de la ANM no válida');
    for (const feature of data.features) {
      const a = feature.attributes || {};
      const code = String(a[layer.code] || '').trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9-]{2,19}$/.test(code) || !holderMatches(a[layer.owner], holder)) continue;
      records.push({ code, holderId: holder.id, holder: holder.name, kind: layer.kind, kinds: [layer.kind], status: String(a[layer.status] || '') });
    }
    if (!data.exceededTransferLimit && data.features.length < 1000) return records;
    if (!data.features.length) throw new Error('Paginación de la ANM incompleta');
  }
  throw new Error('Se alcanzó el límite de paginación de la ANM');
}

export async function getHolderCatalog({ refresh = false, fetcher = fetch } = {}) {
  if (refresh) cache.clear();
  const catalog = await memoize(cache, inFlight, 'catalog', async () => {
    const jobs = WATCHED_HOLDERS.flatMap((holder) => layers.map((layer) => ({ holder, layer })));
    const results = await mapLimit(jobs, 4, async ({ holder, layer }) => {
      try {
        return { records: await readLayer(layer, holder, fetcher) };
      } catch {
        return { records: [], warning: `${holder.name} · ${layer.kind}: no se pudo completar la consulta.` };
      }
    });
    const byCode = new Map();
    for (const result of results) for (const record of result.records) {
      const previous = byCode.get(record.code);
      if (!previous) byCode.set(record.code, record);
      else {
        previous.kinds = [...new Set([...previous.kinds, ...record.kinds])];
        if (record.kind === 'Título') Object.assign(previous, { kind: record.kind, status: record.status });
      }
    }
    const warnings = results.map((r) => r.warning).filter(Boolean);
    return { records: [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code)), warnings, complete: warnings.length === 0, checkedAt: new Date().toISOString() };
  });
  if (!catalog.complete) cache.clear();
  return catalog;
}

export function clearHolderCache() {
  cache.clear();
}

import { config, getEstadoPage, hasNextPage, parseNotificationsTable } from './anm.js';
import { fetchText, sleep } from './http.js';
import { mapLimit, memoize, TtlCache } from './cache.js';
import { inspectTablePdf, getDirectLinksFromTablePdf, getMassAutoPdfInfo } from './pdf.js';
import { verifiedNotifications } from './verified-publications.js';
import { analyzeDisposition } from './notification-analysis.js';

const pages = new TtlCache({ ttlMs: 10 * 60_000, maxEntries: 200 });
const inFlight = new Map();
const rawPages = new TtlCache({ ttlMs: 10 * 60_000, maxEntries: 500 });
const rawInFlight = new Map();

export function normalizePlate(value) {
  return String(value || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
}

export function matchPlates(text, titles) {
  const tokens = new Set((String(text || '').match(/[a-z0-9]+(?:-[a-z0-9]+)*/gi) || []).map(normalizePlate));
  return titles.filter((title) => tokens.has(normalizePlate(title)));
}

function tokenize(value) {
  return new Set((String(value || '').match(/[a-z0-9]+(?:-[a-z0-9]+)*/gi) || []).map(normalizePlate));
}

// Identifica en el nombre de un auto las placas de la fila que no están cargadas.
// Si el auto roto pertenece únicamente a otras placas, no afecta la búsqueda.
function pointsToForeignPlatesOnly(url, rowPlateTokens, titleTokens) {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    const tokens = tokenize(name);
    const mentioned = [...rowPlateTokens].filter((token) => tokens.has(token));
    return mentioned.length > 0 && mentioned.every((token) => !titleTokens.has(token));
  } catch {
    return false;
  }
}

export function isGroupListing(text) {
  return /titulares|varios|masiv|celdas|interesados|northern\s+colombia|minerales\s+camino\s+real|\b47999\b|\b63480\b/i.test(String(text || ''));
}

export function safeDocumentUrl(raw) {
  try {
    const url = new URL(raw);
    const officialHost = url.hostname === 'www.anm.gov.co' || url.hostname === 'anm.gov.co' ||
      (url.hostname === 'saportalanm.blob.core.windows.net' && url.pathname.startsWith('/public-files/'));
    if (url.protocol !== 'https:' || !officialHost || url.username || url.password || url.port) return '';
    return url.href;
  } catch {
    return '';
  }
}

export function publicationPageUrl(year, month, page) {
  const url = new URL(config.ANM_URL);
  url.searchParams.set('field_fecha_de_publicacion_o_fij_value', String(year));
  if (page > 0) url.searchParams.set('page', String(page));
  return url.href;
}

async function getRawPage(year, page) {
  const key = `${year}-${page}`;
  return memoize(rawPages, rawInFlight, key, async () => {
    const sourceUrl = publicationPageUrl(year, null, page);
    let html = '';
    let parsed = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const url = new URL(sourceUrl);
      if (attempt) {
        await sleep(attempt * 350);
        url.searchParams.set('_anna_retry', String(Date.now()));
      }
      html = await fetchText(url.href);
      const tables = [...html.matchAll(/<table\b[\s\S]*?<\/table>/gi)];
      for (const table of tables) {
        const candidate = parseNotificationsTable(table[0]);
        if (candidate.headers.includes('Fecha de publicación') && candidate.headers.includes('Placa título minero')) {
          parsed = candidate;
          break;
        }
      }
      if (parsed) break;
      const emptyView = /view-tabla-notificaciones-por-avisos/i.test(html) &&
        /name=["']field_fecha_de_publicacion_o_fij_value["']/i.test(html) && tables.length === 0;
      if (emptyView) { parsed = { rows: [] }; break; }
    }
    if (!parsed) throw new Error('La ANM no devolvió una tabla de publicaciones reconocible.');
    const { rows } = parsed;
    return {
      rows: rows.map((row, index) => ({
        index,
        date: row['Fecha de publicación'] || row.Fecha || '',
        type: row['Tipo notificación'] || '',
        number: row['Número'] || row.Numero || '',
        regional: row['Punto atención regional'] || '',
        plates: row['Placa título minero'] || '',
        documentUrl: safeDocumentUrl(row.Documento_url)
      })),
      hasNext: hasNextPage(html) && page < 1000,
      sourceUrl
    };
  });
}

// La ANM ordena por fecha de publicación descendente. Su filtro «mes» corresponde
// a la liberación de área, por lo que localizamos el mes de publicación en sus páginas.
async function firstMonthPage(year, month) {
  const end = `${year}-${String(month).padStart(2, '0')}-31`;
  const reaches = (raw) => raw.rows.length && raw.rows.at(-1).date <= end;
  const first = await getRawPage(year, 0);
  if (reaches(first) || !first.hasNext) return 0;
  let low = 0;
  let high = 1;
  while (high < 1000) {
    const raw = await getRawPage(year, high);
    if (reaches(raw) || !raw.hasNext || !raw.rows.length) break;
    low = high;
    high = Math.min(1000, high * 2);
  }
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    const raw = await getRawPage(year, mid);
    if (reaches(raw) || !raw.hasNext || !raw.rows.length) high = mid;
    else low = mid;
  }
  return high;
}

export async function getPublicationPage(year, month, page, refresh = false) {
  const key = `${year}-${month}-${page}`;
  if (refresh) {
    pages.clear();
    rawPages.clear();
  }
  return memoize(pages, inFlight, key, async () => {
    const start = await firstMonthPage(year, month);
    const sourcePage = Math.min(1000, start + page);
    const raw = await getRawPage(year, sourcePage);
    const prefix = `${year}-${String(month).padStart(2, '0')}`;
    const rows = raw.rows.filter((row) => row.date.startsWith(prefix));
    let hasNext = false;
    if (rows.length && raw.hasNext && sourcePage < 1000) {
      const following = await getRawPage(year, sourcePage + 1);
      hasNext = following.rows.some((row) => row.date.startsWith(prefix));
    }
    return { rows, hasNext, sourceUrl: raw.sourceUrl };
  });
}

export function clearPublicationCache() {
  pages.clear();
  inFlight.clear();
  rawPages.clear();
  rawInFlight.clear();
}

// El listado general permite revisar una publicación una sola vez para todas
// las placas de los titulares, incluidos los autos que no figuran en Drupal.
export async function getHolderPublicationPage(page) {
  const raw = await getEstadoPage('', page);
  const rows = raw.rows.map((row, index) => ({
    index,
    date: row['Fecha de publicación'] || row.Fecha || '',
    type: row['Tipo notificación'] || '',
    number: row['Número'] || row.Numero || '',
    regional: row['Punto atención regional'] || row['Punto de atención regional'] || '',
    plates: row['Placa título minero'] || '',
    documentUrl: safeDocumentUrl(row.Documento_url),
  }));
  return { rows, hasNext: raw.hasNext, minYear: config.MIN_YEAR };
}

// La URL se obtiene de la tabla consultada. El cliente solo envía el índice de fila.
export async function checkPublication(year, month, page, index, titles) {
  const result = await getPublicationPage(year, month, page);
  const row = result.rows.find((item) => item.index === index);
  if (!row) throw new Error('La publicación ya no está disponible en esta página. Actualiza el listado.');
  return checkPublicationRow(row, titles);
}

const isPdfUrl = (url) => /\.pdf(?:$|[?#])/i.test(String(url || ''));

function parsePageList(value) {
  return String(value ?? '')
    .split(/[^0-9]+/)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
}

const emptyHolderDetail = () => ({ matchedDocumentUrl: '', summary: '', autoLabel: '', terms: [], pages: [] });

function detailScore(detail) {
  if (!detail) return -1;
  return (detail.terms?.length ? 4 : 0) + (detail.summary ? 2 : 0) + (detail.matchedDocumentUrl ? 1 : 0);
}

function mergeHolderDetail(current, candidate) {
  if (!candidate) return current;
  const pages = [...new Set([...(current?.pages || []), ...(candidate.pages || [])])].sort((a, b) => a - b);
  if (!current) return { ...emptyHolderDetail(), ...candidate, pages };
  const base = detailScore(candidate) > detailScore(current) ? candidate : current;
  const fallback = base === candidate ? current : candidate;
  const pick = (field) => {
    const primary = base[field];
    const secondary = fallback[field];
    const filled = (value) => Array.isArray(value) ? value.length > 0 : Boolean(String(value ?? '').trim());
    return filled(primary) ? primary : filled(secondary) ? secondary : primary ?? emptyHolderDetail()[field];
  };
  return {
    matchedDocumentUrl: pick('matchedDocumentUrl'),
    summary: pick('summary'),
    autoLabel: pick('autoLabel'),
    terms: pick('terms'),
    pages,
  };
}

export async function checkPublicationRow(row, titles, { deep = false } = {}) {
  const uniqueTitles = [...new Set(titles || [])];
  const listedMatches = new Set(matchPlates(row.plates, uniqueTitles));
  const matches = new Set(listedMatches);
  const details = {};
  let complete = true;

  const setDetail = (title, detail) => {
    details[title] = mergeHolderDetail(details[title], detail);
  };
  const addMatch = (title, detail) => {
    matches.add(title);
    if (detail) setDetail(title, detail);
  };

  // Coincidencias públicas ya verificadas (incluye la página del Estado).
  for (const title of uniqueTitles) {
    const verified = verifiedNotifications(title, 0).filter((n) => n.Documento_url === row.documentUrl);
    if (!verified.length) continue;
    matches.add(title);
    const pages = verified.flatMap((n) => parsePageList(n['Página del PDF']));
    const informed = verified.map((n) => n['Detalle informado']).find(Boolean) || '';
    setDetail(title, {
      matchedDocumentUrl: '',
      summary: informed,
      autoLabel: '',
      terms: informed ? analyzeDisposition(informed, { fragment: true }).terms : [],
      pages,
    });
  }

  const documentUrl = safeDocumentUrl(row.documentUrl || '');
  const groupListing = isGroupListing(row.plates);
  // Sin placa listada, sin fila grupal y sin revisión profunda no hay nada que leer.
  if (!documentUrl || (!groupListing && !deep && listedMatches.size === 0)) {
    for (const title of matches) if (!details[title]) details[title] = emptyHolderDetail();
    return { matches: [...matches], details, complete: true };
  }

  const titleByToken = new Map(uniqueTitles.map((title) => [normalizePlate(title), title]));
  const titleTokens = new Set(titleByToken.keys());
  const rowPlateTokens = new Set([...tokenize(row.plates)]
    .filter((token) => /[a-z]/i.test(token) && /\d/.test(token) && token.length >= 4));
  const readDocument = async (url, { allowForeignFailure = false } = {}) => {
    let info;
    try {
      info = await getMassAutoPdfInfo(url);
    } catch (error) {
      if (allowForeignFailure && pointsToForeignPlatesOnly(url, rowPlateTokens, titleTokens)) {
        console.warn(`[publicaciones] Auto de otra placa no disponible: ${url} (${error.message})`);
        return;
      }
      complete = false;
      console.warn(`[publicaciones] No se pudo leer ${url}: ${error.message}`);
      return;
    }
    for (const [token, title] of titleByToken) {
      if (!info.tokens?.has(token)) continue;
      addMatch(title, {
        matchedDocumentUrl: url,
        summary: info.summary || '',
        autoLabel: info.autoLabel || '',
        terms: Array.isArray(info.terms) ? info.terms : [],
        pages: [],
      });
    }
  };

  if (groupListing || deep) {
    // Fila grupal (o historial): se lee el texto del Estado y todos los autos vinculados.
    await readDocument(documentUrl);
    let links = [];
    try {
      const inspection = await inspectTablePdf(documentUrl);
      links = (inspection.links || []).map(safeDocumentUrl).filter((url) => url && isPdfUrl(url) && url !== documentUrl);
    } catch (error) {
      complete = false;
      console.warn(`[publicaciones] No se pudieron leer los enlaces de ${documentUrl}: ${error.message}`);
    }
    await mapLimit([...new Set(links)], 6, async (url) => {
      await readDocument(url, { allowForeignFailure: true });
    });
  } else {
    // Solo hay placas listadas: se leen los candidatos de la fila para cada
    // placa y los autos masivos enlazados en el Estado.
    const candidates = new Set();
    const directLists = await Promise.all([...listedMatches].map(async (title) => {
      try {
        return await getDirectLinksFromTablePdf(documentUrl, title);
      } catch (error) {
        complete = false;
        console.warn(`[publicaciones] No se pudo leer la tabla de ${documentUrl}: ${error.message}`);
        return [];
      }
    }));
    for (const links of directLists) {
      for (const link of links || []) {
        const url = safeDocumentUrl(link);
        if (url && isPdfUrl(url) && url !== documentUrl) candidates.add(url);
      }
    }
    try {
      const inspection = await inspectTablePdf(documentUrl);
      for (const link of inspection.massLinks || []) {
        const url = safeDocumentUrl(link);
        if (url && isPdfUrl(url) && url !== documentUrl) candidates.add(url);
      }
    } catch (error) {
      complete = false;
      console.warn(`[publicaciones] No se pudieron leer los enlaces de ${documentUrl}: ${error.message}`);
    }
    await mapLimit([...candidates], 6, async (url) => {
      await readDocument(url, { allowForeignFailure: true });
    });
  }

  for (const title of matches) if (!details[title]) details[title] = emptyHolderDetail();
  return { matches: [...matches], details, complete };
}

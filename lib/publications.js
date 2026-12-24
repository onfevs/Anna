import { config, getEstadoPage, hasNextPage, parseNotificationsTable } from './anm.js';
import { fetchText, sleep } from './http.js';
import { mapLimit, memoize, TtlCache } from './cache.js';
import { inspectTablePdf, getMassAutoPdfInfo, autoLinksForTitles, namedAutoLinksForTitles } from './pdf.js';
import { verifiedNotifications } from './verified-publications.js';

const pages = new TtlCache({ ttlMs: 10 * 60_000, maxEntries: 200 });
const inFlight = new Map();
const rawPages = new TtlCache({ ttlMs: 10 * 60_000, maxEntries: 500 });
const rawInFlight = new Map();
const MAX_LINKS_TO_CHECK = 25;

export function normalizePlate(value) {
  return String(value || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
}

export function matchPlates(text, titles) {
  const tokens = new Set((String(text || '').match(/[a-z0-9]+(?:-[a-z0-9]+)*/gi) || []).map(normalizePlate));
  return titles.filter((title) => tokens.has(normalizePlate(title)));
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

export async function checkPublicationRow(row, titles, { namedLinksOnly = false } = {}) {
  const matches = new Set(matchPlates(row.plates, titles));
  for (const title of titles) {
    if (verifiedNotifications(title, 0).some((n) => n.Documento_url === row.documentUrl)) matches.add(title);
  }
  if (titles.length && matches.size === titles.length) return { matches: [...matches], complete: true };
  let complete = Boolean(row.documentUrl);
  if (row.documentUrl) {
    try {
      const info = await getMassAutoPdfInfo(row.documentUrl);
      complete = complete && info.complete;
      for (const title of titles) if (info.tokens.has(normalizePlate(title))) matches.add(title);
    } catch {
      complete = false;
    }
    try {
      const inspection = await inspectTablePdf(row.documentUrl);
      if (!inspection.complete) complete = false;
      // Prioriza los enlaces relevantes y revisa también los demás autos del Estado.
      const links = namedLinksOnly
        ? namedAutoLinksForTitles(inspection, titles)
        : [...new Set([...autoLinksForTitles(inspection, titles), ...inspection.links])];
      if (namedLinksOnly && inspection.links.some((link) => !links.includes(link))) complete = false;
      if (links.length > MAX_LINKS_TO_CHECK) complete = false;
      await mapLimit(links.slice(0, MAX_LINKS_TO_CHECK), 3, async (link) => {
        const url = safeDocumentUrl(link);
        if (!url) { complete = false; return; }
        try {
          const info = await getMassAutoPdfInfo(url);
          if (!info.complete) complete = false;
          for (const title of titles) if (info.tokens.has(normalizePlate(title))) matches.add(title);
        } catch {
          complete = false;
        }
      });
    } catch {
      complete = false;
    }
  }
  return { matches: [...matches], complete };
}

/**
 * Scraper de notificaciones de la ANM sin navegador (HTTP directo + PDFs).
 *
 * La vista de Drupal de la ANM acepta el filtro por placa vía query string
 * (?field_pla_tit_min_value=...&page=N), así que no hace falta Chromium.
 */

import { TtlCache, mapLimit, memoize } from './cache.js';
import { fetchText } from './http.js';
import {
  clearPdfCaches,
  getDirectLinkFromTablePdf,
  getMassAutoLinksFromTablePdf,
  getMassAutoPdfInfo,
  getMetadataFromUrl,
  massAutoMatchesPlaca,
} from './pdf.js';

const ANM_URL = process.env.ANM_URL || 'https://www.anm.gov.co/notificaciones-por-avisos';
const MIN_YEAR = Number(process.env.MIN_YEAR || 2025);
const MAX_PAGES = Math.max(1, Number(process.env.MAX_PAGES || 10));
const SCRAPE_CONCURRENCY = Math.max(1, Number(process.env.SCRAPE_CONCURRENCY || 4));
const NOTIFICATION_CONCURRENCY = Math.max(1, Number(process.env.NOTIFICATION_CONCURRENCY || 4));
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 15 * 60 * 1000);
const MASS_AUTO_ENABLED = !/^(0|false|no)$/i.test(String(process.env.MASS_AUTO_ENABLED ?? 'true'));
const MASS_AUTO_LOOKBACK_DAYS = Math.max(1, Number(process.env.MASS_AUTO_LOOKBACK_DAYS || 120));
const MASS_AUTO_MAX_ESTADO_PDFS = Math.max(1, Number(process.env.MASS_AUTO_MAX_ESTADO_PDFS || 40));
const MASS_AUTO_CONCURRENCY = Math.max(1, Number(process.env.MASS_AUTO_CONCURRENCY || 4));
const MASS_AUTO_REGIONAL_PAGES = Math.max(1, Number(process.env.MASS_AUTO_REGIONAL_PAGES || 8));
const REGIONAL_ROWS_CACHE_TTL_MS = Number(process.env.REGIONAL_ROWS_CACHE_TTL_MS || 10 * 60 * 1000);

const scrapeCache = new TtlCache({ ttlMs: CACHE_TTL_MS, maxEntries: 400 });
const scrapeInFlight = new Map();
const regionalRowsCache = new TtlCache({ ttlMs: REGIONAL_ROWS_CACHE_TTL_MS, maxEntries: 120 });
const regionalRowsInFlight = new Map();

export const config = {
  ANM_URL,
  MIN_YEAR,
  MAX_PAGES,
  SCRAPE_CONCURRENCY,
  NOTIFICATION_CONCURRENCY,
  CACHE_TTL_MS,
  MASS_AUTO_ENABLED,
  MASS_AUTO_LOOKBACK_DAYS,
  MASS_AUTO_MAX_ESTADO_PDFS,
  MASS_AUTO_CONCURRENCY,
};

export function clearAllCaches() {
  scrapeCache.clear();
  scrapeInFlight.clear();
  regionalRowsCache.clear();
  regionalRowsInFlight.clear();
  clearPdfCaches();
}

// ───────────────────────── HTML helpers ─────────────────────────

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  aacute: 'á',
  eacute: 'é',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  ntilde: 'ñ',
  Aacute: 'Á',
  Eacute: 'É',
  Iacute: 'Í',
  Oacute: 'Ó',
  Uacute: 'Ú',
  Ntilde: 'Ñ',
  uuml: 'ü',
  Uuml: 'Ü',
  ordm: 'º',
  ordf: 'ª',
  laquo: '«',
  raquo: '»',
  ndash: '–',
  mdash: '—',
  hellip: '…',
};

function decodeHtml(text) {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-zA-Z]+);/g, (match, name) => NAMED_ENTITIES[name] ?? match);
}

function htmlToText(html) {
  return decodeHtml(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveUrl(href, base = ANM_URL) {
  const decoded = decodeHtml(href.trim());
  try {
    return new URL(decoded, base).href;
  } catch {
    return decoded;
  }
}

/** Extrae la tabla de resultados de la vista de Drupal a un arreglo de objetos. */
function parseNotificationsTable(html) {
  const headers = [];
  const theadMatch = html.match(/<thead\b[^>]*>([\s\S]*?)<\/thead>/i);
  if (theadMatch) {
    for (const match of theadMatch[1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)) {
      headers.push(htmlToText(match[1]));
    }
  }

  const rows = [];
  const tbodyMatch = html.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/i);
  if (!tbodyMatch) return { headers, rows };

  for (const trMatch of tbodyMatch[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const rowHtml = trMatch[1];
    const cells = [...rowHtml.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (cells.length === 0) continue;

    const row = {};
    cells.forEach((cellHtml, index) => {
      const header = (headers[index] || `col_${index}`).trim();
      let value = htmlToText(cellHtml);
      if (header && value.startsWith(header)) {
        value = value.slice(header.length).trim();
      }
      row[header] = value;

      const linkMatch = cellHtml.match(/<a\b[^>]*href\s*=\s*["']([^"']+)["']/i);
      if (linkMatch) {
        row[`${header}_url`] = resolveUrl(linkMatch[1]);
      }
    });

    rows.push(row);
  }

  return { headers, rows };
}

function extractYear(dateStr) {
  const match = String(dateStr || '').match(/\b(20\d{2})\b/);
  return match ? Number(match[1]) : null;
}

function dateValue(dateStr) {
  const value = new Date(dateStr || 0).getTime();
  return Number.isNaN(value) ? 0 : value;
}

function rowContainsPlaca(row, placa) {
  const needle = placa.toLowerCase();
  return Object.entries(row).some(
    ([key, value]) =>
      !key.endsWith('_url') && typeof value === 'string' && value.toLowerCase().includes(needle)
  );
}

function hasNextPage(html) {
  return /rel\s*=\s*["']next["']/i.test(html);
}

function extractNoResultsMessage(html) {
  const match = html.match(
    /<(?:div|p|span)\b[^>]*class\s*=\s*["'][^"']*\b(?:view-empty|views-empty|empty)\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|p|span)>/i
  );
  return match ? htmlToText(match[1]) : '';
}

function buildPageUrl(placa, page) {
  const params = new URLSearchParams({ field_pla_tit_min_value: placa });
  if (page > 0) params.set('page', String(page));
  return `${ANM_URL}?${params.toString()}`;
}

// ───────────────────────── Scraping ─────────────────────────

async function fetchNotificationRows(placa) {
  const rows = [];
  const seen = new Set();
  const regionals = new Set();
  let noResultsMessage = '';

  for (let page = 0; page < MAX_PAGES; page++) {
    const html = await fetchText(buildPageUrl(placa, page));
    if (page === 0) noResultsMessage = extractNoResultsMessage(html);

    const parsed = parseNotificationsTable(html);
    if (parsed.rows.length === 0) break;

    let allOlderThanMinYear = true;

    for (const row of parsed.rows) {
      const year = extractYear(row['Fecha de publicación'] || row['Fecha']);
      if (year === null || year >= MIN_YEAR) allOlderThanMinYear = false;

      if (!rowContainsPlaca(row, placa)) continue;

      const regional = (row['Punto atención regional'] || '').trim();
      if (regional) regionals.add(regional);

      if (year !== null && year < MIN_YEAR) continue;

      const key = [
        row['Fecha de publicación'] || row['Fecha'] || '',
        row['Número'] || '',
        row['Punto atención regional'] || '',
        row['Documento_url'] || '',
      ].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }

    if (allOlderThanMinYear || !hasNextPage(html)) break;
  }

  rows.sort(
    (a, b) =>
      dateValue(b['Fecha de publicación'] || b['Fecha']) -
      dateValue(a['Fecha de publicación'] || a['Fecha'])
  );

  return { rows, noResultsMessage, regionals: [...regionals] };
}

// ───────────────────────── Autos masivos ─────────────────────────

function regionalSlug(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function buildRegionalRowsUrl(regional, page) {
  const params = new URLSearchParams();
  if (regional) params.set('field_punto_de_atencion_regional_value', regional);
  if (page > 0) params.set('page', String(page));
  const query = params.toString();
  return query ? `${ANM_URL}?${query}` : ANM_URL;
}

/**
 * Obtiene los Estados recientes de las regionales donde aparece la placa.
 * Cada Estado es un PDF que puede contener filas de "AUTO MASIVO" con enlaces
 * a autos que afectan muchas placas adicionales.
 */
async function getRecentEstadoRows(regionals) {
  const slugs = [...new Set((regionals || []).map(regionalSlug).filter(Boolean))].sort();
  const cutoffDate = new Date(Date.now() - MASS_AUTO_LOOKBACK_DAYS * 86400000)
    .toISOString()
    .slice(0, 10);
  const cacheKey = `${slugs.join(',') || '*'}|${cutoffDate}|${MASS_AUTO_MAX_ESTADO_PDFS}`;

  return memoize(regionalRowsCache, regionalRowsInFlight, cacheKey, async () => {
    const collected = new Map();
    const targets = slugs.length > 0 ? slugs : [''];

    for (const slug of targets) {
      for (let page = 0; page < MASS_AUTO_REGIONAL_PAGES; page++) {
        const html = await fetchText(buildRegionalRowsUrl(slug, page));
        const parsed = parseNotificationsTable(html);
        if (parsed.rows.length === 0) break;

        let reachedOlder = false;
        for (const row of parsed.rows) {
          const fecha = row['Fecha de publicación'] || row['Fecha'] || '';
          if (fecha && fecha < cutoffDate) {
            reachedOlder = true;
            continue;
          }

          const tipo = (row['Tipo notificación'] || '').toLowerCase();
          if (!tipo.includes('estado')) continue;

          const docUrl = row['Documento_url'];
          if (!docUrl || !/\.pdf(?:$|\?)/i.test(docUrl)) continue;
          if (!collected.has(docUrl)) collected.set(docUrl, row);
        }

        if (reachedOlder || !hasNextPage(html)) break;
      }
    }

    return [...collected.values()]
      .sort(
        (a, b) =>
          dateValue(b['Fecha de publicación'] || b['Fecha']) -
          dateValue(a['Fecha de publicación'] || a['Fecha'])
      )
      .slice(0, MASS_AUTO_MAX_ESTADO_PDFS);
  });
}

async function findMassAutoNotifications(placa, regionals) {
  if (!MASS_AUTO_ENABLED) return [];

  const estadoRows = await getRecentEstadoRows(regionals);
  if (estadoRows.length === 0) return [];

  const seenLinks = new Set();

  const perEstado = await mapLimit(estadoRows, MASS_AUTO_CONCURRENCY, async (estadoRow) => {
    const docUrl = estadoRow['Documento_url'];
    let massLinks = [];
    try {
      massLinks = await getMassAutoLinksFromTablePdf(docUrl);
    } catch (err) {
      console.warn(`[${placa}] Error revisando Estado ${docUrl}: ${err.message}`);
      return [];
    }

    const found = [];
    for (const massUrl of massLinks) {
      let info;
      try {
        info = await getMassAutoPdfInfo(massUrl);
      } catch (err) {
        console.warn(`[${placa}] Error leyendo auto masivo ${massUrl}: ${err.message}`);
        continue;
      }

      if (!massAutoMatchesPlaca(info, placa)) continue;

      const fecha = estadoRow['Fecha de publicación'] || estadoRow['Fecha'] || '';
      const year = extractYear(fecha);
      if (year !== null && year < MIN_YEAR) continue;

      const dedupeKey = `${fecha}|${massUrl}`;
      if (seenLinks.has(dedupeKey)) continue;
      seenLinks.add(dedupeKey);

      const estadoNum = estadoRow['Número'] || estadoRow['Numero'] || '';
      const autoLabel = info.autoLabel || 'Auto masivo';
      found.push({
        'Fecha de publicación': fecha,
        'Placa título minero': placa,
        'Tipo notificación': 'Auto masivo',
        'Número': `${estadoNum ? `${estadoNum} · ` : ''}${autoLabel}`,
        'Punto atención regional': estadoRow['Punto atención regional'] || '',
        'Documento_url': docUrl,
        'Auto Masivo_url': massUrl,
        'Resumen (Resuelve)': info.summary,
      });
    }

    return found;
  });

  return perEstado.flat();
}

function mapMetadataToNotification(notif, metadata) {
  if (!metadata) return;
  if (metadata.resuelve) notif['Resumen (Resuelve)'] = metadata.resuelve;
  if (metadata.titular) notif['Titular'] = metadata.titular;
  if (metadata.mineral) notif['Mineral'] = metadata.mineral;
  if (metadata.area) notif['Área'] = metadata.area;
  if (metadata.etapa) notif['Etapa'] = metadata.etapa;
  if (metadata.departamento) notif['Departamento'] = metadata.departamento;
  if (metadata.municipio) notif['Municipio'] = metadata.municipio;
  if (metadata.clasificacion) notif['Clasificación'] = metadata.clasificacion;
}

async function doScrape(placa) {
  try {
    const { rows, noResultsMessage, regionals } = await fetchNotificationRows(placa);

    // Los autos masivos no siempre listan la placa en la vista de Drupal.
    // Se buscan en paralelo en los Estados recientes de las regionales de la placa.
    const massPromise = findMassAutoNotifications(placa, regionals).catch((err) => {
      console.warn(`[${placa}] Error buscando autos masivos: ${err.message}`);
      return [];
    });

    const notifications = await mapLimit(rows, NOTIFICATION_CONCURRENCY, async (row) => {
      const notif = { ...row };
      const docUrl = notif['Documento_url'];

      if (docUrl) {
        try {
          const directLink = await getDirectLinkFromTablePdf(docUrl, placa);
          if (directLink) {
            notif['Auto Parme (Directo)_url'] = directLink;
            const metadata = await getMetadataFromUrl(directLink);
            mapMetadataToNotification(notif, metadata);
          }
        } catch (err) {
          console.warn(`[${placa}] Error procesando PDF ${docUrl}: ${err.message}`);
        }
      }

      return notif;
    });

    const massNotifications = await massPromise;
    if (massNotifications.length > 0) {
      const knownUrls = new Set();
      for (const notif of notifications) {
        for (const [key, value] of Object.entries(notif)) {
          if (key.includes('_url') && value) knownUrls.add(value);
        }
      }
      for (const massNotif of massNotifications) {
        const massUrl = massNotif['Auto Masivo_url'];
        if (massUrl && knownUrls.has(massUrl)) continue;
        notifications.push(massNotif);
        if (massUrl) knownUrls.add(massUrl);
      }
      notifications.sort(
        (a, b) =>
          dateValue(b['Fecha de publicación'] || b['Fecha']) -
          dateValue(a['Fecha de publicación'] || a['Fecha'])
      );
    }

    let topTitular = null;
    const topMetadata = {};

    for (const notif of notifications) {
      if (notif['Titular']) topTitular = notif['Titular'];
      if (notif['Mineral']) topMetadata.mineral = notif['Mineral'];
      if (notif['Área']) topMetadata.area = notif['Área'];
      if (notif['Etapa']) topMetadata.etapa = notif['Etapa'];
      if (notif['Departamento']) topMetadata.departamento = notif['Departamento'];
      if (notif['Municipio']) topMetadata.municipio = notif['Municipio'];
      if (notif['Clasificación']) topMetadata.clasificacion = notif['Clasificación'];
    }

    return {
      placa,
      titular: topTitular,
      ...topMetadata,
      notifications,
      noResultsMessage,
      hasNotifications: notifications.length > 0,
      pageText: '',
      currentUrl: buildPageUrl(placa, 0),
      debugInfo: {
        tableCount: 1,
        viewRowCount: rows.length,
      },
      scrapedAt: new Date().toISOString(),
      screenshotPath: null,
    };
  } catch (error) {
    console.error(`Error scraping ${placa}:`, error.message);
    return {
      placa,
      error: error.message,
      notifications: [],
      hasNotifications: false,
      scrapedAt: new Date().toISOString(),
    };
  }
}

export async function scrapeTitle(rawPlaca) {
  const placa = String(rawPlaca || '').toUpperCase().trim();
  if (!placa) {
    throw new Error('Placa requerida');
  }

  const cached = scrapeCache.get(placa);
  if (cached) return cached;

  if (scrapeInFlight.has(placa)) {
    return scrapeInFlight.get(placa);
  }

  const promise = doScrape(placa)
    .then((result) => {
      if (!result.error) {
        scrapeCache.set(placa, result);
      }
      return result;
    })
    .finally(() => {
      scrapeInFlight.delete(placa);
    });

  scrapeInFlight.set(placa, promise);
  return promise;
}

export async function scrapeTitles(titles, concurrency = SCRAPE_CONCURRENCY) {
  return mapLimit(titles, concurrency, (title) => scrapeTitle(title));
}

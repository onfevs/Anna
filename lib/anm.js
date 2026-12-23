/**
 * Scraper de notificaciones de la ANM sin navegador (HTTP directo + PDFs).
 *
 * La vista de Drupal de la ANM acepta el filtro por placa vía query string
 * (?field_pla_tit_min_value=...&page=N), así que no hace falta Chromium.
 */

import { TtlCache, mapLimit } from './cache.js';
import { fetchText } from './http.js';
import {
  clearPdfCaches,
  getDirectLinkFromTablePdf,
  getMetadataFromUrl,
} from './pdf.js';

const ANM_URL = process.env.ANM_URL || 'https://www.anm.gov.co/notificaciones-por-avisos';
const MIN_YEAR = Number(process.env.MIN_YEAR || 2025);
const MAX_PAGES = Math.max(1, Number(process.env.MAX_PAGES || 10));
const SCRAPE_CONCURRENCY = Math.max(1, Number(process.env.SCRAPE_CONCURRENCY || 4));
const NOTIFICATION_CONCURRENCY = Math.max(1, Number(process.env.NOTIFICATION_CONCURRENCY || 4));
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 15 * 60 * 1000);

const scrapeCache = new TtlCache({ ttlMs: CACHE_TTL_MS, maxEntries: 400 });
const scrapeInFlight = new Map();

export const config = {
  ANM_URL,
  MIN_YEAR,
  MAX_PAGES,
  SCRAPE_CONCURRENCY,
  NOTIFICATION_CONCURRENCY,
  CACHE_TTL_MS,
};

export function clearAllCaches() {
  scrapeCache.clear();
  scrapeInFlight.clear();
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

  return { rows, noResultsMessage };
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
    const { rows, noResultsMessage } = await fetchNotificationRows(placa);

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

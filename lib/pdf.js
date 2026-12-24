/**
 * Extracción de enlaces directos y metadatos desde los PDFs de la ANM.
 *
 * Usa `unpdf` (build serverless de PDF.js, ~2.5 MB) en lugar de Chromium.
 * Los PDFs de la ANM son compartidos entre muchos títulos, por lo que se
 * cachean por URL.
 */

import { getDocumentProxy, inspectPages } from 'unpdf';
import { TtlCache, memoize } from './cache.js';
import { fetchBuffer } from './http.js';

const PDF_CACHE_TTL_MS = Number(process.env.PDF_CACHE_TTL_MS || 60 * 60 * 1000);
const METADATA_CACHE_TTL_MS = Number(process.env.METADATA_CACHE_TTL_MS || 6 * 60 * 60 * 1000);
const MASS_PDF_CACHE_TTL_MS = Number(process.env.MASS_PDF_CACHE_TTL_MS || METADATA_CACHE_TTL_MS);
const MAX_TABLE_PAGES = Number(process.env.MAX_TABLE_PDF_PAGES || 50);
const MAX_METADATA_PAGES = Number(process.env.MAX_METADATA_PDF_PAGES || 30);
const MAX_MASS_PDF_PAGES = Number(process.env.MAX_MASS_PDF_PAGES || 80);

const tablePdfCache = new TtlCache({ ttlMs: PDF_CACHE_TTL_MS, maxEntries: 250 });
const tablePdfInFlight = new Map();
const metadataCache = new TtlCache({ ttlMs: METADATA_CACHE_TTL_MS, maxEntries: 1000 });
const metadataInFlight = new Map();
const massPdfCache = new TtlCache({ ttlMs: MASS_PDF_CACHE_TTL_MS, maxEntries: 200 });
const massPdfInFlight = new Map();

export function clearPdfCaches() {
  imagePagesCache.clear();
  imagePagesInFlight.clear();
  tablePdfCache.clear();
  tablePdfInFlight.clear();
  metadataCache.clear();
  metadataInFlight.clear();
  massPdfCache.clear();
  massPdfInFlight.clear();
}

async function openPdf(buffer) {
  return getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 });
}

async function closePdf(pdf) {
  try {
    await pdf?.loadingTask?.destroy?.();
  } catch {
    /* ignore */
  }
  try {
    await pdf?.destroy?.();
  } catch {
    /* ignore */
  }
}

/** Parsea un PDF de tabla ("Estado") y guarda filas de texto + links. */
async function parseTablePdf(buffer) {
  const pdf = await openPdf(buffer);
  try {
    const pages = [];
    const totalPages = Math.min(pdf.numPages, MAX_TABLE_PAGES);
    for (let i = 1; i <= totalPages; i++) {
      const page = await pdf.getPage(i);
      const [textContent, annotations] = await Promise.all([
        page.getTextContent(),
        page.getAnnotations(),
      ]);

      // Agrupar items por Y aproximada para reconstruir filas
      const rowsByY = new Map();
      for (const item of textContent.items) {
        if (!item || typeof item.str !== 'string' || !Array.isArray(item.transform)) continue;
        const y = item.transform[5];
        const yApprox = Math.round(y / 5) * 5;
        let row = rowsByY.get(yApprox);
        if (!row) {
          row = { text: '', y };
          rowsByY.set(yApprox, row);
        }
        row.text += item.str;
      }

      const links = annotations
        .filter((a) => a.subtype === 'Link' && a.url)
        .map((a) => ({ url: a.url, rect: a.rect }));

      pages.push({ rows: [...rowsByY.values()], links });
    }
    return { pages, complete: pdf.numPages <= MAX_TABLE_PAGES && pages.some((page) => page.rows.length > 0) };
  } finally {
    await closePdf(pdf);
  }
}

async function loadTablePdf(url) {
  const buffer = await fetchBuffer(url, { accept: 'application/pdf,*/*' });
  try {
    return await parseTablePdf(buffer);
  } catch (err) {
    console.warn(`[pdf] No se pudo parsear tabla ${url}: ${err.message}`);
    // Fallback: buscar URLs embebidas en el texto crudo
    const raw = buffer.toString('latin1');
    const urls = raw.match(/https?:\/\/[^\s"'<>)\]]+/gi) || [];
    return { complete: false, pages: [
      {
        rows: [],
        links: urls.map((u) => ({ url: u, rect: [0, 0, 0, 0] })),
      },
    ] };
  }
}

const normalizeAlnum = (value) => value.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

/**
 * Encuentra en un PDF de tabla el enlace al documento directo (resolución/auto)
 * correspondiente a una placa.
 */
function findDirectLink(pages, placa) {
  const placaClean = normalizeAlnum(placa);

  for (const page of pages) {
    for (const row of page.rows) {
      if (!normalizeAlnum(row.text).includes(placaClean)) continue;

      let closest = null;
      for (const link of page.links) {
        if (!Array.isArray(link.rect)) continue;
        const distance = Math.abs(link.rect[1] - row.y);
        if (!closest || distance < closest.distance) {
          closest = { link, distance };
        }
      }

      if (closest && closest.distance < 150) {
        return closest.link.url;
      }
    }

    // Fallback: si la URL contiene la placa
    for (const link of page.links) {
      if (link.url.toLowerCase().includes(placa.toLowerCase())) {
        return link.url;
      }
    }
  }

  return null;
}

export async function getDirectLinkFromTablePdf(tablePdfUrl, placa) {
  const { pages } = await memoize(tablePdfCache, tablePdfInFlight, tablePdfUrl, () =>
    loadTablePdf(tablePdfUrl)
  );
  return findDirectLink(pages, placa);
}

const normalizeToken = (value) => String(value || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
const MASS_LINK_RE = /masiv|varios|celdas|adici[oó]n|devoluci[oó]n/i;

function decodeUrlSafe(value) {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

function filenameFromUrl(url) {
  try {
    const pathname = new URL(url).pathname;
    const raw = pathname.split('/').pop() || '';
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  } catch {
    return url.split('/').pop() || '';
  }
}

/**
 * Busca en un PDF de tabla ("Estado") los enlaces a autos masivos.
 * Los autos masivos no listan todas las placas en la columna de la vista
 * de Drupal, por lo que hay que revisar las filas y enlaces del PDF.
 */
function findMassLinks(pages, sourceUrl, massOnly = false) {
  const found = new Map();

  for (const page of pages) {
    for (const link of page.links) {
      if (!link || !link.url || link.url === sourceUrl) continue;
      const url = link.url;
      if (!/^https?:\/\//i.test(url)) continue;

      const decoded = decodeUrlSafe(url);
      const filename = filenameFromUrl(decoded).trim();
      // También se revisan autos sin la palabra «masivo» en el nombre.
      if (!/^auto(?:[\s_-]|\d)/i.test(filename)) continue;

      if (massOnly) {
        let nearbyText = '';
        if (Array.isArray(link.rect)) {
          const linkY = (link.rect[1] + link.rect[3]) / 2;
          nearbyText = page.rows.filter((row) => Math.abs(row.y - linkY) <= 28).map((row) => row.text).join(' ');
        }
        if (!MASS_LINK_RE.test(`${decoded} ${nearbyText}`)) continue;
      }

      if (!found.has(url)) found.set(url, url);
    }
  }

  return [...found.values()];
}

export async function getMassAutoLinksFromTablePdf(tablePdfUrl) {
  const inspection = await inspectTablePdf(tablePdfUrl);
  return inspection.links;
}

export async function inspectTablePdf(tablePdfUrl) {
  const { pages, complete } = await memoize(tablePdfCache, tablePdfInFlight, tablePdfUrl, () =>
    loadTablePdf(tablePdfUrl)
  );
  return { links: findMassLinks(pages, tablePdfUrl), massLinks: findMassLinks(pages, tablePdfUrl, true), complete };
}

// Solo se ejecuta cuando el usuario solicita revisar imágenes de un documento.
const imagePagesCache = new TtlCache({ ttlMs: PDF_CACHE_TTL_MS, maxEntries: 150 });
const imagePagesInFlight = new Map();
export async function getPdfImagePages(url) {
  return memoize(imagePagesCache, imagePagesInFlight, url, async () => {
    const pdf = await openPdf(await fetchBuffer(url, { accept: 'application/pdf,*/*' }));
    try {
      const pages = Array.from({ length: Math.min(pdf.numPages, MAX_TABLE_PAGES) }, (_, i) => i + 1);
      const inspection = await inspectPages(pdf, { pages });
      const imagePages = inspection.pages.flatMap((page, index) =>
        page.imageCoverage >= 0.035 && page.imageCount >= 1 ? [pages[index]] : []);
      return {
        pages: imagePages,
        complete: pdf.numPages <= MAX_TABLE_PAGES
      };
    } finally {
      await closePdf(pdf);
    }
  });
}

export function autoLinksForTitles(inspection, titles) {
  const needles = titles.map(normalizeToken).filter(Boolean);
  const links = new Set(inspection.massLinks);
  for (const link of inspection.links) {
    const filename = normalizeToken(filenameFromUrl(link));
    if (needles.some((needle) => filename.includes(needle))) links.add(link);
  }
  return [...links];
}

export function namedAutoLinksForTitles(inspection, titles) {
  const needles = titles.map(normalizeToken).filter(Boolean);
  return inspection.links.filter((link) => {
    const filename = normalizeToken(filenameFromUrl(link));
    return needles.some((needle) => filename.includes(needle));
  });
}

/** Extrae el texto completo reconstruyendo filas igual que la versión anterior. */
async function parseMetadataPdf(buffer) {
  const pdf = await openPdf(buffer);
  try {
    let fullText = '';
    const totalPages = Math.min(pdf.numPages, MAX_METADATA_PAGES);

    for (let i = 1; i <= totalPages; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();

      const items = [...textContent.items].sort((a, b) => {
        if (Math.abs(a.transform[5] - b.transform[5]) > 5) {
          return b.transform[5] - a.transform[5];
        }
        return a.transform[4] - b.transform[4];
      });

      let lastY = null;
      for (const item of items) {
        if (lastY !== null && Math.abs(item.transform[5] - lastY) > 5) {
          fullText += '\n';
        }
        fullText += item.str + ' ';
        lastY = item.transform[5];
      }
    }

    const metadata = { resuelve: null, titular: null, tipo: 'Título' };

    // Extraer RESUELVE / DISPONE / RECOMENDACIONES
    let resMatch = fullText.match(
      /(?:\n|^|\s{3,})(?:R\s*E\s*S\s*U\s*E\s*L\s*V\s*E|D\s*I\s*S\s*P\s*O\s*N\s*E|R\s*E\s*C\s*O\s*M\s*E\s*N\s*D\s*A\s*C\s*I\s*[OÓoó]\s*N\s*E\s*S\s*Y\s*O\s*T\s*R\s*A\s*S\s*D\s*I\s*S\s*P\s*O\s*S\s*I\s*C\s*I\s*[OÓoó]\s*N\s*E\s*S)\s*:?\s*\n?([\s\S]{1,2500})/i
    );
    if (!resMatch) {
      resMatch = fullText.match(
        /(?:D\s*I\s*S\s*P\s*O\s*S\s*I\s*C\s*I\s*[OÓoó]\s*N\s*E\s*S|C\s*O\s*N\s*C\s*L\s*U\s*S\s*I\s*[OÓoó]\s*N\s*E\s*S)\s*:?\s*\n?([\s\S]{1,1500})/i
      );
    }
    if (resMatch && resMatch[1]) {
      let resText = resMatch[1].replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (resText.length > 2400) resText = resText.substring(0, 2400) + '...';
      metadata.resuelve = resText;
    }

    // TITULAR
    const titRegex =
      /TITULAR(?: MINERO)?\s*:?\s*([A-ZÑÁÉÍÓÚ0-9\s.,&'-]{5,150}?)(?=\s*(?:MINERAL|ÁREA|AREA|DEPARTAMENTO|MUNICIPIO|FECHA|C\.C\.|N\.I\.T|NIT|RESOLUCIÓN|AUTO|\n|$))/i;
    const titMatch = fullText.match(titRegex);
    if (titMatch && titMatch[1]) metadata.titular = titMatch[1].trim();

    // MINERAL
    const minRegex =
      /MINERAL(?:ES)?\s*:?\s*([A-ZÑÁÉÍÓÚ0-9\s.,&'-]{3,100}?)(?=\s*(?:ÁREA|AREA|DEPARTAMENTO|MUNICIPIO|FECHA|CONTRATO|ETAPA|CLASIFICACIÓN|\n|$))/i;
    const minMatch = fullText.match(minRegex);
    if (minMatch && minMatch[1]) metadata.mineral = minMatch[1].trim();

    // ÁREA
    const areaRegex = /(?:ÁREA|AREA)\s*:?\s*([0-9.,]+\s*(?:has|ha)?)/i;
    const areaMatch = fullText.match(areaRegex);
    if (areaMatch && areaMatch[1]) metadata.area = areaMatch[1].trim();

    // ETAPA
    const etapaRegex =
      /ETAPA\s*(?:CONTRACTUAL)?\s*:?\s*([A-ZÑÁÉÍÓÚa-zñáéíóú\s]{5,50}?)(?=\s*(?:DEPARTAMENTO|MUNICIPIO|CLASIFICACI[OÓ]N|ÁREA|AREA|MINERAL|\n|$))/i;
    const etapaMatch = fullText.match(etapaRegex);
    if (etapaMatch && etapaMatch[1]) metadata.etapa = etapaMatch[1].trim();

    // DEPARTAMENTO
    const depRegex =
      /DEPARTAMENTO\s*:?\s*([A-ZÑÁÉÍÓÚa-zñáéíóú\s]{3,50}?)(?=\s*(?:MUNICIPIO|ETAPA|CLASIFICACIÓN|ÁREA|AREA|MINERAL|\n|$))/i;
    const depMatch = fullText.match(depRegex);
    if (depMatch && depMatch[1]) metadata.departamento = depMatch[1].trim();

    // MUNICIPIO
    const munRegex =
      /MUNICIPIO\s*:?\s*([A-ZÑÁÉÍÓÚa-zñáéíóú\s,]{3,100}?)(?=\s*(?:ETAPA|DEPARTAMENTO|CLASIFICACIÓN|ÁREA|AREA|MINERAL|\n|$))/i;
    const munMatch = fullText.match(munRegex);
    if (munMatch && munMatch[1]) metadata.municipio = munMatch[1].trim();

    // CLASIFICACIÓN
    const clasifRegex =
      /CLASIFICACI[OÓ]N\s*(?:DE\s*LA\s*MINER[IÍ]A\.?)?\s*:?\s*([A-ZÑÁÉÍÓÚa-zñáéíóú]+)/i;
    const clasifMatch = fullText.match(clasifRegex);
    if (clasifMatch && clasifMatch[1]) metadata.clasificacion = clasifMatch[1].trim();

    // TIPO
    const lowerText = fullText.toLowerCase();
    if (
      lowerText.includes('propuesta de contrato') ||
      lowerText.includes('solicitud de legalización') ||
      lowerText.includes('solicitud')
    ) {
      metadata.tipo = 'Aplicación';
    }

    return metadata;
  } finally {
    await closePdf(pdf);
  }
}

export async function getMetadataFromUrl(pdfUrl) {
  return memoize(metadataCache, metadataInFlight, pdfUrl, async () => {
    const buffer = await fetchBuffer(pdfUrl, { accept: 'application/pdf,*/*' });
    return parseMetadataPdf(buffer);
  });
}

async function extractMassPdfText(pdf) {
  let fullText = '';
  const tokens = new Set();
  let allPagesHaveText = true;
  const totalPages = Math.min(pdf.numPages, MAX_MASS_PDF_PAGES);

  for (let i = 1; i <= totalPages; i++) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    const items = [...textContent.items]
      .filter((item) => item && typeof item.str === 'string' && item.str.trim())
      .sort((a, b) => {
        if (Math.abs(a.transform[5] - b.transform[5]) > 5) {
          return b.transform[5] - a.transform[5];
        }
        return a.transform[4] - b.transform[4];
      });
    if (!items.length) allPagesHaveText = false;

    let lastY = null;
    let previous = null;
    let joined = '';
    for (const item of items) {
      if (lastY !== null && Math.abs(item.transform[5] - lastY) > 5) {
        fullText += '\n';
      }
      fullText += item.str + ' ';
      lastY = item.transform[5];
      for (const part of item.str.match(/[a-z0-9]+(?:-[a-z0-9]+)*/gi) || []) {
        const token = normalizeToken(part);
        if (token) tokens.add(token);
      }
      // Algunos PDF dividen una placa en varios fragmentos del mismo renglón.
      const sameLine = previous && Math.abs(previous.transform[5] - item.transform[5]) <= 3;
      const gap = sameLine ? item.transform[4] - (previous.transform[4] + (previous.width || 0)) : Infinity;
      const adjacent = sameLine && (Math.abs(gap) <= 1.5 || /-$/.test(joined) || /^-/.test(item.str));
      joined = adjacent ? joined + item.str : item.str;
      if (adjacent) {
        for (const part of joined.match(/[a-z0-9]+(?:-[a-z0-9]+)*/gi) || []) tokens.add(normalizeToken(part));
      }
      previous = item;
    }
  }

  return { text: fullText, tokens, allPagesHaveText };
}

function buildMassAutoInfo(fullText, tokens) {
  const flat = fullText.replace(/\s+/g, ' ').trim();
  const autoMatch = flat.match(
    /\bAUTO\s+([A-ZÁÉÍÓÚÑ]{2,8})\s*(?:No\.?|N°|Nº)?\s*(\d+)/i
  );
  const autoLabel = autoMatch
    ? `Auto ${autoMatch[1].toUpperCase()} No. ${autoMatch[2]}`
    : 'Auto masivo';
  const autoNumber = autoMatch?.[2] || '';

  const lower = flat.toLowerCase();
  const isCeldas = /celda|adici[oó]n|devoluci[oó]n|art[ií]culo\s+7\s+de\s+la\s+ley\s+2250|ley\s+2250\s+de\s+2022/.test(
    lower
  );

  let summary;
  if (isCeldas) {
    summary =
      `${autoLabel}: REQUERIR a los titulares mineros relacionados para que manifiesten su interés de adicionar o devolver las porciones de celdas parcialmente ocupadas, dentro del término de un (1) mes contado a partir de la notificación (Art. 7 Ley 2250 de 2022 / Res. 3361 de 2025).`;
  } else {
    const dispositionMatch = flat.match(
      /(?:RESUELVE|DISPONE|DISPONEN|REQUERIR|INFORMAR|ORDENAR)\b[\s\S]{0,900}/i
    );
    summary = (dispositionMatch ? dispositionMatch[0] : flat).replace(/\s+/g, ' ').trim().slice(0, 900);
  }

  return {
    autoLabel,
    autoNumber,
    summary,
    tokens,
  };
}

export async function getMassAutoPdfInfo(pdfUrl) {
  return memoize(massPdfCache, massPdfInFlight, pdfUrl, async () => {
    const buffer = await fetchBuffer(pdfUrl, { accept: 'application/pdf,*/*' });
    const pdf = await openPdf(buffer);
    try {
      const { text, tokens, allPagesHaveText } = await extractMassPdfText(pdf);
      return { ...buildMassAutoInfo(text, tokens), complete: pdf.numPages <= MAX_MASS_PDF_PAGES && allPagesHaveText && Boolean(text.trim()) };
    } finally {
      await closePdf(pdf);
    }
  });
}

export function massAutoMatchesPlaca(info, placa) {
  const token = normalizeToken(placa);
  return Boolean(token && info?.tokens?.has(token));
}

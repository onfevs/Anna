/**
 * Extracción de enlaces directos y metadatos desde los PDFs de la ANM.
 *
 * Usa `unpdf` (build serverless de PDF.js, ~2.5 MB) en lugar de Chromium.
 * Los PDFs de la ANM son compartidos entre muchos títulos, por lo que se
 * cachean por URL.
 */

import { getDocumentProxy } from 'unpdf';
import { TtlCache, memoize } from './cache.js';
import { fetchBuffer } from './http.js';

const PDF_CACHE_TTL_MS = Number(process.env.PDF_CACHE_TTL_MS || 60 * 60 * 1000);
const METADATA_CACHE_TTL_MS = Number(process.env.METADATA_CACHE_TTL_MS || 6 * 60 * 60 * 1000);
const MAX_TABLE_PAGES = Number(process.env.MAX_TABLE_PDF_PAGES || 50);
const MAX_METADATA_PAGES = Number(process.env.MAX_METADATA_PDF_PAGES || 30);

const tablePdfCache = new TtlCache({ ttlMs: PDF_CACHE_TTL_MS, maxEntries: 80 });
const tablePdfInFlight = new Map();
const metadataCache = new TtlCache({ ttlMs: METADATA_CACHE_TTL_MS, maxEntries: 1000 });
const metadataInFlight = new Map();

export function clearPdfCaches() {
  tablePdfCache.clear();
  tablePdfInFlight.clear();
  metadataCache.clear();
  metadataInFlight.clear();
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
    return pages;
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
    return [
      {
        rows: [],
        links: urls.map((u) => ({ url: u, rect: [0, 0, 0, 0] })),
      },
    ];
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
  const pages = await memoize(tablePdfCache, tablePdfInFlight, tablePdfUrl, () =>
    loadTablePdf(tablePdfUrl)
  );
  return findDirectLink(pages, placa);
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

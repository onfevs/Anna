async function request(url, options = {}) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const error = new Error(`La consulta respondió ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

const post = (body, signal) => ({
  method: 'POST', signal,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

const GROUP_LISTING_RE = /titulares|varios|masiv|celdas|interesados|northern\s+colombia|minerales\s+camino\s+real|\b47999\b|\b63480\b/i;
const normalizePlate = (value) => String(value || '').replace(/[^a-z0-9]/gi, '').toUpperCase();

function tokenizePlates(text) {
  return new Set((String(text || '').match(/[a-z0-9]+(?:-[a-z0-9]+)*/gi) || []).map(normalizePlate));
}

// Una fila solo puede contener una coincidencia si lista una placa cargada,
// es un listado grupal o no trae placas. En revisión profunda se revisan todas.
export function rowMightMatch(row, titles, deep = false) {
  if (deep) return true;
  const plates = String(row?.plates || '').trim();
  if (!plates) return true;
  if (GROUP_LISTING_RE.test(plates)) return true;
  const tokens = tokenizePlates(plates);
  return (titles || []).some((title) => tokens.has(normalizePlate(title)));
}

const emptyDetail = () => ({ matchedDocumentUrl: '', summary: '', autoLabel: '', terms: [], pages: [] });

function cleanPages(pages) {
  return [...new Set((pages || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
}

function normalizeDetail(detail, fallbackUrl = '') {
  const value = !detail || Array.isArray(detail) ? { pages: Array.isArray(detail) ? detail : [] } : detail;
  return {
    matchedDocumentUrl: value.matchedDocumentUrl || fallbackUrl || '',
    summary: String(value.summary || '').trim(),
    autoLabel: String(value.autoLabel || '').trim(),
    terms: Array.isArray(value.terms) ? value.terms : [],
    pages: cleanPages(value.pages),
  };
}

function detailScore(detail) {
  return (detail?.terms?.length ? 4 : 0) + (detail?.summary ? 2 : 0) + (detail?.matchedDocumentUrl ? 1 : 0);
}

function mergeDetail(current, candidate) {
  if (!candidate) return current;
  const pages = cleanPages([...(current?.pages || []), ...(candidate.pages || [])]);
  if (!current) return { ...emptyDetail(), ...candidate, pages };
  const base = detailScore(candidate) > detailScore(current) ? candidate : current;
  const fallback = base === candidate ? current : candidate;
  const pick = (field) => {
    const primary = base[field];
    const secondary = fallback[field];
    const filled = (value) => Array.isArray(value) ? value.length > 0 : Boolean(String(value ?? '').trim());
    return filled(primary) ? primary : filled(secondary) ? secondary : emptyDetail()[field];
  };
  return {
    matchedDocumentUrl: pick('matchedDocumentUrl'),
    summary: pick('summary'),
    autoLabel: pick('autoLabel'),
    terms: pick('terms'),
    pages,
  };
}

function setMatch(found, code, detail, fallbackUrl = '') {
  if (!code) return;
  const previous = found.get(code) || emptyDetail();
  found.set(code, mergeDetail(previous, normalizeDetail(detail, fallbackUrl)));
}

// Busca en el listado general de publicaciones de la ANM las filas que pueden
// coincidir con las placas cargadas. Solo se leen PDFs de filas con placa
// listada, filas grupales o revisión profunda; las demás se omiten sin red.
// En modo normal no se ejecuta OCR: la lectura de imágenes se reserva para la
// revisión profunda (deep) solicitada desde el historial.
export async function scanHolderPublications({
  titles, signal, deep = false, targeted = false,
  startPage = 0, maxPages = 5, onMatch, onProgress, onPageComplete, onIncomplete, onChecked
}) {
  const uniqueTitles = [...new Set(titles || [])];
  let checked = 0;
  let incomplete = 0;
  let generalIncomplete = 0;
  let failures = 0;
  let nextPage = startPage;
  let hasMore = true;

  const listedForRow = (row) => {
    const tokens = tokenizePlates(row?.plates);
    return uniqueTitles.filter((title) => tokens.has(normalizePlate(title)));
  };

  for (let page = startPage; page < Math.min(1001, startPage + maxPages) && hasMore; page++) {
    if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
    const listing = await request(`/api/holder-publications/${page}`, { signal });
    const allRows = listing.rows || [];
    const rows = allRows.filter((row) => rowMightMatch(row, uniqueTitles, deep));
    checked += allRows.length - rows.length;
    let next = 0;
    const worker = async () => {
      while (!signal?.aborted) {
        const row = rows[next++];
        if (!row) return;
        const body = { page, index: row.index, documentUrl: row.documentUrl, titles: uniqueTitles, deep };
        try {
          const result = await request('/api/holder-publications/check', post(body, signal));
          let complete = result.complete !== false;
          const found = new Map();
          const relevant = new Set();
          for (const code of result.matches || []) {
            if (!uniqueTitles.includes(code)) continue;
            relevant.add(code);
            setMatch(found, code, result.details?.[code]);
          }
          if (found.size) onMatch?.(row, found);

          if (deep && row.documentUrl) {
            const scanPages = async (url, pages, targetFound, targetRow) => {
              const list = cleanPages(pages);
              let ok = true;
              for (let i = 0; i < list.length; i += 3) {
                const batchPages = list.slice(i, i + 3);
                try {
                  const batch = await request('/api/scan-images', post({ url, pages: batchPages, titles: uniqueTitles }, signal));
                  for (const [code, foundPages] of Object.entries(batch.matches || {})) {
                    if (!uniqueTitles.includes(code)) continue;
                    relevant.add(code);
                    setMatch(targetFound, code, { pages: foundPages });
                  }
                  if (targetFound.size) onMatch?.(targetRow, targetFound);
                } catch (error) {
                  if (signal?.aborted || error.status === 429) throw error;
                  ok = false;
                }
              }
              return ok;
            };

            try {
              const images = await request('/api/holder-publications/image-pages', post(body, signal));
              const parentOk = await scanPages(row.documentUrl, images.pages, found, row);
              complete = complete && parentOk;
              for (const linkedUrl of images.documents || []) {
                let linked;
                try {
                  linked = await request('/api/holder-publications/document', post({ ...body, linkedUrl }, signal));
                } catch (error) {
                  if (signal?.aborted || error.status === 429) throw error;
                  complete = false;
                  continue;
                }
                const linkedRow = { ...row, matchedDocumentUrl: linkedUrl };
                const linkedFound = new Map();
                for (const code of linked.matches || []) {
                  if (!uniqueTitles.includes(code)) continue;
                  relevant.add(code);
                  setMatch(linkedFound, code, linked.details?.[code], linkedUrl);
                }
                if (linkedFound.size) {
                  for (const [code, detail] of linkedFound) setMatch(found, code, detail, linkedUrl);
                  onMatch?.(linkedRow, linkedFound);
                }
                const linkedOk = await scanPages(linkedUrl, linked.pages, linkedFound, linkedRow);
                complete = complete && linkedOk;
              }
            } catch (error) {
              if (signal?.aborted || error.status === 429) throw error;
              complete = false;
            }
          }

          if (!complete) {
            const group = GROUP_LISTING_RE.test(String(row.plates || ''));
            const listed = listedForRow(row);
            const general = targeted && !group && !relevant.size && !listed.length;
            if (general) {
              generalIncomplete++;
              onIncomplete?.(row, { scope: 'general', titles: [] });
            } else {
              incomplete++;
              onIncomplete?.(row, { scope: 'title', titles: relevant.size ? [...relevant] : listed });
            }
          } else {
            onChecked?.(row);
          }
        } catch (error) {
          if (signal?.aborted) throw error;
          if (error.status === 429) throw error;
          failures++;
          const group = GROUP_LISTING_RE.test(String(row.plates || ''));
          const listed = listedForRow(row);
          const general = targeted && !group && !listed.length;
          if (general) generalIncomplete++;
          onIncomplete?.(row, { scope: general ? 'general' : 'title', titles: listed });
        }
        checked++;
        onProgress?.({ page: page + 1, checked, incomplete, generalIncomplete, failures });
      }
    };
    await Promise.all(Array.from({ length: 3 }, () => worker()));
    nextPage = page + 1;
    hasMore = Boolean(listing.hasNext) &&
      allRows.some((r) => !/^\d{4}/.test(r.date) || Number(String(r.date).slice(0, 4)) >= listing.minYear);
    onPageComplete?.({ nextPage, hasMore, incomplete: incomplete + failures + generalIncomplete });
  }
  return { checked, incomplete, generalIncomplete, failures, nextPage, hasMore };
}

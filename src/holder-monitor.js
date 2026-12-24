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

// Una publicación se lee una vez para todas las placas. La revisión de
// páginas escaneadas se reserva para la búsqueda histórica solicitada.
export async function scanHolderPublications({
  titles, signal, deep = false, careful = false, targeted = false, ocrProgress = {},
  onOcrProgress, startPage = 0, maxPages = 5, onMatch, onProgress, onPageComplete, onIncomplete, onChecked
}) {
  let checked = 0;
  let incomplete = 0;
  let generalIncomplete = 0;
  let failures = 0;
  let ocrBudget = careful && !deep ? 36 : Infinity;
  let nextPage = startPage;
  let hasMore = true;
  for (let page = startPage; page < Math.min(1001, startPage + maxPages) && hasMore; page++) {
    if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
    const listing = await request(`/api/holder-publications/${page}`, { signal });
    if (careful && !deep) {
      const codes = titles.map((t) => t.replace(/[^a-z0-9]/gi, '').toUpperCase());
      const priority = (row) => {
        const plateText = String(row.plates || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
        return codes.some((code) => plateText.includes(code)) ? 0
          : /titulares|varios|masiv|celdas|interesados/i.test(row.plates || '') ? 1 : 2;
      };
      listing.rows.sort((a, b) => priority(a) - priority(b));
    }
    let next = 0;
    const worker = async () => {
      while (!signal?.aborted) {
        const row = listing.rows[next++];
        if (!row) return;
        try {
          const body = { page, index: row.index, documentUrl: row.documentUrl, titles, deep };
          const result = await request('/api/holder-publications/check', post(body, signal));
          const matches = new Map(result.matches.map((code) => [code, []]));
          const relevantTitles = new Set(matches.keys());
          if (matches.size) onMatch(row, matches);
          let complete = result.complete;
          const grouped = /titulares|varios|masiv|celdas|interesados/i.test(row.plates || '');
          const holderListed = /northern\s+colombia|minerales\s+camino\s+real|\b47999\b|\b63480\b/i.test(row.plates || '');
          const candidate = !targeted || matches.size > 0 || grouped || holderListed;
          const extraReview = careful && (/estado/i.test(row.type || '') || grouped || matches.size > 0 || (targeted && !result.complete));
          if ((deep || extraReview) && row.documentUrl) {
            const images = await request('/api/holder-publications/image-pages', post(body, signal));
            const readImages = async (url, imagePages, targetRow, found) => {
              let imageComplete = imagePages.complete;
              const candidates = deep ? imagePages.pages : (imagePages.scanCandidates || imagePages.pages);
              const cacheKey = JSON.stringify([url, [...titles].sort()]);
              const cached = targeted && !deep ? (ocrProgress[cacheKey] || {}) : {};
              for (const page of candidates) {
                if (!Array.isArray(cached[page])) continue;
                for (const code of cached[page]) {
                  if (!titles.includes(code)) continue;
                  relevantTitles.add(code);
                  found.set(code, [...new Set([...(found.get(code) || []), page])]);
                }
              }
              if (found.size) onMatch(targetRow, found);
              const remaining = candidates.filter((page) => !Array.isArray(cached[page]));
              const pagesToRead = remaining.slice(0, Math.max(0, Math.min(remaining.length, ocrBudget)));
              if (pagesToRead.length < candidates.length) imageComplete = false;
              if (pagesToRead.length === remaining.length && imagePages.complete) imageComplete = true;
              ocrBudget -= pagesToRead.length;
              for (let i = 0; i < pagesToRead.length; i += 3) {
                const batchPages = pagesToRead.slice(i, i + 3);
                const batch = await request('/api/scan-images', post({
                  url, pages: batchPages, titles
                }, signal));
                imageComplete &&= batch.complete;
                if (targeted && !deep && batch.complete) {
                  const entry = ocrProgress[cacheKey] ||= {};
                  entry.__at = Date.now();
                  for (const page of batchPages) entry[page] = Object.entries(batch.matches)
                    .filter(([, pages]) => pages.includes(page)).map(([code]) => code);
                  onOcrProgress?.(ocrProgress);
                }
                for (const [code, pages] of Object.entries(batch.matches)) {
                  relevantTitles.add(code);
                  found.set(code, [...new Set([...(found.get(code) || []), ...pages])]);
                }
                if (found.size) onMatch(targetRow, found);
              }
              return imageComplete;
            };
            if (targeted && !deep && !candidate) {
              const uncertain = !result.complete || !images.complete || !images.linksComplete ||
                images.pages.length > 0 || images.documents.length > 0;
              if (uncertain) {
                generalIncomplete++;
                onIncomplete?.(row, { scope: 'general' });
              } else onChecked?.(row);
              checked++;
              onProgress?.({ page: page + 1, checked, incomplete, generalIncomplete, failures });
              continue;
            }
            const parentRead = await readImages(row.documentUrl, images, row, matches);
            complete = images.linksComplete && parentRead;
            for (const linkedUrl of images.documents) {
              if (!deep && !grouped && !/masiv|celda/i.test(linkedUrl) &&
                  !titles.some((t) => linkedUrl.replace(/[^a-z0-9]/gi, '').toUpperCase().includes(t.replace(/-/g, '').toUpperCase()))) {
                complete = false;
                continue;
              }
              try {
                const linked = await request('/api/holder-publications/document', post({ ...body, linkedUrl }, signal));
                const linkedRow = { ...row, matchedDocumentUrl: linkedUrl };
                const found = new Map(linked.matches.map((code) => [code, []]));
                for (const code of found.keys()) relevantTitles.add(code);
                if (found.size) onMatch(linkedRow, found);
                const read = await readImages(linkedUrl, linked, linkedRow, found);
                complete = complete && read;
              } catch (error) {
                if (signal?.aborted || error.status === 429) throw error;
                complete = false;
              }
            }
          }
          if (!complete) {
            const relevant = [...relevantTitles];
            if (!targeted || relevant.length) {
              incomplete++;
              onIncomplete?.(row, { scope: 'title', titles: relevant });
            } else {
              generalIncomplete++;
              onIncomplete?.(row, { scope: 'general', titles: [] });
            }
          } else onChecked?.(row);
        } catch (error) {
          if (signal?.aborted) throw error;
          if (error.status === 429) throw error;
          failures++;
          const listed = titles.filter((t) => String(row.plates || '').toUpperCase().includes(t.toUpperCase()));
          if (targeted && !listed.length) generalIncomplete++;
          onIncomplete?.(row, { scope: targeted && !listed.length ? 'general' : 'title', titles: listed });
        }
        checked++;
        onProgress?.({ page: page + 1, checked, incomplete, failures });
      }
    };
    await Promise.all(Array.from({ length: 3 }, worker));
    nextPage = page + 1;
    hasMore = listing.hasNext && listing.rows.some((r) => !/^\d{4}/.test(r.date) || Number(r.date.slice(0, 4)) >= listing.minYear);
    onPageComplete?.({ nextPage, hasMore, incomplete: incomplete + failures + generalIncomplete });
  }
  return { checked, incomplete, generalIncomplete, failures, nextPage, hasMore };
}

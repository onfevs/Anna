import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import { createWorker, PSM } from 'tesseract.js';
import { fetchBuffer } from './http.js';
import { TtlCache, memoize } from './cache.js';

const require = createRequire(import.meta.url);
const languagePath = join(dirname(require.resolve('@tesseract.js-data/spa')), '4.0.0_best_int');
const cache = new TtlCache({ ttlMs: 6 * 60 * 60_000, maxEntries: 150 });
const inFlight = new Map();
const maxPages = Math.max(1, Number(process.env.OCR_MAX_PAGES_PER_PDF || 50));
let queue = Promise.resolve();

export function clearOcrCache() {
  cache.clear();
  inFlight.clear();
}

export function hasOcrResult(url) {
  return Boolean(cache.get(url) || inFlight.has(url));
}

export function ocrMatches(text, title) {
  const normalize = (s) => String(s).replace(/[^a-z0-9]/gi, '').toUpperCase();
  const target = normalize(title);
  if (!target) return false;
  const tokens = String(text).match(/[a-z0-9]+(?:[-–][a-z0-9]+)*/gi) || [];
  const spaced = String(text).match(/[a-z0-9]{2,8}\s*[-–]\s*[a-z0-9]{2,14}/gi) || [];
  return [...tokens, ...spaced].some((token) => normalize(token) === target);
}

export async function getTableOcrInfo(url, imagePages, { batch = false } = {}) {
  const key = batch ? `${url}|${imagePages.join(',')}` : url;
  return memoize(cache, inFlight, key, async () => {
    const work = queue.then(async () => {
      const buffer = await fetchBuffer(url, { accept: 'application/pdf,*/*' });
      const pdf = await getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 });
      let worker;
      try {
        worker = await createWorker('spa', 1, { langPath: languagePath, cacheMethod: 'none' });
        await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
        const pages = [];
        for (const number of imagePages.slice(0, maxPages)) {
          const image = await renderPageAsImage(pdf, number, {
            canvasImport: () => import('@napi-rs/canvas'), scale: 3, format: 'png'
          });
          const { data } = await worker.recognize(Buffer.from(image));
          pages.push({ number, text: data.text, confidence: data.confidence });
        }
        return { pages, complete: imagePages.length <= maxPages && pages.every((p) => p.confidence >= 65) };
      } finally {
        await worker?.terminate();
        await pdf.loadingTask?.destroy?.();
      }
    });
    queue = work.catch(() => undefined);
    return work;
  });
}

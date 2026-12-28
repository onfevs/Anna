import express from 'express';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import bundledTitles from '../titles.json' with { type: 'json' };
import {
  scrapeTitle,
  scrapeTitles,
  clearAllCaches,
  config as scraperConfig,
} from './anm.js';
import { checkPublication, checkPublicationRow, clearPublicationCache, getHolderPublicationPage, getPublicationPage, normalizePlate, safeDocumentUrl } from './publications.js';
import { clearHolderCache, getHolderCatalog, WATCHED_HOLDERS } from './holders.js';
import { getMassAutoPdfInfo, getPdfImagePages, inspectTablePdf } from './pdf.js';
import { APP_VERSION } from './version.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT_DIR = join(__dirname, '..');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.VERCEL ? 1 : process.env.TRUST_PROXY === '1');
app.use(express.json({ limit: '1mb' }));


app.use((req, res, next) => {
  const hostname = (req.hostname || '').toLowerCase();
  const localHost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  if (process.env.NODE_ENV === 'production' && !req.secure && !localHost && req.path !== '/api/health') {
    return res.redirect(308, `https://${req.get('host')}${req.originalUrl}`);
  }
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

const rateBuckets = new Map();
function rateLimit({ windowMs, max, keyPrefix }) {
  return (req, res, next) => {
    const now = Date.now();
    const key = `${keyPrefix}:${req.ip || req.socket.remoteAddress || 'unknown'}`;
    let bucket = rateBuckets.get(key);
    if (!bucket || now >= bucket.resetAt) bucket = { count: 0, resetAt: now + windowMs };
    bucket.count += 1;
    rateBuckets.set(key, bucket);
    if (rateBuckets.size > 10_000) {
      for (const [bucketKey, value] of rateBuckets) if (now >= value.resetAt) rateBuckets.delete(bucketKey);
    }
    if (bucket.count > max) return res.status(429).json({ error: 'Demasiadas solicitudes. Intenta más tarde.' });
    next();
  };
}

app.use('/api', rateLimit({ windowMs: 15 * 60_000, max: 600, keyPrefix: 'api' }), (req, res, next) => {
  if (req.path === '/health') return next();
  const origin = req.get('origin');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin && origin !== `${req.protocol}://${req.get('host')}`) {
    return res.status(403).json({ error: 'Origen no permitido.' });
  }
  next();
});
app.use('/api/scrape', rateLimit({ windowMs: 60_000, max: 120, keyPrefix: 'scrape' }));

// ───────────────────────── Títulos ─────────────────────────

const DEFAULT_TITLES = [
  'FAF-143',
  'FAF-144',
  'FAF-14C',
  'FD5-10K',
  'FD5-10V1',
  'GE3-11571X',
  'GE3-11572X',
  'HB1-103',
  'HB1-105',
  'HH2-12001X',
  'IE7-14541',
  'IE7-14581',
  'IJN-11331',
  'IL3-16181',
  'IL3-16201',
  'SGL-09001',
];

const BUNDLED_TITLES_FILE = join(ROOT_DIR, 'titles.json');
const IS_VERCEL = Boolean(process.env.VERCEL);
const TITLES_FILE =
  process.env.TITLES_FILE || (IS_VERCEL ? '/tmp/anna-titles.json' : BUNDLED_TITLES_FILE);

let titlesMemory = null;

function normalizeTitles(list) {
  const seen = new Set();
  const result = [];
  for (const raw of list) {
    const value = String(raw ?? '').trim();
    if (!value) continue;
    const key = value.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

function readTitlesFile(file) {
  try {
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? normalizeTitles(parsed) : null;
  } catch (error) {
    console.warn(`[titles] No se pudo leer ${file}: ${error.message}`);
    return null;
  }
}

function loadTitles() {
  if (titlesMemory) return titlesMemory;

  const fromDisk = readTitlesFile(TITLES_FILE) || (TITLES_FILE !== BUNDLED_TITLES_FILE ? readTitlesFile(BUNDLED_TITLES_FILE) : null);
  if (fromDisk && fromDisk.length > 0) return fromDisk;

  if (Array.isArray(bundledTitles) && bundledTitles.length > 0) {
    return normalizeTitles(bundledTitles);
  }
  return DEFAULT_TITLES;
}

function saveTitles(titles) {
  const normalized = normalizeTitles(titles);
  titlesMemory = normalized;

  try {
    const dir = dirname(TITLES_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(TITLES_FILE, JSON.stringify(normalized, null, 2));
  } catch (error) {
    // En entornos serverless el disco puede ser de solo lectura; se mantiene en memoria
    console.warn(`[titles] No se pudo guardar en disco (${TITLES_FILE}): ${error.message}`);
  }

  return normalized;
}

// ───────────────────────── API ─────────────────────────

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    version: APP_VERSION,
    service: 'ANNA'
  });
});

app.get('/api/titles', (req, res) => {
  res.json({ titles: loadTitles() });
});

app.get('/api/holders', asyncHandler(async (req, res) => {
  const catalog = await getHolderCatalog({ refresh: req.query.refresh === '1' });
  res.json({ ...catalog, holders: WATCHED_HOLDERS.map(({ id, name }) => ({ id, name })) });
}));

app.get('/api/holder-publications/:page', asyncHandler(async (req, res) => {
  const page = Number(req.params.page);
  if (!Number.isInteger(page) || page < 0 || page > 1000) return res.status(400).json({ error: 'Página inválida.' });
  res.json(await getHolderPublicationPage(page));
}));

app.post('/api/holder-publications/check', asyncHandler(async (req, res) => {
  const { page, index, documentUrl, titles } = req.body || {};
  if (!Number.isInteger(page) || page < 0 || page > 1000 ||
      !Number.isInteger(index) || index < 0 || index > 100 ||
      !Array.isArray(titles) || titles.length > 5000 ||
      titles.some((t) => typeof t !== 'string' || !/^[A-Z0-9][A-Z0-9-]{2,19}$/i.test(t))) {
    return res.status(400).json({ error: 'Consulta inválida.' });
  }
  const listing = await getHolderPublicationPage(page);
  const row = listing.rows.find((r) => r.index === index && r.documentUrl === documentUrl);
  if (!row) return res.status(409).json({ error: 'El listado cambió. Actualiza la página.' });
  const uniqueTitles = [...new Set(titles)];
  const result = await checkPublicationRow(row, uniqueTitles, { deep: Boolean(req.body?.deep) });
  res.json({ row, ...result });
}));

app.post('/api/holder-publications/image-pages', asyncHandler(async (req, res) => {
  const { page, index, documentUrl } = req.body || {};
  if (!Number.isInteger(page) || page < 0 || page > 1000 || !Number.isInteger(index) || index < 0 || index > 100) {
    return res.status(400).json({ error: 'Consulta inválida.' });
  }
  const listing = await getHolderPublicationPage(page);
  const row = listing.rows.find((r) => r.index === index && r.documentUrl === documentUrl);
  if (!row?.documentUrl) return res.status(409).json({ error: 'El listado cambió.' });
  const [images, inspection] = await Promise.all([
    getPdfImagePages(row.documentUrl), inspectTablePdf(row.documentUrl)
  ]);
  const documents = [...new Set(inspection.links
    .map(safeDocumentUrl)
    .filter((url) => url && /\.pdf(?:$|[?#])/i.test(url)))];
  res.json({ ...images, documents: documents.slice(0, 100), linksComplete: inspection.complete && documents.length <= 100 });
}));

app.post('/api/holder-publications/document', asyncHandler(async (req, res) => {
  const { page, index, documentUrl, linkedUrl, titles } = req.body || {};
  if (!Number.isInteger(page) || page < 0 || page > 1000 || !Number.isInteger(index) || index < 0 || index > 100 ||
      !Array.isArray(titles) || titles.length > 5000 ||
      titles.some((t) => typeof t !== 'string' || !/^[A-Z0-9][A-Z0-9-]{2,19}$/i.test(t))) {
    return res.status(400).json({ error: 'Consulta inválida.' });
  }
  const listing = await getHolderPublicationPage(page);
  const row = listing.rows.find((r) => r.index === index && r.documentUrl === documentUrl);
  const url = safeDocumentUrl(linkedUrl);
  if (!row?.documentUrl || !url || !/\.pdf(?:$|[?#])/i.test(url) ||
      !(await inspectTablePdf(row.documentUrl)).links.some((link) => safeDocumentUrl(link) === url)) {
    return res.status(404).json({ error: 'Documento vinculado no disponible.' });
  }
  const [info, images] = await Promise.all([getMassAutoPdfInfo(url), getPdfImagePages(url)]);
  const matches = titles.filter((t) => info.tokens.has(normalizePlate(t)));
  const details = Object.fromEntries(matches.map((title) => [title, {
    matchedDocumentUrl: url,
    summary: info.summary || '',
    autoLabel: info.autoLabel || '',
    terms: Array.isArray(info.terms) ? info.terms : [],
    pages: [],
  }]));
  res.json({ matches, details, ...images });
}));

function publicationPeriod(input) {
  const year = Number(input.year);
  const month = Number(input.month);
  const page = Number(input.page ?? 0);
  if (!Number.isInteger(year) || year < 2020 || year > 2100 ||
      !Number.isInteger(month) || month < 1 || month > 12 ||
      !Number.isInteger(page) || page < 0 || page > 1000) return null;
  return { year, month, page };
}

app.get('/api/publications', asyncHandler(async (req, res) => {
  const period = publicationPeriod(req.query);
  if (!period) return res.status(400).json({ error: 'Vigencia, mes o página no válidos.' });
  const result = await getPublicationPage(period.year, period.month, period.page, req.query.refresh === '1');
  res.json({ ...period, ...result });
}));

app.post('/api/publications/check', asyncHandler(async (req, res) => {
  const period = publicationPeriod(req.body || {});
  const { index, titles } = req.body || {};
  if (!period || !Number.isInteger(index) || index < 0 || index > 100 ||
      !Array.isArray(titles) || titles.length > 5000 ||
      titles.some((title) => typeof title !== 'string' || !/^[A-Z0-9][A-Z0-9-]{2,19}$/i.test(title))) {
    return res.status(400).json({ error: 'Datos de consulta no válidos.' });
  }
  const result = await checkPublication(period.year, period.month, period.page, index, [...new Set(titles)]);
  res.json(result);
}));

app.post('/api/publications/image-pages', asyncHandler(async (req, res) => {
  const period = publicationPeriod(req.body || {});
  const { index } = req.body || {};
  if (!period || !Number.isInteger(index) || index < 0 || index > 100) {
    return res.status(400).json({ error: 'Datos de consulta no válidos.' });
  }
  const publication = await getPublicationPage(period.year, period.month, period.page);
  const url = safeDocumentUrl(publication.rows.find((row) => row.index === index)?.documentUrl);
  if (!url) return res.status(404).json({ error: 'Documento oficial no disponible.' });
  const result = await getPdfImagePages(url);
  res.json({ url, ...result });
}));

app.post('/api/titles', (req, res) => {
  const { titles } = req.body || {};
  if (!Array.isArray(titles) || titles.length > 5000) {
    return res.status(400).json({ error: 'titles debe ser una lista de hasta 5000 placas.' });
  }
  if (titles.some((title) => typeof title !== 'string' || !/^[A-Z0-9][A-Z0-9-]{2,19}$/i.test(title.trim()))) {
    return res.status(400).json({ error: 'Una o más placas tienen un formato no válido.' });
  }
  const saved = saveTitles(titles);
  res.json({ success: true, titles: saved });
});

app.get(
  '/api/scrape/:placa',
  asyncHandler(async (req, res) => {
    const { placa } = req.params;
    if (!/^[A-Z0-9][A-Z0-9-]{2,19}$/i.test(placa || '')) {
      return res.status(400).json({ error: 'Placa inválida' });
    }
    const result = await scrapeTitle(placa, { fresh: req.query.fresh === '1' });
    res.json(result);
  })
);

app.post('/api/scan-images', asyncHandler(async (req, res) => {
  const { url: rawUrl, pages, titles } = req.body || {};
  const url = safeDocumentUrl(rawUrl);
  if (!url || !/\.pdf$/i.test(new URL(url).pathname) || !Array.isArray(pages) || pages.length < 1 || pages.length > 3 ||
      pages.some((n) => !Number.isInteger(n) || n < 1 || n > 500) ||
      !Array.isArray(titles) || titles.length > 5000 ||
      titles.some((t) => typeof t !== 'string' || !/^[A-Z0-9][A-Z0-9-]{2,19}$/i.test(t))) {
    return res.status(400).json({ error: 'Solicitud de lectura inválida.' });
  }
  const inspection = await getPdfImagePages(url);
  if (pages.some((n) => !inspection.pages.includes(n))) {
    return res.status(400).json({ error: 'La página solicitada no contiene imágenes reconocibles.' });
  }
  const { getTableOcrInfo, ocrMatches } = await import('./ocr.js');
  const ocr = await getTableOcrInfo(url, [...new Set(pages)], { batch: true });
  const matches = Object.create(null);
  for (const title of titles) {
    const found = ocr.pages.filter((p) => ocrMatches(p.text, title)).map((p) => p.number);
    if (found.length) matches[title] = found;
  }
  res.json({ matches, complete: ocr.complete });
}));

app.get(
  '/api/scrape-all',
  asyncHandler(async (req, res) => {
    const titles = loadTitles();
    const results = await scrapeTitles(titles, scraperConfig.SCRAPE_CONCURRENCY);
    res.json({
      results,
      totalTitles: titles.length,
      withNotifications: results.filter((r) => r.hasNotifications).length,
      scrapedAt: new Date().toISOString(),
    });
  })
);

app.post('/api/clear-cache', asyncHandler(async (req, res) => {
  clearAllCaches();
  clearPublicationCache();
  clearHolderCache();
  const { clearOcrCache } = await import('./ocr.js');
  clearOcrCache();
  res.json({ success: true, message: 'Cache cleared' });
}));

// 404 JSON para rutas API desconocidas
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API route not found' });
});

// ───────────────────────── Estáticos ─────────────────────────

const DIST_DIR = join(ROOT_DIR, 'dist');

// Cabeceras PWA: el navegador debe revalidar el service worker y el manifest.
app.get('/sw.js', (req, res, next) => {
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.set('Service-Worker-Allowed', '/');
  next();
});
app.get('/manifest.webmanifest', (req, res, next) => {
  res.type('application/manifest+json');
  res.set('Cache-Control', 'public, max-age=0, must-revalidate');
  next();
});

app.use(express.static(DIST_DIR));

// Fallback SPA para desarrollo local / Docker
app.get('/{*path}', (req, res) => {
  const indexPath = join(DIST_DIR, 'index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  res.status(404).json({ error: 'Frontend not built. Run npm run build first.' });
});

// Manejo central de errores
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Ocurrió un error interno. Intenta de nuevo más tarde.' });
});

export default app;
export { loadTitles, saveTitles, TITLES_FILE };

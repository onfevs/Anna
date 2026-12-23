import express from 'express';
import cors from 'cors';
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT_DIR = join(__dirname, '..');

const app = express();
app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '1mb' }));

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
    titles: loadTitles().length,
    version: process.env.npm_package_version || '0.0.0',
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/titles', (req, res) => {
  res.json({ titles: loadTitles() });
});

app.post('/api/titles', (req, res) => {
  const { titles } = req.body || {};
  if (!Array.isArray(titles)) {
    return res.status(400).json({ error: 'titles must be an array' });
  }
  const saved = saveTitles(titles);
  res.json({ success: true, titles: saved });
});

app.get(
  '/api/scrape/:placa',
  asyncHandler(async (req, res) => {
    const { placa } = req.params;
    if (!placa || placa.length > 60) {
      return res.status(400).json({ error: 'Placa inválida' });
    }
    console.log(`Scraping: ${placa}`);
    const result = await scrapeTitle(placa);
    res.json(result);
  })
);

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

app.post('/api/clear-cache', (req, res) => {
  clearAllCaches();
  res.json({ success: true, message: 'Cache cleared' });
});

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

// Compatibilidad con capturas antiguas (ya no se generan capturas nuevas)
const SCREENSHOTS_DIR = join(ROOT_DIR, 'screenshots');
if (fs.existsSync(SCREENSHOTS_DIR)) {
  app.use('/screenshots', express.static(SCREENSHOTS_DIR));
}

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
  res.status(500).json({ error: err.message || 'Internal server error' });
});

export default app;
export { loadTitles, saveTitles, TITLES_FILE };

/**
 * Cliente HTTP con timeout y reintentos para el sitio de la ANM y sus PDFs.
 */

const DEFAULT_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS || 30000);
const DEFAULT_RETRIES = Number(process.env.REQUEST_RETRIES || 2);
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 ANNA-Monitor/2.0';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function fetchBuffer(
  url,
  { timeoutMs = DEFAULT_TIMEOUT_MS, retries = DEFAULT_RETRIES, accept = '*/*' } = {}
) {
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: accept,
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} para ${url}`);
        err.status = res.status;
        // 4xx (excepto timeout/rate limit) no tiene sentido reintentar
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          err.retryable = false;
        }
        throw err;
      }

      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      lastError = err;
      if (err.retryable === false || attempt === retries) break;
      await sleep(400 * (attempt + 1) + Math.floor(Math.random() * 250));
    }
  }

  throw lastError;
}

export async function fetchText(url, options = {}) {
  const buffer = await fetchBuffer(url, {
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    ...options,
  });
  return buffer.toString('utf8');
}

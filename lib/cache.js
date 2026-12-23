/**
 * Utilidades ligeras de caché y concurrencia (sin dependencias).
 */

export class TtlCache {
  constructor({ ttlMs, maxEntries = 500 } = {}) {
    this.ttlMs = ttlMs ?? 15 * 60 * 1000;
    this.maxEntries = maxEntries;
    this.map = new Map();
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (Date.now() - entry.createdAt > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    // Refrescar orden LRU
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, createdAt: Date.now() });
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      this.map.delete(oldestKey);
    }
    return value;
  }

  delete(key) {
    this.map.delete(key);
  }

  clear() {
    this.map.clear();
  }

  get size() {
    return this.map.size;
  }
}

/**
 * Deduplica llamadas async concurrentes y cachea el resultado resuelto.
 * Los errores NO se cachean.
 */
export async function memoize(cache, inFlight, key, fn) {
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  if (inFlight.has(key)) return inFlight.get(key);

  const promise = (async () => {
    const value = await fn();
    cache.set(key, value);
    return value;
  })();

  inFlight.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlight.delete(key);
  }
}

/**
 * Ejecuta `fn` sobre `items` con un máximo de `limit` promesas en paralelo,
 * preservando el orden de los resultados.
 */
export async function mapLimit(items, limit, fn) {
  if (items.length === 0) return [];
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    async () => {
      while (true) {
        const index = nextIndex++;
        if (index >= items.length) return;
        results[index] = await fn(items[index], index);
      }
    }
  );
  await Promise.all(workers);
  return results;
}

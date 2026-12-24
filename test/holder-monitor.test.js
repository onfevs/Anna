import test from 'node:test';
import assert from 'node:assert/strict';
import { scanHolderPublications } from '../src/holder-monitor.js';

test('revisa en grupo, incluye autos vinculados y conserva coincidencias OCR', async () => {
  const original = globalThis.fetch;
  const row = { index: 0, date: '2026-12-24', number: '114', documentUrl: 'https://www.anm.gov.co/estado.pdf' };
  const calls = [];
  const matches = [];
  const checked = [];
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {};
    calls.push(url);
    let data;
    if (url.endsWith('/0')) data = { rows: [row], hasNext: false, minYear: 2025 };
    else if (url.endsWith('/check')) data = { matches: ['IL3-16201'], complete: false };
    else if (url.endsWith('/image-pages')) data = {
      pages: [6], complete: true, linksComplete: true, documents: ['https://www.anm.gov.co/auto.pdf']
    };
    else if (url.endsWith('/document')) data = { matches: [], pages: [2], complete: true };
    else if (url.endsWith('/scan-images')) data = { matches: body.pages[0] === 2 ? { 'RE3-09563X': [2] } : {}, complete: true };
    else throw new Error('Ruta inesperada');
    return { ok: true, json: async () => data };
  };
  try {
    const result = await scanHolderPublications({
      titles: ['IL3-16201', 'RE3-09563X'], deep: true,
      onMatch: (r, found) => matches.push({ url: r.matchedDocumentUrl, codes: [...found.keys()] }),
      onChecked: (r) => checked.push(r.number)
    });
    assert.equal(result.checked, 1);
    assert.equal(result.incomplete, 0);
    assert.deepEqual(checked, ['114']);
    assert.ok(matches.some((m) => m.url?.endsWith('auto.pdf') && m.codes.includes('RE3-09563X')));
    assert.ok(calls.some((url) => url.endsWith('/scan-images')));
  } finally {
    globalThis.fetch = original;
  }
});

test('una publicación fallida queda señalada para revisión', async () => {
  const original = globalThis.fetch;
  const incomplete = [];
  globalThis.fetch = async (url) => url.endsWith('/0')
    ? { ok: true, json: async () => ({ rows: [{ index: 0, date: '2026-12-24', documentUrl: 'https://www.anm.gov.co/a.pdf' }], hasNext: false, minYear: 2025 }) }
    : { ok: false, status: 503 };
  try {
    const result = await scanHolderPublications({ titles: ['IL3-16201'], onMatch: () => {}, onIncomplete: (row) => incomplete.push(row) });
    assert.equal(result.failures, 1);
    assert.equal(incomplete.length, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test('la revisión reforzada lee páginas escaneadas y señala las que exceden el presupuesto', async () => {
  const original = globalThis.fetch;
  const row = { index: 0, type: 'Estado', plates: 'TITULARES MINEROS', date: '2026-12-24', documentUrl: 'https://www.anm.gov.co/estado.pdf' };
  let read = 0;
  const matches = [];
  const incomplete = [];
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {};
    let data;
    if (url.endsWith('/0')) data = { rows: [row], hasNext: false, minYear: 2025 };
    else if (url.endsWith('/check')) data = { matches: [], complete: false };
    else if (url.endsWith('/image-pages')) data = { pages: Array.from({ length: 40 }, (_, i) => i + 1), complete: true, linksComplete: true, documents: [] };
    else if (url.endsWith('/scan-images')) {
      read += body.pages.length;
      data = { matches: body.pages.includes(6) ? { 'IL3-16201': [6] } : {}, complete: true };
    } else throw new Error('Ruta inesperada');
    return { ok: true, json: async () => data };
  };
  try {
    const result = await scanHolderPublications({
      titles: ['IL3-16201'], careful: true,
      onMatch: (_, found) => matches.push(found.get('IL3-16201')),
      onIncomplete: (r) => incomplete.push(r)
    });
    assert.equal(read, 36);
    assert.equal(result.incomplete, 1);
    assert.deepEqual(matches.at(-1), [6]);
    assert.equal(incomplete.length, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test('el reintento por placa continúa el OCR y separa documentos generales', async () => {
  const original = globalThis.fetch;
  const rows = [
    { index: 0, type: 'Estado', plates: 'FAF-144', date: '2026-12-24', documentUrl: 'https://www.anm.gov.co/a.pdf' },
    { index: 1, type: 'Estado', plates: 'ABC-123', date: '2026-12-24', documentUrl: 'https://www.anm.gov.co/b.pdf' }
  ];
  let read = 0;
  const progress = {};
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {};
    let data;
    if (url.endsWith('/0')) data = { rows: structuredClone(rows), hasNext: false, minYear: 2025 };
    else if (url.endsWith('/check')) data = { matches: body.index === 0 ? ['FAF-144'] : [], complete: true };
    else if (url.endsWith('/image-pages')) data = { pages: Array.from({ length: 40 }, (_, i) => i + 1), complete: true, linksComplete: true, documents: [] };
    else if (url.endsWith('/scan-images')) {
      assert.ok(body.url.endsWith('a.pdf'));
      read += body.pages.length;
      data = { matches: {}, complete: true };
    } else throw new Error('Ruta inesperada');
    return { ok: true, json: async () => data };
  };
  try {
    const options = { titles: ['FAF-144'], careful: true, targeted: true, ocrProgress: progress, onMatch: () => {} };
    const first = await scanHolderPublications(options);
    assert.equal(first.incomplete, 1);
    assert.equal(first.generalIncomplete, 1);
    assert.equal(read, 36);
    const second = await scanHolderPublications(options);
    assert.equal(second.incomplete, 0);
    assert.equal(second.generalIncomplete, 1);
    assert.equal(read, 40);
  } finally {
    globalThis.fetch = original;
  }
});

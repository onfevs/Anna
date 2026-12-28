import test from 'node:test';
import assert from 'node:assert/strict';
import { scanHolderPublications, rowMightMatch } from '../src/holder-monitor.js';

test('revisa en profundidad, incluye autos vinculados y conserva detalles y OCR', async () => {
  const original = globalThis.fetch;
  const row = {
    index: 0, date: '2026-12-24', number: '114', plates: 'TITULARES MINEROS',
    documentUrl: 'https://www.anm.gov.co/estado.pdf'
  };
  const calls = [];
  const matches = [];
  const checked = [];
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {};
    calls.push(url);
    let data;
    if (url.endsWith('/0')) data = { rows: [row], hasNext: false, minYear: 2025 };
    else if (url.endsWith('/check')) data = {
      matches: ['IL3-16181'],
      details: {
        'IL3-16181': {
          summary: 'REQUERIR al titular dentro del término de un (1) mes.',
          autoLabel: 'Auto PARC No. 832',
          terms: [{ amount: 1, unit: 'month', kind: '', basis: 'notification' }],
          pages: []
        }
      },
      complete: true
    };
    else if (url.endsWith('/image-pages')) data = {
      pages: [6], complete: true, linksComplete: true, documents: ['https://www.anm.gov.co/auto.pdf']
    };
    else if (url.endsWith('/document')) data = { matches: [], details: {}, pages: [2], complete: true };
    else if (url.endsWith('/scan-images')) data = {
      matches: body.pages[0] === 2 ? { 'RE3-09563X': [2] } : {}, complete: true
    };
    else throw new Error('Ruta inesperada');
    return { ok: true, json: async () => data };
  };
  try {
    const result = await scanHolderPublications({
      titles: ['IL3-16181', 'RE3-09563X'], deep: true,
      onMatch: (r, found) => matches.push({ url: r.matchedDocumentUrl || '', entries: [...found] }),
      onChecked: (r) => checked.push(r.number)
    });
    assert.equal(result.checked, 1);
    assert.equal(result.incomplete, 0);
    assert.equal(result.generalIncomplete, 0);
    assert.deepEqual(checked, ['114']);
    const detail = matches[0].entries.find(([code]) => code === 'IL3-16181')[1];
    assert.equal(detail.autoLabel, 'Auto PARC No. 832');
    assert.deepEqual(detail.terms, [{ amount: 1, unit: 'month', kind: '', basis: 'notification' }]);
    assert.match(detail.summary, /REQUERIR al titular/);
    assert.ok(matches.some((m) => m.url.endsWith('auto.pdf') && m.entries.some(([code]) => code === 'RE3-09563X')));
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
    const result = await scanHolderPublications({
      titles: ['IL3-16201'],
      onMatch: () => {},
      onIncomplete: (row, info) => incomplete.push({ row, info })
    });
    assert.equal(result.failures, 1);
    assert.equal(incomplete.length, 1);
    assert.equal(incomplete[0].row.documentUrl, 'https://www.anm.gov.co/a.pdf');
  } finally {
    globalThis.fetch = original;
  }
});

test('el modo normal omite filas ajenas y no ejecuta OCR ni lecturas profundas', async () => {
  const original = globalThis.fetch;
  const rows = [
    { index: 0, date: '2026-12-24', number: '1', plates: 'ABC-123', documentUrl: 'https://www.anm.gov.co/uno.pdf' },
    { index: 1, date: '2026-12-24', number: '2', plates: 'FAF-144, XYZ-999', documentUrl: 'https://www.anm.gov.co/dos.pdf' },
    { index: 2, date: '2026-12-24', number: '3', plates: 'TITULARES MINEROS', documentUrl: 'https://www.anm.gov.co/tres.pdf' }
  ];
  const calls = [];
  const matches = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push(url);
    const body = options.body ? JSON.parse(options.body) : {};
    let data;
    if (url.endsWith('/0')) data = { rows, hasNext: false, minYear: 2025 };
    else if (url.endsWith('/check')) {
      assert.notEqual(body.index, 0, 'No debe consultar filas con placas ajenas');
      data = body.index === 1
        ? { matches: ['FAF-144'], details: { 'FAF-144': { summary: 'REQUERIR al titular dentro del término de un (1) mes.', terms: [] } }, complete: true }
        : { matches: [], details: {}, complete: true };
    } else throw new Error(`Ruta inesperada: ${url}`);
    return { ok: true, json: async () => data };
  };
  try {
    const result = await scanHolderPublications({
      titles: ['FAF-144'],
      onMatch: (row, found) => matches.push({ number: row.number, found })
    });
    assert.equal(result.checked, 3);
    assert.equal(result.incomplete, 0);
    assert.equal(calls.filter((url) => url.endsWith('/check')).length, 2);
    assert.equal(calls.some((url) => /\/(image-pages|document|scan-images)$/.test(url)), false);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].number, '2');
    assert.match(matches[0].found.get('FAF-144').summary, /REQUERIR al titular/);
  } finally {
    globalThis.fetch = original;
  }
});

test('la revisión profunda lee todas las páginas escaneadas sin presupuesto', async () => {
  const original = globalThis.fetch;
  const row = {
    index: 0, type: 'Estado', plates: 'TITULARES MINEROS', date: '2026-12-24', number: '114',
    documentUrl: 'https://www.anm.gov.co/estado.pdf'
  };
  let read = 0;
  const matches = [];
  const incomplete = [];
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {};
    let data;
    if (url.endsWith('/0')) data = { rows: [row], hasNext: false, minYear: 2025 };
    else if (url.endsWith('/check')) data = { matches: [], details: {}, complete: true };
    else if (url.endsWith('/image-pages')) data = {
      pages: Array.from({ length: 40 }, (_, i) => i + 1), complete: true, linksComplete: true, documents: []
    };
    else if (url.endsWith('/scan-images')) {
      read += body.pages.length;
      data = { matches: body.pages.includes(6) ? { 'IL3-16201': [6] } : {}, complete: true };
    } else throw new Error('Ruta inesperada');
    return { ok: true, json: async () => data };
  };
  try {
    const result = await scanHolderPublications({
      titles: ['IL3-16201'], deep: true, targeted: true,
      onMatch: (_, found) => matches.push(found.get('IL3-16201')),
      onIncomplete: (r, info) => incomplete.push({ r, info })
    });
    assert.equal(read, 40);
    assert.equal(result.incomplete, 0);
    assert.equal(result.generalIncomplete, 0);
    assert.equal(incomplete.length, 0);
    assert.deepEqual(matches.at(-1).pages, [6]);
  } finally {
    globalThis.fetch = original;
  }
});

test('un fallo real de lectura OCR deja la publicación en revisión incompleta', async () => {
  const original = globalThis.fetch;
  const row = {
    index: 0, type: 'Estado', plates: 'TITULARES MINEROS', date: '2026-12-24',
    documentUrl: 'https://www.anm.gov.co/estado.pdf'
  };
  const incomplete = [];
  globalThis.fetch = async (url) => {
    let data;
    if (url.endsWith('/0')) data = { rows: [row], hasNext: false, minYear: 2025 };
    else if (url.endsWith('/check')) data = { matches: [], details: {}, complete: true };
    else if (url.endsWith('/image-pages')) data = { pages: [1, 2], complete: true, linksComplete: true, documents: [] };
    else if (url.endsWith('/scan-images')) return { ok: false, status: 503 };
    else throw new Error('Ruta inesperada');
    return { ok: true, json: async () => data };
  };
  try {
    const result = await scanHolderPublications({
      titles: ['IL3-16201'], deep: true, targeted: true,
      onIncomplete: (r, info) => incomplete.push({ r, info })
    });
    assert.equal(result.incomplete, 1);
    assert.equal(result.generalIncomplete, 0);
    assert.equal(incomplete.length, 1);
    assert.equal(incomplete[0].info.scope, 'title');
  } finally {
    globalThis.fetch = original;
  }
});

test('rowMightMatch descarta filas con placas ajenas y conserva listados grupales', () => {
  assert.equal(rowMightMatch({ plates: 'ABC-123' }, ['FAF-144']), false);
  assert.equal(rowMightMatch({ plates: 'FAF-144 y otros' }, ['FAF-144']), true);
  assert.equal(rowMightMatch({ plates: 'faf144' }, ['FAF-144']), true);
  assert.equal(rowMightMatch({ plates: '47999' }, ['FAF-144']), true);
  assert.equal(rowMightMatch({ plates: 'TITULARES MINEROS' }, ['FAF-144']), true);
  assert.equal(rowMightMatch({ plates: '' }, ['FAF-144']), true);
  assert.equal(rowMightMatch({ plates: 'ABC-123' }, ['FAF-144'], true), true);
});

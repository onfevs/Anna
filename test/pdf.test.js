import test from 'node:test';
import assert from 'node:assert/strict';

process.env.REQUEST_RETRIES = '0';
const { findDirectLinks, clearPdfCaches } = await import('../lib/pdf.js');
const { checkPublicationRow } = await import('../lib/publications.js');
const { verifiedNotifications } = await import('../lib/verified-publications.js');

function makePdf(lines, links = []) {
  const escape = (text) => String(text).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const expanded = [];
  for (const line of lines) {
    const full = String(line.text || '');
    // pdf.js trunca cadenas muy largas en un solo Tj; se reparten en renglones.
    const parts = full ? full.match(/[\s\S]{1,70}(?:\s+|$)/g) || [full] : [''];
    parts.forEach((part, index) => expanded.push({ text: part.trim(), y: (line.y ?? 700) - index * 14 }));
  }
  const content = expanded.map(({ text, y }) => `BT /F1 10 Tf 50 ${y} Td (${escape(text)}) Tj ET`).join('\n');
  const contentBytes = Buffer.from(content, 'latin1');
  const objects = [];
  const annotRefs = links.map((_, i) => `${6 + i} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R ${links.length ? `/Annots [${annotRefs}] ` : ''}>>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objects.push(`<< /Length ${contentBytes.length} >>\nstream\n${content}\nendstream`);
  for (const link of links) {
    const [x1, y1, x2, y2] = link.rect;
    objects.push(`<< /Type /Annot /Subtype /Link /Rect [${x1} ${y1} ${x2} ${y2}] /Border [0 0 0] /A << /S /URI /URI (${escape(link.url)}) >> >>`);
  }
  let out = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${offsets.length - 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function withFetch(handler, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url || String(input);
    const result = await handler(url, init);
    return result instanceof Response ? result : new Response(result, { status: 200 });
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
    clearPdfCaches();
  }
}

test('findDirectLinks encuentra enlaces por geometría y por placa en el nombre del archivo', () => {
  const pages = [{
    rows: [{ text: 'IJN-11331AUT-902-3525', y: 100 }],
    links: [
      { url: 'https://www.anm.gov.co/AUTO_902.pdf', rect: [0, 98, 50, 102] },
      { url: 'https://www.anm.gov.co/OTRO.pdf', rect: [0, 300, 50, 304] }
    ]
  }, {
    rows: [{ text: 'Otra fila', y: 50 }],
    links: [{ url: 'https://www.anm.gov.co/AUTO_IJN-11331.pdf', rect: [0, 10, 50, 14] }]
  }];
  assert.deepEqual(findDirectLinks(pages, 'IJN-11331'), [
    'https://www.anm.gov.co/AUTO_902.pdf',
    'https://www.anm.gov.co/AUTO_IJN-11331.pdf'
  ]);
  assert.deepEqual(findDirectLinks(pages, 'ZZZ-9999'), []);
});

test('checkPublicationRow lee el auto directo de una placa listada y devuelve detalle y plazos', async () => {
  const estadoUrl = 'https://www.anm.gov.co/test/estado-listed.pdf';
  const autoUrl = 'https://www.anm.gov.co/test/AUTO_832.pdf';
  const tablePdf = makePdf([
    { text: 'IL3-16181 AUTO PARC No. 832-2026', y: 700 }
  ], [{ url: autoUrl, rect: [50, 695, 300, 710] }]);
  const autoPdf = makePdf([{
    text: 'AUTO PARC No. 832-2026 RESUELVE: REQUERIR al titular que dentro del termino de un (1) mes contado a partir de la notificacion presente respuesta. Placa IL3-16181.',
    y: 700
  }]);
  await withFetch((url) => {
    if (url === estadoUrl) return tablePdf;
    if (url === autoUrl) return autoPdf;
    throw new Error(`URL inesperada: ${url}`);
  }, async () => {
    const result = await checkPublicationRow({ plates: 'IL3-16181', documentUrl: estadoUrl }, ['IL3-16181', 'FAF-143']);
    assert.deepEqual(result.matches, ['IL3-16181']);
    assert.equal(result.complete, true);
    const detail = result.details['IL3-16181'];
    assert.equal(detail.matchedDocumentUrl, autoUrl);
    assert.equal(detail.autoLabel, 'Auto PARC No. 832');
    assert.match(detail.summary, /REQUERIR al titular/);
    assert.deepEqual(detail.terms, [{ amount: 1, unit: 'month', kind: '', basis: 'notification' }]);
  });
});

test('checkPublicationRow revisa los autos de un listado grupal, ignora los .zip y conserva el mejor detalle', async () => {
  const estadoUrl = 'https://www.anm.gov.co/test/estado-group.pdf';
  const autoUrl = 'https://www.anm.gov.co/test/AUTO_830.pdf';
  const zipUrl = 'https://www.anm.gov.co/test/autos.zip';
  const tablePdf = makePdf([
    { text: 'ESTADO No. 114 CALI TITULARES MINEROS', y: 720 },
    { text: 'FAF-143', y: 700 }
  ], [
    { url: autoUrl, rect: [50, 695, 220, 710] },
    { url: zipUrl, rect: [50, 645, 220, 660] }
  ]);
  const autoPdf = makePdf([{
    text: 'AUTO PARC No. 830-2026 RESUELVE: REQUERIR al titular que dentro del termino de un (1) mes contado a partir del dia siguiente a la notificacion presente respuesta. Placa FAF-143.',
    y: 700
  }]);
  const fetched = [];
  await withFetch((url) => {
    fetched.push(url);
    if (url === estadoUrl) return tablePdf;
    if (url === autoUrl) return autoPdf;
    throw new Error(`URL inesperada: ${url}`);
  }, async () => {
    const result = await checkPublicationRow(
      { plates: 'TITULARES MINEROS', documentUrl: estadoUrl },
      ['FAF-143', 'OTRA-999']
    );
    assert.deepEqual(result.matches, ['FAF-143']);
    assert.equal(result.complete, true);
    const detail = result.details['FAF-143'];
    assert.equal(detail.matchedDocumentUrl, autoUrl);
    assert.equal(detail.autoLabel, 'Auto PARC No. 830');
    assert.deepEqual(detail.terms, [{ amount: 1, unit: 'month', kind: '', basis: 'notification-next' }]);
    assert.equal(fetched.includes(zipUrl), false);
    assert.deepEqual([...new Set(fetched)].sort(), [autoUrl, estadoUrl].sort());
  });
});

test('una fila con placas ajenas no consulta ningún PDF', async () => {
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { calls++; throw new Error('No debe consultar'); };
  try {
    const result = await checkPublicationRow(
      { plates: 'ABC-123', documentUrl: 'https://www.anm.gov.co/test/estado-ajeno.pdf' },
      ['FAF-143']
    );
    assert.deepEqual(result, { matches: [], details: {}, complete: true });
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('en un listado grupal un auto roto de otra placa no deja incompleta la búsqueda', async () => {
  const estadoUrl = 'https://www.anm.gov.co/test/estado-136.pdf';
  const foreignUrl = 'https://www.anm.gov.co/test/AUTO_PARN_No_1935_EXP._II7-16331_2026.pdf';
  const genericUrl = 'https://www.anm.gov.co/test/AUTO_PARME_115_2025.pdf';
  const tablePdf = makePdf([
    { text: 'ESTADO No. 136 AUTO MASIVO', y: 720 },
    { text: 'II7-16331', y: 700 },
    { text: 'AUTO PARME 115', y: 650 }
  ], [
    { url: foreignUrl, rect: [50, 695, 300, 710] },
    { url: genericUrl, rect: [50, 645, 300, 660] }
  ]);
  const run = async (links) => withFetch((url) => {
    if (url === estadoUrl) return links === 'foreign' ? makePdf([
      { text: 'ESTADO No. 136 AUTO MASIVO', y: 720 },
      { text: 'II7-16331', y: 700 }
    ], [{ url: foreignUrl, rect: [50, 695, 300, 710] }]) : tablePdf;
    throw new Response('', { status: 404 });
  }, () => checkPublicationRow(
    { plates: 'II7-16331, JI2-15011, AUTO MASIVO', documentUrl: estadoUrl },
    ['FAF-143']
  ));
  const foreign = await run('foreign');
  assert.equal(foreign.complete, true);
  assert.deepEqual(foreign.matches, []);

  const generic = await run('both');
  assert.equal(generic.complete, false);
});

test('una coincidencia verificada conserva página, detalle y plazo sin consultar PDFs', async () => {
  const [verified] = verifiedNotifications('FAF-143', 0);
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { calls++; throw new Error('No debe consultar'); };
  try {
    const result = await checkPublicationRow(
      { plates: '', documentUrl: verified.Documento_url },
      ['FAF-143']
    );
    assert.deepEqual(result.matches, ['FAF-143']);
    assert.equal(result.complete, true);
    const detail = result.details['FAF-143'];
    assert.deepEqual(detail.pages, [4]);
    assert.match(detail.summary, /adicionar o devolver/);
    assert.deepEqual(detail.terms, [{ amount: 1, unit: 'month', kind: '', basis: 'notification' }]);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('un auto ilegible deja la revisión incompleta sin ocultar la placa listada', async () => {
  const estadoUrl = 'https://www.anm.gov.co/test/estado-fail.pdf';
  const autoUrl = 'https://www.anm.gov.co/test/AUTO_missing.pdf';
  const tablePdf = makePdf([
    { text: 'IL3-16181 requerimiento', y: 700 }
  ], [{ url: autoUrl, rect: [50, 695, 300, 710] }]);
  await withFetch((url) => {
    if (url === estadoUrl) return tablePdf;
    if (url === autoUrl) return new Response('', { status: 404 });
    throw new Error(`URL inesperada: ${url}`);
  }, async () => {
    const result = await checkPublicationRow({ plates: 'IL3-16181', documentUrl: estadoUrl }, ['IL3-16181']);
    assert.deepEqual(result.matches, ['IL3-16181']);
    assert.equal(result.complete, false);
    assert.deepEqual(result.details['IL3-16181'], {
      matchedDocumentUrl: '', summary: '', autoLabel: '', terms: [], pages: []
    });
  });
});

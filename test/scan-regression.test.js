import test from 'node:test';
import assert from 'node:assert/strict';

process.env.MASS_AUTO_ENABLED = 'false';
process.env.REQUEST_RETRIES = '0';
const { scrapeTitle } = await import('../lib/anm.js');

test('recupera PARME-087 del listado general si el filtro por placa omite la fila', async () => {
  const originalFetch = globalThis.fetch;
  const headers = ['Fecha de publicación', 'Placa título minero', 'Tipo notificación', 'Número', 'Punto atención regional', 'Documento'];
  const table = `<table><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody><tr><td>2026-12-24</td><td>JJA-16402X, OG2-083617, LI9-10591</td>
    <td>Estado</td><td>PARME-087</td><td>Medellín</td><td></td></tr></tbody></table>`;
  try {
    globalThis.fetch = async (input) => {
      const url = new URL(input);
      const filtered = url.searchParams.has('field_pla_tit_min_value');
      return new Response(filtered
        ? '<div class="view-tabla-notificaciones-por-avisos"><input name="field_pla_tit_min_value"></div>'
        : table);
    };
    const result = await scrapeTitle('LI9-10591', { fresh: true });
    assert.equal(result.notifications[0]['Número'], 'PARME-087');
    assert.equal(result.notifications[0]['Punto atención regional'], 'Medellín');
    assert.equal(result.scanComplete, false);
    assert.ok(result.scanWarnings.some(w => w.includes('desactivada')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

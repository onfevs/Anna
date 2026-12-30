const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const normalize = (value) => String(value || '').replace(/[^a-z0-9]/gi, '').toUpperCase();

function listedMatches(text, titles) {
  const tokens = new Set((String(text || '').match(/[a-z0-9]+(?:-[a-z0-9]+)*/gi) || []).map(normalize));
  return titles.filter((title) => tokens.has(normalize(title)));
}

function formatDate(date) {
  const match = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : date || 'Sin fecha';
}

export function filterPublicationRows(rows, { day = '', regional = '', query = '' } = {}) {
  const q = String(query).trim().toLocaleLowerCase('es');
  const city = String(regional).trim();
  return rows.filter((row) =>
    (!day || String(row.date || '').slice(0, 10) === day) &&
    (!city || String(row.regional || '').trim() === city) &&
    (!q || [row.type, row.number, row.regional, row.plates, row.date].join(' ').toLocaleLowerCase('es').includes(q)));
}

export function initPublications({ getTitles, onImageMatches, escapeHtml: esc, icon }) {
  const el = (id) => document.getElementById(`publications-${id}`);
  const year = el('year');
  const month = el('month');
  const day = el('day');
  const regional = el('regional');
  const list = el('list');
  const status = el('status');
  const search = el('search');
  const regionals = new Set();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: 'numeric' })
    .formatToParts(new Date());
  const currentYear = Number(today.find((part) => part.type === 'year').value);
  const currentMonth = Number(today.find((part) => part.type === 'month').value);
  for (let y = currentYear + 1; y >= 2020; y--) year.add(new Option(String(y), String(y)));
  MONTHS.forEach((name, i) => month.add(new Option(name, String(i + 1))));
  year.value = String(currentYear);
  month.value = String(currentMonth);

  let page = 0;
  let rows = [];
  let checks = new Map();
  let imageChecks = new Map();
  let controller = null;
  let hasNext = false;
  let checking = 0;
  let active = false;

  function matchBadge(row) {
    const result = checks.get(row.index);
    const matches = [...new Set([...(result?.matches || []), ...(imageChecks.get(row.index) || [])])];
    if (matches.length) {
      return `<span class="publication-badge match">Sí · ${esc(matches.join(', '))}</span>`;
    }
    if (result?.pending) return '<span class="publication-badge waiting">Revisando PDF</span>';
    if (result?.complete) return '<span class="publication-badge neutral">No</span>';
    return '<span class="publication-badge waiting">Sin verificar</span>';
  }

  function visibleRows() {
    return filterPublicationRows(rows, { day: day.value, regional: regional.value, query: search.value });
  }

  function fillRegionals() {
    const selected = regional.value;
    rows.forEach((row) => {
      const name = String(row.regional || '').trim();
      if (name) regionals.add(name);
    });
    regional.replaceChildren(new Option('Todas', ''));
    [...regionals].sort((a, b) => a.localeCompare(b, 'es')).forEach((name) => regional.add(new Option(name, name)));
    regional.value = [...regional.options].some((option) => option.value === selected) ? selected : '';
  }

  function render() {
    const visible = visibleRows();
    status.textContent = `${visible.length} publicación(es) en esta página${checking ? ` · Revisando ${checking} PDF` : ''}.`;
    list.innerHTML = visible.length ? visible.map((row) => `
      <article class="publication-card">
        <div class="publication-card-top">
          <div>
            <p class="publication-date">${esc(formatDate(row.date))} · ${esc(row.regional || 'Regional sin indicar')}</p>
            <h4>${esc(row.type || 'Publicación')} ${esc(row.number || '')}</h4>
          </div>
          <div class="publication-match"><span>Coincidencia</span><div data-match-index="${row.index}">${matchBadge(row)}</div></div>
        </div>
        <p class="publication-plates"><strong>Placas publicadas</strong> ${esc(row.plates || 'Sin placas en la tabla')}</p>
        ${row.documentUrl ? `<a class="publication-link" href="${esc(row.documentUrl)}" target="_blank" rel="noopener noreferrer">${icon('external-link', 'h-4 w-4')} Abrir documento oficial</a>
          <button class="publication-link" type="button" data-check-images="${row.index}">Revisar páginas escaneadas</button>` : '<p class="publication-note">Documento no disponible.</p>'}
      </article>
    `).join('') : '<p class="publication-empty">No hay publicaciones para mostrar en esta página.</p>';
  }

  function updateCheck(row) {
    const badge = list.querySelector(`[data-match-index="${row.index}"]`);
    if (badge) badge.innerHTML = matchBadge(row);
    status.textContent = `${visibleRows().length} publicación(es) en esta página${checking ? ` · Revisando ${checking} PDF` : ''}.`;
  }

  async function checkRows(signal, titles, selectedPeriod) {
    let next = 0;
    async function worker() {
      while (!signal.aborted) {
        const row = rows[next++];
        if (!row) return;
        if (!row.documentUrl) continue;
        const direct = listedMatches(row.plates, titles);
        let result = { matches: direct, complete: false };
        if (row.documentUrl) {
          try {
            const response = await fetch('/api/publications/check', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...selectedPeriod, index: row.index, titles }), signal
            });
            if (response.ok) result = await response.json();
          } catch {
            if (signal.aborted) return;
          }
        }
        if (signal.aborted) return;
        checks.set(row.index, result);
        checking--;
        updateCheck(row);
      }
    }
    await Promise.all([worker(), worker()]);
  }

  async function load(refresh = false) {
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    rows = [];
    checks = new Map();
    imageChecks = new Map();
    checking = 0;
    hasNext = false;
    status.textContent = 'Consultando la fuente oficial de la ANM…';
    list.innerHTML = '<div class="publication-skeleton skeleton"></div><div class="publication-skeleton skeleton"></div>';
    el('prev').disabled = true;
    el('next').disabled = true;
    el('page').textContent = `Página ${page + 1}`;
    const selectedPeriod = { year: Number(year.value), month: Number(month.value), page };
    try {
      const params = new URLSearchParams({ ...selectedPeriod, ...(refresh ? { refresh: '1' } : {}) });
      const response = await fetch(`/api/publications?${params}`, { signal });
      if (!response.ok) throw new Error('Consulta fallida');
      const data = await response.json();
      if (signal.aborted) return;
      rows = data.rows;
      fillRegionals();
      hasNext = Boolean(data.hasNext);
      el('prev').disabled = page === 0;
      el('next').disabled = !hasNext;
      const titles = [...new Set(getTitles().map((title) => String(title).trim().toUpperCase()))]
        .filter((title) => /^[A-Z0-9][A-Z0-9-]{2,19}$/.test(title));
      rows.forEach((row) => checks.set(row.index, {
        matches: listedMatches(row.plates, titles), pending: Boolean(row.documentUrl && titles.length), complete: false
      }));
      checking = titles.length ? rows.filter((row) => row.documentUrl).length : 0;
      render();
      if (titles.length) await checkRows(signal, titles, selectedPeriod);
      else {
        rows.forEach((row) => checks.set(row.index, { matches: [], complete: false }));
        render();
        status.textContent += ' Agrega títulos para comparar.';
      }
    } catch {
      if (signal.aborted) return;
      status.textContent = 'No se pudo consultar la ANM. Intenta actualizar.';
      list.innerHTML = '<p class="publication-empty">La fuente oficial no respondió correctamente.</p>';
      el('prev').disabled = page === 0;
    }
  }

  el('period').addEventListener('submit', (event) => {
    event.preventDefault();
    page = 0;
    search.value = '';
    day.value = '';
    regionals.clear();
    regional.value = '';
    load();
  });
  el('refresh').addEventListener('click', () => load(true));
  el('prev').addEventListener('click', () => { if (page > 0) { page--; load(); } });
  el('next').addEventListener('click', () => { if (hasNext) { page++; load(); } });
  search.addEventListener('input', render);
  regional.addEventListener('change', render);
  day.addEventListener('change', () => {
    const match = day.value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) { render(); return; }
    const targetYear = String(Number(match[1]));
    const targetMonth = String(Number(match[2]));
    if (targetYear !== year.value || targetMonth !== month.value) {
      if (![...year.options].some((option) => option.value === targetYear)) { render(); return; }
      year.value = targetYear;
      month.value = targetMonth;
      page = 0;
      search.value = '';
      regionals.clear();
      regional.value = '';
      load();
    } else render();
  });
  list.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-check-images]');
    if (!button || button.disabled) return;
    const index = Number(button.dataset.checkImages);
    const row = rows.find((item) => item.index === index);
    if (!row) return;
    const signal = controller.signal;
    const period = { year: Number(year.value), month: Number(month.value), page, index };
    const titles = [...new Set(getTitles().map((t) => String(t).trim().toUpperCase()))]
      .filter((t) => /^[A-Z0-9][A-Z0-9-]{2,19}$/.test(t));
    if (!titles.length) { button.textContent = 'Agrega títulos para comparar'; return; }
    button.disabled = true;
    button.textContent = 'Revisando páginas…';
    try {
      const request = (url, body) => fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal
      }).then((response) => {
        if (!response.ok) throw new Error('Lectura fallida');
        return response.json();
      });
      const info = await request('/api/publications/image-pages', period);
      const found = new Map();
      let complete = info.complete;
      for (let i = 0; i < info.pages.length; i += 3) {
        button.textContent = `Revisando ${Math.min(i + 3, info.pages.length)} de ${info.pages.length} páginas…`;
        const result = await request('/api/scan-images', { url: info.url, pages: info.pages.slice(i, i + 3), titles });
        for (const [title, pages] of Object.entries(result.matches)) {
          found.set(title, [...(found.get(title) || []), ...pages]);
        }
        complete = complete && result.complete;
      }
      if (signal.aborted) return;
      imageChecks.set(index, [...found.keys()]);
      if (found.size) onImageMatches?.(row, found, checks.get(index)?.details || {});
      render();
      const updated = list.querySelector(`[data-check-images="${index}"]`);
      if (updated) updated.textContent = complete ? 'Páginas escaneadas revisadas' : 'Revisión parcial de imágenes';
    } catch {
      if (!signal.aborted) button.textContent = 'No se pudo revisar. Reintentar';
    } finally {
      button.disabled = false;
    }
  });
  return {
    open() { if (!active) { active = true; load(); } },
    close() { active = false; controller?.abort(); }
  };
}

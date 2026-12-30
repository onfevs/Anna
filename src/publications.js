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
  const sizeSelect = el('size');
  const list = el('list');
  const status = el('status');
  const search = el('search');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: 'numeric' })
    .formatToParts(new Date());
  const currentYear = Number(today.find((part) => part.type === 'year').value);
  const currentMonth = Number(today.find((part) => part.type === 'month').value);
  for (let y = currentYear + 1; y >= 2020; y--) year.add(new Option(String(y), String(y)));
  MONTHS.forEach((name, i) => month.add(new Option(name, String(i + 1))));
  year.value = String(currentYear);
  month.value = String(currentMonth);

  let page = 0;
  let size = Number(sizeSelect?.value) || 10;
  let monthRows = [];
  let checks = new Map();
  let imageChecks = new Map();
  let regionals = new Set();
  let controller = null;
  let currentCtx = null;
  let view = { filtered: [], visible: [] };
  let renderedKeys = null;
  let active = false;

  const decorate = (rows, backendPage) => rows.map((row) => ({
    ...row, _page: backendPage, _key: `${backendPage}:${row.index}`
  }));

  function matchBadge(row) {
    const result = checks.get(row._key);
    const matches = [...new Set([...(result?.matches || []), ...(imageChecks.get(row._key) || [])])];
    if (matches.length) {
      return `<span class="publication-badge match">Sí · ${esc(matches.join(', '))}</span>`;
    }
    if (result?.pending) return '<span class="publication-badge waiting">Revisando PDF</span>';
    if (result?.complete) return '<span class="publication-badge neutral">No</span>';
    return '<span class="publication-badge waiting">Sin verificar</span>';
  }

  function updateStatus() {
    const ctx = currentCtx;
    const parts = [`Mostrando ${view.visible.length} de ${view.filtered.length} publicación(es)`];
    if (ctx && !ctx.allLoaded) parts.push('Cargando más');
    if (ctx?.checking) parts.push(`Revisando ${ctx.checking} PDF`);
    status.textContent = `${parts.join(' · ')}.${ctx && !ctx.titles.length ? ' Agrega títulos para comparar.' : ''}`;
  }

  function fillRegionals() {
    const selected = regional.value;
    monthRows.forEach((row) => {
      const name = String(row.regional || '').trim();
      if (name) regionals.add(name);
    });
    regional.replaceChildren(new Option('Todas', ''));
    [...regionals].sort((a, b) => a.localeCompare(b, 'es')).forEach((name) => regional.add(new Option(name, name)));
    regional.value = [...regional.options].some((option) => option.value === selected) ? selected : '';
  }

  function updatePagination() {
    const count = view.filtered.length;
    const totalPages = Math.max(1, Math.ceil(count / size));
    el('prev').disabled = page === 0;
    el('next').disabled = count <= (page + 1) * size;
    el('page').textContent = `Página ${page + 1} de ${totalPages}`;
  }

  async function drainChecks(ctx) {
    if (ctx.running) return;
    ctx.running = true;
    try {
      while (ctx === currentCtx && !ctx.signal.aborted && ctx.queue.length) {
        const batch = ctx.queue.splice(0, 2);
        await Promise.all(batch.map(async (row) => {
          let result = { matches: listedMatches(row.plates, ctx.titles), complete: false };
          try {
            const response = await fetch('/api/publications/check', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ year: ctx.year, month: ctx.month, page: row._page, index: row.index, titles: ctx.titles }),
              signal: ctx.signal
            });
            if (response.ok) result = await response.json();
          } catch {
            if (ctx.signal.aborted) return;
          }
          if (ctx.signal.aborted || ctx !== currentCtx) return;
          checks.set(row._key, result);
          ctx.checking--;
          updateCheck(row);
        }));
      }
    } finally {
      ctx.running = false;
      if (ctx === currentCtx && !ctx.signal.aborted && ctx.queue.length) drainChecks(ctx);
    }
  }

  function queueVisibleChecks() {
    const ctx = currentCtx;
    if (!ctx) return;
    for (const row of view.visible) {
      if (checks.has(row._key)) continue;
      const listed = listedMatches(row.plates, ctx.titles);
      checks.set(row._key, { matches: listed, pending: Boolean(ctx.titles.length && row.documentUrl), complete: false });
      if (ctx.titles.length && row.documentUrl) {
        ctx.checking++;
        ctx.queue.push(row);
      }
    }
    if (ctx.queue.length) drainChecks(ctx);
  }

  function render(force = false) {
    fillRegionals();
    const filtered = filterPublicationRows(monthRows, { day: day.value, regional: regional.value, query: search.value });
    const totalPages = Math.max(1, Math.ceil(filtered.length / size));
    page = Math.min(Math.max(page, 0), totalPages - 1);
    const visible = filtered.slice(page * size, (page + 1) * size);
    view = { filtered, visible };
    const keys = visible.map((row) => row._key).join('|');
    if (force || keys !== renderedKeys) {
      renderedKeys = keys;
      list.innerHTML = visible.length ? visible.map((row) => `
      <article class="publication-card">
        <div class="publication-card-top">
          <div>
            <p class="publication-date">${esc(formatDate(row.date))} · ${esc(row.regional || 'Regional sin indicar')}</p>
            <h4>${esc(row.type || 'Publicación')} ${esc(row.number || '')}</h4>
          </div>
          <div class="publication-match"><span>Coincidencia</span><div data-match-key="${row._key}">${matchBadge(row)}</div></div>
        </div>
        <p class="publication-plates"><strong>Placas publicadas</strong> ${esc(row.plates || 'Sin placas en la tabla')}</p>
        ${row.documentUrl ? `<a class="publication-link" href="${esc(row.documentUrl)}" target="_blank" rel="noopener noreferrer">${icon('external-link', 'h-4 w-4')} Abrir documento oficial</a>
          <button class="publication-link" type="button" data-check-images="${row._key}">Revisar páginas escaneadas</button>` : '<p class="publication-note">Documento no disponible.</p>'}
      </article>
    `).join('') : '<p class="publication-empty">No hay publicaciones para mostrar en esta página.</p>';
    }
    updatePagination();
    queueVisibleChecks();
    updateStatus();
  }

  function updateCheck(row) {
    const badge = list.querySelector(`[data-match-key="${row._key}"]`);
    if (badge) badge.innerHTML = matchBadge(row);
    updateStatus();
  }

  async function fetchPage(ctx, backendPage, refresh) {
    const params = new URLSearchParams({ year: ctx.year, month: ctx.month, page: backendPage, ...(refresh ? { refresh: '1' } : {}) });
    const response = await fetch(`/api/publications?${params}`, { signal: ctx.signal });
    if (!response.ok) throw new Error('Consulta fallida');
    return response.json();
  }

  async function backgroundLoad(ctx, startPage) {
    let nextPage = startPage;
    let hasNext = true;
    try {
      while (hasNext && ctx === currentCtx && !ctx.signal.aborted) {
        const data = await fetchPage(ctx, nextPage, false);
        if (ctx !== currentCtx || ctx.signal.aborted) return;
        if (data.rows?.length) monthRows.push(...decorate(data.rows, nextPage));
        hasNext = Boolean(data.hasNext);
        ctx.allLoaded = !hasNext;
        nextPage++;
        render();
      }
    } catch {
      if (ctx !== currentCtx) return;
      ctx.allLoaded = true;
    }
    if (ctx === currentCtx) render();
  }

  async function load(refresh = false) {
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    const titles = [...new Set(getTitles().map((title) => String(title).trim().toUpperCase()))]
      .filter((title) => /^[A-Z0-9][A-Z0-9-]{2,19}$/.test(title));
    const ctx = {
      signal, year: Number(year.value), month: Number(month.value), titles,
      queue: [], checking: 0, running: false, allLoaded: false
    };
    currentCtx = ctx;
    monthRows = [];
    checks = new Map();
    imageChecks = new Map();
    regionals = new Set();
    view = { filtered: [], visible: [] };
    page = 0;
    renderedKeys = null;
    status.textContent = 'Consultando la fuente oficial de la ANM…';
    list.innerHTML = '<div class="publication-skeleton skeleton"></div><div class="publication-skeleton skeleton"></div>';
    el('prev').disabled = true;
    el('next').disabled = true;
    el('page').textContent = '';
    try {
      const first = await fetchPage(ctx, 0, refresh);
      if (signal.aborted || ctx !== currentCtx) return;
      monthRows = decorate(first.rows, 0);
      ctx.allLoaded = !first.hasNext;
      render();
      if (first.hasNext) backgroundLoad(ctx, 1);
    } catch {
      if (signal.aborted || ctx !== currentCtx) return;
      status.textContent = 'No se pudo consultar la ANM. Intenta actualizar.';
      list.innerHTML = '<p class="publication-empty">La fuente oficial no respondió correctamente.</p>';
      renderedKeys = null;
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
  el('prev').addEventListener('click', () => { if (page > 0) { page--; render(); } });
  el('next').addEventListener('click', () => { if (view.filtered.length > (page + 1) * size) { page++; render(); } });
  search.addEventListener('input', () => { page = 0; render(); });
  regional.addEventListener('change', () => { page = 0; render(); });
  sizeSelect?.addEventListener('change', () => { size = Number(sizeSelect.value) || 10; page = 0; render(); });
  day.addEventListener('change', () => {
    const match = day.value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) { page = 0; render(); return; }
    const targetYear = String(Number(match[1]));
    const targetMonth = String(Number(match[2]));
    if (targetYear !== year.value || targetMonth !== month.value) {
      if (![...year.options].some((option) => option.value === targetYear)) { page = 0; render(); return; }
      year.value = targetYear;
      month.value = targetMonth;
      page = 0;
      search.value = '';
      regionals.clear();
      regional.value = '';
      load();
    } else {
      page = 0;
      render();
    }
  });
  list.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-check-images]');
    if (!button || button.disabled) return;
    const key = button.dataset.checkImages;
    const row = monthRows.find((item) => item._key === key);
    const ctx = currentCtx;
    if (!row || !ctx) return;
    const signal = ctx.signal;
    const titles = ctx.titles;
    if (!titles.length) { button.textContent = 'Agrega títulos para comparar'; return; }
    button.disabled = true;
    button.textContent = 'Revisando páginas…';
    try {
      const period = { year: ctx.year, month: ctx.month, page: row._page, index: row.index };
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
      imageChecks.set(key, [...found.keys()]);
      if (found.size) onImageMatches?.(row, found, checks.get(key)?.details || {});
      render(true);
      const updated = list.querySelector(`[data-check-images="${key}"]`);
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

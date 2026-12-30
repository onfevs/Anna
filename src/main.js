/**
 * ANNA - Monitor de Títulos Mineros ANM
 * Frontend Application
 */

import { diccionario } from './diccionario.js';
import {
  initPwa,
  syncBodyScrollLock,
  notificationsSupported,
  getNotificationState,
  requestNotifications,
  disableNotifications,
  showAppNotification
} from './pwa.js';
import { icon, hydrateIcons } from './icons.js';
import { initPublications } from './publications.js';
import { cleanMineName, loadMineNames, MINE_NAMES_KEY } from './mine-names.js';
import { scanHolderPublications } from './holder-monitor.js';
import { identifyHolder, matchLoadedHolders } from './holder-identity.js';
import { parseOrderedTitleList } from './title-import.js';
import { APP_VERSION } from '../lib/version.js';
import { verifiedNotifications } from '../lib/verified-publications.js';
import { analyzeDisposition, dispositionText, buildDeadlineSummary, isPlaceholderSummary, isLegacyGeneratedSummary } from '../lib/notification-analysis.js';

document.querySelectorAll('[data-app-version]').forEach((element) => {
  element.textContent = `v${APP_VERSION}`;
});

const API_BASE = '/api';
const ANM_NOTIFICATIONS_URL = 'https://www.anm.gov.co/notificaciones-por-avisos';
const ANM_SIGM_URL = 'https://annamineria.anm.gov.co/sigm/';
const MOBILE_QUERY = '(max-width: 767px)';
const MAX_SCAN_HISTORY = 20;
const PLACA_REGEX = /^[A-Z0-9][A-Z0-9-]{2,19}$/;

// ═══════════════════════════════════════
// State
// ═══════════════════════════════════════

const state = {
  titles: [],
  mineNames: new Map(),
  results: new Map(), // placa -> scrape result
  currentView: 'dashboard',
  currentFilter: 'all',
  currentTitlesTab: 'titulos',
  currentMineralFilter: 'todos',
  notifYearFilter: '',
  notifMonthFilter: '',
  dashboardMineral: '',
  dashboardEtapa: '',
  dashboardSearch: '',
  notifSearch: '',
  notifQuickFilter: 'all',
  isScanning: false,
  scanCancelled: false,
  scanningTitles: new Set(),
  scanProgress: { current: 0, total: 0 },
  abortController: null,
  resolvedNotifications: new Set(),
  pinnedTitles: new Set(),
  archivedTitles: new Set(),
  holderManaged: new Set(),
  holderRecords: new Map(),
  holderUnresolved: new Map(),
  holderHistoryController: null,
  showArchivedTitles: false,
  scanHistory: [],
  lastScanAt: '',
  modalPlaca: null,
  modalTab: 'summary',
  confirmResolver: null
};
let publicationsController;
let editingMineTitle = null;
let actionTitle = null;
let holderSyncPromise = null;

function readHolderStorage() {
  try {
    state.holderManaged = new Set(JSON.parse(localStorage.getItem('anna_holder_managed') || '[]'));
    state.holderRecords = new Map(JSON.parse(localStorage.getItem('anna_holder_records') || '[]'));
    state.holderUnresolved = new Map(JSON.parse(localStorage.getItem('anna_holder_unresolved_v2') || '[]'));
    // La clave anterior acumulaba avisos de cobertura que ya no se muestran.
    localStorage.removeItem('anna_holder_unresolved');
    localStorage.removeItem('anna_holder_ocr_progress');
  } catch {
    // Una copia local inválida no impide consultar la ANM.
  }
}

function updateHolderReview(row, complete) {
  if (!row.documentUrl) return;
  if (complete) state.holderUnresolved.delete(row.documentUrl);
  else state.holderUnresolved.set(row.documentUrl, { date: row.date, number: row.number, url: row.documentUrl });
  try {
    localStorage.setItem('anna_holder_unresolved_v2', JSON.stringify([...state.holderUnresolved]));
  } catch (error) {
    console.error('No se pudo guardar la revisión parcial:', error);
  }
}

function scanWatchedPublications(titles, options) {
  return scanHolderPublications({ ...options, titles, targeted: true });
}

function renderHolderUnresolved() {
  const panel = document.getElementById('holder-unresolved');
  const list = document.getElementById('holder-unresolved-list');
  const summary = document.getElementById('holder-unresolved-summary');
  if (!panel || !list || !summary) return;
  const rows = [...state.holderUnresolved.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  panel.classList.toggle('hidden', !rows.length);
  summary.textContent = `${rows.length} publicaciones requieren revisión adicional`;
  list.replaceChildren();
  for (const row of rows.slice(0, 100)) {
    let url;
    try { url = new URL(row.url); } catch { continue; }
    if (url.protocol !== 'https:' || !['www.anm.gov.co', 'anm.gov.co', 'saportalanm.blob.core.windows.net'].includes(url.hostname)) continue;
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'text-link-btn';
    link.textContent = `${row.date || 'Sin fecha'} · ${row.number || 'Publicación'} · Abrir PDF oficial`;
    item.append(link);
    list.append(item);
  }
  if (rows.length > 100) {
    const item = document.createElement('li');
    item.textContent = 'Se muestran las 100 publicaciones más recientes.';
    list.append(item);
  }
}

function persistHolderStorage() {
  try {
    localStorage.setItem('anna_holder_managed', JSON.stringify([...state.holderManaged]));
    localStorage.setItem('anna_holder_records', JSON.stringify([...state.holderRecords]));
  } catch (error) {
    console.error('No se pudo guardar el seguimiento de titulares:', error);
  }
}

// Las versiones anteriores agregaban placas del catálogo automáticamente.
// Se archivan las incorporaciones sin personalizar y se conserva su historial.
function migrateAutomaticallyAddedTitles() {
  let archived = 0;
  for (const title of state.holderManaged) {
    const result = state.results.get(title) || {};
    if (!state.titles.includes(title) || state.archivedTitles.has(title) ||
        state.pinnedTitles.has(title) || state.mineNames.get(title) ||
        result.userDefinedTipo || result.userDefinedMineral) continue;
    state.archivedTitles.add(title);
    archived++;
  }
  if (state.holderManaged.size) {
    state.holderManaged.clear();
    persistHolderStorage();
    persistResults();
  }
  if (archived) holderStatus(`${archived} placas agregadas automáticamente quedaron archivadas con su historial. Puedes restaurarlas desde Mis Títulos.`);
}

function holderStatus(message) {
  const el = document.getElementById('holder-status');
  if (el) el.textContent = message;
}

function holderBadge(title) {
  const record = state.holderRecords.get(title);
  if (!record) return '';
  const kinds = record.kinds || (record.kind ? [record.kind] : []);
  const label = record.inferred ? 'Titular por verificar' : `ANM · ${kinds.join(' y ')}`;
  return `<span class="badge badge-brand" title="Seguimiento adicional por titular">${escapeHtml(label)}</span>`;
}

function syncHolderCatalog() {
  if (holderSyncPromise) return holderSyncPromise;
  holderSyncPromise = (async () => {
    try {
      const response = await fetch('/api/holders');
      if (!response.ok) throw new Error('Consulta de titulares no disponible');
      const catalog = await response.json();
      const matched = new Set();
      for (const [title, record] of matchLoadedHolders(state.titles, catalog.records || [])) {
        matched.add(title);
        state.holderRecords.set(title, record);
        const result = state.results.get(title) || {};
        if (!result.tipoEditadoUsuario || result.tipoPendienteCatalogo) {
          delete result.userDefinedTipo;
          delete result.tipoPendienteCatalogo;
        }
        state.results.set(title, {
          ...result, placa: title, titular: record.holder, holderInferred: false, holderKinds: record.kinds || [record.kind],
          tipo: result.userDefinedTipo || (record.kind === 'Solicitud' ? 'Aplicación' : 'Título')
        });
      }
      if (catalog.complete) for (const title of state.holderRecords.keys()) {
        if (!matched.has(title) && !state.results.get(title)?.holderInferred) state.holderRecords.delete(title);
      }
      persistResults();
      persistHolderStorage();
      const activeMatches = [...matched].filter((title) => !state.archivedTitles.has(title));
      const kinds = activeMatches.map((title) => state.holderRecords.get(title).kind);
      holderStatus(catalog.complete
        ? `${activeMatches.length} placas activas verificadas · ${kinds.filter((k) => k === 'Título').length} títulos · ${kinds.filter((k) => k === 'Solicitud').length} solicitudes. Solo se revisan tus placas.`
        : `La consulta de titulares quedó parcial. Se conservaron las asociaciones previas. ${(catalog.warnings || []).join(' ')}`);
      refreshAfterDataChange();
      return catalog.complete;
    } catch (error) {
      holderStatus('No se pudo actualizar el catálogo de titulares. Se conservaron los registros guardados.');
      return false;
    }
  })().finally(() => { holderSyncPromise = null; });
  return holderSyncPromise;
}

function parseStoredPages(value) {
  return String(value ?? '').split(/[^0-9]+/).map(Number).filter((n) => Number.isInteger(n) && n > 0);
}

function normalizeHolderDetail(row, value) {
  const raw = Array.isArray(value) ? { pages: value } : (value || {});
  const pages = [...new Set((Array.isArray(raw.pages) ? raw.pages : []).map(Number)
    .filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  return {
    matchedDocumentUrl: raw.matchedDocumentUrl || row.matchedDocumentUrl || '',
    summary: cleanSummarySource(raw.summary || ''),
    autoLabel: String(raw.autoLabel || '').trim(),
    terms: Array.isArray(raw.terms) ? raw.terms : [],
    pages
  };
}

function applyHolderMatches(row, matches) {
  for (const [title, value] of matches) {
    if (!state.titles.includes(title) || state.archivedTitles.has(title)) continue;
    const result = state.results.get(title) || {};
    const notifications = [...(result.notifications || [])];
    const detail = normalizeHolderDetail(row, value);
    const verified = verifiedNotifications(title, 0).find((n) => n.Documento_url === row.documentUrl);
    const verifiedSummary = cleanSummarySource(verified?.['Detalle informado'] || '');
    const validSummary = (text) => text && !isPlaceholderSummary(text) && !isLegacyGeneratedSummary(text);
    const realSummary = validSummary(detail.summary) ? detail.summary : (validSummary(verifiedSummary) ? verifiedSummary : '');
    const matchedUrl = detail.matchedDocumentUrl || '';
    const mass = /masiv/i.test(matchedUrl) || /masiv/i.test(detail.autoLabel);
    const linkField = mass ? 'Auto Masivo_url' : 'Auto Parme (Directo)_url';
    const verifiedPages = parseStoredPages(verified?.['Página del PDF']);
    const index = notifications.findIndex((n) => (row.documentUrl
      ? n.Documento_url && n.Documento_url === row.documentUrl
      : n['Fecha de publicación'] === row.date && String(n['Número'] || '') === String(row.number || '')));

    const updateNotification = (base) => {
      const updated = { ...base };
      if (matchedUrl) updated[linkField] = matchedUrl;
      if (realSummary) updated['Resumen (Resuelve)'] = realSummary;
      else if (updated['Resumen (Resuelve)'] &&
        (isPlaceholderSummary(updated['Resumen (Resuelve)']) || isLegacyGeneratedSummary(updated['Resumen (Resuelve)']))) {
        delete updated['Resumen (Resuelve)'];
      }
      // Los plazos se calculan sobre el auto completo; el resumen visible puede
      // truncarse antes del segundo término de un auto largo.
      if (realSummary || detail.terms.length) updated['Plazos detectados'] = detail.terms;
      if (verified?.['Detalle informado']) {
        updated['Detalle informado'] = verified['Detalle informado'];
        if (verified['Fuente del detalle']) updated['Fuente del detalle'] = verified['Fuente del detalle'];
      }
      const pages = [...new Set([
        ...parseStoredPages(updated['Página del PDF']),
        ...detail.pages,
        ...verifiedPages
      ])].sort((a, b) => a - b);
      if (pages.length) updated['Página del PDF'] = pages.join(', ');
      return updated;
    };

    if (index >= 0) {
      notifications[index] = updateNotification(notifications[index]);
    } else {
      const publicationTime = Date.parse(row.date);
      const recent = Number.isFinite(publicationTime) && Date.now() - publicationTime <= 45 * 86400000;
      const notification = updateNotification({
        'Fecha de publicación': row.date,
        'Placa título minero': title,
        'Tipo notificación': row.type || 'Estado',
        'Número': row.number,
        'Punto atención regional': row.regional || '',
        Documento_url: row.documentUrl,
        firstSeenAt: Date.now(),
        isNew: recent
      });
      notifications.push(notification);
      if (recent) newlyDiscovered.push({ placa: title, notif: notification });
    }
    state.results.set(title, { ...result, notifications, hasNotifications: true });
  }
  persistResults();
}

async function runHolderHistory() {
  if (state.isScanning || state.holderHistoryController) return;
  const controller = new AbortController();
  state.holderHistoryController = controller;
  const cancel = document.getElementById('holder-cancel-btn');
  const start = document.getElementById('holder-history-btn');
  cancel?.classList.remove('hidden');
  if (start) start.disabled = true;
  try {
    await syncHolderCatalog();
    const titles = state.titles.filter((t) => !state.archivedTitles.has(t) && state.holderRecords.has(t));
    if (!titles.length) {
      holderStatus('Agrega una placa de los titulares vigilados para revisar su historial.');
      return;
    }
    const fingerprint = [...titles].sort().join('|');
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('anna_holder_history') || '{}'); } catch { /* reiniciar */ }
    const startPage = saved.fingerprint === fingerprint && !saved.done ? (saved.nextPage || 0) : 0;
    const result = await scanHolderPublications({
      titles, signal: controller.signal, deep: true, startPage, maxPages: 1001 - startPage,
      onMatch: applyHolderMatches,
      onIncomplete: (row, info) => { if (info?.scope === 'title') updateHolderReview(row, false); },
      onChecked: (row) => updateHolderReview(row, true),
      onProgress: ({ page, checked }) => holderStatus(`Revisión de historial · página ${page} · ${checked} publicaciones revisadas.`),
      onPageComplete: ({ nextPage, hasMore, incomplete }) => {
        localStorage.setItem('anna_holder_history', JSON.stringify({ fingerprint, nextPage, done: !hasMore, incomplete: (startPage ? (saved.incomplete || 0) : 0) + incomplete }));
        renderNotifications();
        renderAttentionPanel();
      }
    });
    const incomplete = result.incomplete + (startPage ? (saved.incomplete || 0) : 0);
    holderStatus(`Historial revisado hasta la página ${result.nextPage}. ${incomplete} publicaciones quedaron parcialmente verificadas.`);
  } catch (error) {
    holderStatus(controller.signal.aborted
      ? 'Revisión cancelada. Puedes continuar desde la última página guardada.'
      : `Revisión interrumpida. Puedes continuar desde la última página guardada. ${error.message}`);
  } finally {
    state.holderHistoryController = null;
    renderHolderUnresolved();
    cancel?.classList.add('hidden');
    if (start) start.disabled = false;
    refreshAfterDataChange();
  }
}

function persistMineNames() {
  try {
    localStorage.setItem(MINE_NAMES_KEY, JSON.stringify(Object.fromEntries(state.mineNames)));
    return true;
  } catch {
    return false;
  }
}

function getMineName(placa) {
  return state.mineNames.get(placa) || '';
}

function searchText(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function openMineNameEditor(placa) {
  if (!state.titles.includes(placa)) return;
  editingMineTitle = placa;
  document.getElementById('mine-name-plate').textContent = placa;
  document.getElementById('mine-name-input').value = getMineName(placa);
  openOverlay(document.getElementById('mine-name-modal'), { focusSelector: '#mine-name-input' });
}

function closeMineNameEditor() {
  editingMineTitle = null;
  closeOverlay(document.getElementById('mine-name-modal'));
}

function saveMineName(event) {
  event.preventDefault();
  if (!editingMineTitle) return;
  const placa = editingMineTitle;
  const name = cleanMineName(document.getElementById('mine-name-input').value);
  state.mineNames.set(editingMineTitle, name);
  const saved = persistMineNames();
  closeMineNameEditor();
  refreshAfterDataChange();
  const editButton = state.modalPlaca === placa
    ? document.querySelector('[data-modal-action="mine-name"]')
    : Array.from(document.querySelectorAll('.mine-name-edit')).find((button) => button.dataset.placa === placa);
  editButton?.focus({ preventScroll: true });
  showToast(saved ? (name ? 'Nombre de mina guardado' : 'Nombre de mina eliminado') : 'No se pudo guardar en este dispositivo', saved ? 'success' : 'error');
}

// Se hidrata la iconografía SVG y se inicializa la PWA antes de que el
// navegador dispare beforeinstallprompt.
hydrateIcons();
initPwa();

// ═══════════════════════════════════════
// Persistencia local
// ═══════════════════════════════════════

function loadPersistedResults() {
  try {
    const saved = localStorage.getItem('anna_results');
    if (saved) {
      const parsed = JSON.parse(saved);
      Object.entries(parsed).forEach(([key, value]) => {
        state.results.set(key, value);
      });
    }

    const savedResolved = localStorage.getItem('anna_resolved');
    if (savedResolved) {
      state.resolvedNotifications = new Set(JSON.parse(savedResolved));
    }

    const savedPinned = localStorage.getItem('anna_pinned');
    if (savedPinned) {
      state.pinnedTitles = new Set(JSON.parse(savedPinned));
    }
    const savedArchived = localStorage.getItem('anna_archived');
    if (savedArchived) state.archivedTitles = new Set(JSON.parse(savedArchived));

    const savedHistory = localStorage.getItem('anna_scan_history');
    if (savedHistory) {
      const parsedHistory = JSON.parse(savedHistory);
      state.scanHistory = Array.isArray(parsedHistory) ? parsedHistory.slice(0, MAX_SCAN_HISTORY) : [];
    }
  } catch (e) {
    console.error('Error loading persisted results:', e);
  }
}

function persistResults() {
  try {
    const obj = {};
    state.results.forEach((value, key) => {
      obj[key] = value;
    });
    localStorage.setItem('anna_results', JSON.stringify(obj));
    localStorage.setItem('anna_resolved', JSON.stringify([...state.resolvedNotifications]));
    localStorage.setItem('anna_pinned', JSON.stringify([...state.pinnedTitles]));
    localStorage.setItem('anna_archived', JSON.stringify([...state.archivedTitles]));
  } catch (e) {
    console.error('Error persisting results:', e);
  }
}

function persistScanHistory() {
  try {
    localStorage.setItem('anna_scan_history', JSON.stringify(state.scanHistory.slice(0, MAX_SCAN_HISTORY)));
  } catch (e) {
    console.error('Error persisting scan history:', e);
  }
}

// ═══════════════════════════════════════
// Utilidades de notificaciones y fechas
// ═══════════════════════════════════════

function getNotificationId(notif) {
  // ID único por placa + fecha + número
  const date = notif['Fecha de publicación'] || notif['Fecha'] || '';
  const num = notif['Número'] || notif['Numero'] || '';
  const placa = notif.placa || '';
  return `${placa}_${date}_${num}`.replace(/\s+/g, '_');
}

function getNotificationYear(notif, fallbackDate = '') {
  const candidates = [
    notif?.['Fecha de publicación'],
    notif?.['Fecha'],
    notif?.firstSeenAt,
    fallbackDate || notif?.scrapedAt
  ];
  for (const raw of candidates) {
    if (raw === null || raw === undefined || raw === '') continue;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      const isoYear = trimmed.match(/^(\d{4})[-/]/);
      if (isoYear) return isoYear[1];
      if (trimmed.length <= 40) {
        const textYear = trimmed.match(/\b(?:19|20)\d{2}\b/);
        if (textYear) return textYear[0];
      }
    }
    const numeric = Number(raw);
    if (Number.isFinite(numeric) && numeric > 1e11) {
      return String(new Date(numeric).getFullYear());
    }
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return String(parsed.getFullYear());
    }
  }
  return '';
}

function notificationMatchesYear(notif, year, fallbackDate = '') {
  if (!year) return true;
  return getNotificationYear(notif, fallbackDate) === String(year);
}

/**
 * Devuelve las notificaciones de un resultado filtradas por el año activo.
 * El filtro de año es global (dashboard, notificaciones, contadores y modal).
 */
function getFilteredNotifications(result, placa, year = state.notifYearFilter, month = state.notifMonthFilter) {
  const list = Array.isArray(result?.notifications) ? result.notifications : [];
  const fallback = result?.scrapedAt || '';
  return list.filter((notif) => {
    if (year && !notificationMatchesYear(notif, year, fallback)) return false;
    if (month) {
      const date = getNotificationDate(notif, fallback);
      if (!date || String(date.getMonth() + 1).padStart(2, '0') !== String(month)) return false;
    }
    return true;
  });
}

function isMassNotification(notif) {
  if (!notif) return false;
  const tipo = String(notif['Tipo notificación'] || notif['Tipo notificacion'] || notif.tipo || '').toLowerCase();
  if (tipo.includes('masivo')) return true;
  if (notif['Auto Masivo_url'] || notif['Auto_Masivo_url']) return true;
  const content = String(notif.content || notif['Resumen (Resuelve)'] || '').toLowerCase();
  return content.includes('auto masivo');
}

function parseDateValue(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (typeof raw === 'number') {
    // Segundos vs milisegundos
    const ms = raw < 1e11 ? raw * 1000 : raw;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const str = String(raw).trim();
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}/.test(str)) {
    const full = new Date(str);
    if (!Number.isNaN(full.getTime())) return full;
  }
  const iso = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  }
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getNotificationDate(notif, fallbackDate = '') {
  const candidates = [
    notif['Fecha de publicación'],
    notif['Fecha'],
    notif.firstSeenAt,
    fallbackDate || notif.scrapedAt
  ];
  for (const raw of candidates) {
    const d = parseDateValue(raw);
    if (d) return d;
  }
  return null;
}

function formatShortDate(raw) {
  const d = parseDateValue(raw);
  if (!d) return raw ? String(raw) : '-';
  return d.toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatDateTime(raw) {
  const d = parseDateValue(raw);
  if (!d) return raw ? String(raw) : '-';
  const hasTime = !/^\d{4}-\d{2}-\d{2}$/.test(String(raw || '').trim());
  return d.toLocaleString('es-CO', hasTime
    ? { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: 'short', year: 'numeric' });
}

// Se conserva el nombre usado por el código existente.
function formatDate(dateStr) {
  return formatDateTime(dateStr);
}

function timeAgo(dateStr) {
  const date = parseDateValue(dateStr);
  if (!date) return '';
  const diff = Date.now() - date.getTime();
  if (diff < 0) return 'Ahora';
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Ahora';
  if (mins < 60) return `Hace ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Ayer';
  if (days < 30) return `Hace ${days} días`;
  const months = Math.floor(days / 30);
  if (months < 12) return `Hace ${months} ${months === 1 ? 'mes' : 'meses'}`;
  const years = Math.floor(months / 12);
  return `Hace ${years} ${years === 1 ? 'año' : 'años'}`;
}

function capitalize(text) {
  const s = String(text || '');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function getMonthGroupInfo(date) {
  if (!date) {
    return { key: 'sin-fecha', label: 'Sin fecha', timestamp: -Infinity };
  }
  const y = date.getFullYear();
  const m = date.getMonth();
  return {
    key: `${y}-${String(m + 1).padStart(2, '0')}`,
    label: capitalize(date.toLocaleDateString('es-CO', { month: 'long', year: 'numeric' })),
    timestamp: new Date(y, m, 1).getTime()
  };
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

// ═══════════════════════════════════════
// Enlaces de notificaciones
// ═══════════════════════════════════════

function prettyLinkKey(key) {
  return capitalize(String(key || '')
    .replace(/_url$/i, '')
    .replace(/_link$/i, '')
    .replace(/_/g, ' ')
    .trim());
}

function extractNotificationLinks(notif) {
  const links = [];
  const add = (url, label, shortLabel, kind, priority) => {
    if (!url || links.some((l) => l.url === url)) return;
    links.push({ url, label, shortLabel, kind, priority });
  };

  const massUrl = notif['Auto Masivo_url'] || notif['Auto_Masivo_url'] || notif['Auto masivo_url'] || '';
  const directAutoUrl = notif['Auto Parme (Directo)_url'] || notif['Auto Parme (Directo)'] || '';
  const baseEstadoUrl = notif['Documento_url'] || notif['Documento_URL'] || '';
  const firstPage = Number(String(notif['Página del PDF'] || '').split(',')[0]);
  const estadoUrl = baseEstadoUrl && firstPage > 0 ? `${baseEstadoUrl}#page=${firstPage}` : baseEstadoUrl;

  if (massUrl) add(massUrl, 'Abrir auto masivo (PDF)', 'Auto masivo (PDF)', 'mass', 1);
  if (directAutoUrl) add(directAutoUrl, 'Abrir auto (PDF)', 'Auto directo (PDF)', 'auto', 2);
  if (estadoUrl) {
    const isSecondary = Boolean(massUrl || directAutoUrl);
    add(
      estadoUrl,
      isSecondary ? 'Ver Estado' : 'Abrir documento (PDF)',
      isSecondary ? 'Estado (PDF)' : 'Documento (PDF)',
      isSecondary ? 'estado' : 'doc',
      isSecondary ? 3 : 1
    );
  }

  if (Array.isArray(notif.links)) {
    notif.links.forEach((l) => {
      if (l && l.url) add(l.url, l.label || l.text || 'Documento (PDF)', l.label || l.text || 'Documento (PDF)', 'other', 5);
    });
  }

  Object.entries(notif).forEach(([key, value]) => {
    if ((!key.includes('_url') && !key.includes('_link')) || !value || typeof value !== 'string') return;
    if (['Documento_url', 'Documento_URL', 'Auto Parme (Directo)_url', 'Auto Masivo_url', 'Auto_Masivo_url', 'Auto masivo_url'].includes(key)) return;
    add(value, prettyLinkKey(key), prettyLinkKey(key), 'other', 5);
  });

  links.sort((a, b) => (a.priority || 9) - (b.priority || 9));

  const primary = links.find((l) => l.kind === 'mass')
    || links.find((l) => l.kind === 'auto')
    || links.find((l) => l.kind === 'doc')
    || links[0]
    || null;
  const secondary = links.find((l) => l !== primary && ['estado', 'auto', 'doc'].includes(l.kind)) || null;

  return { primary, secondary, all: links };
}

function renderNotificationLinksHtml(notif, { compact = false } = {}) {
  const { primary, all } = extractNotificationLinks(notif);
  if (!all.length) return '';
  return all.map((l) => {
    const isPrimary = primary && l.url === primary.url && l.kind === primary.kind;
    const cls = isPrimary ? 'notification-link primary' : 'notification-link secondary';
    const label = isPrimary ? primary.label : l.label;
    return `
      <a href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer" class="${cls}${compact ? ' !py-2' : ''}">
        ${icon(isPrimary ? 'download' : 'external-link', 'h-3.5 w-3.5')}
        ${escapeHtml(label)}
      </a>
    `;
  }).join('');
}

// ═══════════════════════════════════════
// API Calls
// ═══════════════════════════════════════

let newlyDiscovered = [];
function toggleResolveNotification(id, options = {}) {
  const { silent = false, refresh = true } = options;
  const wasResolved = state.resolvedNotifications.has(id);
  if (wasResolved) {
    state.resolvedNotifications.delete(id);
  } else {
    state.resolvedNotifications.add(id);
  }
  persistResults();
  if (refresh) refreshAfterDataChange();
  if (!silent) {
    const label = wasResolved ? 'Notificación marcada como pendiente' : 'Notificación marcada como resuelta';
    showToast(label, wasResolved ? 'info' : 'success', {
      actionLabel: 'Deshacer',
      onAction: () => {
        if (wasResolved) state.resolvedNotifications.add(id);
        else state.resolvedNotifications.delete(id);
        persistResults();
        refreshAfterDataChange();
      }
    });
  }
  return !wasResolved;
}

function refreshAfterDataChange({ modal = true } = {}) {
  renderTitlesGrid();
  renderTitlesList();
  renderNotifications();
  updateStats();
  renderAttentionPanel();
  if (modal && state.modalPlaca && isOverlayVisible(document.getElementById('detail-modal'))) {
    renderTitleDetail(state.modalPlaca, { preserveScroll: true });
  }
}

function setTitleArchived(placa, archived) {
  if (!state.titles.includes(placa)) return;
  if (archived) state.archivedTitles.add(placa);
  else state.archivedTitles.delete(placa);
  persistResults();
  refreshAfterDataChange();
}

function toggleTitleArchive(placa) {
  const archived = !state.archivedTitles.has(placa);
  setTitleArchived(placa, archived);
  showToast(archived ? `${placa} archivado. Se conserva su historial.` : `${placa} restaurado`, 'info', {
    actionLabel: 'Deshacer',
    onAction: () => setTitleArchived(placa, !archived)
  });
}

function openTitleActions(placa) {
  if (!state.titles.includes(placa)) return;
  actionTitle = placa;
  document.getElementById('title-actions-plate').textContent = placa;
  const archive = document.getElementById('title-actions-archive');
  archive.textContent = state.archivedTitles.has(placa) ? 'Restaurar título' : 'Archivar título';
  openOverlay(document.getElementById('title-actions-modal'), { focusSelector: '#title-actions-archive' });
}

function closeTitleActions() {
  actionTitle = null;
  closeOverlay(document.getElementById('title-actions-modal'));
}

async function fetchTitles() {
  let serverTitles = null;
  try {
    const res = await fetch(`${API_BASE}/titles`);
    if (!res.ok) {
      throw new Error(`Server returned ${res.status}: ${res.statusText}`);
    }
    const data = await res.json();
    serverTitles = Array.isArray(data.titles) ? data.titles : [];
  } catch (error) {
    console.error('Error fetching titles:', error);
    state.titles = loadDefaultTitles();
    return state.titles;
  }

  // El backend puede ser efímero (serverless); localStorage conserva los
  // títulos editados por el usuario y se sincroniza de vuelta al servidor.
  let savedTitles = null;
  try {
    const saved = localStorage.getItem('anna_titles');
    if (saved) savedTitles = JSON.parse(saved);
  } catch (e) {
    console.error('Error loading saved titles:', e);
  }

  if (Array.isArray(savedTitles) && savedTitles.length > 0) {
    state.titles = savedTitles;
    if (JSON.stringify(savedTitles) !== JSON.stringify(serverTitles)) {
      saveTitles(savedTitles);
    }
    return state.titles;
  }

  if (serverTitles && serverTitles.length > 0) {
    state.titles = serverTitles;
    return state.titles;
  }

  state.titles = loadDefaultTitles();
  return state.titles;
}

function loadDefaultTitles() {
  try {
    const saved = localStorage.getItem('anna_titles');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {
    console.error('Error loading saved titles:', e);
  }
  return [
    'FAF-143', 'FAF-144', 'FAF-14C', 'FD5-10K', 'FD5-10V1',
    'GE3-11571X', 'GE3-11572X', 'HB1-103', 'HB1-105',
    'HH2-12001X', 'IE7-14541', 'IE7-14581', 'IJN-11331',
    'IL3-16181', 'IL3-16201', 'SGL-09001'
  ];
}

function getNotificationText(notif) {
  if (notif.content) {
    return escapeHtml(notif.content).replace(/\n/g, '<br>');
  }
  return Object.entries(notif)
    .filter(([key]) => !key.includes('_url') && !key.includes('_link') &&
      key !== 'placa' && key !== 'scrapedAt' && key !== 'links' &&
      key !== 'Resumen (Resuelve)' && key !== 'isNew' && key !== 'firstSeenAt')
    .map(([key, value]) => {
      const text = typeof value === 'object' && value !== null ? JSON.stringify(value) : value;
      return `<strong>${escapeHtml(key)}:</strong> ${escapeHtml(text)}`;
    })
    .join('<br>');
}

async function saveTitles(titles) {
  try {
    await fetch(`${API_BASE}/titles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ titles })
    });
  } catch (e) {
    console.error('Error saving titles:', e);
  }
  try {
    localStorage.setItem('anna_titles', JSON.stringify(titles));
  } catch (e) {
    console.error('Error saving titles locally:', e);
  }
}

async function scrapeTitle(placa, signal, { careful = true } = {}) {
  try {
    const catalogComplete = careful ? await syncHolderCatalog() : true;
    // Cache buster to ensure fresh data
    const res = await fetch(`${API_BASE}/scrape/${encodeURIComponent(placa)}?fresh=1&_t=${Date.now()}`, { signal });
    if (!res.ok) {
      throw new Error(`Backend off line o error del servidor (${res.status})`);
    }

    const text = await res.text();
    if (!text) {
      throw new Error('Respuesta vacía del servidor');
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error('Respuesta inválida del servidor (no es JSON)');
    }
    if (!state.titles.includes(placa)) return data;
    if (signal?.aborted) return null;
    if (!state.titles.includes(placa)) return data;

    // Merge existing user config and handle 'NEW' badge tracking
    const existing = state.results.get(placa) || {};
    const hadBaseline = Boolean(existing.scrapedAt);

    data.tipo = existing.userDefinedTipo || data.tipo || existing.tipo || 'Título';
    data.userDefinedTipo = existing.userDefinedTipo;
    data.tipoEditadoUsuario = existing.tipoEditadoUsuario;
    data.tipoPendienteCatalogo = existing.tipoPendienteCatalogo;

    if (existing.userDefinedMineral) {
      data.mineral = existing.userDefinedMineral;
      data.userDefinedMineral = existing.userDefinedMineral;
    } else {
      data.mineral = data.mineral || existing.mineral || '';
    }

    data.titular = data.titular || existing.titular || '';
    data.holderKinds = existing.holderKinds;
    const inferredHolder = identifyHolder(data.titular);
    if (inferredHolder && !state.holderRecords.has(placa)) {
      state.holderRecords.set(placa, { holder: inferredHolder.name, holderId: inferredHolder.id, inferred: true });
      data.holderInferred = true;
      persistHolderStorage();
    } else {
      data.holderInferred = existing.holderInferred || false;
    }
    if (state.holderRecords.has(placa)) {
      data.titular = state.holderRecords.get(placa).holder;
      const kind = state.holderRecords.get(placa).kind;
      if (kind && !existing.userDefinedTipo) data.tipo = kind === 'Solicitud' ? 'Aplicación' : 'Título';
    }
    data.etapa = data.etapa || existing.etapa || '';
    data.municipio = data.municipio || existing.municipio || '';

    data.scrapedAt = new Date().toISOString();

    const oldNotifs = existing.notifications || [];
    // Une los resultados anteriores si la consulta falló o quedó incompleta.
    // Una respuesta parcial nunca debe borrar alertas ya conocidas.
    const received = Array.isArray(data.notifications) ? data.notifications : [];
    const receivedIds = new Set(received.map((n) => getNotificationId({ ...n, placa })));
    const retained = oldNotifs.filter((n) => !receivedIds.has(getNotificationId({ ...n, placa })))
      .map((n) => ({ ...n, retainedFromHistory: true }));
    data.notifications = [...received, ...retained];
    data.hasNotifications = data.notifications.length > 0;
    const oldIds = new Set(oldNotifs.map((n) => getNotificationId({ ...n, placa })));

    if (data.notifications) {
      data.notifications.forEach((n) => {
        const id = getNotificationId({ ...n, placa });

        let diffDays = 0;
        const dateStr = n['Fecha de publicación'] || n['Fecha'] || '';
        if (dateStr) {
          const pubDate = new Date(dateStr);
          if (!isNaN(pubDate)) {
            diffDays = (Date.now() - pubDate) / (1000 * 60 * 60 * 24);
          }
        }
        const isRecentPublication = diffDays <= 45;

        if (!oldIds.has(id)) {
          n.firstSeenAt = Date.now();
          n.isNew = isRecentPublication;
          if (hadBaseline) {
            newlyDiscovered.push({ placa, notif: n });
          }
        } else {
          const oldN = oldNotifs.find((on) => getNotificationId({ ...on, placa }) === id);
          if (oldN && oldN.firstSeenAt) {
            n.firstSeenAt = oldN.firstSeenAt;
            n.isNew = isRecentPublication && ((Date.now() - oldN.firstSeenAt) < 30 * 60 * 1000);
          } else {
            n.isNew = isRecentPublication && hadBaseline;
          }
        }
      });
    }

    if (!catalogComplete) {
      data.scanComplete = false;
      data.scanWarnings = [...new Set([...(data.scanWarnings || []), 'No se pudo verificar por completo el titular en la ANM.'])];
    }
    state.results.set(placa, data);
    persistResults();
    if (careful && state.titles.includes(placa) && !state.archivedTitles.has(placa) && !signal?.aborted) {
      try {
        const review = await scanWatchedPublications([placa], {
          careful: true, signal,
          onMatch: applyHolderMatches,
          onIncomplete: (row, info) => { if (info?.scope === 'title') updateHolderReview(row, false); },
          onChecked: (row) => updateHolderReview(row, true),
          onProgress: ({ page, checked }) => holderStatus(`Revisión adicional · página ${page} · ${checked} publicaciones.`)
        });
        const pending = review.incomplete + review.failures;
        if (pending) {
          const current = state.results.get(placa) || {};
          state.results.set(placa, {
            ...current, scanComplete: false,
            scanWarnings: [...new Set([...(current.scanWarnings || []), `${pending} publicaciones relacionadas con esta placa requieren revisión.`])]
          });
          persistResults();
        }
        holderStatus(`Revisión de ${placa} terminada. ${review.checked} publicaciones revisadas.`);
      } catch (error) {
        holderStatus(`La revisión de publicaciones de ${placa} quedó incompleta. ${error.message}`);
        const current = state.results.get(placa) || {};
        state.results.set(placa, {
          ...current, scanComplete: false,
          scanWarnings: [...new Set([...(current.scanWarnings || []), 'La revisión de publicaciones por titular quedó incompleta.'])]
        });
        persistResults();
      }
      renderHolderUnresolved();
    }
    return state.results.get(placa) || data;
  } catch (error) {
    if (signal?.aborted) return null;
    console.error(`Error scraping ${placa}:`, error);
    const existing = state.results.get(placa) || {};
    const errorResult = {
      ...existing,
      placa,
      error: error.message,
      scrapedAt: new Date().toISOString()
    };
    state.results.set(placa, errorResult);
    persistResults();
    return errorResult;
  }
}

function getTitleSnapshotMap() {
  const map = new Map();
  state.titles.forEach((placa) => {
    const r = state.results.get(placa);
    const notifs = Array.isArray(r?.notifications) ? r.notifications : [];
    map.set(placa, {
      hadResult: Boolean(r),
      hadScrapedAt: Boolean(r?.scrapedAt),
      error: r?.error || '',
      ids: new Set(notifs.map((n) => getNotificationId({ ...n, placa })))
    });
  });
  return map;
}

function buildScanChanges(beforeMap) {
  const changes = [];
  state.titles.forEach((placa) => {
    const r = state.results.get(placa);
    if (!r) return;
    const before = beforeMap.get(placa) || { hadResult: false, hadScrapedAt: false, error: '', ids: new Set() };

    if (r.error) {
      if (before.error !== r.error) {
        changes.push({ placa, type: 'error', text: 'Error al escanear' });
      }
      return;
    }

    const notifs = Array.isArray(r.notifications) ? r.notifications : [];
    const currentIds = new Set(notifs.map((n) => getNotificationId({ ...n, placa })));
    let added = 0;
    currentIds.forEach((id) => { if (!before.ids.has(id)) added++; });
    let removed = 0;
    before.ids.forEach((id) => { if (!currentIds.has(id)) removed++; });

    if (!before.hadScrapedAt) {
      if (notifs.length > 0) {
        changes.push({ placa, type: 'first', count: notifs.length, text: `${notifs.length} notificación(es)` });
      }
      return;
    }

    if (added > 0) {
      const massAdded = notifs.some((n) => currentIds.has(getNotificationId({ ...n, placa }))
        && !before.ids.has(getNotificationId({ ...n, placa }))
        && isMassNotification(n));
      changes.push({ placa, type: massAdded ? 'mass' : 'new', count: added, text: `+${added} nueva(s)` });
    }
    if (removed > 0) {
      changes.push({ placa, type: 'removed', count: removed, text: `-${removed} retirada(s)` });
    }
  });
  return changes.slice(0, 12);
}

function recordScanHistory(entry) {
  state.scanHistory.unshift(entry);
  state.scanHistory = state.scanHistory.slice(0, MAX_SCAN_HISTORY);
  persistScanHistory();
  renderScanHistory();
}

async function notifyScanResults(newCount) {
  if (newCount <= 0) return;
  const notificationState = getNotificationState();
  if (!notificationState.enabled) return;

  const massItems = newlyDiscovered.filter((d) => isMassNotification(d.notif));
  const massPlacas = [...new Set(massItems.map((d) => d.placa))];
  const placas = [...new Set(newlyDiscovered.map((d) => d.placa))];
  const placasLabel = placas.slice(0, 3).join(', ') + (placas.length > 3 ? ` y ${placas.length - 3} más` : '');

  if (massPlacas.length > 0) {
    const lista = massPlacas.slice(0, 3).join(', ') + (massPlacas.length > 3 ? ` y ${massPlacas.length - 3} más` : '');
    await showAppNotification('ANNA: nuevo auto masivo', {
      body: `Se detectó un auto masivo en ${lista}. Ábrelo para revisar el plazo y las actuaciones.`,
      tag: `anna-mass-${Date.now()}`,
      url: '/?view=notifications'
    });
  } else {
    await showAppNotification('ANNA: nuevas notificaciones', {
      body: `${newCount} notificación(es) nueva(s) en ${placasLabel}.`,
      tag: `anna-notif-${Date.now()}`,
      url: '/?view=notifications'
    });
  }
}

async function scrapeAll() {
  if (state.isScanning || state.holderHistoryController) return;
  state.isScanning = true;
  const catalogComplete = await syncHolderCatalog();
  const activeTitles = state.titles.filter((title) => !state.archivedTitles.has(title));
  if (activeTitles.length === 0) {
    state.isScanning = false;
    showToast('Agrega o restaura un título antes de escanear.', 'info');
    return;
  }

  state.abortController = new AbortController();
  state.scanCancelled = false;
  state.scanProgress = { current: 0, total: activeTitles.length };
  state.scanningTitles = new Set();
  newlyDiscovered = [];

  const scanStartedAt = Date.now();
  const beforeMap = getTitleSnapshotMap();

  showProgress();
  updateScanButton(true);
  renderTitlesGrid();

  const individualTitles = activeTitles;
  const total = individualTitles.length;
  let nextIndex = 0;
  let completed = 0;
  let errors = 0;
  const concurrency = Math.min(4, Math.max(1, total));

  const worker = async () => {
    while (state.isScanning && !state.scanCancelled) {
      const idx = nextIndex++;
      if (idx >= total) return;

      const title = individualTitles[idx];
      if (state.archivedTitles.has(title) || !state.titles.includes(title)) {
        completed++;
        state.scanProgress.current = completed;
        continue;
      }
      state.scanningTitles.add(title);
      updateProgressUI(title);
      renderTitlesGrid();

      const data = await scrapeTitle(title, state.abortController.signal, { careful: false });
      if (data?.error || data?.scanComplete === false) errors++;
      completed++;
      state.scanProgress.current = completed;
      state.scanningTitles.delete(title);

      if (!state.isScanning || state.scanCancelled) return;
      updateProgressUI(individualTitles[nextIndex] || title);
      renderTitlesGrid();
      updateStats();
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  if (!catalogComplete && !state.scanCancelled) {
    errors++;
    for (const title of activeTitles) {
      const result = state.results.get(title) || {};
      state.results.set(title, {
        ...result, scanComplete: false,
        scanWarnings: [...new Set([...(result.scanWarnings || []), 'No se pudo verificar por completo el titular en la ANM.'])]
      });
    }
    persistResults();
  }
  if (!state.scanCancelled && activeTitles.length) {
    try {
      const candidatesByTitle = new Map(activeTitles.map((title) => [title, 0]));
      const grouped = await scanWatchedPublications(activeTitles, {
        careful: true, signal: state.abortController.signal,
        onMatch: applyHolderMatches,
        onIncomplete: (row, info) => {
          if (info?.scope !== 'title') return;
          updateHolderReview(row, false);
          for (const title of info?.titles || []) {
            if (candidatesByTitle.has(title)) candidatesByTitle.set(title, candidatesByTitle.get(title) + 1);
          }
        },
        onChecked: (row) => updateHolderReview(row, true),
        onProgress: ({ page, checked }) => holderStatus(`Revisando publicaciones · página ${page} · ${checked} revisadas.`)
      });
      if (grouped.incomplete || grouped.failures) errors++;
      for (const title of activeTitles) {
        const result = state.results.get(title) || {};
        const partial = candidatesByTitle.get(title) || 0;
        state.results.set(title, {
          ...result,
          scanComplete: result.scanComplete !== false && partial === 0 && catalogComplete,
          scanWarnings: [...new Set([...(result.scanWarnings || []), ...(partial ? [`${partial} publicaciones relacionadas con esta placa requieren revisión.`] : [])])],
          scanNotes: [...new Set([...(result.scanNotes || []), 'Revisión de publicaciones de la ANM.',
            ...(grouped.checked ? [`${grouped.checked} publicaciones del listado general revisadas.`] : [])])]
        });
      }
      persistResults();
      renderHolderUnresolved();
      holderStatus(`Publicaciones revisadas · ${grouped.checked} revisadas · ${grouped.incomplete + grouped.failures} con revisión pendiente. El historial se puede revisar abajo.`);
    } catch (error) {
      if (!state.scanCancelled) {
        errors++;
        holderStatus(`La revisión de publicaciones quedó incompleta. ${error.message}`);
      }
    }
  }

  const wasCancelled = state.scanCancelled || !state.isScanning;
  state.scanningTitles = new Set();
  state.scanProgress.current = completed;
  state.isScanning = false;
  state.scanCancelled = false;
  state.abortController = null;

  hideProgress();
  updateScanButton(false);
  renderTitlesGrid();
  renderNotifications();
  updateStats();
  renderAttentionPanel();

  if (wasCancelled) {
    updateScanStatusIndicators();
    showToast('Escaneo cancelado', 'info');
    return;
  }

  updateLastScan();

  const newCount = newlyDiscovered.length;
  const massCount = newlyDiscovered.filter((d) => isMassNotification(d.notif)).length;
  const alerts = getAlertCount();
  const changes = buildScanChanges(beforeMap);

  recordScanHistory({
    at: new Date(scanStartedAt).toISOString(),
    durationMs: Date.now() - scanStartedAt,
    scanned: completed,
    total,
    newCount,
    newMassCount: massCount,
    alerts,
    errors,
    changes
  });

  if (newCount > 0) {
    const extra = massCount > 0 ? ` (${massCount} auto(s) masivo(s))` : '';
    showToast(`Escaneo completo: ${newCount} notificación(es) nueva(s)${extra}`, massCount > 0 ? 'error' : 'success');
  } else if (errors > 0) {
    showToast(`Escaneo completo con ${errors} error(es). Revisa los títulos marcados.`, 'error');
  } else if (alerts > 0) {
    showToast(`Escaneo completo. ${alerts} título(s) tienen notificaciones pendientes.`, 'info');
  } else {
    showToast('Escaneo completo. Sin notificaciones pendientes.', 'success');
  }

  await notifyScanResults(newCount);
}

function cancelScan() {
  if (!state.isScanning) return;
  state.scanCancelled = true;
  state.abortController?.abort();
  showToast('Cancelando escaneo...', 'info');
}

async function clearCache() {
  try {
    await fetch(`${API_BASE}/clear-cache`, { method: 'POST' });
    showToast('Caché limpiada', 'success');
  } catch (e) {
    console.error('Error clearing cache:', e);
    showToast('No se pudo limpiar la caché', 'error');
  }
}

// ═══════════════════════════════════════
// Helpers de estado y contadores
// ═══════════════════════════════════════

function isScannedResult(result) {
  return Boolean(
    result && (
      result.scrapedAt ||
      result.error ||
      result.hasNotifications ||
      (Array.isArray(result.notifications) && result.notifications.length > 0)
    )
  );
}

function getUnresolvedCount(result, placa) {
  if (!result || !result.hasNotifications) return 0;
  const notifications = getFilteredNotifications(result, placa);
  return notifications.filter((n) => !state.resolvedNotifications.has(getNotificationId({ ...n, placa }))).length;
}

function getAlertCount() {
  let count = 0;
  state.results.forEach((result, placa) => {
    if (state.archivedTitles.has(placa)) return;
    if (getUnresolvedCount(result, placa) > 0) count++;
  });
  return count;
}

function getTotalUnresolvedNotificationsCount() {
  let count = 0;
  state.results.forEach((result, placa) => {
    if (state.archivedTitles.has(placa)) return;
    count += getUnresolvedCount(result, placa);
  });
  return count;
}

function getCleanCount() {
  let count = 0;
  state.results.forEach((result, placa) => {
    if (state.archivedTitles.has(placa)) return;
    if (!isScannedResult(result) || result.error || result.scanComplete === false) return;
    if (state.notifYearFilter && getFilteredNotifications(result, placa).length === 0) return;
    if (getUnresolvedCount(result, placa) === 0) count++;
  });
  return count;
}

function getPendingCount() {
  let pending = 0;
  state.titles.forEach((placa) => {
    if (state.archivedTitles.has(placa)) return;
    if (!isScannedResult(state.results.get(placa))) pending++;
  });
  return pending;
}

function getResolvedPercentage() {
  let totalNotifs = 0;
  let resolvedNotifs = 0;
  state.results.forEach((result, placa) => {
    if (state.archivedTitles.has(placa)) return;
    if (result && result.notifications) {
      const notifications = getFilteredNotifications(result, placa);
      totalNotifs += notifications.length;
      notifications.forEach((n) => {
        if (state.resolvedNotifications.has(getNotificationId({ ...n, placa }))) {
          resolvedNotifs++;
        }
      });
    }
  });
  if (totalNotifs === 0) return 0;
  return Math.round((resolvedNotifs / totalNotifs) * 100);
}

// ═══════════════════════════════════════
// Toasts, overlays y confirmaciones
// ═══════════════════════════════════════

function showToast(message, type = 'info', options = {}) {
  const { actionLabel = '', onAction = null, duration = actionLabel ? 8000 : 3400 } = options || {};
  const container = document.getElementById('toast-container') || document.body;

  while (container.children.length >= 3) {
    container.firstElementChild?.remove();
  }

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.setAttribute('role', 'status');

  const iconName = type === 'success' ? 'circle-check' : type === 'error' ? 'alert-triangle' : type === 'warning' ? 'alert-triangle' : 'info';
  const iconColor = type === 'success' ? 'text-green-400' : type === 'error' ? 'text-red-400' : type === 'warning' ? 'text-amber-400' : 'text-blue-400';
  const iconWrap = document.createElement('span');
  iconWrap.className = `shrink-0 ${iconColor}`;
  iconWrap.innerHTML = icon(iconName, 'h-4 w-4');

  const messageEl = document.createElement('span');
  messageEl.className = 'toast-message';
  messageEl.textContent = message;

  toast.append(iconWrap, messageEl);

  let dismissTimer = null;
  const dismiss = () => {
    if (!toast.isConnected || toast.classList.contains('leaving')) return;
    if (dismissTimer) clearTimeout(dismissTimer);
    toast.classList.add('leaving');
    setTimeout(() => toast.remove(), 260);
  };

  if (actionLabel) {
    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.className = 'toast-action';
    actionBtn.textContent = actionLabel;
    actionBtn.addEventListener('click', () => {
      try {
        onAction?.();
      } finally {
        dismiss();
      }
    });
    toast.appendChild(actionBtn);
  }

  container.appendChild(toast);
  dismissTimer = setTimeout(dismiss, duration);
}

function isOverlayVisible(el) {
  return Boolean(el) && window.getComputedStyle(el).display !== 'none';
}

function openOverlay(el, { focusSelector = '' } = {}) {
  if (!el) return;
  const alreadyVisible = isOverlayVisible(el);
  if (!alreadyVisible) {
    el._prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.style.display = 'flex';
  }
  syncBodyScrollLock();
  const selector = focusSelector || '[data-autofocus]';
  let target = selector ? el.querySelector(selector) : null;
  if (!target) {
    target = Array.from(el.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .find((node) => node.getClientRects().length > 0);
  }
  if (target) {
    try {
      target.focus({ preventScroll: true });
    } catch {
      target.focus();
    }
  }
}

function closeOverlay(el) {
  if (!el) return;
  el.style.display = 'none';
  syncBodyScrollLock();
  const prev = el._prevFocus;
  el._prevFocus = null;
  if (prev && prev.isConnected) {
    try {
      prev.focus({ preventScroll: true });
    } catch {
      // ignore
    }
  }
}

function confirmAction({
  title = 'Confirmar acción',
  message = '',
  confirmText = 'Confirmar',
  cancelText = 'Cancelar',
  tone = 'danger',
  iconName = 'alert-triangle'
} = {}) {
  const modal = document.getElementById('confirm-modal');
  if (!modal) {
    return Promise.resolve(window.confirm(message));
  }
  if (state.confirmResolver) settleConfirm(false);

  const titleEl = document.getElementById('confirm-title');
  const messageEl = document.getElementById('confirm-message');
  const iconWrap = document.getElementById('confirm-icon');
  const okBtn = document.getElementById('confirm-ok');
  const cancelBtn = document.getElementById('confirm-cancel');
  if (titleEl) titleEl.textContent = title;
  if (messageEl) messageEl.textContent = message;
  if (iconWrap) {
    iconWrap.classList.toggle('info', tone !== 'danger');
    iconWrap.innerHTML = icon(iconName, 'h-5 w-5');
  }
  if (okBtn) okText(okBtn, confirmText, tone);
  if (cancelBtn) cancelBtn.textContent = cancelText;

  return new Promise((resolve) => {
    state.confirmResolver = resolve;
    openOverlay(modal, { focusSelector: '#confirm-cancel' });
  });
}

function okText(btn, text, tone) {
  btn.textContent = text;
  if (tone === 'danger') {
    btn.classList.add('btn-danger');
    btn.classList.remove('btn-primary');
  } else {
    btn.classList.remove('btn-danger');
    btn.classList.add('btn-primary');
  }
}

function settleConfirm(value) {
  const resolver = state.confirmResolver;
  state.confirmResolver = null;
  closeOverlay(document.getElementById('confirm-modal'));
  if (resolver) resolver(Boolean(value));
}

function updateStats() {
  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };
  setText('stat-total-value', state.titles.filter((title) => !state.archivedTitles.has(title)).length);
  setText('stat-alerts-value', getAlertCount());
  setText('stat-clean-value', getCleanCount());
  setText('stat-pending-value', getPendingCount());
  setText('stat-resolved-value', `${getResolvedPercentage()}%`);

  const totalNotifs = getTotalUnresolvedNotificationsCount();
  const badge = document.getElementById('notification-count');
  if (badge) {
    badge.textContent = totalNotifs;
    badge.classList.toggle('hidden', totalNotifs === 0);
  }
  const bottomBadge = document.getElementById('bottom-notif-badge');
  if (bottomBadge) {
    bottomBadge.textContent = totalNotifs;
    bottomBadge.classList.toggle('hidden', totalNotifs === 0);
  }
}

// ═══════════════════════════════════════
// Dashboard: filtros, atención y tarjetas
// ═══════════════════════════════════════

const STATUS_FILTER_LABELS = {
  alerts: 'Con alertas',
  clean: 'Sin novedad',
  pending: 'Pendientes',
  resolved: 'Resueltos'
};

const MINERAL_FILTER_LABELS = {
  oro: 'Oro',
  esmeralda: 'Esmeraldas',
  otros: 'Otros'
};

function syncDashboardControls() {
  document.querySelectorAll('.dash-btn').forEach((btn) => {
    const type = btn.dataset.filterType;
    const value = btn.dataset.value || '';
    let active = false;
    if (type === 'mineral') active = value === state.dashboardMineral;
    else if (type === 'etapa') active = value === state.dashboardEtapa;
    else if (type === 'year') active = value === state.notifYearFilter;
    btn.classList.toggle('active', active);
  });
}

function syncYearFilterUi() {
  const select = document.getElementById('filter-notif-year');
  if (select) select.value = state.notifYearFilter;
  const monthSelect = document.getElementById('filter-notif-month');
  if (monthSelect) {
    monthSelect.value = state.notifMonthFilter;
    monthSelect.disabled = !state.notifYearFilter;
    monthSelect.title = state.notifYearFilter ? 'Filtrar por mes' : 'Elige un año para filtrar por mes';
  }
  syncDashboardControls();
}

function syncPillButtons() {
  document.querySelectorAll('.pill').forEach((pill) => {
    pill.classList.toggle('active', (pill.dataset.filter || 'all') === state.currentFilter);
  });
}

function refreshDashboard({ notifications = false } = {}) {
  syncDashboardControls();
  syncYearFilterUi();
  syncPillButtons();
  renderTitlesGrid();
  updateStats();
  renderAttentionPanel();
  renderActiveFilterChips();
  if (notifications) {
    renderNotifications();
    if (state.modalPlaca && isOverlayVisible(document.getElementById('detail-modal'))) {
      renderTitleDetail(state.modalPlaca, { preserveScroll: true });
    }
  }
}

function setYearFilter(year, { skipRender = false } = {}) {
  const nextYear = String(year || '');
  if (nextYear !== state.notifYearFilter) state.notifMonthFilter = '';
  state.notifYearFilter = nextYear;
  syncYearFilterUi();
  if (!skipRender) {
    renderTitlesGrid();
    renderNotifications();
    updateStats();
    renderAttentionPanel();
    renderActiveFilterChips();
    if (state.modalPlaca && isOverlayVisible(document.getElementById('detail-modal'))) {
      renderTitleDetail(state.modalPlaca, { preserveScroll: true });
    }
  }
}

function clearDashboardFilters() {
  state.notifYearFilter = '';
  state.notifMonthFilter = '';
  state.dashboardMineral = '';
  state.dashboardEtapa = '';
  state.dashboardSearch = '';
  state.currentFilter = 'all';
  const input = document.getElementById('quick-search-input');
  if (input) input.value = '';
  refreshDashboard({ notifications: true });
}

function clearDashboardFilter(type) {
  if (type === 'year') { state.notifYearFilter = ''; state.notifMonthFilter = ''; }
  else if (type === 'month') state.notifMonthFilter = '';
  else if (type === 'mineral') state.dashboardMineral = '';
  else if (type === 'etapa') state.dashboardEtapa = '';
  else if (type === 'status') state.currentFilter = 'all';
  else if (type === 'search') {
    state.dashboardSearch = '';
    const input = document.getElementById('quick-search-input');
    if (input) input.value = '';
  }
  refreshDashboard({ notifications: type === 'year' || type === 'month' });
}

function renderActiveFilterChips() {
  const container = document.getElementById('active-filters');
  if (!container) return;
  const chips = [];
  if (state.notifYearFilter) chips.push({ type: 'year', label: `Año: ${state.notifYearFilter}` });
  if (state.notifMonthFilter) chips.push({ type: 'month', label: `Mes: ${new Date(2026, Number(state.notifMonthFilter) - 1, 1).toLocaleDateString('es-CO', { month: 'long' })}` });
  if (state.dashboardMineral) chips.push({ type: 'mineral', label: `Mineral: ${MINERAL_FILTER_LABELS[state.dashboardMineral] || state.dashboardMineral}` });
  if (state.dashboardEtapa) chips.push({ type: 'etapa', label: `Etapa: ${state.dashboardEtapa}` });
  if (state.currentFilter !== 'all') chips.push({ type: 'status', label: `Estado: ${STATUS_FILTER_LABELS[state.currentFilter] || state.currentFilter}` });
  if (state.dashboardSearch.trim()) chips.push({ type: 'search', label: `Búsqueda: "${state.dashboardSearch.trim()}"` });

  container.classList.toggle('hidden', chips.length === 0);
  if (chips.length === 0) {
    container.innerHTML = '';
    return;
  }

  container.innerHTML = `
    <div class="active-filters-row">
      ${chips.map((chip) => `
        <span class="filter-chip">
          ${escapeHtml(chip.label)}
          <button type="button" data-clear-chip="${chip.type}" aria-label="Quitar filtro ${escapeHtml(chip.label)}" title="Quitar filtro">
            ${icon('x', 'h-3 w-3')}
          </button>
        </span>
      `).join('')}
      <button type="button" class="clear-filters-btn" data-clear-chip="all">
        ${icon('x', 'h-3.5 w-3.5')}
        Limpiar filtros
      </button>
    </div>
  `;
}

function getAttentionItems() {
  const items = [];
  state.titles.forEach((placa) => {
    if (state.archivedTitles.has(placa)) return;
    const result = state.results.get(placa);
    if (!result || result.error) return;
    const visible = getFilteredNotifications(result, placa);
    if (!visible.length) return;
    const unresolved = visible
      .filter((n) => !state.resolvedNotifications.has(getNotificationId({ ...n, placa })))
      .sort((a, b) => (getNotificationDate(b, result.scrapedAt)?.getTime() || 0) - (getNotificationDate(a, result.scrapedAt)?.getTime() || 0));
    if (!unresolved.length) return;
    items.push({
      placa,
      result,
      pending: unresolved.length,
      latest: unresolved[0],
      massCount: unresolved.filter((n) => isMassNotification(n)).length,
      latestDate: getNotificationDate(unresolved[0], result.scrapedAt)?.getTime() || 0
    });
  });
  items.sort((a, b) => (b.latestDate - a.latestDate) || a.placa.localeCompare(b.placa));
  return items;
}

function renderAttentionPanel() {
  const content = document.getElementById('attention-content');
  const countEl = document.getElementById('attention-count');
  const viewAllBtn = document.getElementById('attention-view-all');
  if (!content) return;

  const items = getAttentionItems();
  if (countEl) {
    countEl.textContent = items.length;
    countEl.classList.toggle('hidden', items.length === 0);
  }
  if (viewAllBtn) viewAllBtn.classList.toggle('hidden', items.length === 0);

  if (items.length === 0) {
    const hasResults = state.results.size > 0;
    content.innerHTML = `
      <div class="attention-empty ${hasResults ? 'clean' : ''} md:col-span-2">
        ${icon(hasResults ? 'shield-check' : 'scan', 'h-5 w-5 shrink-0')}
        <span>${hasResults
          ? 'Todo al día: no tienes notificaciones pendientes con los filtros actuales.'
          : 'Escanea tus títulos para ver aquí lo que requiere tu atención.'}</span>
      </div>
    `;
    return;
  }

  const top = items.slice(0, 4);
  content.innerHTML = top.map((item) => {
    const latest = item.latest;
    const tipo = latest['Tipo notificación'] || latest['Tipo notificacion'] || (isMassNotification(latest) ? 'Auto masivo' : 'Notificación');
    const numero = latest['Número'] || latest['Numero'] || '';
    const dateLabel = timeAgo(latest._date || getNotificationDate(latest, item.result.scrapedAt)) || formatShortDate(latest['Fecha de publicación'] || item.result.scrapedAt);
    return `
      <button type="button" class="attention-item" data-attention-placa="${escapeHtml(item.placa)}">
        <span class="min-w-0 flex-1">
          <span class="flex flex-wrap items-center gap-1.5">
            <span class="font-mono text-sm font-bold text-slate-100">${escapeHtml(item.placa)}</span>
            <span class="badge badge-danger">${item.pending} pendiente${item.pending === 1 ? '' : 's'}</span>
            ${item.massCount > 0 ? `<span class="badge badge-mass">${icon('layers', 'h-3 w-3')} Auto masivo</span>` : ''}
          </span>
          ${getMineName(item.placa) ? `<span class="mine-name-label">${escapeHtml(getMineName(item.placa))}</span>` : ''}
          <span class="mt-1 block truncate text-[11px] text-slate-400">${escapeHtml(tipo)}${numero ? ` · ${escapeHtml(numero)}` : ''}${dateLabel ? ` · ${escapeHtml(dateLabel)}` : ''}</span>
        </span>
        <span class="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-brand-light">
          Ver detalle
          ${icon('chevron-right', 'h-3.5 w-3.5')}
        </span>
      </button>
    `;
  }).join('') + (items.length > top.length
    ? `<p class="text-[11px] text-slate-500 md:col-span-2">Y ${items.length - top.length} título(s) más. Usa “Ver todas” para filtrar el dashboard.</p>`
    : '');
}

function renderTitlesGrid() {
  const grid = document.getElementById('titles-grid');
  if (!grid) return;

  renderAttentionPanel();
  renderActiveFilterChips();

  const filter = state.currentFilter;
  const searchTerm = state.dashboardSearch.trim().toLowerCase();
  const dashboardMineral = state.dashboardMineral;
  const filterEtapa = state.dashboardEtapa;
  const dashboardYear = state.notifYearFilter;

  let baseTitles = state.titles.filter((title) => !state.archivedTitles.has(title));

  baseTitles = baseTitles.filter((t) => {
    const r = state.results.get(t) || {};

    if (filterEtapa && (r.etapa || '') !== filterEtapa) return false;

    if (searchTerm) {
      if (searchText(t).includes(searchText(searchTerm))) return true;
      const searchStr = searchText(`${getMineName(t)} ${r.titular || ''} ${r.tipo || ''} ${r.mineral || ''} ${r.area || ''} ${r.etapa || ''} ${r.departamento || ''} ${r.municipio || ''} ${r.clasificacion || ''}`);
      if (!searchStr.includes(searchText(searchTerm))) return false;
    }

    if (dashboardMineral) {
      const min = (r.mineral || '').toLowerCase();
      if (dashboardMineral === 'oro' && !min.includes('oro')) return false;
      if (dashboardMineral === 'esmeralda' && !min.includes('esmeralda')) return false;
      if (dashboardMineral === 'otros' && (min.includes('oro') || min.includes('esmeralda'))) return false;
    } else if (state.currentMineralFilter && state.currentMineralFilter !== 'todos') {
      const min = (r.mineral || '').toLowerCase();
      if (state.currentMineralFilter === 'oro' && !min.includes('oro')) return false;
      if (state.currentMineralFilter === 'esmeralda' && !min.includes('esmeralda')) return false;
      if (state.currentMineralFilter === 'otros' && (min.includes('oro') || min.includes('esmeralda'))) return false;
    }

    // El filtro de año es global: solo títulos con notificaciones en ese año.
    if (dashboardYear) {
      if (!r.notifications || r.notifications.length === 0) return false;
      const hasNotificationInYear = r.notifications.some((n) =>
        notificationMatchesYear(n, dashboardYear, r.scrapedAt)
      );
      if (!hasNotificationInYear) return false;
    }

    return true;
  });

  baseTitles.sort((a, b) => {
    const pinA = state.pinnedTitles.has(a) ? 1 : 0;
    const pinB = state.pinnedTitles.has(b) ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;

    const resultA = state.results.get(a);
    const resultB = state.results.get(b);

    let dateA = 0;
    if (resultA && resultA.notifications) {
      const unresolvedA = getFilteredNotifications(resultA, a)
        .filter((n) => !state.resolvedNotifications.has(getNotificationId({ ...n, placa: a })));
      if (unresolvedA.length > 0) {
        dateA = Math.max(...unresolvedA.map((n) => getNotificationDate(n, resultA.scrapedAt)?.getTime() || 0));
      }
    }

    let dateB = 0;
    if (resultB && resultB.notifications) {
      const unresolvedB = getFilteredNotifications(resultB, b)
        .filter((n) => !state.resolvedNotifications.has(getNotificationId({ ...n, placa: b })));
      if (unresolvedB.length > 0) {
        dateB = Math.max(...unresolvedB.map((n) => getNotificationDate(n, resultB.scrapedAt)?.getTime() || 0));
      }
    }

    if (dateA !== dateB) return dateB - dateA;
    return a.localeCompare(b);
  });

  // Conteos de las píldoras de estado (respetan búsqueda, mineral, etapa y año)
  const counts = { all: baseTitles.length, alerts: 0, clean: 0, pending: 0, resolved: 0 };
  baseTitles.forEach((title) => {
    const result = state.results.get(title);
    const scanned = isScannedResult(result);
    if (!scanned) counts.pending++;
    const visible = result?.hasNotifications ? getFilteredNotifications(result, title) : [];
    const unresolved = getUnresolvedCount(result, title);
    if (result?.hasNotifications && unresolved > 0) counts.alerts++;
    if (scanned && !result.error && result.scanComplete !== false && unresolved === 0) counts.clean++;
    if (result?.hasNotifications && result.notifications && visible.some((n) => state.resolvedNotifications.has(getNotificationId({ ...n, placa: title })))) {
      counts.resolved++;
    }
  });
  Object.entries(counts).forEach(([key, value]) => {
    document.querySelectorAll(`[data-pill-count="${key}"]`).forEach((el) => { el.textContent = value; });
  });

  let filteredTitles = baseTitles;
  if (filter !== 'all') {
    filteredTitles = baseTitles.filter((title) => {
      const result = state.results.get(title);
      const visible = result?.hasNotifications ? getFilteredNotifications(result, title) : [];
      if (filter === 'alerts') return Boolean(result?.hasNotifications && getUnresolvedCount(result, title) > 0);
      if (filter === 'clean') return Boolean(isScannedResult(result) && !result.error && result.scanComplete !== false && getUnresolvedCount(result, title) === 0);
      if (filter === 'pending') return !isScannedResult(result);
      if (filter === 'resolved') {
        return Boolean(result?.hasNotifications && result.notifications &&
          visible.some((n) => state.resolvedNotifications.has(getNotificationId({ ...n, placa: title }))));
      }
      return true;
    });
  }

  const resultCountEl = document.getElementById('titles-result-count');
  if (resultCountEl) {
    const parts = [`Mostrando ${filteredTitles.length} de ${state.titles.filter((t) => !state.archivedTitles.has(t)).length} títulos`];
    if (state.notifYearFilter) parts.push(`Año ${state.notifYearFilter}`);
    if (state.notifMonthFilter) parts.push(new Date(2026, Number(state.notifMonthFilter) - 1, 1).toLocaleDateString('es-CO', { month: 'long' }));
    if (state.dashboardMineral) parts.push(MINERAL_FILTER_LABELS[state.dashboardMineral] || state.dashboardMineral);
    if (state.dashboardEtapa) parts.push(state.dashboardEtapa);
    if (state.currentFilter !== 'all') parts.push(STATUS_FILTER_LABELS[state.currentFilter] || state.currentFilter);
    if (state.dashboardSearch.trim()) parts.push(`"${state.dashboardSearch.trim()}"`);
    resultCountEl.textContent = parts.join(' · ');
  }

  const hasActiveFilters = Boolean(
    state.notifYearFilter || state.notifMonthFilter || state.dashboardMineral || state.dashboardEtapa ||
    state.dashboardSearch.trim() || state.currentFilter !== 'all'
  );

  if (filteredTitles.length === 0) {
    const emptyMessage = state.titles.length > 0 && baseTitles.length === 0 && state.archivedTitles.size > 0
      ? 'Todos los títulos están archivados. Puedes restaurarlos en Mis Títulos.'
      : state.titles.length === 0
      ? 'Aún no tienes títulos registrados. Agrégalos en Mis Títulos.'
      : hasActiveFilters
        ? 'No hay títulos que coincidan con los filtros seleccionados.'
        : 'No hay títulos para mostrar.';
    grid.innerHTML = `
      <div class="col-span-full rounded-2xl border border-dashed border-line px-4 py-10 text-center text-slate-500">
        ${icon(state.titles.length === 0 ? 'file-text' : 'search', 'mx-auto mb-3 h-10 w-10 opacity-30')}
        <p class="text-sm">${escapeHtml(emptyMessage)}</p>
        <div class="mt-4 flex flex-wrap justify-center gap-2">
          ${hasActiveFilters ? `
            <button class="btn-secondary min-h-11 py-2 text-xs" data-empty-action="clear" type="button">
              ${icon('x', 'h-4 w-4')} Limpiar filtros
            </button>
          ` : ''}
          ${state.titles.length > 0 && !state.isScanning ? `
            <button class="btn-primary min-h-11 py-2 text-xs" data-empty-action="scan" type="button">
              ${icon('refresh-cw', 'h-4 w-4')} Escanear ahora
            </button>
          ` : ''}
        </div>
      </div>
    `;
    bindGridActions(grid);
    return;
  }

  grid.innerHTML = filteredTitles.map((title) => {
    const result = state.results.get(title);
    if (state.isScanning && !result) return renderSkeletonCard();
    return renderTitleCard(title, result);
  }).join('');

  bindGridActions(grid);
}

function bindGridActions(grid) {
  grid.querySelectorAll('[data-empty-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.emptyAction === 'clear') clearDashboardFilters();
      else if (btn.dataset.emptyAction === 'scan') scrapeAll();
    });
  });

  grid.querySelectorAll('.title-card:not(.skeleton-card)').forEach((card) => {
    let pressTimer;
    let startPoint;
    let suppressClick = false;
    const cancelPress = () => {
      clearTimeout(pressTimer);
      startPoint = null;
    };
    card.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button !== 0 || e.target.closest('button, a')) return;
      suppressClick = false;
      startPoint = { x: e.clientX, y: e.clientY };
      pressTimer = setTimeout(() => {
        suppressClick = true;
        openTitleActions(card.dataset.placa);
      }, 550);
    });
    card.addEventListener('pointermove', (e) => {
      if (startPoint && Math.hypot(e.clientX - startPoint.x, e.clientY - startPoint.y) > 12) cancelPress();
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((name) => card.addEventListener(name, cancelPress));
    card.addEventListener('contextmenu', (e) => {
      if (e.target.closest('button, a')) return;
      e.preventDefault();
      cancelPress();
      suppressClick = true;
      openTitleActions(card.dataset.placa);
    });
    card.addEventListener('click', (e) => {
      if (suppressClick) { suppressClick = false; return; }
      if (e.target.closest('.card-action-btn') || e.target.closest('[data-empty-action]')) return;
      const placa = card.dataset.placa;
      if (placa) showTitleDetail(placa);
    });
    card.addEventListener('keydown', (e) => {
      if (e.target !== card) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const placa = card.dataset.placa;
        if (placa) showTitleDetail(placa);
      }
    });
  });

  grid.querySelectorAll('.title-options-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openTitleActions(btn.dataset.placa);
    });
  });

  grid.querySelectorAll('.card-scan-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const placa = btn.dataset.placa;
      if (!placa || state.scanningTitles.has(placa)) return;
      btn.disabled = true;
      state.scanningTitles.add(placa);
      renderTitlesGrid();
      showToast(`Escaneando ${placa}...`, 'info');
      const data = await scrapeTitle(placa);
      state.scanningTitles.delete(placa);
      renderTitlesGrid();
      updateStats();
      renderNotifications();
      if (data?.error) showToast(`No se pudo escanear ${placa}: ${data.error}`, 'error');
      else showToast(`${placa} escaneado`, 'success');
    });
  });

  grid.querySelectorAll('.pin-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const placa = btn.dataset.placa;
      if (state.pinnedTitles.has(placa)) state.pinnedTitles.delete(placa);
      else state.pinnedTitles.add(placa);
      persistResults();
      renderTitlesGrid();
    });
  });

  grid.querySelectorAll('.card-anm-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const placa = btn.dataset.placa;
      window.open(`${ANM_NOTIFICATIONS_URL}?field_placa_value=${encodeURIComponent(placa)}`, '_blank', 'noopener,noreferrer');
    });
  });
}

function renderSkeletonCard() {
  return `
    <article class="title-card skeleton-card" aria-hidden="true">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0 flex-1 space-y-2">
          <div class="skeleton h-5 w-28"></div>
          <div class="skeleton h-3 w-40 max-w-full"></div>
        </div>
        <div class="skeleton h-5 w-20 rounded-full"></div>
      </div>
      <div class="mt-3 flex-1 space-y-2">
        <div class="skeleton h-3 w-full"></div>
        <div class="skeleton h-3 w-2/3"></div>
      </div>
      <div class="mt-3 flex items-center justify-between border-t border-line pt-3">
        <div class="skeleton h-3 w-24"></div>
        <div class="skeleton h-7 w-16"></div>
      </div>
    </article>
  `;
}

function renderTitleCard(placa, result) {
  let statusClass = 'status-pending';
  let statusText = 'Sin escanear';
  let cardClass = '';
  let bodyContent = `<span class="inline-flex items-center gap-1.5 text-slate-500">${icon('clock', 'h-3.5 w-3.5')} Pendiente de escaneo</span>`;
  let showNewBadge = false;
  let visibleNotifications = [];

  if (result) {
    if (result.error) {
      statusClass = 'status-error';
      statusText = 'Error';
      bodyContent = `<span class="inline-flex items-start gap-1.5 break-words text-slate-400">${icon('alert-circle', 'mt-0.5 h-3.5 w-3.5 shrink-0')} Error: ${escapeHtml(result.error)}</span>`;
    } else if (isScannedResult(result)) {
      const unresolvedCount = getUnresolvedCount(result, placa);
      visibleNotifications = getFilteredNotifications(result, placa);
      const totalCount = visibleNotifications.length;

      if (unresolvedCount > 0) {
        statusClass = 'status-alert';
        statusText = `${unresolvedCount} Alerta${unresolvedCount === 1 ? '' : 's'}`;
        cardClass = 'has-alerts';
        showNewBadge = visibleNotifications.some((n) => n.isNew && !state.resolvedNotifications.has(getNotificationId({ ...n, placa })));

        bodyContent = `<span class="inline-flex items-center gap-1.5 font-semibold text-red-300">${icon('alert-triangle', 'h-3.5 w-3.5')} ${unresolvedCount} notificación(es) pendiente(s)</span>`;
        if (totalCount > unresolvedCount) {
          bodyContent += `<br><span class="text-[11px] text-slate-500">(+${totalCount - unresolvedCount} resuelta(s))</span>`;
        }
      } else {
        statusClass = 'status-clean';
        statusText = 'Sin novedad';
        cardClass = 'clean';
        if (totalCount > 0) {
          bodyContent = `<span class="inline-flex items-center gap-1.5 font-medium text-emerald-300">${icon('circle-check', 'h-3.5 w-3.5')} Todas las ${totalCount} notificaciones resueltas</span>`;
        } else {
          bodyContent = `<span class="inline-flex items-center gap-1.5 font-medium text-emerald-300">${icon('circle-check', 'h-3.5 w-3.5')} Sin notificaciones pendientes</span>`;
        }
      }
      if (!unresolvedCount && result.scanNotes?.length) {
        statusText = 'Sin pendientes';
        if (!totalCount) bodyContent = `<span class="text-slate-400">Sin pendientes en el alcance revisado. Consulta el alcance en el detalle.</span>`;
      }
      if (result.scanComplete === false) {
        if (!unresolvedCount) {
          statusClass = 'status-error';
          statusText = 'Revisión parcial';
          cardClass = '';
          bodyContent = '';
        }
        bodyContent += `<p class="mt-2 text-amber-300">Revisión parcial. ${escapeHtml((result.scanWarnings || []).join(' '))} Reintenta la consulta.</p>`;
      }
    }
  }

  if (state.scanningTitles.has(placa)) {
    statusClass = 'status-scanning';
    statusText = 'Escaneando...';
    cardClass = `${cardClass} scanning`.trim();
  }

  const tipo = result?.tipo || 'Título';
  const titular = result?.titular || '';
  const etapa = result?.etapa || '';
  const municipio = result?.municipio || '';
  const mineral = (result?.mineral || '').toLowerCase();
  const mineralClass = mineral.includes('oro')
    ? 'mineral-gold'
    : mineral.includes('esmeralda')
      ? 'mineral-emerald'
      : '';
  const isPinned = state.pinnedTitles.has(placa);
  const placaSafe = escapeHtml(placa);
  const yearBadge = state.notifYearFilter || getNotificationYear(visibleNotifications[0], result?.scrapedAt) || '';
  const massCount = visibleNotifications.filter((n) => isMassNotification(n)).length;
  const regional = visibleNotifications.map((n) => n['Punto atención regional']).find(Boolean) || '';

  return `
    <article class="title-card ${cardClass} ${mineralClass}" data-placa="${placaSafe}" tabindex="0" aria-label="Título ${placaSafe}">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="title-card-placa">${placaSafe}</span>
            <span class="badge badge-neutral">${escapeHtml(tipo)}</span>
            ${holderBadge(placa)}
            ${yearBadge ? `<span class="badge badge-brand">${escapeHtml(yearBadge)}</span>` : ''}
            ${massCount > 0 ? `<span class="badge badge-mass">${icon('layers', 'h-3 w-3')} Auto masivo${massCount > 1 ? ` ×${massCount}` : ''}</span>` : ''}
          </div>
          ${getMineName(placa) ? `<p class="mine-name-label">${escapeHtml(getMineName(placa))}</p>` : ''}
          ${titular ? `<p class="mt-1.5 truncate text-xs text-slate-400" title="${escapeHtml(titular)}">${escapeHtml(titular)}</p>` : ''}
          ${(etapa || municipio || regional) ? `
            <div class="notif-meta">
              ${etapa ? `<span>${icon('layers', 'h-3 w-3')} ${escapeHtml(etapa)}</span>` : ''}
              ${municipio ? `<span>${icon('map-pin', 'h-3 w-3')} ${escapeHtml(municipio)}</span>` : ''}
              ${regional ? `<span>${icon('pin', 'h-3 w-3')} ${escapeHtml(regional)}</span>` : ''}
            </div>
          ` : ''}
        </div>
        <div class="flex shrink-0 flex-col items-end gap-1.5">
          <div class="flex items-center gap-1">
            <button class="card-action-btn title-options-btn" data-placa="${placaSafe}" type="button" title="Opciones del título" aria-label="Opciones de ${placaSafe}">
              ${icon('more-horizontal', 'h-4 w-4')}
            </button>
            <button class="pin-btn inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg transition hover:bg-white/5 ${isPinned ? 'text-brand-light opacity-100' : 'text-slate-400 opacity-50 hover:opacity-100'}" data-placa="${placaSafe}" type="button" title="${isPinned ? 'Desfijar' : 'Fijar al inicio'}" aria-label="${isPinned ? 'Desfijar' : 'Fijar al inicio'}" aria-pressed="${isPinned}">
              ${icon('pin', 'h-4 w-4')}
            </button>
            <button class="card-action-btn card-anm-btn" data-placa="${placaSafe}" type="button" title="Ver en ANM" aria-label="Ver ${placaSafe} en ANM">
              ${icon('external-link', 'h-4 w-4')}
            </button>
          </div>
          <span class="status-badge ${statusClass}">${statusText}${showNewBadge ? ' <span class="new-badge">NEW</span>' : ''}</span>
        </div>
      </div>
      <div class="mt-3 flex-1 break-words text-xs leading-relaxed text-slate-400">${bodyContent}</div>
      <div class="mt-3 flex items-center justify-between gap-2 border-t border-line pt-3">
        <span class="inline-flex items-center gap-1 text-[11px] text-slate-500">
          ${icon('clock', 'h-3 w-3')}
          ${result?.scrapedAt ? `Escaneado ${timeAgo(result.scrapedAt)}` : state.scanningTitles.has(placa) ? 'Escaneando...' : 'Sin escanear'}
        </span>
        <div class="flex items-center gap-1.5">
          <button class="card-action-btn card-scan-btn" data-placa="${placaSafe}" type="button" title="Escanear" aria-label="Escanear ${placaSafe}">
            ${icon('refresh-cw', 'h-4 w-4')}
          </button>
        </div>
      </div>
    </article>
  `;
}

function renderTitlesList() {
  const list = document.getElementById('titles-list');
  if (!list) return;

  let titulosCount = 0;
  let aplicacionesCount = 0;

  const filteredByTab = state.titles.filter((title) => {
    if (!state.showArchivedTitles && state.archivedTitles.has(title)) return false;
    const result = state.results.get(title);
    const tipo = (result?.tipo || 'Título').toLowerCase();
    if (tipo === 'aplicación') aplicacionesCount++;
    else titulosCount++;
    if (state.currentTitlesTab === 'titulos') return tipo !== 'aplicación';
    if (state.currentTitlesTab === 'aplicaciones') return tipo === 'aplicación';
    return true;
  });

  let filteredList = filteredByTab;
  const todosCount = filteredList.length;
  let oroCount = 0;
  let esmCount = 0;
  let otrCount = 0;

  filteredList.forEach((title) => {
    const result = state.results.get(title) || {};
    const min = (result.mineral || '').toLowerCase();
    if (min.includes('oro')) oroCount++;
    else if (min.includes('esmeralda')) esmCount++;
    else otrCount++;
  });

  const setCount = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };
  setCount('count-todos', todosCount);
  setCount('count-oro', oroCount);
  setCount('count-esm', esmCount);
  setCount('count-otr', otrCount);
  setCount('count-titulos', titulosCount);
  setCount('count-aplicaciones', aplicacionesCount);

  if (state.currentMineralFilter && state.currentMineralFilter !== 'todos') {
    filteredList = filteredList.filter((title) => {
      const result = state.results.get(title) || {};
      const min = (result.mineral || '').toLowerCase();
      if (state.currentMineralFilter === 'oro') return min.includes('oro');
      if (state.currentMineralFilter === 'esmeralda') return min.includes('esmeralda');
      return !min.includes('oro') && !min.includes('esmeralda');
    });
  }

  if (filteredList.length === 0) {
    list.innerHTML = `
      <div class="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-sm text-slate-500">
        ${icon('file-text', 'mx-auto mb-2 h-8 w-8 opacity-30')}
        No hay ${state.currentTitlesTab === 'titulos' ? 'títulos' : 'aplicaciones'} para mostrar.
      </div>
    `;
    return;
  }

  list.innerHTML = filteredList.map((title) => {
    const result = state.results.get(title);
    const tipo = result?.tipo || 'Título';
    const titular = result?.titular || '';
    const mineral = (result?.mineral || '').toLowerCase();
    const titleSafe = escapeHtml(title);
    const tipoSafe = escapeHtml(tipo);
    const titularSafe = escapeHtml(titular);
    const isOro = mineral.includes('oro');
    const isEsmeralda = mineral.includes('esmeralda');
    const isOtros = !isOro && !isEsmeralda && Boolean(mineral);
    const mineralClass = isOro ? 'mineral-gold' : isEsmeralda ? 'mineral-emerald' : '';

    return `
    <div class="title-item ${mineralClass}">
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-mono text-sm font-semibold text-slate-100">${titleSafe}</span>
          ${state.archivedTitles.has(title) ? '<span class="badge badge-neutral">Archivado</span>' : ''}
          ${holderBadge(title)}
          <button class="toggle-tipo-btn" data-placa="${titleSafe}" data-tipo="${tipoSafe}" type="button" title="Cambiar a ${tipo.toLowerCase() === 'aplicación' ? 'Título' : 'Aplicación'}">
            ${tipoSafe} ${icon('refresh-cw', 'h-3 w-3')}
          </button>
        </div>
        ${getMineName(title) ? `<p class="mine-name-label">${escapeHtml(getMineName(title))}</p>` : ''}
        ${titular ? `<p class="mt-1 truncate text-xs text-slate-400" title="${titularSafe}">${titularSafe}</p>` : ''}
      </div>
      <div class="flex flex-wrap items-center gap-2 sm:justify-end">
        <div class="flex flex-wrap items-center gap-1">
          <span class="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Grupo:</span>
          <button class="assign-min-btn inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-lg border px-3 text-[11px] font-semibold transition sm:rounded-md sm:text-[10px] ${isOro ? 'border-amber-400 bg-amber-400 text-black' : 'border-amber-400/50 bg-transparent text-amber-300 hover:bg-amber-400/10'}" data-placa="${titleSafe}" data-mineral="oro" type="button" title="Asignar a Oro">Oro</button>
          <button class="assign-min-btn inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-lg border px-3 text-[11px] font-semibold transition sm:rounded-md sm:text-[10px] ${isEsmeralda ? 'border-emerald-400 bg-emerald-400 text-black' : 'border-emerald-400/50 bg-transparent text-emerald-300 hover:bg-emerald-400/10'}" data-placa="${titleSafe}" data-mineral="esmeralda" type="button" title="Asignar a Esmeraldas">Esm</button>
          <button class="assign-min-btn inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-lg border px-3 text-[11px] font-semibold transition sm:rounded-md sm:text-[10px] ${isOtros ? 'border-slate-300 bg-slate-300 text-black' : 'border-slate-500/50 bg-transparent text-slate-400 hover:bg-white/5'}" data-placa="${titleSafe}" data-mineral="otros" type="button" title="Asignar a Otros">Otr</button>
        </div>
        <div class="ml-auto flex flex-wrap items-center justify-end gap-1.5 sm:ml-0">
          <button class="archive-title-btn btn-secondary" data-placa="${titleSafe}" type="button">${state.archivedTitles.has(title) ? 'Restaurar' : 'Archivar'}</button>
          <button class="mine-name-edit btn-secondary" data-placa="${titleSafe}" type="button" aria-label="Editar nombre de mina de ${titleSafe}">Nombre de mina</button>
          <button class="card-action-btn card-scan-btn" data-placa="${titleSafe}" type="button" title="Escanear" aria-label="Escanear ${titleSafe}">
            ${icon('refresh-cw', 'h-4 w-4')}
          </button>
          <button class="delete-btn" data-placa="${titleSafe}" type="button" title="Eliminar" aria-label="Eliminar ${titleSafe}">
            ${icon('trash-2', 'h-4 w-4')}
          </button>
        </div>
      </div>
    </div>
    `;
  }).join('');

  // Eventos de la lista
  list.querySelectorAll('.archive-title-btn').forEach((btn) => {
    btn.addEventListener('click', () => toggleTitleArchive(btn.dataset.placa));
  });
  list.querySelectorAll('.mine-name-edit').forEach((btn) => {
    btn.addEventListener('click', () => openMineNameEditor(btn.dataset.placa));
  });
  list.querySelectorAll('.delete-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      confirmRemoveTitle(btn.dataset.placa);
    });
  });

  list.querySelectorAll('.card-scan-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const placa = btn.dataset.placa;
      if (!placa || state.scanningTitles.has(placa)) return;
      btn.disabled = true;
      state.scanningTitles.add(placa);
      showToast(`Escaneando ${placa}...`, 'info');
      const data = await scrapeTitle(placa);
      state.scanningTitles.delete(placa);
      refreshAfterDataChange({ modal: false });
      if (data?.error) showToast(`No se pudo escanear ${placa}: ${data.error}`, 'error');
      else showToast(`${placa} escaneado`, 'success');
    });
  });

  list.querySelectorAll('.assign-min-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const placa = btn.dataset.placa;
      const newMineral = btn.dataset.mineral;
      const res = state.results.get(placa) || { hasNotifications: false, notifications: [] };
      res.mineral = newMineral === 'otros' ? 'otros_minerales' : newMineral;
      res.userDefinedMineral = res.mineral;
      state.results.set(placa, res);
      persistResults();
      renderTitlesList();
      renderTitlesGrid();
      showToast(`${placa} reasignado a ${MINERAL_FILTER_LABELS[newMineral] || newMineral}`, 'success');
    });
  });

  list.querySelectorAll('.toggle-tipo-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const placa = btn.dataset.placa;
      const res = state.results.get(placa) || { hasNotifications: false, notifications: [] };
      const isApp = (res.tipo || '').toLowerCase() === 'aplicación';
      res.tipo = isApp ? 'Título' : 'Aplicación';
      res.userDefinedTipo = res.tipo;
      res.tipoEditadoUsuario = true;
      delete res.tipoPendienteCatalogo;
      state.results.set(placa, res);
      persistResults();
      renderTitlesList();
      renderTitlesGrid();
      showToast(`${placa} cambiado a ${res.tipo}`, 'success');
    });
  });
}

// ═══════════════════════════════════════
// Gestión de títulos: validar, agregar, eliminar con deshacer
// ═══════════════════════════════════════

function setAddTitleError(message = '') {
  const el = document.getElementById('add-title-error');
  if (!el) return;
  el.textContent = message;
  el.classList.toggle('hidden', !message);
}

async function addTitle(placa, { silent = false } = {}) {
  const cleaned = String(placa || '').toUpperCase().trim();
  if (!cleaned) {
    return { ok: false, reason: 'empty', message: 'Ingresa una placa.' };
  }
  if (!PLACA_REGEX.test(cleaned)) {
    return {
      ok: false,
      reason: 'format',
      message: `"${cleaned}" no parece una placa válida. Usa letras, números y guiones (sin espacios ni símbolos).`
    };
  }
  if (state.titles.some((t) => String(t).toUpperCase() === cleaned)) {
    return { ok: false, reason: 'duplicate', message: `${cleaned} ya está en la lista.` };
  }

  state.titles.push(cleaned);
  persistHolderStorage();

  const tipo = state.currentTitlesTab === 'aplicaciones' ? 'Aplicación' : 'Título';
  const existing = state.results.get(cleaned) || { hasNotifications: false, notifications: [] };
  const defaultName = loadMineNames('{}', [cleaned]).get(cleaned);
  if (defaultName && !state.mineNames.has(cleaned)) {
    state.mineNames.set(cleaned, defaultName);
    persistMineNames();
  }
  existing.tipo = tipo;
  existing.userDefinedTipo = tipo;
  existing.tipoPendienteCatalogo = true;
  state.results.set(cleaned, existing);

  if (!silent) {
    renderTitlesList();
    renderTitlesGrid();
    updateStats();
    showToast(`${cleaned} agregado`, 'success');
  }

  await saveTitles(state.titles);
  persistResults();
  void syncHolderCatalog();
  return { ok: true, placa: cleaned };
}

async function submitNewTitles() {
  const input = document.getElementById('add-title-input');
  if (!input) return;
  const rawValues = input.value.split(',').map((v) => v.trim());
  if (rawValues.every((v) => !v)) {
    setAddTitleError('Ingresa una placa para agregar (por ejemplo, FAF-143).');
    input.focus();
    return;
  }

  const errors = [];
  const added = [];
  for (const raw of rawValues) {
    if (!raw) continue;
    const result = await addTitle(raw, { silent: true });
    if (result.ok) added.push(result.placa);
    else errors.push(result.message);
  }

  setAddTitleError(errors.join(' · '));

  if (added.length > 0) {
    input.value = '';
    renderTitlesList();
    renderTitlesGrid();
    updateStats();
    showToast(`${added.length === 1 ? `${added[0]} agregado` : `${added.length} títulos agregados`}`, 'success');
    if (errors.length > 0) showToast('Algunas placas no se agregaron. Revisa el mensaje.', 'warning');
  }
}

function confirmRemoveTitle(placa) {
  const result = state.results.get(placa);
  const pending = getUnresolvedCount(result, placa);
  const detail = pending > 0
    ? ` Tiene ${pending} notificación(es) pendiente(s) en el año activo.`
    : '';
  confirmAction({
    title: 'Eliminar título',
    message: `¿Eliminar ${placa} de tu lista de monitoreo?${detail} Podrás deshacerlo desde el aviso.`,
    confirmText: 'Eliminar',
    cancelText: 'Cancelar',
    tone: 'danger',
    iconName: 'trash-2'
  }).then((confirmed) => {
    if (confirmed) removeTitle(placa);
  });
}

async function removeTitle(placa) {
  const index = state.titles.indexOf(placa);
  if (index < 0) return;

  const removedResult = state.results.get(placa);
  const removedName = state.mineNames.get(placa);
  const wasArchived = state.archivedTitles.delete(placa);
  let snapshot = null;
  try {
    snapshot = removedResult ? JSON.parse(JSON.stringify(removedResult)) : null;
  } catch {
    snapshot = removedResult || null;
  }

  state.titles.splice(index, 1);
  persistHolderStorage();
  state.results.delete(placa);
  state.mineNames.delete(placa);
  persistMineNames();

  if (state.modalPlaca === placa) closeTitleDetail();
  refreshAfterDataChange({ modal: false });
  await saveTitles(state.titles);
  persistResults();

  showToast(`${placa} eliminado`, 'info', {
    actionLabel: 'Deshacer',
    duration: 9000,
    onAction: async () => {
      if (state.titles.some((t) => t.toUpperCase() === placa)) return;
      const restoreIndex = Math.min(index, state.titles.length);
      state.titles.splice(restoreIndex, 0, placa);
      persistHolderStorage();
      if (snapshot) state.results.set(placa, snapshot);
      if (removedName !== undefined) state.mineNames.set(placa, removedName);
      if (wasArchived) state.archivedTitles.add(placa);
      persistMineNames();
      refreshAfterDataChange({ modal: false });
      await saveTitles(state.titles);
      persistResults();
      showToast(`${placa} restaurado`, 'success');
    }
  });
}

// ═══════════════════════════════════════
// Análisis automático de notificaciones
// ═══════════════════════════════════════

function toIsoDateString(value) {
  if (!value) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  const raw = String(value).trim();
  const isoMatch = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const iso = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
    const check = new Date(`${iso}T12:00:00Z`);
    if (!Number.isNaN(check.getTime()) && check.toISOString().slice(0, 10) === iso) return iso;
  }
  const parsed = parseDateValue(value);
  if (!parsed) return '';
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
}

function cleanSummarySource(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizeDetectedTerms(value) {
  if (!Array.isArray(value)) return null;
  const terms = [];
  for (const term of value) {
    if (!term || !Number.isInteger(term.amount) || term.amount < 1) continue;
    if (!['day', 'month'].includes(term.unit)) continue;
    const kind = term.kind === 'business' || term.kind === 'calendar' ? term.kind : '';
    const basis = ['publication', 'publication-next', 'notification', 'notification-next', 'other'].includes(term.basis)
      ? term.basis : '';
    if (terms.some((item) => item.amount === term.amount && item.unit === term.unit && item.kind === kind && item.basis === basis)) continue;
    terms.push({ amount: term.amount, unit: term.unit, kind, basis });
  }
  return terms;
}

function generateSummary(notif) {
  const title = notif.placa || notif['Placa título minero'] || '';
  const verified = verifiedNotifications(title, 0).find((n) => n.Documento_url === notif.Documento_url);
  const reportedCandidate = cleanSummarySource(verified?.['Detalle informado'] || notif['Detalle informado']);
  const reported = reportedCandidate && !isPlaceholderSummary(reportedCandidate) && !isLegacyGeneratedSummary(reportedCandidate)
    ? reportedCandidate
    : '';
  const resumenCandidate = cleanSummarySource(notif['Resumen (Resuelve)']);
  const resumenProp = resumenCandidate && !isPlaceholderSummary(resumenCandidate) && !isLegacyGeneratedSummary(resumenCandidate)
    ? resumenCandidate
    : '';
  const contentText = cleanSummarySource(notif.content);

  // 1. Extraer el bloque accionable (estructura anterior). Se descartan los
  // resúmenes generados por versiones anteriores al detectar menciones de celdas.
  let actionableText = reported || resumenProp;
  let source = actionableText ? 'RESUELVE EXTRAÍDO' : '';
  const detailSource = reported
    ? (verified?.['Fuente del detalle'] || notif['Fuente del detalle'] || 'Detalle informado')
    : '';

  if (!actionableText) {
    const matchRecom = contentText.match(/recomendaciones y otras disposiciones[^a-zA-Z0-9]*([\s\S]{10,500})/i);
    const matchDisp = contentText.match(/(?:dispone|disposiciones|resuelve)[^a-zA-Z0-9]*([\s\S]{10,500})/i);
    if (matchRecom) {
      actionableText = matchRecom[1].replace(/\s+/g, ' ').trim();
      source = 'RECOMENDACIONES Y OTRAS DISPOSICIONES';
    } else if (matchDisp) {
      actionableText = matchDisp[1].replace(/\s+/g, ' ').trim();
      source = 'DISPOSICIONES';
    } else if (contentText && !isPlaceholderSummary(contentText) && !isLegacyGeneratedSummary(contentText)) {
      actionableText = contentText;
      source = 'CONTENIDO COMPLETO';
    } else {
      source = 'SIN DISPOSICIÓN VERIFICADA';
    }
  }

  // 2. Clasificación y enunciado (misma redacción de la estructura anterior).
  let alertType = 'warning';
  let label = 'Revisar';
  let headline = '';
  let searchString = actionableText.toLowerCase();
  if (diccionario.ignorar && Array.isArray(diccionario.ignorar)) {
    for (const phrase of diccionario.ignorar) {
      if (phrase && phrase.trim() !== '') {
        searchString = searchString.split(phrase.toLowerCase()).join(' ');
      }
    }
  }

  let foundCategory = null;
  let foundKeyword = null;
  for (const word of diccionario.inmediato || []) {
    if (searchString.includes(word.toLowerCase())) {
      foundCategory = 'inmediato';
      foundKeyword = word;
      break;
    }
  }
  if (!foundCategory) {
    for (const word of diccionario.informativo || []) {
      if (searchString.includes(word.toLowerCase())) {
        foundCategory = 'informativo';
        foundKeyword = word;
        break;
      }
    }
  }
  if (!foundCategory) {
    for (const word of diccionario.espera || []) {
      if (searchString.includes(word.toLowerCase())) {
        foundCategory = 'espera';
        foundKeyword = word;
        break;
      }
    }
  }

  if (foundCategory === 'inmediato') {
    alertType = 'urgent';
    label = 'Requiere acción';
    const kw = escapeHtml(String(foundKeyword).toUpperCase());
    headline = `<strong>Acción inmediata:</strong> se detectó la palabra clave “${kw}”.`;
    if (foundKeyword === 'bajo apremio de multa') {
      headline += ' Requerimiento bajo apremio de multa.';
    } else if (foundKeyword === 'caducidad') {
      headline += ' Posible caducidad del título. Actúa inmediatamente.';
    } else {
      headline += ' Prepara los documentos o responde de inmediato.';
    }
  } else if (foundCategory === 'informativo') {
    alertType = 'info';
    label = 'Informativa';
    const kw = escapeHtml(String(foundKeyword).toUpperCase());
    headline = `<strong>Carácter informativo:</strong> se detectó “${kw}”. El documento da visto bueno; no requiere acciones inmediatas.`;
  } else if (foundCategory === 'espera') {
    alertType = 'warning';
    label = 'Revisar';
    const kw = escapeHtml(String(foundKeyword).toUpperCase());
    headline = `<strong>Advertencia:</strong> se detectó “${kw}”. Trámite, pago o visita programada; conviene revisarla con calma.`;
  } else if (searchString.includes('auto') && searchString.includes('archivo')) {
    alertType = 'warning';
    label = 'Revisar';
    headline = '<strong>Advertencia:</strong> auto de archivo detectado. Revisa si procede recurso de reposición.';
  } else if (source !== 'CONTENIDO COMPLETO' && source !== 'SIN DISPOSICIÓN VERIFICADA') {
    alertType = 'warning';
    label = 'Revisar';
    headline = '<strong>Advertencia:</strong> se encontraron disposiciones específicas. Revisa el fragmento extraído.';
  } else {
    alertType = 'warning';
    label = 'Revisar';
    headline = '<strong>Advertencia:</strong> notificación general. Revisa el documento adjunto en la plataforma ANM.';
  }

  // 3. Detectar plazos de días o meses en el texto de la disposición.
  const storedTerms = normalizeDetectedTerms(notif['Plazos detectados']);
  const terms = [];
  if (storedTerms) {
    terms.push(...storedTerms);
  } else {
    const termSources = [];
    for (const [candidate, fragment] of [[reported, true], [resumenProp, true], [dispositionText(contentText), true], [contentText, false]]) {
      const value = candidate.trim();
      if (!value || isPlaceholderSummary(value) || isLegacyGeneratedSummary(value) || termSources.some((entry) => entry.value === value)) continue;
      termSources.push({ value, fragment });
    }
    for (const candidate of termSources) {
      const found = analyzeDisposition(candidate.value, { fragment: candidate.fragment }).terms;
      if (!found.length) continue;
      for (const term of found) {
        if (!terms.some((t) => t.amount === term.amount && t.unit === term.unit && t.kind === term.kind && t.basis === term.basis)) {
          terms.push({ ...term });
        }
      }
      break;
    }
  }

  // 4. Fechas orientativas con la estructura anterior: días calendario y hábiles,
  // contador de días restantes y aviso de vencimiento.
  const publicationIso = toIsoDateString(notif['Fecha de publicación'] || notif['Fecha'] || '');
  const effectiveIso = toIsoDateString(notif['Fecha de notificación efectiva']);
  const notificationType = String(notif['Tipo notificación'] || notif['Tipo notificacion'] || '').trim();
  const byState = /estado/i.test(notificationType);
  const deadline = buildDeadlineSummary({
    terms,
    publicationDate: publicationIso,
    effectiveDate: effectiveIso,
    isStateNotification: byState,
    today: toIsoDateString(new Date())
  });
  const deadlineHtml = deadline.html;
  const deadlinePlain = deadline.plain;

  const snippet = actionableText.length > 300 ? `${actionableText.slice(0, 300)}...` : actionableText;
  const resumenRaw = resumenProp || reported || actionableText;
  const resumenLong = resumenRaw.length > 320
    ? `${resumenRaw.slice(0, 1400)}${resumenRaw.length > 1400 ? '…' : ''}`
    : '';

  return {
    type: alertType,
    label,
    headline,
    deadlineHtml,
    deadlinePlain,
    snippet,
    snippetHtml: escapeHtml(snippet),
    source,
    detailSource,
    resumenRaw,
    resumenLong,
    html: `<strong>Fragmento analizado (${escapeHtml(source || 'Sin disposición verificada')}):</strong><br><em>“…${escapeHtml(snippet)}…”</em><br><br>${headline}${deadlinePlain ? `<br><br>${escapeHtml(deadlinePlain)}` : ''}`
  };
}

function enrichNotification(notif, placa, result) {
  const id = getNotificationId({ ...notif, placa });
  const date = getNotificationDate(notif, result?.scrapedAt || '');
  return {
    ...notif,
    placa,
    _id: id,
    _resolved: state.resolvedNotifications.has(id),
    _mass: isMassNotification(notif),
    _date: date,
    _dateMs: date ? date.getTime() : 0,
    _scrapedAt: result?.scrapedAt || ''
  };
}

function getAllEnrichedNotificationsInYear() {
  const all = [];
  state.results.forEach((result, placa) => {
    if (state.archivedTitles.has(placa)) return;
    if (!result?.hasNotifications || !Array.isArray(result.notifications)) return;
    getFilteredNotifications(result, placa).forEach((notif) => {
      all.push(enrichNotification(notif, placa, result));
    });
  });
  return all;
}

function applyNotificationFilters(all) {
  let list = all;
  if (state.notifQuickFilter === 'pending') list = list.filter((n) => !n._resolved);
  else if (state.notifQuickFilter === 'mass') list = list.filter((n) => n._mass);
  else if (state.notifQuickFilter === 'resolved') list = list.filter((n) => n._resolved);

  const query = searchText(state.notifSearch.trim());
  if (query) {
    list = list.filter((n) => {
      const haystack = [
        n.placa,
        getMineName(n.placa),
        n['Tipo notificación'],
        n['Tipo notificacion'],
        n['Punto atención regional'],
        n['Número'],
        n['Numero'],
        n['Fecha de publicación'],
        n['Placa título minero'],
        n['Resumen (Resuelve)'],
        n.content
      ].filter(Boolean).map(searchText).join(' ');
      return haystack.includes(query);
    });
  }
  return list;
}

function getNotificationsView() {
  const all = getAllEnrichedNotificationsInYear();
  const counts = {
    all: all.length,
    pending: all.filter((n) => !n._resolved).length,
    mass: all.filter((n) => n._mass).length,
    resolved: all.filter((n) => n._resolved).length
  };
  const filtered = applyNotificationFilters(all);
  return { all, filtered, counts };
}

function renderActionBox(notif, summaryData, isResolved) {
  const boxClass = isResolved ? 'resolved' : summaryData.type;
  const label = isResolved ? 'Resuelta' : summaryData.label;
  const iconName = isResolved
    ? 'circle-check'
    : summaryData.type === 'urgent'
      ? 'alert-triangle'
      : summaryData.type === 'info'
        ? 'info'
        : 'clock';
  const deadlineHtml = summaryData.deadlineHtml
    ? `<div class="deadline-note">${summaryData.deadlineHtml}</div>`
    : '';
  const body = isResolved
    ? `<div>Marcada como resuelta en ANNA. El análisis del documento sigue disponible abajo.</div>${deadlineHtml}`
    : `<div>${summaryData.headline}</div>${deadlineHtml}`;
  return `
    <div class="notif-action-box ${boxClass}">
      <span class="notif-action-label">${icon(iconName, 'h-3.5 w-3.5')} ${escapeHtml(label)}</span>
      ${body}
    </div>
  `;
}

function renderNotificationDetails(notif, summaryData) {
  const tipo = notif['Tipo notificación'] || notif['Tipo notificacion'] || (notif._mass ? 'Auto masivo' : '');
  const fields = [];
  const addField = (label, value) => {
    const v = String(value ?? '').trim();
    if (v) fields.push([label, v]);
  };
  addField('Fecha de publicación', formatShortDate(notif['Fecha de publicación'] || notif['Fecha'] || ''));
  addField('Tipo', tipo);
  addField('Número', notif['Número'] || notif['Numero']);
  addField('Regional', notif['Punto atención regional']);
  const placasDoc = String(notif['Placa título minero'] || '').trim();
  if (placasDoc && placasDoc.toUpperCase() !== String(notif.placa || '').toUpperCase()) {
    addField('Placas en el documento', placasDoc.length > 220 ? `${placasDoc.slice(0, 220)}…` : placasDoc);
  }
  addField('Fuente del detalle', summaryData.detailSource);
  addField('Fuente del análisis', summaryData.source);

  let html = '';
  if (fields.length > 0) {
    html += `<dl class="notif-fields">${fields.map(([k, v]) => `
      <div><dt>${escapeHtml(k)}:</dt><dd>${escapeHtml(v)}</dd></div>
    `).join('')}</dl>`;
  }
  if (summaryData.snippet) {
    html += `<p><strong>Fragmento analizado (${escapeHtml(summaryData.source)}):</strong><br><em>“…${summaryData.snippetHtml}…”</em></p>`;
  }
  if (summaryData.resumenLong && summaryData.resumenRaw.length > 320) {
    html += `<p><strong>Resumen del documento:</strong> ${escapeHtml(summaryData.resumenLong)}</p>`;
  }
  if (!html) html = '<p>Sin datos adicionales del documento.</p>';

  return `
    <details class="notif-details">
      <summary>Ver análisis y datos del documento</summary>
      <div class="notif-details-body">${html}</div>
    </details>
  `;
}

function buildNotificationCard(notif, { modal = false, hidePlaca = false, showDetails = true } = {}) {
  const summaryData = generateSummary(notif);
  const id = notif._id || getNotificationId(notif);
  const placa = notif.placa || '';
  const isResolved = notif._resolved ?? state.resolvedNotifications.has(id);
  const mass = notif._mass ?? isMassNotification(notif);
  const tipo = notif['Tipo notificación'] || notif['Tipo notificacion'] || (mass ? 'Auto masivo' : 'Notificación');
  const numero = notif['Número'] || notif['Numero'] || '';
  const regional = notif['Punto atención regional'] || '';
  const rawDate = notif['Fecha de publicación'] || notif['Fecha'] || notif._scrapedAt || '';
  const dateObj = notif._date || getNotificationDate(notif, notif._scrapedAt);
  const exact = dateObj ? formatShortDate(dateObj) : formatShortDate(rawDate);
  const rel = dateObj ? timeAgo(dateObj) : '';
  const year = getNotificationYear(notif, notif._scrapedAt) || (dateObj ? String(dateObj.getFullYear()) : '');
  const placaSafe = escapeHtml(placa);
  const idSafe = escapeHtml(id);
  const tipoLower = tipo.toLowerCase();
  const typeBadge = mass
    ? `<span class="badge badge-mass">${icon('layers', 'h-3 w-3')} ${escapeHtml(tipoLower.includes('masiv') ? tipo : 'Auto masivo')}</span>`
    : `<span class="badge ${tipoLower.includes('estado') ? 'badge-info' : 'badge-neutral'}">${escapeHtml(tipo)}</span>`;
  const isNew = Boolean(notif.isNew && !isResolved);
  const resolveBtnClass = modal ? 'resolve-btn-modal' : 'resolve-btn';
  const linksHtml = renderNotificationLinksHtml(notif, { compact: modal });
  const detailsHtml = showDetails ? renderNotificationDetails(notif, summaryData) : '';

  return `
    <article class="notification-item ${isResolved ? 'resolved-notif' : ''}" data-id="${idSafe}">
      <div class="notif-header">
        <div class="notif-title-row">
          ${hidePlaca ? '' : `<span class="notification-placa">${placaSafe}</span>`}
          ${year ? `<span class="badge badge-brand">${escapeHtml(year)}</span>` : ''}
          ${typeBadge}
          ${notif.retainedFromHistory ? '<span class="badge badge-neutral">Del historial</span>' : ''}
          ${isNew ? `<span class="badge badge-new">NUEVA${notif.firstSeenAt ? ` (${escapeHtml(timeAgo(notif.firstSeenAt))})` : ''}</span>` : ''}
          ${isResolved ? `<span class="badge badge-success">${icon('circle-check', 'h-3 w-3')} Resuelta</span>` : ''}
        </div>
        <div class="shrink-0 text-right text-[11px] leading-tight">
          ${rel ? `<div class="font-medium text-slate-300">${escapeHtml(rel)}</div>` : ''}
          <div class="text-slate-500">${escapeHtml(exact)}</div>
        </div>
      </div>

      ${!hidePlaca && getMineName(placa) ? `<p class="mine-name-label">${escapeHtml(getMineName(placa))}</p>` : ''}
      ${(numero || regional || placa) ? `
        <div class="notif-meta">
          ${numero ? `<span>${icon('file-text', 'h-3 w-3')} ${escapeHtml(numero)}</span>` : ''}
          ${regional ? `<span>${icon('map-pin', 'h-3 w-3')} ${escapeHtml(regional)}</span>` : ''}
          ${(modal && placa) ? `<span>${icon('file-text', 'h-3 w-3')} ${placaSafe}</span>` : ''}
        </div>
      ` : ''}

      ${renderActionBox(notif, summaryData, isResolved)}
      ${detailsHtml}
      ${linksHtml ? `<div class="notif-links">${linksHtml}</div>` : ''}

      <div class="notif-footer">
        <a href="${ANM_NOTIFICATIONS_URL}?field_pla_tit_min_value=${encodeURIComponent(placa)}" target="_blank" rel="noopener noreferrer" class="anm-link-btn">
          ${icon('external-link', 'h-3.5 w-3.5')}
          Ver en ANM
        </a>
        <button class="${resolveBtnClass}" data-id="${idSafe}" data-placa="${placaSafe}" type="button">
          ${icon(isResolved ? 'history' : 'check', 'h-3.5 w-3.5')}
          ${isResolved ? 'Marcar como pendiente' : 'Marcar como resuelta'}
        </button>
      </div>
    </article>
  `;
}

function syncNotifFilterUi(view, filteredCount) {
  document.querySelectorAll('.notif-quick-btn').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.quickFilter || 'all') === state.notifQuickFilter);
  });
  document.querySelectorAll('[data-quick-count]').forEach((el) => {
    const key = el.dataset.quickCount;
    el.textContent = view.counts[key] ?? 0;
  });
  const clearBtn = document.getElementById('clear-notif-filters');
  const hasFilters = Boolean(state.notifSearch.trim() || state.notifQuickFilter !== 'all' || state.notifYearFilter || state.notifMonthFilter);
  clearBtn?.classList.toggle('hidden', !hasFilters);

  const countEl = document.getElementById('notifications-result-count');
  if (countEl) {
    let text = `Mostrando ${filteredCount} de ${view.all.length} notificaciones`;
    if (state.notifYearFilter) text += ` de ${state.notifYearFilter}`;
    if (state.notifMonthFilter) text += ` · ${new Date(2026, Number(state.notifMonthFilter) - 1, 1).toLocaleDateString('es-CO', { month: 'long' })}`;
    if (state.notifSearch.trim()) text += ` para "${state.notifSearch.trim()}"`;
    const quickLabels = { pending: 'pendientes', mass: 'autos masivos', resolved: 'resueltas' };
    if (state.notifQuickFilter !== 'all') text += ` · ${quickLabels[state.notifQuickFilter] || state.notifQuickFilter}`;
    countEl.textContent = text;
  }
}

function bindNotificationListActions(list) {
  list.querySelectorAll('.resolve-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleResolveNotification(btn.dataset.id);
    });
  });
  list.querySelectorAll('[data-clear-notif-filters]').forEach((btn) => {
    btn.addEventListener('click', clearNotificationFilters);
  });
}

function renderNotifications() {
  const list = document.getElementById('notifications-list');
  if (!list) return;

  const incomplete = state.titles.filter((title) => {
    if (state.archivedTitles.has(title)) return false;
    const result = state.results.get(title);
    return result?.error || result?.scanComplete === false;
  }).length;
  const warning = document.getElementById('notification-scan-warning');
  const warningText = document.getElementById('notification-scan-warning-text');
  warning?.classList.toggle('hidden', incomplete === 0);
  if (warningText) warningText.textContent = `${incomplete} título(s) tienen una revisión incompleta. Puede haber publicaciones pendientes de verificar.`;

  const view = getNotificationsView();
  syncNotifFilterUi(view, view.filtered.length);

  if (view.all.length === 0) {
    const emptyMessage = state.notifYearFilter
      ? `No hay notificaciones${state.notifMonthFilter ? ` de ${new Date(2026, Number(state.notifMonthFilter) - 1, 1).toLocaleDateString('es-CO', { month: 'long' })}` : ''} del año ${escapeHtml(state.notifYearFilter)}.`
      : 'No hay notificaciones detectadas. Escanea tus títulos para verificar.';
    list.innerHTML = `
      <div class="rounded-2xl border border-dashed border-line px-4 py-12 text-center text-slate-500">
        ${icon('bell', 'mx-auto mb-3 h-12 w-12 opacity-30')}
        <p class="text-sm">${emptyMessage}</p>
        ${state.notifYearFilter || state.notifMonthFilter ? `
          <button class="btn-secondary mx-auto mt-4 min-h-11 py-2 text-xs" data-clear-notif-filters type="button">
            ${icon('x', 'h-4 w-4')} Ver todos los años
          </button>
        ` : ''}
      </div>
    `;
    bindNotificationListActions(list);
    return;
  }

  if (view.filtered.length === 0) {
    list.innerHTML = `
      <div class="rounded-2xl border border-dashed border-line px-4 py-12 text-center text-slate-500">
        ${icon('search', 'mx-auto mb-3 h-12 w-12 opacity-30')}
        <p class="text-sm">No hay notificaciones que coincidan con la búsqueda o los filtros.</p>
        <button class="btn-secondary mx-auto mt-4 min-h-11 py-2 text-xs" data-clear-notif-filters type="button">
          ${icon('x', 'h-4 w-4')} Limpiar filtros
        </button>
      </div>
    `;
    bindNotificationListActions(list);
    return;
  }

  // Agrupar por mes/año, con los grupos más recientes primero.
  const groupMap = new Map();
  view.filtered.forEach((notif) => {
    const info = getMonthGroupInfo(notif._date);
    if (!groupMap.has(info.key)) groupMap.set(info.key, { ...info, items: [] });
    groupMap.get(info.key).items.push(notif);
  });
  const groups = [...groupMap.values()].sort((a, b) => b.timestamp - a.timestamp);
  groups.forEach((group) => {
    group.items.sort((a, b) => {
      const resA = a._resolved ? 1 : 0;
      const resB = b._resolved ? 1 : 0;
      if (resA !== resB) return resA - resB;
      return b._dateMs - a._dateMs;
    });
  });

  list.innerHTML = groups.map((group) => `
    <section class="notif-group" aria-label="Notificaciones de ${escapeHtml(group.label)}">
      <div class="notif-group-header">
        <span class="inline-flex items-center gap-1.5">${icon('calendar', 'h-3.5 w-3.5')} ${escapeHtml(group.label)}</span>
        <span>${group.items.length} ${group.items.length === 1 ? 'notificación' : 'notificaciones'}</span>
      </div>
      ${group.items.map((notif) => buildNotificationCard(notif)).join('')}
    </section>
  `).join('');

  bindNotificationListActions(list);
}

function markVisibleNotificationsResolved() {
  const view = getNotificationsView();
  const pendingIds = view.filtered.filter((n) => !n._resolved).map((n) => n._id);
  if (pendingIds.length === 0) {
    showToast('No hay notificaciones pendientes entre las visibles.', 'info');
    return;
  }
  pendingIds.forEach((id) => state.resolvedNotifications.add(id));
  persistResults();
  refreshAfterDataChange();
  showToast(`${pendingIds.length} notificación(es) marcada(s) como resuelta(s)`, 'success', {
    actionLabel: 'Deshacer',
    onAction: () => {
      pendingIds.forEach((id) => state.resolvedNotifications.delete(id));
      persistResults();
      refreshAfterDataChange();
    }
  });
}

function clearNotificationFilters() {
  state.notifSearch = '';
  state.notifQuickFilter = 'all';
  state.notifYearFilter = '';
  state.notifMonthFilter = '';
  syncYearFilterUi();
  const input = document.getElementById('notif-search-input');
  if (input) input.value = '';
  refreshDashboard({ notifications: true });
  renderNotifications();
}

// ── Exportaciones ──

function downloadTextFile(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function csvCell(value) {
  return `"${String(value ?? '').replace(/"/g, '""').replace(/\r?\n/g, ' ')}"`;
}

function stripHtmlTags(html) {
  return String(html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function getExportFilename(prefix, ext) {
  const monthTag = state.notifMonthFilter ? `_${new Date(2026, Number(state.notifMonthFilter) - 1, 1).toLocaleDateString('es-CO', { month: 'long' })}` : '';
  const tag = `${state.notifYearFilter ? `_${state.notifYearFilter}` : ''}${monthTag}`;
  const date = new Date().toISOString().slice(0, 10);
  return `${prefix}${tag}_${date}.${ext}`;
}

function exportNotificationsCSV() {
  const view = getNotificationsView();
  if (view.filtered.length === 0) {
    showToast('No hay notificaciones visibles para exportar.', 'info');
    return;
  }
  const rows = [[
    'Placa', 'Fecha de publicación', 'Año', 'Tipo', 'Número', 'Regional', 'Estado',
    'Auto masivo', 'Análisis / acción', 'Plazo', 'Resumen del documento',
    'Documento URL', 'Auto masivo URL', 'Enlace ANM'
  ]];

  view.filtered.forEach((n) => {
    const summary = generateSummary(n);
    const links = extractNotificationLinks(n);
    const massUrl = n['Auto Masivo_url'] || n['Auto_Masivo_url'] || '';
    rows.push([
      n.placa,
      n['Fecha de publicación'] || n['Fecha'] || '',
      getNotificationYear(n, n._scrapedAt),
      n['Tipo notificación'] || n['Tipo notificacion'] || '',
      n['Número'] || n['Numero'] || '',
      n['Punto atención regional'] || '',
      n._resolved ? 'Resuelta' : 'Pendiente',
      n._mass ? 'Sí' : 'No',
      `${summary.label}: ${stripHtmlTags(summary.headline)}`,
      summary.deadlinePlain || '',
      summary.resumenRaw || '',
      n['Documento_url'] || '',
      massUrl,
      `${ANM_NOTIFICATIONS_URL}?field_pla_tit_min_value=${encodeURIComponent(n.placa)}`
    ]);
  });

  const csv = '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
  downloadTextFile(getExportFilename('anna_notificaciones', 'csv'), csv, 'text/csv;charset=utf-8');
  showToast(`CSV exportado con ${view.filtered.length} notificación(es)`, 'success');
}

function buildReportHtml(notifications, { totalInYear, filtersLabel }) {
  const generated = new Date().toLocaleString('es-CO', {
    day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
  const pending = notifications.filter((n) => !n._resolved);
  const massItems = notifications.filter((n) => n._mass);
  const rows = notifications.map((n) => {
    const summary = generateSummary(n);
    const links = extractNotificationLinks(n);
    const dateLabel = formatShortDate(n['Fecha de publicación'] || n['Fecha'] || n._scrapedAt);
    const tags = [
      n._mass ? 'Auto masivo' : '',
      n._resolved ? 'Resuelta' : 'Pendiente',
      n._mass && summary.deadlinePlain ? summary.deadlinePlain : ''
    ].filter(Boolean).join(' · ');
    const linkItems = links.all.map((l) => `<a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a>`).join(' · ');
    const statusColor = n._resolved ? '#15803d' : (summary.type === 'urgent' ? '#b91c1c' : summary.type === 'info' ? '#1d4ed8' : '#b45309');
    return `
      <article class="item ${n._resolved ? 'resolved' : ''}">
        <div class="item-head">
          <div>
            <strong class="placa">${escapeHtml(n.placa)}</strong>
            <span class="tag" style="color:${statusColor};border-color:${statusColor}">${escapeHtml(tags || (n._resolved ? 'Resuelta' : 'Pendiente'))}</span>
          </div>
          <span class="date">${escapeHtml(dateLabel)}</span>
        </div>
        <p class="meta">${escapeHtml(n['Tipo notificación'] || n['Tipo notificacion'] || 'Notificación')}${n['Número'] ? ` · ${escapeHtml(n['Número'])}` : ''}${n['Punto atención regional'] ? ` · ${escapeHtml(n['Punto atención regional'])}` : ''}</p>
        <p class="action"><strong>${escapeHtml(summary.label)}:</strong> ${summary.headline}${summary.deadlineHtml ? `<br><span class="deadline">${summary.deadlineHtml}</span>` : ''}</p>
        ${linkItems ? `<p class="links"><strong>Enlaces:</strong> ${linkItems}</p>` : ''}
      </article>
    `;
  }).join('');

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>ANNA: Reporte de notificaciones</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #111827; margin: 0; padding: 28px; font-size: 12px; line-height: 1.45; }
    h1 { margin: 0 0 4px; font-size: 20px; letter-spacing: .08em; }
    .sub { color: #4b5563; margin: 0 0 14px; }
    .summary { display: flex; gap: 12px; flex-wrap: wrap; margin: 12px 0 18px; }
    .summary div { border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px 12px; min-width: 110px; }
    .summary strong { display: block; font-size: 16px; }
    .summary span { color: #6b7280; font-size: 10px; text-transform: uppercase; letter-spacing: .05em; }
    .item { border: 1px solid #e5e7eb; border-left: 4px solid #d97706; border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; page-break-inside: avoid; }
    .item.resolved { border-left-color: #16a34a; opacity: .86; }
    .item-head { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; }
    .placa { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 14px; margin-right: 8px; }
    .tag { border: 1px solid; border-radius: 999px; padding: 1px 7px; font-size: 10px; font-weight: 700; }
    .date { color: #6b7280; font-size: 11px; white-space: nowrap; }
    .meta { color: #4b5563; margin: 4px 0 6px; font-size: 11px; }
    .action { margin: 0 0 4px; }
    .deadline ul { margin: 4px 0 0; padding-left: 18px; }
    .deadline .overdue { color: #b91c1c; font-weight: 700; }
    .links { margin: 4px 0 0; font-size: 11px; word-break: break-word; }
    .links a { color: #1d4ed8; }
    .foot { margin-top: 18px; padding-top: 10px; border-top: 1px solid #e5e7eb; color: #6b7280; font-size: 10px; }
    @media print { body { padding: 12mm; } a { color: #1d4ed8; text-decoration: none; } }
  </style>
</head>
<body>
  <h1>ANNA: Reporte de notificaciones</h1>
  <p class="sub">Generado el ${escapeHtml(generated)} · ${escapeHtml(filtersLabel || 'Sin filtros adicionales')}</p>
  <div class="summary">
    <div><strong>${notifications.length}</strong><span>En reporte</span></div>
    <div><strong>${totalInYear}</strong><span>En el año/contexto</span></div>
    <div><strong>${pending.length}</strong><span>Pendientes</span></div>
    <div><strong>${massItems.length}</strong><span>Autos masivos</span></div>
  </div>
  ${rows}
  <p class="foot">ANNA: Gestor de Notificaciones | Agencia Nacional de Minería. Este reporte es una ayuda de lectura y no reemplaza la consulta oficial en la Agencia Nacional de Minería ni la asesoría jurídica.</p>
</body>
</html>`;
}

function exportNotificationsPDF() {
  const view = getNotificationsView();
  if (view.filtered.length === 0) {
    showToast('No hay notificaciones visibles para exportar.', 'info');
    return;
  }
  const win = window.open('', '_blank');
  if (!win) {
    showToast('Permite ventanas emergentes para generar el reporte PDF.', 'error');
    return;
  }
  const sorted = [...view.filtered].sort((a, b) => {
    const resA = a._resolved ? 1 : 0;
    const resB = b._resolved ? 1 : 0;
    if (resA !== resB) return resA - resB;
    return b._dateMs - a._dateMs;
  });
  const parts = [];
  if (state.notifYearFilter) parts.push(`Año ${state.notifYearFilter}`);
  if (state.notifMonthFilter) parts.push(new Date(2026, Number(state.notifMonthFilter) - 1, 1).toLocaleDateString('es-CO', { month: 'long' }));
  if (state.notifSearch.trim()) parts.push(`Búsqueda: "${state.notifSearch.trim()}"`);
  if (state.notifQuickFilter !== 'all') parts.push(`Filtro: ${state.notifQuickFilter}`);
  const html = buildReportHtml(sorted, {
    totalInYear: view.all.length,
    filtersLabel: parts.length ? `Filtros: ${parts.join(' · ')}` : 'Todas las notificaciones visibles'
  });
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(() => {
    try {
      win.print();
    } catch {
      // El usuario puede imprimir manualmente desde la ventana abierta
    }
  }, 400);
  showToast('Reporte PDF abierto: usa Imprimir / Guardar como PDF', 'info');
}

// ═══════════════════════════════════════
// Modal de detalle con pestañas
// ═══════════════════════════════════════

const MODAL_TABS = ['summary', 'notifications', 'documents'];

function syncModalTabs(visibleCount) {
  document.querySelectorAll('.modal-tab').forEach((btn) => {
    const active = btn.dataset.modalTab === state.modalTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
    btn.setAttribute('tabindex', active ? '0' : '-1');
  });
  const countEl = document.getElementById('modal-tab-count');
  if (countEl) countEl.textContent = visibleCount;
}

function getVisibleModalNotifications(placa, result) {
  if (!result) return [];
  return getFilteredNotifications(result, placa).map((n) => enrichNotification(n, placa, result));
}

function getVisibleStats(visible) {
  return {
    total: visible.length,
    pending: visible.filter((n) => !n._resolved).length,
    resolved: visible.filter((n) => n._resolved).length,
    nuevos: visible.filter((n) => n.isNew && !n._resolved).length
  };
}

function renderDetailStatsGrid(stats) {
  return `
    <div class="modal-stat-grid">
      <div class="modal-stat"><strong class="text-red-400">${stats.pending}</strong><span>Pendientes</span></div>
      <div class="modal-stat"><strong class="text-amber-400">${stats.nuevos}</strong><span>Nuevos</span></div>
      <div class="modal-stat"><strong class="text-green-400">${stats.resolved}</strong><span>Resueltos</span></div>
    </div>
  `;
}

function renderYearContextLine(visibleCount, allCount) {
  const contextParts = [];
  if (state.notifYearFilter) contextParts.push(`Año ${escapeHtml(state.notifYearFilter)}`);
  if (state.notifMonthFilter) contextParts.push(new Date(2026, Number(state.notifMonthFilter) - 1, 1).toLocaleDateString('es-CO', { month: 'long' }));
  const yearBadge = contextParts.length
    ? `<span class="badge badge-brand">${icon('calendar', 'h-3 w-3')} ${contextParts.join(' · ')}</span>`
    : `<span class="badge badge-neutral">${icon('calendar', 'h-3 w-3')} Todos los años</span>`;
  const totalHint = allCount > visibleCount ? ` <span class="text-slate-500">· ${allCount} en total</span>` : '';
  return `
    <div class="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
      <span>Mostrando <strong class="text-slate-200">${visibleCount}</strong> notificación(es)${totalHint}</span>
      ${yearBadge}
    </div>
  `;
}

function renderYearEmptyNotice(allCount) {
  return `
    <div class="rounded-xl border border-dashed border-line px-4 py-5 text-center text-xs text-slate-500">
      No hay notificaciones en ${state.notifMonthFilter ? `${new Date(2026, Number(state.notifMonthFilter) - 1, 1).toLocaleDateString('es-CO', { month: 'long' })} ` : ''}${state.notifYearFilter ? escapeHtml(state.notifYearFilter) : 'el filtro actual'}${allCount ? `. Hay ${allCount} notificación(es) con otros filtros.` : '.'}
      ${allCount ? `
        <div class="mt-3">
          <button class="btn-secondary min-h-11 py-2 text-xs" data-modal-action="clear-year" type="button">
            ${icon('calendar', 'h-4 w-4')} Ver todos los años
          </button>
        </div>
      ` : ''}
    </div>
  `;
}

function renderDetailSummaryTab(placa, result, visible, allCount) {
  const tipo = result?.tipo || 'Título';
  const titular = result?.titular || '';
  const etapa = result?.etapa || '';
  const municipio = result?.municipio || '';
  const regional = visible.map((n) => n['Punto atención regional']).find(Boolean) || '';
  const massCount = visible.filter((n) => n._mass).length;
  const stats = getVisibleStats(visible);
  const placaSafe = escapeHtml(placa);

  let html = `
    <div class="modal-hero">
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="badge badge-neutral">${escapeHtml(tipo)}</span>
          ${state.notifYearFilter ? `<span class="badge badge-brand">${escapeHtml(state.notifYearFilter)}</span>` : ''}
          ${massCount > 0 ? `<span class="badge badge-mass">${icon('layers', 'h-3 w-3')} Auto masivo${massCount > 1 ? ` ×${massCount}` : ''}</span>` : ''}
          ${result?.error ? `<span class="badge badge-danger">${icon('alert-triangle', 'h-3 w-3')} Error de escaneo</span>` : ''}
        </div>
        <p class="mt-2 break-all font-mono text-2xl font-bold text-amber-400">${placaSafe}</p>
        ${getMineName(placa) ? `<p class="mine-name-label">${escapeHtml(getMineName(placa))}</p>` : ''}
        <button class="btn-secondary mt-2 min-h-11 py-2 text-xs" data-modal-action="mine-name" type="button">Editar nombre de mina</button>
        ${titular ? `<p class="mt-1 text-xs text-slate-400">${escapeHtml(titular)}</p>` : ''}
        ${holderBadge(placa)}
        ${(etapa || municipio || regional) ? `
          <div class="notif-meta">
            ${etapa ? `<span>${icon('layers', 'h-3 w-3')} ${escapeHtml(etapa)}</span>` : ''}
            ${municipio ? `<span>${icon('map-pin', 'h-3 w-3')} ${escapeHtml(municipio)}</span>` : ''}
            ${regional ? `<span>${icon('pin', 'h-3 w-3')} ${escapeHtml(regional)}</span>` : ''}
          </div>
        ` : ''}
      </div>
      <div class="flex shrink-0 flex-col items-end gap-2">
        <span class="text-right text-[11px] text-slate-500">
          ${result?.scrapedAt ? `Escaneado ${timeAgo(result.scrapedAt)}<br>${formatDate(result.scrapedAt)}` : 'Aún sin escanear'}
        </span>
        <button class="btn-primary min-h-11 py-2 text-xs" data-modal-action="scan" type="button">
          ${icon('refresh-cw', 'h-4 w-4')} Escanear título
        </button>
      </div>
    </div>
  `;

  if (!result || !isScannedResult(result)) {
    html += `
      <div class="modal-section">
        <h4>Estado</h4>
        <p>Este título aún no ha sido escaneado. Usa “Escanear título” para consultar sus notificaciones y autos masivos en la ANM.</p>
      </div>
      <div class="modal-actions">
        <a href="${ANM_NOTIFICATIONS_URL}?field_placa_value=${encodeURIComponent(placa)}" target="_blank" rel="noopener noreferrer" class="anm-link-btn">
          ${icon('external-link', 'h-3.5 w-3.5')} Notificaciones ANM
        </a>
        <a href="${ANM_SIGM_URL}" target="_blank" rel="noopener noreferrer" class="anm-link-btn">
          ${icon('external-link', 'h-3.5 w-3.5')} AnnA Minería
        </a>
      </div>
    `;
    return html;
  }

  html += renderDetailStatsGrid(stats);

  if (result.scanNotes?.length) {
    html += `<div class="modal-section"><h4>Alcance de la búsqueda</h4><p>${escapeHtml(result.scanNotes.join(' '))}</p></div>`;
  }

  if (result.error) {
    html += `
      <div class="notification-item-block" style="border-left-color: var(--color-danger);">
        <p class="text-xs font-semibold text-red-300">${icon('alert-triangle', 'mr-1 inline h-4 w-4 align-[-3px]')} Error en el último escaneo</p>
        <p class="mt-1 break-words text-xs text-slate-400">${escapeHtml(result.error)}</p>
      </div>
    `;
  }

  if (visible.length === 0 && allCount > 0) {
    html += renderYearEmptyNotice(allCount);
  } else if (visible.length === 0) {
    html += `
      <div class="modal-section">
        <h4>Notificaciones</h4>
        <p>Sin notificaciones detectadas para este título.</p>
      </div>
    `;
  } else {
    const sorted = [...visible].sort((a, b) => {
      const resA = a._resolved ? 1 : 0;
      const resB = b._resolved ? 1 : 0;
      if (resA !== resB) return resA - resB;
      return b._dateMs - a._dateMs;
    });
    const top = sorted[0];
    const summary = generateSummary(top);
    const topTipo = top['Tipo notificación'] || top['Tipo notificacion'] || (top._mass ? 'Auto masivo' : 'Notificación');
    const topYear = getNotificationYear(top, top._scrapedAt);
    const linksHtml = renderNotificationLinksHtml(top, { compact: true });
    html += `
      <div class="mb-3 flex items-center justify-between gap-2">
        <h4 class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">${top._resolved ? 'Última notificación' : 'Prioridad actual'}</h4>
        <button class="text-link-btn" data-modal-goto="notifications" type="button">
          Ver todas (${visible.length})
          ${icon('chevron-right', 'h-3.5 w-3.5')}
        </button>
      </div>
      <div class="notification-item-block ${top._resolved ? 'resolved' : ''}">
        <div class="notif-title-row">
          ${topYear ? `<span class="badge badge-brand">${escapeHtml(topYear)}</span>` : ''}
          <span class="badge ${top._mass ? 'badge-mass' : 'badge-info'}">${escapeHtml(topTipo)}</span>
          ${top._resolved ? `<span class="badge badge-success">${icon('circle-check', 'h-3 w-3')} Resuelta</span>` : ''}
          ${(top.isNew && !top._resolved) ? `<span class="badge badge-new">NUEVA</span>` : ''}
          <span class="ml-auto text-[11px] text-slate-500">${escapeHtml(formatShortDate(top['Fecha de publicación'] || top['Fecha'] || top._scrapedAt))}</span>
        </div>
        ${top['Número'] ? `<p class="mt-1.5 break-words text-[11px] text-slate-400">${icon('file-text', 'mr-1 inline h-3 w-3 align-[-2px]')}${escapeHtml(top['Número'])}</p>` : ''}
        ${renderActionBox(top, summary, top._resolved)}
        ${linksHtml ? `<div class="notif-links">${linksHtml}</div>` : ''}
      </div>
    `;
  }

  html += `
    <div class="modal-actions">
      ${stats.pending > 0 ? `
        <button class="btn-secondary min-h-11 py-2 text-xs" data-modal-action="resolve-all" type="button">
          ${icon('check-check', 'h-4 w-4')} Marcar pendientes como resueltas
        </button>
      ` : ''}
      <a href="${ANM_NOTIFICATIONS_URL}?field_placa_value=${encodeURIComponent(placa)}" target="_blank" rel="noopener noreferrer" class="anm-link-btn">
        ${icon('external-link', 'h-3.5 w-3.5')} Notificaciones ANM
      </a>
      <a href="${ANM_SIGM_URL}" target="_blank" rel="noopener noreferrer" class="anm-link-btn">
        ${icon('external-link', 'h-3.5 w-3.5')} AnnA Minería
      </a>
    </div>
  `;

  return html;
}

function renderDetailNotificationsTab(placa, result, visible, allCount) {
  const stats = getVisibleStats(visible);
  let html = renderYearContextLine(visible.length, allCount);
  html += renderDetailStatsGrid(stats);

  if (!result || !isScannedResult(result)) {
    html += `
      <div class="rounded-xl border border-dashed border-line px-4 py-8 text-center text-xs text-slate-500">
        Este título aún no ha sido escaneado.
      </div>
    `;
    return html;
  }
  if (visible.length === 0) {
    html += renderYearEmptyNotice(allCount);
    return html;
  }

  const sorted = [...visible].sort((a, b) => {
    const resA = a._resolved ? 1 : 0;
    const resB = b._resolved ? 1 : 0;
    if (resA !== resB) return resA - resB;
    return b._dateMs - a._dateMs;
  });

  html += `<div class="flex flex-col gap-3">${sorted.map((n) => buildNotificationCard(n, { modal: true, hidePlaca: true })).join('')}</div>`;
  return html;
}

function renderDetailDocumentsTab(placa, result, visible, allCount) {
  let html = renderYearContextLine(visible.length, allCount);
  if (!result || !isScannedResult(result)) {
    html += `
      <div class="rounded-xl border border-dashed border-line px-4 py-8 text-center text-xs text-slate-500">
        Este título aún no ha sido escaneado.
      </div>
    `;
    return html;
  }
  if (visible.length === 0 && allCount > 0) {
    html += renderYearEmptyNotice(allCount);
  }

  const docMap = new Map();
  visible.forEach((n) => {
    const { all } = extractNotificationLinks(n);
    const fecha = formatShortDate(n['Fecha de publicación'] || n['Fecha'] || n._scrapedAt);
    const tipo = n['Tipo notificación'] || n['Tipo notificacion'] || '';
    all.forEach((l) => {
      if (!docMap.has(l.url)) {
        docMap.set(l.url, { ...l, placa: n.placa, fecha, tipo });
      }
    });
  });
  const docs = [...docMap.values()];

  if (docs.length > 0) {
    html += `
      <div class="modal-section">
        <h4>Documentos PDF (${docs.length})</h4>
        ${docs.map((d) => `
          <div class="modal-doc-row">
            <div class="min-w-0 flex-1">
              <p class="text-xs font-semibold text-slate-200">${escapeHtml(d.shortLabel || d.label || 'Documento (PDF)')}</p>
              <p class="mt-0.5 text-[11px] text-slate-500">${escapeHtml(d.placa)} · ${escapeHtml(d.fecha)}${d.tipo ? ` · ${escapeHtml(d.tipo)}` : ''}</p>
            </div>
            <a href="${escapeHtml(d.url)}" target="_blank" rel="noopener noreferrer" class="notification-link primary">
              ${icon('download', 'h-3.5 w-3.5')} Abrir PDF
            </a>
          </div>
        `).join('')}
      </div>
    `;
  } else if (visible.length > 0) {
    html += `
      <div class="rounded-xl border border-dashed border-line px-4 py-8 text-center text-xs text-slate-500">
        No hay documentos PDF asociados a las notificaciones visibles.
      </div>
    `;
  }

  html += `
    <div class="modal-section">
      <h4>Consulta oficial</h4>
      <p class="mb-3">Verifica siempre la información y los documentos directamente en los portales de la ANM.</p>
      <div class="flex flex-wrap gap-2">
        <a href="${ANM_NOTIFICATIONS_URL}?field_placa_value=${encodeURIComponent(placa)}" target="_blank" rel="noopener noreferrer" class="anm-link-btn">
          ${icon('external-link', 'h-3.5 w-3.5')} Notificaciones ANM
        </a>
        <a href="${ANM_SIGM_URL}" target="_blank" rel="noopener noreferrer" class="anm-link-btn">
          ${icon('external-link', 'h-3.5 w-3.5')} AnnA Minería
        </a>
      </div>
    </div>
  `;
  return html;
}

function bindModalBodyEvents(body, placa) {
  body.querySelector('[data-modal-action="mine-name"]')?.addEventListener('click', () => openMineNameEditor(placa));
  body.querySelectorAll('.resolve-btn-modal').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleResolveNotification(btn.dataset.id);
    });
  });

  body.querySelectorAll('[data-modal-action="scan"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (state.scanningTitles.has(placa)) return;
      btn.disabled = true;
      state.scanningTitles.add(placa);
      showToast(`Escaneando ${placa}...`, 'info');
      const data = await scrapeTitle(placa);
      state.scanningTitles.delete(placa);
      refreshAfterDataChange({ modal: false });
      renderTitleDetail(placa, { preserveScroll: true });
      if (data?.error) showToast(`No se pudo escanear ${placa}: ${data.error}`, 'error');
      else showToast(`${placa} escaneado`, 'success');
    });
  });

  body.querySelectorAll('[data-modal-action="resolve-all"]').forEach((btn) => {
    btn.addEventListener('click', () => resolvePendingForTitle(placa));
  });

  body.querySelectorAll('[data-modal-action="clear-year"]').forEach((btn) => {
    btn.addEventListener('click', () => setYearFilter(''));
  });

  body.querySelectorAll('[data-modal-goto]').forEach((btn) => {
    btn.addEventListener('click', () => setModalTab(btn.dataset.modalGoto));
  });
}

function resolvePendingForTitle(placa) {
  const result = state.results.get(placa);
  if (!result) return;
  const pendingIds = getVisibleModalNotifications(placa, result)
    .filter((n) => !n._resolved)
    .map((n) => n._id);
  if (pendingIds.length === 0) {
    showToast('No hay notificaciones pendientes para este título.', 'info');
    return;
  }
  pendingIds.forEach((id) => state.resolvedNotifications.add(id));
  persistResults();
  refreshAfterDataChange();
  showToast(`${pendingIds.length} notificación(es) marcada(s) como resuelta(s)`, 'success', {
    actionLabel: 'Deshacer',
    onAction: () => {
      pendingIds.forEach((id) => state.resolvedNotifications.delete(id));
      persistResults();
      refreshAfterDataChange();
    }
  });
}

function renderTitleDetail(placa, { preserveScroll = false } = {}) {
  const body = document.getElementById('modal-body');
  const title = document.getElementById('modal-title');
  if (!body) return;

  const result = state.results.get(placa);
  const visible = getVisibleModalNotifications(placa, result);
  const allCount = Array.isArray(result?.notifications) ? result.notifications.length : 0;

  if (title) title.textContent = `Título: ${placa}`;
  syncModalTabs(visible.length);

  if (!MODAL_TABS.includes(state.modalTab)) state.modalTab = 'summary';

  let html = '';
  if (state.modalTab === 'notifications') {
    html = renderDetailNotificationsTab(placa, result, visible, allCount);
  } else if (state.modalTab === 'documents') {
    html = renderDetailDocumentsTab(placa, result, visible, allCount);
  } else {
    html = renderDetailSummaryTab(placa, result, visible, allCount);
  }

  const prevScroll = body.scrollTop;
  body.innerHTML = html;
  body.scrollTop = preserveScroll ? prevScroll : 0;
  bindModalBodyEvents(body, placa);
}

function showTitleDetail(placa) {
  const modal = document.getElementById('detail-modal');
  if (!modal) return;
  const alreadyOpen = isOverlayVisible(modal);
  state.modalPlaca = placa;
  if (!alreadyOpen) state.modalTab = 'summary';
  renderTitleDetail(placa);
  openOverlay(modal, { focusSelector: '#modal-close' });
}

function closeTitleDetail() {
  const modal = document.getElementById('detail-modal');
  if (!modal) return;
  closeOverlay(modal);
  state.modalPlaca = null;
}

function setModalTab(tab) {
  if (!MODAL_TABS.includes(tab)) return;
  state.modalTab = tab;
  if (state.modalPlaca) renderTitleDetail(state.modalPlaca);
}

// ═══════════════════════════════════════
// Progreso de escaneo e indicadores
// ═══════════════════════════════════════

function showProgress() {
  const status = document.getElementById('scan-status');
  status?.classList.remove('hidden');
  const total = state.scanProgress.total;
  const titleEl = document.getElementById('progress-title');
  const detailEl = document.getElementById('progress-detail');
  const bar = document.getElementById('progress-bar');
  if (titleEl) titleEl.textContent = 'Escaneando títulos...';
  if (detailEl) detailEl.textContent = `Escaneando 0 de ${total}`;
  if (bar) bar.style.width = '0%';
}

function hideProgress() {
  document.getElementById('scan-status')?.classList.add('hidden');
  const bar = document.getElementById('progress-bar');
  if (bar) bar.style.width = '0%';
}

function updateProgressUI(currentTitle) {
  const { current, total } = state.scanProgress;
  const titleEl = document.getElementById('progress-title');
  const detailEl = document.getElementById('progress-detail');
  const bar = document.getElementById('progress-bar');
  if (titleEl) titleEl.textContent = `Escaneando ${currentTitle}`;
  if (detailEl) detailEl.textContent = `Escaneando ${current} de ${total}`;
  if (bar) bar.style.width = `${total > 0 ? (current / total) * 100 : 0}%`;
  const top = document.getElementById('topbar-last-scan');
  if (top) {
    top.innerHTML = `${icon('refresh-cw', 'mr-1 inline h-3 w-3 align-[-2px]')} <span>Escaneando ${current} de ${total}</span>`;
  }
}

function updateScanButton(scanning) {
  const scanAllBtn = document.getElementById('scan-all-btn');
  if (scanAllBtn) {
    scanAllBtn.classList.toggle('scanning', scanning);
    scanAllBtn.disabled = scanning;
    const label = scanAllBtn.querySelector('span:not([data-icon])');
    if (label) label.textContent = scanning ? 'Escaneando...' : 'Escanear Todo';
    scanAllBtn.setAttribute('aria-busy', String(scanning));
  }
  const refresh = document.getElementById('refresh-btn');
  if (refresh) {
    refresh.classList.toggle('scanning', scanning);
    refresh.disabled = scanning;
    refresh.setAttribute('aria-busy', String(scanning));
  }
  const bottom = document.getElementById('bottom-scan-btn');
  if (bottom) {
    bottom.classList.toggle('scanning', scanning);
    bottom.disabled = scanning;
    bottom.setAttribute('aria-busy', String(scanning));
  }
}

function updateScanStatusIndicators() {
  const el = document.getElementById('last-scan');
  const top = document.getElementById('topbar-last-scan');
  if (state.lastScanAt) {
    const rel = timeAgo(state.lastScanAt);
    const exact = formatDate(state.lastScanAt);
    if (el) {
      el.innerHTML = `<span>Último escaneo: ${escapeHtml(rel)}</span>`;
      el.title = exact;
    }
    if (top) {
      top.innerHTML = `${icon('clock', 'mr-1 inline h-3 w-3 align-[-2px]')} <span>Último escaneo ${escapeHtml(rel.toLowerCase())}</span>`;
      top.title = exact;
    }
  } else {
    if (el) el.innerHTML = '<span>Último escaneo: sin escanear</span>';
    if (top) top.innerHTML = `${icon('clock', 'mr-1 inline h-3 w-3 align-[-2px]')}<span>Sin escanear</span>`;
  }
}

function updateLastScan() {
  state.lastScanAt = new Date().toISOString();
  try {
    localStorage.setItem('anna_last_scan', state.lastScanAt);
  } catch {
    // localStorage no disponible
  }
  updateScanStatusIndicators();
}

// ═══════════════════════════════════════
// Historial de escaneos y avisos PWA
// ═══════════════════════════════════════

function renderScanHistory() {
  const container = document.getElementById('scan-history-list');
  if (!container) return;
  if (!state.scanHistory.length) {
    container.innerHTML = '<p class="text-xs text-slate-500">Aún no hay escaneos registrados.</p>';
    return;
  }
  container.innerHTML = state.scanHistory.map((entry) => {
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    const changesHtml = changes.length
      ? `<div class="history-badges">
          ${changes.slice(0, 6).map((c) => {
            const cls = c.type === 'error'
              ? 'badge-danger'
              : c.type === 'mass'
                ? 'badge-mass'
                : c.type === 'new'
                  ? 'badge-info'
                  : c.type === 'removed'
                    ? 'badge-warning'
                    : 'badge-neutral';
            return `<span class="badge ${cls}">${escapeHtml(c.placa)}: ${escapeHtml(c.text)}</span>`;
          }).join('')}
          ${changes.length > 6 ? `<span class="badge badge-neutral">+${changes.length - 6} más</span>` : ''}
        </div>`
      : '';
    const duration = entry.durationMs ? `${(entry.durationMs / 1000).toFixed(1)} s` : '';
    return `
      <div class="history-item">
        <div class="flex flex-wrap items-center justify-between gap-1">
          <strong>${escapeHtml(formatDate(entry.at))}</strong>
          <span class="text-slate-500">${duration}</span>
        </div>
        <div class="mt-0.5">${entry.scanned}/${entry.total} títulos · ${entry.newCount || 0} nueva(s) · ${entry.alerts || 0} con alertas${entry.errors ? ` · ${entry.errors} error(es)` : ''}</div>
        ${changesHtml}
      </div>
    `;
  }).join('');
}

function renderNotificationSettings() {
  const statusEl = document.getElementById('pwa-notify-status');
  const btn = document.getElementById('pwa-notify-btn');
  const testBtn = document.getElementById('pwa-notify-test-btn');
  if (!statusEl || !btn) return;

  const nstate = getNotificationState();
  testBtn?.classList.add('hidden');
  btn.disabled = false;

  if (!notificationsSupported() || !nstate.supported) {
    statusEl.textContent = 'Este navegador no soporta avisos del sistema. Puedes seguir usando ANNA normalmente.';
    btn.innerHTML = `${icon('bell', 'h-4 w-4')} No disponible`;
    btn.disabled = true;
    btn.classList.remove('btn-primary');
    btn.classList.add('btn-secondary');
    return;
  }

  if (nstate.permission === 'denied') {
    statusEl.textContent = 'Los avisos están bloqueados en este navegador. Habilítalos desde la configuración del sitio (icono de candado en la barra de direcciones) y vuelve a intentar.';
    btn.innerHTML = `${icon('bell', 'h-4 w-4')} Avisos bloqueados`;
    btn.disabled = true;
    btn.classList.remove('btn-primary');
    btn.classList.add('btn-secondary');
    return;
  }

  if (nstate.enabled) {
    statusEl.textContent = 'Avisos activos: te avisaremos cuando aparezcan notificaciones nuevas o autos masivos al escanear.';
    btn.innerHTML = `${icon('bell', 'h-4 w-4')} Desactivar avisos`;
    btn.classList.remove('btn-primary');
    btn.classList.add('btn-secondary');
    testBtn?.classList.remove('hidden');
  } else {
    statusEl.textContent = nstate.permission === 'granted'
      ? 'Avisos desactivados. Actívalos para enterarte de notificaciones nuevas y autos masivos.'
      : 'Activa avisos del sistema para enterarte cuando aparezcan notificaciones nuevas o autos masivos al escanear.';
    btn.innerHTML = `${icon('bell', 'h-4 w-4')} Activar avisos`;
    btn.classList.add('btn-primary');
    btn.classList.remove('btn-secondary');
  }
}

async function toggleNotificationPreference() {
  const nstate = getNotificationState();
  if (!nstate.supported) return;
  if (nstate.enabled) {
    disableNotifications();
    renderNotificationSettings();
    showToast('Avisos desactivados', 'info');
    return;
  }
  const result = await requestNotifications();
  renderNotificationSettings();
  if (result.enabled) {
    showToast('Avisos activados en este dispositivo', 'success');
  } else if (result.permission === 'denied') {
    showToast('El permiso de avisos fue denegado por el navegador', 'error');
  } else {
    showToast('No se activaron los avisos', 'info');
  }
}

async function sendTestNotification() {
  const ok = await showAppNotification('ANNA: Aviso de prueba', {
    body: 'Así se verán los avisos de nuevas notificaciones y autos masivos.',
    tag: 'anna-test',
    url: '/'
  });
  showToast(ok ? 'Aviso de prueba enviado' : 'No se pudo mostrar el aviso', ok ? 'success' : 'error');
}

// ═══════════════════════════════════════
// Navegación y overlays
// ═══════════════════════════════════════

const mobileLayoutQuery = window.matchMedia(MOBILE_QUERY);

function isMobileLayout() {
  return mobileLayoutQuery.matches;
}

let sidebarReturnFocus = null;

function setSidebarBackgroundInert(inert) {
  const regions = [
    document.querySelector('.main-content'),
    document.getElementById('bottom-nav'),
    document.getElementById('toast-container')
  ];
  for (const region of regions) {
    if (!region) continue;
    if (inert) region.setAttribute('inert', '');
    else region.removeAttribute('inert');
  }
}

function setSidebarOpen(open) {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const toggle = document.getElementById('menu-toggle');
  if (!sidebar) return;

  const shouldOpen = Boolean(open) && isMobileLayout();
  const wasOpen = sidebar.classList.contains('open');

  if (shouldOpen && !wasOpen) {
    const previous = document.activeElement;
    sidebarReturnFocus = previous instanceof HTMLElement && previous !== document.body && !sidebar.contains(previous)
      ? previous
      : toggle;
    sidebarReturnFocus = sidebarReturnFocus || toggle;
  }

  sidebar.classList.toggle('open', shouldOpen);
  backdrop?.classList.toggle('open', shouldOpen);
  toggle?.setAttribute('aria-expanded', String(shouldOpen));
  toggle?.setAttribute('aria-label', shouldOpen ? 'Cerrar menú' : 'Abrir menú');
  setSidebarBackgroundInert(shouldOpen);
  syncBodyScrollLock();

  if (shouldOpen && !wasOpen) {
    const first = sidebar.querySelector('#sidebar-close, button:not([disabled]), a[href]');
    first?.focus({ preventScroll: true });
  } else if (!shouldOpen && wasOpen) {
    const active = document.activeElement;
    const restore = !active || active === document.body || sidebar.contains(active);
    if (restore && !getTopVisibleModal()) {
      const target = sidebarReturnFocus && sidebarReturnFocus.isConnected ? sidebarReturnFocus : toggle;
      try {
        target?.focus({ preventScroll: true });
      } catch {
        // El elemento de retorno ya no está disponible
      }
    }
    sidebarReturnFocus = null;
  }
}

function setSidebarCollapsed(collapsed) {
  const sidebar = document.getElementById('sidebar');
  const toggle = document.getElementById('menu-toggle');
  sidebar?.classList.toggle('collapsed', collapsed);
  document.getElementById('main-app')?.classList.toggle('sidebar-collapsed', collapsed);
  if (!isMobileLayout()) {
    toggle?.setAttribute('aria-expanded', String(!collapsed));
    toggle?.setAttribute('aria-label', collapsed ? 'Mostrar menú' : 'Ocultar menú');
  }
  try {
    localStorage.setItem('anna_sidebar_collapsed', collapsed ? '1' : '0');
  } catch {
    // localStorage no disponible (modo privado)
  }
}

function toggleSidebar() {
  if (isMobileLayout()) {
    const sidebar = document.getElementById('sidebar');
    setSidebarOpen(!sidebar?.classList.contains('open'));
    return;
  }
  const sidebar = document.getElementById('sidebar');
  setSidebarCollapsed(!sidebar?.classList.contains('collapsed'));
}

function switchView(viewName) {
  const validViews = ['dashboard', 'titles', 'notifications', 'publications', 'settings'];
  const view = validViews.includes(viewName) ? viewName : 'dashboard';
  state.currentView = view;

  document.querySelectorAll('.nav-btn, .bottom-nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });

  document.querySelectorAll('.view').forEach((section) => {
    section.classList.toggle('active', section.id === `view-${view}`);
  });

  const titles = {
    dashboard: 'Dashboard',
    titles: 'Mis Títulos',
    notifications: 'Notificaciones',
    publications: 'Publicaciones ANM',
    settings: 'Configuración'
  };
  const pageTitle = document.getElementById('page-title');
  if (pageTitle) pageTitle.textContent = titles[view] || view;

  if (view === 'titles') renderTitlesList();
  if (view === 'notifications') renderNotifications();
  if (view === 'publications') publicationsController?.open();
  else publicationsController?.close();
  if (view === 'settings') {
    renderScanHistory();
    renderNotificationSettings();
  }
  if (view === 'dashboard') {
    renderAttentionPanel();
    renderActiveFilterChips();
  }

  setSidebarOpen(false);
  window.scrollTo(0, 0);

  try {
    const url = new URL(window.location.href);
    if (view === 'dashboard') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(null, '', url);
  } catch {
    // history API no disponible
  }
}

function openHelpModal() {
  openOverlay(document.getElementById('help-modal'), { focusSelector: '#help-modal-close' });
}

function closeHelpModal() {
  closeOverlay(document.getElementById('help-modal'));
}

function getTopVisibleModal() {
  const ids = ['mine-name-modal', 'confirm-modal', 'title-actions-modal', 'help-modal', 'install-modal', 'detail-modal'];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (isOverlayVisible(el)) return el;
  }
  return null;
}

function closeTopModal() {
  const actions = document.getElementById('title-actions-modal');
  if (isOverlayVisible(actions)) {
    closeTitleActions();
    return true;
  }
  const mineName = document.getElementById('mine-name-modal');
  if (isOverlayVisible(mineName)) {
    closeMineNameEditor();
    return true;
  }
  const confirm = document.getElementById('confirm-modal');
  if (isOverlayVisible(confirm)) {
    settleConfirm(false);
    return true;
  }
  const help = document.getElementById('help-modal');
  if (isOverlayVisible(help)) {
    closeOverlay(help);
    return true;
  }
  const install = document.getElementById('install-modal');
  if (isOverlayVisible(install)) {
    install.style.display = 'none';
    syncBodyScrollLock();
    return true;
  }
  const detail = document.getElementById('detail-modal');
  if (isOverlayVisible(detail)) {
    closeTitleDetail();
    return true;
  }
  return false;
}

function trapFocus(event) {
  const modal = getTopVisibleModal();
  const sidebar = document.getElementById('sidebar');
  const sidebarOpen = !modal && isMobileLayout() && Boolean(sidebar?.classList.contains('open'));
  const container = modal || (sidebarOpen ? sidebar : null);
  if (!container) return;
  const focusables = Array.from(container.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
  )).filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
  if (focusables.length === 0) {
    event.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !container.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last || !container.contains(active)) {
    event.preventDefault();
    first.focus();
  }
}

function openQuickSearch() {
  if (state.currentView !== 'dashboard') switchView('dashboard');
  const panel = document.getElementById('quick-search-panel');
  const input = document.getElementById('quick-search-input');
  if (!panel) return;
  panel.classList.remove('hidden');
  input?.focus();
}

function closeQuickSearch() {
  const panel = document.getElementById('quick-search-panel');
  const input = document.getElementById('quick-search-input');
  const hadFocus = Boolean(panel && panel.contains(document.activeElement));
  if (panel) panel.classList.add('hidden');
  if (input && input.value) {
    input.value = '';
    state.dashboardSearch = '';
    renderTitlesGrid();
  }
  if (hadFocus) {
    document.getElementById('quick-search-btn')?.focus({ preventScroll: true });
  }
}

function toggleQuickSearch(forceOpen) {
  const panel = document.getElementById('quick-search-panel');
  if (!panel) return;
  const willOpen = forceOpen ?? panel.classList.contains('hidden');
  if (willOpen) openQuickSearch();
  else closeQuickSearch();
}

function bindPullToRefresh() {
  const indicator = document.getElementById('pull-indicator');
  const text = document.getElementById('pull-indicator-text');
  if (!indicator) return;
  let startY = 0;
  let pulling = false;
  let distance = 0;

  const reset = () => {
    pulling = false;
    distance = 0;
    indicator.classList.remove('visible', 'ready', 'refreshing');
    if (text) text.textContent = 'Desliza para actualizar';
  };

  document.addEventListener('touchstart', (event) => {
    if (!isMobileLayout() || state.isScanning || getTopVisibleModal()) return;
    if (window.scrollY > 0 || event.touches.length !== 1) return;
    startY = event.touches[0].clientY;
    pulling = true;
    distance = 0;
  }, { passive: true });

  document.addEventListener('touchmove', (event) => {
    if (!pulling) return;
    if (window.scrollY > 0) {
      reset();
      return;
    }
    distance = event.touches[0].clientY - startY;
    if (distance <= 0) {
      indicator.classList.remove('visible', 'ready');
      return;
    }
    const capped = Math.min(distance, 110);
    const ready = capped >= 72;
    indicator.classList.add('visible');
    indicator.classList.toggle('ready', ready);
    if (text) text.textContent = ready ? 'Suelta para actualizar' : 'Desliza para actualizar';
  }, { passive: true });

  const finish = () => {
    if (!pulling) return;
    const trigger = distance >= 72;
    pulling = false;
    if (trigger) {
      indicator.classList.add('refreshing');
      indicator.classList.remove('ready');
      if (text) text.textContent = 'Actualizando...';
      scrapeAll().finally(() => {
        setTimeout(reset, 600);
      });
    } else {
      reset();
    }
  };

  document.addEventListener('touchend', finish, { passive: true });
  document.addEventListener('touchcancel', reset, { passive: true });
}

// ═══════════════════════════════════════
// Inicialización
// ═══════════════════════════════════════

async function init() {
  readHolderStorage();
  renderHolderUnresolved();
  document.getElementById('holder-history-btn')?.addEventListener('click', runHolderHistory);
  document.getElementById('holder-cancel-btn')?.addEventListener('click', () => state.holderHistoryController?.abort());
  publicationsController = initPublications({
    getTitles: () => state.titles,
    escapeHtml,
    icon,
    onImageMatches: (row, matches, details = {}) => {
      for (const [placa, pages] of matches) {
        if (!state.titles.includes(placa) || state.archivedTitles.has(placa)) continue;
        const result = state.results.get(placa) || {};
        const notifications = Array.isArray(result.notifications) ? [...result.notifications] : [];
        const verified = verifiedNotifications(placa, 0).find((n) => n.Documento_url === row.documentUrl);
        const detail = details?.[placa] || {};
        const detailSummary = cleanSummarySource(detail.summary || '');
        const validSummary = (text) => text && !isPlaceholderSummary(text) && !isLegacyGeneratedSummary(text);
        const realSummary = validSummary(detailSummary) ? detailSummary : (verified?.['Detalle informado'] || '');
        const matchedUrl = detail.matchedDocumentUrl || '';
        const mass = /masiv/i.test(matchedUrl) || /masiv/i.test(detail.autoLabel || '');
        const verifiedPages = parseStoredPages(verified?.['Página del PDF']);
        const detailPages = Array.isArray(detail.pages) ? detail.pages : [];
        const mergePages = (existing) => [...new Set([
          ...parseStoredPages(existing['Página del PDF']), ...pages, ...detailPages, ...verifiedPages
        ].map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
        const detailFields = {
          ...(matchedUrl ? { [mass ? 'Auto Masivo_url' : 'Auto Parme (Directo)_url']: matchedUrl } : {}),
          ...(realSummary ? { 'Resumen (Resuelve)': realSummary } : {}),
          ...(Array.isArray(detail.terms) && detail.terms.length ? { 'Plazos detectados': detail.terms } : {}),
          ...(verified?.['Detalle informado'] ? {
            'Detalle informado': verified['Detalle informado'],
            ...(verified['Fuente del detalle'] ? { 'Fuente del detalle': verified['Fuente del detalle'] } : {})
          } : {})
        };
        const index = notifications.findIndex((n) => n.Documento_url === row.documentUrl);
        if (index >= 0) {
          const merged = mergePages(notifications[index]);
          notifications[index] = {
            ...notifications[index],
            ...detailFields,
            ...(merged.length ? { 'Página del PDF': merged.join(', ') } : {})
          };
        } else {
          const merged = mergePages({});
          notifications.push({
            'Fecha de publicación': row.date,
            'Placa título minero': placa,
            'Tipo notificación': row.type || 'Estado',
            'Número': row.number,
            'Punto atención regional': row.regional,
            Documento_url: row.documentUrl,
            ...(merged.length ? { 'Página del PDF': merged.join(', ') } : {}),
            ...detailFields,
            firstSeenAt: Date.now(),
            isNew: true
          });
        }
        state.results.set(placa, { ...result, notifications, hasNotifications: true });
      }
      persistResults();
      refreshAfterDataChange();
    }
  });
  document.querySelector('[data-open-publications]')?.addEventListener('click', () => switchView('publications'));
  document.getElementById('notification-scan-warning-open')?.addEventListener('click', () => switchView('titles'));
  bindEvents();
  bindPullToRefresh();
  hydrateIcons();
  syncYearFilterUi();
  syncPillButtons();

  const loadingStatus = document.getElementById('loading-status');

  loadingStatus.textContent = 'Cargando títulos mineros...';
  await fetchTitles();
  try {
    state.mineNames = loadMineNames(localStorage.getItem(MINE_NAMES_KEY), state.titles);
  } catch {
    state.mineNames = loadMineNames('', state.titles);
  }
  persistMineNames();

  loadingStatus.textContent = 'Cargando resultados previos...';
  loadPersistedResults();
  migrateAutomaticallyAddedTitles();

  loadingStatus.textContent = 'Preparando interfaz...';
  await new Promise((resolve) => setTimeout(resolve, 400));

  const dateEl = document.getElementById('topbar-date');
  if (dateEl) {
    dateEl.textContent = new Date().toLocaleDateString('es-CO', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  }

  const lastScan = localStorage.getItem('anna_last_scan');
  if (lastScan) {
    const parsed = parseDateValue(lastScan);
    if (parsed) {
      state.lastScanAt = /^\d{4}-\d{2}-\d{2}T/.test(lastScan) ? lastScan : parsed.toISOString();
      updateScanStatusIndicators();
    } else {
      const el = document.getElementById('last-scan');
      if (el) el.innerHTML = `<span>Último escaneo: ${escapeHtml(lastScan)}</span>`;
      const top = document.getElementById('topbar-last-scan');
      if (top) top.innerHTML = `${icon('clock', 'mr-1 inline h-3 w-3 align-[-2px]')} <span>Último escaneo: ${escapeHtml(lastScan)}</span>`;
    }
  } else {
    updateScanStatusIndicators();
  }

  const footerYear = document.getElementById('footer-year');
  if (footerYear) footerYear.textContent = new Date().getFullYear();

  renderTitlesList();
  renderNotifications();
  renderTitlesGrid();
  updateStats();
  renderAttentionPanel();
  renderActiveFilterChips();
  renderScanHistory();
  renderNotificationSettings();

  // Keep relative scan timestamps accurate while the app remains open.
  window.setInterval(() => {
    if (document.visibilityState === 'visible') updateScanStatusIndicators();
  }, 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') updateScanStatusIndicators();
  });

  try {
    const viewParam = new URLSearchParams(window.location.search).get('view');
    if (['dashboard', 'titles', 'notifications', 'publications', 'settings'].includes(viewParam)) {
      switchView(viewParam);
    }
  } catch {
    // URL inválida
  }

  loadingStatus.textContent = '¡Listo!';
  await new Promise((resolve) => setTimeout(resolve, 250));

  document.getElementById('loading-screen').classList.add('fade-out');
  setTimeout(() => {
    document.getElementById('loading-screen').style.display = 'none';
    document.getElementById('main-app').classList.remove('hidden');
  }, 500);

  if (!isMobileLayout()) {
    const collapsed = localStorage.getItem('anna_sidebar_collapsed') === '1';
    setSidebarCollapsed(collapsed);
  }
  void syncHolderCatalog();
}

// ═══════════════════════════════════════
// Importar / exportar títulos
// ═══════════════════════════════════════

async function handleBulkImportFile(file) {
  let content = '';
  try {
    content = await file.text();
  } catch {
    showToast('No se pudo leer el archivo', 'error');
    return;
  }

  let orderedList = null;
  if (/\.txt$/i.test(file.name)) {
    try {
      orderedList = parseOrderedTitleList(content);
    } catch (error) {
      showToast(error.message, 'error');
      return;
    }
    if (orderedList) {
      const applications = orderedList.titles.length - 16;
      const confirmed = await confirmAction({
        title: 'Importar lista ordenada',
        message: `Se importarán ${applications} aplicaciones y los últimos 16 códigos como títulos. Se actualizará el tipo de las placas existentes incluidas en la lista.`,
        confirmText: 'Importar lista',
        tone: 'primary'
      });
      if (!confirmed) return;
    }
  }

  const existingUpper = new Set(state.titles.map((t) => String(t).toUpperCase()));
  const added = [];
  const configs = {};
  const pushTitle = (raw) => {
    const cleaned = String(raw || '').toUpperCase().trim();
    if (!cleaned || !PLACA_REGEX.test(cleaned) || existingUpper.has(cleaned)) return false;
    existingUpper.add(cleaned);
    state.titles.push(cleaned);
    added.push(cleaned);
    return true;
  };

  let parsedJson = orderedList;
  if (!parsedJson) {
    try { parsedJson = JSON.parse(content); } catch { parsedJson = null; }
  }

  if (Array.isArray(parsedJson)) {
    parsedJson.forEach((item) => {
      if (typeof item === 'string') pushTitle(item);
      else if (item && typeof item === 'object') pushTitle(item.placa || item.Placa || item.title || '');
    });
  } else if (parsedJson && parsedJson.version === '2.0' && Array.isArray(parsedJson.titles)) {
    parsedJson.titles.forEach((item) => {
      const cleaned = String(item || '').toUpperCase().trim();
      pushTitle(cleaned);
      if (state.titles.includes(cleaned) && parsedJson.configs && parsedJson.configs[item]) {
        configs[cleaned] = parsedJson.configs[item];
      }
    });
  } else {
    const lines = content.split(/[\r\n]+/).filter((l) => l.trim());
    const changedTypes = lines.map((line) => line.split(/[,;\t]/).map((c) => c.trim()))
      .filter(([code, , type]) => existingUpper.has(code?.toUpperCase()) &&
        ['Título', 'Aplicación'].includes(type) &&
        (state.results.get(code.toUpperCase())?.tipo || 'Título') !== type);
    if (changedTypes.length) {
      const confirmed = await confirmAction({
        title: 'Actualizar clasificación',
        message: `El archivo cambiará el tipo de ${changedTypes.length} placa(s) existente(s). Se conservarán sus notificaciones.`,
        confirmText: 'Importar', tone: 'primary'
      });
      if (!confirmed) return;
    }
    lines.forEach((line) => {
      const columns = line.split(/[,;\t]/).map((c) => c.trim());
      const placaRaw = columns[0];
      if (!placaRaw || /placa/i.test(placaRaw)) return;
      const cleaned = placaRaw.toUpperCase();
      const explicitType = ['Título', 'Aplicación'].includes(columns[2]) ? columns[2] : '';
      if (!pushTitle(cleaned)) {
        if (existingUpper.has(cleaned) && explicitType) configs[cleaned] = { tipo: explicitType, userDefinedTipo: explicitType };
        return;
      }
      const existing = state.results.get(cleaned) || { hasNotifications: false, notifications: [] };
      if (columns[1] && columns[1].length > 2) existing.titular = columns[1].toUpperCase();
      const tipo = columns[2] && columns[2].length > 2
        ? columns[2]
        : (state.currentTitlesTab === 'aplicaciones' ? 'Aplicación' : 'Título');
      existing.tipo = tipo;
      existing.userDefinedTipo = tipo;
      existing.tipoEditadoUsuario = true;
      state.results.set(cleaned, existing);
      if (explicitType) configs[cleaned] = { tipo: explicitType, userDefinedTipo: explicitType };
    });
  }

  let importedNames = 0;
  let importedArchives = 0;
  let importedTypes = 0;
  for (const [placa, conf] of Object.entries(configs)) {
    const tipo = conf?.userDefinedTipo || conf?.tipo;
    if (state.titles.includes(placa) && ['Título', 'Aplicación'].includes(tipo)) {
      const result = state.results.get(placa) || { notifications: [], hasNotifications: false };
      if (result.tipo !== tipo || result.userDefinedTipo !== tipo || !result.tipoEditadoUsuario) importedTypes++;
      result.tipo = tipo;
      result.userDefinedTipo = tipo;
      result.tipoEditadoUsuario = true;
      delete result.tipoPendienteCatalogo;
      state.results.set(placa, result);
    }
    const name = cleanMineName(conf?.nombreMina);
    if (name && !getMineName(placa)) {
      state.mineNames.set(placa, name);
      importedNames++;
    }
    if (conf?.archivado === true && state.titles.includes(placa) && !state.archivedTitles.has(placa)) {
      state.archivedTitles.add(placa);
      importedArchives++;
    }
  }
  if (importedNames) persistMineNames();
  if (importedArchives || importedTypes) persistResults();

  if (added.length === 0) {
    if (importedNames || importedArchives || importedTypes) {
      refreshAfterDataChange();
      showToast('Configuración de títulos importada', 'success');
      return;
    }
    showToast('No se encontraron títulos nuevos válidos', 'info');
    return;
  }

  const defaultTipo = state.currentTitlesTab === 'aplicaciones' ? 'Aplicación' : 'Título';
  added.forEach((placa) => {
    const existing = state.results.get(placa) || { hasNotifications: false, notifications: [] };
    const conf = configs[placa];
    if (conf) {
      if (!existing.tipo) existing.tipo = conf.tipo || defaultTipo;
      if (conf.userDefinedTipo !== undefined) existing.userDefinedTipo = conf.userDefinedTipo;
      if (conf.userDefinedMineral !== undefined) existing.userDefinedMineral = conf.userDefinedMineral;
      if (conf.mineral !== undefined) existing.mineral = conf.mineral;
      if (conf.titular !== undefined) existing.titular = conf.titular;
    }
    if (!existing.tipo) existing.tipo = defaultTipo;
    if (!Array.isArray(existing.notifications)) existing.notifications = [];
    state.results.set(placa, existing);
  });

  await saveTitles(state.titles);
  void syncHolderCatalog();
  persistResults();
  renderTitlesList();
  renderTitlesGrid();
  updateStats();
  setAddTitleError('');
  showToast(`${added.length} título(s) importado(s)`, 'success');
}

function exportTitlesBackup() {
  const exportData = {
    version: '2.0',
    exportedAt: new Date().toISOString(),
    titles: state.titles,
    configs: {}
  };
  state.titles.forEach((placa) => {
    const res = state.results.get(placa) || {};
    exportData.configs[placa] = {
      userDefinedTipo: res.userDefinedTipo,
      userDefinedMineral: res.userDefinedMineral,
      tipo: res.tipo,
      mineral: res.mineral,
      titular: res.titular,
      nombreMina: getMineName(placa),
      archivado: state.archivedTitles.has(placa)
    };
  });
  downloadTextFile('anna_titulos_backup.json', JSON.stringify(exportData, null, 2), 'application/json;charset=utf-8');
  showToast(`Exportados ${state.titles.length} título(s)`, 'success');
}

// ═══════════════════════════════════════
// Mantenimiento
// ═══════════════════════════════════════

function confirmClearResults() {
  confirmAction({
    title: 'Limpiar resultados locales',
    message: 'Se borrarán los resultados de escaneo guardados en este dispositivo (notificaciones, estados resueltos y fechas). Tus títulos se conservan.',
    confirmText: 'Limpiar resultados',
    tone: 'danger',
    iconName: 'trash-2'
  }).then((confirmed) => {
    if (!confirmed) return;
    state.results.clear();
    state.resolvedNotifications.clear();
    persistResults();
    refreshAfterDataChange();
    showToast('Resultados limpiados', 'success');
  });
}

function confirmClearScanHistory() {
  confirmAction({
    title: 'Borrar historial de escaneos',
    message: 'Se eliminará el registro local de los últimos escaneos y sus cambios detectados.',
    confirmText: 'Borrar historial',
    tone: 'danger',
    iconName: 'history'
  }).then((confirmed) => {
    if (!confirmed) return;
    state.scanHistory = [];
    persistScanHistory();
    renderScanHistory();
    showToast('Historial de escaneos borrado', 'success');
  });
}

// ═══════════════════════════════════════
// Inicio
// ═══════════════════════════════════════

function bindCriticalControls() {
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    if (target.closest('#menu-toggle')) {
      event.preventDefault();
      toggleSidebar();
      return;
    }
    if (target.closest('#sidebar-close')) {
      event.preventDefault();
      setSidebarOpen(false);
      return;
    }
    if (target.closest('#sidebar-backdrop')) {
      setSidebarOpen(false);
    }
  });
}

bindCriticalControls();
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

function bindEvents() {
  // Navegación (sidebar y barra inferior móvil)
  document.querySelectorAll('.nav-btn[data-view], .bottom-nav-btn[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  mobileLayoutQuery.addEventListener?.('change', () => {
    setSidebarOpen(false);
    if (!isMobileLayout()) {
      const collapsed = localStorage.getItem('anna_sidebar_collapsed') === '1';
      setSidebarCollapsed(collapsed);
    }
  });

  // Escaneo
  document.getElementById('scan-all-btn')?.addEventListener('click', () => { scrapeAll(); });
  document.getElementById('refresh-btn')?.addEventListener('click', () => { scrapeAll(); });
  document.getElementById('bottom-scan-btn')?.addEventListener('click', () => { scrapeAll(); });
  document.getElementById('progress-cancel')?.addEventListener('click', cancelScan);

  // Búsqueda rápida del dashboard
  document.getElementById('quick-search-btn')?.addEventListener('click', () => toggleQuickSearch());
  document.getElementById('quick-search-close')?.addEventListener('click', closeQuickSearch);
  document.getElementById('quick-search-input')?.addEventListener('input', (e) => {
    state.dashboardSearch = e.target.value || '';
    renderTitlesGrid();
  });

  // Filtros del dashboard
  document.querySelectorAll('.dash-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const type = btn.dataset.filterType;
      const value = btn.dataset.value || '';
      if (type === 'mineral') state.dashboardMineral = value;
      else if (type === 'etapa') state.dashboardEtapa = value;
      else if (type === 'year') {
        setYearFilter(value);
        return;
      }
      refreshDashboard();
    });
  });

  document.getElementById('filter-notif-year')?.addEventListener('change', (e) => {
    setYearFilter(e.target.value);
  });
  document.getElementById('filter-notif-month')?.addEventListener('change', (e) => {
    state.notifMonthFilter = e.target.value;
    syncYearFilterUi();
    refreshDashboard({ notifications: true });
    renderActiveFilterChips();
    if (state.modalPlaca && isOverlayVisible(document.getElementById('detail-modal'))) {
      renderTitleDetail(state.modalPlaca, { preserveScroll: true });
    }
  });

  document.querySelectorAll('.pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      state.currentFilter = pill.dataset.filter || 'all';
      refreshDashboard();
    });
  });

  document.getElementById('attention-content')?.addEventListener('click', (e) => {
    const item = e.target instanceof Element ? e.target.closest('[data-attention-placa]') : null;
    if (!item) return;
    showTitleDetail(item.dataset.attentionPlaca);
  });

  document.getElementById('attention-view-all')?.addEventListener('click', () => {
    state.currentFilter = 'alerts';
    refreshDashboard();
    document.getElementById('titles-grid')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  document.getElementById('active-filters')?.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('[data-clear-chip]') : null;
    if (!btn) return;
    const type = btn.dataset.clearChip;
    if (type === 'all') clearDashboardFilters();
    else clearDashboardFilter(type);
  });

  // Gestión de títulos
  document.getElementById('show-archived-titles')?.addEventListener('change', (e) => {
    state.showArchivedTitles = e.target.checked;
    renderTitlesList();
  });
  document.getElementById('title-actions-cancel')?.addEventListener('click', closeTitleActions);
  document.getElementById('title-actions-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeTitleActions();
  });
  document.getElementById('title-actions-archive')?.addEventListener('click', () => {
    const placa = actionTitle;
    closeTitleActions();
    if (placa) toggleTitleArchive(placa);
  });
  document.getElementById('title-actions-delete')?.addEventListener('click', () => {
    const placa = actionTitle;
    closeTitleActions();
    if (placa) confirmRemoveTitle(placa);
  });
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.currentTitlesTab = btn.dataset.tab || 'titulos';
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderTitlesList();
    });
  });

  document.querySelectorAll('.subtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.currentMineralFilter = btn.dataset.mineral || 'todos';
      document.querySelectorAll('.subtab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderTitlesList();
      renderTitlesGrid();
    });
  });

  document.getElementById('add-title-btn')?.addEventListener('click', submitNewTitles);
  const addTitleInput = document.getElementById('add-title-input');
  addTitleInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitNewTitles();
    }
  });
  addTitleInput?.addEventListener('input', () => setAddTitleError(''));

  const bulkBtn = document.getElementById('bulk-import-btn');
  const bulkFile = document.getElementById('bulk-import-file');
  if (bulkBtn && bulkFile) {
    bulkBtn.addEventListener('click', () => bulkFile.click());
    bulkFile.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) await handleBulkImportFile(file);
      bulkFile.value = '';
    });
  }
  document.getElementById('bulk-export-btn')?.addEventListener('click', exportTitlesBackup);

  // Modal de detalle con pestañas
  document.getElementById('modal-close')?.addEventListener('click', closeTitleDetail);
  document.getElementById('detail-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeTitleDetail();
  });
  document.querySelectorAll('.modal-tab').forEach((btn) => {
    btn.addEventListener('click', () => setModalTab(btn.dataset.modalTab));
    btn.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const tabs = Array.from(document.querySelectorAll('.modal-tab'));
      let idx = tabs.indexOf(btn);
      if (e.key === 'ArrowLeft') idx = (idx - 1 + tabs.length) % tabs.length;
      else if (e.key === 'ArrowRight') idx = (idx + 1) % tabs.length;
      else if (e.key === 'Home') idx = 0;
      else idx = tabs.length - 1;
      const next = tabs[idx];
      setModalTab(next.dataset.modalTab);
      next.focus();
    });
  });

  // Confirmaciones
  document.getElementById('mine-name-form')?.addEventListener('submit', saveMineName);
  document.getElementById('mine-name-cancel')?.addEventListener('click', closeMineNameEditor);
  document.getElementById('mine-name-modal')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeMineNameEditor();
  });
  document.getElementById('confirm-ok')?.addEventListener('click', () => settleConfirm(true));
  document.getElementById('confirm-cancel')?.addEventListener('click', () => settleConfirm(false));
  document.getElementById('confirm-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) settleConfirm(false);
  });

  // Guía rápida
  ['help-btn', 'sidebar-help-btn', 'open-help-btn'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', openHelpModal);
  });
  document.getElementById('help-modal-close')?.addEventListener('click', closeHelpModal);
  document.getElementById('help-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeHelpModal();
  });

  // Notificaciones
  document.getElementById('notif-search-input')?.addEventListener('input', (e) => {
    state.notifSearch = e.target.value || '';
    renderNotifications();
  });
  document.querySelectorAll('.notif-quick-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.notifQuickFilter = btn.dataset.quickFilter || 'all';
      renderNotifications();
    });
  });
  document.getElementById('clear-notif-filters')?.addEventListener('click', clearNotificationFilters);
  document.getElementById('mark-visible-resolved-btn')?.addEventListener('click', markVisibleNotificationsResolved);
  document.getElementById('export-notifications-csv')?.addEventListener('click', exportNotificationsCSV);
  document.getElementById('export-notifications-pdf')?.addEventListener('click', exportNotificationsPDF);

  // Configuración
  document.getElementById('pwa-notify-btn')?.addEventListener('click', toggleNotificationPreference);
  document.getElementById('pwa-notify-test-btn')?.addEventListener('click', sendTestNotification);
  document.getElementById('clear-cache-btn')?.addEventListener('click', clearCache);
  document.getElementById('clear-results-btn')?.addEventListener('click', confirmClearResults);
  document.getElementById('clear-scan-history-btn')?.addEventListener('click', confirmClearScanHistory);

  // Teclado global
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      const installModal = document.getElementById('install-modal');
      if (isOverlayVisible(installModal)) return;
      if (closeTopModal()) {
        event.preventDefault();
        return;
      }
      const sidebar = document.getElementById('sidebar');
      if (isMobileLayout() && sidebar?.classList.contains('open')) {
        setSidebarOpen(false);
        event.preventDefault();
        return;
      }
      const panel = document.getElementById('quick-search-panel');
      if (panel && !panel.classList.contains('hidden')) {
        closeQuickSearch();
        event.preventDefault();
      }
      return;
    }
    if (event.key === 'Tab') {
      trapFocus(event);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      toggleQuickSearch();
    }
  });
}

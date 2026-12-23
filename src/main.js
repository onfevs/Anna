/**
 * ANNA - Monitor de Títulos Mineros ANM
 * Frontend Application
 */

import { diccionario } from './diccionario.js';
import { initPwa, syncBodyScrollLock } from './pwa.js';

const API_BASE = '/api';
const ANM_NOTIFICATIONS_URL = 'https://www.anm.gov.co/notificaciones-por-avisos';
const MOBILE_QUERY = '(max-width: 767px)';

// ═══════════════════════════════════════
// State
// ═══════════════════════════════════════

const state = {
  titles: [],
  results: new Map(), // placa -> scrape result
  currentView: 'dashboard',
  currentFilter: 'all',
  currentTitlesTab: 'titulos',
  currentMineralFilter: 'todos',
  notifYearFilter: '',
  isScanning: false,
  scanProgress: { current: 0, total: 0 },
  abortController: null,
  resolvedNotifications: new Set(),
  pinnedTitles: new Set()
};

// Inicializa PWA (instalación, service worker) antes de que el navegador
// dispare beforeinstallprompt.
initPwa();

// Load persisted results from localStorage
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
  } catch (e) {
    console.error('Error persisting results:', e);
  }
}

function getNotificationId(notif) {
  // Create a unique ID for a notification based on its date and number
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
function getFilteredNotifications(result, placa, year = state.notifYearFilter) {
  const list = Array.isArray(result?.notifications) ? result.notifications : [];
  if (!year) return list;
  const fallback = result?.scrapedAt || '';
  return list.filter((notif) => notificationMatchesYear(notif, year, fallback));
}

function toggleResolveNotification(id) {
  if (state.resolvedNotifications.has(id)) {
    state.resolvedNotifications.delete(id);
  } else {
    state.resolvedNotifications.add(id);
  }
  persistResults();
  renderTitlesGrid();
  updateStats();
  renderNotifications();
}

// ═══════════════════════════════════════
// API Calls
// ═══════════════════════════════════════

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
    // Use defaults from localStorage or hardcoded
    state.titles = loadDefaultTitles();
    return state.titles;
  }

  // El backend puede ser efímero (p. ej. serverless); localStorage conserva
  // los títulos editados por el usuario y se sincroniza de vuelta al servidor.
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

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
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
  localStorage.setItem('anna_titles', JSON.stringify(titles));
}

async function scrapeTitle(placa) {
  try {
    // Cache buster to ensure fresh data
    const res = await fetch(`${API_BASE}/scrape/${encodeURIComponent(placa)}?_t=${Date.now()}`);
    if (!res.ok) {
      throw new Error(`Backend off line o error del servidor (${res.status})`);
    }
    
    // Check if response has content before parsing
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

    
    // Merge existing user config and handle 'NEW' badge tracking
    const existing = state.results.get(placa) || {};
    
    // Preserve manual 'tipo' overrides and fallback to existing
    data.tipo = existing.userDefinedTipo || data.tipo || existing.tipo || 'Título';
    data.userDefinedTipo = existing.userDefinedTipo;
    
    // Preserve manual 'mineral' overrides and fallback to existing
    if (existing.userDefinedMineral) {
      data.mineral = existing.userDefinedMineral;
      data.userDefinedMineral = existing.userDefinedMineral;
    } else {
      data.mineral = data.mineral || existing.mineral || '';
    }
    
    // Fallback for other important fields in case of incomplete scrape
    data.titular = data.titular || existing.titular || '';
    data.etapa = data.etapa || existing.etapa || '';
    data.municipio = data.municipio || existing.municipio || '';
    
    // Always update the scrape timestamp to right now
    data.scrapedAt = new Date().toISOString();
    
    const oldNotifs = existing.notifications || [];
    const oldIds = new Set(oldNotifs.map(n => getNotificationId({ ...n, placa })));
    
    if (data.notifications) {
      data.notifications.forEach(n => {
        const id = getNotificationId({ ...n, placa });
        
        let diffDays = 0;
        const dateStr = n['Fecha de publicación'] || n['Fecha'] || '';
        if (dateStr) {
           const pubDate = new Date(dateStr);
           if (!isNaN(pubDate)) {
               diffDays = (new Date() - pubDate) / (1000 * 60 * 60 * 24);
           }
        }
        const isRecentPublication = diffDays <= 45; // Solo es "NEW" si tiene menos de 45 días de publicado
        
        if (!oldIds.has(id)) {
           n.firstSeenAt = Date.now();
           n.isNew = isRecentPublication;
        } else {
           const oldN = oldNotifs.find(on => getNotificationId({ ...on, placa }) === id);
           if (oldN && oldN.firstSeenAt) {
               n.firstSeenAt = oldN.firstSeenAt;
               n.isNew = isRecentPublication && ((Date.now() - oldN.firstSeenAt) < 30 * 60 * 1000);
           }
        }
      });
    }

    state.results.set(placa, data);
    persistResults();
    return data;
  } catch (error) {
    console.error(`Error scraping ${placa}:`, error);
    const existing = state.results.get(placa) || {};
    const errorResult = {
      ...existing, // Preserve all existing state (notifications, user overrides, etc)
      placa,
      error: error.message,
      scrapedAt: new Date().toISOString()
    };
    state.results.set(placa, errorResult);
    persistResults();
    return errorResult;
  }
}

async function scrapeAll() {
  if (state.isScanning) return;
  
  state.isScanning = true;
  state.scanProgress = { current: 0, total: state.titles.length };
  
  showProgress();
  updateScanButton(true);
  
  const total = state.titles.length;
  let nextIndex = 0;
  let completed = 0;
  const concurrency = Math.min(4, Math.max(1, total));
  
  const worker = async () => {
    while (state.isScanning) {
      const idx = nextIndex++;
      if (idx >= total) return;
      
      const title = state.titles[idx];
      updateProgressUI(title);
      
      await scrapeTitle(title);
      completed++;
      state.scanProgress.current = completed;
      
      if (!state.isScanning) return;
      updateProgressUI(title);
      renderTitlesGrid();
      updateStats();
    }
  };
  
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  
  state.scanProgress.current = completed;
  state.isScanning = false;
  hideProgress();
  updateScanButton(false);
  updateLastScan();
  renderNotifications();
  updateStats();
  
  const alertCount = getAlertCount();
  if (alertCount > 0) {
    showToast(`⚠️ Se encontraron ${alertCount} títulos con notificaciones`, 'error');
  } else {
    showToast('✅ Escaneo completo. Sin notificaciones nuevas.', 'success');
  }
}

function cancelScan() {
  state.isScanning = false;
  hideProgress();
  updateScanButton(false);
  showToast('Escaneo cancelado', 'info');
}

async function clearCache() {
  try {
    await fetch(`${API_BASE}/clear-cache`, { method: 'POST' });
    showToast('Caché limpiado', 'success');
  } catch (e) {
    console.error('Error clearing cache:', e);
  }
}

// ═══════════════════════════════════════
// Helpers
// ═══════════════════════════════════════

function getUnresolvedCount(result, placa) {
  if (!result || !result.hasNotifications) return 0;
  const notifications = getFilteredNotifications(result, placa);
  return notifications.filter((n) => !state.resolvedNotifications.has(getNotificationId({ ...n, placa }))).length;
}

function getAlertCount() {
  let count = 0;
  state.results.forEach((result, placa) => {
    if (getUnresolvedCount(result, placa) > 0) count++;
  });
  return count;
}

function getTotalUnresolvedNotificationsCount() {
  let count = 0;
  state.results.forEach((result, placa) => {
    count += getUnresolvedCount(result, placa);
  });
  return count;
}

function getCleanCount() {
  let count = 0;
  state.results.forEach((result, placa) => {
    if (!result || result.error) return;
    if (state.notifYearFilter && getFilteredNotifications(result, placa).length === 0) return;
    if (getUnresolvedCount(result, placa) === 0) count++;
  });
  return count;
}

function getPendingCount() {
  let scanned = 0;
  state.results.forEach(() => scanned++);
  return state.titles.length - scanned;
}

function getResolvedPercentage() {
  let totalNotifs = 0;
  let resolvedNotifs = 0;
  state.results.forEach((result, placa) => {
    if (result && result.notifications) {
      const notifications = getFilteredNotifications(result, placa);
      totalNotifs += notifications.length;
      notifications.forEach(n => {
        if (state.resolvedNotifications.has(getNotificationId({ ...n, placa }))) {
          resolvedNotifs++;
        }
      });
    }
  });
  if (totalNotifs === 0) return 0;
  return Math.round((resolvedNotifs / totalNotifs) * 100);
}

function formatDate(dateStr) {
  if (!dateStr) return '—';
  const date = new Date(dateStr);
  return date.toLocaleString('es-CO', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function timeAgo(dateStr) {
  if (!dateStr) return '';
  const now = new Date();
  let date = new Date(dateStr);
  if (isNaN(date.getTime()) && !isNaN(Number(dateStr))) {
    date = new Date(Number(dateStr));
  }
  const diff = now - date;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Ahora';
  if (mins < 60) return `Hace ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Hace ${hours}h`;
  const days = Math.floor(hours / 24);
  return `Hace ${days}d`;
}

// ═══════════════════════════════════════
// Toast Notifications
// ═══════════════════════════════════════

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  document.body.appendChild(toast);
  
  setTimeout(() => {
    toast.remove();
  }, 3000);
}

// ═══════════════════════════════════════
// UI Rendering
// ═══════════════════════════════════════

function updateStats() {
  document.getElementById('stat-total-value').textContent = state.titles.length;
  document.getElementById('stat-alerts-value').textContent = getAlertCount();
  document.getElementById('stat-clean-value').textContent = getCleanCount();
  document.getElementById('stat-pending-value').textContent = getPendingCount();
  
  const resolvedStatValue = document.getElementById('stat-resolved-value');
  if (resolvedStatValue) {
    resolvedStatValue.textContent = getResolvedPercentage() + '%';
  }
  
  const totalNotifs = getTotalUnresolvedNotificationsCount();
  const badge = document.getElementById('notification-count');
  if (badge) {
    badge.textContent = totalNotifs;
    badge.classList.toggle('hidden', totalNotifs === 0);
  }
}

function renderTitlesGrid() {
  const grid = document.getElementById('titles-grid');
  const filter = state.currentFilter;
  const searchTerm = document.getElementById('quick-search-input')?.value?.toLowerCase() || '';
  
  const filterEtapa = document.querySelector('.dash-btn[data-filter-type="etapa"].active')?.dataset.value || '';
  const dashboardMineral = document.querySelector('.dash-btn[data-filter-type="mineral"].active')?.dataset.value || '';
  const dashboardYear = state.notifYearFilter;
  
  let filteredTitles = [...state.titles];
  
  // Apply advanced search and dropdown filters
  filteredTitles = filteredTitles.filter(t => {
    const r = state.results.get(t) || {};
    
    // Dropdown filters
    if (filterEtapa && (r.etapa || '') !== filterEtapa) return false;
    
    // Text search
    if (searchTerm) {
      if (t.toLowerCase().includes(searchTerm)) return true;
      const searchStr = `${r.titular || ''} ${r.tipo || ''} ${r.mineral || ''} ${r.area || ''} ${r.etapa || ''} ${r.departamento || ''} ${r.municipio || ''} ${r.clasificacion || ''}`.toLowerCase();
      if (!searchStr.includes(searchTerm)) return false;
    }
    
    // Mineral filter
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
    
    // Year filter (Dashboard)
    if (dashboardYear) {
      if (!r.notifications || r.notifications.length === 0) return false;
      const hasNotificationInYear = r.notifications.some(n =>
        notificationMatchesYear(n, dashboardYear, r.scrapedAt)
      );
      if (!hasNotificationInYear) return false;
    }
    
    return true;
  });
  
  // Sort: Pinned first, then by most recent unresolved notification, then alphanumeric
  filteredTitles.sort((a, b) => {
    // 1. Pinned
    const pinA = state.pinnedTitles.has(a) ? 1 : 0;
    const pinB = state.pinnedTitles.has(b) ? 1 : 0;
    if (pinA !== pinB) return pinB - pinA;
    
    // 2. Most recent unresolved notification date
    const resultA = state.results.get(a);
    const resultB = state.results.get(b);
    
    let dateA = 0;
    if (resultA && resultA.notifications) {
      const unresolvedA = getFilteredNotifications(resultA, a)
        .filter(n => !state.resolvedNotifications.has(getNotificationId({ ...n, placa: a })));
      if (unresolvedA.length > 0) {
        dateA = Math.max(...unresolvedA.map(n => {
          const d = new Date(n['Fecha de publicación'] || n['Fecha'] || resultA.scrapedAt || 0);
          return isNaN(d) ? 0 : d.getTime();
        }));
      }
    }
    
    let dateB = 0;
    if (resultB && resultB.notifications) {
      const unresolvedB = getFilteredNotifications(resultB, b)
        .filter(n => !state.resolvedNotifications.has(getNotificationId({ ...n, placa: b })));
      if (unresolvedB.length > 0) {
        dateB = Math.max(...unresolvedB.map(n => {
          const d = new Date(n['Fecha de publicación'] || n['Fecha'] || resultB.scrapedAt || 0);
          return isNaN(d) ? 0 : d.getTime();
        }));
      }
    }
    
    if (dateA !== dateB) return dateB - dateA; // Newest first
    
    // 3. Alphanumeric fallback
    return a.localeCompare(b);
  });
  
  // Apply status filter
  if (filter !== 'all') {
    filteredTitles = filteredTitles.filter(title => {
      const result = state.results.get(title);
      if (filter === 'alerts') return result?.hasNotifications && getUnresolvedCount(result, title) > 0;
      if (filter === 'clean') return result && !result.error && getUnresolvedCount(result, title) === 0;
      if (filter === 'pending') return !result;
      if (filter === 'resolved') {
        if (!result || !result.hasNotifications || !result.notifications) return false;
        return result.notifications.some(n => state.resolvedNotifications.has(getNotificationId({ ...n, placa: title })));
      }
      return true;
    });
  }
  
  grid.innerHTML = filteredTitles.map(title => {
    const result = state.results.get(title);
    return renderTitleCard(title, result);
  }).join('');
  
  // Attach click events
  grid.querySelectorAll('.title-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.card-action-btn')) return;
      const placa = card.dataset.placa;
      showTitleDetail(placa);
    });
  });
  
  grid.querySelectorAll('.card-scan-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const placa = btn.dataset.placa;
      btn.disabled = true;
      btn.closest('.title-card')?.classList.add('scanning');
      await scrapeTitle(placa);
      renderTitlesGrid();
      updateStats();
      renderNotifications();
    });
  });
  
  grid.querySelectorAll('.pin-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const placa = btn.dataset.placa;
      if (state.pinnedTitles.has(placa)) {
        state.pinnedTitles.delete(placa);
      } else {
        state.pinnedTitles.add(placa);
      }
      persistResults();
      renderTitlesGrid();
    });
  });
  
  grid.querySelectorAll('.card-anm-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const placa = btn.dataset.placa;
      window.open(`${ANM_NOTIFICATIONS_URL}?field_placa_value=${encodeURIComponent(placa)}`, '_blank', 'noopener,noreferrer');
    });
  });
}

function renderTitleCard(placa, result) {
  let statusClass = 'status-pending';
  let statusText = 'Sin escanear';
  let cardClass = '';
  let bodyContent = '<span class="text-slate-500">Pendiente de escaneo</span>';
  let showNewBadge = false;

  if (result) {
    if (result.error) {
      statusClass = 'status-error';
      statusText = 'Error';
      bodyContent = `<span class="break-words text-slate-400">Error: ${escapeHtml(result.error)}</span>`;
    } else {
      const unresolvedCount = getUnresolvedCount(result, placa);
      const visibleNotifications = getFilteredNotifications(result, placa);
      const totalCount = visibleNotifications.length;

      if (unresolvedCount > 0) {
        statusClass = 'status-alert';
        statusText = `${unresolvedCount} Alerta(s)`;
        cardClass = 'has-alerts';
        showNewBadge = Boolean(visibleNotifications.some(n => n.isNew));

        bodyContent = `<span class="font-semibold text-red-300">⚠️ ${unresolvedCount} requerimiento(s) pendiente(s)</span>`;
        if (totalCount > unresolvedCount) {
          bodyContent += `<br><span class="text-[11px] text-slate-500">(+${totalCount - unresolvedCount} resuelto(s))</span>`;
        }
      } else {
        statusClass = 'status-clean';
        statusText = 'Sin novedad';
        cardClass = 'clean';
        if (totalCount > 0) {
          bodyContent = `<span class="font-medium text-emerald-300">✅ Todos los ${totalCount} requerimientos resueltos</span>`;
        } else {
          bodyContent = '<span class="font-medium text-emerald-300">✅ Sin notificaciones pendientes</span>';
        }
      }
    }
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

  return `
    <article class="title-card ${cardClass} ${mineralClass}" data-placa="${placaSafe}">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="title-card-placa">${placaSafe}</span>
            <span class="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-300">${escapeHtml(tipo)}</span>
            ${etapa ? `<span class="rounded-md bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-slate-400">⚙️ ${escapeHtml(etapa)}</span>` : ''}
            ${municipio ? `<span class="rounded-md bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-slate-400">📍 ${escapeHtml(municipio)}</span>` : ''}
          </div>
          ${titular ? `<p class="mt-1.5 truncate text-xs text-slate-400" title="${escapeHtml(titular)}">${escapeHtml(titular)}</p>` : ''}
        </div>
        <div class="flex shrink-0 flex-col items-end gap-1.5">
          <button class="pin-btn inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-base leading-none transition hover:bg-white/5 sm:h-7 sm:w-7 ${isPinned ? 'opacity-100' : 'opacity-40 hover:opacity-80'}" data-placa="${placaSafe}" type="button" title="${isPinned ? 'Desfijar' : 'Fijar al inicio'}" aria-label="${isPinned ? 'Desfijar' : 'Fijar al inicio'}" aria-pressed="${isPinned}">📌</button>
          <span class="status-badge ${statusClass}">${statusText}${showNewBadge ? ' <span class="new-badge">NEW</span>' : ''}</span>
        </div>
      </div>
      <div class="mt-3 flex-1 break-words text-xs leading-relaxed text-slate-400">${bodyContent}</div>
      <div class="mt-3 flex items-center justify-between gap-2 border-t border-line pt-3">
        <span class="text-[11px] text-slate-500">${result ? timeAgo(result.scrapedAt) : ''}</span>
        <div class="flex items-center gap-1.5">
          <button class="card-action-btn card-scan-btn" data-placa="${placaSafe}" type="button" title="Escanear" aria-label="Escanear ${placaSafe}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
          <button class="card-action-btn card-anm-btn" data-placa="${placaSafe}" type="button" title="Ver en ANM" aria-label="Ver ${placaSafe} en ANM">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          </button>
        </div>
      </div>
    </article>
  `;
}

function renderTitlesList() {
  const list = document.getElementById('titles-list');
  
  let titulosCount = 0;
  let aplicacionesCount = 0;
  
  // Filter by active tab and count
  let filteredList = state.titles.filter(title => {
    const result = state.results.get(title);
    const tipo = (result?.tipo || 'Título').toLowerCase();
    
    if (tipo === 'aplicación') aplicacionesCount++;
    else titulosCount++;
    
    if (state.currentTitlesTab === 'titulos') return tipo !== 'aplicación';
    if (state.currentTitlesTab === 'aplicaciones') return tipo === 'aplicación';
    return true;
  });
  
  // Count minerals
  let todosCount = filteredList.length;
  let oroCount = 0;
  let esmCount = 0;
  let otrCount = 0;
  
  filteredList.forEach(title => {
    const result = state.results.get(title) || {};
    const min = (result.mineral || '').toLowerCase();
    if (min.includes('oro')) oroCount++;
    else if (min.includes('esmeralda')) esmCount++;
    else otrCount++;
  });
  
  const ctTodos = document.getElementById('count-todos');
  const ctOro = document.getElementById('count-oro');
  const ctEsm = document.getElementById('count-esm');
  const ctOtr = document.getElementById('count-otr');
  if (ctTodos) ctTodos.textContent = todosCount;
  if (ctOro) ctOro.textContent = oroCount;
  if (ctEsm) ctEsm.textContent = esmCount;
  if (ctOtr) ctOtr.textContent = otrCount;
  
  if (state.currentMineralFilter && state.currentMineralFilter !== 'todos') {
    filteredList = filteredList.filter(title => {
      const result = state.results.get(title) || {};
      const min = (result.mineral || '').toLowerCase();
      if (state.currentMineralFilter === 'oro') return min.includes('oro');
      if (state.currentMineralFilter === 'esmeralda') return min.includes('esmeralda');
      return !min.includes('oro') && !min.includes('esmeralda');
    });
  }
  
  // Update counters
  const tCount = document.getElementById('count-titulos');
  if (tCount) tCount.textContent = titulosCount;
  const aCount = document.getElementById('count-aplicaciones');
  if (aCount) aCount.textContent = aplicacionesCount;
  
  if (filteredList.length === 0) {
    list.innerHTML = `<p class="rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-slate-500">No hay ${state.currentTitlesTab === 'titulos' ? 'títulos' : 'aplicaciones'} para mostrar.</p>`;
    return;
  }
  
  list.innerHTML = filteredList.map(title => {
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
          <button class="toggle-tipo-btn" data-placa="${titleSafe}" data-tipo="${tipoSafe}" type="button" title="Cambiar a ${tipo.toLowerCase() === 'aplicación' ? 'Título' : 'Aplicación'}">
            ${tipoSafe} 🔄
          </button>
        </div>
        ${titular ? `<p class="mt-1 truncate text-xs text-slate-400" title="${titularSafe}">${titularSafe}</p>` : ''}
      </div>
      <div class="flex flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">
        <div class="flex flex-wrap items-center gap-1">
          <span class="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Grupo:</span>
          <button class="assign-min-btn inline-flex min-h-9 cursor-pointer items-center justify-center rounded-lg border px-2.5 text-[11px] font-semibold transition sm:min-h-0 sm:rounded-md sm:px-1.5 sm:py-0.5 sm:text-[10px] ${isOro ? 'border-amber-400 bg-amber-400 text-black' : 'border-amber-400/50 bg-transparent text-amber-300 hover:bg-amber-400/10'}" data-placa="${titleSafe}" data-mineral="oro" type="button" title="Asignar a Oro">Oro</button>
          <button class="assign-min-btn inline-flex min-h-9 cursor-pointer items-center justify-center rounded-lg border px-2.5 text-[11px] font-semibold transition sm:min-h-0 sm:rounded-md sm:px-1.5 sm:py-0.5 sm:text-[10px] ${isEsmeralda ? 'border-emerald-400 bg-emerald-400 text-black' : 'border-emerald-400/50 bg-transparent text-emerald-300 hover:bg-emerald-400/10'}" data-placa="${titleSafe}" data-mineral="esmeralda" type="button" title="Asignar a Esmeraldas">Esm</button>
          <button class="assign-min-btn inline-flex min-h-9 cursor-pointer items-center justify-center rounded-lg border px-2.5 text-[11px] font-semibold transition sm:min-h-0 sm:rounded-md sm:px-1.5 sm:py-0.5 sm:text-[10px] ${isOtros ? 'border-slate-300 bg-slate-300 text-black' : 'border-slate-500/50 bg-transparent text-slate-400 hover:bg-white/5'}" data-placa="${titleSafe}" data-mineral="otros" type="button" title="Asignar a Otros">Otr</button>
        </div>
        <div class="ml-auto flex items-center gap-1.5 sm:ml-0">
          <button class="card-action-btn card-scan-btn" data-placa="${titleSafe}" type="button" title="Escanear" aria-label="Escanear ${titleSafe}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
          <button class="delete-btn" data-placa="${titleSafe}" type="button" title="Eliminar" aria-label="Eliminar ${titleSafe}">✕</button>
        </div>
      </div>
    </div>
    `;
  }).join('');
  
  // Attach events
  list.querySelectorAll('.delete-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const placa = btn.dataset.placa;
      removeTitle(placa);
    });
  });
  
  list.querySelectorAll('.card-scan-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const placa = btn.dataset.placa;
      btn.disabled = true;
      showToast(`Escaneando ${placa}...`, 'info');
      await scrapeTitle(placa);
      renderTitlesGrid();
      updateStats();
      renderNotifications();
      renderTitlesList();
      showToast(`${placa} escaneado`, 'success');
    });
  });

  list.querySelectorAll('.assign-min-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const placa = btn.dataset.placa;
      const newMineral = btn.dataset.mineral;
      const res = state.results.get(placa) || { hasNotifications: false, notifications: [] };
      res.mineral = newMineral === 'otros' ? 'otros_minerales' : newMineral;
      res.userDefinedMineral = res.mineral;
      state.results.set(placa, res);
      
      // Save changes locally
      persistResults();
      
      // Update UI
      renderTitlesList();
      renderTitlesGrid();
      
      showToast(`${placa} reasignado a ${newMineral}`, 'success');
    });
  });

  list.querySelectorAll('.toggle-tipo-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const placa = btn.dataset.placa;
      const res = state.results.get(placa) || { hasNotifications: false, notifications: [] };
      const isApp = (res.tipo || '').toLowerCase() === 'aplicación';
      res.tipo = isApp ? 'Título' : 'Aplicación';
      res.userDefinedTipo = res.tipo;
      state.results.set(placa, res);
      
      // Save changes locally
      persistResults();
      
      // Update UI
      renderTitlesList();
      renderTitlesGrid();
      
      showToast(`${placa} cambiado a ${res.tipo}`, 'success');
    });
  });
}

function renderNotifications() {
  const list = document.getElementById('notifications-list');
  const notifications = [];
  
  state.results.forEach((result, placa) => {
    if (result.hasNotifications && result.notifications) {
      getFilteredNotifications(result, placa).forEach(notif => {
        notifications.push({ placa, ...notif, scrapedAt: result.scrapedAt });
      });
    }
  });
  
  notifications.sort((a, b) => {
    const idA = getNotificationId(a);
    const idB = getNotificationId(b);
    const resA = state.resolvedNotifications.has(idA) ? 1 : 0;
    const resB = state.resolvedNotifications.has(idB) ? 1 : 0;
    
    if (resA !== resB) return resA - resB; // Pendientes (0) antes que Resueltos (1)
    
    const dateA = new Date(a['Fecha de publicación'] || a['Fecha'] || a.scrapedAt || 0);
    const dateB = new Date(b['Fecha de publicación'] || b['Fecha'] || b.scrapedAt || 0);
    return dateB - dateA;
  });
  
  const finalNotifications = notifications;
  
  if (finalNotifications.length === 0) {
    const emptyMessage = state.notifYearFilter
      ? `No hay notificaciones del año ${escapeHtml(state.notifYearFilter)}.`
      : 'No hay notificaciones detectadas. Escanea tus títulos para verificar.';
    list.innerHTML = `
      <div class="rounded-2xl border border-dashed border-line px-4 py-12 text-center text-slate-500">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="mx-auto mb-3 h-12 w-12 opacity-30" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
        <p class="text-sm">${emptyMessage}</p>
      </div>
    `;
    return;
  }
  list.innerHTML = finalNotifications.map((notif) => {
    const content = notif.content || Object.entries(notif)
      .filter(([k]) => !k.includes('_url') && !k.includes('_link') && k !== 'placa' && k !== 'scrapedAt' && k !== 'links' && k !== 'Resumen (Resuelve)' && k !== 'isNew' && k !== 'firstSeenAt')
      .map(([k, v]) => `<strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}`)
      .join('<br>');
    
    const links = [];
    const linkLabels = {
      Documento_url: 'Documento (PDF)',
      'Auto Parme (Directo)_url': 'Auto Parme (PDF)',
      Auto_Masivo_url: 'Auto masivo (PDF)',
      'Auto Masivo_url': 'Auto masivo (PDF)'
    };
    // Collect all URLs from the notification
    Object.entries(notif).forEach(([k, v]) => {
      if ((k.includes('_url') || k.includes('_link')) && v) {
        links.push({
          text: k.replace('_url', '').replace('_link', ''),
          label: linkLabels[k] || k.replace('_url', '').replace('_link', ''),
          url: v
        });
      }
    });
    if (notif.links) {
      notif.links.forEach(l => links.push(l));
    }
    
    // Generate a summary/recommendation
    const summaryData = generateSummary(notif);
    const summary = summaryData.html;
    let summaryClass = 'border-orange-500 bg-amber-400/10';
    if (summaryData.type === 'info') summaryClass = 'border-blue-500 bg-blue-500/10';
    if (summaryData.type === 'urgent') summaryClass = 'border-red-500 bg-red-500/10';
    
    const notifId = getNotificationId(notif);
    const isResolved = state.resolvedNotifications.has(notifId);
    const placaSafe = escapeHtml(notif.placa);
    
    return `
      <article class="notification-item ${isResolved ? 'resolved-notif' : ''}">
        <div class="flex flex-wrap items-center justify-between gap-2 ${isResolved ? 'line-through' : ''}">
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <span class="notification-placa">${placaSafe}</span>
            ${notif.isNew && !isResolved ? `<span class="inline-flex items-center rounded-full bg-danger px-2 py-0.5 text-[10px] font-bold leading-tight text-white animate-badge-pulse">NUEVA${notif.firstSeenAt ? ' (' + timeAgo(notif.firstSeenAt) + ')' : ''}</span>` : ''}
          </div>
          <span class="shrink-0 text-[11px] text-slate-500">${formatDate(notif.scrapedAt)}</span>
        </div>
        <div class="mt-2.5 break-words text-sm leading-relaxed text-slate-300 ${isResolved ? 'line-through opacity-70' : ''}">${content}</div>
        ${links.length > 0 ? `
          <div class="mt-3 flex flex-wrap gap-2">
            ${links.map(l => `
              <a href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer" class="notification-link">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                ${escapeHtml(l.label || l.text || 'Descargar')}
              </a>
            `).join('')}
          </div>
        ` : ''}
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <a href="${ANM_NOTIFICATIONS_URL}?field_pla_tit_min_value=${encodeURIComponent(notif.placa)}" target="_blank" rel="noopener noreferrer" class="anm-link-btn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
            Ver en ANM
          </a>
          <button class="resolve-btn" data-id="${escapeHtml(notifId)}" type="button">
            ${isResolved ? '✅ Marcar como pendiente' : '✅ Marcar como resuelto'}
          </button>
        </div>
        ${summary ? `
          <div class="mt-3 break-words rounded-xl border-l-[3px] p-3 text-xs leading-relaxed text-slate-200 ${summaryClass}">
            <h5 class="mb-1.5 text-[11px] font-semibold uppercase tracking-wide opacity-80">📋 Análisis</h5>
            <div>${summary}</div>
          </div>
        ` : ''}
      </article>
    `;
  }).join('');
  
  list.querySelectorAll('.resolve-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = e.currentTarget.dataset.id;
      toggleResolveNotification(id);
    });
  });
}

function generateSummary(notif) {
  const fullContent = (notif.content || JSON.stringify(notif)).toLowerCase();
  const resuelveProp = notif['Resumen (Resuelve)'] ? notif['Resumen (Resuelve)'].toLowerCase() : '';
  
  // 1. Extract the "Actionable Block" (the text after dispone, resuelve, etc.)
  let actionableText = resuelveProp;
  let source = 'RESUELVE EXTRACTADO';
  
  if (!actionableText) {
    // Try to find the actionable block in the full content
    const matchRecom = fullContent.match(/recomendaciones y otras disposiciones(?:[^a-zA-Z0-9]*)(.{10,500})/i);
    const matchDisp = fullContent.match(/(?:dispone|disposiciones|resuelve)(?:[^a-zA-Z0-9]*)(.{10,500})/i);
    
    if (matchRecom) {
      actionableText = matchRecom[1];
      source = 'RECOMENDACIONES Y OTRAS DISPOSICIONES';
    } else if (matchDisp) {
      actionableText = matchDisp[1];
      source = 'DISPOSICIONES';
    } else {
      actionableText = fullContent; // Fallback to full content
      source = 'CONTENIDO COMPLETO';
    }
  } else {
    actionableText = notif['Resumen (Resuelve)'];
  }
  
  const summaries = [];
  let alertType = 'warning'; // default yellow
  let message = '';
  
  // Clean actionableText to search
  let searchString = actionableText.toLowerCase();
  
  // Remove ignored phrases to prevent false positives (like boilerplate text)
  if (diccionario.ignorar && Array.isArray(diccionario.ignorar)) {
    for (const phrase of diccionario.ignorar) {
      if (phrase && phrase.trim() !== '') {
        searchString = searchString.split(phrase.toLowerCase()).join(' ');
      }
    }
  }

  // Show what we extracted as the base for the analysis
  const snippet = actionableText.length > 300 ? actionableText.substring(0, 300) + '...' : actionableText;
  
  // CLASSIFICATION LOGIC ON THE ACTIONABLE TEXT
  let foundCategory = null;
  let foundKeyword = null;

  for (const word of diccionario.inmediato) {
    if (searchString.includes(word.toLowerCase())) {
      foundCategory = 'inmediato';
      foundKeyword = word;
      break;
    }
  }

  if (!foundCategory) {
    for (const word of diccionario.informativo) {
      if (searchString.includes(word.toLowerCase())) {
        foundCategory = 'informativo';
        foundKeyword = word;
        break;
      }
    }
  }

  if (!foundCategory) {
    for (const word of diccionario.espera) {
      if (searchString.includes(word.toLowerCase())) {
        foundCategory = 'espera';
        foundKeyword = word;
        break;
      }
    }
  }

  if (foundCategory === 'inmediato') {
    alertType = 'urgent';
    message = `🔴 <strong>ACCIÓN INMEDIATA:</strong> Se detectó la palabra clave "${foundKeyword.toUpperCase()}".`;
    if (foundKeyword === 'bajo apremio de multa') {
       message += ' REQUERIMIENTO BAJO APREMIO DE MULTA.';
    } else if (foundKeyword === 'caducidad') {
       message += ' Posible caducidad del título. Actúa inmediatamente.';
    } else {
       message += ' Prepara los documentos o responde de inmediato.';
    }
  } else if (foundCategory === 'informativo') {
    alertType = 'info';
    message = `🟢 <strong>CARÁCTER INFORMATIVO:</strong> Se detectó "${foundKeyword.toUpperCase()}". El documento da visto bueno. No requiere acciones inmediatas.`;
  } else if (foundCategory === 'espera') {
    alertType = 'warning';
    message = `🟡 <strong>ADVERTENCIA (PUEDE ESPERAR):</strong> Se detectó "${foundKeyword.toUpperCase()}". Trámite, pago o visita programada. Se requiere revisión.`;
  } else if (searchString.includes('auto') && searchString.includes('archivo')) {
    alertType = 'warning';
    message = '🟡 <strong>ADVERTENCIA:</strong> Auto de archivo detectado. Revisa si procede recurso de reposición.';
  } else {
    // If no keyword is found but we extracted a DISPONE block
    if (source !== 'CONTENIDO COMPLETO') {
       alertType = 'warning';
       message = '🟡 <strong>ADVERTENCIA:</strong> Se encontraron disposiciones específicas. Revisar el fragmento extraído.';
    } else {
       alertType = 'warning';
       message = '🟡 <strong>ADVERTENCIA:</strong> Notificación general. Revisa el documento adjunto en la plataforma ANM.';
    }
  }

  // Calculate days remaining if urgent
  let daysAmount = 0;
  const daysMatch = searchString.match(/(?:(\d+)|(treinta|veinte|quince|diez|cinco|ocho|tres|un))\s*\(?\d*\)?\s*d[ií]as/i);
  if (daysMatch) {
    if (daysMatch[1]) {
      daysAmount = parseInt(daysMatch[1]);
    } else if (daysMatch[2]) {
      const words = { 'treinta': 30, 'veinte': 20, 'quince': 15, 'diez': 10, 'ocho': 8, 'cinco': 5, 'tres': 3, 'un': 1 };
      daysAmount = words[daysMatch[2].toLowerCase()] || 0;
    }
  }

  let extraWarning = '';
  if (alertType === 'urgent' && daysAmount > 0) {
    const notifDateStr = notif['Fecha de publicación'] || notif['Fecha'] || null;
    if (notifDateStr) {
      const nDate = new Date(notifDateStr);
      // For calendar days (starts next day)
      let calDate = new Date(nDate);
      calDate.setDate(calDate.getDate() + daysAmount);
      // Move to next business day if it falls on weekend
      if (calDate.getDay() === 0) calDate.setDate(calDate.getDate() + 1); // Sunday -> Monday
      if (calDate.getDay() === 6) calDate.setDate(calDate.getDate() + 2); // Saturday -> Monday
      
      // For business days (starts next day)
      let busDate = new Date(nDate);
      let addedDays = 0;
      while(addedDays < daysAmount) {
        busDate.setDate(busDate.getDate() + 1);
        if (busDate.getDay() !== 0 && busDate.getDay() !== 6) {
          addedDays++;
        }
      }
      
      const today = new Date();
      const timeDiffCal = calDate.getTime() - today.getTime();
      const remainingCal = Math.ceil(timeDiffCal / (1000 * 3600 * 24));
      
      const timeDiffBus = busDate.getTime() - today.getTime();
      const remainingBus = Math.ceil(timeDiffBus / (1000 * 3600 * 24));
      
      let remText = `<ul style="margin-top:5px; margin-bottom:0; padding-left:20px;">`;
      if (remainingCal > 0) {
        remText += `<li>Si son <strong>días calendario</strong>: Vence aprox. el <strong>${calDate.toLocaleDateString()}</strong> (faltan ${remainingCal} días).</li>`;
      } else {
        remText += `<li>Si son <strong>días calendario</strong>: <span style="color:var(--accent-red); font-weight:bold;">¡VENCIDO!</span> (era el ${calDate.toLocaleDateString()}).</li>`;
      }
      
      if (remainingBus > 0) {
        remText += `<li>Si son <strong>días hábiles</strong>: Vence aprox. el <strong>${busDate.toLocaleDateString()}</strong> (faltan ${remainingBus} días).</li>`;
      } else {
        remText += `<li>Si son <strong>días hábiles</strong>: <span style="color:var(--accent-red); font-weight:bold;">¡VENCIDO!</span> (era el ${busDate.toLocaleDateString()}).</li>`;
      }
      remText += `</ul>`;
      
      extraWarning = `<br><br>⏳ <strong>Plazo detectado:</strong> ${daysAmount} días (desde la publicación el ${nDate.toLocaleDateString()}).<br> ${remText}<br><em style="font-size:0.85em; color:var(--text-secondary);">Nota: Las fechas exactas pueden variar por festivos de ley.</em>`;
    } else {
      extraWarning = `<br><br>⏳ <strong>Plazo detectado:</strong> ${daysAmount} días.`;
    }
  }

  // Always show the extracted snippet and the action message
  summaries.push(`<strong>Fragmento analizado (${source}):</strong><br><em style="color:var(--text-secondary);">"...${snippet}..."</em>`);
  summaries.push(message + extraWarning);

  return { html: summaries.join('<br><br>'), type: alertType };
}

function showTitleDetail(placa) {
  const result = state.results.get(placa);
  const modal = document.getElementById('detail-modal');
  const title = document.getElementById('modal-title');
  const body = document.getElementById('modal-body');
  
  title.textContent = `Título: ${placa}`;
  
  let content = `
    <div class="modal-section">
      <h4>Información del Título</h4>
      <p class="break-all font-mono text-xl font-bold text-amber-400">${escapeHtml(placa)}</p>
    </div>
  `;
  
  if (result) {
    const allNotifications = Array.isArray(result.notifications) ? result.notifications : [];
    const visibleNotifications = getFilteredNotifications(result, placa);
    const yearLabel = state.notifYearFilter ? ` en ${escapeHtml(state.notifYearFilter)}` : '';
    const notifStatus = allNotifications.length === 0
      ? '<span class="text-green-400">✅ Sin notificaciones</span>'
      : visibleNotifications.length === 0 && state.notifYearFilter
        ? `<span class="font-semibold text-slate-400">Sin notificaciones${yearLabel}</span>`
        : `<span class="font-semibold text-red-400">⚠️ ${visibleNotifications.length} encontrada(s)${yearLabel}</span>`;

    content += `
      <div class="modal-section">
        <h4>Estado del Escaneo</h4>
        <p>Último escaneo: ${formatDate(result.scrapedAt)}</p>
        <p>Notificaciones: ${notifStatus}</p>
      </div>
    `;
    
    if (allNotifications.length > 0) {
      const totalCount = visibleNotifications.length;
      const resueltosCount = visibleNotifications.filter(n => state.resolvedNotifications.has(getNotificationId({ ...n, placa }))).length;
      const pendientesCount = totalCount - resueltosCount;
      const nuevosCount = visibleNotifications.filter(n => n.isNew && !state.resolvedNotifications.has(getNotificationId({ ...n, placa }))).length;

      content += `
        ${totalCount > 0 ? `
        <div class="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-white/[0.03] px-3 py-2.5 text-xs font-semibold">
          <span class="inline-flex items-center gap-1.5 text-red-400">🔴 Pendientes: ${pendientesCount}</span>
          <span class="inline-flex items-center gap-1.5 text-amber-400">🟡 Nuevos: ${nuevosCount}</span>
          <span class="inline-flex items-center gap-1.5 text-green-400">🟢 Resueltos: ${resueltosCount}</span>
        </div>
        <div class="modal-section">
          <h4>Notificaciones Detectadas${yearLabel}</h4>
          ${[...visibleNotifications].sort((a, b) => {
            const idA = getNotificationId({ ...a, placa });
            const idB = getNotificationId({ ...b, placa });
            const resA = state.resolvedNotifications.has(idA) ? 1 : 0;
            const resB = state.resolvedNotifications.has(idB) ? 1 : 0;
            if (resA !== resB) return resA - resB;
            const dateA = new Date(a['Fecha de publicación'] || a['Fecha'] || result.scrapedAt || 0);
            const dateB = new Date(b['Fecha de publicación'] || b['Fecha'] || result.scrapedAt || 0);
            return dateB - dateA;
          }).map(n => {
            const text = n.content || Object.entries(n)
              .filter(([k]) => !k.includes('_url') && !k.includes('_link') && k !== 'links')
              .map(([k, v]) => `<strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}`)
              .join('<br>');
              
            // Extract links for this specific notification
            const nLinks = [];
            const modalLinkLabels = {
              Documento_url: 'Documento (PDF)',
              'Auto Parme (Directo)_url': 'Auto Parme (PDF)',
              'Auto Masivo_url': 'Auto masivo (PDF)'
            };
            Object.entries(n).forEach(([k, v]) => {
              if ((k.includes('_url') || k.includes('_link')) && v) {
                nLinks.push({
                  text: k.replace('_url', '').replace('_link', ''),
                  label: modalLinkLabels[k] || k.replace('_url', '').replace('_link', ''),
                  url: v
                });
              }
            });
            if (n.links) n.links.forEach(l => nLinks.push(l));
            
            const notifId = getNotificationId({ ...n, placa });
            const isResolved = state.resolvedNotifications.has(notifId);
            
            const linksHtml = nLinks.map(l => `
              <a href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer" class="notification-link">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                ${escapeHtml(l.label || l.text || 'Documento')}
              </a>
            `).join('');

            const summaryData = generateSummary(n);
            let summaryClass = 'border-orange-500 bg-amber-400/10';
            if (summaryData.type === 'info') summaryClass = 'border-blue-500 bg-blue-500/10';
            if (summaryData.type === 'urgent') summaryClass = 'border-red-500 bg-red-500/10';

            return `
              <div class="notification-item-block mb-3 rounded-xl border-l-4 border-amber-500 bg-red-500/5 p-3 transition ${isResolved ? 'opacity-60 grayscale' : ''}">
                <div class="break-words text-xs leading-relaxed text-slate-300 ${isResolved ? 'line-through' : ''}">${text}</div>
                <div class="mt-2.5 flex flex-wrap items-center gap-2">
                  ${linksHtml}
                  <button class="resolve-btn-modal" data-id="${escapeHtml(notifId)}" data-placa="${escapeHtml(placa)}" type="button">
                    ${isResolved ? '✅ Marcar como pendiente' : '✅ Marcar como resuelto'}
                  </button>
                </div>
                <div class="mt-3 break-words rounded-lg border-l-[3px] p-3 text-xs leading-relaxed text-slate-200 ${summaryClass} ${isResolved ? 'opacity-60 grayscale' : ''}">
                  <h5 class="mb-1.5 text-[11px] font-semibold uppercase tracking-wide opacity-80">📋 Análisis / Qué hacer</h5>
                  <div>${summaryData.html}</div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
        ` : `
        <div class="mb-3 rounded-xl border border-dashed border-line px-4 py-6 text-center text-xs text-slate-500">
          No hay notificaciones${yearLabel}. Hay ${allNotifications.length} notificación(es) en otros años; cambia el filtro de año para verlas.
        </div>
        `}
      `;
    }
    
    if (result.error) {
      content += `
        <div class="modal-section">
          <h4>Error</h4>
          <p style="color:var(--accent-red)">${result.error}</p>
        </div>
      `;
    }
  } else {
    content += `
      <div class="modal-section">
        <h4>Estado</h4>
        <p>Este título aún no ha sido escaneado.</p>
      </div>
    `;
  }
  
  content += `
    <div class="modal-section">
      <h4>Enlaces Directos</h4>
      <div style="display:flex; flex-wrap:wrap; gap:0.5rem">
        <a href="${ANM_NOTIFICATIONS_URL}?field_placa_value=${encodeURIComponent(placa)}" target="_blank" class="anm-link-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          Notificaciones ANM
        </a>
        <a href="https://annamineria.anm.gov.co/sigm/" target="_blank" class="anm-link-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          AnnA Minería
        </a>
      </div>
    </div>
  `;
  
  body.innerHTML = content;
  
  body.querySelectorAll('.resolve-btn-modal').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = e.currentTarget.dataset.id;
      const notifItem = e.currentTarget.closest('.notification-item-block'); // We need to add this class
      
      if (notifItem) {
        notifItem.style.opacity = '0';
        notifItem.style.transform = 'scale(0.95)';
        setTimeout(() => {
          toggleResolveNotification(id);
          showTitleDetail(placa); // Refresh modal
        }, 300);
      } else {
        toggleResolveNotification(id);
        showTitleDetail(placa); // Refresh modal
      }
    });
  });
  
  modal.style.display = 'flex';
  syncBodyScrollLock();
}

function closeTitleDetail() {
  document.getElementById('detail-modal').style.display = 'none';
  syncBodyScrollLock();
}

// ═══════════════════════════════════════
// Title Management
// ═══════════════════════════════════════

async function addTitle(placa) {
  const cleaned = placa.toUpperCase().trim();
  if (!cleaned) return;
  if (state.titles.includes(cleaned)) {
    showToast(`${cleaned} ya está en la lista`, 'info');
    return;
  }
  state.titles.push(cleaned);
  
  const tipo = state.currentTitlesTab === 'aplicaciones' ? 'Aplicación' : 'Título';
  const existing = state.results.get(cleaned) || { hasNotifications: false, notifications: [] };
  existing.tipo = tipo;
  existing.userDefinedTipo = tipo;
  state.results.set(cleaned, existing);
  
  // Render immediately
  renderTitlesList();
  renderTitlesGrid();
  updateStats();
  showToast(`${cleaned} agregado`, 'success');
  
  // Save in background
  await saveTitles(state.titles);
}

async function removeTitle(placa) {
  state.titles = state.titles.filter(t => t !== placa);
  state.results.delete(placa);
  
  // Render immediately
  renderTitlesList();
  renderTitlesGrid();
  updateStats();
  showToast(`${placa} eliminado`, 'info');
  
  // Save in background
  await saveTitles(state.titles);
  persistResults();
}

// ═══════════════════════════════════════
// Progress & Scan
// ═══════════════════════════════════════

function showProgress() {
  document.getElementById('progress-overlay').style.display = 'flex';
  syncBodyScrollLock();
}

function hideProgress() {
  document.getElementById('progress-overlay').style.display = 'none';
  syncBodyScrollLock();
}

function updateProgressUI(currentTitle) {
  document.getElementById('progress-title').textContent = `Escaneando: ${currentTitle}`;
  document.getElementById('progress-detail').textContent = 
    `Procesando ${state.scanProgress.current} de ${state.scanProgress.total}`;
  const pct = (state.scanProgress.current / state.scanProgress.total) * 100;
  document.getElementById('progress-bar').style.width = `${pct}%`;
}

function updateScanButton(scanning) {
  const btn = document.getElementById('scan-all-btn');
  if (scanning) {
    btn.classList.add('scanning');
    btn.querySelector('span').textContent = 'Escaneando...';
  } else {
    btn.classList.remove('scanning');
    btn.querySelector('span').textContent = 'Escanear Todo';
  }
}

function updateLastScan() {
  const el = document.getElementById('last-scan');
  const now = new Date().toLocaleString('es-CO', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
  el.innerHTML = `<span>Último escaneo: ${now}</span>`;
  localStorage.setItem('anna_last_scan', now);
}

// ═══════════════════════════════════════
// Navigation
// ═══════════════════════════════════════

const mobileLayoutQuery = window.matchMedia(MOBILE_QUERY);

function isMobileLayout() {
  return mobileLayoutQuery.matches;
}

function setSidebarOpen(open) {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const toggle = document.getElementById('menu-toggle');
  if (!sidebar) return;

  const shouldOpen = Boolean(open) && isMobileLayout();
  sidebar.classList.toggle('open', shouldOpen);
  backdrop?.classList.toggle('open', shouldOpen);
  toggle?.setAttribute('aria-expanded', String(shouldOpen));
  toggle?.setAttribute('aria-label', shouldOpen ? 'Cerrar menú' : 'Abrir menú');
  syncBodyScrollLock();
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

function syncYearFilterUi() {
  document.querySelectorAll('.dash-btn[data-filter-type="year"]').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.value || '') === state.notifYearFilter);
  });
  const select = document.getElementById('filter-notif-year');
  if (select) select.value = state.notifYearFilter;
}

function setYearFilter(year) {
  const value = String(year || '');
  state.notifYearFilter = value;
  syncYearFilterUi();
  renderTitlesGrid();
  renderNotifications();
  updateStats();
}

/**
 * Controles críticos en delegación global: el menú hamburguesa funciona
 * desde el primer instante y aunque init() todavía esté cargando datos.
 */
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
    const backdrop = document.getElementById('sidebar-backdrop');
    if (backdrop && (target === backdrop || target.closest('#sidebar-backdrop'))) {
      setSidebarOpen(false);
    }
  });
}

function switchView(viewName) {
  state.currentView = viewName;
  
  // Update nav buttons
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  
  // Update views
  document.querySelectorAll('.view').forEach(view => {
    view.classList.toggle('active', view.id === `view-${viewName}`);
  });
  
  // Update page title
  const titles = {
    dashboard: 'Dashboard',
    titles: 'Mis Títulos',
    notifications: 'Notificaciones',
    settings: 'Configuración'
  };
  document.getElementById('page-title').textContent = titles[viewName] || viewName;
  
  // Render view-specific content
  if (viewName === 'titles') renderTitlesList();
  if (viewName === 'notifications') renderNotifications();
  
  // Close sidebar on mobile and volver arriba
  setSidebarOpen(false);
  window.scrollTo(0, 0);
}

// ═══════════════════════════════════════
// Initialization
// ═══════════════════════════════════════

async function init() {
  // Vincular eventos desde el inicio: el menú móvil no debe depender de la carga de datos.
  bindEvents();
  syncYearFilterUi();

  const loadingStatus = document.getElementById('loading-status');
  
  // Step 1: Load titles
  loadingStatus.textContent = 'Cargando títulos mineros...';
  await fetchTitles();
  
  // Step 2: Load persisted results
  loadingStatus.textContent = 'Cargando resultados previos...';
  loadPersistedResults();
  
  // Step 3: Setup UI
  loadingStatus.textContent = 'Preparando interfaz...';
  await new Promise(r => setTimeout(r, 500));
  
  // Update date
  const dateEl = document.getElementById('topbar-date');
  dateEl.textContent = new Date().toLocaleDateString('es-CO', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  
  // Restore last scan
  const lastScan = localStorage.getItem('anna_last_scan');
  if (lastScan) {
    document.getElementById('last-scan').innerHTML = `<span>Último escaneo: ${lastScan}</span>`;
  }

  // Footer year
  const footerYear = document.getElementById('footer-year');
  if (footerYear) footerYear.textContent = new Date().getFullYear();
  
  // Initial renders
  renderTitlesGrid();
  renderNotifications();
  updateStats();
  
  // Hide loading, show app
  loadingStatus.textContent = '¡Listo!';
  await new Promise(r => setTimeout(r, 300));
  
  document.getElementById('loading-screen').classList.add('fade-out');
  setTimeout(() => {
    document.getElementById('loading-screen').style.display = 'none';
    document.getElementById('main-app').classList.remove('hidden');
  }, 600);
  
  // Restore desktop sidebar state
  if (!isMobileLayout()) {
    const collapsed = localStorage.getItem('anna_sidebar_collapsed') === '1';
    setSidebarCollapsed(collapsed);
  }
}

function bindEvents() {
  // Navigation
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      switchView(btn.dataset.view);
    });
  });
  
  // Sidebar: el toggle, cierre y backdrop se manejan por delegación global
  // en bindCriticalControls() para que funcionen en táctil desde el primer toque.
  mobileLayoutQuery.addEventListener?.('change', () => {
    setSidebarOpen(false);
    if (!isMobileLayout()) {
      const collapsed = localStorage.getItem('anna_sidebar_collapsed') === '1';
      setSidebarCollapsed(collapsed);
    }
  });
  
  // Scan all
  document.getElementById('scan-all-btn').addEventListener('click', scrapeAll);
  document.getElementById('refresh-btn').addEventListener('click', scrapeAll);
  
  // Cancel scan
  document.getElementById('progress-cancel').addEventListener('click', cancelScan);
  
  // Quick search
  const toggleQuickSearch = (forceOpen) => {
    const panel = document.getElementById('quick-search-panel');
    const input = document.getElementById('quick-search-input');
    if (!panel) return;
    const willOpen = forceOpen ?? panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !willOpen);
    if (willOpen) {
      input?.focus();
    } else if (input && input.value) {
      input.value = '';
      renderTitlesGrid();
    }
  };

  document.getElementById('quick-search-btn').addEventListener('click', () => {
    toggleQuickSearch();
  });
  
  document.getElementById('quick-search-close')?.addEventListener('click', () => {
    const panel = document.getElementById('quick-search-panel');
    if (panel) panel.classList.add('hidden');
    const input = document.getElementById('quick-search-input');
    const hadValue = Boolean(input?.value);
    if (input) input.value = '';
    if (hadValue) renderTitlesGrid();
  });
  
  document.getElementById('quick-search-input').addEventListener('input', () => {
    renderTitlesGrid();
  });
  
  document.querySelectorAll('.dash-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const current = e.currentTarget;
      const type = current.dataset.filterType;
      if (type === 'year') {
        setYearFilter(current.dataset.value || '');
        return;
      }
      document.querySelectorAll(`.dash-btn[data-filter-type="${type}"]`).forEach(b => b.classList.remove('active'));
      current.classList.add('active');
      renderTitlesGrid();
    });
  });

  // El selector de año de Notificaciones y los botones de año del Dashboard
  // comparten el mismo estado/filtro global.
  document.getElementById('filter-notif-year')?.addEventListener('change', (e) => {
    setYearFilter(e.target.value);
  });
  
  // Filter pills
  document.querySelectorAll('.pill').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.pill').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      state.currentFilter = pill.dataset.filter;
      renderTitlesGrid();
    });
  });
  
  // Tabs switching in Titles Management
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      document.querySelectorAll('.tab-btn').forEach(b => {
        b.classList.remove('active');
        b.style.borderBottom = 'none';
        b.style.color = 'var(--text-secondary)';
        b.style.fontWeight = 'normal';
      });
      e.currentTarget.classList.add('active');
      e.currentTarget.style.borderBottom = '2px solid var(--accent-blue)';
      e.currentTarget.style.color = 'var(--text)';
      e.currentTarget.style.fontWeight = '600';
      state.currentTitlesTab = e.currentTarget.dataset.tab;
      renderTitlesList();
    });
  });
  
  // Add title
  document.getElementById('add-title-btn').addEventListener('click', () => {
    const input = document.getElementById('add-title-input');
    const values = input.value.split(',').map(v => v.trim()).filter(v => v);
    values.forEach(v => addTitle(v));
    input.value = '';
  });
  
  document.getElementById('add-title-input').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      const input = e.target;
      const values = input.value.split(',').map(v => v.trim()).filter(v => v);
      values.forEach(v => addTitle(v));
      input.value = '';
    }
  });
  
  // Bulk import
  const bulkBtn = document.getElementById('bulk-import-btn');
  const bulkFile = document.getElementById('bulk-import-file');
  if (bulkBtn && bulkFile) {
    bulkBtn.addEventListener('click', () => {
      bulkFile.click();
    });
    
    bulkFile.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      
      const reader = new FileReader();
      reader.onload = async (event) => {
        const content = event.target.result;
        
        // Try parsing as JSON first
        try {
          const parsedData = JSON.parse(content);
          if (Array.isArray(parsedData)) {
            let addedCount = 0;
            parsedData.forEach(t => {
              if (t && typeof t === 'string' && !state.titles.includes(t)) {
                state.titles.push(t);
                addedCount++;
              }
            });
            if (addedCount > 0) {
              await saveTitles(state.titles);
              renderTitlesList();
              renderTitlesGrid();
              updateStats();
              showToast(`Se importaron ${addedCount} títulos correctamente`, 'success');
            } else {
              showToast('No se encontraron títulos nuevos en el archivo JSON', 'info');
            }
            return;
          } else if (parsedData && parsedData.version === '2.0' && Array.isArray(parsedData.titles)) {
            let addedCount = 0;
            parsedData.titles.forEach(t => {
              if (t && typeof t === 'string' && !state.titles.includes(t)) {
                state.titles.push(t);
                addedCount++;
              }
              if (parsedData.configs && parsedData.configs[t]) {
                const conf = parsedData.configs[t];
                const res = state.results.get(t) || { hasNotifications: false, notifications: [] };
                if (conf.userDefinedTipo !== undefined) res.userDefinedTipo = conf.userDefinedTipo;
                if (conf.userDefinedMineral !== undefined) res.userDefinedMineral = conf.userDefinedMineral;
                if (conf.tipo !== undefined) res.tipo = conf.tipo;
                if (conf.mineral !== undefined) res.mineral = conf.mineral;
                if (conf.titular !== undefined) res.titular = conf.titular;
                state.results.set(t, res);
              }
            });
            persistResults();
            if (addedCount > 0) {
              await saveTitles(state.titles);
            }
            renderTitlesList();
            renderTitlesGrid();
            updateStats();
            showToast(`Restauración exitosa: configuraciones y ${addedCount} títulos importados`, 'success');
            return;
          }
        } catch(e) {
          // Not JSON, continue with CSV/TXT
        }
        
        const lines = content.split(/[\r\n]+/).filter(l => l.trim());
        let addedCount = 0;
        
        lines.forEach(line => {
          const columns = line.split(/[,;\t]/).map(c => c.trim());
          const placaRaw = columns[0];
          if (!placaRaw) return;
          
          const cleaned = placaRaw.toUpperCase();
          if (cleaned.length > 2 && !state.titles.includes(cleaned) && !cleaned.toLowerCase().includes('placa')) {
            state.titles.push(cleaned);
            addedCount++;
            
            if (columns[1] || columns[2]) {
              const existing = state.results.get(cleaned) || { hasNotifications: false, notifications: [] };
              if (columns[1] && columns[1].length > 2) existing.titular = columns[1].toUpperCase();
              if (columns[2] && columns[2].length > 2) {
                existing.tipo = columns[2];
                existing.userDefinedTipo = columns[2];
              } else {
                const defaultTipo = state.currentTitlesTab === 'aplicaciones' ? 'Aplicación' : 'Título';
                existing.tipo = defaultTipo;
                existing.userDefinedTipo = defaultTipo;
              }
              state.results.set(cleaned, existing);
            } else {
              const defaultTipo = state.currentTitlesTab === 'aplicaciones' ? 'Aplicación' : 'Título';
              const existing = state.results.get(cleaned) || { hasNotifications: false, notifications: [] };
              existing.tipo = defaultTipo;
              existing.userDefinedTipo = defaultTipo;
              state.results.set(cleaned, existing);
            }
          }
        });
        
        if (addedCount > 0) {
          await saveTitles(state.titles);
          persistResults();
          renderTitlesList();
          renderTitlesGrid();
          updateStats();
          showToast(`✅ Se importaron ${addedCount} títulos correctamente`, 'success');
        } else {
          showToast('No se encontraron títulos nuevos válidos', 'info');
        }
        bulkFile.value = ''; 
      };
      reader.readAsText(file);
    });
  }
  
  // Modal close
  document.getElementById('modal-close').addEventListener('click', closeTitleDetail);
  
  document.getElementById('detail-modal').addEventListener('click', (e) => {
    if (e.target === document.getElementById('detail-modal')) {
      closeTitleDetail();
    }
  });
  
  // Settings
  document.getElementById('clear-cache-btn')?.addEventListener('click', async () => {
    await clearCache();
  });
  
  document.getElementById('clear-results-btn')?.addEventListener('click', () => {
    state.results.clear();
    localStorage.removeItem('anna_results');
    renderTitlesGrid();
    renderNotifications();
    updateStats();
    showToast('Resultados limpiados', 'success');
  });
  
  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeTitleDetail();
      setSidebarOpen(false);
      const panel = document.getElementById('quick-search-panel');
      if (panel && !panel.classList.contains('hidden')) {
        panel.classList.add('hidden');
        const input = document.getElementById('quick-search-input');
        if (input && input.value) {
          input.value = '';
          renderTitlesGrid();
        }
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
      e.preventDefault();
      const panel = document.getElementById('quick-search-panel');
      const input = document.getElementById('quick-search-input');
      if (!panel) return;
      const willOpen = panel.classList.contains('hidden');
      panel.classList.toggle('hidden', !willOpen);
      if (willOpen) {
        input?.focus();
      } else if (input && input.value) {
        input.value = '';
        renderTitlesGrid();
      }
    }
  });
}

// Start the app
bindCriticalControls();
document.addEventListener('DOMContentLoaded', init);

// Custom Initializations and Event Listeners
state.currentMineralFilter = 'todos';
state.notifYearFilter = '';

document.addEventListener('DOMContentLoaded', () => {
  // Mineral Filter Tabs
  document.querySelectorAll('.subtab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const current = e.currentTarget;
      document.querySelectorAll('.subtab-btn').forEach(b => b.classList.remove('active'));
      current.classList.add('active');
      state.currentMineralFilter = current.dataset.mineral;
      renderTitlesList();
      renderTitlesGrid();
    });
  });

  // Export Titles
  document.getElementById('bulk-export-btn')?.addEventListener('click', () => {
    const exportData = {
      version: '2.0',
      titles: state.titles,
      configs: {}
    };
    state.titles.forEach(placa => {
      const res = state.results.get(placa);
      if (res) {
        exportData.configs[placa] = {
          userDefinedTipo: res.userDefinedTipo,
          userDefinedMineral: res.userDefinedMineral,
          tipo: res.tipo,
          mineral: res.mineral,
          titular: res.titular
        };
      }
    });
    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(exportData, null, 2));
    const downloadAnchorNode = document.createElement('a');
    downloadAnchorNode.setAttribute('href', dataStr);
    downloadAnchorNode.setAttribute('download', 'anna_titulos_backup.json');
    document.body.appendChild(downloadAnchorNode);
    downloadAnchorNode.click();
    downloadAnchorNode.remove();
  });

  // Year Filter for Notifications (listener registrado en bindEvents)
});


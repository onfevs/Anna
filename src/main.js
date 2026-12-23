/**
 * ANNA - Monitor de Títulos Mineros ANM
 * Frontend Application
 */

import { diccionario } from './diccionario.js';

const API_BASE = '/api';
const ANM_NOTIFICATIONS_URL = 'https://www.anm.gov.co/notificaciones-por-avisos';

// ═══════════════════════════════════════
// State
// ═══════════════════════════════════════

const state = {
  titles: [],
  results: new Map(), // placa -> scrape result
  currentView: 'dashboard',
  currentFilter: 'all',
  currentTitlesTab: 'titulos',
  isScanning: false,
  scanProgress: { current: 0, total: 0 },
  abortController: null,
  resolvedNotifications: new Set(),
  pinnedTitles: new Set()
};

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
  const saved = localStorage.getItem('anna_titles');
  if (saved) return JSON.parse(saved);
  return [
    'FAF-143', 'FAF-144', 'FAF-14C', 'FD5-10K', 'FD5-10V1',
    'GE3-11571X', 'GE3-11572X', 'HB1-103', 'HB1-105',
    'HH2-12001X', 'IE7-14541', 'IE7-14581', 'IJN-11331',
    'IL3-16181', 'IL3-16201', 'SGL-09001'
  ];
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
  if (!result || !result.hasNotifications || !result.notifications) return 0;
  const unresolved = result.notifications.filter(n => {
    return !state.resolvedNotifications.has(getNotificationId({ ...n, placa }));
  });
  return unresolved.length;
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
    if (result && !result.error && getUnresolvedCount(result, placa) === 0) count++;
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
    if (result && result.hasNotifications && result.notifications) {
      totalNotifs += result.notifications.length;
      result.notifications.forEach(n => {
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
  if (totalNotifs > 0) {
    badge.textContent = totalNotifs;
    badge.style.display = 'inline';
  } else {
    badge.style.display = 'none';
  }
}

function renderTitlesGrid() {
  const grid = document.getElementById('titles-grid');
  const filter = state.currentFilter;
  const searchTerm = document.getElementById('quick-search-input')?.value?.toLowerCase() || '';
  
  const filterEtapa = document.querySelector('.dash-btn[data-filter-type="etapa"].active')?.dataset.value || '';
  const dashboardMineral = document.querySelector('.dash-btn[data-filter-type="mineral"].active')?.dataset.value || '';
  const dashboardYear = document.querySelector('.dash-btn[data-filter-type="year"].active')?.dataset.value || '';
  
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
      const hasNotificationInYear = r.notifications.some(n => {
        const dateStr = n['Fecha de publicación'] || n['Fecha'] || r.scrapedAt || n.firstSeenAt;
        if (!dateStr) return false;
        const d = new Date(dateStr);
        if (isNaN(d.getTime()) && !isNaN(Number(dateStr))) {
          return new Date(Number(dateStr)).getFullYear().toString() === dashboardYear;
        }
        return d.getFullYear().toString() === dashboardYear;
      });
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
      const unresolvedA = resultA.notifications.filter(n => !state.resolvedNotifications.has(getNotificationId({ ...n, placa: a })));
      if (unresolvedA.length > 0) {
        dateA = Math.max(...unresolvedA.map(n => {
          const d = new Date(n['Fecha de publicación'] || n['Fecha'] || resultA.scrapedAt || 0);
          return isNaN(d) ? 0 : d.getTime();
        }));
      }
    }
    
    let dateB = 0;
    if (resultB && resultB.notifications) {
      const unresolvedB = resultB.notifications.filter(n => !state.resolvedNotifications.has(getNotificationId({ ...n, placa: b })));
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
      btn.closest('.title-card').classList.add('scanning');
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
      window.open(`${ANM_NOTIFICATIONS_URL}?field_placa_value=${encodeURIComponent(placa)}`, '_blank');
    });
  });
}

function renderTitleCard(placa, result) {
  let statusClass = 'status-pending';
  let statusText = 'Sin escanear';
  let cardClass = '';
  let bodyContent = 'Pendiente de escaneo';
  
  if (result) {
    if (result.error) {
      statusClass = 'status-error';
      statusText = 'Error';
      bodyContent = `Error: ${result.error}`;
    } else {
      const unresolvedCount = getUnresolvedCount(result, placa);
      const totalCount = result.notifications ? result.notifications.length : 0;
      
      if (unresolvedCount > 0) {
        statusClass = 'status-alert';
        statusText = `${unresolvedCount} Alerta(s)`;
        cardClass = 'has-alerts';
        
        const hasNew = result.notifications && result.notifications.some(n => n.isNew);
        if (hasNew) {
          statusText += ` <span style="font-size:0.6rem; background:var(--accent-red); color:white; padding:0.1rem 0.3rem; border-radius:10px; animation: pulse 2s infinite;">NEW</span>`;
        }
        
        bodyContent = `<span class="notification-count">⚠️ ${unresolvedCount} requerimiento(s) pendiente(s)</span>`;
        if (totalCount > unresolvedCount) {
          bodyContent += `<br><span style="font-size:0.8rem; color:var(--text-secondary)">(+${totalCount - unresolvedCount} resuelto(s))</span>`;
        }
      } else {
        statusClass = 'status-clean';
        statusText = 'Sin novedad';
        cardClass = 'clean';
        if (totalCount > 0) {
          bodyContent = `<span class="no-notification">✅ Todos los ${totalCount} requerimientos resueltos</span>`;
        } else {
          bodyContent = '<span class="no-notification">✅ Sin notificaciones pendientes</span>';
        }
      }
    }
  }
  
  const tipo = result?.tipo || 'Título';
  const titular = result?.titular || '';
  const etapa = result?.etapa || '';
  const municipio = result?.municipio || '';
  const mineral = (result?.mineral || '').toLowerCase();
  
  let cardStyle = '';
  if (mineral.includes('oro')) {
    cardStyle = 'border-left: 4px solid #fbbf24; border-bottom: 1px solid #fbbf2433; border-top: 1px solid #fbbf2433; border-right: 1px solid #fbbf2433; box-shadow: 0 4px 15px -3px rgba(251, 191, 36, 0.1);';
  } else if (mineral.includes('esmeralda')) {
    cardStyle = 'border-left: 4px solid #10b981; border-bottom: 1px solid #10b98133; border-top: 1px solid #10b98133; border-right: 1px solid #10b98133; box-shadow: 0 4px 15px -3px rgba(16, 185, 129, 0.1);';
  }
  
  return `
    <div class="title-card ${cardClass}" data-placa="${placa}" style="${cardStyle}">
      <div class="title-card-header" style="align-items:flex-start;">
        <div style="display:flex; flex-direction:column; gap:0.3rem;">
          <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap;">
            <span class="title-card-placa">${placa}</span>
            <span style="font-size:0.65rem; padding:0.15rem 0.4rem; background:rgba(255,255,255,0.1); border-radius:10px; font-weight:600; text-transform:uppercase;">${tipo}</span>
            ${etapa ? `<span style="font-size:0.65rem; padding:0.15rem 0.4rem; background:var(--surface-light); border-radius:4px; color:var(--text-secondary);">⚙️ ${etapa}</span>` : ''}
            ${municipio ? `<span style="font-size:0.65rem; padding:0.15rem 0.4rem; background:var(--surface-light); border-radius:4px; color:var(--text-secondary);">📍 ${municipio}</span>` : ''}
          </div>
          ${titular ? `<span style="font-size:0.75rem; color:var(--text-secondary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:200px;" title="${titular}">${titular}</span>` : ''}
        </div>
        <div style="display:flex; flex-direction:column; align-items:flex-end; gap:0.5rem; margin-left:auto;">
          <button class="pin-btn" data-placa="${placa}" style="background:none; border:none; cursor:pointer; font-size:1.1rem; opacity:${state.pinnedTitles.has(placa) ? '1' : '0.2'}; transition:all 0.2s; filter: ${state.pinnedTitles.has(placa) ? 'drop-shadow(0 0 2px var(--accent-amber))' : 'none'};" title="${state.pinnedTitles.has(placa) ? 'Desfijar' : 'Fijar al inicio'}">📌</button>
          <span class="title-card-status ${statusClass}">${statusText}</span>
        </div>
      </div>
      <div class="title-card-body">${bodyContent}</div>
      <div class="title-card-footer">
        <span class="title-card-time">${result ? timeAgo(result.scrapedAt) : ''}</span>
        <div class="title-card-actions">
          <button class="card-action-btn card-scan-btn" data-placa="${placa}" title="Escanear">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
          <button class="card-action-btn card-anm-btn" data-placa="${placa}" title="Ver en ANM">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          </button>
        </div>
      </div>
    </div>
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
    list.innerHTML = `<p style="color:var(--text-secondary); text-align:center; padding: 2rem;">No hay ${state.currentTitlesTab === 'titulos' ? 'títulos' : 'aplicaciones'} para mostrar.</p>`;
    return;
  }
  
  list.innerHTML = filteredList.map(title => {
    const result = state.results.get(title);
    const tipo = result?.tipo || 'Título';
    const titular = result?.titular || '';
    const mineral = (result?.mineral || '').toLowerCase();
    
    let borderStyle = '';
    if (mineral.includes('oro')) borderStyle = 'border-left: 4px solid #fbbf24;';
    else if (mineral.includes('esmeralda')) borderStyle = 'border-left: 4px solid #10b981;';
    
    return `
    <div class="title-item" style="${borderStyle}">
      <div style="display:flex; flex-direction:column; gap:0.2rem;">
        <div style="display:flex; align-items:center; gap:0.5rem;">
          <span class="title-item-name">${title}</span>
          <button class="toggle-tipo-btn" data-placa="${title}" data-tipo="${tipo}" title="Cambiar a ${tipo.toLowerCase() === 'aplicación' ? 'Título' : 'Aplicación'}" style="font-size:0.65rem; padding:0.15rem 0.4rem; background:var(--surface-light); border-radius:10px; color:var(--text-secondary); border:1px solid transparent; cursor:pointer; font-weight:600; text-transform:uppercase; transition:all 0.2s;" onmouseover="this.style.borderColor='var(--text-secondary)'" onmouseout="this.style.borderColor='transparent'">
            ${tipo} 🔄
          </button>
        </div>
        ${titular ? `<span style="font-size:0.8rem; color:var(--text-secondary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:400px;" title="${titular}">${titular}</span>` : ''}
      </div>
      <div class="title-item-actions">
        <div class="mineral-assign-group" style="display:flex; gap:0.25rem; margin-right: 0.5rem; align-items:center;">
          <span style="font-size:0.6rem; color:var(--text-secondary); text-transform:uppercase;">Grupo:</span>
          <button class="assign-min-btn" data-placa="${title}" data-mineral="oro" style="font-size:0.65rem; padding:0.15rem 0.4rem; border-radius:4px; border:1px solid #fbbf24; background:${mineral.includes('oro')?'#fbbf24':'transparent'}; color:${mineral.includes('oro')?'#000':'#fbbf24'}; cursor:pointer; font-weight:600;" title="Asignar a Oro">Oro</button>
          <button class="assign-min-btn" data-placa="${title}" data-mineral="esmeralda" style="font-size:0.65rem; padding:0.15rem 0.4rem; border-radius:4px; border:1px solid #10b981; background:${mineral.includes('esmeralda')?'#10b981':'transparent'}; color:${mineral.includes('esmeralda')?'#000':'#10b981'}; cursor:pointer; font-weight:600;" title="Asignar a Esmeraldas">Esm</button>
          <button class="assign-min-btn" data-placa="${title}" data-mineral="otros" style="font-size:0.65rem; padding:0.15rem 0.4rem; border-radius:4px; border:1px solid var(--text-secondary); background:${(!mineral.includes('oro')&&!mineral.includes('esmeralda')&&mineral)?'var(--text-secondary)':'transparent'}; color:${(!mineral.includes('oro')&&!mineral.includes('esmeralda')&&mineral)?'#000':'var(--text-secondary)'}; cursor:pointer; font-weight:600;" title="Asignar a Otros">Otr</button>
        </div>
        <button class="card-action-btn card-scan-btn" data-placa="${title}" title="Escanear">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
        </button>
        <button class="delete-btn" data-placa="${title}" title="Eliminar">✕</button>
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
      showToast(`Escaneando ${placa}...`, 'info');
      await scrapeTitle(placa);
      renderTitlesGrid();
      updateStats();
      renderNotifications();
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
      result.notifications.forEach(notif => {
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
  
  let finalNotifications = notifications;
  if (state.notifYearFilter) {
    finalNotifications = notifications.filter(notif => {
      const dateStr = notif['Fecha de publicación'] || notif['Fecha'] || notif.scrapedAt || notif.firstSeenAt;
      if (!dateStr) return false;
      const date = new Date(dateStr);
      if (isNaN(date.getTime()) && !isNaN(Number(dateStr))) {
        return new Date(Number(dateStr)).getFullYear().toString() === state.notifYearFilter;
      }
      return date.getFullYear().toString() === state.notifYearFilter;
    });
  }
  
  if (finalNotifications.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="empty-icon"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
        <p>No hay notificaciones detectadas. Escanea tus títulos para verificar.</p>
      </div>
    `;
    return;
  }
  list.innerHTML = finalNotifications.map((notif, idx) => {
    const content = notif.content || Object.entries(notif)
      .filter(([k]) => !k.includes('_url') && !k.includes('_link') && k !== 'placa' && k !== 'scrapedAt' && k !== 'links' && k !== 'Resumen (Resuelve)' && k !== 'isNew' && k !== 'firstSeenAt')
      .map(([k, v]) => `<strong>${k}:</strong> ${v}`)
      .join('<br>');
    
    const links = [];
    // Collect all URLs from the notification
    Object.entries(notif).forEach(([k, v]) => {
      if ((k.includes('_url') || k.includes('_link')) && v) {
        links.push({ text: k.replace('_url', '').replace('_link', ''), url: v });
      }
    });
    if (notif.links) {
      notif.links.forEach(l => links.push(l));
    }
    
    // Generate a summary/recommendation
    const summaryData = generateSummary(notif);
    const summary = summaryData.html;
    let summaryStyle = 'background:rgba(251,191,36,0.1); border-left:3px solid var(--accent-orange);';
    if (summaryData.type === 'info') summaryStyle = 'background:rgba(59,130,246,0.1); border-left:3px solid var(--accent-blue);';
    if (summaryData.type === 'urgent') summaryStyle = 'background:rgba(239,68,68,0.1); border-left:3px solid var(--accent-red);';
    
    const notifId = getNotificationId(notif);
    const isResolved = state.resolvedNotifications.has(notifId);
    
    return `
      <div class="notification-item ${isResolved ? 'resolved-notif' : ''}" style="${isResolved ? 'opacity:0.6; filter:grayscale(1);' : ''}">
        <div class="notification-item-header" style="${isResolved ? 'text-decoration:line-through;' : ''}">
          <div style="display:flex; align-items:center; gap:0.5rem;">
            <span class="notification-placa">${notif.placa}</span>
            ${notif.isNew && !isResolved ? `<span style="font-size:0.65rem; background:var(--accent-red); color:white; padding:0.15rem 0.4rem; border-radius:10px; font-weight:bold; animation: pulse 2s infinite;">NUEVA${notif.firstSeenAt ? ' (' + timeAgo(notif.firstSeenAt) + ')' : ''}</span>` : ''}
          </div>
          <span class="notification-date">${formatDate(notif.scrapedAt)}</span>
        </div>
        <div class="notification-content" style="${isResolved ? 'text-decoration:line-through;' : ''}">${content}</div>
        ${links.length > 0 ? `
          <div class="notification-links">
            ${links.map(l => `
              <a href="${l.url}" target="_blank" class="notification-link">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                ${l.text || 'Descargar'}
              </a>
            `).join('')}
          </div>
        ` : ''}
        <div style="display:flex; gap:0.5rem; margin-top:0.5rem;">
          <a href="${ANM_NOTIFICATIONS_URL}?field_pla_tit_min_value=${encodeURIComponent(notif.placa)}" target="_blank" class="anm-link-btn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
            Ver en ANM
          </a>
          <button class="resolve-btn" data-id="${notifId}" style="display:inline-flex; align-items:center; gap:0.25rem; padding:0.4rem 0.8rem; background:rgba(16,185,129,0.1); color:var(--accent-green); text-decoration:none; border-radius:4px; font-size:0.85rem; font-weight:600; border:1px solid rgba(16,185,129,0.2); cursor:pointer;">
            ${isResolved ? '✅ Marcar como pendiente' : '✅ Marcar como resuelto'}
          </button>
        </div>
        ${summary ? `
          <div class="notification-summary" style="${summaryStyle} margin-top:1rem; padding:0.75rem; border-radius:4px; font-size:0.85rem; color:var(--text);">
            <h5 style="margin:0 0 0.5rem 0; font-size:0.8rem; text-transform:uppercase; opacity:0.8;">📋 Análisis</h5>
            <p style="margin:0;">${summary}</p>
          </div>
        ` : ''}
      </div>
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
      <p class="mono" style="font-size:1.3rem; color:var(--accent-amber); font-weight:700">${placa}</p>
    </div>
  `;
  
  if (result) {
    content += `
      <div class="modal-section">
        <h4>Estado del Escaneo</h4>
        <p>Último escaneo: ${formatDate(result.scrapedAt)}</p>
        <p>Notificaciones: ${result.hasNotifications ? `<span style="color:var(--accent-red);font-weight:600">⚠️ ${result.notifications?.length || 0} encontrada(s)</span>` : '<span style="color:var(--accent-green)">✅ Sin notificaciones</span>'}</p>
      </div>
    `;
    
    if (result.notifications && result.notifications.length > 0) {
      const totalCount = result.notifications.length;
      const resueltosCount = result.notifications.filter(n => state.resolvedNotifications.has(getNotificationId({ ...n, placa }))).length;
      const pendientesCount = totalCount - resueltosCount;
      const nuevosCount = result.notifications.filter(n => n.isNew && !state.resolvedNotifications.has(getNotificationId({ ...n, placa }))).length;

      content += `
        <div class="modal-section" style="display:flex; gap:1rem; margin-bottom:1rem; background:var(--surface-light); padding:1rem; border-radius:8px;">
          <div style="display:flex; align-items:center; gap:0.5rem; font-weight:bold; color:var(--accent-red);">🔴 Pendientes: ${pendientesCount}</div>
          <div style="display:flex; align-items:center; gap:0.5rem; font-weight:bold; color:var(--accent-amber);">🟡 Nuevos: ${nuevosCount}</div>
          <div style="display:flex; align-items:center; gap:0.5rem; font-weight:bold; color:var(--accent-green);">🟢 Resueltos: ${resueltosCount}</div>
        </div>
        <div class="modal-section">
          <h4>Notificaciones Detectadas</h4>
          ${[...result.notifications].sort((a, b) => {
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
              .map(([k, v]) => `<strong>${k}:</strong> ${v}`)
              .join('<br>');
              
            // Extract links for this specific notification
            const nLinks = [];
            Object.entries(n).forEach(([k, v]) => {
              if ((k.includes('_url') || k.includes('_link')) && v) {
                nLinks.push({ text: k.replace('_url', '').replace('_link', ''), url: v });
              }
            });
            if (n.links) n.links.forEach(l => nLinks.push(l));
              
              const notifId = getNotificationId({ ...n, placa });
              const isResolved = state.resolvedNotifications.has(notifId);
              
              let block = `<div class="notification-item-block" style="padding:1rem; background:rgba(239,68,68,0.05); border-radius:8px; margin-bottom:1rem; border-left: 4px solid var(--accent-amber); transition: all 0.3s ease; ${isResolved ? 'opacity:0.5; filter:grayscale(1); border-left-color:var(--text-secondary);' : ''}">`;
              block += `<div style="font-size:0.9rem; color:var(--text-secondary); line-height:1.6; margin-bottom: 0.75rem; transition: all 0.3s ease; ${isResolved ? 'text-decoration:line-through;' : ''}">${text}</div>`;
              
              if (nLinks.length > 0) {
              block += `<div style="display:flex; flex-wrap:wrap; gap:0.5rem; margin-top:0.5rem;">`;
              nLinks.forEach(l => {
                block += `
                  <a href="${l.url}" target="_blank" style="display:inline-flex; align-items:center; gap:0.25rem; padding:0.4rem 0.8rem; background:rgba(245,158,11,0.1); color:var(--accent-amber); text-decoration:none; border-radius:4px; font-size:0.85rem; font-weight:600; border:1px solid rgba(245,158,11,0.2); transition:all 0.2s;">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    Descargar ${l.text || 'Documento'}
                  </a>
                `;
              });
              
              block += `
                <button class="resolve-btn-modal" data-id="${notifId}" data-placa="${placa}" style="display:inline-flex; align-items:center; gap:0.25rem; padding:0.4rem 0.8rem; background:rgba(16,185,129,0.1); color:var(--accent-green); text-decoration:none; border-radius:4px; font-size:0.85rem; font-weight:600; border:1px solid rgba(16,185,129,0.2); cursor:pointer;">
                  ${isResolved ? '✅ Marcar como pendiente' : '✅ Marcar como resuelto'}
                </button>
              </div>`;
              }
              // Generate summary for this specific notification
              const summaryData = generateSummary(n);
              let summaryStyle = 'background:rgba(251,191,36,0.1); border-left:3px solid var(--accent-orange);';
              if (summaryData.type === 'info') summaryStyle = 'background:rgba(59,130,246,0.1); border-left:3px solid var(--accent-blue);';
              if (summaryData.type === 'urgent') summaryStyle = 'background:rgba(239,68,68,0.1); border-left:3px solid var(--accent-red);';
              
              block += `
                <div style="${summaryStyle} margin-top:1rem; padding:0.75rem; border-radius:4px; font-size:0.85rem; color:var(--text); transition: all 0.3s ease; ${isResolved ? 'opacity:0.5; filter:grayscale(1);' : ''}">
                  <h5 style="margin:0 0 0.5rem 0; font-size:0.8rem; text-transform:uppercase; opacity:0.8;">📋 Análisis / Qué hacer</h5>
                  <p style="margin:0;">${summaryData.html}</p>
                </div>
              `;
              
              block += `</div>`;
              return block;
            }).join('')}
          </div>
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
}

function hideProgress() {
  document.getElementById('progress-overlay').style.display = 'none';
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
  
  // Close sidebar on mobile
  document.getElementById('sidebar').classList.remove('open');
}

// ═══════════════════════════════════════
// Initialization
// ═══════════════════════════════════════

async function init() {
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
  
  // Initial renders
  renderTitlesGrid();
  updateStats();
  
  // Hide loading, show app
  loadingStatus.textContent = '¡Listo!';
  await new Promise(r => setTimeout(r, 300));
  
  document.getElementById('loading-screen').classList.add('fade-out');
  setTimeout(() => {
    document.getElementById('loading-screen').style.display = 'none';
    document.getElementById('main-app').classList.remove('hidden');
  }, 600);
  
  // Bind events
  bindEvents();
}

function bindEvents() {
  // Navigation
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      switchView(btn.dataset.view);
    });
  });
  
  // Mobile menu toggle
  document.getElementById('menu-toggle').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });
  
  // Scan all
  document.getElementById('scan-all-btn').addEventListener('click', scrapeAll);
  document.getElementById('refresh-btn').addEventListener('click', scrapeAll);
  
  // Cancel scan
  document.getElementById('progress-cancel').addEventListener('click', cancelScan);
  
  // Quick search
  document.getElementById('quick-search-btn').addEventListener('click', () => {
    const panel = document.getElementById('quick-search-panel');
    panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
    if (panel.style.display === 'block') {
      document.getElementById('quick-search-input').focus();
    }
  });
  
  document.getElementById('quick-search-close').addEventListener('click', () => {
    document.getElementById('quick-search-panel').style.display = 'none';
    document.getElementById('quick-search-input').value = '';
    document.getElementById('filter-etapa').value = '';
    document.getElementById('filter-clasi').value = '';
    document.getElementById('filter-tipo').value = '';
    renderTitlesGrid();
  });
  
  document.getElementById('quick-search-input').addEventListener('input', () => {
    renderTitlesGrid();
  });
  
  document.querySelectorAll('.filter-dropdown').forEach(dropdown => {
    dropdown.addEventListener('change', () => {
      renderTitlesGrid();
    });
  });
  
  document.querySelectorAll('.dash-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const type = e.target.dataset.filterType;
      // Remove active from all buttons of same type
      document.querySelectorAll(`.dash-btn[data-filter-type="${type}"]`).forEach(b => b.classList.remove('active'));
      // Add active to clicked
      e.target.classList.add('active');
      renderTitlesGrid();
    });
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
  document.getElementById('modal-close').addEventListener('click', () => {
    document.getElementById('detail-modal').style.display = 'none';
  });
  
  document.getElementById('detail-modal').addEventListener('click', (e) => {
    if (e.target === document.getElementById('detail-modal')) {
      document.getElementById('detail-modal').style.display = 'none';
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
      document.getElementById('detail-modal').style.display = 'none';
      document.getElementById('quick-search-panel').style.display = 'none';
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
      e.preventDefault();
      const panel = document.getElementById('quick-search-panel');
      panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
      if (panel.style.display === 'block') {
        document.getElementById('quick-search-input').focus();
      }
    }
  });
}

// Start the app
document.addEventListener('DOMContentLoaded', init);

// Custom Initializations and Event Listeners
state.currentMineralFilter = 'todos';
state.notifYearFilter = '';

document.addEventListener('DOMContentLoaded', () => {
  // Sidebar Toggle
  document.getElementById('menu-toggle')?.addEventListener('click', () => {
    document.getElementById('sidebar')?.classList.toggle('collapsed');
    document.getElementById('main-app')?.classList.toggle('expanded');
  });

  // Mineral Filter Tabs
  document.querySelectorAll('.subtab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      document.querySelectorAll('.subtab-btn').forEach(b => b.classList.remove('active'));
      e.target.classList.add('active');
      state.currentMineralFilter = e.target.dataset.mineral;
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

  // Year Filter for Notifications
  document.getElementById('filter-notif-year')?.addEventListener('change', (e) => {
    state.notifYearFilter = e.target.value;
    renderNotifications();
  });
});


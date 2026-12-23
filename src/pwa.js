/**
 * ANNA - PWA: instalación desde la página y service worker
 */

let deferredPrompt = null;
let appInstalled = false;

function isStandaloneMode() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.navigator.standalone === true
  );
}

function getPlatform() {
  const ua = navigator.userAgent || '';
  const isIOS =
    /iphone|ipad|ipod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) return 'ios';
  if (/android/i.test(ua)) return 'android';
  return 'desktop';
}

export function syncBodyScrollLock() {
  const sidebar = document.getElementById('sidebar');
  const sidebarOpen =
    Boolean(sidebar?.classList.contains('open')) &&
    !window.matchMedia('(min-width: 768px)').matches;
  const overlayOpen = Array.from(
    document.querySelectorAll('.modal-overlay')
  ).some((el) => window.getComputedStyle(el).display !== 'none');

  document.body.classList.toggle('scroll-locked', sidebarOpen || overlayOpen);
}

// ───────────────────────── Avisos PWA ─────────────────────────

const NOTIFY_PREF_KEY = 'anna_notify_enabled';

export function notificationsSupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getNotificationState() {
  if (!notificationsSupported()) {
    return { supported: false, permission: 'unsupported', enabled: false };
  }
  const permission = Notification.permission;
  const pref = localStorage.getItem(NOTIFY_PREF_KEY);
  return {
    supported: true,
    permission,
    enabled: permission === 'granted' && pref !== '0'
  };
}

export async function requestNotifications() {
  if (!notificationsSupported()) {
    return { supported: false, permission: 'unsupported', enabled: false };
  }
  let permission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      permission = Notification.permission;
    }
  }
  if (permission === 'granted') {
    try {
      localStorage.setItem(NOTIFY_PREF_KEY, '1');
    } catch {
      // localStorage no disponible
    }
  }
  return getNotificationState();
}

export function disableNotifications() {
  try {
    localStorage.setItem(NOTIFY_PREF_KEY, '0');
  } catch {
    // localStorage no disponible
  }
  return getNotificationState();
}

export async function showAppNotification(title, options = {}) {
  if (!notificationsSupported() || Notification.permission !== 'granted') return false;
  const payload = {
    icon: '/icons/anna-icon-192-v3.png',
    badge: '/icons/anna-icon-192-v3.png',
    tag: options.tag || 'anna-update',
    renotify: true,
    data: { url: options.url || '/' },
    ...options
  };
  try {
    if ('serviceWorker' in navigator) {
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 1500))
      ]);
      if (registration?.showNotification) {
        await registration.showNotification(title, payload);
        return true;
      }
    }
    new Notification(title, payload);
    return true;
  } catch (error) {
    console.warn('No se pudo mostrar la notificación:', error);
    return false;
  }
}

export function initPwa() {
  const platform = getPlatform();
  const installButtons = () => Array.from(document.querySelectorAll('[data-install-btn]'));
  const installModal = document.getElementById('install-modal');
  const statusEl = document.getElementById('install-app-status');

  const updateInstallUi = () => {
    const installed = appInstalled || isStandaloneMode();
    const topbarButton = document.getElementById('install-app-btn');

    installButtons().forEach((button) => {
      if (button === topbarButton) {
        // Acceso rápido solo cuando el navegador ofrece instalación nativa.
        button.classList.toggle('hidden', installed || !deferredPrompt);
      } else {
        button.classList.toggle('hidden', installed);
      }
    });

    if (statusEl) {
      if (installed) {
        statusEl.textContent =
          'ANNA ya está instalada en este dispositivo y se abre como una aplicación.';
      } else if (platform === 'ios') {
        statusEl.textContent =
          'Instala ANNA en tu iPhone o iPad desde Safari: toca Instalar ANNA y sigue los pasos para agregarla a la pantalla de inicio.';
      } else {
        statusEl.textContent =
          'Instala ANNA en tu celular o computador para abrirla como una app, a pantalla completa y con acceso directo.';
      }
    }
  };

  const openInstallGuide = () => {
    if (!installModal) return;
    installModal.querySelectorAll('[data-install-platform]').forEach((section) => {
      section.classList.toggle('hidden', section.dataset.installPlatform !== platform);
    });
    installModal.style.display = 'flex';
    syncBodyScrollLock();
  };

  const closeInstallGuide = () => {
    if (!installModal) return;
    installModal.style.display = 'none';
    syncBodyScrollLock();
  };

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      const promptEvent = deferredPrompt;
      deferredPrompt = null;
      updateInstallUi();
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        if (choice?.outcome === 'accepted') {
          appInstalled = true;
        }
        updateInstallUi();
      } catch (error) {
        console.warn('No se pudo mostrar el instalador nativo:', error);
        updateInstallUi();
        openInstallGuide();
      }
      return;
    }

    // iOS Safari y navegadores sin beforeinstallprompt: mostrar instrucciones
    openInstallGuide();
  };

  installButtons().forEach((button) => {
    button.addEventListener('click', handleInstallClick);
  });

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    updateInstallUi();
  });

  window.addEventListener('appinstalled', () => {
    appInstalled = true;
    deferredPrompt = null;
    updateInstallUi();
  });

  window.addEventListener('pageshow', updateInstallUi);

  if (installModal) {
    document.getElementById('install-modal-close')?.addEventListener('click', closeInstallGuide);
    installModal.addEventListener('click', (event) => {
      if (event.target === installModal) closeInstallGuide();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && installModal.style.display !== 'none') {
        closeInstallGuide();
      }
    });
  }

  window
    .matchMedia('(display-mode: standalone)')
    .addEventListener?.('change', updateInstallUi);
  window.addEventListener('resize', syncBodyScrollLock);

  updateInstallUi();

  // Service Worker solo en build de producción (Vercel / Docker / preview)
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    const register = () => {
      navigator.serviceWorker.register('/sw.js').catch((error) => {
        console.warn('No se pudo registrar el service worker:', error);
      });
    };
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }
}

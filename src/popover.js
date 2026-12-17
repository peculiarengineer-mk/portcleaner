/* ============================================================
   PortCleaner — Native Menu Bar Popover Controller (v3)
   Zero inline handlers, full HTML escaping, keyboard-first UX.
   ============================================================ */

const FAVORITES_STORAGE_KEY = 'portcleaner-favorites';
const TOAST_DURATION_MS = 5000;

function escapeHtml(value) {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getDisplayName(portItem) {
  if (!portItem) {
    return 'Unknown';
  }
  const raw = portItem.command || portItem.process || 'Unknown';
  const trimmed = String(raw).trim();
  return trimmed || 'Unknown';
}

function isProtectedPort(portItem) {
  if (!portItem) {
    return false;
  }
  return portItem.protected === true || portItem.killable === false;
}

function makeRowKey(portItem) {
  if (!portItem) {
    return '';
  }
  return `${portItem.port}:${portItem.pid}`;
}

function parseFavorites(raw) {
  const result = new Set();
  if (!raw) {
    return result;
  }
  try {
    const parsed = Array.isArray(raw) ? raw : JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        const portNum = Number(entry);
        if (Number.isInteger(portNum) && portNum > 0 && portNum <= 65535) {
          result.add(portNum);
        }
      }
    }
  } catch {
    // Ignore malformed storage values
  }
  return result;
}

function loadFavorites(storage) {
  const targetStorage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!targetStorage || typeof targetStorage.getItem !== 'function') {
    return new Set();
  }
  try {
    return parseFavorites(targetStorage.getItem(FAVORITES_STORAGE_KEY));
  } catch {
    return new Set();
  }
}

function saveFavorites(favorites, storage) {
  const targetStorage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!targetStorage || typeof targetStorage.setItem !== 'function') {
    return;
  }
  const sorted = Array.from(favorites)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535)
    .sort((a, b) => a - b);
  try {
    targetStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(sorted));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function formatMetaLine(portItem) {
  if (!portItem) {
    return '';
  }
  const parts = [];
  if (portItem.pid !== undefined && portItem.pid !== null && String(portItem.pid).trim() !== '') {
    parts.push(`PID ${portItem.pid}`);
  }
  const mem = portItem.memory !== undefined && portItem.memory !== null
    ? String(portItem.memory).trim()
    : '';
  if (mem && mem !== '0' && mem.toUpperCase() !== 'N/A') {
    parts.push(mem);
  }
  return parts.join(' · ');
}

function matchesQuery(portItem, query) {
  const trimmed = String(query || '').trim().toLowerCase();
  if (!trimmed) {
    return true;
  }
  const normalized = trimmed.startsWith(':') ? trimmed.slice(1) : trimmed;
  if (!normalized) {
    return true;
  }
  const portStr = String(portItem.port ?? '').toLowerCase();
  const pidStr = String(portItem.pid ?? '').toLowerCase();
  const nameStr = getDisplayName(portItem).toLowerCase();
  const processStr = String(portItem.process ?? '').toLowerCase();
  const userStr = String(portItem.user ?? '').toLowerCase();

  return (
    portStr.includes(normalized) ||
    nameStr.includes(normalized) ||
    processStr.includes(normalized) ||
    pidStr.includes(normalized) ||
    userStr.includes(normalized)
  );
}

function groupAndSortPorts(ports, favorites, query = '') {
  const list = Array.isArray(ports) ? ports : [];
  const favSet = favorites instanceof Set ? favorites : parseFavorites(favorites);

  const filtered = list.filter((item) => matchesQuery(item, query));

  const devServers = [];
  const protectedServices = [];

  for (const item of filtered) {
    if (isProtectedPort(item)) {
      protectedServices.push(item);
    } else {
      devServers.push(item);
    }
  }

  const compareItems = (a, b) => {
    const aPinned = favSet.has(Number(a.port)) ? 1 : 0;
    const bPinned = favSet.has(Number(b.port)) ? 1 : 0;
    if (aPinned !== bPinned) {
      return bPinned - aPinned;
    }
    const portDiff = Number(a.port) - Number(b.port);
    if (portDiff !== 0) {
      return portDiff;
    }
    return Number(a.pid || 0) - Number(b.pid || 0);
  };

  devServers.sort(compareItems);
  protectedServices.sort(compareItems);

  return {
    devServers,
    protectedServices,
    allVisible: [...devServers, ...protectedServices]
  };
}

function findQuickFreeTarget(ports, query) {
  const trimmed = String(query || '').trim();
  if (!trimmed) {
    return null;
  }
  const candidate = trimmed.startsWith(':') ? trimmed.slice(1) : trimmed;
  if (!/^\d{1,5}$/.test(candidate)) {
    return null;
  }
  const portNum = Number(candidate);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return null;
  }
  const list = Array.isArray(ports) ? ports : [];
  return list.find((item) => Number(item.port) === portNum) || null;
}

function getRestartCommand(processName, port) {
  const lower = String(processName || '').toLowerCase();
  const safePort = Number.isInteger(Number(port)) ? Number(port) : 3000;

  if (lower.includes('next') || lower.includes('vite') || lower.includes('webpack')) {
    return `npm run dev`;
  }
  if (lower.includes('node')) {
    return `node server.js`;
  }
  if (lower.includes('python') || lower.includes('uvicorn') || lower.includes('gunicorn')) {
    return `python3 -m http.server ${safePort}`;
  }
  if (lower.includes('ruby') || lower.includes('puma') || lower.includes('rails')) {
    return `rails server -p ${safePort}`;
  }
  if (lower.includes('postgres')) {
    return `brew services start postgresql`;
  }
  if (lower.includes('redis')) {
    return `brew services start redis`;
  }
  if (lower.includes('mysql')) {
    return `brew services start mysql`;
  }
  if (lower.includes('mongo')) {
    return `brew services start mongodb-community`;
  }
  if (lower.includes('nginx')) {
    return `brew services start nginx`;
  }
  if (lower.includes('docker')) {
    return `docker start <container>`;
  }
  if (lower.includes('php')) {
    return `php -S localhost:${safePort}`;
  }
  return `# Restart ${String(processName || 'process').trim()} on port ${safePort}`;
}

function initPopoverApp() {
  const searchInput = document.getElementById('popoverSearch');
  const quickFreeBtn = document.getElementById('quickFreeBtn');
  const portListEl = document.getElementById('portList');
  const emptyStateEl = document.getElementById('emptyState');
  const emptyTitleEl = document.getElementById('emptyTitle');
  const emptySubtitleEl = document.getElementById('emptySubtitle');
  const toastEl = document.getElementById('popoverToast');
  const toastTextEl = document.getElementById('toastText');
  const toastCopyBtn = document.getElementById('toastCopyBtn');
  const openMainBtn = document.getElementById('openMainBtn');
  const refreshBtn = document.getElementById('refreshBtn');
  const prefsBtn = document.getElementById('prefsBtn');

  if (!searchInput || !portListEl) {
    return;
  }

  let allPorts = [];
  let visiblePorts = [];
  let favorites = loadFavorites();
  let searchQuery = '';
  let activeIndex = -1;
  let confirmingKey = null;
  let stoppingKeys = new Set();
  let currentThemePref = 'system';
  let toastTimer = null;
  let pendingRestartCmd = '';
  let isLoading = false;

  function applyTheme(theme = 'system') {
    currentThemePref = theme || 'system';
    const prefersDark = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = currentThemePref === 'dark' || (currentThemePref === 'system' && prefersDark);
    document.body.classList.toggle('dark-theme', isDark);
  }

  async function initTheme() {
    applyTheme('system');
    if (typeof window.matchMedia === 'function') {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', () => {
          if (currentThemePref === 'system') {
            applyTheme('system');
          }
        });
      }
    }
    try {
      if (window.electronAPI && typeof window.electronAPI.getPreferences === 'function') {
        const prefs = await window.electronAPI.getPreferences();
        if (prefs && prefs.theme) {
          applyTheme(prefs.theme);
        }
      }
    } catch {
      // Keep system theme fallback
    }
  }

  function focusSearch(selectAll = false) {
    searchInput.focus();
    if (selectAll && searchInput.value) {
      searchInput.select();
    }
  }

  function updateQuickFreeButton() {
    const target = findQuickFreeTarget(allPorts, searchQuery);
    if (!target) {
      quickFreeBtn.hidden = true;
      quickFreeBtn.textContent = '';
      quickFreeBtn.removeAttribute('data-port');
      return;
    }
    const portNum = Number(target.port);
    quickFreeBtn.textContent = `Free :${portNum} ↵`;
    quickFreeBtn.setAttribute('data-port', String(portNum));
    quickFreeBtn.setAttribute('aria-label', `Free port ${portNum}`);
    quickFreeBtn.hidden = false;
  }

  function renderRowMarkup(item, index) {
    const rowKey = makeRowKey(item);
    const portNum = Number(item.port);
    const displayName = getDisplayName(item);
    const metaLine = formatMetaLine(item);
    const isProtected = isProtectedPort(item);
    const isPinned = favorites.has(portNum);
    const isActive = index === activeIndex;
    const isConfirming = isProtected && confirmingKey === rowKey;
    const isStopping = stoppingKeys.has(rowKey);

    const safeKey = escapeHtml(rowKey);
    const safePort = escapeHtml(portNum);
    const safeName = escapeHtml(displayName);
    const safeMeta = escapeHtml(metaLine);

    const rowClasses = ['port-row'];
    if (isActive) rowClasses.push('is-active');
    if (isProtected) rowClasses.push('is-protected');
    if (isStopping) rowClasses.push('is-stopping');

    let actionsMarkup = '';
    if (isProtected) {
      if (isConfirming) {
        actionsMarkup = `
          <button type="button" class="confirm-cancel-pill" data-action="cancel-confirm" data-key="${safeKey}">Cancel</button>
          <button type="button" class="confirm-stop-pill" data-action="confirm-stop" data-key="${safeKey}">Confirm Stop</button>
        `;
      } else {
        actionsMarkup = `
          <button type="button" class="protected-pill" data-action="arm-protected" data-key="${safeKey}" title="Protected system service — click to confirm stop">
            <svg class="protected-lock-icon" width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.5" stroke="currentColor" stroke-width="1.4"/>
              <path d="M5.5 7.25V5.25a2.5 2.5 0 0 1 5 0v2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
            </svg>
            <span>Protected</span>
          </button>
        `;
      }
    } else {
      actionsMarkup = `
        <button type="button" class="stop-pill" data-action="stop" data-key="${safeKey}">Stop</button>
      `;
    }

    return `
      <div
        class="${rowClasses.join(' ')}"
        role="option"
        aria-selected="${isActive ? 'true' : 'false'}"
        data-key="${safeKey}"
        data-index="${index}"
      >
        <div class="row-left">
          <button
            type="button"
            class="pin-btn${isPinned ? ' is-pinned' : ''}"
            data-action="toggle-pin"
            data-port="${safePort}"
            aria-pressed="${isPinned ? 'true' : 'false'}"
            aria-label="${isPinned ? `Unpin port ${safePort}` : `Pin port ${safePort}`}"
            title="${isPinned ? 'Unpin port' : 'Pin port to top'}"
          >${isPinned ? '★' : '☆'}</button>
          <button
            type="button"
            class="port-pill"
            data-action="open-url"
            data-port="${safePort}"
            title="Open http://localhost:${safePort}"
            aria-label="Open localhost port ${safePort} in browser"
          >
            <span>:${safePort}</span>
            <span class="port-pill-arrow" aria-hidden="true">↗</span>
          </button>
        </div>

        <div class="row-meta">
          <div class="process-name" title="${safeName}">${safeName}</div>
          ${safeMeta ? `<div class="process-sub">${safeMeta}</div>` : ''}
        </div>

        <div class="row-actions">
          ${actionsMarkup}
        </div>
      </div>
    `;
  }

  function render(options = {}) {
    const { focusCancelKey = null } = options;
    const grouped = groupAndSortPorts(allPorts, favorites, searchQuery);
    visiblePorts = grouped.allVisible;

    if (confirmingKey && !visiblePorts.some((item) => makeRowKey(item) === confirmingKey)) {
      confirmingKey = null;
    }

    if (visiblePorts.length === 0) {
      activeIndex = -1;
    } else if (activeIndex >= visiblePorts.length) {
      activeIndex = visiblePorts.length - 1;
    }

    updateQuickFreeButton();

    if (visiblePorts.length === 0) {
      portListEl.innerHTML = '';
      portListEl.hidden = true;
      emptyStateEl.hidden = false;
      if (isLoading) {
        emptyTitleEl.textContent = 'Scanning ports…';
        emptySubtitleEl.textContent = 'Checking active local listeners.';
      } else if (searchQuery.trim()) {
        emptyTitleEl.textContent = 'No matching ports';
        emptySubtitleEl.textContent = 'Try another port number or process name.';
      } else {
        emptyTitleEl.textContent = 'No active ports';
        emptySubtitleEl.textContent = 'Listening local ports will appear here.';
      }
      return;
    }

    emptyStateEl.hidden = true;
    portListEl.hidden = false;

    const chunks = [];
    let runningIndex = 0;

    if (grouped.devServers.length > 0) {
      chunks.push('<div class="section-header" role="presentation">DEV SERVERS</div>');
      for (const item of grouped.devServers) {
        chunks.push(renderRowMarkup(item, runningIndex));
        runningIndex += 1;
      }
    }

    if (grouped.protectedServices.length > 0) {
      chunks.push('<div class="section-header" role="presentation">PROTECTED SERVICES</div>');
      for (const item of grouped.protectedServices) {
        chunks.push(renderRowMarkup(item, runningIndex));
        runningIndex += 1;
      }
    }

    portListEl.innerHTML = chunks.join('');

    if (focusCancelKey) {
      const cancelBtn = portListEl.querySelector(
        `.confirm-cancel-pill[data-key="${CSS.escape(focusCancelKey)}"]`
      );
      if (cancelBtn) {
        cancelBtn.focus();
      }
    }
  }

  function showToast({ html, isError = false, restartCmd = '' }) {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    pendingRestartCmd = restartCmd || '';
    toastTextEl.innerHTML = html;
    toastEl.classList.toggle('is-error', isError);

    if (pendingRestartCmd) {
      toastCopyBtn.textContent = 'Copy restart cmd';
      toastCopyBtn.hidden = false;
    } else {
      toastCopyBtn.hidden = true;
    }

    toastEl.hidden = false;
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
      toastTimer = null;
    }, TOAST_DURATION_MS);
  }

  function armProtectedConfirm(portItem) {
    const key = makeRowKey(portItem);
    confirmingKey = key;
    const idx = visiblePorts.findIndex((item) => makeRowKey(item) === key);
    if (idx !== -1) {
      activeIndex = idx;
    }
    render({ focusCancelKey: key });
    scrollActiveRowIntoView();
  }

  function cancelProtectedConfirm() {
    if (!confirmingKey) {
      return;
    }
    confirmingKey = null;
    render();
    focusSearch();
  }

  async function executeStop(portItem) {
    if (!portItem || !window.api || typeof window.api.stopProcess !== 'function') {
      return;
    }
    const key = makeRowKey(portItem);
    if (stoppingKeys.has(key)) {
      return;
    }

    const displayName = getDisplayName(portItem);
    const portNum = Number(portItem.port);

    stoppingKeys.add(key);
    confirmingKey = null;
    render();

    try {
      const result = await window.api.stopProcess(portItem.pid, displayName, portNum, false, true);
      if (result && result.success) {
        allPorts = allPorts.filter((item) => makeRowKey(item) !== key);
        if (findQuickFreeTarget([portItem], searchQuery)) {
          searchQuery = '';
          searchInput.value = '';
        }
        const safePort = escapeHtml(portNum);
        const safeName = escapeHtml(displayName);
        showToast({
          html: `<span class="toast-check" aria-hidden="true">✓</span>Freed :${safePort} (${safeName})`,
          isError: false,
          restartCmd: getRestartCommand(displayName, portNum)
        });
        render();
        loadPorts({ silent: true });
      } else {
        const errMsg = escapeHtml((result && result.error) || 'Could not stop process');
        showToast({
          html: `Failed to stop :${escapeHtml(portNum)} — ${errMsg}`,
          isError: true
        });
      }
    } catch (err) {
      const errMsg = escapeHtml((err && err.message) || 'Unexpected error');
      showToast({
        html: `Failed to stop :${escapeHtml(portNum)} — ${errMsg}`,
        isError: true
      });
    } finally {
      stoppingKeys.delete(key);
      render();
    }
  }

  function triggerQuickFree() {
    const target = findQuickFreeTarget(allPorts, searchQuery);
    if (!target) {
      return false;
    }
    if (isProtectedPort(target)) {
      armProtectedConfirm(target);
      return true;
    }
    executeStop(target);
    return true;
  }

  function scrollActiveRowIntoView() {
    if (activeIndex < 0) {
      return;
    }
    const activeRow = portListEl.querySelector(`.port-row[data-index="${activeIndex}"]`);
    if (activeRow && typeof activeRow.scrollIntoView === 'function') {
      activeRow.scrollIntoView({ block: 'nearest' });
    }
  }

  function moveActiveIndex(delta) {
    if (visiblePorts.length === 0) {
      return;
    }
    if (activeIndex < 0) {
      activeIndex = delta > 0 ? 0 : visiblePorts.length - 1;
    } else {
      activeIndex = Math.max(0, Math.min(visiblePorts.length - 1, activeIndex + delta));
    }
    render();
    scrollActiveRowIntoView();
  }

  function togglePin(portNum) {
    const parsed = Number(portNum);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      return;
    }
    if (favorites.has(parsed)) {
      favorites.delete(parsed);
    } else {
      favorites.add(parsed);
    }
    saveFavorites(favorites);
    render();
  }

  async function loadPorts(options = {}) {
    const { silent = false } = options;
    if (!window.api || typeof window.api.getAllPorts !== 'function') {
      return;
    }
    if (!silent) {
      isLoading = true;
      refreshBtn.classList.add('is-spinning');
      if (allPorts.length === 0) {
        render();
      }
    }
    try {
      const response = await window.api.getAllPorts();
      if (response && response.success && Array.isArray(response.data)) {
        allPorts = response.data;
      } else if (Array.isArray(response)) {
        allPorts = response;
      }
    } catch {
      // Preserve last known ports on transient error
    } finally {
      isLoading = false;
      refreshBtn.classList.remove('is-spinning');
      favorites = loadFavorites();
      render();
    }
  }

  // Event listeners
  searchInput.addEventListener('input', (event) => {
    searchQuery = event.target.value;
    activeIndex = 0;
    render();
  });

  quickFreeBtn.addEventListener('click', () => {
    triggerQuickFree();
  });

  portListEl.addEventListener('click', (event) => {
    const actionBtn = event.target.closest('button[data-action]');
    if (actionBtn) {
      const action = actionBtn.getAttribute('data-action');
      const key = actionBtn.getAttribute('data-key');
      const portAttr = actionBtn.getAttribute('data-port');

      if (action === 'toggle-pin') {
        togglePin(portAttr);
        return;
      }
      if (action === 'open-url') {
        const portNum = Number(portAttr);
        if (Number.isInteger(portNum) && window.api && typeof window.api.openPortUrl === 'function') {
          window.api.openPortUrl(portNum);
        }
        return;
      }

      const item = visiblePorts.find((p) => makeRowKey(p) === key);
      if (!item) {
        return;
      }

      if (action === 'stop' || action === 'confirm-stop') {
        executeStop(item);
      } else if (action === 'arm-protected') {
        armProtectedConfirm(item);
      } else if (action === 'cancel-confirm') {
        cancelProtectedConfirm();
      }
      return;
    }

    const row = event.target.closest('.port-row[data-index]');
    if (row) {
      const idx = Number(row.getAttribute('data-index'));
      if (Number.isInteger(idx)) {
        activeIndex = idx;
        render();
      }
    }
  });

  toastCopyBtn.addEventListener('click', async () => {
    if (!pendingRestartCmd) {
      return;
    }
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(pendingRestartCmd);
      }
      toastCopyBtn.textContent = 'Copied';
    } catch {
      toastCopyBtn.textContent = 'Copy failed';
    }
  });

  openMainBtn.addEventListener('click', () => {
    if (window.api && typeof window.api.openMainWindow === 'function') {
      window.api.openMainWindow();
    }
  });

  refreshBtn.addEventListener('click', () => {
    loadPorts();
  });

  prefsBtn.addEventListener('click', () => {
    if (window.electronAPI && typeof window.electronAPI.openPreferences === 'function') {
      window.electronAPI.openPreferences();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveActiveIndex(1);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveActiveIndex(-1);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      if (confirmingKey) {
        cancelProtectedConfirm();
      } else if (searchQuery.length > 0) {
        searchQuery = '';
        searchInput.value = '';
        activeIndex = visiblePorts.length > 0 ? 0 : -1;
        render();
        focusSearch();
      } else if (window.api && typeof window.api.hidePopover === 'function') {
        window.api.hidePopover();
      }
      return;
    }

    if (event.key === 'Enter') {
      if (event.metaKey) {
        event.preventDefault();
        const target = (activeIndex >= 0 && visiblePorts[activeIndex])
          || findQuickFreeTarget(allPorts, searchQuery);
        if (target && window.api && typeof window.api.openPortUrl === 'function') {
          window.api.openPortUrl(Number(target.port));
        }
        return;
      }

      // Allow focused inline action buttons (Cancel, Confirm Stop, Stop, etc.) to trigger naturally
      const activeEl = document.activeElement;
      if (activeEl && activeEl.tagName === 'BUTTON' && activeEl !== quickFreeBtn) {
        return;
      }

      const quickTarget = findQuickFreeTarget(allPorts, searchQuery);
      if (quickTarget && (activeEl === searchInput || activeEl === quickFreeBtn)) {
        event.preventDefault();
        triggerQuickFree();
        return;
      }

      if (activeIndex >= 0 && visiblePorts[activeIndex]) {
        event.preventDefault();
        const activeItem = visiblePorts[activeIndex];
        if (isProtectedPort(activeItem)) {
          armProtectedConfirm(activeItem);
        } else {
          executeStop(activeItem);
        }
      }
    }
  });

  if (window.electronAPI && typeof window.electronAPI.receive === 'function') {
    window.electronAPI.receive('preferences-updated', (prefs) => {
      if (prefs && prefs.theme) {
        applyTheme(prefs.theme);
      }
    });

    window.electronAPI.receive('popover-opened', () => {
      confirmingKey = null;
      favorites = loadFavorites();
      focusSearch(true);
      loadPorts();
    });

    window.electronAPI.receive('ports-updated', (ports) => {
      if (Array.isArray(ports)) {
        allPorts = ports;
        render();
      } else {
        loadPorts({ silent: true });
      }
    });
  }

  initTheme();
  focusSearch();
  loadPorts();
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', initPopoverApp);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    FAVORITES_STORAGE_KEY,
    escapeHtml,
    getDisplayName,
    isProtectedPort,
    makeRowKey,
    parseFavorites,
    loadFavorites,
    saveFavorites,
    formatMetaLine,
    matchesQuery,
    groupAndSortPorts,
    findQuickFreeTarget,
    getRestartCommand
  };
}

// PortCleaner — Main Window Renderer (v3 HIG & WCAG 2.2)

// Initialize Web Worker for background port processing
let workerManager = null;

try {
  const workerScript = document.createElement('script');
  workerScript.src = 'utils/workerManager.js';
  workerScript.onload = () => {
    try {
      workerManager = new WorkerManager();
    } catch (error) {
      console.warn('Worker manager initialization failed, using main thread:', error);
      workerManager = null;
    }
  };
  workerScript.onerror = () => {
    workerManager = null;
  };
  if (document.head && typeof document.head.appendChild === 'function') {
    document.head.appendChild(workerScript);
  }
} catch (error) {
  workerManager = null;
}

// HTML escaping helper to prevent XSS in template strings
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Process name matching helper (exact parity with src/utils/portManager.js)
function matchesProcessName(processName, candidate) {
  if (!processName || !candidate) return false;
  const p = String(processName).toLowerCase();
  const c = String(candidate).toLowerCase();
  if (p === c) return true;
  if (p.split(/[\\/]/).pop() === c) return true;
  return p.split(/[\\/.]+/).filter(Boolean).includes(c);
}

const PROTECTED_PROCESSES = [
  'kernel_task', 'launchd', 'systemd', 'init',
  'WindowServer', 'loginwindow', 'csrss.exe',
  'winlogon.exe', 'services.exe', 'lsass.exe',
  'svchost.exe', 'explorer.exe', 'finder',
  'postgres', 'postgresql', 'mysql', 'mysqld',
  'mongod', 'mongodb', 'redis-server', 'redis',
  'docker', 'dockerd', 'containerd',
  'nginx', 'apache', 'httpd'
];

const CRITICAL_PORTS = {
  22: 'SSH',
  80: 'HTTP',
  443: 'HTTPS',
  3306: 'MySQL',
  5432: 'PostgreSQL',
  27017: 'MongoDB',
  6379: 'Redis'
};

const HIDDEN_SYSTEM_PROCESSES = [
  'kernel_task', 'launchd', 'systemd', 'init',
  'WindowServer', 'loginwindow', 'mDNSResponder',
  'rapportd', 'ControlCenter', 'AirPlayXPCHelper',
  'sharingd', 'bluetoothd', 'cupsd', 'avahi-daemon',
  'coreservicesd', 'spotlightd', 'mds', 'mdworker',
  'nsurlsessiond', 'finder'
];

const FAVORITES_STORAGE_KEY = 'portcleaner-favorites';
const HISTORY_STORAGE_KEY = 'portcleaner-history';
const MAX_HISTORY_ITEMS = 30;

function getProcessDisplayName(port) {
  if (!port) return 'Unknown';
  return port.command || port.process || 'Unknown';
}

function getPortKey(port) {
  return `${port.pid}:${port.port}`;
}

function isPortProtected(port) {
  if (!port) return false;
  if (port.protected === true || port.isProtected === true) return true;
  const portNum = Number(port.port);
  if (portNum > 0 && portNum < 1024) return true;
  if (CRITICAL_PORTS[portNum]) return true;
  const name = getProcessDisplayName(port);
  return PROTECTED_PROCESSES.some((candidate) => matchesProcessName(name, candidate));
}

function getProtectionReason(port) {
  if (!port) return '';
  const reasons = [];
  const portNum = Number(port.port);
  const name = getProcessDisplayName(port);

  if (CRITICAL_PORTS[portNum]) {
    reasons.push(`${CRITICAL_PORTS[portNum]} service port (:${portNum})`);
  } else if (portNum > 0 && portNum < 1024) {
    reasons.push(`Privileged system port (:${portNum})`);
  }

  if (['postgres', 'postgresql', 'mysql', 'mysqld', 'mongod', 'mongodb', 'redis-server', 'redis']
    .some((p) => matchesProcessName(name, p))) {
    reasons.push('Database service — stopping abruptly may risk unsaved data.');
  } else if (['docker', 'dockerd', 'containerd', 'nginx', 'apache', 'httpd']
    .some((p) => matchesProcessName(name, p))) {
    reasons.push('Shared infrastructure service.');
  } else if (PROTECTED_PROCESSES.some((p) => matchesProcessName(name, p))) {
    reasons.push('Protected system process.');
  }

  return reasons.join(' ') || 'Protected process requiring confirmation.';
}

function isPortHidden(port) {
  if (!port) return false;
  if (port.hidden === true) return true;
  const name = getProcessDisplayName(port);
  if (HIDDEN_SYSTEM_PROCESSES.some((p) => matchesProcessName(name, p))) return true;
  if (name.startsWith('.') || name.toLowerCase().startsWith('com.apple.')) return true;
  return false;
}

function getGracefulStopCommand(port) {
  if (!port) return '';
  const name = getProcessDisplayName(port);
  if (matchesProcessName(name, 'postgres') || matchesProcessName(name, 'postgresql')) {
    return 'brew services stop postgresql';
  }
  if (matchesProcessName(name, 'redis') || matchesProcessName(name, 'redis-server')) {
    return 'redis-cli shutdown';
  }
  if (matchesProcessName(name, 'nginx')) {
    return 'nginx -s quit';
  }
  return `kill -15 ${port.pid}`;
}

function getRestartCommand(port) {
  const name = getProcessDisplayName(port).toLowerCase();
  const portNum = Number(port.port);
  if (name.includes('next')) return `npx next dev -p ${portNum}`;
  if (name.includes('vite')) return `npx vite --port ${portNum}`;
  if (name.includes('uvicorn')) return `uvicorn main:app --reload --port ${portNum}`;
  if (name.includes('python')) return `python3 -m http.server ${portNum}`;
  if (name.includes('ruby') || name.includes('puma')) return `rails server -p ${portNum}`;
  if (name.includes('go')) return 'go run .';
  if (name.includes('postgres')) return 'brew services start postgresql';
  if (name.includes('redis')) return 'brew services start redis';
  if (name.includes('mysql')) return 'brew services start mysql';
  if (name.includes('node')) return 'npm run dev';
  return `${getProcessDisplayName(port)} # port ${portNum}`;
}

function formatMemory(memory) {
  if (!memory || memory === '0' || memory === '0 KB' || memory === '0 B') return '';
  return String(memory).trim();
}

function formatMetaLine(port) {
  const parts = [`PID ${port.pid}`];
  const mem = formatMemory(port.memory);
  if (mem) parts.push(mem);
  const cpuVal = parseFloat(port.cpu);
  if (Number.isFinite(cpuVal) && cpuVal > 5) {
    parts.push(`${cpuVal.toFixed(1)}% CPU`);
  }
  return parts.join(' · ');
}

function formatRelativeTime(timestamp) {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ago`;
}

// ================================================================
// Main Application Initialization
// ================================================================
document.addEventListener('DOMContentLoaded', () => {
  // DOM references
  const searchInput = document.getElementById('searchInput');
  const clearSearchBtn = document.getElementById('clearSearchBtn');
  const commandKbd = document.getElementById('commandKbd');
  const freePortPill = document.getElementById('freePortPill');
  const freePortPillLabel = document.getElementById('freePortPillLabel');

  const errorBanner = document.getElementById('errorBanner');
  const errorBannerMessage = document.getElementById('errorBannerMessage');
  const dismissErrorBanner = document.getElementById('dismissErrorBanner');

  const tabButtons = Array.from(document.querySelectorAll('.seg-tab'));
  const tabCountDev = document.getElementById('tabCountDev');
  const tabCountPinned = document.getElementById('tabCountPinned');
  const tabCountAll = document.getElementById('tabCountAll');

  const skeletonLoader = document.getElementById('skeletonLoader');
  const portsList = document.getElementById('portsList');
  const emptyState = document.getElementById('emptyState');
  const emptyStateTitle = document.getElementById('emptyStateTitle');
  const emptyStateMessage = document.getElementById('emptyStateMessage');
  const clearFiltersBtn = document.getElementById('clearFiltersBtn');

  const historyBtn = document.getElementById('historyBtn');
  const preferencesBtn = document.getElementById('preferencesBtn');
  const themeToggle = document.getElementById('themeToggle');

  const autoRefreshToggle = document.getElementById('autoRefreshToggle');
  const refreshIntervalSelect = document.getElementById('refreshInterval');
  const liveIndicator = document.getElementById('liveIndicator');
  const activePortCountEl = document.getElementById('activePortCount');

  const drawerBackdrop = document.getElementById('drawerBackdrop');
  const inspectorDrawer = document.getElementById('inspectorDrawer');
  const inspectorTitle = document.getElementById('inspectorTitle');
  const inspectorStatusPill = document.getElementById('inspectorStatusPill');
  const inspectorPid = document.getElementById('inspectorPid');
  const inspectorUser = document.getElementById('inspectorUser');
  const inspectorCpu = document.getElementById('inspectorCpu');
  const inspectorMemory = document.getElementById('inspectorMemory');
  const inspectorProtection = document.getElementById('inspectorProtection');
  const inspectorProtectionReason = document.getElementById('inspectorProtectionReason');
  const inspectorOpenUrlBtn = document.getElementById('inspectorOpenUrlBtn');
  const inspectorOpenUrlLabel = document.getElementById('inspectorOpenUrlLabel');
  const inspectorCopyStopBtn = document.getElementById('inspectorCopyStopBtn');
  const inspectorCopyStopLabel = document.getElementById('inspectorCopyStopLabel');
  const inspectorForceStopBtn = document.getElementById('inspectorForceStopBtn');
  const inspectorCloseBtn = document.getElementById('inspectorCloseBtn');

  const historyDrawer = document.getElementById('historyDrawer');
  const historyList = document.getElementById('historyList');
  const clearHistoryBtn = document.getElementById('clearHistoryBtn');
  const historyCloseBtn = document.getElementById('historyCloseBtn');

  const toastContainer = document.getElementById('toastContainer');
  const srAnnouncements = document.getElementById('srAnnouncements');

  // Application state
  let allPorts = [];
  let visiblePorts = [];
  let activeTab = 'dev';
  let searchQuery = '';
  let matchedCommandPort = null;
  let confirmingPortKey = null;
  let selectedRowKey = null;
  let inspectedPort = null;
  let stoppingKeys = new Set();
  let autoRefreshTimer = null;
  let isRefreshing = false;
  let hasLoadedOnce = false;

  let favorites = loadFavorites();
  let stoppedHistory = loadHistory();

  // ----------------------------------------------------------------
  // Persistence helpers
  // ----------------------------------------------------------------
  function loadFavorites() {
    try {
      const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return new Set(Array.isArray(parsed) ? parsed.map(Number).filter(Number.isFinite) : []);
    } catch (_) {
      return new Set();
    }
  }

  function saveFavorites() {
    try {
      localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(Array.from(favorites)));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function loadHistory() {
    try {
      const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.slice(0, MAX_HISTORY_ITEMS) : [];
    } catch (_) {
      return [];
    }
  }

  function saveHistory() {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(stoppedHistory.slice(0, MAX_HISTORY_ITEMS)));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function recordStoppedProcess(port) {
    const entry = {
      port: Number(port.port),
      pid: port.pid,
      name: getProcessDisplayName(port),
      restartCmd: getRestartCommand(port),
      stoppedAt: Date.now()
    };
    stoppedHistory.unshift(entry);
    if (stoppedHistory.length > MAX_HISTORY_ITEMS) {
      stoppedHistory = stoppedHistory.slice(0, MAX_HISTORY_ITEMS);
    }
    saveHistory();
    if (!historyDrawer.classList.contains('hidden')) {
      renderHistoryDrawer();
    }
    return entry;
  }

  // ----------------------------------------------------------------
  // Notifications, Clipboard & Accessibility
  // ----------------------------------------------------------------
  function announce(message) {
    if (!srAnnouncements) return;
    srAnnouncements.textContent = '';
    setTimeout(() => {
      srAnnouncements.textContent = message;
    }, 30);
  }

  async function copyToClipboard(text, feedbackLabel) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast(feedbackLabel || 'Copied to clipboard', 'success');
    } catch (_) {
      showToast('Could not copy to clipboard', 'error');
    }
  }

  function showToast(message, type = 'success', action = null) {
    if (!toastContainer) return;
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.setAttribute('role', 'status');

    const iconChar = type === 'error' ? '!' : type === 'warning' ? '⚠' : '✓';
    const iconSpan = document.createElement('span');
    iconSpan.className = 'toast-icon';
    iconSpan.setAttribute('aria-hidden', 'true');
    iconSpan.textContent = iconChar;

    const textSpan = document.createElement('span');
    textSpan.textContent = message;

    toast.appendChild(iconSpan);
    toast.appendChild(textSpan);

    if (action && action.label && typeof action.onClick === 'function') {
      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'toast-action';
      actionBtn.textContent = action.label;
      actionBtn.addEventListener('click', () => {
        action.onClick();
        toast.remove();
      });
      toast.appendChild(actionBtn);
    }

    toastContainer.appendChild(toast);
    announce(message);

    setTimeout(() => {
      if (toast.parentNode) {
        toast.remove();
      }
    }, action ? 5500 : 3200);
  }

  function showErrorBanner(message) {
    if (!errorBanner || !errorBannerMessage) return;
    errorBannerMessage.textContent = message;
    errorBanner.classList.remove('hidden');
  }

  function hideErrorBanner() {
    if (!errorBanner) return;
    errorBanner.classList.add('hidden');
  }

  // ----------------------------------------------------------------
  // Theme Management (3-state: light / dark / system)
  // ----------------------------------------------------------------
  function updateThemeIcons(themeMode) {
    if (!themeToggle) return;
    const lightIcon = themeToggle.querySelector('.theme-icon-light');
    const darkIcon = themeToggle.querySelector('.theme-icon-dark');
    const autoIcon = themeToggle.querySelector('.theme-icon-auto');

    lightIcon?.classList.add('hidden');
    darkIcon?.classList.add('hidden');
    autoIcon?.classList.add('hidden');

    if (themeMode === 'dark') {
      darkIcon?.classList.remove('hidden');
      themeToggle.title = 'Theme: Dark (click to switch to Auto)';
    } else if (themeMode === 'light') {
      lightIcon?.classList.remove('hidden');
      themeToggle.title = 'Theme: Light (click to switch to Dark)';
    } else {
      autoIcon?.classList.remove('hidden');
      themeToggle.title = 'Theme: Auto (click to switch to Light)';
    }
  }

  async function cycleTheme() {
    const current = window.preferencesConnector?.get('theme') || 'system';
    const next = current === 'light' ? 'dark' : current === 'dark' ? 'system' : 'light';
    if (window.preferencesConnector) {
      window.preferencesConnector.applyTheme(next);
      await window.preferencesConnector.set('theme', next);
    } else {
      const isDark = next === 'dark' || (next === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
      document.body.classList.toggle('dark-theme', Boolean(isDark));
    }
    updateThemeIcons(next);
  }

  // ----------------------------------------------------------------
  // Port Filtering, Counts & Command Bar Matching
  // ----------------------------------------------------------------
  function getPortsForTab(tab) {
    if (tab === 'dev') {
      return allPorts.filter((p) => !isPortProtected(p) && !isPortHidden(p));
    }
    if (tab === 'pinned') {
      return allPorts.filter((p) => favorites.has(Number(p.port)));
    }
    return allPorts;
  }

  function filterBySearch(ports, query) {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return ports;
    const normalized = trimmed.startsWith(':') ? trimmed.slice(1) : trimmed;
    return ports.filter((port) => {
      const portStr = String(port.port || '');
      const name = getProcessDisplayName(port).toLowerCase();
      const pidStr = String(port.pid || '');
      const user = String(port.user || '').toLowerCase();
      return (
        portStr.includes(normalized) ||
        name.includes(normalized) ||
        pidStr.includes(normalized) ||
        user.includes(normalized)
      );
    });
  }

  function updateTabCounts() {
    const devCount = getPortsForTab('dev').length;
    const pinnedCount = getPortsForTab('pinned').length;
    const allCount = allPorts.length;

    if (tabCountDev) tabCountDev.textContent = String(devCount);
    if (tabCountPinned) tabCountPinned.textContent = String(pinnedCount);
    if (tabCountAll) tabCountAll.textContent = String(allCount);

    if (activePortCountEl) {
      activePortCountEl.textContent = `${allCount} active ${allCount === 1 ? 'port' : 'ports'}`;
    }
  }

  function updateCommandBarTrailing() {
    const trimmed = searchQuery.trim();
    const hasQuery = trimmed.length > 0;

    clearSearchBtn?.classList.toggle('hidden', !hasQuery);

    const digitsOnly = trimmed.startsWith(':') ? trimmed.slice(1) : trimmed;
    let matched = null;
    if (/^\d{1,5}$/.test(digitsOnly)) {
      const targetPort = Number(digitsOnly);
      matched = allPorts.find((p) => Number(p.port) === targetPort) || null;
    }

    matchedCommandPort = matched;

    if (matched) {
      commandKbd?.classList.add('hidden');
      if (freePortPillLabel) {
        freePortPillLabel.textContent = `Free :${matched.port}`;
      }
      freePortPill?.setAttribute(
        'aria-label',
        `Free port ${matched.port} (${getProcessDisplayName(matched)})`
      );
      freePortPill?.classList.remove('hidden');
    } else {
      freePortPill?.classList.add('hidden');
      commandKbd?.classList.toggle('hidden', hasQuery);
    }
  }

  // ----------------------------------------------------------------
  // Rendering the Single-Column Card-Row List
  // ----------------------------------------------------------------
  function renderPortRowHtml(port) {
    const key = getPortKey(port);
    const portNum = Number(port.port);
    const name = getProcessDisplayName(port);
    const isPinned = favorites.has(portNum);
    const isProtected = isPortProtected(port);
    const isConfirming = confirmingPortKey === key;
    const isSelected = selectedRowKey === key;
    const isStopping = stoppingKeys.has(key);
    const metaText = formatMetaLine(port);

    let actionHtml;
    if (isProtected && isConfirming) {
      actionHtml = `
        <div class="inline-confirm" role="group" aria-label="Confirm stopping protected service">
          <button type="button" class="btn-confirm-cancel" data-action="cancel-confirm" data-key="${escapeHtml(key)}">Cancel</button>
          <button type="button" class="btn-confirm-stop" data-action="confirm-stop" data-key="${escapeHtml(key)}" ${isStopping ? 'disabled' : ''}>${isStopping ? 'Stopping…' : 'Confirm Stop'}</button>
        </div>
      `;
    } else if (isProtected) {
      actionHtml = `
        <button type="button" class="btn-protected" data-action="request-confirm" data-key="${escapeHtml(key)}" title="Protected service — click to confirm stop">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="4" y="11" width="16" height="9.5" rx="2"/>
            <path d="M8 11V7.5a4 4 0 0 1 8 0V11"/>
          </svg>
          <span>Protected</span>
        </button>
      `;
    } else {
      actionHtml = `
        <button type="button" class="btn-stop" data-action="stop" data-key="${escapeHtml(key)}" aria-label="Stop ${escapeHtml(name)} on port ${portNum}" ${isStopping ? 'disabled' : ''}>
          ${isStopping ? 'Stopping…' : 'Stop'}
        </button>
      `;
    }

    const rowClasses = ['port-row'];
    if (isProtected) rowClasses.push('protected-process');
    if (isSelected) rowClasses.push('selected');

    return `
      <div class="${rowClasses.join(' ')}" role="listitem" data-key="${escapeHtml(key)}" data-port="${portNum}" data-pid="${escapeHtml(port.pid)}">
        <button type="button" class="pin-btn ${isPinned ? 'pinned' : ''}" data-action="toggle-pin" data-port="${portNum}" aria-label="${isPinned ? 'Unpin' : 'Pin'} port ${portNum}" aria-pressed="${isPinned ? 'true' : 'false'}" title="${isPinned ? 'Unpin port' : 'Pin port'}">
          ${isPinned ? '★' : '☆'}
        </button>
        <button type="button" class="port-pill" data-action="open-url" data-port="${portNum}" title="Open http://localhost:${portNum}" aria-label="Open localhost port ${portNum} in browser">
          <span>:${portNum}</span>
          <span class="port-pill-arrow" aria-hidden="true">↗</span>
        </button>
        <div class="port-info">
          <div class="port-name-row">
            <span class="port-process-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
          </div>
          <div class="port-meta">${escapeHtml(metaText)}</div>
        </div>
        <div class="port-actions">
          ${actionHtml}
        </div>
      </div>
    `;
  }

  function renderPortsList() {
    updateTabCounts();
    updateCommandBarTrailing();

    if (!hasLoadedOnce) return;

    const tabPorts = getPortsForTab(activeTab);
    const filtered = filterBySearch(tabPorts, searchQuery)
      .slice()
      .sort((a, b) => Number(a.port) - Number(b.port));

    visiblePorts = filtered;

    if (confirmingPortKey && !allPorts.some((p) => getPortKey(p) === confirmingPortKey)) {
      confirmingPortKey = null;
    }

    if (filtered.length === 0) {
      portsList.innerHTML = '';
      portsList.classList.add('hidden');
      showEmptyState();
      return;
    }

    emptyState?.classList.add('hidden');
    portsList.classList.remove('hidden');
    portsList.innerHTML = filtered.map(renderPortRowHtml).join('');
  }

  function showEmptyState() {
    if (!emptyState) return;
    const hasSearch = searchQuery.trim().length > 0;

    if (hasSearch) {
      emptyStateTitle.textContent = 'No matching ports';
      emptyStateMessage.textContent = `Nothing in ${activeTab === 'dev' ? 'Dev' : activeTab === 'pinned' ? 'Pinned' : 'All'} matches "${searchQuery.trim()}".`;
      clearFiltersBtn?.classList.remove('hidden');
    } else if (activeTab === 'pinned') {
      emptyStateTitle.textContent = 'No pinned ports';
      emptyStateMessage.textContent = 'Click the star next to any port to pin it here for quick access.';
      clearFiltersBtn?.classList.add('hidden');
    } else if (activeTab === 'dev') {
      emptyStateTitle.textContent = 'All quiet';
      emptyStateMessage.textContent = allPorts.length > 0
        ? `No dev servers running. ${allPorts.length} system or protected ports are in All.`
        : 'No active dev servers are listening right now.';
      clearFiltersBtn?.classList.add('hidden');
    } else {
      emptyStateTitle.textContent = 'No listening ports';
      emptyStateMessage.textContent = 'No active listening ports were detected on this machine.';
      clearFiltersBtn?.classList.add('hidden');
    }

    emptyState.classList.remove('hidden');
  }

  // ----------------------------------------------------------------
  // Port Actions (Stop, Open URL, Pin)
  // ----------------------------------------------------------------
  function findPortByKey(key) {
    return allPorts.find((p) => getPortKey(p) === key) || null;
  }

  function openPortInBrowser(portNum) {
    const parsed = Number(portNum);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return;
    if (window.api && typeof window.api.openPortUrl === 'function') {
      window.api.openPortUrl(parsed);
    } else {
      showToast(`http://localhost:${parsed}`, 'info');
    }
  }

  function togglePin(portNum) {
    const num = Number(portNum);
    if (!Number.isFinite(num)) return;
    if (favorites.has(num)) {
      favorites.delete(num);
      announce(`Unpinned port ${num}`);
    } else {
      favorites.add(num);
      announce(`Pinned port ${num}`);
    }
    saveFavorites();
    renderPortsList();
  }

  async function executeStopPort(port, forceStop = false) {
    if (!port) return;
    const key = getPortKey(port);
    if (stoppingKeys.has(key)) return;

    const name = getProcessDisplayName(port);
    const portNum = Number(port.port);

    stoppingKeys.add(key);
    renderPortsList();

    try {
      const result = await window.api.stopProcess(port.pid, name, portNum, forceStop, true);

      if (result && result.success) {
        confirmingPortKey = null;
        allPorts = allPorts.filter((p) => getPortKey(p) !== key);
        if (inspectedPort && getPortKey(inspectedPort) === key) {
          closeAllDrawers();
        }
        const entry = recordStoppedProcess(port);
        renderPortsList();

        showToast(
          `Freed :${portNum} (${name})`,
          'success',
          {
            label: 'Copy restart cmd',
            onClick: () => copyToClipboard(entry.restartCmd, `Copied: ${entry.restartCmd}`)
          }
        );

        // Clear search if user just freed the exact port they typed
        if (matchedCommandPort && Number(matchedCommandPort.port) === portNum) {
          searchQuery = '';
          if (searchInput) searchInput.value = '';
          updateCommandBarTrailing();
        }

        setTimeout(() => refreshPorts(false), 600);
      } else if (result && result.cancelled) {
        // User cancelled native dialog if main process prompted
      } else {
        const errMsg = (result && result.error) || `Could not stop ${name} on :${portNum}`;
        showToast(errMsg, 'error');
      }
    } catch (error) {
      showToast(error?.message || `Failed to stop :${portNum}`, 'error');
    } finally {
      stoppingKeys.delete(key);
      renderPortsList();
    }
  }

  function requestProtectedConfirm(port) {
    if (!port) return;
    const key = getPortKey(port);
    confirmingPortKey = key;
    renderPortsList();

    const cancelBtn = portsList.querySelector(
      `.btn-confirm-cancel[data-key="${CSS.escape(key)}"]`
    );
    cancelBtn?.focus();
  }

  function triggerCommandBarFree() {
    if (!matchedCommandPort) return;
    const target = matchedCommandPort;
    if (isPortProtected(target)) {
      if (activeTab !== 'all' && !getPortsForTab(activeTab).some((p) => getPortKey(p) === getPortKey(target))) {
        setActiveTab('all');
      }
      requestProtectedConfirm(target);
    } else {
      executeStopPort(target, false);
    }
  }

  // ----------------------------------------------------------------
  // Drawers: Inspector & History
  // ----------------------------------------------------------------
  function openInspector(port) {
    if (!port) return;
    closeHistoryDrawer(false);

    inspectedPort = port;
    selectedRowKey = getPortKey(port);
    renderPortsList();

    const name = getProcessDisplayName(port);
    const portNum = Number(port.port);
    const gracefulCmd = getGracefulStopCommand(port);
    const isProtected = isPortProtected(port);

    inspectorTitle.textContent = `:${portNum} — ${name}`;
    inspectorStatusPill.textContent = `Listening on localhost:${portNum}`;
    inspectorPid.textContent = String(port.pid ?? '—');
    inspectorUser.textContent = String(port.user || '—');
    const cpuNum = parseFloat(port.cpu);
    inspectorCpu.textContent = Number.isFinite(cpuNum) ? `${cpuNum.toFixed(1)}%` : '0.0%';
    inspectorMemory.textContent = formatMemory(port.memory) || '—';

    if (isProtected) {
      inspectorProtectionReason.textContent = getProtectionReason(port);
      inspectorProtection.classList.remove('hidden');
    } else {
      inspectorProtection.classList.add('hidden');
    }

    inspectorOpenUrlLabel.textContent = `Open http://localhost:${portNum}`;
    inspectorCopyStopLabel.textContent = `Copy Graceful Stop (${gracefulCmd})`;

    drawerBackdrop?.classList.remove('hidden');
    inspectorDrawer?.classList.remove('hidden');
    inspectorCloseBtn?.focus();
  }

  function closeInspectorDrawer(hideBackdrop = true) {
    inspectedPort = null;
    inspectorDrawer?.classList.add('hidden');
    if (hideBackdrop) {
      drawerBackdrop?.classList.add('hidden');
    }
  }

  function renderHistoryDrawer() {
    if (!historyList) return;
    if (stoppedHistory.length === 0) {
      clearHistoryBtn?.classList.add('hidden');
      historyList.innerHTML = '<div class="history-empty">No recently stopped processes yet.</div>';
      return;
    }

    clearHistoryBtn?.classList.remove('hidden');
    historyList.innerHTML = stoppedHistory
      .map((item, idx) => `
        <div class="history-item">
          <div class="history-item-top">
            <span class="history-port">:${escapeHtml(item.port)}</span>
            <span class="history-time">${escapeHtml(formatRelativeTime(item.stoppedAt))}</span>
          </div>
          <div class="history-process" title="${escapeHtml(item.name)}">${escapeHtml(item.name)} · PID ${escapeHtml(item.pid)}</div>
          <button type="button" class="history-copy-btn" data-action="copy-history-cmd" data-index="${idx}">
            Copy restart cmd
          </button>
        </div>
      `)
      .join('');
  }

  function openHistoryDrawer() {
    closeInspectorDrawer(false);
    renderHistoryDrawer();
    drawerBackdrop?.classList.remove('hidden');
    historyDrawer?.classList.remove('hidden');
    historyBtn?.classList.add('active');
    historyBtn?.setAttribute('aria-expanded', 'true');
    historyCloseBtn?.focus();
  }

  function closeHistoryDrawer(hideBackdrop = true) {
    historyDrawer?.classList.add('hidden');
    historyBtn?.classList.remove('active');
    historyBtn?.setAttribute('aria-expanded', 'false');
    if (hideBackdrop) {
      drawerBackdrop?.classList.add('hidden');
    }
  }

  function closeAllDrawers() {
    closeInspectorDrawer(false);
    closeHistoryDrawer(false);
    drawerBackdrop?.classList.add('hidden');
  }

  // ----------------------------------------------------------------
  // Refresh & Auto-Refresh
  // ----------------------------------------------------------------
  async function refreshPorts(showLoading = false) {
    if (isRefreshing) return;
    isRefreshing = true;

    if (showLoading && !hasLoadedOnce) {
      skeletonLoader?.classList.remove('hidden');
      portsList?.classList.add('hidden');
      emptyState?.classList.add('hidden');
    }

    try {
      const response = await window.api.getAllPorts();

      if (response && response.success === false) {
        showErrorBanner(response.userMessage || response.error || 'Unable to scan active ports.');
        allPorts = Array.isArray(response.data) ? response.data : [];
      } else {
        hideErrorBanner();
        const rawPorts = Array.isArray(response)
          ? response
          : Array.isArray(response?.data)
            ? response.data
            : Array.isArray(response?.ports)
              ? response.ports
              : [];

        allPorts = rawPorts;

        if (workerManager && typeof workerManager.processPorts === 'function' && allPorts.length > 0) {
          try {
            const processed = await workerManager.processPorts(allPorts);
            if (processed && Array.isArray(processed.ports)) {
              allPorts = processed.ports;
            }
          } catch (_) {
            // Keep raw ports if worker fails
          }
        }
      }

      hasLoadedOnce = true;
      skeletonLoader?.classList.add('hidden');
      renderPortsList();

      // Keep open inspector synced with fresh metrics
      if (inspectedPort && !inspectorDrawer.classList.contains('hidden')) {
        const fresh = findPortByKey(getPortKey(inspectedPort));
        if (fresh) {
          inspectedPort = fresh;
          const cpuNum = parseFloat(fresh.cpu);
          inspectorCpu.textContent = Number.isFinite(cpuNum) ? `${cpuNum.toFixed(1)}%` : '0.0%';
          inspectorMemory.textContent = formatMemory(fresh.memory) || '—';
        }
      }
    } catch (error) {
      hasLoadedOnce = true;
      skeletonLoader?.classList.add('hidden');
      showErrorBanner(error?.message || 'Failed to load listening ports.');
      renderPortsList();
    } finally {
      isRefreshing = false;
    }
  }

  function updateAutoRefreshTimer() {
    if (autoRefreshTimer) {
      clearInterval(autoRefreshTimer);
      autoRefreshTimer = null;
    }

    const enabled = autoRefreshToggle ? autoRefreshToggle.checked : true;
    liveIndicator?.classList.toggle('paused', !enabled);

    if (enabled) {
      const ms = Number(refreshIntervalSelect?.value) || 5000;
      autoRefreshTimer = setInterval(() => {
        if (!document.hidden) {
          refreshPorts(false);
        }
      }, ms);
    }
  }

  function setActiveTab(tab) {
    activeTab = tab;
    confirmingPortKey = null;
    tabButtons.forEach((btn) => {
      const isActive = btn.dataset.tab === tab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    renderPortsList();
  }

  // Expose refreshPorts globally for preferences-connector.js
  window.refreshPorts = refreshPorts;

  // ----------------------------------------------------------------
  // Event Listeners (CSP-safe event delegation)
  // ----------------------------------------------------------------
  searchInput?.addEventListener('input', (event) => {
    searchQuery = event.target.value;
    renderPortsList();
  });

  searchInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && matchedCommandPort) {
      event.preventDefault();
      triggerCommandBarFree();
    } else if (event.key === 'Escape') {
      if (searchQuery) {
        event.preventDefault();
        searchQuery = '';
        searchInput.value = '';
        renderPortsList();
      } else {
        searchInput.blur();
      }
    }
  });

  clearSearchBtn?.addEventListener('click', () => {
    searchQuery = '';
    if (searchInput) {
      searchInput.value = '';
      searchInput.focus();
    }
    renderPortsList();
  });

  freePortPill?.addEventListener('click', () => {
    triggerCommandBarFree();
  });

  clearFiltersBtn?.addEventListener('click', () => {
    searchQuery = '';
    if (searchInput) searchInput.value = '';
    renderPortsList();
  });

  dismissErrorBanner?.addEventListener('click', hideErrorBanner);

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      setActiveTab(btn.dataset.tab);
    });
  });

  // Event delegation for port rows
  portsList?.addEventListener('click', (event) => {
    const actionTarget = event.target.closest('[data-action]');
    if (actionTarget) {
      event.stopPropagation();
      const action = actionTarget.dataset.action;

      if (action === 'toggle-pin') {
        togglePin(actionTarget.dataset.port);
        return;
      }
      if (action === 'open-url') {
        openPortInBrowser(actionTarget.dataset.port);
        return;
      }
      if (action === 'stop') {
        const port = findPortByKey(actionTarget.dataset.key);
        executeStopPort(port, false);
        return;
      }
      if (action === 'request-confirm') {
        const port = findPortByKey(actionTarget.dataset.key);
        requestProtectedConfirm(port);
        return;
      }
      if (action === 'cancel-confirm') {
        confirmingPortKey = null;
        renderPortsList();
        return;
      }
      if (action === 'confirm-stop') {
        const port = findPortByKey(actionTarget.dataset.key);
        executeStopPort(port, false);
        return;
      }
    }

    const row = event.target.closest('.port-row');
    if (row) {
      const port = findPortByKey(row.dataset.key);
      if (port) {
        openInspector(port);
      }
    }
  });

  // Inspector Drawer actions
  inspectorCloseBtn?.addEventListener('click', () => closeAllDrawers());
  inspectorOpenUrlBtn?.addEventListener('click', () => {
    if (inspectedPort) openPortInBrowser(inspectedPort.port);
  });
  inspectorCopyStopBtn?.addEventListener('click', () => {
    if (!inspectedPort) return;
    const cmd = getGracefulStopCommand(inspectedPort);
    copyToClipboard(cmd, `Copied: ${cmd}`);
  });
  inspectorForceStopBtn?.addEventListener('click', () => {
    if (inspectedPort) executeStopPort(inspectedPort, true);
  });

  // History Drawer actions
  historyBtn?.addEventListener('click', () => {
    if (historyDrawer.classList.contains('hidden')) {
      openHistoryDrawer();
    } else {
      closeAllDrawers();
    }
  });
  historyCloseBtn?.addEventListener('click', () => closeAllDrawers());
  clearHistoryBtn?.addEventListener('click', () => {
    stoppedHistory = [];
    saveHistory();
    renderHistoryDrawer();
    showToast('History cleared', 'success');
  });
  historyList?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-action="copy-history-cmd"]');
    if (!btn) return;
    const item = stoppedHistory[Number(btn.dataset.index)];
    if (item && item.restartCmd) {
      copyToClipboard(item.restartCmd, `Copied: ${item.restartCmd}`);
    }
  });

  drawerBackdrop?.addEventListener('click', () => closeAllDrawers());

  // Header controls
  preferencesBtn?.addEventListener('click', () => {
    window.electronAPI?.openPreferences?.();
  });

  themeToggle?.addEventListener('click', () => {
    cycleTheme();
  });

  // Footer auto-refresh controls
  autoRefreshToggle?.addEventListener('change', () => {
    updateAutoRefreshTimer();
    window.preferencesConnector?.set('autoRefreshEnabled', autoRefreshToggle.checked);
  });

  refreshIntervalSelect?.addEventListener('change', () => {
    updateAutoRefreshTimer();
    window.preferencesConnector?.set('refreshInterval', Number(refreshIntervalSelect.value));
  });

  // Global keyboard shortcuts
  document.addEventListener('keydown', (event) => {
    const activeTag = document.activeElement?.tagName;
    const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';

    // ⌘K / Ctrl+K -> focus command bar
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      searchInput?.focus();
      searchInput?.select();
      return;
    }

    // ⌘R / Ctrl+R -> manual refresh
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'r') {
      event.preventDefault();
      refreshPorts(false);
      return;
    }

    // Escape closes drawers -> cancels inline confirm -> clears search
    if (event.key === 'Escape') {
      if (!inspectorDrawer.classList.contains('hidden') || !historyDrawer.classList.contains('hidden')) {
        event.preventDefault();
        closeAllDrawers();
        return;
      }
      if (confirmingPortKey) {
        event.preventDefault();
        confirmingPortKey = null;
        renderPortsList();
        return;
      }
      if (searchQuery) {
        event.preventDefault();
        searchQuery = '';
        if (searchInput) searchInput.value = '';
        renderPortsList();
        return;
      }
    }

    if (isTyping) return;

    if (event.key === '/') {
      event.preventDefault();
      searchInput?.focus();
      searchInput?.select();
      return;
    }

    if (event.key.toLowerCase() === 'h' && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      if (historyDrawer.classList.contains('hidden')) {
        openHistoryDrawer();
      } else {
        closeAllDrawers();
      }
      return;
    }

    if (event.key.toLowerCase() === 't' && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      cycleTheme();
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (visiblePorts.length === 0) return;
      event.preventDefault();
      const idx = visiblePorts.findIndex((p) => getPortKey(p) === selectedRowKey);
      const nextIdx = event.key === 'ArrowDown'
        ? (idx < visiblePorts.length - 1 ? idx + 1 : 0)
        : (idx > 0 ? idx - 1 : visiblePorts.length - 1);
      selectedRowKey = getPortKey(visiblePorts[nextIdx]);
      renderPortsList();
      const rowEl = portsList.querySelector(`.port-row[data-key="${CSS.escape(selectedRowKey)}"]`);
      rowEl?.scrollIntoView({ block: 'nearest' });
      return;
    }

    if (event.key === ' ') {
      const targetPort = visiblePorts.find((p) => getPortKey(p) === selectedRowKey) || visiblePorts[0];
      if (targetPort) {
        event.preventDefault();
        if (inspectedPort && getPortKey(inspectedPort) === getPortKey(targetPort) && !inspectorDrawer.classList.contains('hidden')) {
          closeAllDrawers();
        } else {
          openInspector(targetPort);
        }
      }
    }
  });

  // Electron menu & main process IPC listeners
  if (window.electronAPI && typeof window.electronAPI.receive === 'function') {
    window.electronAPI.receive('focus-search', () => {
      searchInput?.focus();
      searchInput?.select();
    });
    window.electronAPI.receive('refresh-ports', () => {
      refreshPorts(false);
    });
    window.electronAPI.receive('toggle-theme', () => {
      cycleTheme();
    });
    window.electronAPI.receive('ports-updated', () => {
      refreshPorts(false);
    });
  }

  // Preferences connector bootstrap
  async function initializeApp() {
    if (window.preferencesConnector && typeof window.preferencesConnector.initialize === 'function') {
      try {
        await window.preferencesConnector.initialize();
        updateThemeIcons(window.preferencesConnector.get('theme') || 'system');
        window.preferencesConnector.onChange((prefs) => {
          updateThemeIcons(prefs.theme || 'system');
          updateAutoRefreshTimer();
        });
      } catch (error) {
        console.warn('Preferences initialization failed:', error);
        updateThemeIcons('system');
      }
    } else {
      updateThemeIcons('system');
    }

    updateAutoRefreshTimer();
    await refreshPorts(true);
  }

  initializeApp();
});

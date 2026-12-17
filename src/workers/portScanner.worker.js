// Web Worker for heavy port scanning operations
// This worker handles CPU-intensive tasks in a background thread

const HIDDEN_PROCESSES = [
  'kernel_task', 'launchd', 'systemd', 'init', 'kthreadd',
  'migration', 'rcu_', 'watchdog', 'ksoftirqd', 'systemd-',
  'dbus', 'NetworkManager', 'wpa_supplicant', 'chronyd',
  'bluetoothd', 'avahi-daemon', 'cups', 'sssd',
  'WindowServer', 'loginwindow', 'csrutil', 'mds',
  'mdworker', 'spotlightd', 'coreservicesd', 'finder',
  'Safari Networking', 'com.apple', 'nsurlsessiond'
];

function matchesProcessName(processName, candidate) {
  if (!processName || !candidate) return false;
  const p = processName.toLowerCase();
  const c = candidate.toLowerCase();
  // Exact match or basename after '/' or '\'
  if (p === c) return true;
  if (p.split(/[\\/]/).pop() === c) return true;
  // Whole-token match on structural separators ('/', '\', '.') only
  return p.split(/[\\/.]+/).filter(Boolean).includes(c);
}

// Port scanning and processing logic
class PortScannerWorker {
  constructor() {
    this.cache = new Map();
    this.lastScanTime = 0;
    this.scanInterval = 5000; // Default 5 seconds
  }

  // Process raw port data
  processPortData(ports) {
    const startTime = performance.now();
    
    // Process each port with optimizations
    const processed = ports.map(port => {
      // Always compute fresh dynamic metrics from the incoming port snapshot
      const cpuValue = parseFloat(port.cpu || 0);
      const memoryBytes = this.convertMemoryToBytes(port.memory);
      const cpuClass = this.getCpuClass(cpuValue);
      const memoryFormatted = this.formatMemory(memoryBytes);
      const now = Date.now();

      // Cache only static metadata for faster lookups
      const cacheKey = `${port.pid}-${port.port}`;
      const cachedInfo = this.cache.get(cacheKey);

      if (cachedInfo && cachedInfo.timestamp > now - 60000) {
        const { category, protection, isCritical, isProtected } = cachedInfo.data;
        return {
          ...port,
          cpuValue,
          cpuClass,
          memoryBytes,
          memoryFormatted,
          category,
          protection,
          isCritical,
          isProtected,
          timestamp: now,
          cached: true
        };
      }

      // Categorize port
      const category = this.categorizePort(port);
      const protection = this.getProtectionLevel(port);
      const isCritical = this.isCriticalPort(port.port);
      const isProtected = protection.level !== 'none';

      // Cache only static metadata
      this.cache.set(cacheKey, {
        timestamp: now,
        data: {
          category,
          protection,
          isCritical,
          isProtected
        }
      });

      return {
        ...port,
        cpuValue,
        cpuClass,
        memoryBytes,
        memoryFormatted,
        category,
        protection,
        isCritical,
        isProtected,
        timestamp: now
      };
    });
    
    const processingTime = performance.now() - startTime;
    
    return {
      ports: processed,
      stats: {
        total: processed.length,
        critical: processed.filter(p => p.isCritical).length,
        protected: processed.filter(p => p.isProtected).length,
        processingTime: processingTime.toFixed(2)
      }
    };
  }

  // Filter ports based on criteria
  filterPorts(ports, filters = {}) {
    let filtered = [...ports];
    const active = filters || {};

    // Filter out hidden system processes when showHidden is explicitly false
    if (active.showHidden === false) {
      filtered = filtered.filter(port => {
        const processName = (port.command || port.process || '').toLowerCase();
        const isHidden =
          HIDDEN_PROCESSES.some(hiddenProc => processName.includes(hiddenProc.toLowerCase())) ||
          processName.startsWith('.') ||
          processName.includes('system') ||
          (port.user && port.user.toLowerCase() === 'root' && port.port < 1024);
        return !isHidden;
      });
    }

    // Apply search filter
    if (active.search) {
      const searchLower = active.search.toLowerCase();
      filtered = filtered.filter(port => {
        return (port.port != null && port.port.toString().includes(searchLower)) ||
               (port.process && port.process.toLowerCase().includes(searchLower)) ||
               (port.command && port.command.toLowerCase().includes(searchLower)) ||
               (port.pid != null && port.pid.toString().includes(searchLower)) ||
               (port.user && port.user.toLowerCase().includes(searchLower));
      });
    }

    // Apply multi-select activeFilters (OR logic), or fall back to legacy category filter
    if (Array.isArray(active.activeFilters) && active.activeFilters.length > 0) {
      filtered = filtered.filter(port => {
        return active.activeFilters.some(filter => {
          switch (filter) {
            case 'favorites':
              return Array.isArray(active.favoritePorts) && active.favoritePorts.includes(port.port);
            case 'critical':
              return Boolean(port.isCritical) || port.port < 1024;
            case 'protected':
              return Boolean(port.isProtected);
            default:
              return false;
          }
        });
      });
    } else if (active.category && active.category !== 'all') {
      switch (active.category) {
        case 'favorites':
          filtered = filtered.filter(p => active.favoritePorts?.includes(p.port));
          break;
        case 'critical':
          filtered = filtered.filter(p => p.isCritical || p.port < 1024);
          break;
        case 'protected':
          filtered = filtered.filter(p => p.isProtected);
          break;
      }
    }

    return filtered;
  }

  // Sort ports by specified column
  sortPorts(ports, sortConfig) {
    const { column, direction } = sortConfig;

    return [...ports].sort((a, b) => {
      let aVal;
      let bVal;

      if (column === 'cpu' || column === 'cpuValue') {
        aVal = a.cpuValue !== undefined ? parseFloat(a.cpuValue) || 0 : parseFloat(a.cpu) || 0;
        bVal = b.cpuValue !== undefined ? parseFloat(b.cpuValue) || 0 : parseFloat(b.cpu) || 0;
      } else if (column === 'memory' || column === 'memoryBytes') {
        aVal = a.memoryBytes !== undefined ? parseFloat(a.memoryBytes) || 0 : this.convertMemoryToBytes(a.memory);
        bVal = b.memoryBytes !== undefined ? parseFloat(b.memoryBytes) || 0 : this.convertMemoryToBytes(b.memory);
      } else if (column === 'port' || column === 'pid') {
        aVal = parseFloat(a[column]) || 0;
        bVal = parseFloat(b[column]) || 0;
      } else if (column === 'process') {
        aVal = String(a.command || a.process || '').toLowerCase();
        bVal = String(b.command || b.process || '').toLowerCase();
      } else {
        aVal = a[column] ?? '';
        bVal = b[column] ?? '';
        if (typeof aVal === 'string' || typeof bVal === 'string') {
          aVal = String(aVal).toLowerCase();
          bVal = String(bVal).toLowerCase();
        }
      }

      if (aVal < bVal) return direction === 'asc' ? -1 : 1;
      if (aVal > bVal) return direction === 'asc' ? 1 : -1;
      return 0;
    });
  }

  // Convert memory string to bytes
  convertMemoryToBytes(memory) {
    if (!memory) return 0;
    
    const memStr = memory.toString().toUpperCase();
    const value = parseFloat(memStr);
    
    if (memStr.includes('GB')) return value * 1024 * 1024 * 1024;
    if (memStr.includes('MB')) return value * 1024 * 1024;
    if (memStr.includes('KB')) return value * 1024;
    return value;
  }

  // Format memory for display
  formatMemory(bytes) {
    if (bytes > 1024 * 1024 * 1024) {
      return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
    }
    if (bytes > 1024 * 1024) {
      return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    }
    if (bytes > 1024) {
      return (bytes / 1024).toFixed(1) + ' KB';
    }
    return bytes + ' B';
  }

  // Get CPU class based on usage
  getCpuClass(cpuValue) {
    if (cpuValue > 50) return 'cpu-high';
    if (cpuValue > 20) return 'cpu-medium';
    return 'cpu-normal';
  }

  // Check if port is critical
  isCriticalPort(port) {
    const criticalPorts = {
      22: 'SSH',
      80: 'HTTP',
      443: 'HTTPS',
      3306: 'MySQL',
      5432: 'PostgreSQL',
      27017: 'MongoDB',
      6379: 'Redis',
      3000: 'Development',
      8080: 'Web Server',
      8443: 'HTTPS Alt'
    };
    
    return criticalPorts.hasOwnProperty(port);
  }

  // Categorize port
  categorizePort(port) {
    const portNum = parseInt(port.port);
    
    if (portNum < 1024) return 'system';
    if (portNum < 49152) return 'registered';
    return 'dynamic';
  }

  // Get protection level
  getProtectionLevel(port) {
    const processName = (port.command || port.process || '').toLowerCase();
    
    // Critical system processes
    const criticalProcesses = ['kernel_task', 'launchd', 'systemd', 'init', 'system'];
    if (criticalProcesses.some(p => matchesProcessName(processName, p))) {
      return { level: 'critical', reason: 'Core system process' };
    }
    
    // Protected services
    const protectedServices = [
      'postgres', 'mysql', 'mongod', 'redis',
      'docker', 'nginx', 'apache', 'httpd'
    ];
    if (protectedServices.some(p => matchesProcessName(processName, p))) {
      return { level: 'protected', reason: 'Critical service' };
    }
    
    // System ports
    if (port.port < 1024) {
      return { level: 'warning', reason: 'System port' };
    }
    
    return { level: 'none', reason: null };
  }

  // Analyze port changes
  analyzeChanges(currentPorts, previousPorts) {
    const changes = {
      added: [],
      removed: [],
      modified: []
    };
    
    const currentMap = new Map(currentPorts.map(p => [`${p.port}-${p.pid}`, p]));
    const previousMap = new Map(previousPorts.map(p => [`${p.port}-${p.pid}`, p]));
    
    // Find added and modified
    currentMap.forEach((port, key) => {
      if (!previousMap.has(key)) {
        changes.added.push(port);
      } else {
        const prev = previousMap.get(key);
        if (prev.cpu !== port.cpu || prev.memory !== port.memory) {
          changes.modified.push({
            ...port,
            previousCpu: prev.cpu,
            previousMemory: prev.memory
          });
        }
      }
    });
    
    // Find removed
    previousMap.forEach((port, key) => {
      if (!currentMap.has(key)) {
        changes.removed.push(port);
      }
    });
    
    return changes;
  }

  // Clean up old cache entries
  cleanupCache() {
    const now = Date.now();
    const maxAge = 5 * 60 * 1000; // 5 minutes
    
    for (const [key, value] of this.cache.entries()) {
      if (now - value.timestamp > maxAge) {
        this.cache.delete(key);
      }
    }
  }
}

// Initialize worker when running in a Web Worker context
if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  const scanner = new PortScannerWorker();

  // Handle messages from main thread
  self.addEventListener('message', (event) => {
    // requestId must be echoed back: workerManager resolves pending
    // promises only on a matching requestId (otherwise every call
    // burns its 5s timeout and falls back to the main thread).
    const { type, data, requestId } = event.data;

    try {
      switch (type) {
        case 'PROCESS_PORTS': {
          const processed = scanner.processPortData(data.ports);
          self.postMessage({ type: 'PORTS_PROCESSED', data: processed, requestId });
          break;
        }

        case 'FILTER_PORTS': {
          const filtered = scanner.filterPorts(data.ports, data.filters);
          self.postMessage({ type: 'PORTS_FILTERED', data: filtered, requestId });
          break;
        }

        case 'SORT_PORTS': {
          const sorted = scanner.sortPorts(data.ports, data.sortConfig);
          self.postMessage({ type: 'PORTS_SORTED', data: sorted, requestId });
          break;
        }

        case 'ANALYZE_CHANGES': {
          const changes = scanner.analyzeChanges(data.current, data.previous);
          self.postMessage({ type: 'CHANGES_ANALYZED', data: changes, requestId });
          break;
        }

        case 'CLEANUP_CACHE':
          scanner.cleanupCache();
          self.postMessage({ type: 'CACHE_CLEANED', requestId });
          break;

        default:
          self.postMessage({
            type: 'ERROR',
            error: `Unknown message type: ${type}`,
            requestId
          });
      }
    } catch (error) {
      self.postMessage({ type: 'ERROR', error: error.message, requestId });
    }
  });

  // Periodic cache cleanup
  setInterval(() => {
    scanner.cleanupCache();
  }, 60000); // Every minute
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { PortScannerWorker, matchesProcessName, HIDDEN_PROCESSES };
}
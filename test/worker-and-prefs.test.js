const { describe, it, expect, beforeEach, afterEach } = require('@jest/globals');
const { PortScannerWorker } = require('../src/workers/portScanner.worker');
const WorkerManager = require('../src/utils/workerManager');
const PreferencesConnector = require('../src/preferences-connector');

describe('PortScannerWorker', () => {
  let worker;

  beforeEach(() => {
    worker = new PortScannerWorker();
  });

  describe('processPortData caching', () => {
    it('preserves static metadata from cache without overwriting fresh cpu and memory', () => {
      const first = worker.processPortData([
        { pid: 1001, port: 6379, command: 'redis', cpu: '5.0', memory: '10 MB' }
      ]);

      expect(first.ports[0].cpu).toBe('5.0');
      expect(first.ports[0].cpuValue).toBe(5);
      expect(first.ports[0].cpuClass).toBe('cpu-normal');
      expect(first.ports[0].memory).toBe('10 MB');
      expect(first.ports[0].memoryBytes).toBe(10 * 1024 * 1024);
      expect(first.ports[0].isProtected).toBe(true);
      expect(first.ports[0].isCritical).toBe(true);
      expect(first.ports[0].cached).toBeUndefined();

      // Second scan within 60s with updated cpu/memory
      const second = worker.processPortData([
        { pid: 1001, port: 6379, command: 'redis', cpu: '65.5', memory: '250 MB' }
      ]);

      expect(second.ports[0].cached).toBe(true);
      expect(second.ports[0].cpu).toBe('65.5');
      expect(second.ports[0].cpuValue).toBe(65.5);
      expect(second.ports[0].cpuClass).toBe('cpu-high');
      expect(second.ports[0].memory).toBe('250 MB');
      expect(second.ports[0].memoryBytes).toBe(250 * 1024 * 1024);
      expect(second.ports[0].memoryFormatted).toBe('250.0 MB');
      expect(second.ports[0].category).toBe('registered');
      expect(second.ports[0].protection).toEqual({ level: 'protected', reason: 'Critical service' });
      expect(second.ports[0].isCritical).toBe(true);
      expect(second.ports[0].isProtected).toBe(true);
    });
  });

  describe('getProtectionLevel', () => {
    it('does not false-match substrings like initdb or my-redis-tool', () => {
      expect(worker.getProtectionLevel({ port: 5000, command: 'initdb' })).toEqual({
        level: 'none',
        reason: null
      });
      expect(worker.getProtectionLevel({ port: 5001, command: 'my-redis-tool' })).toEqual({
        level: 'none',
        reason: null
      });
    });

    it('matches exact names, path basenames, and dot-separated structural tokens', () => {
      expect(worker.getProtectionLevel({ port: 5000, command: 'init' }).level).toBe('critical');
      expect(worker.getProtectionLevel({ port: 5000, command: '/sbin/launchd' }).level).toBe('critical');
      expect(worker.getProtectionLevel({ port: 6379, command: '/usr/local/bin/redis' }).level).toBe('protected');
      expect(worker.getProtectionLevel({ port: 6379, command: 'redis.exe' }).level).toBe('protected');
      expect(worker.getProtectionLevel({ port: 8080, command: 'com.docker.backend' }).level).toBe('protected');
      expect(worker.getProtectionLevel({ port: 80, command: 'customapp' }).level).toBe('warning');
    });
  });

  describe('filterPorts', () => {
    const samplePorts = [
      { pid: 1, port: 80, command: 'launchd', user: 'root', isCritical: true, isProtected: true },
      { pid: 2, port: 443, command: 'customd', user: 'root', isCritical: true, isProtected: false },
      { pid: 3, port: 5000, command: '.hidden-agent', user: 'keith', isCritical: false, isProtected: false },
      { pid: 4, port: 3000, command: 'node', user: 'keith', isCritical: true, isProtected: false },
      { pid: 5, port: 6379, command: 'redis', user: 'keith', isCritical: false, isProtected: true },
      { pid: 6, port: 9000, command: 'vite', user: 'keith', isCritical: false, isProtected: false }
    ];

    it('filters hidden system processes when showHidden is false', () => {
      const visible = worker.filterPorts(samplePorts, { showHidden: false });
      const ports = visible.map(p => p.port);
      expect(ports).toEqual([3000, 6379, 9000]);
    });

    it('keeps hidden processes when showHidden is true', () => {
      const visible = worker.filterPorts(samplePorts, { showHidden: true });
      expect(visible).toHaveLength(samplePorts.length);
    });

    it('supports activeFilters with OR logic across favorites, critical, and protected', () => {
      const result = worker.filterPorts(samplePorts, {
        showHidden: false,
        activeFilters: ['favorites', 'protected'],
        favoritePorts: [9000]
      });
      expect(result.map(p => p.port)).toEqual([6379, 9000]);
    });

    it('still supports legacy category filter', () => {
      const result = worker.filterPorts(samplePorts, {
        showHidden: false,
        category: 'favorites',
        favoritePorts: [3000]
      });
      expect(result.map(p => p.port)).toEqual([3000]);
    });
  });

  describe('sortPorts', () => {
    const samplePorts = [
      { port: 3000, pid: 10, command: 'Zeta', cpuValue: 15.2, memoryBytes: 300 },
      { port: 8080, pid: 20, process: 'alpha', cpuValue: 2.5, memoryBytes: 1000 },
      { port: 5000, pid: 30, command: null, process: undefined, cpuValue: 80.1, memoryBytes: 50 }
    ];

    it('sorts numerically by cpu column', () => {
      const sorted = worker.sortPorts(samplePorts, { column: 'cpu', direction: 'desc' });
      expect(sorted.map(p => p.port)).toEqual([5000, 3000, 8080]);
    });

    it('sorts numerically by memory column', () => {
      const sorted = worker.sortPorts(samplePorts, { column: 'memory', direction: 'asc' });
      expect(sorted.map(p => p.port)).toEqual([5000, 3000, 8080]);
    });

    it('sorts safely by process column with null/undefined values', () => {
      const sorted = worker.sortPorts(samplePorts, { column: 'process', direction: 'asc' });
      expect(sorted.map(p => p.port)).toEqual([5000, 8080, 3000]);
    });
  });
});

describe('WorkerManager', () => {
  let originalWorker;

  beforeEach(() => {
    originalWorker = global.Worker;
  });

  afterEach(() => {
    global.Worker = originalWorker;
  });

  it('immediately rejects pending requests on worker error and falls back to main thread', async () => {
    const listeners = {};
    class FakeWorker {
      constructor() {
        this.postMessage = jest.fn();
        this.terminate = jest.fn();
      }
      addEventListener(event, cb) {
        listeners[event] = cb;
      }
    }

    global.Worker = FakeWorker;
    const manager = new WorkerManager();
    expect(manager.isSupported).toBe(true);

    const start = Date.now();
    const pendingPromise = manager.sendMessage('FILTER_PORTS', { ports: [], filters: {} });

    // Trigger runtime error immediately
    listeners.error(new Error('Worker crashed'));

    await expect(pendingPromise).rejects.toThrow('Worker crashed');
    expect(Date.now() - start).toBeLessThan(500);
    expect(manager.isSupported).toBe(false);
    expect(manager.worker).toBeNull();
    expect(manager.pendingRequests.size).toBe(0);

    // Subsequent calls use main thread fallback seamlessly
    const filtered = await manager.filterPorts(
      [
        { pid: 1, port: 80, command: 'launchd', user: 'root' },
        { pid: 2, port: 3000, command: 'node', user: 'keith' }
      ],
      { showHidden: false }
    );
    expect(filtered.map(p => p.port)).toEqual([3000]);
  });

  it('supports showHidden, activeFilters, and cpu/memory/process sorting on main thread', () => {
    global.Worker = undefined;
    const manager = new WorkerManager();

    const ports = [
      { pid: 1, port: 80, command: 'launchd', user: 'root', isCritical: true, isProtected: true, cpuValue: 1, memoryBytes: 10 },
      { pid: 2, port: 3000, command: 'Beta', user: 'keith', isCritical: true, isProtected: false, cpuValue: 40, memoryBytes: 500 },
      { pid: 3, port: 6379, process: 'alpha', user: 'keith', isCritical: false, isProtected: true, cpuValue: 10, memoryBytes: 2000 }
    ];

    const filtered = manager.filterPortsMainThread(ports, {
      showHidden: false,
      activeFilters: ['protected']
    });
    expect(filtered.map(p => p.port)).toEqual([6379]);

    const byCpu = manager.sortPortsMainThread(ports, { column: 'cpu', direction: 'desc' });
    expect(byCpu.map(p => p.port)).toEqual([3000, 6379, 80]);

    const byMem = manager.sortPortsMainThread(ports, { column: 'memory', direction: 'desc' });
    expect(byMem.map(p => p.port)).toEqual([6379, 3000, 80]);

    const byProc = manager.sortPortsMainThread(ports, { column: 'process', direction: 'asc' });
    expect(byProc.map(p => p.port)).toEqual([6379, 3000, 80]);
  });
});

describe('PreferencesConnector', () => {
  let originalWindow;
  let originalDocument;

  beforeEach(() => {
    jest.useFakeTimers();
    originalWindow = global.window;
    originalDocument = global.document;

    global.document = {
      body: {
        classList: {
          add: jest.fn(),
          remove: jest.fn()
        }
      },
      getElementById: jest.fn(() => null)
    };

    global.window = {
      refreshPorts: jest.fn(),
      matchMedia: jest.fn(() => ({ matches: false, addEventListener: jest.fn() }))
    };
  });

  afterEach(() => {
    jest.useRealTimers();
    global.window = originalWindow;
    global.document = originalDocument;
  });

  it('assigns unique keys in onChange even when called synchronously', () => {
    const connector = new PreferencesConnector();
    const cb1 = jest.fn();
    const cb2 = jest.fn();
    const cb3 = jest.fn();

    const unsub1 = connector.onChange(cb1);
    const unsub2 = connector.onChange(cb2);
    connector.onChange(cb3);

    expect(connector.callbacks.size).toBe(3);

    connector.applyPreferences();
    expect(cb1).toHaveBeenCalledTimes(1);
    expect(cb2).toHaveBeenCalledTimes(1);
    expect(cb3).toHaveBeenCalledTimes(1);

    unsub2();
    expect(connector.callbacks.size).toBe(2);

    connector.applyPreferences();
    expect(cb1).toHaveBeenCalledTimes(2);
    expect(cb2).toHaveBeenCalledTimes(1);
    expect(cb3).toHaveBeenCalledTimes(2);
    unsub1();
  });

  it('coalesces multiple refresh triggers in applyPreferences into a single refreshPorts call', () => {
    const connector = new PreferencesConnector();
    connector.preferences = {
      showPortIcons: true,
      maxPorts: 500,
      enableVirtualization: true,
      showHidden: false
    };

    connector.applyPreferences();
    // Call again before the 50ms timer elapses
    jest.advanceTimersByTime(20);
    connector.applyPreferences();

    expect(global.window.refreshPorts).not.toHaveBeenCalled();

    jest.advanceTimersByTime(50);
    expect(global.window.refreshPorts).toHaveBeenCalledTimes(1);
    expect(global.window.refreshPorts).toHaveBeenCalledWith(false);
  });
});

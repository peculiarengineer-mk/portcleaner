const { describe, it, expect, beforeEach, afterEach } = require('@jest/globals');
const { promisify } = require('util');

// We must require PortManager after mocking child_process
// because PortManager's methods require child_process inside them.
let PortManager;
let matchesProcessName;

describe('PortManager kill guard', () => {
  let portManager;
  let execFileSpy;
  let execResponses;
  let originalPlatform;

  beforeEach(() => {
    // Reset modules so PortManager picks up fresh mocks
    jest.resetModules();
    // Mock darwin so kill commands use Unix-style `kill -15` / `kill -9`
    originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });

    // Mock child_process.execFile before requiring PortManager.
    // child_process.execFile has a util.promisify.custom symbol that returns { stdout, stderr }.
    // We must replicate that behavior so PortManager's destructuring works.
    execResponses = [];
    execFileSpy = jest.fn();
    execFileSpy[promisify.custom] = jest.fn((file, args, opts) => {
      execFileSpy(file, args, opts);
      const next = execResponses.shift() || { stdout: '', stderr: '' };
      return Promise.resolve(next);
    });

    jest.doMock('child_process', () => {
      return {
        execFile: execFileSpy
      };
    });

    const portModule = require('../src/utils/portManager');
    PortManager = portModule;
    matchesProcessName = portModule.matchesProcessName;
    portManager = new PortManager();
    // Seed with the same protected list used in main.js
    portManager.setProtectedProcesses([
      'kernel_task', 'launchd', 'systemd', 'init',
      'WindowServer', 'loginwindow', 'csrss.exe',
      'winlogon.exe', 'services.exe', 'lsass.exe',
      'svchost.exe', 'explorer.exe', 'finder',
      'postgres', 'postgresql', 'mysql', 'mysqld',
      'mongod', 'mongodb', 'redis-server', 'redis',
      'docker', 'dockerd', 'containerd',
      'nginx', 'apache', 'httpd'
    ]);
  });

  afterEach(() => {
    jest.dontMock('child_process');
    jest.restoreAllMocks();
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  });

  describe('isProtected', () => {
    it('returns true for exact match', () => {
      expect(portManager.isProtected('redis')).toBe(true);
      expect(portManager.isProtected('init')).toBe(true);
      expect(portManager.isProtected('nginx')).toBe(true);
    });

    it('returns true for basename match (/name)', () => {
      expect(portManager.isProtected('/usr/local/bin/redis')).toBe(true);
      expect(portManager.isProtected('/sbin/init')).toBe(true);
      expect(portManager.isProtected('/opt/homebrew/bin/nginx')).toBe(true);
    });

    it('returns true for name. prefix (e.g. name.exe)', () => {
      expect(portManager.isProtected('redis.exe')).toBe(true);
      expect(portManager.isProtected('nginx.exe')).toBe(true);
      expect(portManager.isProtected('init.exe')).toBe(true);
    });

    it('returns FALSE for substring-only near-misses', () => {
      // 'initdb' contains 'init' as substring but must NOT match
      expect(portManager.isProtected('initdb')).toBe(false);
      // unrelated name containing 'redis' as substring must NOT match
      expect(portManager.isProtected('my-redis-tool')).toBe(false);
      expect(portManager.isProtected('redisbackup')).toBe(false);
      expect(portManager.isProtected('notredis')).toBe(false);
    });
  });

  describe('matchesProcessName', () => {
    it('returns true for exact match', () => {
      expect(matchesProcessName('init', 'init')).toBe(true);
    });

    it('returns true for basename match (/name)', () => {
      expect(matchesProcessName('/sbin/init', 'init')).toBe(true);
    });

    it('returns true for name. prefix (e.g. name.exe)', () => {
      expect(matchesProcessName('redis.exe', 'redis')).toBe(true);
    });

    it('returns FALSE for substring-only near-misses', () => {
      expect(matchesProcessName('initdb', 'init')).toBe(false);
      expect(matchesProcessName('redisbackup', 'redis')).toBe(false);
    });

    it('returns true for token match in reverse-DNS / bundle names', () => {
      // Docker Desktop helpers appear as dot-delimited reverse-DNS names and
      // must still be caught as protected (regression guard).
      expect(matchesProcessName('com.docker.backend', 'docker')).toBe(true);
      expect(matchesProcessName('com.docker.vpnkit', 'docker')).toBe(true);
    });

    it('does NOT split on hyphen/underscore/space (no false positives on user names)', () => {
      expect(matchesProcessName('my-redis-tool', 'redis')).toBe(false);
      expect(matchesProcessName('docker_helper', 'docker')).toBe(false);
    });
  });

  describe('killProcess with protected processName', () => {
    it('returns {success:false, protected:true} and never calls execFile', async () => {
      const result = await portManager.killProcess(1234, 'init');
      expect(result.success).toBe(false);
      expect(result.protected).toBe(true);
      expect(execFileSpy).not.toHaveBeenCalled();
    });

    it('returns protected for basename match too', async () => {
      const result = await portManager.killProcess(1234, '/sbin/init');
      expect(result.success).toBe(false);
      expect(result.protected).toBe(true);
      expect(execFileSpy).not.toHaveBeenCalled();
    });

    it('returns protected for name. prefix match too', async () => {
      const result = await portManager.killProcess(1234, 'redis.exe');
      expect(result.success).toBe(false);
      expect(result.protected).toBe(true);
      expect(execFileSpy).not.toHaveBeenCalled();
    });

    it('is NOT blocked when allowProtected is true', async () => {
      execResponses.push({ stdout: '', stderr: '' }); // kill -15
      execResponses.push({ stdout: '', stderr: '' }); // ps -p => empty => not running

      const result = await portManager.killProcess(9999, 'redis', { allowProtected: true });
      expect(result.success).toBe(true);
      expect(result.protected).toBeUndefined();
      expect(execFileSpy).toHaveBeenCalled();
    });
  });

  describe('killProcess without force', () => {
    it('issues kill -15 first; if process gone, succeeds without kill -9', async () => {
      // kill -15, then ps -p reports empty => process gone
      execResponses.push({ stdout: '', stderr: '' }); // kill -15
      execResponses.push({ stdout: '', stderr: '' }); // ps -p => empty => not running

      const result = await portManager.killProcess(9999, 'node');
      expect(result.success).toBe(true);
      expect(execFileSpy).toHaveBeenCalledTimes(2);
      expect(execFileSpy.mock.calls[0][0]).toBe('kill');
      expect(execFileSpy.mock.calls[0][1]).toEqual(['-15', '9999']);
      expect(execFileSpy.mock.calls[1][0]).toBe('ps');
      expect(execFileSpy.mock.calls[1][1]).toEqual(['-p', '9999']);
    });

    it('escalates to kill -9 if process still running after polling', async () => {
      // kill -15
      execResponses.push({ stdout: '', stderr: '' });

      // 5 polls where process is still running
      for (let i = 0; i < 5; i++) {
        execResponses.push({ stdout: '  9999 ttys000    0:00.00 node', stderr: '' });
      }

      // kill -9
      execResponses.push({ stdout: '', stderr: '' });

      const result = await portManager.killProcess(9999, 'node');
      expect(result.success).toBe(true);
      // kill -15 + 5 polls + kill -9 = 7 calls
      expect(execFileSpy).toHaveBeenCalledTimes(7);
      expect(execFileSpy.mock.calls[0][0]).toBe('kill');
      expect(execFileSpy.mock.calls[0][1]).toEqual(['-15', '9999']);
      expect(execFileSpy.mock.calls[6][0]).toBe('kill');
      expect(execFileSpy.mock.calls[6][1]).toEqual(['-9', '9999']);
    });
  });

  describe('killProcess with force:true', () => {
    it('issues kill -9 directly, skipping SIGTERM', async () => {
      execResponses.push({ stdout: '', stderr: '' });

      const result = await portManager.killProcess(9999, 'node', { force: true });
      expect(result.success).toBe(true);
      expect(execFileSpy).toHaveBeenCalledTimes(1);
      expect(execFileSpy.mock.calls[0][0]).toBe('kill');
      expect(execFileSpy.mock.calls[0][1]).toEqual(['-9', '9999']);
    });
  });
});

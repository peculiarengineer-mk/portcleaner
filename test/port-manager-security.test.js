const { describe, it, expect, beforeEach, afterEach } = require('@jest/globals');
const { promisify } = require('util');

let PortManager;
let matchesProcessName;
let parseValidPid;
let parseValidPort;

describe('PortManager security and process resolution', () => {
  let portManager;
  let execFileSpy;
  let execFileResponses;
  let originalPlatform;

  beforeEach(() => {
    jest.resetModules();
    originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });

    execFileResponses = [];
    execFileSpy = jest.fn();
    execFileSpy[promisify.custom] = jest.fn((file, args, opts) => {
      execFileSpy(file, args, opts);
      const next = execFileResponses.shift() || { stdout: '', stderr: '' };
      if (next instanceof Error) {
        return Promise.reject(next);
      }
      return Promise.resolve(next);
    });

    jest.doMock('child_process', () => ({
      execFile: execFileSpy
    }));

    const portModule = require('../src/utils/portManager');
    PortManager = portModule;
    matchesProcessName = portModule.matchesProcessName;
    parseValidPid = portModule.parseValidPid;
    parseValidPort = portModule.parseValidPort;
    portManager = new PortManager();
  });

  afterEach(() => {
    jest.dontMock('child_process');
    jest.restoreAllMocks();
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  });

  describe('parseValidPid & parseValidPort validators', () => {
    it('accepts valid positive integer PIDs', () => {
      expect(parseValidPid(1)).toBe(1);
      expect(parseValidPid(12345)).toBe(12345);
      expect(parseValidPid('42')).toBe(42);
      expect(parseValidPid(' 999 ')).toBe(999);
    });

    it('rejects non-integer, non-positive, and injection PIDs', () => {
      expect(parseValidPid(0)).toBeNull();
      expect(parseValidPid(-10)).toBeNull();
      expect(parseValidPid(12.34)).toBeNull();
      expect(parseValidPid('12.34')).toBeNull();
      expect(parseValidPid('123; rm -rf /')).toBeNull();
      expect(parseValidPid('123 && whoami')).toBeNull();
      expect(parseValidPid('$(id)')).toBeNull();
      expect(parseValidPid('abc')).toBeNull();
      expect(parseValidPid(null)).toBeNull();
      expect(parseValidPid(undefined)).toBeNull();
      expect(parseValidPid(NaN)).toBeNull();
    });

    it('accepts valid ports in 1..65535', () => {
      expect(parseValidPort(1)).toBe(1);
      expect(parseValidPort(80)).toBe(80);
      expect(parseValidPort(65535)).toBe(65535);
      expect(parseValidPort('3000')).toBe(3000);
    });

    it('rejects out-of-range, float, and injection ports', () => {
      expect(parseValidPort(0)).toBeNull();
      expect(parseValidPort(-80)).toBeNull();
      expect(parseValidPort(65536)).toBeNull();
      expect(parseValidPort(80.5)).toBeNull();
      expect(parseValidPort('80; echo pwned')).toBeNull();
      expect(parseValidPort('80 | cat /etc/passwd')).toBeNull();
      expect(parseValidPort('http')).toBeNull();
      expect(parseValidPort(null)).toBeNull();
    });
  });

  describe('killProcess command injection protection', () => {
    it('rejects injection payload PIDs without invoking execFile', async () => {
      const payloads = [
        '123; echo pwned',
        '123; rm -rf /',
        '123 && id',
        '12.5',
        '0',
        -5,
        null,
        undefined,
        'not-a-pid'
      ];

      for (const payload of payloads) {
        const result = await portManager.killProcess(payload, 'node');
        expect(result).toEqual({
          success: false,
          error: 'Invalid PID provided'
        });
      }

      expect(execFileSpy).not.toHaveBeenCalled();
    });

    it('invokes execFile with kill and numeric string arg for valid PIDs', async () => {
      execFileResponses.push({ stdout: '', stderr: '' });
      const result = await portManager.killProcess(4321, 'node', { force: true });

      expect(result.success).toBe(true);
      expect(execFileSpy).toHaveBeenCalledTimes(1);
      expect(execFileSpy.mock.calls[0][0]).toBe('kill');
      expect(execFileSpy.mock.calls[0][1]).toEqual(['-9', '4321']);
    });
  });

  describe('getPortInfo command injection protection', () => {
    it('returns null for invalid or injection port inputs without invoking execFile', async () => {
      const invalidPorts = [
        '80; echo pwned',
        '3000 && whoami',
        0,
        -1,
        65536,
        80.5,
        'abc',
        null,
        undefined
      ];

      for (const port of invalidPorts) {
        const result = await portManager.getPortInfo(port);
        expect(result).toBeNull();
      }

      expect(execFileSpy).not.toHaveBeenCalled();
    });

    it('queries lsof via execFile and filters LISTEN lines in JS', async () => {
      execFileResponses.push({
        stdout: [
          'COMMAND   PID  USER   FD   TYPE DEVICE SIZE/OFF NODE NAME',
          'node    12345 keith  11u  IPv4 0x1234 0t0      TCP  *:3000 (LISTEN)'
        ].join('\n'),
        stderr: ''
      });

      const info = await portManager.getPortInfo(3000);
      expect(info).toEqual({
        command: 'node',
        pid: 12345,
        user: 'keith',
        port: 3000
      });
      expect(execFileSpy).toHaveBeenCalledTimes(1);
      expect(execFileSpy.mock.calls[0][0]).toBe('lsof');
      expect(execFileSpy.mock.calls[0][1]).toEqual(['-i', ':3000', '-P', '-n']);
    });
  });

  describe('_resolveProcessNames single-ps enrichment', () => {
    it('populates process, command, cpu, memory, and protection flags in a single ps call', async () => {
      portManager.setProtectedProcesses(['docker', 'postgres']);

      execFileResponses.push({
        stdout: [
          '30627  12.4  102400 /Applications/Docker.app/Contents/MacOS/com.docker.backend',
          '12345   0.5   51200 /usr/local/bin/node'
        ].join('\n'),
        stderr: ''
      });

      const ports = [
        { port: 8080, pid: 30627, command: 'com.docke', process: 'com.docke', protected: false, killable: true, uiHint: '' },
        { port: 3000, pid: 12345, command: 'node', process: 'node', protected: false, killable: true, uiHint: '' }
      ];

      const resolved = await portManager._resolveProcessNames(ports);

      expect(execFileSpy).toHaveBeenCalledTimes(1);
      expect(execFileSpy.mock.calls[0][0]).toBe('ps');
      expect(execFileSpy.mock.calls[0][1]).toEqual(['-axo', 'pid=,%cpu=,rss=,comm=']);

      expect(resolved[0].command).toBe('com.docker.backend');
      expect(resolved[0].process).toBe('com.docker.backend');
      expect(resolved[0].cpu).toBe('12.4');
      expect(resolved[0].memory).toBe('100 MB');
      expect(resolved[0].protected).toBe(true);
      expect(resolved[0].killable).toBe(false);
      expect(resolved[0].uiHint).toBe('Protected Process');

      expect(resolved[1].command).toBe('node');
      expect(resolved[1].process).toBe('node');
      expect(resolved[1].cpu).toBe('0.5');
      expect(resolved[1].memory).toBe('50 MB');
      expect(resolved[1].protected).toBe(false);
      expect(resolved[1].killable).toBe(true);
      expect(resolved[1].uiHint).toBe('');
    });
  });

  describe('matchesProcessName edge cases', () => {
    it('returns false for empty/nullish inputs', () => {
      expect(matchesProcessName('', 'node')).toBe(false);
      expect(matchesProcessName('node', '')).toBe(false);
      expect(matchesProcessName(null, 'node')).toBe(false);
      expect(matchesProcessName('node', undefined)).toBe(false);
    });

    it('matches case-insensitively across exact, POSIX/Windows paths, and dot-delimited names', () => {
      expect(matchesProcessName('Redis', 'redis')).toBe(true);
      expect(matchesProcessName('/usr/local/bin/redis-server', 'redis-server')).toBe(true);
      expect(matchesProcessName('C:\\Program Files\\Redis\\redis.exe', 'redis')).toBe(true);
      expect(matchesProcessName('com.docker.backend', 'docker')).toBe(true);
    });

    it('does not false-positive on substring or hyphen/underscore-joined names', () => {
      expect(matchesProcessName('initdb', 'init')).toBe(false);
      expect(matchesProcessName('my-redis-tool', 'redis')).toBe(false);
      expect(matchesProcessName('docker_helper', 'docker')).toBe(false);
      expect(matchesProcessName('notpostgres', 'postgres')).toBe(false);
    });
  });
});

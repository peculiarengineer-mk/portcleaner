const { describe, it, expect, beforeEach, afterEach } = require('@jest/globals');
const { promisify } = require('util');

let PortManager;

describe('PortManager process name resolution via ps', () => {
  let portManager;
  let execFileSpy;
  let execResponses;
  let originalPlatform;

  beforeEach(() => {
    jest.resetModules();
    originalPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });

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
    portManager = new PortManager();
  });

  afterEach(() => {
    jest.dontMock('child_process');
    jest.restoreAllMocks();
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  });

  it('resolves truncated lsof name to full ps basename', async () => {
    // which lsof
    execResponses.push({ stdout: '/usr/sbin/lsof\n', stderr: '' });
    // lsof output with truncated name
    execResponses.push({
      stdout: [
        'com.docke 30627 keith  12u  IPv4 0x1234567890abcdef 0t0  TCP *:8080 (LISTEN)',
        'node      12345 keith  11u  IPv4 0x1234567890abcdef 0t0  TCP *:3000 (LISTEN)'
      ].join('\n'),
      stderr: ''
    });
    // ps output with full names and cpu/rss stats
    execResponses.push({
      stdout: [
        '30627  12.4 102400 /Applications/Docker.app/Contents/MacOS/com.docker.backend',
        '12345   0.5  51200 /usr/local/bin/node'
      ].join('\n'),
      stderr: ''
    });

    const result = await portManager.getAllPorts();

    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(2);

    const dockerPort = result.find(p => p.port === 8080);
    expect(dockerPort).toBeDefined();
    expect(dockerPort.command).toBe('com.docker.backend');
    expect(dockerPort.process).toBe('com.docker.backend');
    expect(dockerPort.cpu).toBe('12.4');
    expect(dockerPort.memory).toBe('100 MB');

    const nodePort = result.find(p => p.port === 3000);
    expect(nodePort).toBeDefined();
    expect(nodePort.command).toBe('node');
    expect(nodePort.process).toBe('node');
    expect(nodePort.cpu).toBe('0.5');
    expect(nodePort.memory).toBe('50 MB');

    // Verify ps was called exactly once with combined stats format
    const psCalls = execFileSpy.mock.calls.filter(
      call => call[0] === 'ps' && Array.isArray(call[1]) && call[1].join(' ') === '-axo pid=,%cpu=,rss=,comm='
    );
    expect(psCalls).toHaveLength(1);
  });

  it('falls back to lsof name when PID is absent from ps', async () => {
    // which lsof
    execResponses.push({ stdout: '/usr/sbin/lsof\n', stderr: '' });
    // lsof output
    execResponses.push({
      stdout: [
        'com.docke 30627 keith  12u  IPv4 0x1234567890abcdef 0t0  TCP *:8080 (LISTEN)'
      ].join('\n'),
      stderr: ''
    });
    // ps output — PID 30627 is missing
    execResponses.push({
      stdout: [
        '99999   0.2  10240 /usr/local/bin/node'
      ].join('\n'),
      stderr: ''
    });

    const result = await portManager.getAllPorts();

    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(1);

    const dockerPort = result[0];
    expect(dockerPort.command).toBe('com.docke');
    expect(dockerPort.process).toBe('com.docke');
  });
});

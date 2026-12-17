const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, it, expect } = require('@jest/globals');

const rendererPath = path.join(__dirname, '..', 'src', 'renderer.js');
const indexPath = path.join(__dirname, '..', 'src', 'index.html');
const stylesPath = path.join(__dirname, '..', 'src', 'styles.css');

const rendererSource = fs.readFileSync(rendererPath, 'utf8');
const indexSource = fs.readFileSync(indexPath, 'utf8');
const stylesSource = fs.readFileSync(stylesPath, 'utf8');

function loadTopLevelHelpers() {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    document: {
      createElement: () => ({}),
      head: { appendChild: () => {} },
      addEventListener: () => {},
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => []
    },
    window: {},
    localStorage: {
      getItem: () => null,
      setItem: () => {}
    },
    navigator: { platform: 'MacIntel' }
  };

  vm.runInNewContext(rendererSource, sandbox, { filename: 'src/renderer.js' });
  return {
    escapeHtml: sandbox.escapeHtml,
    matchesProcessName: sandbox.matchesProcessName,
    isPortProtected: sandbox.isPortProtected,
    formatMetaLine: sandbox.formatMetaLine,
    getGracefulStopCommand: sandbox.getGracefulStopCommand
  };
}

describe('renderer.js structural and logic checks', () => {
  it('contains zero duplicate function declarations at top-level or DOMContentLoaded scope', () => {
    const lines = rendererSource.split('\n');
    const fnCounts = new Map();

    lines.forEach((line) => {
      const match = line.match(/^(?: {0,2})(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/);
      if (match) {
        const name = match[1];
        fnCounts.set(name, (fnCounts.get(name) || 0) + 1);
      }
    });

    const duplicates = Array.from(fnCounts.entries()).filter(([, count]) => count > 1);
    expect(duplicates).toEqual([]);
  });

  it('wires window.refreshPorts, awaits worker processing, and avoids inline onclick handlers', () => {
    expect(rendererSource).toContain('window.refreshPorts = refreshPorts;');
    expect(rendererSource).toContain('await workerManager.processPorts(allPorts)');
    expect(rendererSource).not.toMatch(/\bonclick\s*=\s*["']/i);
    expect(indexSource).not.toMatch(/\bonclick\s*=/i);
  });

  it('links tokens.css before styles.css and avoids duplicating token definitions', () => {
    const tokensIdx = indexSource.indexOf('href="tokens.css"');
    const stylesIdx = indexSource.indexOf('href="styles.css"');
    expect(tokensIdx).toBeGreaterThan(-1);
    expect(stylesIdx).toBeGreaterThan(tokensIdx);
    expect(stylesSource).not.toMatch(/^\s*:root\s*\{/m);
  });

  describe('escapeHtml', () => {
    const { escapeHtml } = loadTopLevelHelpers();

    it('escapes HTML special characters', () => {
      expect(typeof escapeHtml).toBe('function');
      expect(escapeHtml('<script>alert("xss")</script>')).toBe(
        '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'
      );
      expect(escapeHtml("a & b 'c' > d < e")).toBe(
        'a &amp; b &#39;c&#39; &gt; d &lt; e'
      );
    });

    it('prevents attribute breakout payloads', () => {
      expect(escapeHtml('" onmouseover="alert(1)')).toBe(
        '&quot; onmouseover=&quot;alert(1)'
      );
    });

    it('handles null, undefined, numbers, and plain strings', () => {
      expect(escapeHtml(null)).toBe('');
      expect(escapeHtml(undefined)).toBe('');
      expect(escapeHtml(8080)).toBe('8080');
      expect(escapeHtml('node')).toBe('node');
    });
  });

  describe('matchesProcessName parity with portManager.js', () => {
    const { matchesProcessName } = loadTopLevelHelpers();

    it('matches exact names case-insensitively', () => {
      expect(typeof matchesProcessName).toBe('function');
      expect(matchesProcessName('postgres', 'postgres')).toBe(true);
      expect(matchesProcessName('WindowServer', 'windowserver')).toBe(true);
      expect(matchesProcessName('DOCKER', 'docker')).toBe(true);
    });

    it('matches basenames of Unix and Windows paths', () => {
      expect(matchesProcessName('/usr/local/bin/redis', 'redis')).toBe(true);
      expect(matchesProcessName('C:\\Program Files\\Docker\\docker', 'docker')).toBe(true);
    });

    it('matches structural dot-separated tokens', () => {
      expect(matchesProcessName('com.docker.backend', 'docker')).toBe(true);
      expect(matchesProcessName('redis.exe', 'redis')).toBe(true);
      expect(matchesProcessName('/Applications/Docker.app/Contents/MacOS/com.docker.backend', 'docker')).toBe(true);
    });

    it('does not match arbitrary substrings or hyphen/underscore-joined names', () => {
      expect(matchesProcessName('my-redis-tool', 'redis')).toBe(false);
      expect(matchesProcessName('initdb', 'init')).toBe(false);
      expect(matchesProcessName('postgres_backup', 'postgres')).toBe(false);
      expect(matchesProcessName('node', 'init')).toBe(false);
    });

    it('returns false for empty or nullish inputs', () => {
      expect(matchesProcessName('', 'node')).toBe(false);
      expect(matchesProcessName('node', '')).toBe(false);
      expect(matchesProcessName(null, 'node')).toBe(false);
      expect(matchesProcessName('node', undefined)).toBe(false);
    });
  });

  describe('v3 row helpers', () => {
    const { isPortProtected, formatMetaLine, getGracefulStopCommand } = loadTopLevelHelpers();

    it('identifies protected services and system ports accurately', () => {
      expect(isPortProtected({ port: 3000, command: 'next-server' })).toBe(false);
      expect(isPortProtected({ port: 5432, command: 'postgres' })).toBe(true);
      expect(isPortProtected({ port: 80, command: 'node' })).toBe(true);
      expect(isPortProtected({ port: 8080, command: 'custom', protected: true })).toBe(true);
    });

    it('formats metadata line and includes CPU only when > 5%', () => {
      expect(formatMetaLine({ pid: 48210, memory: '142 MB', cpu: '1.2' })).toBe('PID 48210 · 142 MB');
      expect(formatMetaLine({ pid: 48210, memory: '142 MB', cpu: '12.4' })).toBe('PID 48210 · 142 MB · 12.4% CPU');
    });

    it('returns graceful stop commands', () => {
      expect(getGracefulStopCommand({ pid: 1234, command: 'node' })).toBe('kill -15 1234');
      expect(getGracefulStopCommand({ pid: 2222, command: 'redis-server' })).toBe('redis-cli shutdown');
    });
  });
});

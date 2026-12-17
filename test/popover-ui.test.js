const fs = require('fs');
const path = require('path');
const { describe, it, expect } = require('@jest/globals');

const {
  FAVORITES_STORAGE_KEY,
  escapeHtml,
  getDisplayName,
  isProtectedPort,
  loadFavorites,
  saveFavorites,
  formatMetaLine,
  groupAndSortPorts,
  findQuickFreeTarget,
  getRestartCommand
} = require('../src/popover.js');

const popoverHtmlPath = path.join(__dirname, '..', 'src', 'popover.html');
const popoverCssPath = path.join(__dirname, '..', 'src', 'popover.css');
const popoverJsPath = path.join(__dirname, '..', 'src', 'popover.js');

const popoverHtml = fs.readFileSync(popoverHtmlPath, 'utf8');
const popoverCss = fs.readFileSync(popoverCssPath, 'utf8');
const popoverJs = fs.readFileSync(popoverJsPath, 'utf8');

describe('popover.js helpers and popover UI contracts', () => {
  describe('escapeHtml', () => {
    it('escapes HTML special characters and prevents XSS', () => {
      expect(escapeHtml('<script>alert("xss")</script>')).toBe(
        '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'
      );
      expect(escapeHtml("a & b 'c' > d < e")).toBe(
        'a &amp; b &#39;c&#39; &gt; d &lt; e'
      );
      expect(escapeHtml('" onclick="evil()')).toBe(
        '&quot; onclick=&quot;evil()'
      );
    });

    it('handles nullish, numeric, and plain string inputs', () => {
      expect(escapeHtml(null)).toBe('');
      expect(escapeHtml(undefined)).toBe('');
      expect(escapeHtml(3000)).toBe('3000');
      expect(escapeHtml('next-server')).toBe('next-server');
    });
  });

  describe('groupAndSortPorts', () => {
    const samplePorts = [
      { port: 8080, pid: 102, command: 'vite', process: 'node', memory: '95 MB', protected: false, killable: true },
      { port: 3000, pid: 101, command: 'next-server', process: 'node', memory: '142 MB', protected: false, killable: true },
      { port: 5173, pid: 103, command: 'vite', process: 'node', memory: '64 MB', protected: false, killable: true },
      { port: 5432, pid: 201, command: 'postgres', process: 'postgres', memory: '110 MB', protected: true, killable: false },
      { port: 6379, pid: 202, command: 'redis-server', process: 'redis', memory: '28 MB', protected: false, killable: false },
      { port: 22, pid: 200, command: 'sshd', process: 'sshd', memory: '12 MB', protected: true, killable: false }
    ];

    it('separates dev servers from protected services and sorts by port ascending', () => {
      const grouped = groupAndSortPorts(samplePorts, new Set(), '');
      expect(grouped.devServers.map((p) => p.port)).toEqual([3000, 5173, 8080]);
      expect(grouped.protectedServices.map((p) => p.port)).toEqual([22, 5432, 6379]);
      expect(grouped.allVisible.map((p) => p.port)).toEqual([3000, 5173, 8080, 22, 5432, 6379]);
    });

    it('sorts pinned ports to the top of their own section', () => {
      const favorites = new Set([8080, 6379]);
      const grouped = groupAndSortPorts(samplePorts, favorites, '');
      expect(grouped.devServers.map((p) => p.port)).toEqual([8080, 3000, 5173]);
      expect(grouped.protectedServices.map((p) => p.port)).toEqual([6379, 22, 5432]);
    });

    it('filters by port number, leading colon port, process name, or PID', () => {
      expect(groupAndSortPorts(samplePorts, new Set(), 'vite').allVisible.map((p) => p.port)).toEqual([5173, 8080]);
      expect(groupAndSortPorts(samplePorts, new Set(), ':3000').allVisible.map((p) => p.port)).toEqual([3000]);
      expect(groupAndSortPorts(samplePorts, new Set(), '201').allVisible.map((p) => p.port)).toEqual([5432]);
    });
  });

  describe('findQuickFreeTarget', () => {
    const activePorts = [
      { port: 3000, pid: 101, command: 'next-server', protected: false, killable: true },
      { port: 5432, pid: 201, command: 'postgres', protected: true, killable: false }
    ];

    it('returns null for empty or non-numeric text queries', () => {
      expect(findQuickFreeTarget(activePorts, '')).toBeNull();
      expect(findQuickFreeTarget(activePorts, '   ')).toBeNull();
      expect(findQuickFreeTarget(activePorts, 'next')).toBeNull();
      expect(findQuickFreeTarget(activePorts, '3000a')).toBeNull();
    });

    it('returns null when port number is out of range or not actively listening', () => {
      expect(findQuickFreeTarget(activePorts, '0')).toBeNull();
      expect(findQuickFreeTarget(activePorts, '70000')).toBeNull();
      expect(findQuickFreeTarget(activePorts, '9999')).toBeNull();
    });

    it('returns matching active port for exact port number or :port', () => {
      expect(findQuickFreeTarget(activePorts, '3000')).toEqual(activePorts[0]);
      expect(findQuickFreeTarget(activePorts, ':3000')).toEqual(activePorts[0]);
      expect(findQuickFreeTarget(activePorts, ' 5432 ')).toEqual(activePorts[1]);
    });
  });

  describe('favorites storage and metadata formatting', () => {
    it('uses portcleaner-favorites key and round-trips pinned ports', () => {
      expect(FAVORITES_STORAGE_KEY).toBe('portcleaner-favorites');
      const store = new Map();
      const mockStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, v)
      };

      saveFavorites(new Set([8080, 3000]), mockStorage);
      expect(store.get('portcleaner-favorites')).toBe('[3000,8080]');

      const loaded = loadFavorites(mockStorage);
      expect(Array.from(loaded)).toEqual([3000, 8080]);
    });

    it('formats metadata lines and restart commands cleanly', () => {
      expect(formatMetaLine({ pid: 48210, memory: '142 MB' })).toBe('PID 48210 · 142 MB');
      expect(formatMetaLine({ pid: 48210, memory: '' })).toBe('PID 48210');
      expect(getDisplayName({ command: 'next-server', process: 'node' })).toBe('next-server');
      expect(isProtectedPort({ protected: false, killable: false })).toBe(true);
      expect(getRestartCommand('next-server', 3000)).toBe('npm run dev');
    });
  });

  describe('CSP, stylesheet ordering, and accessibility contracts', () => {
    it('links tokens.css before popover.css', () => {
      const tokensIdx = popoverHtml.indexOf('href="tokens.css"');
      const popoverIdx = popoverHtml.indexOf('href="popover.css"');
      expect(tokensIdx).toBeGreaterThan(-1);
      expect(popoverIdx).toBeGreaterThan(-1);
      expect(tokensIdx).toBeLessThan(popoverIdx);
    });

    it('enforces strict CSP with zero inline scripts, event handlers, or style attributes', () => {
      expect(popoverHtml).toContain(
        'content="default-src \'self\'; script-src \'self\'; style-src \'self\';"'
      );
      expect(popoverHtml).not.toMatch(/\son[a-z]+\s*=/i);
      expect(popoverHtml).not.toMatch(/\sstyle\s*=/i);
      expect(popoverHtml).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
      expect(popoverJs).not.toMatch(/\sonclick\s*=/i);
    });

    it('includes aria-live polite toast region and WCAG AAA accent-ink pairing', () => {
      expect(popoverHtml).toContain('aria-live="polite"');
      expect(popoverHtml).toContain('id="popoverSearch"');
      expect(popoverCss).toContain('background: var(--accent);');
      expect(popoverCss).toContain('color: var(--accent-ink);');
    });
  });
});

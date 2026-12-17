const { describe, it, expect, beforeEach, afterEach } = require('@jest/globals');

const routes = { get: {}, post: {} };
const mockSgMail = {
  setApiKey: jest.fn(),
  send: jest.fn().mockResolvedValue([{}])
};
const mockApp = {
  use: jest.fn(),
  get: jest.fn((path, ...handlers) => {
    routes.get[path] = handlers;
  }),
  post: jest.fn((path, ...handlers) => {
    routes.post[path] = handlers;
  }),
  listen: jest.fn()
};
const mockExpress = jest.fn(() => mockApp);
mockExpress.json = jest.fn(() => (req, res, next) => next());

jest.mock('express', () => mockExpress, { virtual: true });
jest.mock('cors', () => jest.fn(() => (req, res, next) => next()), { virtual: true });
jest.mock('@sendgrid/mail', () => mockSgMail, { virtual: true });
jest.mock('dotenv', () => ({ config: jest.fn() }), { virtual: true });

const { app, escapeHtml, createRateLimiter } = require('../api/server');

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

async function runRoute(handlers, req, res) {
  for (const handler of handlers) {
    let nextCalled = false;
    const next = () => {
      nextCalled = true;
    };
    await handler(req, res, next);
    if (!nextCalled) {
      break;
    }
  }
}

describe('API Server Security', () => {
  const originalPurchaseKey = process.env.PURCHASE_API_KEY;

  beforeEach(() => {
    mockSgMail.send.mockClear();
  });

  afterEach(() => {
    if (originalPurchaseKey === undefined) {
      delete process.env.PURCHASE_API_KEY;
    } else {
      process.env.PURCHASE_API_KEY = originalPurchaseKey;
    }
  });

  describe('module exports', () => {
    it('exports app, escapeHtml, and createRateLimiter without listening on import', () => {
      expect(app).toBe(mockApp);
      expect(typeof escapeHtml).toBe('function');
      expect(typeof createRateLimiter).toBe('function');
      expect(mockApp.listen).not.toHaveBeenCalled();
    });
  });

  describe('escapeHtml', () => {
    it('escapes &, <, >, ", and single quotes', () => {
      expect(escapeHtml(`<script>alert("xss" & 'test')</script>`)).toBe(
        '&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;test&#39;)&lt;/script&gt;'
      );
    });

    it('handles null, undefined, and non-string values safely', () => {
      expect(escapeHtml(null)).toBe('');
      expect(escapeHtml(undefined)).toBe('');
      expect(escapeHtml(42)).toBe('42');
    });
  });

  describe('createRateLimiter', () => {
    it('allows requests up to the limit and blocks subsequent ones with 429', () => {
      const limiter = createRateLimiter({ windowMs: 60000, max: 3 });
      const req = { ip: '192.0.2.10' };

      for (let i = 0; i < 3; i += 1) {
        const res = createMockRes();
        const next = jest.fn();
        limiter(req, res, next);
        expect(next).toHaveBeenCalledTimes(1);
        expect(res.statusCode).toBe(200);
      }

      const blockedRes = createMockRes();
      const blockedNext = jest.fn();
      limiter(req, blockedRes, blockedNext);
      expect(blockedNext).not.toHaveBeenCalled();
      expect(blockedRes.statusCode).toBe(429);
      expect(blockedRes.body).toEqual({
        error: 'Too many requests. Please try again later.'
      });
    });

    it('tracks different IPs independently', () => {
      const limiter = createRateLimiter({ windowMs: 60000, max: 1 });

      const firstRes = createMockRes();
      const firstNext = jest.fn();
      limiter({ ip: '198.51.100.1' }, firstRes, firstNext);
      expect(firstNext).toHaveBeenCalledTimes(1);

      const secondIpRes = createMockRes();
      const secondIpNext = jest.fn();
      limiter({ ip: '198.51.100.2' }, secondIpRes, secondIpNext);
      expect(secondIpNext).toHaveBeenCalledTimes(1);
    });
  });

  describe('POST /api/purchase-notification', () => {
    const validBody = {
      customerEmail: 'buyer@example.com',
      customerName: '<b>Buyer</b>',
      product: 'PortCleaner\r\nBcc: evil@example.com',
      amount: 19,
      licenseKey: 'KEY-<123>'
    };

    it('returns 503 when PURCHASE_API_KEY is not configured', async () => {
      delete process.env.PURCHASE_API_KEY;
      const req = { headers: { 'x-api-key': 'anything' }, body: validBody };
      const res = createMockRes();

      await runRoute(routes.post['/api/purchase-notification'], req, res);

      expect(res.statusCode).toBe(503);
      expect(res.body).toEqual({ error: 'Purchase notification endpoint not configured' });
      expect(mockSgMail.send).not.toHaveBeenCalled();
    });

    it('returns 401 when x-api-key header is missing or invalid', async () => {
      process.env.PURCHASE_API_KEY = 'super-secret-key';

      const missingRes = createMockRes();
      await runRoute(
        routes.post['/api/purchase-notification'],
        { headers: {}, body: validBody },
        missingRes
      );
      expect(missingRes.statusCode).toBe(401);
      expect(missingRes.body).toEqual({ error: 'Unauthorized' });

      const wrongLenRes = createMockRes();
      await runRoute(
        routes.post['/api/purchase-notification'],
        { headers: { 'x-api-key': 'short' }, body: validBody },
        wrongLenRes
      );
      expect(wrongLenRes.statusCode).toBe(401);
      expect(wrongLenRes.body).toEqual({ error: 'Unauthorized' });

      const sameLenWrongRes = createMockRes();
      await runRoute(
        routes.post['/api/purchase-notification'],
        { headers: { 'x-api-key': 'super-secret-kez' }, body: validBody },
        sameLenWrongRes
      );
      expect(sameLenWrongRes.statusCode).toBe(401);
      expect(sameLenWrongRes.body).toEqual({ error: 'Unauthorized' });
    });

    it('returns 400 when required fields are missing or customerEmail is invalid', async () => {
      process.env.PURCHASE_API_KEY = 'super-secret-key';

      const missingFieldRes = createMockRes();
      await runRoute(
        routes.post['/api/purchase-notification'],
        {
          headers: { 'x-api-key': 'super-secret-key' },
          body: { customerEmail: 'buyer@example.com' }
        },
        missingFieldRes
      );
      expect(missingFieldRes.statusCode).toBe(400);

      const badEmailRes = createMockRes();
      await runRoute(
        routes.post['/api/purchase-notification'],
        {
          headers: { 'x-api-key': 'super-secret-key' },
          body: { ...validBody, customerEmail: 'not-an-email' }
        },
        badEmailRes
      );
      expect(badEmailRes.statusCode).toBe(400);
    });

    it('sends escaped HTML and sanitized subjects when authorized and valid', async () => {
      process.env.PURCHASE_API_KEY = 'super-secret-key';
      const req = {
        headers: { 'x-api-key': 'super-secret-key' },
        body: validBody
      };
      const res = createMockRes();

      await runRoute(routes.post['/api/purchase-notification'], req, res);

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ success: true });
      expect(mockSgMail.send).toHaveBeenCalledTimes(2);

      const customerMsg = mockSgMail.send.mock.calls[0][0];
      expect(customerMsg.subject).not.toMatch(/[\r\n]/);
      expect(customerMsg.html).toContain('&lt;b&gt;Buyer&lt;/b&gt;');
      expect(customerMsg.html).toContain('KEY-&lt;123&gt;');
    });
  });

  describe('POST /api/contact', () => {
    it('returns 400 when email format is invalid', async () => {
      const req = {
        ip: '203.0.113.5',
        body: { name: 'Alice', email: 'invalid-email', message: 'Hello' }
      };
      const res = createMockRes();

      await runRoute(routes.post['/api/contact'], req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ error: 'Invalid email address' });
    });

    it('escapes HTML fields and strips CR/LF from subject', async () => {
      const req = {
        ip: '203.0.113.6',
        body: {
          name: '<img src=x onerror=alert(1)>',
          email: 'alice@example.com',
          inquiryType: 'Support\r\nBcc: attacker@example.com',
          message: '<b>Hello</b>\nLine 2'
        }
      };
      const res = createMockRes();

      await runRoute(routes.post['/api/contact'], req, res);

      expect(res.statusCode).toBe(200);
      expect(mockSgMail.send).toHaveBeenCalledTimes(2);

      const adminMsg = mockSgMail.send.mock.calls[0][0];
      expect(adminMsg.subject).not.toMatch(/[\r\n]/);
      expect(adminMsg.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
      expect(adminMsg.html).toContain('&lt;b&gt;Hello&lt;/b&gt;<br>Line 2');
    });
  });
});

const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const sgMail = require('@sendgrid/mail');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3001;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function escapeHtml(str) {
  if (str === null || str === undefined) {
    return '';
  }
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHeader(str) {
  if (str === null || str === undefined) {
    return '';
  }
  return String(str).replace(/[\r\n]+/g, '');
}

function isValidEmail(email) {
  return typeof email === 'string' && EMAIL_REGEX.test(email);
}

function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 5 } = {}) {
  const hits = new Map();

  const cleanup = () => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (now >= entry.resetAt) {
        hits.delete(key);
      }
    }
  };

  const cleanupTimer = setInterval(cleanup, windowMs);
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  return function rateLimiter(req, res, next) {
    const now = Date.now();
    const ip =
      req.ip ||
      (req.connection && req.connection.remoteAddress) ||
      (req.socket && req.socket.remoteAddress) ||
      'unknown';

    const entry = hits.get(ip);
    if (!entry || now >= entry.resetAt) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (entry.count >= max) {
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }

    entry.count += 1;
    return next();
  };
}

// Initialize SendGrid
if (process.env.SENDGRID_API_KEY) {
  sgMail.setApiKey(process.env.SENDGRID_API_KEY);
}

// Middleware
app.use(cors());
app.use(express.json());

const contactRateLimiter = createRateLimiter();
const waitlistRateLimiter = createRateLimiter();

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'OK', message: 'API is running' });
});

// Contact form endpoint
app.post('/api/contact', contactRateLimiter, async (req, res) => {
  const { name, email, inquiryType, message } = req.body || {};

  // Validation
  if (!name || !email || !message) {
    return res.status(400).json({ error: 'Name, email, and message are required' });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({ error: 'Invalid email address' });
  }

  const safeName = escapeHtml(name);
  const safeEmail = escapeHtml(email);
  const safeInquiryType = escapeHtml(inquiryType || 'Not specified');
  const safeMessageHtml = escapeHtml(message).replace(/\n/g, '<br>');

  const msg = {
    to: process.env.YOUR_EMAIL || 'me@minorkeith.com',
    from: process.env.SENDGRID_FROM_EMAIL || 'noreply@minorkeith.com',
    subject: sanitizeHeader(`[Contact Form] ${inquiryType || 'General Inquiry'} from ${name}`),
    text: `
Name: ${name}
Email: ${email}
Inquiry Type: ${inquiryType || 'Not specified'}

Message:
${message}
    `,
    html: `
<h3>New Contact Form Submission</h3>
<p><strong>Name:</strong> ${safeName}</p>
<p><strong>Email:</strong> ${safeEmail}</p>
<p><strong>Inquiry Type:</strong> ${safeInquiryType}</p>
<p><strong>Message:</strong></p>
<p>${safeMessageHtml}</p>
    `,
    reply_to: email
  };

  try {
    await sgMail.send(msg);

    // Send auto-reply to user
    const autoReply = {
      to: email,
      from: process.env.SENDGRID_FROM_EMAIL || 'noreply@minorkeith.com',
      subject: 'Thanks for reaching out!',
      text: `Hi ${name},

Thanks for getting in touch! I've received your message and will get back to you within 48 hours.

Best,
Minor Keith`,
      html: `
<p>Hi ${safeName},</p>
<p>Thanks for getting in touch! I've received your message and will get back to you within 48 hours.</p>
<p>Best,<br>Minor Keith</p>
      `
    };

    await sgMail.send(autoReply);

    res.json({ success: true, message: 'Message sent successfully!' });
  } catch (error) {
    console.error('SendGrid error:', error);
    res.status(500).json({ error: 'Failed to send message. Please try again.' });
  }
});

// Waitlist signup endpoint
app.post('/api/waitlist', waitlistRateLimiter, async (req, res) => {
  const { email, product } = req.body || {};

  // Validation
  if (!email || !product) {
    return res.status(400).json({ error: 'Email and product are required' });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({ error: 'Invalid email address' });
  }

  const safeProduct = escapeHtml(product);
  const safeEmail = escapeHtml(email);

  // Send notification to you
  const notificationMsg = {
    to: process.env.YOUR_EMAIL || 'me@minorkeith.com',
    from: process.env.SENDGRID_FROM_EMAIL || 'noreply@minorkeith.com',
    subject: sanitizeHeader(`[Waitlist] New signup for ${product}`),
    text: `New waitlist signup!\n\nProduct: ${product}\nEmail: ${email}`,
    html: `
<h3>New Waitlist Signup</h3>
<p><strong>Product:</strong> ${safeProduct}</p>
<p><strong>Email:</strong> ${safeEmail}</p>
    `
  };

  // Send confirmation to user
  const confirmationMsg = {
    to: email,
    from: process.env.SENDGRID_FROM_EMAIL || 'noreply@minorkeith.com',
    subject: sanitizeHeader(`You're on the ${product} waitlist!`),
    text: `Thanks for your interest in ${product}!

You're now on the waitlist. I'll email you as soon as it's ready for launch.

Expected launch: Q1 2025

In the meantime, feel free to check out PortCleaner if you haven't already!

Best,
Minor Keith`,
    html: `
<p>Thanks for your interest in ${safeProduct}!</p>
<p>You're now on the waitlist. I'll email you as soon as it's ready for launch.</p>
<p><strong>Expected launch:</strong> Q1 2025</p>
<p>In the meantime, feel free to check out PortCleaner if you haven't already!</p>
<p>Best,<br>Minor Keith</p>
    `
  };

  try {
    // Send both emails
    await Promise.all([
      sgMail.send(notificationMsg),
      sgMail.send(confirmationMsg)
    ]);

    // In production, you'd also save to a database here
    // For now, we'll just send the emails

    res.json({ success: true, message: 'Successfully joined waitlist!' });
  } catch (error) {
    console.error('SendGrid error:', error);
    res.status(500).json({ error: 'Failed to join waitlist. Please try again.' });
  }
});

// Purchase notification (for when payment is processed)
app.post('/api/purchase-notification', async (req, res) => {
  const expectedKey = process.env.PURCHASE_API_KEY;
  if (!expectedKey) {
    return res.status(503).json({ error: 'Purchase notification endpoint not configured' });
  }

  const providedKey = req.headers && req.headers['x-api-key'];
  if (typeof providedKey !== 'string') {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const providedBuf = Buffer.from(providedKey);
  const expectedBuf = Buffer.from(expectedKey);
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { customerEmail, customerName, product, amount, licenseKey } = req.body || {};

  if (
    !customerEmail ||
    !customerName ||
    !product ||
    amount === undefined ||
    amount === null ||
    amount === '' ||
    !licenseKey
  ) {
    return res.status(400).json({
      error: 'customerEmail, customerName, product, amount, and licenseKey are required'
    });
  }

  if (!isValidEmail(customerEmail)) {
    return res.status(400).json({ error: 'Invalid customer email address' });
  }

  const safeCustomerName = escapeHtml(customerName);
  const safeProduct = escapeHtml(product);
  const safeLicenseKey = escapeHtml(licenseKey);

  // Send license key to customer
  const customerMsg = {
    to: customerEmail,
    from: process.env.SENDGRID_FROM_EMAIL || 'noreply@minorkeith.com',
    subject: sanitizeHeader(`Your ${product} License Key`),
    text: `Hi ${customerName},

Thank you for purchasing ${product}!

Your license key: ${licenseKey}

Installation instructions:
1. Download ${product} from: [download link]
2. Enter your license key when prompted
3. Enjoy!

If you have any issues, just reply to this email.

Best,
Minor Keith`,
    html: `
<p>Hi ${safeCustomerName},</p>
<p>Thank you for purchasing ${safeProduct}!</p>
<p><strong>Your license key:</strong> <code>${safeLicenseKey}</code></p>
<h3>Installation instructions:</h3>
<ol>
  <li>Download ${safeProduct} from: [download link]</li>
  <li>Enter your license key when prompted</li>
  <li>Enjoy!</li>
</ol>
<p>If you have any issues, just reply to this email.</p>
<p>Best,<br>Minor Keith</p>
    `
  };

  // Notification to you
  const notificationMsg = {
    to: process.env.YOUR_EMAIL || 'me@minorkeith.com',
    from: process.env.SENDGRID_FROM_EMAIL || 'noreply@minorkeith.com',
    subject: sanitizeHeader(`[Sale] ${product} purchased for $${amount}`),
    text: `New sale!\n\nProduct: ${product}\nCustomer: ${customerName} (${customerEmail})\nAmount: $${amount}\nLicense: ${licenseKey}`,
  };

  try {
    await Promise.all([
      sgMail.send(customerMsg),
      sgMail.send(notificationMsg)
    ]);

    res.json({ success: true });
  } catch (error) {
    console.error('SendGrid error:', error);
    res.status(500).json({ error: 'Failed to send purchase confirmation' });
  }
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`API server running on port ${PORT}`);
  });
}

module.exports = { app, escapeHtml, createRateLimiter };

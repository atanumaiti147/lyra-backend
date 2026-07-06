const rateLimit = require('express-rate-limit');

// General safety net across the whole app.
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down and try again shortly.' },
});

// Discord OAuth login/callback — generous but capped to blunt credential
// stuffing / repeated OAuth abuse against this route.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please wait a few minutes and try again.' },
});

// Admin TOTP verification — the most sensitive endpoint in the app.
// Deliberately strict: 6-digit codes are brute-forceable if unthrottled.
const adminTotpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many incorrect codes. Please wait 10 minutes before trying again.' },
});

// Ticket creation — prevents spamming the support Discord server with
// channels.
const ticketCreateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many tickets created. Please wait before opening another.' },
});

// Chat messages inside a ticket (used as an Express limiter if ever exposed
// over HTTP; the Socket.IO handler in server.js applies its own in-memory
// throttle using the same numbers since sockets bypass Express middleware).
const ticketMessageLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'You are sending messages too fast.' },
});

// Admin content/role mutation endpoints.
const adminActionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many admin actions in a short time. Please slow down.' },
});

// Admin read-only endpoints (/status, /users, /content, /settings). Looser
// than adminActionLimiter since these are just page loads, but still capped
// so the admin panel can't be hammered/scraped.
const adminReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 150,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests to the admin panel. Please slow down.' },
});

// Reading/closing a specific ticket by ID. Ticket IDs are random, but this
// still stops brute-force enumeration attempts against /api/tickets/:id.
const ticketActionLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many ticket requests. Please slow down and try again shortly.' },
});

module.exports = {
  globalLimiter,
  authLimiter,
  adminTotpLimiter,
  ticketCreateLimiter,
  ticketMessageLimiter,
  adminActionLimiter,
  adminReadLimiter,
  ticketActionLimiter,
};

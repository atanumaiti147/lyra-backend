// ---------------------------------------------------------------------------
// Lightweight CSRF protection (synchronizer token pattern) using the
// existing express-session — no extra cookie/package needed.
//
// Usage:
//   router.get('/me', csrf.attachToken, handler)  // puts res.locals.csrfToken
//                                                     on THIS route's response
//   router.post('/x', csrf.verify, handler)        // rejects requests with a
//                                                     missing/incorrect token
//
// IMPORTANT: attachToken must only be applied to the specific routes that
// hand a token back to the frontend (currently /api/me, /api/csrf, and the
// admin status/users routes) — NOT as a global app.use(). Applying it
// globally means every GET request racing on page load (e.g. /api/me +
// /api/config firing in parallel on a brand-new session) can each generate
// a different random token and stomp on each other's session.save(),
// leaving the frontend holding a token that no longer matches what's
// actually stored server-side.
//
// In EJS forms:  <input type="hidden" name="_csrf" value="<%= csrfToken %>">
// ---------------------------------------------------------------------------

const crypto = require('crypto');

function attachToken(req, res, next) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  }
  res.locals.csrfToken = req.session.csrfToken;
  next();
}

function safeCompare(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  // Lengths must match for timingSafeEqual, but comparing lengths first
  // leaks a tiny bit of info; that's an acceptable, standard trade-off here.
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verify(req, res, next) {
  const sent = (req.body && req.body._csrf) || req.headers['x-csrf-token'];
  if (sent && req.session.csrfToken && safeCompare(sent, req.session.csrfToken)) {
    return next();
  }
  return res.status(403).json({ error: 'Invalid or missing CSRF token. Please refresh and try again.' });
}

module.exports = { attachToken, verify };

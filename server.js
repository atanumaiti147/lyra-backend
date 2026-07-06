const http = require('http');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const cors = require('cors');
const hpp = require('hpp');
const { Server } = require('socket.io');

const config = require('./src/config');
const passport = require('./src/passport');
const bot = require('./src/discordBot');
const db = require('./src/db');
const csrf = require('./src/middleware/csrf');
const { globalLimiter, authLimiter } = require('./src/middleware/rateLimiters');

const authRouter = require('./src/routes/auth');
const apiRouter = require('./src/routes/api');
const adminRouter = require('./src/routes/admin');

// Safety net: if any route/promise anywhere throws without being caught
// (e.g. a DB call failing because a table/migration is missing), log it
// instead of letting Node crash the entire server process.
process.on('unhandledRejection', (reason) => {
  console.error('[server] Unhandled promise rejection (server stays up):', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[server] Uncaught exception (server stays up):', err);
});

const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: config.frontendUrl ? { origin: config.frontendUrl, credentials: true } : undefined,
});

// Needed on Render/any reverse proxy so req.secure, req.ip, and secure
// cookies behave correctly.
app.set('trust proxy', 1);

// ---------------- Security headers ----------------
// This is now a pure JSON API + Socket.IO server (the frontend/UI lives on
// Vercel), so CSP is mostly a formality here, but the other Helmet
// protections (no-sniff, frameguard, HSTS, etc.) still matter.
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(hpp());

// ---------------- CORS ----------------
// FRONTEND_URL must be set to your exact Vercel origin for cross-site
// cookies (login sessions) to work.
if (config.frontendUrl) {
  app.use(cors({ origin: config.frontendUrl, credentials: true }));
} else {
  console.warn('[cors] FRONTEND_URL is not set — cross-origin requests from your Vercel frontend will be blocked.');
}

// ---------------- Rate limiting ----------------
app.use(globalLimiter);
app.use('/auth', authLimiter);

app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(express.json({ limit: '100kb' }));

// ---------------- Sessions & auth ----------------
// NOTE: the default MemoryStore is fine for a single dev/small instance.
// On Render (or any multi-instance deploy) swap this for a shared store
// (e.g. connect-redis or a Postgres/Supabase session store) — nothing else
// in the app needs to change.
// "Cross-site" for cookie purposes is about the registrable domain, not the
// full origin — localhost:3000 and localhost:5173 are different origins
// but the SAME site, so a plain Lax cookie works fine between them (this is
// exactly the local dev setup: frontend on 5173, backend on 3000). Only a
// genuinely different hostname (e.g. onrender.com vs vercel.app in
// production) needs SameSite=None + Secure.
const crossSite =
  !!config.frontendUrl && new URL(config.frontendUrl).hostname !== new URL(config.siteUrl).hostname;
const sessionMiddleware = session({
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  name: 'lyra.sid',
  cookie: {
    maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
    httpOnly: true,
    // Secure must be true whenever SameSite=None (crossSite) since that's
    // always a real cross-domain HTTPS deployment (Render + Vercel). Plain
    // localhost-to-localhost dev (different ports, same hostname) is NOT
    // cross-site, so this stays false there and the cookie works over
    // plain HTTP without issue.
    secure: config.isProd || crossSite,
    sameSite: crossSite ? 'none' : 'lax', // 'none' needed since frontend (Vercel) and backend (Render) are different domains
  },
});

app.use(sessionMiddleware);
app.use(passport.initialize());
app.use(passport.session());
// NOTE: csrf.attachToken is intentionally NOT applied globally here.
// It used to run on every single request, which meant that several GET
// requests firing in parallel on page load (e.g. /api/me + /api/config +
// /api/commands, all hitting a brand-new session at once) would each see
// no csrfToken yet, each generate their OWN random token, and each try to
// save it to the session — whichever save finished last silently won,
// while the frontend had already cached a different (now-stale) token
// from an earlier response. That mismatch is what caused the intermittent
// "Invalid or missing CSRF token" error on ticket creation.
// Instead, attachToken is applied only on the specific routes that hand a
// token to the frontend (see routes/api.js and routes/admin.js), so it
// only ever runs once per relevant request instead of racing itself.

// Share the same session/passport pipeline with socket.io so sockets know
// who is connected without a separate login step.
io.engine.use(sessionMiddleware);
io.engine.use(passport.initialize());
io.engine.use(passport.session());

// ---------------- Routes ----------------
app.get('/', (req, res) => res.json({ ok: true, service: 'Lyra Music backend API' }));
app.use('/auth', authRouter);
app.use('/api/admin', adminRouter);
app.use('/api', apiRouter);

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[api] Unhandled error:', err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

// ---------------- Socket.io: live ticket chat bridge ----------------
bot.attachSocketServer(io);

// Simple in-memory per-user throttle for chat messages sent over the
// socket (Express rate-limit middleware doesn't apply to WebSocket
// frames, so we replicate the same limit here: 20 messages / minute).
const messageTimestamps = new Map();
function isRateLimited(userId) {
  const now = Date.now();
  const windowMs = 60 * 1000;
  const max = 20;
  const arr = (messageTimestamps.get(userId) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  messageTimestamps.set(userId, arr);
  return arr.length > max;
}

io.on('connection', (socket) => {
  const user = socket.request.user;

  socket.on('join_ticket', async (ticketId) => {
    if (!user) return socket.emit('auth_error', 'Please log in.');
    if (typeof ticketId !== 'string' || ticketId.length > 64) return;
    const ticket = await db.getTicket(ticketId);
    if (!ticket) return;
    const allowed = ticket.userId === user.id || user.staff;
    if (!allowed) return;
    socket.join(`ticket:${ticketId}`);
  });

  socket.on('send_message', async ({ ticketId, content }) => {
    if (!user) return socket.emit('auth_error', 'Please log in.');
    if (typeof ticketId !== 'string' || ticketId.length > 64) return;
    if (!content || typeof content !== 'string' || !content.trim()) return;
    if (isRateLimited(user.id)) {
      return socket.emit('auth_error', 'You are sending messages too fast. Please slow down.');
    }
    const ticket = await db.getTicket(ticketId);
    if (!ticket || ticket.status !== 'open') return;
    const allowed = ticket.userId === user.id || user.staff;
    if (!allowed) return;

    const saved = await db.addMessage({
      ticketId,
      authorId: user.id,
      authorName: user.username,
      avatar: user.avatar,
      content: content.trim().slice(0, 2000),
      source: 'web',
      staff: !!user.staff,
    });

    io.to(`ticket:${ticketId}`).emit('message', saved);

    try {
      await bot.sendToChannel(ticket.channelId, {
        authorName: user.username,
        content: saved.content,
        isStaff: !!user.staff,
        avatar: user.avatar,
      });
    } catch (err) {
      console.error('[socket:send_message] failed to relay to discord', err.message);
    }
  });
});

// ---------------- Boot ----------------
async function main() {
  try {
    await bot.start();
  } catch (err) {
    console.error('[discord] Failed to log in. Check DISCORD_BOT_TOKEN in .env');
    console.error(err.message);
  }

  httpServer.listen(config.port, () => {
    console.log(`[api] Lyra Music backend running at ${config.siteUrl}`);
  });
}

main();

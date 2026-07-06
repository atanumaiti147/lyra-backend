// Simple, dependency-free JSON file store.
// Good enough for small-to-medium ticket volume. If you outgrow this,
// swap the read/write functions below for a real database (Postgres, MySQL...)
// without touching any of the route/socket code — they only call the
// functions exported here.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const rbac = require('./rbac');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');

const DEFAULT_CONTENT = {
  'terms-of-service': {
    title: 'Terms of Service',
    body:
      '<p>These Terms of Service ("Terms") govern your use of the Lyra Music Discord bot and this website. ' +
      'By inviting the bot to your server, logging in with Discord, or using our support ticket system, you agree to these Terms.</p>' +
      '<h3>1. Use of the Service</h3><p>You must comply with Discord\'s Terms of Service and Community Guidelines while using this bot. ' +
      'You may not use the bot for any unlawful purpose or to abuse, spam, or harm other users.</p>' +
      '<h3>2. Accounts</h3><p>Logging in uses Discord OAuth2. We never see or store your Discord password.</p>' +
      '<h3>3. Support Tickets</h3><p>Ticket contents are shared with our support staff via a private Discord channel to help resolve your issue.</p>' +
      '<h3>4. Changes</h3><p>We may update these Terms from time to time. Continued use of the bot after changes means you accept the revised Terms.</p>' +
      '<h3>5. Disclaimer</h3><p>The bot is provided "as is" without warranties of any kind. We are not liable for any damages arising from use of the service.</p>' +
      '<p><em>This is placeholder template text — replace it with your own reviewed Terms of Service before going live. This is not legal advice.</em></p>',
  },
  'privacy-policy': {
    title: 'Privacy Policy',
    body:
      '<p>This Privacy Policy explains what data Lyra Music collects and how it is used.</p>' +
      '<h3>1. Data We Collect</h3><p>When you log in with Discord, we receive your Discord user ID, username, and avatar. ' +
      'When you open a support ticket, we store the ticket subject, category, and messages you send.</p>' +
      '<h3>2. How We Use Data</h3><p>Your data is used solely to operate the bot, authenticate you, and provide support through the ticket system.</p>' +
      '<h3>3. Data Sharing</h3><p>Ticket messages are relayed to a private Discord channel visible only to you and our staff role. We do not sell your data.</p>' +
      '<h3>4. Data Retention</h3><p>Ticket data is retained as long as needed for support purposes and may be deleted on request.</p>' +
      '<h3>5. Contact</h3><p>For privacy questions or data deletion requests, open a support ticket or contact us via our support server.</p>' +
      '<p><em>This is placeholder template text — replace it with your own reviewed Privacy Policy before going live. This is not legal advice.</em></p>',
  },
  documentation: {
    title: 'Documentation',
    body:
      '<p>Welcome to the Lyra Music documentation. This page is fully editable from the Admin Dashboard.</p>' +
      '<h3>Getting Started</h3><p>Invite the bot to your server, then use <code>/play</code> to start playing music in your voice channel.</p>' +
      '<h3>Permissions</h3><p>Lyra needs permission to Connect and Speak in your voice channels, plus Send Messages in the text channel you use commands from.</p>' +
      '<h3>Need more help?</h3><p>Check the Commands page for the full command list, or open a Support ticket if you run into an issue.</p>',
  },
};

const DEFAULT_SITE_SETTINGS = {
  logoUrl: '',
  faviconUrl: '',
  seoTitle: 'Lyra Music — Discord Music Bot',
  seoDescription: 'Lyra Music is a free, high-quality Discord music bot with playlists, filters, and 24/7 support.',
};

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(
      DATA_FILE,
      JSON.stringify(
        {
          tickets: [],
          messages: [],
          counters: { ticket: 0 },
          users: [],
          content: DEFAULT_CONTENT,
          siteSettings: DEFAULT_SITE_SETTINGS,
        },
        null,
        2,
      ),
    );
  }
}

function read() {
  ensureStore();
  const raw = fs.readFileSync(DATA_FILE, 'utf-8');
  try {
    const data = JSON.parse(raw);
    // Backfill new fields for stores created before this feature existed.
    if (!data.users) data.users = [];
    if (!data.content) data.content = DEFAULT_CONTENT;
    if (!data.content.documentation) data.content.documentation = DEFAULT_CONTENT.documentation;
    if (!data.siteSettings) data.siteSettings = DEFAULT_SITE_SETTINGS;
    return data;
  } catch (e) {
    console.error('[db] Corrupt store.json, reinitializing.', e);
    const fresh = { tickets: [], messages: [], counters: { ticket: 0 }, users: [], content: DEFAULT_CONTENT, siteSettings: DEFAULT_SITE_SETTINGS };
    fs.writeFileSync(DATA_FILE, JSON.stringify(fresh, null, 2));
    return fresh;
  }
}

function write(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function id() {
  return crypto.randomBytes(8).toString('hex');
}

// ---------- Tickets ----------

function createTicket({ userId, username, avatar, subject, category, channelId }) {
  const data = read();
  data.counters.ticket += 1;
  const ticket = {
    id: id(),
    number: data.counters.ticket,
    userId,
    username,
    avatar,
    subject,
    category,
    channelId,
    status: 'open', // open | closed
    createdAt: Date.now(),
    closedAt: null,
    closedBy: null,
    claimedBy: null,
  };
  data.tickets.push(ticket);
  write(data);
  return ticket;
}

function getTicket(ticketId) {
  return read().tickets.find((t) => t.id === ticketId) || null;
}

function getTicketByChannel(channelId) {
  return read().tickets.find((t) => t.channelId === channelId) || null;
}

function getTicketsForUser(userId) {
  return read().tickets.filter((t) => t.userId === userId).sort((a, b) => b.createdAt - a.createdAt);
}

function getAllTickets() {
  return read().tickets.slice().sort((a, b) => b.createdAt - a.createdAt);
}

function getOpenTicketForUser(userId) {
  return read().tickets.find((t) => t.userId === userId && t.status === 'open') || null;
}

function updateTicket(ticketId, patch) {
  const data = read();
  const t = data.tickets.find((x) => x.id === ticketId);
  if (!t) return null;
  Object.assign(t, patch);
  write(data);
  return t;
}

function closeTicket(ticketId, closedBy) {
  return updateTicket(ticketId, { status: 'closed', closedAt: Date.now(), closedBy });
}

// ---------- Messages ----------

function addMessage({ ticketId, authorId, authorName, avatar, content, source, staff }) {
  const data = read();
  const msg = {
    id: id(),
    ticketId,
    authorId,
    authorName,
    avatar,
    content,
    source, // 'web' | 'discord'
    staff: !!staff,
    createdAt: Date.now(),
  };
  data.messages.push(msg);
  write(data);
  return msg;
}

function getMessages(ticketId) {
  return read()
    .messages.filter((m) => m.ticketId === ticketId)
    .sort((a, b) => a.createdAt - b.createdAt);
}

// ---------- Users (RBAC + TOTP) ----------

// Ensures a user row exists for this Discord ID and returns it, creating one
// with sane defaults (role 'user', no permissions, TOTP not set up) the
// first time we see them. The super admin ID always normalizes to role
// 'superadmin' regardless of what's stored (see src/rbac.js).
function upsertUser({ id: discordId, username, avatar }) {
  const data = read();
  let u = data.users.find((x) => x.id === discordId);
  if (!u) {
    u = {
      id: discordId,
      username,
      avatar,
      role: rbac.isSuperAdmin(discordId) ? 'superadmin' : 'user',
      permissions: [],
      totp: { enabled: false, secret: null, pendingSecret: null },
      createdAt: Date.now(),
    };
    data.users.push(u);
    write(data);
  } else {
    // Keep cached profile info fresh.
    let changed = false;
    if (u.username !== username) { u.username = username; changed = true; }
    if (u.avatar !== avatar) { u.avatar = avatar; changed = true; }
    if (changed) write(data);
  }
  return u;
}

function getUser(discordId) {
  return read().users.find((u) => u.id === discordId) || null;
}

function getAllUsers() {
  return read().users.slice().sort((a, b) => a.username.localeCompare(b.username));
}

function setUserRole(discordId, role) {
  const data = read();
  const u = data.users.find((x) => x.id === discordId);
  if (!u) return null;
  if (!rbac.ROLES.includes(role)) throw new Error('Invalid role');
  u.role = role;
  if (role !== 'admin') u.permissions = []; // clear stale perms if demoted
  write(data);
  return u;
}

function setUserPermissions(discordId, permissions) {
  const data = read();
  const u = data.users.find((x) => x.id === discordId);
  if (!u) return null;
  u.permissions = (permissions || []).filter((p) => rbac.ALL_PERMISSIONS.includes(p));
  write(data);
  return u;
}

function setPendingTotpSecret(discordId, base32Secret) {
  const data = read();
  const u = data.users.find((x) => x.id === discordId);
  if (!u) return null;
  u.totp.pendingSecret = base32Secret;
  write(data);
  return u;
}

function confirmTotpSecret(discordId) {
  const data = read();
  const u = data.users.find((x) => x.id === discordId);
  if (!u || !u.totp.pendingSecret) return null;
  u.totp.secret = u.totp.pendingSecret;
  u.totp.pendingSecret = null;
  u.totp.enabled = true;
  write(data);
  return u;
}

function resetTotp(discordId) {
  const data = read();
  const u = data.users.find((x) => x.id === discordId);
  if (!u) return null;
  u.totp = { enabled: false, secret: null, pendingSecret: null };
  write(data);
  return u;
}

// ---------- Editable site content (ToS, Privacy Policy, etc.) ----------

function getContent(key) {
  const data = read();
  return data.content[key] || null;
}

function getAllContent() {
  return read().content;
}

function setContent(key, { title, body }) {
  const data = read();
  data.content[key] = { title, body };
  write(data);
  return data.content[key];
}

// ---------- Site settings (logo, favicon, SEO title/description) ----------

function getSiteSettings() {
  return read().siteSettings;
}

function setSiteSettings(patch) {
  const data = read();
  data.siteSettings = { ...data.siteSettings, ...patch };
  write(data);
  return data.siteSettings;
}

module.exports = {
  createTicket,
  getTicket,
  getTicketByChannel,
  getTicketsForUser,
  getAllTickets,
  getOpenTicketForUser,
  updateTicket,
  closeTicket,
  addMessage,
  getMessages,

  upsertUser,
  getUser,
  getAllUsers,
  setUserRole,
  setUserPermissions,
  setPendingTotpSecret,
  confirmTotpSecret,
  resetTotp,

  getContent,
  getAllContent,
  setContent,

  getSiteSettings,
  setSiteSettings,
};

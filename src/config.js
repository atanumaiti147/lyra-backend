require('dotenv').config();

// NOTE: the previous version of this function defaulted `fallback` to ''
// and then checked `fallback === undefined`, which could never be true once
// a default parameter kicks in — so the missing-env-var warning never
// actually fired, even for required values like DISCORD_CLIENT_ID. We now
// tell "no fallback was passed" apart from "an empty fallback was passed"
// with a sentinel, so the warning fires correctly again.
const NO_FALLBACK = Symbol('no-fallback');
function required(name, fallback = NO_FALLBACK) {
  const v = process.env[name];
  if (!v && fallback === NO_FALLBACK) {
    console.warn(`[config] Missing required env var: ${name}`);
  }
  return v || (fallback === NO_FALLBACK ? '' : fallback);
}

module.exports = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: (process.env.NODE_ENV || 'development') === 'production',
  port: parseInt(process.env.PORT || '3000', 10),
  siteUrl: required('SITE_URL', 'http://localhost:3000'),
  // If your frontend is deployed separately (e.g. on Vercel) while this
  // backend runs elsewhere (e.g. on Render), set FRONTEND_URL to that
  // frontend's origin. Used for CORS + cross-site cookie settings.
  frontendUrl: process.env.FRONTEND_URL || null,
  sessionSecret: required('SESSION_SECRET', 'dev-secret-change-me'),

  discord: {
    clientId: required('DISCORD_CLIENT_ID'),
    clientSecret: required('DISCORD_CLIENT_SECRET'),
    botToken: required('DISCORD_BOT_TOKEN'),
    callbackUrl: required('DISCORD_CALLBACK_URL', 'http://localhost:3000/auth/discord/callback'),
  },

  guildId: required('SUPPORT_GUILD_ID'),
  ticketCategoryId: process.env.TICKET_CATEGORY_ID || null,
  staffRoleId: required('STAFF_ROLE_ID'),
  ticketPingRoleId: process.env.TICKET_PING_ROLE_ID || null,
  // Optional: a single text channel (ideally sitting inside the ticket
  // category) that receives a log entry every time a ticket is opened or
  // closed, instead of that noise being posted in the ticket channel itself.
  ticketLogChannelId: process.env.TICKET_LOG_CHANNEL_ID || null,

  botInviteUrl: required('BOT_INVITE_URL', '#'),
  supportServerInvite: required('SUPPORT_SERVER_INVITE', '#'),

  // --- RBAC ---
  // This Discord user ID is PERMANENTLY the super admin. It is enforced in
  // code (src/rbac.js), not just stored data, so no one — including other
  // admins — can demote it or change its permissions from the admin panel.
  superAdminId: required('SUPER_ADMIN_ID', '1262715192903467020'),

  // --- Optional Supabase (Postgres) backend ---
  // If both are set, src/db.js automatically uses Supabase instead of the
  // local data/store.json file. See src/db.supabase.js + supabase.sql.
  supabaseUrl: process.env.SUPABASE_URL || null,
  supabaseKey: process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY || null,
};

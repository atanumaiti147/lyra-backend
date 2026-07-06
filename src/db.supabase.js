// ---------------------------------------------------------------------------
// Supabase (Postgres) implementation of the exact same functions as
// db.local.js. src/db.js picks this file automatically when SUPABASE_URL
// and SUPABASE_SERVICE_KEY are set in .env — no other code needs to change.
//
// Run supabase.sql (project root) in your Supabase project's SQL editor
// once before using this backend.
// ---------------------------------------------------------------------------

// Node 20 and below don't have a native global WebSocket, but
// @supabase/supabase-js's realtime client requires one to even construct
// the client (even though this app never uses realtime subscriptions).
// This polyfills it using the `ws` package so it works on any Node version.
if (typeof globalThis.WebSocket === 'undefined') {
  globalThis.WebSocket = require('ws');
}

const { createClient } = require('@supabase/supabase-js');
const config = require('./config');
const rbac = require('./rbac');

const supabase = createClient(config.supabaseUrl, config.supabaseKey, {
  auth: { persistSession: false },
});

function crash(err, ctx) {
  console.error(`[db.supabase] ${ctx}`, err.message);
  throw err;
}

// ---------- Tickets ----------

async function createTicket({ userId, username, avatar, subject, category, channelId }) {
  const { data: counterRow, error: cErr } = await supabase.rpc('increment_ticket_counter');
  if (cErr) crash(cErr, 'createTicket:counter');
  const number = counterRow;

  const { data, error } = await supabase
    .from('tickets')
    .insert({
      number,
      user_id: userId,
      username,
      avatar,
      subject,
      category,
      channel_id: channelId,
      status: 'open',
    })
    .select()
    .single();
  if (error) crash(error, 'createTicket');
  return rowToTicket(data);
}

function rowToTicket(r) {
  if (!r) return null;
  return {
    id: r.id,
    number: r.number,
    userId: r.user_id,
    username: r.username,
    avatar: r.avatar,
    subject: r.subject,
    category: r.category,
    channelId: r.channel_id,
    status: r.status,
    createdAt: new Date(r.created_at).getTime(),
    closedAt: r.closed_at ? new Date(r.closed_at).getTime() : null,
    closedBy: r.closed_by,
    claimedBy: r.claimed_by,
  };
}

async function getTicket(ticketId) {
  const { data, error } = await supabase.from('tickets').select('*').eq('id', ticketId).maybeSingle();
  if (error) crash(error, 'getTicket');
  return rowToTicket(data);
}

async function getTicketByChannel(channelId) {
  const { data, error } = await supabase.from('tickets').select('*').eq('channel_id', channelId).maybeSingle();
  if (error) crash(error, 'getTicketByChannel');
  return rowToTicket(data);
}

async function getTicketsForUser(userId) {
  const { data, error } = await supabase
    .from('tickets')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false });
  if (error) crash(error, 'getTicketsForUser');
  return (data || []).map(rowToTicket);
}

async function getAllTickets() {
  const { data, error } = await supabase.from('tickets').select('*').order('created_at', { ascending: false });
  if (error) crash(error, 'getAllTickets');
  return (data || []).map(rowToTicket);
}

async function getOpenTicketForUser(userId) {
  const { data, error } = await supabase
    .from('tickets')
    .select('*')
    .eq('user_id', userId)
    .eq('status', 'open')
    .maybeSingle();
  if (error) crash(error, 'getOpenTicketForUser');
  return rowToTicket(data);
}

async function updateTicket(ticketId, patch) {
  const colMap = { channelId: 'channel_id', closedAt: 'closed_at', closedBy: 'closed_by', claimedBy: 'claimed_by' };
  const row = {};
  for (const [k, v] of Object.entries(patch)) row[colMap[k] || k] = v;
  const { data, error } = await supabase.from('tickets').update(row).eq('id', ticketId).select().maybeSingle();
  if (error) crash(error, 'updateTicket');
  return rowToTicket(data);
}

async function closeTicket(ticketId, closedBy) {
  return updateTicket(ticketId, { status: 'closed', closedAt: new Date().toISOString(), closedBy });
}

// ---------- Messages ----------

async function addMessage({ ticketId, authorId, authorName, avatar, content, source, staff }) {
  const { data, error } = await supabase
    .from('messages')
    .insert({
      ticket_id: ticketId,
      author_id: authorId,
      author_name: authorName,
      avatar,
      content,
      source,
      staff: !!staff,
    })
    .select()
    .single();
  if (error) crash(error, 'addMessage');
  return {
    id: data.id,
    ticketId: data.ticket_id,
    authorId: data.author_id,
    authorName: data.author_name,
    avatar: data.avatar,
    content: data.content,
    source: data.source,
    staff: data.staff,
    createdAt: new Date(data.created_at).getTime(),
  };
}

async function getMessages(ticketId) {
  const { data, error } = await supabase
    .from('messages')
    .select('*')
    .eq('ticket_id', ticketId)
    .order('created_at', { ascending: true });
  if (error) crash(error, 'getMessages');
  return (data || []).map((m) => ({
    id: m.id,
    ticketId: m.ticket_id,
    authorId: m.author_id,
    authorName: m.author_name,
    avatar: m.avatar,
    content: m.content,
    source: m.source,
    staff: m.staff,
    createdAt: new Date(m.created_at).getTime(),
  }));
}

// ---------- Users (RBAC + TOTP) ----------

function rowToUser(r) {
  if (!r) return null;
  return {
    id: r.id,
    username: r.username,
    avatar: r.avatar,
    role: r.role,
    permissions: r.permissions || [],
    totp: { enabled: r.totp_enabled, secret: r.totp_secret, pendingSecret: r.totp_pending_secret },
    createdAt: new Date(r.created_at).getTime(),
  };
}

async function upsertUser({ id, username, avatar }) {
  const { data: existing } = await supabase.from('users').select('*').eq('id', id).maybeSingle();
  if (!existing) {
    const { data, error } = await supabase
      .from('users')
      .insert({
        id,
        username,
        avatar,
        role: rbac.isSuperAdmin(id) ? 'superadmin' : 'user',
        permissions: [],
      })
      .select()
      .single();
    if (error) crash(error, 'upsertUser:insert');
    return rowToUser(data);
  }
  if (existing.username !== username || existing.avatar !== avatar) {
    const { data, error } = await supabase
      .from('users')
      .update({ username, avatar })
      .eq('id', id)
      .select()
      .single();
    if (error) crash(error, 'upsertUser:update');
    return rowToUser(data);
  }
  return rowToUser(existing);
}

async function getUser(id) {
  const { data, error } = await supabase.from('users').select('*').eq('id', id).maybeSingle();
  if (error) crash(error, 'getUser');
  return rowToUser(data);
}

async function getAllUsers() {
  const { data, error } = await supabase.from('users').select('*').order('username', { ascending: true });
  if (error) crash(error, 'getAllUsers');
  return (data || []).map(rowToUser);
}

async function setUserRole(id, role) {
  if (!rbac.ROLES.includes(role)) throw new Error('Invalid role');
  const patch = { role };
  if (role !== 'admin') patch.permissions = [];
  const { data, error } = await supabase.from('users').update(patch).eq('id', id).select().maybeSingle();
  if (error) crash(error, 'setUserRole');
  return rowToUser(data);
}

async function setUserPermissions(id, permissions) {
  const clean = (permissions || []).filter((p) => rbac.ALL_PERMISSIONS.includes(p));
  const { data, error } = await supabase.from('users').update({ permissions: clean }).eq('id', id).select().maybeSingle();
  if (error) crash(error, 'setUserPermissions');
  return rowToUser(data);
}

async function setPendingTotpSecret(id, base32Secret) {
  const { data, error } = await supabase
    .from('users')
    .update({ totp_pending_secret: base32Secret })
    .eq('id', id)
    .select()
    .maybeSingle();
  if (error) crash(error, 'setPendingTotpSecret');
  return rowToUser(data);
}

async function confirmTotpSecret(id) {
  const { data: existing } = await supabase.from('users').select('totp_pending_secret').eq('id', id).maybeSingle();
  if (!existing || !existing.totp_pending_secret) return null;
  const { data, error } = await supabase
    .from('users')
    .update({ totp_secret: existing.totp_pending_secret, totp_pending_secret: null, totp_enabled: true })
    .eq('id', id)
    .select()
    .maybeSingle();
  if (error) crash(error, 'confirmTotpSecret');
  return rowToUser(data);
}

async function resetTotp(id) {
  const { data, error } = await supabase
    .from('users')
    .update({ totp_enabled: false, totp_secret: null, totp_pending_secret: null })
    .eq('id', id)
    .select()
    .maybeSingle();
  if (error) crash(error, 'resetTotp');
  return rowToUser(data);
}

// ---------- Editable site content ----------

async function getContent(key) {
  const { data, error } = await supabase.from('site_content').select('*').eq('key', key).maybeSingle();
  if (error) crash(error, 'getContent');
  return data ? { title: data.title, body: data.body } : null;
}

async function getAllContent() {
  const { data, error } = await supabase.from('site_content').select('*');
  if (error) crash(error, 'getAllContent');
  const out = {};
  for (const row of data || []) out[row.key] = { title: row.title, body: row.body };
  return out;
}

async function setContent(key, { title, body }) {
  const { data, error } = await supabase
    .from('site_content')
    .upsert({ key, title, body }, { onConflict: 'key' })
    .select()
    .single();
  if (error) crash(error, 'setContent');
  return { title: data.title, body: data.body };
}

// ---------- Site settings (logo, favicon, SEO title/description) ----------

const DEFAULT_SITE_SETTINGS = {
  logoUrl: '',
  faviconUrl: '',
  seoTitle: 'Lyra Music — Discord Music Bot',
  seoDescription: 'Lyra Music is a free, high-quality Discord music bot with playlists, filters, and 24/7 support.',
};

function rowToSettings(row) {
  return {
    logoUrl: row?.logo_url || '',
    faviconUrl: row?.favicon_url || '',
    seoTitle: row?.seo_title || DEFAULT_SITE_SETTINGS.seoTitle,
    seoDescription: row?.seo_description || DEFAULT_SITE_SETTINGS.seoDescription,
  };
}

async function getSiteSettings() {
  const { data, error } = await supabase.from('site_settings').select('*').eq('id', true).maybeSingle();
  if (error) {
    // Don't take the whole site down just because the (optional) settings
    // table hasn't been created in Supabase yet — fall back to defaults
    // and keep serving everything else normally. Run supabase.sql's
    // "site_settings" section to enable saving real values here.
    console.error('[db.supabase] getSiteSettings — falling back to defaults:', error.message);
    return DEFAULT_SITE_SETTINGS;
  }
  return rowToSettings(data);
}

async function setSiteSettings(patch) {
  const current = await getSiteSettings();
  const next = { ...current, ...patch };
  const { data, error } = await supabase
    .from('site_settings')
    .upsert(
      {
        id: true,
        logo_url: next.logoUrl,
        favicon_url: next.faviconUrl,
        seo_title: next.seoTitle,
        seo_description: next.seoDescription,
      },
      { onConflict: 'id' },
    )
    .select()
    .single();
  if (error) crash(error, 'setSiteSettings — run the site_settings section of supabase.sql first');
  return rowToSettings(data);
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

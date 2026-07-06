const express = require('express');
const sanitizeHtml = require('sanitize-html');
const speakeasy = require('speakeasy');
const db = require('../db');
const rbac = require('../rbac');
const totp = require('../totp');
const csrf = require('../middleware/csrf');
const { adminTotpLimiter, adminActionLimiter, adminReadLimiter } = require('../middleware/rateLimiters');
const { ensureLoggedIn, ensureAdmin, ensureSuperAdmin, ensureAdminTotpVerified, requirePermission } = require('../middleware/auth');

const router = express.Router();

const SANITIZE_OPTS = {
  allowedTags: ['p', 'h1', 'h2', 'h3', 'h4', 'strong', 'em', 'ul', 'ol', 'li', 'a', 'br', 'blockquote'],
  allowedAttributes: { a: ['href', 'target', 'rel'] },
};

function publicUserRow(u) {
  return {
    id: u.id,
    username: u.username,
    avatar: u.avatar,
    role: rbac.normalizeRole(u.id, u.role),
    permissions: rbac.effectivePermissions(u.id, u.role, u.permissions),
    totpEnabled: !!(u.totp && u.totp.enabled),
    isSuperAdmin: rbac.isSuperAdmin(u.id),
  };
}

// ---------------------------------------------------------------------------
// GET /api/admin/status — tells the frontend what to show: nothing (not
// admin), a QR-setup screen (first time), a "enter code" screen (returning
// admin, not verified this session), or "verified" (go straight to the
// dashboard).
// ---------------------------------------------------------------------------
router.get('/status', ensureLoggedIn, ensureAdmin, adminReadLimiter, csrf.attachToken, async (req, res) => {
  if (req.session.adminTotpVerified) {
    return res.json({ status: 'verified', csrfToken: res.locals.csrfToken });
  }

  const dbUser = await db.getUser(req.user.id);
  const needsSetup = !dbUser.totp.enabled;

  let qrDataUrl = null;
  if (needsSetup) {
    let secretBase32 = dbUser.totp.pendingSecret;
    let otpauthUrl;
    if (!secretBase32) {
      const generated = totp.generateSecret(req.user.username);
      secretBase32 = generated.base32;
      otpauthUrl = generated.otpauth_url;
      await db.setPendingTotpSecret(req.user.id, secretBase32);
    } else {
      otpauthUrl = speakeasy.otpauthURL({
        secret: secretBase32,
        encoding: 'base32',
        label: `Lyra Music Admin (${req.user.username})`,
      });
    }
    qrDataUrl = await totp.getQrCodeDataUrl(otpauthUrl);
  }

  res.json({ status: needsSetup ? 'needs_setup' : 'needs_code', qrDataUrl, csrfToken: res.locals.csrfToken });
});

router.post('/totp/verify', ensureLoggedIn, ensureAdmin, adminTotpLimiter, csrf.verify, async (req, res) => {
  const dbUser = await db.getUser(req.user.id);
  const secret = dbUser.totp.enabled ? dbUser.totp.secret : dbUser.totp.pendingSecret;

  const ok = totp.verifyToken(secret, req.body.code);
  if (!ok) {
    return res.status(401).json({ error: 'Incorrect or expired code. Please try again.' });
  }

  if (!dbUser.totp.enabled) {
    await db.confirmTotpSecret(req.user.id);
  }

  req.session.adminTotpVerified = true;
  res.json({ ok: true });
});

// Everything below this line requires a TOTP-verified session.
router.use(ensureLoggedIn, ensureAdmin, ensureAdminTotpVerified, adminReadLimiter, csrf.attachToken);

router.get('/users', async (req, res) => {
  const users = await db.getAllUsers();
  res.json({ users: users.map(publicUserRow), allPermissions: rbac.ALL_PERMISSIONS, roles: rbac.ROLES, csrfToken: res.locals.csrfToken });
});

router.get('/content', async (req, res) => {
  const content = await db.getAllContent();
  res.json({ content });
});

// ---------------- Role & permission management (super admin only) ----------------

router.post('/users/:id/role', ensureSuperAdmin, adminActionLimiter, csrf.verify, async (req, res) => {
  try {
    rbac.assertCanModifyTarget(req.user, req.params.id);
    const updated = await db.setUserRole(req.params.id, req.body.role);
    if (!updated) return res.status(404).json({ error: 'User not found' });
    res.json({ user: publicUserRow(updated) });
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

router.post('/users/:id/permissions', ensureSuperAdmin, adminActionLimiter, csrf.verify, async (req, res) => {
  try {
    rbac.assertCanModifyTarget(req.user, req.params.id);
    const perms = Array.isArray(req.body.permissions) ? req.body.permissions : [req.body.permissions].filter(Boolean);
    const updated = await db.setUserPermissions(req.params.id, perms);
    if (!updated) return res.status(404).json({ error: 'User not found' });
    res.json({ user: publicUserRow(updated) });
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

// Force an admin to re-do TOTP setup (e.g. if they lost their device).
router.post('/users/:id/reset-totp', ensureSuperAdmin, adminActionLimiter, csrf.verify, async (req, res) => {
  try {
    rbac.assertCanModifyTarget(req.user, req.params.id);
    const updated = await db.resetTotp(req.params.id);
    if (!updated) return res.status(404).json({ error: 'User not found' });
    res.json({ user: publicUserRow(updated) });
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

// ---------------- Site content editing ----------------

router.post('/content/:key', requirePermission('edit_content'), adminActionLimiter, csrf.verify, async (req, res) => {
  const { title, body } = req.body;
  if (!title || !body) {
    return res.status(400).json({ error: 'Title and content are required.' });
  }
  const saved = await db.setContent(req.params.key, {
    title: title.toString().slice(0, 200),
    body: sanitizeHtml(body, SANITIZE_OPTS),
  });
  res.json({ content: saved });
});

// ---------------- Site-wide settings (logo, favicon, SEO) ----------------

router.get('/settings', async (req, res) => {
  try {
    const settings = await db.getSiteSettings();
    res.json({ settings });
  } catch (err) {
    console.error('[admin] /settings could not load, using defaults:', err.message);
    res.json({ settings: { logoUrl: '', faviconUrl: '', seoTitle: '', seoDescription: '' } });
  }
});

router.post('/settings', requirePermission('edit_content'), adminActionLimiter, csrf.verify, async (req, res) => {
  const { logoUrl, faviconUrl, seoTitle, seoDescription } = req.body;

  const isUrlish = (v) => v === '' || v === undefined || /^https?:\/\//i.test(v) || v.startsWith('/');
  if (!isUrlish(logoUrl) || !isUrlish(faviconUrl)) {
    return res.status(400).json({ error: 'Logo and favicon must be full URLs (or start with /).' });
  }

  const patch = {};
  if (logoUrl !== undefined) patch.logoUrl = logoUrl.toString().slice(0, 500);
  if (faviconUrl !== undefined) patch.faviconUrl = faviconUrl.toString().slice(0, 500);
  if (seoTitle !== undefined) patch.seoTitle = seoTitle.toString().slice(0, 200);
  if (seoDescription !== undefined) patch.seoDescription = seoDescription.toString().slice(0, 400);

  const settings = await db.setSiteSettings(patch);
  res.json({ settings });
});

module.exports = router;

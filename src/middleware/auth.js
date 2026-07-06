const rbac = require('../rbac');

function ensureLoggedIn(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated()) return next();
  return res.status(401).json({ error: 'Please log in with Discord first.' });
}

function ensureStaff(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated() && req.user.staff) return next();
  return res.status(403).json({ error: 'Staff access only.' });
}

// Must be logged in AND have role admin/superadmin. Does NOT check TOTP —
// use ensureAdminTotpVerified after this for routes that expose real
// admin data/actions.
function ensureAdmin(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated() && rbac.isAdmin(req.user)) return next();
  return res.status(403).json({ error: 'Admin access only.' });
}

// Only the hard-coded super admin Discord ID, regardless of stored role.
function ensureSuperAdmin(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated() && rbac.isSuperAdmin(req.user.id)) return next();
  return res.status(403).json({ error: 'Super admin access only.' });
}

// Session-scoped flag set only after a correct TOTP code was entered this
// session (see routes/admin.js). Required before any real admin panel data
// or action is served.
function ensureAdminTotpVerified(req, res, next) {
  if (req.session && req.session.adminTotpVerified) return next();
  return res.status(401).json({ error: 'Admin 2FA verification required.', code: 'TOTP_REQUIRED' });
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (rbac.hasPermission(req.user, permission)) return next();
    return res.status(403).json({ error: `Missing permission: ${permission}` });
  };
}

module.exports = {
  ensureLoggedIn,
  ensureStaff,
  ensureAdmin,
  ensureSuperAdmin,
  ensureAdminTotpVerified,
  requirePermission,
};

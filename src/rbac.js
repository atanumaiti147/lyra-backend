// ---------------------------------------------------------------------------
// Role-Based Access Control
//
// Roles:  superadmin > admin > user
//
// The super admin's Discord ID comes from config.superAdminId (.env:
// SUPER_ADMIN_ID). This is enforced HERE, in code, on every check — not just
// as a value sitting in the database — so:
//   - That account is always treated as superadmin, no matter what role is
//     stored for it.
//   - No one (including other admins, including itself via the API) can
//     demote it or change its permissions through the admin panel.
// ---------------------------------------------------------------------------

const config = require('./config');

const ROLES = ['user', 'admin', 'superadmin'];

// Every permission an admin could be granted. Superadmin always has all of
// these implicitly. A plain "admin" only has the ones explicitly granted to
// them (stored per-user in db users.permissions).
const ALL_PERMISSIONS = [
  'manage_roles', // promote/demote other users, set permissions (superadmin only, hard-enforced below)
  'manage_tickets', // see & close any ticket (staff dashboard)
  'edit_content', // edit ToS / Privacy Policy / Features / Commands page content
  'view_admin_panel', // baseline: can open /admin at all
];

function isSuperAdmin(userId) {
  return String(userId) === String(config.superAdminId);
}

function normalizeRole(userId, storedRole) {
  if (isSuperAdmin(userId)) return 'superadmin';
  return ROLES.includes(storedRole) ? storedRole : 'user';
}

function effectivePermissions(userId, storedRole, storedPermissions) {
  if (isSuperAdmin(userId)) return [...ALL_PERMISSIONS];
  const role = normalizeRole(userId, storedRole);
  if (role !== 'admin') return [];
  const granted = Array.isArray(storedPermissions) ? storedPermissions : [];
  return ALL_PERMISSIONS.filter((p) => granted.includes(p));
}

function hasPermission(user, permission) {
  if (!user) return false;
  if (isSuperAdmin(user.id)) return true;
  return Array.isArray(user.permissions) && user.permissions.includes(permission);
}

function isAdmin(user) {
  return !!user && (user.role === 'admin' || user.role === 'superadmin');
}

// Guards used by admin routes before mutating another user's role/permissions.
// Throws a descriptive error the route can turn into a 403.
function assertCanModifyTarget(actingUser, targetUserId) {
  if (!actingUser || !isSuperAdmin(actingUser.id)) {
    throw new Error('Only the super admin can change roles or permissions.');
  }
  if (isSuperAdmin(targetUserId)) {
    throw new Error('The super admin account cannot be modified.');
  }
}

module.exports = {
  ROLES,
  ALL_PERMISSIONS,
  isSuperAdmin,
  normalizeRole,
  effectivePermissions,
  hasPermission,
  isAdmin,
  assertCanModifyTarget,
};

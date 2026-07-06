// ---------------------------------------------------------------------------
// TOTP two-factor auth for the admin panel (compatible with the Google
// Authenticator app, Authy, etc. — this is the standard RFC 6238 TOTP, the
// same thing "Google Authentication code" refers to).
//
// Flow:
//  1. First time an admin opens /admin, they have no secret yet -> we
//     generate one and show a QR code to scan in their authenticator app.
//  2. They enter the 6-digit code once to confirm -> secret is saved
//     permanently against their user record and admin access unlocks.
//  3. Every future admin session requires entering a fresh 6-digit code.
// ---------------------------------------------------------------------------

const speakeasy = require('speakeasy');
const QRCode = require('qrcode');

function generateSecret(label) {
  const secret = speakeasy.generateSecret({
    name: `Lyra Music Admin (${label})`,
    length: 20,
  });
  return secret; // { base32, otpauth_url, ... }
}

async function getQrCodeDataUrl(otpauthUrl) {
  return QRCode.toDataURL(otpauthUrl);
}

function verifyToken(base32Secret, token) {
  if (!base32Secret || !token) return false;
  return speakeasy.totp.verify({
    secret: base32Secret,
    encoding: 'base32',
    token: String(token).replace(/\s+/g, ''),
    window: 1, // allow 1 step (~30s) of clock drift
  });
}

module.exports = { generateSecret, getQrCodeDataUrl, verifyToken };

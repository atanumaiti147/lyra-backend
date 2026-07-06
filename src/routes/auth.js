const express = require('express');
const passport = require('../passport');
const config = require('../config');

const router = express.Router();

function frontendRedirectBase() {
  return config.frontendUrl || config.siteUrl;
}

// Frontend links to this directly, e.g.:
//   <a href="https://backend.onrender.com/auth/discord?returnTo=/support">Login</a>
// Only allow safe, same-site relative paths as a redirect target — never let
// this be used as an open redirect. `//evil.com` and `/\evil.com` both start
// with "/" but browsers treat them as protocol-relative/absolute URLs, so a
// plain `startsWith('/')` check is not enough — those must be rejected too.
function isSafeReturnTo(value) {
  return typeof value === 'string' && /^\/(?!\/|\\)/.test(value);
}

router.get('/discord', (req, res, next) => {
  const returnTo = req.query.returnTo;
  req.session.returnTo = isSafeReturnTo(returnTo) ? returnTo : '/';
  next();
}, passport.authenticate('discord'));

router.get(
  '/discord/callback',
  passport.authenticate('discord', { failureRedirect: frontendRedirectBase() }),
  (req, res) => {
    const dest = req.session.returnTo || '/';
    delete req.session.returnTo;
    res.redirect(`${frontendRedirectBase()}${dest}`);
  },
);

router.get('/logout', (req, res) => {
  req.logout(() => res.redirect(frontendRedirectBase()));
});

module.exports = router;

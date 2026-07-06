const passport = require('passport');
const { Strategy: DiscordStrategy } = require('passport-discord');
const config = require('./config');
const bot = require('./discordBot');
const db = require('./db');
const rbac = require('./rbac');

passport.serializeUser((user, done) => done(null, user.id));

// Re-fetch fresh role/permissions from the DB on every request instead of
// trusting the session blob — so a role change made in the admin panel
// takes effect immediately without the user needing to log out/in.
passport.deserializeUser(async (id, done) => {
  try {
    const stored = await db.getUser(id);
    if (!stored) return done(null, false);
    const staff = await bot.isStaffMember(id);
    done(null, {
      id: stored.id,
      username: stored.username,
      avatar: stored.avatar,
      staff,
      role: rbac.normalizeRole(stored.id, stored.role),
      permissions: rbac.effectivePermissions(stored.id, stored.role, stored.permissions),
      totpEnabled: !!(stored.totp && stored.totp.enabled),
    });
  } catch (err) {
    done(err);
  }
});

passport.use(
  new DiscordStrategy(
    {
      clientID: config.discord.clientId,
      clientSecret: config.discord.clientSecret,
      callbackURL: config.discord.callbackUrl,
      scope: ['identify'],
    },
    async (accessToken, refreshToken, profile, done) => {
      try {
        const staff = await bot.isStaffMember(profile.id);
        const avatar = profile.avatar
          ? `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.png`
          : `https://cdn.discordapp.com/embed/avatars/${Number(profile.discriminator || '0') % 5}.png`;

        const stored = await db.upsertUser({ id: profile.id, username: profile.username, avatar });

        const user = {
          id: profile.id,
          username: profile.username,
          discriminator: profile.discriminator,
          avatar,
          staff,
          role: rbac.normalizeRole(stored.id, stored.role),
          permissions: rbac.effectivePermissions(stored.id, stored.role, stored.permissions),
          totpEnabled: !!(stored.totp && stored.totp.enabled),
        };
        done(null, user);
      } catch (err) {
        done(err);
      }
    },
  ),
);

module.exports = passport;

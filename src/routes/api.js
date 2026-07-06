const express = require('express');
const config = require('../config');
const db = require('../db');
const bot = require('../discordBot');
const commandsData = require('../data/commands');
const { ensureLoggedIn, ensureStaff } = require('../middleware/auth');
const { ticketCreateLimiter, ticketActionLimiter } = require('../middleware/rateLimiters');
const csrf = require('../middleware/csrf');

const router = express.Router();

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    avatar: u.avatar,
    staff: !!u.staff,
    role: u.role,
    permissions: u.permissions || [],
    totpEnabled: !!u.totpEnabled,
  };
}

// ---------------- Session / identity ----------------

// Frontend calls this on load to know who's logged in (or not) and to get
// a CSRF token for any POST it will make later.
router.get('/me', csrf.attachToken, (req, res) => {
  res.json({ user: publicUser(req.user), csrfToken: res.locals.csrfToken });
});

router.get('/csrf', csrf.attachToken, (req, res) => {
  res.json({ csrfToken: res.locals.csrfToken });
});

// ---------------- Static content ----------------

router.get('/commands', (req, res) => {
  const totalCommands = commandsData.reduce((sum, c) => sum + c.commands.length, 0);
  res.json({ categories: commandsData, totalCommands, botInviteUrl: config.botInviteUrl, supportServerInvite: config.supportServerInvite });
});

router.get('/config', async (req, res) => {
  // Non-secret site-wide values the frontend needs (invite links, logo, SEO meta).
  let settings = {};
  try {
    settings = await db.getSiteSettings();
  } catch (err) {
    console.error('[api] /config could not load site settings, using defaults:', err.message);
  }
  res.json({
    botInviteUrl: config.botInviteUrl,
    supportServerInvite: config.supportServerInvite,
    ...settings,
  });
});

router.get('/content/:key', async (req, res) => {
  const content = await db.getContent(req.params.key);
  if (!content) return res.status(404).json({ error: 'Not found' });
  res.json(content);
});

// ---------------- Support / Tickets ----------------

router.get('/tickets/mine', ensureLoggedIn, async (req, res) => {
  const myTickets = await db.getTicketsForUser(req.user.id);
  const openTicket = myTickets.find((t) => t.status === 'open') || null;
  res.json({ tickets: myTickets, openTicket });
});

router.post('/tickets', ensureLoggedIn, ticketCreateLimiter, csrf.verify, async (req, res) => {
  try {
    const existing = await db.getOpenTicketForUser(req.user.id);
    if (existing) return res.status(409).json({ error: 'You already have an open ticket.', ticketId: existing.id });

    const { category, subject } = req.body;
    if (!subject || typeof subject !== 'string' || subject.trim().length < 5) {
      return res.status(400).json({ error: 'Please describe your issue in a bit more detail (min 5 characters).' });
    }

    const ticket = await db.createTicket({
      userId: req.user.id,
      username: req.user.username,
      avatar: req.user.avatar,
      subject: subject.trim().slice(0, 500),
      category: (category || 'General').toString().slice(0, 50),
      channelId: null,
    });

    const channel = await bot.createTicketChannel({
      userId: req.user.id,
      username: req.user.username,
      subject: ticket.subject,
      category: ticket.category,
      ticketNumber: ticket.number,
    });

    await db.updateTicket(ticket.id, { channelId: channel.id });

    await db.addMessage({
      ticketId: ticket.id,
      authorId: req.user.id,
      authorName: req.user.username,
      avatar: req.user.avatar,
      content: ticket.subject,
      source: 'web',
      staff: false,
    });

    res.status(201).json({ ticket });
  } catch (err) {
    console.error('[ticket:create]', err);
    res.status(500).json({ error: 'Could not create your ticket. Please try again or contact staff directly on Discord.' });
  }
});

router.get('/tickets/:id', ensureLoggedIn, ticketActionLimiter, async (req, res) => {
  const ticket = await db.getTicket(req.params.id);
  if (!ticket) return res.status(404).json({ error: 'Not found' });
  const isOwner = ticket.userId === req.user.id;
  const isStaff = !!req.user.staff;
  if (!isOwner && !isStaff) return res.status(403).json({ error: 'Forbidden' });

  const messages = await db.getMessages(ticket.id);
  res.json({ ticket, messages, isStaff, isOwner });
});

router.post('/tickets/:id/close', ensureLoggedIn, ticketActionLimiter, csrf.verify, async (req, res) => {
  const ticket = await db.getTicket(req.params.id);
  if (!ticket) return res.status(404).json({ error: 'Not found' });
  const isOwner = ticket.userId === req.user.id;
  const isStaff = !!req.user.staff;
  if (!isOwner && !isStaff) return res.status(403).json({ error: 'Forbidden' });
  if (ticket.status === 'open') {
    await bot.closeTicketChannel(ticket, req.user.id, req.user.username);
  }
  res.json({ ok: true });
});

// ---------------- Staff dashboard ----------------

router.get('/dashboard/tickets', ensureLoggedIn, ensureStaff, async (req, res) => {
  const tickets = await db.getAllTickets();
  res.json({
    tickets,
    openCount: tickets.filter((t) => t.status === 'open').length,
    closedCount: tickets.filter((t) => t.status === 'closed').length,
  });
});

module.exports = router;

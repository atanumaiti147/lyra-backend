const {
  Client,
  GatewayIntentBits,
  Partials,
  PermissionsBitField,
  ChannelType,
  EmbedBuilder,
} = require('discord.js');
const config = require('./config');
const db = require('./db');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel, Partials.Message],
});

// Set by server.js once socket.io is created, so the bot can push
// live Discord replies straight to the website in real time.
let io = null;
function attachSocketServer(server) {
  io = server;
}

client.once('ready', () => {
  console.log(`[discord] Logged in as ${client.user.tag}`);
});

// ---------------------------------------------------------------
// Relay: staff replies typed in the Discord ticket channel appear
// live on the website chat widget for the user.
// ---------------------------------------------------------------
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  if (!message.guildId || message.guildId !== config.guildId) return;

  const ticket = await db.getTicketByChannel(message.channelId);
  if (!ticket || ticket.status !== 'open') return;

  // Simple text command to close from Discord: !close or /close (typed as text)
  if (/^!close$/i.test(message.content.trim())) {
    await closeTicketChannel(ticket, message.author.id, message.author.tag);
    return;
  }

  const isStaff = message.member?.roles?.cache?.has(config.staffRoleId) || false;

  const saved = await db.addMessage({
    ticketId: ticket.id,
    authorId: message.author.id,
    authorName: message.member?.displayName || message.author.username,
    avatar: message.author.displayAvatarURL({ size: 64 }),
    content: message.content || '[attachment]',
    source: 'discord',
    staff: isStaff,
  });

  if (io) {
    io.to(`ticket:${ticket.id}`).emit('message', saved);
  }
});

// ---------------------------------------------------------------
// Create a private ticket channel in the support guild
// ---------------------------------------------------------------
async function createTicketChannel({ userId, username, subject, category, ticketNumber }) {
  const guild = await client.guilds.fetch(config.guildId);
  // Force-fetch guild data (roles + the bot's own member) so the caches
  // below are guaranteed to be populated — this is what was missing before
  // and caused "Supplied parameter is not a cached User or Role".
  await guild.roles.fetch();
  const botMember = await guild.members.fetchMe();

  const everyoneId = guild.roles.everyone.id;

  const overwrites = [
    { id: everyoneId, deny: [PermissionsBitField.Flags.ViewChannel] },
    {
      id: botMember.id,
      allow: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ManageChannels,
        PermissionsBitField.Flags.ReadMessageHistory,
      ],
    },
  ];

  if (config.staffRoleId) {
    if (guild.roles.cache.has(config.staffRoleId)) {
      overwrites.push({
        id: config.staffRoleId,
        allow: [
          PermissionsBitField.Flags.ViewChannel,
          PermissionsBitField.Flags.SendMessages,
          PermissionsBitField.Flags.ReadMessageHistory,
        ],
      });
    } else {
      // Wrong/typo'd role ID, or it belongs to a different server than
      // SUPPORT_GUILD_ID — don't crash the whole ticket creation over it,
      // just create the channel without staff access and log why.
      console.warn(
        `[discord] STAFF_ROLE_ID "${config.staffRoleId}" was not found in guild ${config.guildId}. ` +
          'Double-check the role ID and that it belongs to this server. Skipping staff access on this ticket channel.',
      );
    }
  }

  const channelOpts = {
    name: `ticket-${ticketNumber}-${username}`.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 90),
    type: ChannelType.GuildText,
    topic: `Website ticket #${ticketNumber} • Opened by ${username} (${userId}) • ${subject}`,
    permissionOverwrites: overwrites,
  };

  if (config.ticketCategoryId) {
    channelOpts.parent = config.ticketCategoryId;
  }

  const channel = await guild.channels.create(channelOpts);

  const welcomeText = [
    `Hey <@${userId}>, thanks for reaching out!`,
    'Your ticket has been created and a member of our staff has been notified.',
    'Please share any extra details below and we will get back to you shortly.',
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(0x8b6fd6)
    .setAuthor({ name: 'Lyra Music Support', iconURL: client.user.displayAvatarURL() })
    .setTitle(`Support Ticket #${ticketNumber}`)
    .setDescription(welcomeText)
    .addFields(
      { name: 'Category', value: category || 'General', inline: true },
      { name: 'Opened by', value: `<@${userId}>`, inline: true },
      { name: 'Status', value: 'Open', inline: true },
      { name: 'Subject', value: subject || 'No subject provided', inline: false },
      {
        name: 'Closing this ticket',
        value: 'Type `!close` in this channel once your issue has been resolved.',
        inline: false,
      },
    )
    .setThumbnail(guild.iconURL({ size: 128 }) || null)
    .setFooter({ text: 'Lyra Music Support', iconURL: client.user.displayAvatarURL() })
    .setTimestamp();

  // Ping the staff role (if configured) in the SAME message as the info
  // card, so it still notifies staff instantly without a separate
  // throwaway "@role" line cluttering the top of the channel.
  const pingContent = config.ticketPingRoleId ? `<@&${config.ticketPingRoleId}>` : undefined;
  await channel.send({ content: pingContent, embeds: [embed] });

  await logTicketEvent(guild, {
    color: 0x57c785,
    title: `🟢  Ticket #${ticketNumber} Opened`,
    // Plain text channel name, NOT a <#id> mention — mentions render as
    // "#unknown" once the channel is deleted (which happens ~5s after the
    // ticket is closed), so this way the log entry stays readable forever.
    description: `A new support ticket was opened in **#${channel.name}**.`,
    fields: [
      { name: 'Opened by', value: `<@${userId}> (${username})`, inline: true },
      { name: 'Category', value: category || 'General', inline: true },
      { name: 'Status', value: 'Open', inline: true },
      { name: 'Subject', value: subject || 'No subject provided', inline: false },
    ],
    pingRoleId: config.ticketPingRoleId,
  });

  return channel;
}

// ---------------------------------------------------------------
// Post a single log entry to the dedicated ticket log channel, if one
// is configured (TICKET_LOG_CHANNEL_ID). Silently does nothing otherwise,
// so setups without a log channel keep working exactly as before.
// ---------------------------------------------------------------
async function logTicketEvent(guild, { color, title, description, fields, pingRoleId }) {
  if (!config.ticketLogChannelId) return;
  try {
    const logChannel = await guild.channels.fetch(config.ticketLogChannelId);
    if (!logChannel || !logChannel.isTextBased?.()) return;
    const embed = new EmbedBuilder()
      .setColor(color)
      .setTitle(title)
      .setDescription(description)
      .addFields(...(fields || []))
      .setTimestamp();
    const pingText = pingRoleId ? `<@&${pingRoleId}> ` : '';
    await logChannel.send({ content: pingText || undefined, embeds: [embed] });
  } catch (e) {
    console.warn(`[discord] Could not post to TICKET_LOG_CHANNEL_ID: ${e.message}`);
  }
}

// ---------------------------------------------------------------
// Send a message typed on the website into the Discord channel
// ---------------------------------------------------------------
async function sendToChannel(channelId, { authorName, content, isStaff = false, avatar = null }) {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel) throw new Error('Ticket channel not found (was it deleted?)');
  const embed = new EmbedBuilder()
    .setColor(isStaff ? 0x57c785 : 0x5b8def)
    .setAuthor({
      name: `${authorName} • via website`,
      iconURL: avatar || undefined,
    })
    .setDescription(content)
    .setFooter({ text: isStaff ? 'Staff reply' : 'User message' })
    .setTimestamp();
  await channel.send({ embeds: [embed] });
}

// ---------------------------------------------------------------
// Close + archive a ticket (called from web dashboard or !close)
// ---------------------------------------------------------------
async function closeTicketChannel(ticket, closedById, closedByName) {
  await db.closeTicket(ticket.id, closedByName || closedById);

  if (io) {
    io.to(`ticket:${ticket.id}`).emit('ticket_closed', { ticketId: ticket.id, closedBy: closedByName });
  }

  const channel = await client.channels.fetch(ticket.channelId).catch(() => null);

  if (channel?.guild) {
    await logTicketEvent(channel.guild, {
      color: 0xe05d5d,
      title: `🔴  Ticket #${ticket.number} Closed`,
      description: `Support ticket **#${channel.name}** has been resolved and closed. The channel will be removed shortly.`,
      fields: [
        { name: 'Opened by', value: ticket.username, inline: true },
        { name: 'Closed by', value: closedByName || String(closedById), inline: true },
        { name: 'Category', value: ticket.category || 'General', inline: true },
        { name: 'Subject', value: ticket.subject || 'No subject provided', inline: false },
      ],
    });
  }

  if (channel) {
    // No extra "closing/archiving" message posted in the channel itself —
    // it's being deleted in a few seconds anyway, so that message was just
    // noise. The full record now lives in the log channel above instead.
    setTimeout(async () => {
      await channel.delete('Ticket closed').catch(() => {});
    }, 5_000);
  }
}

// Check if a guild member has the staff role (used by the web dashboard auth)
async function isStaffMember(userId) {
  try {
    const guild = await client.guilds.fetch(config.guildId);
    const member = await guild.members.fetch(userId);
    return member.roles.cache.has(config.staffRoleId);
  } catch (e) {
    return false;
  }
}

async function start() {
  await client.login(config.discord.botToken);
}

module.exports = {
  client,
  start,
  attachSocketServer,
  createTicketChannel,
  sendToChannel,
  closeTicketChannel,
  isStaffMember,
};
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const express = require('express');
const path = require('path');
const fs = require('fs');
const axios = require('axios');
const db = require('./db');
const dashboardRouter = require('./dashboard');

// Load .env file if it exists
try {
  const envFile = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
  for (const line of envFile.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#')) {
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) {
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim();
        if (!process.env[key]) process.env[key] = val;
      }
    }
  }
} catch {}

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID;
const PORT = process.env.PORT || 3000;

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.DirectMessages,
  ],
  partials: ['Channel'],
});

client.once('ready', async () => {
  console.log(`Logged in as ${client.user.tag}!`);

  const commands = [
    new SlashCommandBuilder()
      .setName('ping')
      .setDescription('Replies with Pong!'),
    new SlashCommandBuilder()
      .setName('info')
      .setDescription('Shows bot info'),
    new SlashCommandBuilder()
      .setName('say')
      .setDescription('Make the bot say something')
      .addStringOption((option) =>
        option.setName('message').setDescription('Message to send').setRequired(true)
      ),
    new SlashCommandBuilder()
      .setName('dm_users')
      .setDescription('Send the DM template to all pending users'),
    new SlashCommandBuilder()
      .setName('dm_all')
      .setDescription('Send the DM template to all users (resets sent status)'),
    new SlashCommandBuilder()
      .setName('auth')
      .setDescription('Send a message with an authorize button'),
  ];

  try {
    const rest = new REST({ version: '10' }).setToken(TOKEN);
    if (GUILD_ID) {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), {
        body: commands,
      });
      console.log('Slash commands registered in guild.');
    } else {
      await rest.put(Routes.applicationCommands(CLIENT_ID), {
        body: commands,
      });
      console.log('Global slash commands registered.');
    }
  } catch (err) {
    console.error('Failed to register commands:', err);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  switch (interaction.commandName) {
    case 'ping':
      await interaction.reply({
        content: `Pong! WS ping: ${client.ws.ping}ms`,
        ephemeral: true,
      });
      break;

    case 'info':
      await interaction.reply({
        content: `**Bot Info**\n- Name: ${client.user.tag}\n- Servers: ${client.guilds.cache.size}\n- Users: ${client.users.cache.size}`,
        ephemeral: false,
      });
      break;

    case 'say':
      const msg = interaction.options.getString('message');
      await interaction.reply({ content: msg, ephemeral: false });
      break;

    case 'dm_users':
      if (!interaction.member?.permissions?.has('Administrator')) {
        return await interaction.reply({ content: 'Only administrators can use this command.', ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      const result = await sendDmToPending();
      let replyText = `✅ DM sent to ${result.sent} / ${result.total} pending user(s).`;
      if (result.errors > 0) {
        replyText += `\n⚠️ ${result.errors} user(s) failed (first error: ${result.firstError || 'unknown'})`;
      }
      await interaction.editReply({ content: replyText });
      break;

    case 'dm_all':
      if (!interaction.member?.permissions?.has('Administrator')) {
        return await interaction.reply({ content: 'Only administrators can use this command.', ephemeral: true });
      }
      await interaction.deferReply({ ephemeral: true });
      db.resetAllDm();
      const r2 = await sendDmToPending();
      let replyText2 = `✅ DM sent to ${r2.sent} / ${r2.total} user(s).`;
      if (r2.errors > 0) {
        replyText2 += `\n⚠️ ${r2.errors} user(s) failed (first error: ${r2.firstError || 'unknown'})`;
      }
      await interaction.editReply({ content: replyText2 });
      break;

    case 'auth':
      const oauthClientId = db.getSetting('oauth_client_id');
      const buttonText = db.getSetting('oauth_button_text') || 'Authorize with Discord';

      if (!oauthClientId) {
        await interaction.reply({ content: 'OAuth2 is not configured yet. Ask the admin to set it up.', ephemeral: true });
        break;
      }

      const publicUrl = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;
      const authUrl = `${publicUrl}/auth?state=${interaction.user.id}`;
      const authButton = new ButtonBuilder()
        .setLabel(buttonText)
        .setStyle(ButtonStyle.Link)
        .setURL(authUrl);

      const authRow = new ActionRowBuilder().addComponents(authButton);
      await interaction.reply({ content: 'Click the button below to authorize:', components: [authRow], ephemeral: false });
      break;
  }
});

async function sendDmToPending() {
  const pending = db.getPendingUsers();
  let sent = 0;
  let errors = 0;
  let firstError = null;
  const useEmbed = db.getSetting('use_embed') === 'true';
  const dmMessage = db.getSetting('dm_message') || '';
  const embedData = db.getEmbed();
  const headers = { Authorization: `Bot ${TOKEN}`, 'Content-Type': 'application/json' };

  console.log(`Found ${pending.length} pending user(s) to DM`);
  if (pending.length === 0) return { sent: 0, total: 0, errors: 0, firstError: null };

  for (const user of pending) {
    try {
      console.log(`Creating DM channel for ${user.user_id}...`);
      const dmRes = await axios.post(
        'https://discord.com/api/v10/users/@me/channels',
        { recipient_id: user.user_id },
        { headers }
      );
      const channelId = dmRes.data.id;

      if (useEmbed) {
        const embed = buildEmbed(embedData);
        const payload = embed
          ? { embeds: [embed.toJSON()] }
          : { content: dmMessage || ' ' };
        await axios.post(
          `https://discord.com/api/v10/channels/${channelId}/messages`,
          payload,
          { headers }
        );
      } else {
        await axios.post(
          `https://discord.com/api/v10/channels/${channelId}/messages`,
          { content: dmMessage || ' ' },
          { headers }
        );
      }

      db.markSent(user.user_id);
      sent++;
      console.log(`DM sent to ${user.user_id}`);
    } catch (err) {
      const errMsg = err.response?.data?.message || err.message;
      console.log(`Failed to DM user ${user.user_id}: ${errMsg}`);
      errors++;
      if (!firstError) firstError = `${errMsg} (user ${user.user_id})`;
    }

    await new Promise(r => setTimeout(r, 1100));
  }
  return { sent, total: pending.length, errors, firstError };
}

function buildEmbed(data) {
  if (!data.title && !data.description && data.fields.length === 0 && !data.footer.text) return null;

  const embed = new EmbedBuilder();

  if (data.title) embed.setTitle(data.title);
  if (data.description) embed.setDescription(data.description);
  if (data.color) embed.setColor(data.color);

  if (data.author.name) {
    embed.setAuthor({ name: data.author.name, iconURL: data.author.icon_url || undefined });
  }

  if (data.thumbnail.url) embed.setThumbnail(data.thumbnail.url);
  if (data.image.url) embed.setImage(data.image.url);

  if (data.footer.text) {
    embed.setFooter({ text: data.footer.text, iconURL: data.footer.icon_url || undefined });
  }

  if (data.fields.length > 0) {
    embed.addFields(
      data.fields.map((f) => ({
        name: f.name,
        value: f.value,
        inline: f.inline || false,
      }))
    );
  }

  return embed;
}

client.on('messageCreate', async (message) => {
  if (message.author.bot) return;

  if (message.content.toLowerCase() === '!help') {
    await message.channel.send(
      '**Commands:**\n- `/ping` - Check bot latency\n- `/info` - Bot info\n- `/say <text>` - Make bot say something\n- `/dm_users` - Send DM to pending users\n- `/dm_all` - Send DM to all users\n- `!help` - Show this message'
    );
  }
});

const app = express();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use('/', dashboardRouter);

app.get('/', (req, res) => {
  res.send(`
    <html>
      <head><title>Discord Bot</title></head>
      <body style="font-family:sans-serif;text-align:center;padding:50px;">
        <h1>Discord Bot is Online</h1>
        <p>Bot: ${client.user?.tag || 'Starting...'}</p>
        <p>Servers: ${client.guilds.cache.size}</p>
        <p><a href="/dashboard">Admin Panel</a></p>
      </body>
    </html>
  `);
});

app.listen(PORT, () => {
  console.log(`Health server running on port ${PORT}`);
});

client.login(TOKEN);

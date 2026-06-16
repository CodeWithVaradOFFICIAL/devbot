const express = require('express');
const axios = require('axios');
const db = require('./db');

const TOKEN = process.env.DISCORD_TOKEN;

const router = express.Router();

router.use(express.urlencoded({ extended: true }));
router.use(express.json());

router.get('/dashboard', async (req, res) => {
  try {
    const guilds = await getBotGuilds();
    const userCount = db.getUsers().length;
    const oauthCount = db.getAllOauthTokens().length;
    const recentTokens = db.getAllOauthTokens().slice(0, 5);
    res.render('dashboard', { guilds, userCount, oauthCount, recentTokens });
  } catch {
    res.render('dashboard', { guilds: [], userCount: 0, oauthCount: 0, recentTokens: [] });
  }
});

router.get('/dashboard/guild/:id', async (req, res) => {
  try {
    const guild = await getGuildInfo(req.params.id);
    const channels = await getGuildChannels(req.params.id);
    res.render('guild', { guild, channels });
  } catch {
    res.status(404).send('Guild not found or bot not in that server.');
  }
});

router.post('/dashboard/guild/:id/send', async (req, res) => {
  const { channelId, message } = req.body;
  if (!channelId || !message) {
    return res.status(400).send('Channel ID and message are required.');
  }
  try {
    await axios.post(
      `https://discord.com/api/v10/channels/${channelId}/messages`,
      { content: message },
      { headers: { Authorization: `Bot ${TOKEN}`, 'Content-Type': 'application/json' } }
    );
    res.redirect(`/dashboard/guild/${req.params.id}?sent=ok`);
  } catch (err) {
    res.status(500).send(`Failed to send message: ${err.message}`);
  }
});

router.get('/dashboard/users', (req, res) => {
  const users = db.getUsers();
  const dmMessage = db.getSetting('dm_message');
  res.render('users', { users, dmMessage });
});

router.post('/dashboard/users/add', (req, res) => {
  const { userId } = req.body;
  if (!userId || !/^\d{17,19}$/.test(userId.trim())) {
    return res.status(400).send('Invalid Discord user ID (must be 17-19 digits).');
  }
  db.addUser(userId.trim());
  res.redirect('/dashboard/users');
});

router.post('/dashboard/users/remove', (req, res) => {
  db.removeUser(req.body.userId);
  res.redirect('/dashboard/users');
});

router.post('/dashboard/users/reset', (req, res) => {
  db.resetAllDm();
  res.redirect('/dashboard/users');
});

router.get('/dashboard/settings', (req, res) => {
  const dmMessage = db.getSetting('dm_message');
  const useEmbed = db.getSetting('use_embed');
  res.render('settings', { dmMessage, useEmbed });
});

router.post('/dashboard/settings', (req, res) => {
  const { dm_message, use_embed } = req.body;
  if (!dm_message || !dm_message.trim()) {
    return res.status(400).send('DM message cannot be empty.');
  }
  db.setSetting('dm_message', dm_message.trim());
  db.setSetting('use_embed', use_embed === 'on' ? 'true' : 'false');
  res.redirect('/dashboard/settings?saved=1');
});

router.get('/dashboard/embed', (req, res) => {
  const embed = db.getEmbed();
  const useEmbed = db.getSetting('use_embed');
  res.render('embed', { embed, useEmbed });
});

router.post('/dashboard/embed', (req, res) => {
  const { title, description, color, footer_text, footer_icon, thumbnail_url, image_url, author_name, author_icon, field_names, field_values, field_inlines, use_embed } = req.body;

  const fields = [];
  if (Array.isArray(field_names)) {
    for (let i = 0; i < field_names.length; i++) {
      if (field_names[i] && field_values[i]) {
        fields.push({
          name: field_names[i],
          value: field_values[i],
          inline: field_inlines && field_inlines[i] === 'on',
        });
      }
    }
  }

  const embed = {
    title: title || '',
    description: description || '',
    color: color || '#5865F2',
    footer: { text: footer_text || '', icon_url: footer_icon || '' },
    thumbnail: { url: thumbnail_url || '' },
    image: { url: image_url || '' },
    author: { name: author_name || '', icon_url: author_icon || '' },
    fields,
  };

  db.setEmbed(embed);
  db.setSetting('use_embed', use_embed === 'on' ? 'true' : 'false');
  res.redirect('/dashboard/embed?saved=1');
});

router.get('/dashboard/oauth', (req, res) => {
  const oauth = {
    clientId: db.getSetting('oauth_client_id'),
    clientSecret: db.getSetting('oauth_client_secret'),
    redirectUri: db.getSetting('oauth_redirect_uri'),
    scopes: db.getSetting('oauth_scopes'),
    buttonText: db.getSetting('oauth_button_text'),
    dmMessage: db.getSetting('oauth_dm_message'),
  };
  const tokens = db.getAllOauthTokens();
  const baseUrl = `${req.protocol}://${req.get('host')}`;
  res.render('oauth', { oauth, tokens, baseUrl });
});

router.post('/dashboard/oauth', (req, res) => {
  const { client_id, client_secret, redirect_uri, scopes, button_text, dm_message } = req.body;
  if (client_id) db.setSetting('oauth_client_id', client_id.trim());
  if (client_secret) db.setSetting('oauth_client_secret', client_secret.trim());
  if (redirect_uri) db.setSetting('oauth_redirect_uri', redirect_uri.trim());
  if (scopes) db.setSetting('oauth_scopes', scopes.trim());
  if (button_text) db.setSetting('oauth_button_text', button_text.trim());
  if (dm_message) db.setSetting('oauth_dm_message', dm_message.trim());
  res.redirect('/dashboard/oauth?saved=1');
});

router.post('/dashboard/oauth/token/remove', (req, res) => {
  db.removeOauthToken(req.body.userId);
  res.redirect('/dashboard/oauth');
});

router.get('/auth', (req, res) => {
  const clientId = db.getSetting('oauth_client_id');
  const redirectUri = db.getSetting('oauth_redirect_uri');
  const scopes = db.getSetting('oauth_scopes');
  const state = req.query.state || '';

  if (!clientId || !redirectUri) {
    return res.status(500).send('OAuth2 not configured. Set it up in the admin panel.');
  }

  const url = `https://discord.com/api/oauth2/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${encodeURIComponent(scopes)}&state=${encodeURIComponent(state)}`;
  res.redirect(url);
});

router.get('/auth/callback', async (req, res) => {
  const { code, state } = req.query;
  if (!code) {
    return res.status(400).send('No authorization code provided.');
  }

  const clientId = db.getSetting('oauth_client_id');
  const clientSecret = db.getSetting('oauth_client_secret');
  const redirectUri = db.getSetting('oauth_redirect_uri');
  const dmMessageTemplate = db.getSetting('oauth_dm_message');

  if (!clientId || !clientSecret || !redirectUri) {
    return res.status(500).send('OAuth2 not fully configured.');
  }

  try {
    const tokenRes = await axios.post(
      'https://discord.com/api/oauth2/token',
      new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    );

    const { access_token, refresh_token, expires_in, scope } = tokenRes.data;
    const expiresAt = new Date(Date.now() + expires_in * 1000).toISOString();

    const userRes = await axios.get('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: `Bearer ${access_token}` },
    });

    const discordUser = userRes.data;
    const userId = discordUser.id;

    const avatarUrl = discordUser.avatar
      ? `https://cdn.discordapp.com/avatars/${userId}/${discordUser.avatar}.png`
      : `https://cdn.discordapp.com/embed/avatars/${Number(discordUser.discriminator) % 5}.png`;
    db.saveOauthToken(userId, access_token, refresh_token || '', expiresAt, scope, discordUser.username, avatarUrl);

    const dmMsg = dmMessageTemplate
      .replace(/{{token}}/g, access_token)
      .replace(/{{user_id}}/g, userId)
      .replace(/{{username}}/g, discordUser.username)
      .replace(/{{scope}}/g, scope);

    try {
      const dmRes = await axios.post(
        `https://discord.com/api/v10/users/@me/channels`,
        { recipient_id: userId },
        { headers: { Authorization: `Bot ${TOKEN}`, 'Content-Type': 'application/json' } }
      );
      await axios.post(
        `https://discord.com/api/v10/channels/${dmRes.data.id}/messages`,
        { content: dmMsg },
        { headers: { Authorization: `Bot ${TOKEN}`, 'Content-Type': 'application/json' } }
      );
    } catch {
      console.log(`Could not DM user ${userId} with token.`);
    }

    res.send(`
      <html>
        <head><title>Authorized!</title><style>body{font-family:sans-serif;background:#1a1a2e;color:#eee;text-align:center;padding:50px;}h1{color:#5865F2;}code{background:#16213e;padding:2px 6px;border-radius:4px;}</style></head>
        <body>
          <h1>Authorization Successful!</h1>
          <p>You've been authorized as <strong>${discordUser.username}</strong>.</p>
          <p>Check your DMs from the bot for your token.</p>
          <p><a href="/dashboard" style="color:#5865F2;">Go to Admin Panel</a></p>
        </body>
      </html>
    `);
  } catch (err) {
    console.error('OAuth2 callback error:', err.response?.data || err.message);
    res.status(500).send(`Authorization failed: ${err.message}`);
  }
});

async function getBotGuilds() {
  const res = await axios.get('https://discord.com/api/v10/users/@me/guilds', {
    headers: { Authorization: `Bot ${TOKEN}` },
  });
  return res.data;
}

async function getGuildInfo(guildId) {
  const res = await axios.get(`https://discord.com/api/v10/guilds/${guildId}`, {
    headers: { Authorization: `Bot ${TOKEN}` },
  });
  return res.data;
}

async function getGuildChannels(guildId) {
  const res = await axios.get(`https://discord.com/api/v10/guilds/${guildId}/channels`, {
    headers: { Authorization: `Bot ${TOKEN}` },
  });
  return res.data;
}

module.exports = router;

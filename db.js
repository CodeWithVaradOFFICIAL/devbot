const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'data.db'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT UNIQUE NOT NULL,
    added_at TEXT DEFAULT (datetime('now')),
    dm_sent INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS oauth_tokens (
    user_id TEXT PRIMARY KEY,
    access_token TEXT NOT NULL,
    refresh_token TEXT,
    expires_at TEXT,
    scopes TEXT,
    username TEXT,
    avatar TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

try { db.exec('ALTER TABLE oauth_tokens ADD COLUMN username TEXT'); } catch {}
try { db.exec('ALTER TABLE oauth_tokens ADD COLUMN avatar TEXT'); } catch {}

const defaults = {
  dm_message: 'Hello! This is an automated message from the bot.',
  use_embed: 'false',
  dm_embed: JSON.stringify({
    title: 'Welcome!',
    description: 'Hello from the bot!',
    color: '#5865F2',
    footer: { text: '', icon_url: '' },
    thumbnail: { url: '' },
    image: { url: '' },
    author: { name: '', icon_url: '' },
    fields: [],
  }),
  oauth_client_id: '',
  oauth_client_secret: '',
  oauth_redirect_uri: '',
  oauth_scopes: 'identify',
  oauth_button_text: 'Authorize with Discord',
  oauth_dm_message: 'Thank you for authorizing! Your access token: {{token}}',
};

const envOverrides = {
  oauth_client_id: 'OAUTH_CLIENT_ID',
  oauth_client_secret: 'OAUTH_CLIENT_SECRET',
  oauth_redirect_uri: 'OAUTH_REDIRECT_URI',
};
for (const [key, envName] of Object.entries(envOverrides)) {
  if (process.env[envName]) defaults[key] = process.env[envName];
}

const stmt = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [key, value] of Object.entries(defaults)) {
  stmt.run(key, value);
}

module.exports = {
  getUsers() {
    return db.prepare('SELECT * FROM users ORDER BY added_at DESC').all();
  },
  addUser(userId) {
    db.prepare('INSERT OR IGNORE INTO users (user_id) VALUES (?)').run(userId);
  },
  removeUser(userId) {
    db.prepare('DELETE FROM users WHERE user_id = ?').run(userId);
  },
  getPendingUsers() {
    return db.prepare('SELECT * FROM users WHERE dm_sent = 0').all();
  },
  markSent(userId) {
    db.prepare('UPDATE users SET dm_sent = 1 WHERE user_id = ?').run(userId);
  },
  resetAllDm() {
    db.prepare('UPDATE users SET dm_sent = 0').run();
  },
  getSetting(key) {
    const envName = envOverrides[key];
    if (envName && process.env[envName]) return process.env[envName];
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : null;
  },
  setSetting(key, value) {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  },
  getEmbed() {
    const raw = this.getSetting('dm_embed');
    try {
      return JSON.parse(raw);
    } catch {
      return JSON.parse(defaults.dm_embed);
    }
  },
  setEmbed(data) {
    this.setSetting('dm_embed', JSON.stringify(data));
  },
  saveOauthToken(userId, accessToken, refreshToken, expiresAt, scopes, username, avatar) {
    db.prepare(
      'INSERT OR REPLACE INTO oauth_tokens (user_id, access_token, refresh_token, expires_at, scopes, username, avatar) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(userId, accessToken, refreshToken, expiresAt, scopes, username || '', avatar || '');
  },
  getOauthToken(userId) {
    return db.prepare('SELECT * FROM oauth_tokens WHERE user_id = ?').get(userId);
  },
  getAllOauthTokens() {
    return db.prepare('SELECT * FROM oauth_tokens ORDER BY created_at DESC').all();
  },
  removeOauthToken(userId) {
    db.prepare('DELETE FROM oauth_tokens WHERE user_id = ?').run(userId);
  },
};

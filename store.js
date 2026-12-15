// Stockage des comptes et des données de « Mon Cap ».
// - En ligne : PostgreSQL (Neon), via la variable DATABASE_URL.
// - Sans DATABASE_URL (tests sur le PC) : un fichier JSON local, data/dev-store.json.
const fs = require("fs");
const path = require("path");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS user_data (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data JSONB NOT NULL,
  rev BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS user_stats (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  stats JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS messages (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'msg';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reactions JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_v INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sub JSONB NOT NULL,
  remind_at TEXT NOT NULL DEFAULT '20:30',
  last_day TEXT
);
CREATE TABLE IF NOT EXISTS steps (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  steps INTEGER NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY (user_id, day)
);`;

const nameKey = n => String(n).trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

class PgStore {
  constructor(url) {
    const { Pool } = require("pg");
    this.pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 5, idleTimeoutMillis: 30000 });
    this.ready = this.pool.query(SCHEMA);
  }
  async q(sql, params) { await this.ready; return (await this.pool.query(sql, params)).rows; }
  async findUser(name) { return (await this.q("SELECT id, name, pass_hash FROM users WHERE name_key=$1", [nameKey(name)]))[0] || null; }
  async getUser(id) { const r = (await this.q("SELECT id, name, avatar_v FROM users WHERE id=$1", [id]))[0]; return r ? { id: r.id, name: r.name, avatarV: r.avatar_v } : null; }
  async setAvatar(id, data) { await this.q("UPDATE users SET avatar=$2, avatar_v=avatar_v+1 WHERE id=$1", [id, data]); }
  async getAvatar(id) { const r = (await this.q("SELECT avatar FROM users WHERE id=$1", [id]))[0]; return r ? r.avatar : null; }
  async createUser(name, passHash) {
    const r = await this.q("INSERT INTO users (name, name_key, pass_hash) VALUES ($1,$2,$3) ON CONFLICT (name_key) DO NOTHING RETURNING id, name", [name.trim(), nameKey(name), passHash]);
    return r[0] || null;
  }
  async setPassword(id, passHash) { await this.q("UPDATE users SET pass_hash=$2 WHERE id=$1", [id, passHash]); }
  async getData(id) { const r = (await this.q("SELECT data, rev FROM user_data WHERE user_id=$1", [id]))[0]; return r ? { data: r.data, rev: Number(r.rev) } : null; }
  async putData(id, data) {
    const r = await this.q(`INSERT INTO user_data (user_id, data) VALUES ($1,$2)
      ON CONFLICT (user_id) DO UPDATE SET data=EXCLUDED.data, rev=user_data.rev+1, updated_at=now() RETURNING rev`, [id, data]);
    return Number(r[0].rev);
  }
  async putStats(id, stats) {
    await this.q(`INSERT INTO user_stats (user_id, stats) VALUES ($1,$2)
      ON CONFLICT (user_id) DO UPDATE SET stats=EXCLUDED.stats, updated_at=now()`, [id, stats]);
  }
  async family() {
    return (await this.q(`SELECT u.id, u.name, u.avatar_v, s.stats, s.updated_at FROM users u LEFT JOIN user_stats s ON s.user_id=u.id ORDER BY u.id`, []))
      .map(r => ({ id: r.id, name: r.name, avatarV: r.avatar_v, stats: r.stats || null, updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : null }));
  }
  async addMessage(id, text, kind) { return (await this.q("INSERT INTO messages (user_id, text, kind) VALUES ($1,$2,$3) RETURNING id", [id, text, kind || "msg"]))[0].id; }
  async messages(after, limit) {
    return (await this.q(`SELECT m.id, m.user_id, u.name, m.text, m.kind, m.reactions, m.created_at FROM messages m JOIN users u ON u.id=m.user_id
      WHERE m.id > $1 ORDER BY m.id DESC LIMIT $2`, [after || 0, limit])).reverse()
      .map(r => ({ id: r.id, userId: r.user_id, name: r.name, text: r.text, kind: r.kind, reactions: r.reactions || {}, at: new Date(r.created_at).getTime() }));
  }
  async recentReactions(limit) {
    const rows = await this.q("SELECT id, reactions FROM messages ORDER BY id DESC LIMIT $1", [limit]);
    const out = {}; for (const r of rows) out[r.id] = r.reactions || {}; return out;
  }
  async toggleReaction(msgId, uid, emoji) {
    const r = (await this.q("SELECT reactions FROM messages WHERE id=$1", [msgId]))[0]; if (!r) return null;
    const re = r.reactions || {}, list = new Set(re[emoji] || []);
    list.has(uid) ? list.delete(uid) : list.add(uid);
    if (list.size) re[emoji] = [...list]; else delete re[emoji];
    await this.q("UPDATE messages SET reactions=$2 WHERE id=$1", [msgId, re]); return re;
  }
  async putSteps(id, day, steps, at) {
    await this.q(`INSERT INTO steps (user_id, day, steps, at) VALUES ($1,$2,$3,$4)
      ON CONFLICT (user_id, day) DO UPDATE SET steps=EXCLUDED.steps, at=EXCLUDED.at`, [id, day, steps, at]);
  }
  async getSteps(id) {
    const rows = await this.q("SELECT day, steps, at FROM steps WHERE user_id=$1 ORDER BY day DESC LIMIT 14", [id]);
    const out = {}; for (const r of rows) out[r.day] = { steps: r.steps, at: Number(r.at) }; return out;
  }
  async getSetting(k) { const r = (await this.q("SELECT value FROM app_settings WHERE key=$1", [k]))[0]; return r ? r.value : null; }
  async setSetting(k, v) { await this.q("INSERT INTO app_settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [k, v]); }
  async addSub(id, sub, at) {
    await this.q(`INSERT INTO push_subs (endpoint, user_id, sub, remind_at) VALUES ($1,$2,$3,$4)
      ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id, sub=EXCLUDED.sub, remind_at=EXCLUDED.remind_at`, [sub.endpoint, id, sub, at]);
  }
  async removeSub(endpoint) { await this.q("DELETE FROM push_subs WHERE endpoint=$1", [endpoint]); }
  async subsFor(id) { return (await this.q("SELECT endpoint, sub, remind_at, last_day FROM push_subs WHERE user_id=$1", [id])).map(r => ({ endpoint: r.endpoint, sub: r.sub, at: r.remind_at, lastDay: r.last_day, userId: id })); }
  async allSubs() { return (await this.q("SELECT endpoint, user_id, sub, remind_at, last_day FROM push_subs", [])).map(r => ({ endpoint: r.endpoint, userId: r.user_id, sub: r.sub, at: r.remind_at, lastDay: r.last_day })); }
  async markSent(endpoint, day) { await this.q("UPDATE push_subs SET last_day=$2 WHERE endpoint=$1", [endpoint, day]); }
}

// Stockage fichier, pour les essais en local (pas pour la production : le disque de Render est effacé au redémarrage).
class FileStore {
  constructor(file) {
    this.file = file;
    try { this.db = JSON.parse(fs.readFileSync(file, "utf8")); } catch { this.db = { seq: 0, msgSeq: 0, users: [], data: {}, stats: {}, messages: [], steps: {} }; }
    this.ready = Promise.resolve();
  }
  flush() { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.db)); }
  async findUser(name) { return this.db.users.find(u => u.name_key === nameKey(name)) || null; }
  async getUser(id) { const u = this.db.users.find(u => u.id === id); return u ? { id: u.id, name: u.name, avatarV: u.avatar_v || 0 } : null; }
  async setAvatar(id, data) { const u = this.db.users.find(u => u.id === id); if (u) { u.avatar = data; u.avatar_v = (u.avatar_v || 0) + 1; this.flush(); } }
  async getAvatar(id) { const u = this.db.users.find(u => u.id === id); return u ? u.avatar || null : null; }
  async createUser(name, passHash) {
    if (await this.findUser(name)) return null;
    const u = { id: ++this.db.seq, name: name.trim(), name_key: nameKey(name), pass_hash: passHash };
    this.db.users.push(u); this.flush(); return { id: u.id, name: u.name };
  }
  async setPassword(id, passHash) { const u = this.db.users.find(u => u.id === id); if (u) { u.pass_hash = passHash; this.flush(); } }
  async getData(id) { return this.db.data[id] || null; }
  async putData(id, data) { const rev = ((this.db.data[id] && this.db.data[id].rev) || 0) + 1; this.db.data[id] = { data, rev }; this.flush(); return rev; }
  async putStats(id, stats) { this.db.stats[id] = { stats, at: Date.now() }; this.flush(); }
  async family() { return this.db.users.map(u => ({ id: u.id, name: u.name, avatarV: u.avatar_v || 0, stats: (this.db.stats[u.id] || {}).stats || null, updatedAt: (this.db.stats[u.id] || {}).at || null })); }
  async addMessage(id, text, kind) { const m = { id: ++this.db.msgSeq, userId: id, text, kind: kind || "msg", reactions: {}, at: Date.now() }; this.db.messages.push(m); this.flush(); return m.id; }
  async recentReactions(limit) { const out = {}; for (const m of this.db.messages.slice(-limit)) out[m.id] = m.reactions || {}; return out; }
  async toggleReaction(msgId, uid, emoji) {
    const m = this.db.messages.find(x => x.id === msgId); if (!m) return null;
    const re = m.reactions = m.reactions || {}, list = new Set(re[emoji] || []);
    list.has(uid) ? list.delete(uid) : list.add(uid);
    if (list.size) re[emoji] = [...list]; else delete re[emoji];
    this.flush(); return re;
  }
  async messages(after, limit) {
    return this.db.messages.filter(m => m.id > (after || 0)).slice(-limit)
      .map(m => ({ ...m, name: (this.db.users.find(u => u.id === m.userId) || {}).name || "?" }));
  }
  async putSteps(id, day, steps, at) { (this.db.steps[id] = this.db.steps[id] || {})[day] = { steps, at }; this.flush(); }
  async getSteps(id) { return this.db.steps[id] || {}; }
  get subs() { return this.db.subs = this.db.subs || {}; }
  async getSetting(k) { return (this.db.settings || {})[k] || null; }
  async setSetting(k, v) { (this.db.settings = this.db.settings || {})[k] = v; this.flush(); }
  async addSub(id, sub, at) { const old = this.subs[sub.endpoint] || {}; this.subs[sub.endpoint] = { endpoint: sub.endpoint, userId: id, sub, at, lastDay: old.lastDay || null }; this.flush(); }
  async removeSub(endpoint) { delete this.subs[endpoint]; this.flush(); }
  async subsFor(id) { return Object.values(this.subs).filter(s => s.userId === id); }
  async allSubs() { return Object.values(this.subs); }
  async markSent(endpoint, day) { if (this.subs[endpoint]) { this.subs[endpoint].lastDay = day; this.flush(); } }
}

function openStore() {
  if (process.env.DATABASE_URL) return new PgStore(process.env.DATABASE_URL);
  // Sur Render, le disque est effacé à chaque redémarrage : sans base de données, on refuse plutôt que de perdre des comptes.
  if (process.env.RENDER) throw new Error("DATABASE_URL manquante : ajoute l'adresse de la base Neon dans l'onglet Environment de Render.");
  console.warn("DATABASE_URL absente : stockage dans un fichier local (à utiliser seulement pour les essais).");
  return new FileStore(path.join(__dirname, "data", "dev-store.json"));
}

module.exports = { openStore, nameKey };

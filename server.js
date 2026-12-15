// Mon Cap : serveur de l'appli familiale (comptes, données, famille, IA).
// Variables d'environnement (onglet "Environment" sur Render) :
//   APP_PASSWORD       code famille demandé à l'inscription (FAMILY_CODE le remplace s'il est défini)
//   DATABASE_URL       base PostgreSQL (Neon) — sans elle, stockage dans un fichier local (essais seulement)
//   ANTHROPIC_API_KEY  clé de l'IA Claude (facultative)
//   SESSION_SECRET     facultatif : changer sa valeur déconnecte tout le monde

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { openStore } = require("./store");
const { runAi, aiEnabled } = require("./ai");
const push = require("./push");

const PORT = process.env.PORT || 3000;
const FAMILY_CODE = process.env.FAMILY_CODE || process.env.APP_PASSWORD || "";
const SECRET = crypto.createHash("sha256").update("mon-cap:" + (process.env.SESSION_SECRET || process.env.APP_PASSWORD || "dev")).digest();
const COOKIE = "mc_session";
const MAX_AGE = 365 * 24 * 3600;
const PUB = path.join(__dirname, "public");
const INDEX = fs.readFileSync(path.join(PUB, "index.html"));
let store, storeError = null;
try { store = openStore(); } catch (e) { storeError = e.message; console.error(e.message); }

// Fichiers sans donnée personnelle, servis sans connexion (installation sur l'iPhone, écran de connexion).
const PUBLIC_FILES = {
  "/manifest.webmanifest": "application/manifest+json",
  "/sw.js": "text/javascript; charset=utf-8",
  "/icon-180.png": "image/png", "/icon-192.png": "image/png", "/icon-512.png": "image/png",
};
const fileCache = {};
for (const p of Object.keys(PUBLIC_FILES)) fileCache[p] = fs.readFileSync(path.join(PUB, p.slice(1)));

/* ---------- Sécurité ---------- */
const SECURITY = { "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" };
const attempts = new Map();
const blocked = ip => { const a = attempts.get(ip); return a && a.count >= 8 && Date.now() - a.last < 15 * 60 * 1000; };
function fail(ip) { const a = attempts.get(ip) || { count: 0, last: 0 }; if (Date.now() - a.last > 15 * 60 * 1000) a.count = 0; a.count++; a.last = Date.now(); attempts.set(ip, a); }
const sign = v => crypto.createHmac("sha256", SECRET).update(v).digest("base64url");
const makeToken = uid => { const v = uid + "." + (Math.floor(Date.now() / 1000) + MAX_AGE); return v + "." + sign(v); };
function tokenUser(t) {
  const parts = String(t || "").split("."); if (parts.length !== 3) return null;
  const [uid, exp, sig] = parts, v = uid + "." + exp;
  if (Number(exp) < Date.now() / 1000) return null;
  const a = Buffer.from(sign(v)), b = Buffer.from(sig);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? Number(uid) : null;
}
const sameString = (a, b) => crypto.timingSafeEqual(crypto.createHash("sha256").update(String(a)).digest(), crypto.createHash("sha256").update(String(b)).digest());
function hashPassword(pw) { const salt = crypto.randomBytes(16); return salt.toString("hex") + ":" + crypto.scryptSync(pw, salt, 32).toString("hex"); }
function checkPassword(pw, stored) {
  const [salt, hash] = String(stored).split(":"); if (!salt || !hash) return false;
  const h = crypto.scryptSync(pw, Buffer.from(salt, "hex"), 32);
  return h.length === Buffer.from(hash, "hex").length && crypto.timingSafeEqual(h, Buffer.from(hash, "hex"));
}
function cookies(req) { const out = {}; (req.headers.cookie || "").split(";").forEach(p => { const i = p.indexOf("="); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }); return out; }
const clientIp = req => (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "";
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------- Écran de connexion / inscription ---------- */
function authPage(mode, message, name) {
  const signup = mode === "signup";
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Mon Cap">
<meta name="theme-color" content="#5B4BDB">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icon-180.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Outfit:wght@600;700&family=Inter:wght@400;500;600&display=swap">
<title>Mon Cap</title>
<style>
:root{--bg:#F6F5FB;--surface:#fff;--line:#DCD9EC;--fg:#1C1B2E;--muted:#66637F;--accent:#5B4BDB;--accent-soft:#E6E2FB;--on:#fff;--bad:#C2362E;--bad-soft:#F9DEDC}
@media (prefers-color-scheme:dark){:root{--bg:#12111F;--surface:#1B1A2C;--line:#312F49;--fg:#ECEAF8;--muted:#A3A0BE;--accent:#9C90FF;--accent-soft:#2D2858;--on:#14112E;--bad:#F08A82;--bad-soft:#3E1D1B;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:var(--bg);color:var(--fg);font-family:Inter,-apple-system,"Segoe UI",system-ui,sans-serif;
  padding:max(24px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}
.brand{display:flex;flex-direction:column;align-items:center;gap:10px;margin-bottom:22px;text-align:center}
.brand img{width:76px;height:76px;border-radius:20px;box-shadow:0 10px 30px rgba(91,75,219,.35)}
h1{margin:0;font-family:Outfit,Inter,sans-serif;font-size:2rem;letter-spacing:-.01em}
.brand p{margin:0;color:var(--muted)}
.box{width:min(400px,100%);background:var(--surface);border:1px solid var(--line);border-radius:24px;padding:20px}
.tabs{display:grid;grid-template-columns:1fr 1fr;background:var(--bg);border-radius:14px;padding:4px;margin-bottom:18px}
.tabs a{text-align:center;padding:10px;border-radius:11px;color:var(--muted);text-decoration:none;font-weight:600;font-size:.95rem}
.tabs a.on{background:var(--surface);color:var(--fg);box-shadow:0 1px 3px rgba(0,0,0,.08)}
form{display:grid;gap:12px}
label{display:grid;gap:5px;font-size:.85rem;color:var(--muted);font-weight:500}
input{width:100%;font:inherit;font-size:16px;color:var(--fg);background:var(--bg);border:1px solid var(--line);border-radius:12px;padding:13px 14px}
input:focus{outline:2px solid var(--accent);outline-offset:1px;border-color:transparent}
button{font:inherit;font-weight:600;font-size:1rem;border:0;border-radius:14px;padding:15px;background:var(--accent);color:var(--on);cursor:pointer;margin-top:4px}
.err{background:var(--bad-soft);color:var(--bad);border-radius:12px;padding:10px 12px;font-size:.9rem}
.hint{font-size:.82rem;color:var(--muted);line-height:1.45;margin:2px 0 0}
</style></head><body>
<script>try{localStorage.removeItem("mon-cap:me")}catch(e){}</script>
<div class="brand"><img src="/icon-192.png" alt=""><h1>Mon Cap</h1><p>${signup ? "Crée ton compte en 30 secondes" : "Content de te revoir !"}</p></div>
<div class="box">
  <div class="tabs"><a href="/?mode=login" class="${signup ? "" : "on"}">Se connecter</a><a href="/?mode=signup" class="${signup ? "on" : ""}">Créer un compte</a></div>
  <form method="post" action="${signup ? "/signup" : "/login"}">
    ${message ? `<div class="err" role="alert">${esc(message)}</div>` : ""}
    <label>Prénom<input name="name" autocomplete="username" required maxlength="30" value="${esc(name || "")}" placeholder="ex. Léa"></label>
    <label>Mot de passe<input type="password" name="password" autocomplete="${signup ? "new-password" : "current-password"}" required minlength="${signup ? 6 : 1}" placeholder="${signup ? "6 caractères minimum" : ""}"></label>
    ${signup ? `<label>Code famille<input name="code" required autocomplete="off" placeholder="donné par la personne qui t'invite"></label>
    <p class="hint">Le code famille permet de rejoindre l'appli. Tes données restent privées : les autres ne voient jamais ton poids.</p>` : ""}
    <button type="submit">${signup ? "Créer mon compte" : "Se connecter"}</button>
  </form>
</div>
</body></html>`;
}

function movedPage(to) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Mon Cap a déménagé</title><meta name="robots" content="noindex">
<style>:root{--bg:#F6F5FB;--surface:#fff;--line:#DCD9EC;--fg:#1C1B2E;--muted:#66637F;--accent:#5B4BDB}
@media (prefers-color-scheme:dark){:root{--bg:#12111F;--surface:#1B1A2C;--line:#312F49;--fg:#ECEAF8;--muted:#A3A0BE;--accent:#9C90FF;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font-family:-apple-system,"Segoe UI",system-ui,sans-serif;padding:24px 16px}
.box{width:min(420px,100%);background:var(--surface);border:1px solid var(--line);border-radius:24px;padding:26px 22px;text-align:center}
img{width:72px;height:72px;border-radius:18px}h1{margin:12px 0 6px;font-size:1.6rem}p{color:var(--muted);line-height:1.5;margin:0 0 14px}
a.btn{display:block;background:var(--accent);color:#fff;text-decoration:none;font-weight:600;border-radius:14px;padding:15px;margin:6px 0 16px}
ol{text-align:left;color:var(--muted);line-height:1.6;padding-left:20px;margin:0}</style></head><body><div class="box">
<img src="/icon-192.png" alt=""><h1>Mon Cap a déménagé 🚚</h1>
<p>L'appli a une nouvelle adresse. Tes données sont gardées dans ton compte : tu les retrouves en te connectant.</p>
<a class="btn" href="${esc(to)}">Ouvrir Mon Cap</a>
<ol><li>Ouvre le lien ci-dessus dans <b>Safari</b> et connecte-toi.</li><li>Touche <b>Partager</b> puis <b>Sur l'écran d'accueil</b> pour installer la nouvelle icône.</li><li>Tu peux supprimer l'ancienne icône.</li></ol>
</div></body></html>`;
}

/* ---------- Utilitaires HTTP ---------- */
function send(res, status, body, headers = {}) { res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...SECURITY, ...headers }); res.end(body); }
function sendJson(res, status, obj) { res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY }); res.end(JSON.stringify(obj)); }
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > limit) { reject(Object.assign(new Error("trop gros"), { code: "too_large" })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
async function readJson(req, limit) { const t = await readBody(req, limit); try { return JSON.parse(t || "{}"); } catch { throw Object.assign(new Error("json"), { code: "bad_json" }); } }
const sessionCookie = (req, uid) => `${COOKIE}=${uid ? makeToken(uid) : ""}; Max-Age=${uid ? MAX_AGE : 0}; Path=/; HttpOnly; SameSite=Lax${(req.headers["x-forwarded-proto"] || "") === "https" ? "; Secure" : ""}`;

/* ---------- Pas envoyés par un Raccourci Apple (un lien par personne) ---------- */
const stepsKey = uid => crypto.createHmac("sha256", SECRET).update("steps:" + uid).digest("base64url").slice(0, 24);
const parisDate = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
function parseSteps(v) { const n = Math.round(parseFloat(String(v || "").replace(/[\s  ]/g, "").replace(",", "."))); return Number.isFinite(n) && n >= 0 && n < 200000 ? n : null; }

/* ---------- Classement : on ne garde que des chiffres non sensibles ---------- */
function cleanStats(s) {
  const n = (v, lo, hi) => { v = Number(v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : null; };
  return {
    goalType: ["lose", "keep", "gain"].includes(s.goalType) ? s.goalType : "lose",
    eventName: String(s.eventName || "").slice(0, 40),
    progress: n(s.progress, 0, 100), trend: ["up", "down", "flat"].includes(s.trend) ? s.trend : "flat",
    daysLeft: n(s.daysLeft, -999, 9999), streak: n(s.streak, 0, 999), lastActive: n(s.lastActive, 0, 9e15),
    badges: n(s.badges, 0, 999),
    challenges: (() => { const c = s.challenges || {}; const items = {};
      for (const [k, v] of Object.entries(c.items || {}).slice(0, 10)) if (/^[a-z0-9]{2,20}$/.test(k)) items[k] = n(v, 0, 999);
      return { week: /^\d{4}-\d{2}-\d{2}$/.test(c.week || "") ? c.week : "", items }; })(),
  };
}

/* ---------- Serveur ---------- */
http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const ip = clientIp(req);
  try {
    if (url.pathname === "/healthz") { res.writeHead(200); return res.end("ok"); }
    if (PUBLIC_FILES[url.pathname]) {
      res.writeHead(200, { "Content-Type": PUBLIC_FILES[url.pathname], "Cache-Control": url.pathname === "/sw.js" ? "no-cache" : "public, max-age=86400", ...SECURITY });
      return res.end(fileCache[url.pathname]);
    }
    // Ancienne adresse : l'appli a déménagé (variable REDIRECT_TO sur l'ancien service Render).
    if (process.env.REDIRECT_TO) {
      const to = process.env.REDIRECT_TO.replace(/\/$/, "");
      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/cron/")) return sendJson(res, 410, { error: "L'appli a déménagé : " + to });
      return send(res, 200, movedPage(to));
    }
    if (storeError) return send(res, 503, authPage("login", "L'appli est en cours de mise à jour. Réessaie dans quelques minutes."));

    // Connexion / inscription
    if ((url.pathname === "/login" || url.pathname === "/signup") && req.method === "POST") {
      const signup = url.pathname === "/signup", mode = signup ? "signup" : "login";
      const f = new URLSearchParams(await readBody(req, 4096));
      const name = (f.get("name") || "").trim().replace(/\s+/g, " "), pw = f.get("password") || "";
      if (blocked(ip)) return send(res, 429, authPage(mode, "Trop d'essais. Réessaie dans 15 minutes.", name));
      if (signup) {
        if (!FAMILY_CODE) return send(res, 503, authPage(mode, "L'appli n'est pas encore configurée (code famille manquant)."));
        if (!sameString(f.get("code") || "", FAMILY_CODE)) { fail(ip); return send(res, 401, authPage(mode, "Code famille incorrect.", name)); }
        if (name.length < 2 || name.length > 30) return send(res, 400, authPage(mode, "Indique ton prénom (2 à 30 caractères).", name));
        if (pw.length < 6) return send(res, 400, authPage(mode, "Le mot de passe doit faire au moins 6 caractères.", name));
        const u = await store.createUser(name, hashPassword(pw));
        if (!u) return send(res, 409, authPage(mode, "Ce prénom est déjà pris. Ajoute une initiale (ex. « Léa M. »).", name));
        attempts.delete(ip);
        return send(res, 303, "", { Location: "/?welcome=1", "Set-Cookie": sessionCookie(req, u.id) });
      }
      const u = await store.findUser(name);
      if (!u || !checkPassword(pw, u.pass_hash)) { fail(ip); return send(res, 401, authPage(mode, "Prénom ou mot de passe incorrect.", name)); }
      attempts.delete(ip);
      return send(res, 303, "", { Location: "/", "Set-Cookie": sessionCookie(req, u.id) });
    }
    if (url.pathname === "/logout") return send(res, 303, "", { Location: "/", "Set-Cookie": sessionCookie(req, 0), "Clear-Site-Data": '"cache"' });

    // Réveil des rappels (appelé par GitHub Actions toutes les 30 min). Sans danger : au plus un rappel par personne et par jour.
    if (url.pathname === "/cron/weekly") {
      if (Date.now() - (global.lastWeekly || 0) < 3600e3) return sendJson(res, 429, { error: "Déjà fait." });
      global.lastWeekly = Date.now();
      return sendJson(res, 200, await push.runWeekly(store));
    }
    if (url.pathname === "/cron/remind") {
      if (Date.now() - (global.lastCron || 0) < 60e3) return sendJson(res, 429, { error: "Trop tôt." });
      global.lastCron = Date.now();
      return sendJson(res, 200, await push.runReminders(store));
    }

    // Pas envoyés par le Raccourci Apple (sans connexion, avec la clé personnelle)
    if (url.pathname === "/api/steps/push") {
      const uid = Number(url.searchParams.get("u"));
      if (!uid || !sameString(url.searchParams.get("key") || "", stepsKey(uid))) return sendJson(res, 403, { error: "Clé invalide : recopie l'adresse depuis les Réglages de l'appli." });
      const n = parseSteps(url.searchParams.get("steps")); if (n == null) return sendJson(res, 400, { error: "Nombre de pas illisible." });
      let date = url.searchParams.get("date") || ""; if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = parisDate();
      await store.putSteps(uid, date, n, Date.now());
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY }); return res.end(`OK : ${n} pas enregistrés pour le ${date}`);
    }

    const uid = tokenUser(cookies(req)[COOKIE]);
    const user = uid ? await store.getUser(uid) : null;

    if (url.pathname.startsWith("/api/")) {
      if (!user) return sendJson(res, 401, { error: "Session expirée : rouvre l'appli et reconnecte-toi." });
      const route = req.method + " " + url.pathname;
      switch (route) {
        case "GET /api/me": return sendJson(res, 200, { id: user.id, name: user.name, avatarV: user.avatarV || 0, ai: aiEnabled() });
        case "PUT /api/avatar": {
          const body = await readJson(req, 400 * 1024), img = String(body.image || "");
          if (img === "") { await store.setAvatar(user.id, null); return sendJson(res, 200, { ok: true }); }
          if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 300 * 1024) return sendJson(res, 400, { error: "Photo invalide ou trop lourde." });
          await store.setAvatar(user.id, img); return sendJson(res, 200, { ok: true, avatarV: (await store.getUser(user.id)).avatarV });
        }
        case "GET /api/data": { const d = await store.getData(user.id); return sendJson(res, 200, d || { data: null, rev: 0 }); }
        case "PUT /api/data": {
          const body = await readJson(req, 3 * 1024 * 1024);
          if (!body.data || typeof body.data !== "object") return sendJson(res, 400, { error: "Données invalides." });
          return sendJson(res, 200, { rev: await store.putData(user.id, body.data) });
        }
        case "POST /api/password": {
          const body = await readJson(req, 4096), u = await store.findUser(user.name);
          if (!checkPassword(String(body.old || ""), u.pass_hash)) return sendJson(res, 400, { error: "Mot de passe actuel incorrect." });
          if (String(body.new || "").length < 6) return sendJson(res, 400, { error: "Le nouveau mot de passe doit faire au moins 6 caractères." });
          await store.setPassword(user.id, hashPassword(String(body.new))); return sendJson(res, 200, { ok: true });
        }
        case "POST /api/stats": { const body = await readJson(req, 8192); await store.putStats(user.id, cleanStats(body.stats || {})); return sendJson(res, 200, { ok: true }); }
        case "GET /api/family": return sendJson(res, 200, { me: user.id, people: await store.family() });
        case "GET /api/messages": return sendJson(res, 200, { me: user.id, messages: await store.messages(Number(url.searchParams.get("after")) || 0, 100), reactions: await store.recentReactions(80) });
        case "POST /api/messages": {
          const body = await readJson(req, 8192), kind = body.kind === "event" ? "event" : "msg";
          const text = String(body.text || "").trim().slice(0, kind === "event" ? 200 : 1000);
          if (!text) return sendJson(res, 400, { error: "Message vide." });
          return sendJson(res, 200, { id: await store.addMessage(user.id, text, kind) });
        }
        case "POST /api/messages/react": {
          const body = await readJson(req, 4096), emoji = String(body.emoji || "");
          if (!["👏","💪","❤️","😂","🔥"].includes(emoji)) return sendJson(res, 400, { error: "Réaction invalide." });
          const re = await store.toggleReaction(Number(body.id), user.id, emoji);
          return re ? sendJson(res, 200, { reactions: re }) : sendJson(res, 404, { error: "Message introuvable." });
        }
        case "GET /api/push/key": return sendJson(res, 200, { key: (await push.vapid(store)).pub });
        case "POST /api/push/subscribe": {
          const body = await readJson(req, 8192), sub = body.sub || {}, at = /^\d{2}:\d{2}$/.test(body.at || "") ? body.at : "20:30";
          if (typeof sub.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return sendJson(res, 400, { error: "Abonnement invalide." });
          await store.addSub(user.id, { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } }, at);
          return sendJson(res, 200, { ok: true });
        }
        case "POST /api/push/unsubscribe": { const body = await readJson(req, 8192); if (body.endpoint) await store.removeSub(String(body.endpoint)); return sendJson(res, 200, { ok: true }); }
        case "POST /api/push/test": return sendJson(res, 200, { sent: await push.sendTest(store, user.id, user.name) });
        case "GET /api/steps": return sendJson(res, 200, { steps: await store.getSteps(user.id) });
        case "GET /api/steps/link": {
          const base = `${req.headers["x-forwarded-proto"] || "http"}://${req.headers.host}`;
          return sendJson(res, 200, { url: `${base}/api/steps/push?u=${user.id}&key=${stepsKey(user.id)}&steps=` });
        }
        case "POST /api/analyze-meal": case "POST /api/coach": case "POST /api/chat": case "POST /api/ideas": case "POST /api/weekly": {
          let body;
          try { body = await readJson(req, url.pathname === "/api/analyze-meal" ? 8 * 1024 * 1024 : 64 * 1024); }
          catch (e) { return sendJson(res, 400, { error: e.code === "too_large" ? "La photo est trop lourde." : "Requête invalide." }); }
          const kind = { "/api/analyze-meal": "meal", "/api/coach": "coach", "/api/chat": "chat", "/api/ideas": "ideas", "/api/weekly": "weekly" }[url.pathname];
          const [status, out] = await runAi(kind, body, user.id);
          return sendJson(res, status, out);
        }
      }
      const am = /^\/api\/avatar\/(\d+)$/.exec(url.pathname);
      if (req.method === "GET" && am) {
        const data = await store.getAvatar(Number(am[1]));
        if (!data) { res.writeHead(404, SECURITY); return res.end(); }
        res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=604800", ...SECURITY });
        return res.end(Buffer.from(data.split(",")[1], "base64"));
      }
      return sendJson(res, 404, { error: "Introuvable" });
    }

    if (!user) {
      const mode = url.searchParams.get("mode") === "signup" ? "signup" : "login";
      return send(res, 401, authPage(mode, ""));
    }
    if (url.pathname === "/" || url.pathname === "/index.html") return send(res, 200, INDEX, { "X-App": "1" });
    send(res, 404, "Page introuvable");
  } catch (e) {
    console.error("Erreur :", e);
    if (!res.headersSent) url.pathname.startsWith("/api/") ? sendJson(res, 500, { error: "Erreur du serveur. Réessaie dans un instant." }) : send(res, 500, "Erreur du serveur. Réessaie dans un instant.");
  }
}).listen(PORT, () => console.log("Mon Cap en écoute sur le port " + PORT));

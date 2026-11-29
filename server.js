// Cap Mariage : petit serveur qui protège l'appli par un mot de passe.
// Le mot de passe se règle dans la variable d'environnement APP_PASSWORD (onglet "Environment" sur Render).
// Une fois le bon mot de passe saisi, l'appareil reste connecté pendant 1 an (cookie signé).
// Changer APP_PASSWORD déconnecte tous les appareils.

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const PASSWORD = process.env.APP_PASSWORD || "";
const SECRET = crypto.createHash("sha256").update("cap-mariage:" + PASSWORD + ":" + (process.env.SESSION_SECRET || "")).digest();
const COOKIE = "cm_session";
const MAX_AGE = 365 * 24 * 3600;
const PUB = path.join(__dirname, "public");
const INDEX = fs.readFileSync(path.join(PUB, "index.html"));

// Fichiers sans donnée personnelle, servis sans mot de passe (nécessaires à l'installation sur l'iPhone).
const PUBLIC_FILES = {
  "/manifest.webmanifest": "application/manifest+json",
  "/sw.js": "text/javascript; charset=utf-8",
  "/icon-180.png": "image/png",
  "/icon-192.png": "image/png",
  "/icon-512.png": "image/png",
};
const fileCache = {};
for (const p of Object.keys(PUBLIC_FILES)) fileCache[p] = fs.readFileSync(path.join(PUB, p.slice(1)));

const attempts = new Map();
const blocked = ip => { const a = attempts.get(ip); return a && a.count >= 5 && Date.now() - a.last < 15 * 60 * 1000; };
function fail(ip) {
  const a = attempts.get(ip) || { count: 0, last: 0 };
  if (Date.now() - a.last > 15 * 60 * 1000) a.count = 0;
  a.count++; a.last = Date.now(); attempts.set(ip, a);
}
const sign = v => crypto.createHmac("sha256", SECRET).update(v).digest("base64url");
function makeToken() { const exp = String(Math.floor(Date.now() / 1000) + MAX_AGE); return exp + "." + sign(exp); }
function validToken(t) {
  if (!t) return false;
  const [exp, sig] = t.split(".");
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  const a = Buffer.from(sign(exp)), b = Buffer.from(sig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const sameString = (a, b) => crypto.timingSafeEqual(crypto.createHash("sha256").update(a).digest(), crypto.createHash("sha256").update(b).digest());
function cookies(req) {
  const out = {};
  (req.headers.cookie || "").split(";").forEach(p => { const i = p.indexOf("="); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
const clientIp = req => (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "";

const SECURITY = { "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" };

function loginPage(message) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Cap Mariage">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icon-180.png">
<title>Cap Mariage</title>
<style>
:root{--bg:#F6F5FB;--surface:#fff;--line:#DCD9EC;--fg:#1C1B2E;--muted:#66637F;--accent:#5B4BDB;--on:#fff;--bad:#C2362E}
@media (prefers-color-scheme:dark){:root{--bg:#12111F;--surface:#1B1A2C;--line:#312F49;--fg:#ECEAF8;--muted:#A3A0BE;--accent:#9C90FF;--on:#14112E;--bad:#F08A82;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font-family:-apple-system,"Segoe UI",system-ui,sans-serif;padding:16px}
form{width:min(380px,100%);background:var(--surface);border:1px solid var(--line);border-radius:22px;padding:28px 22px;display:grid;gap:14px;text-align:center}
img{width:72px;height:72px;border-radius:18px;margin:0 auto}
h1{margin:0;font-size:1.6rem}
p{margin:0;color:var(--muted);font-size:.95rem}
input{width:100%;font:inherit;font-size:16px;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:12px;padding:14px;text-align:center}
button{font:inherit;font-weight:600;border:0;border-radius:12px;padding:14px;background:var(--accent);color:var(--on);cursor:pointer}
.err{color:var(--bad);font-size:.92rem}
</style></head><body>
<form method="post" action="/login">
  <img src="/icon-192.png" alt="">
  <h1>Cap Mariage</h1>
  <p>Entre ton mot de passe. Ce téléphone s'en souviendra pendant un an.</p>
  ${message ? `<div class="err">${message}</div>` : ""}
  <input type="password" name="password" aria-label="Mot de passe" placeholder="Mot de passe" autocomplete="current-password" autofocus required>
  <button type="submit">Ouvrir</button>
</form></body></html>`;
}
function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...SECURITY, ...headers });
  res.end(body);
}

http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const ip = clientIp(req);

  if (url.pathname === "/healthz") { res.writeHead(200); return res.end("ok"); }
  if (PUBLIC_FILES[url.pathname]) {
    res.writeHead(200, { "Content-Type": PUBLIC_FILES[url.pathname], "Cache-Control": url.pathname === "/sw.js" ? "no-cache" : "public, max-age=86400", ...SECURITY });
    return res.end(fileCache[url.pathname]);
  }
  if (!PASSWORD) return send(res, 503, loginPage("Le site n'est pas encore configuré : ajoute la variable APP_PASSWORD sur Render."));

  if (url.pathname === "/login" && req.method === "POST") {
    let body = "";
    req.on("data", c => { body += c; if (body.length > 4096) req.destroy(); });
    req.on("end", () => {
      if (blocked(ip)) return send(res, 429, loginPage("Trop d'essais. Réessaie dans 15 minutes."));
      const pw = new URLSearchParams(body).get("password") || "";
      if (!sameString(pw, PASSWORD)) { fail(ip); return send(res, 401, loginPage("Mot de passe incorrect.")); }
      attempts.delete(ip);
      const secure = (req.headers["x-forwarded-proto"] || "") === "https" ? "; Secure" : "";
      send(res, 303, "", { Location: "/", "Set-Cookie": `${COOKIE}=${makeToken()}; Max-Age=${MAX_AGE}; Path=/; HttpOnly; SameSite=Lax${secure}` });
    });
    return;
  }
  if (url.pathname === "/logout") {
    return send(res, 303, "", { Location: "/", "Set-Cookie": `${COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`, "Clear-Site-Data": '"cache"' });
  }
  if (!validToken(cookies(req)[COOKIE])) return send(res, 401, loginPage(""));
  if (url.pathname === "/" || url.pathname === "/index.html") return send(res, 200, INDEX, { "X-App": "1" });
  send(res, 404, "Page introuvable");
}).listen(PORT, () => console.log("Cap Mariage en écoute sur le port " + PORT));

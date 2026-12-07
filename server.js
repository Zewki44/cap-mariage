// Cap Mariage : petit serveur qui protège l'appli par un mot de passe.
// Le mot de passe se règle dans la variable d'environnement APP_PASSWORD (onglet "Environment" sur Render).
// Une fois le bon mot de passe saisi, l'appareil reste connecté pendant 1 an (cookie signé).
// Changer APP_PASSWORD déconnecte tous les appareils.

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const Anthropic = require("@anthropic-ai/sdk");

const PORT = process.env.PORT || 3000;
// Clé de l'API Claude : variable ANTHROPIC_API_KEY sur Render. Sans elle, l'appli marche mais sans IA.
const ai = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
const MODEL = "claude-opus-5-5";
const DAILY_AI_LIMIT = Number(process.env.AI_DAILY_LIMIT || 120); // garde-fou sur le coût
let aiDay = "", aiCount = 0;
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
/* ---------- IA (Claude) ---------- */
const MEAL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["is_food", "name", "kcal", "items", "confidence", "note"],
  properties: {
    is_food: { type: "boolean" },
    name: { type: "string" },
    kcal: { type: "integer" },
    items: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["name", "kcal"], properties: { name: { type: "string" }, kcal: { type: "integer" } } },
    },
    confidence: { type: "string", enum: ["faible", "moyenne", "bonne"] },
    note: { type: "string" },
  },
};
const COACH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "message", "tip", "improve", "tone"],
  properties: {
    title: { type: "string" },
    message: { type: "string" },
    tip: { type: "string" },
    improve: { type: "string" },
    tone: { type: "string", enum: ["bravo", "conseil", "attention"] },
  },
};

const MEAL_PROMPT = `Tu es nutritionniste. Estime les calories du repas visible sur la photo.
- Identifie chaque aliment et estime sa portion d'après ce que tu vois (taille de l'assiette, des couverts, de l'emballage).
- Donne un total réaliste en kcal pour ce qui est dans l'assiette, pas pour une portion « type ».
- "name" : un nom court et naturel du plat, en français (ex. « Poulet, riz et haricots verts »).
- "items" : le détail par aliment, en français, avec les kcal de chacun ; la somme doit faire "kcal".
- "confidence" : "bonne" si les aliments et portions sont clairs, "faible" si la photo est floue, partielle ou ambiguë (sauces, fritures, quantités cachées).
- "note" : une phrase courte, utile pour corriger l'estimation (ex. « La sauce peut ajouter 100 à 150 kcal. »). Pas de morale.
- Si la photo ne montre pas de nourriture, mets is_food à false, kcal à 0, items vide et explique dans note.`;

const COACH_PROMPT = `Tu es le coach bienveillant d'une personne qui veut perdre du poids avant son mariage.
On te donne les données de sa journée et de sa progression. Fais-lui un point à l'ouverture de l'appli, en français, en la tutoyant, en trois parties :
1. "message" : ce qu'elle devrait faire maintenant ou pour la suite de la journée (le plus important).
2. "tip" : une astuce pratique et concrète liée à sa situation (repas, faim, sommeil, eau, sport, organisation) ; varie les astuces d'une fois à l'autre, évite les banalités.
3. "improve" : le point principal à améliorer, tiré des tendances des 7 derniers jours (régularité des pesées, repas non notés, eau, sport, déficit trop faible ou trop fort, boissons sucrées ou alcool…). Si tout va bien, dis ce qui marche et comment le consolider.
Chaque partie fait 1 à 2 phrases, 220 caractères au maximum.
- Base-toi sur les données : heure qu'il est, calories déjà mangées vs objectif, repas notés ou non, sport et pas, tendance du poids, avance ou retard sur l'objectif, jours restants.
- Utilise le bilan calorique (mangé et bu moins dépensé) : dis clairement si la personne est en déficit ou en surplus et de combien, et ce que ça implique pour la suite de la journée (marge restante pour le dîner, ou activité pour compenser un surplus). La dépense est prévue pour la journée entière : le matin, le déficit affiché est normalement grand puisque les repas ne sont pas encore pris, ne le présente pas comme un exploit.
- Compare la moyenne des 7 derniers jours au rythme nécessaire pour l'objectif. Un déficit au-delà de 1000 kcal par jour de façon répétée est trop agressif : dis-le avec douceur.
- Sois concret et actionnable maintenant (ex. une idée de dîner qui tient dans les calories restantes, une marche de 20 minutes si peu de pas, boire de l'eau, se peser demain matin).
- Si tout va bien, félicite brièvement et donne un petit conseil pour garder le cap.
- Pas de culpabilisation, pas de régime extrême : ne propose jamais de manger moins de 1200 kcal sur la journée ni de sauter des repas.
- "title" : 2 à 6 mots, qui résume le point du moment.
- "tone" : "bravo" si c'est surtout une félicitation, "attention" si quelque chose demande vraiment de l'attention (gros dépassement, retard important), sinon "conseil".`;

function aiAllowed() {
  const d = new Date().toISOString().slice(0, 10);
  if (d !== aiDay) { aiDay = d; aiCount = 0; }
  if (aiCount >= DAILY_AI_LIMIT) return false;
  aiCount++;
  return true;
}

const CHAT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["reply", "changes"],
  properties: {
    reply: { type: "string" },
    changes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["field", "value", "label"],
        properties: {
          field: { type: "string", enum: ["kcalGoal", "goalWeight", "weddingDate", "activity", "height", "age", "sex", "note"] },
          value: { type: "string" },
          label: { type: "string" },
        },
      },
    },
  },
};

const CHAT_PROMPT = `Tu es le coach personnel, bienveillant et compétent, d'une personne qui veut perdre du poids avant son mariage. Tu discutes avec elle dans son appli, en français, en la tutoyant.
Tu connais ses données (profil, journée en cours, 7 derniers jours, bilan calorique, ce qu'elle t'a déjà confié) : elles sont fournies plus bas. Utilise-les pour des réponses personnalisées et concrètes.

Style :
- Réponses courtes et claires (en général 2 à 6 phrases), des mots simples : la personne n'y connaît pas grand-chose en nutrition. Explique les termes techniques quand tu les utilises.
- Des listes courtes seulement quand c'est vraiment utile (idées de repas, étapes). Pas de titres.
- Bienveillant, jamais culpabilisant. Pas de régime extrême : jamais sous 1200 kcal/jour (1500 pour un homme), pas de jeûne prolongé, pas de produits miracles. Pour un problème de santé (douleur, malaise, trouble alimentaire, médicament, grossesse), conseille d'en parler à un médecin.

Adapter le profil :
- Quand la personne te donne une info qui devrait changer son profil, propose le changement dans "changes" (la personne devra le valider d'un bouton ; ne dis pas que c'est déjà fait, dis que tu le proposes).
- Champs possibles :
  • kcalGoal : budget calories par jour (entier, ex. "1900"). Propose-le si elle a trop faim, stagne, perd trop vite, ou le demande. Reste raisonnable : ajuste par paliers de 100 à 200 kcal.
  • goalWeight : poids visé en kg (ex. "74.5").
  • weddingDate : date du mariage, format AAAA-MM-JJ.
  • activity : niveau d'activité quotidienne, exactement une de ces valeurs : "1.2" (sédentaire), "1.375" (légèrement actif), "1.55" (actif), "1.725" (très actif).
  • height (cm, entier), age (entier), sex ("h" ou "f").
  • note : une info durable à retenir pour la suite (goûts, allergies, horaires, contraintes, sport pratiqué, motivations…), en une phrase courte à la 3e personne (ex. "N'aime pas le poisson", "Travaille de nuit 3 fois par semaine").
- "label" : une phrase courte qui décrit le changement pour le bouton (ex. "Budget : 1850 → 1950 kcal/jour", "Retenir : n'aime pas le poisson").
- Ne propose pas de changement si rien de nouveau n'a été dit. Ne redemande pas une info déjà présente dans les données.
- "changes" est une liste vide quand il n'y a rien à changer.`;

const IDEAS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["ideas"],
  properties: {
    ideas: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "kcal", "why", "ingredients", "minutes"],
        properties: {
          name: { type: "string" },
          kcal: { type: "integer" },
          why: { type: "string" },
          ingredients: { type: "array", items: { type: "string" } },
          minutes: { type: "integer" },
        },
      },
    },
  },
};

const IDEAS_PROMPT = `Tu es un coach en nutrition, pratique et gourmand. Propose exactement 3 idées pour le repas demandé, en français, pour une personne qui veut perdre du poids avant son mariage.
- Chaque idée doit tenir dans le nombre de calories visé pour ce repas (fourni), sans trop le dépasser ni être ridiculement petite. Varie les styles (une très rapide, une plus gourmande, une originale).
- Respecte absolument ses goûts, allergies et contraintes ("ce_que_tu_sais_de_moi") et sa demande éventuelle (ex. « rapide », « végétarien », « avec ce que j'ai : … »).
- Tiens compte de ce qu'elle a déjà mangé aujourd'hui pour équilibrer (ex. plus de légumes ou de protéines si la journée en a manqué).
- Des plats simples, avec des ingrédients de supermarché français, des portions réalistes en grammes.
- "name" : nom court et appétissant. "kcal" : estimation réaliste du total. "why" : une phrase sur pourquoi c'est un bon choix maintenant (rassasiant, protéines, léger…). "ingredients" : 3 à 7 éléments avec quantités (ex. "120 g de blanc de poulet"). "minutes" : temps de préparation.`;

async function askClaude(content, system, schema, history) {
  const params = {
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: "high", format: { type: "json_schema", schema } },
    system,
    messages: history || [{ role: "user", content }],
  };
  let response;
  try {
    // Repli automatique sur un autre modèle si celui-ci décline la demande.
    response = await ai.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
  } catch (e) {
    if (!(e instanceof Anthropic.BadRequestError)) throw e;
    console.error("IA : repli refusé, nouvel essai sans repli :", e.message);
    response = await ai.messages.create(params);
  }
  if (response.stop_reason === "refusal") throw Object.assign(new Error("refus"), { code: "refusal" });
  if (response.stop_reason === "max_tokens") throw Object.assign(new Error("réponse coupée"), { code: "truncated" });
  const text = response.content.filter(b => b.type === "text").map(b => b.text).join("");
  return JSON.parse(text);
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > limit) { reject(Object.assign(new Error("trop gros"), { code: "too_large" })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(Object.assign(new Error("json"), { code: "bad_json" })); } });
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY });
  res.end(JSON.stringify(obj));
}

async function handleAi(req, res, kind) {
  if (!ai) return sendJson(res, 503, { error: "L'IA n'est pas encore branchée : ajoute la clé ANTHROPIC_API_KEY sur Render." });
  let body;
  try { body = await readJson(req, kind === "meal" ? 8 * 1024 * 1024 : 64 * 1024); }
  catch (e) { return sendJson(res, 400, { error: e.code === "too_large" ? "La photo est trop lourde." : "Requête invalide." }); }
  if (!aiAllowed()) return sendJson(res, 429, { error: "Limite d'analyses IA atteinte pour aujourd'hui. Réessaie demain." });
  try {
    if (kind === "meal" && typeof body.text === "string") {
      const text = body.text.trim().slice(0, 600);
      if (text.length < 2) return sendJson(res, 400, { error: "Décris ce que tu as mangé." });
      const result = await askClaude([{ type: "text", text: `Repas décrit par l'utilisateur (pas de photo) : « ${text} »` }],
        MEAL_PROMPT + `\n\nIci il n'y a pas de photo : estime d'après la description. Sans quantité précisée, prends une portion normale pour un adulte (au restaurant : une portion de restaurant). Mets "confidence" à "moyenne" par défaut, "bonne" seulement si les quantités sont données, "faible" si c'est très vague. Dans "note", indique comment ajuster si la portion était plus petite ou plus grande. Si le texte ne décrit pas de nourriture ni de boisson, mets is_food à false.`,
        MEAL_SCHEMA);
      return sendJson(res, 200, result);
    }
    if (kind === "meal") {
      const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ""));
      if (!m) return sendJson(res, 400, { error: "Photo illisible." });
      const hint = String(body.hint || "").slice(0, 200);
      const result = await askClaude([
        { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } },
        { type: "text", text: hint ? `Précision de l'utilisateur : ${hint}` : "Estime les calories de ce repas." },
      ], MEAL_PROMPT, MEAL_SCHEMA);
      return sendJson(res, 200, result);
    }
    if (kind === "ideas") {
      const req_ = {
        repas: String(body.meal || "").slice(0, 40),
        calories_visees_pour_ce_repas: Math.max(80, Math.min(2000, Math.round(Number(body.kcal) || 500))),
        demande: String(body.wish || "").slice(0, 300),
      };
      const data = JSON.stringify({ demande_du_repas: req_, donnees: body.summary || {} }).slice(0, 16000);
      const result = await askClaude([{ type: "text", text: data }], IDEAS_PROMPT, IDEAS_SCHEMA);
      return sendJson(res, 200, result);
    }
    if (kind === "chat") {
      const hist = (Array.isArray(body.history) ? body.history : []).slice(-16)
        .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim())
        .map(m => ({ role: m.role, content: m.text.slice(0, 2000) }));
      while (hist.length && hist[0].role !== "user") hist.shift();
      if (!hist.length || hist[hist.length - 1].role !== "user") return sendJson(res, 400, { error: "Message vide." });
      const data = JSON.stringify(body.summary || {}).slice(0, 16000);
      const result = await askClaude(null, `${CHAT_PROMPT}\n\nDonnées actuelles de la personne (JSON) :\n${data}`, CHAT_SCHEMA, hist);
      return sendJson(res, 200, result);
    }
    const summary = JSON.stringify(body.summary || {}).slice(0, 12000);
    const result = await askClaude([{ type: "text", text: `Données (JSON) :\n${summary}` }], COACH_PROMPT, COACH_SCHEMA);
    return sendJson(res, 200, result);
  } catch (e) {
    console.error("IA :", e && (e.status || e.code), e && e.message);
    if (e instanceof Anthropic.AuthenticationError) return sendJson(res, 502, { error: "La clé ANTHROPIC_API_KEY est refusée. Vérifie-la sur Render." });
    if (e instanceof Anthropic.RateLimitError) return sendJson(res, 503, { error: "L'IA est très demandée. Réessaie dans un instant." });
    if (e && e.code === "refusal") return sendJson(res, 422, { error: "L'IA n'a pas pu analyser cette photo." });
    return sendJson(res, 502, { error: "L'IA n'a pas répondu. Réessaie dans un instant." });
  }
}

/* ---------- Pas envoyés par le Raccourci Apple (app Santé) ---------- */
// Clé secrète propre à l'installation, dérivée du mot de passe : elle change si APP_PASSWORD change.
const STEPS_KEY = crypto.createHmac("sha256", SECRET).update("steps-sync").digest("base64url").slice(0, 24);
const stepsStore = {}; // { "AAAA-MM-JJ": { steps, at } } — en mémoire (perdu si le serveur s'endort ; le raccourci renvoie à chaque passage)
const parisDate = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
function parseSteps(v) {
  const s = String(v || "").replace(/[\s  ]/g, "").replace(",", ".");
  const n = Math.round(parseFloat(s));
  return Number.isFinite(n) && n >= 0 && n < 200000 ? n : null;
}
function handleStepsPush(url, res) {
  const key = url.searchParams.get("key") || "";
  if (!sameString(key, STEPS_KEY)) return sendJson(res, 403, { error: "Clé invalide : recopie l'adresse depuis les Réglages de l'appli." });
  const n = parseSteps(url.searchParams.get("steps"));
  if (n == null) return sendJson(res, 400, { error: "Nombre de pas illisible." });
  let date = url.searchParams.get("date") || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = parisDate();
  stepsStore[date] = { steps: n, at: Date.now() };
  for (const d of Object.keys(stepsStore).sort().slice(0, -14)) delete stepsStore[d];
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY });
  return res.end(`OK : ${n} pas enregistrés pour le ${date}`);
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
  if (url.pathname === "/api/steps/push" && (req.method === "GET" || req.method === "POST")) return handleStepsPush(url, res);
  const authed = validToken(cookies(req)[COOKIE]);
  if (url.pathname.startsWith("/api/")) {
    if (!authed) return sendJson(res, 401, { error: "Session expirée : rouvre l'appli et entre ton mot de passe." });
    if (req.method === "GET" && url.pathname === "/api/status") return sendJson(res, 200, { ai: !!ai });
    if (req.method === "GET" && url.pathname === "/api/steps") return sendJson(res, 200, { steps: stepsStore });
    if (req.method === "GET" && url.pathname === "/api/steps/link") {
      const base = `${req.headers["x-forwarded-proto"] || "http"}://${req.headers.host}`;
      return sendJson(res, 200, { url: `${base}/api/steps/push?key=${STEPS_KEY}&steps=` });
    }
    if (req.method === "POST" && url.pathname === "/api/analyze-meal") return void handleAi(req, res, "meal");
    if (req.method === "POST" && url.pathname === "/api/coach") return void handleAi(req, res, "coach");
    if (req.method === "POST" && url.pathname === "/api/chat") return void handleAi(req, res, "chat");
    if (req.method === "POST" && url.pathname === "/api/ideas") return void handleAi(req, res, "ideas");
    return sendJson(res, 404, { error: "Introuvable" });
  }
  if (!authed) return send(res, 401, loginPage(""));
  if (url.pathname === "/" || url.pathname === "/index.html") return send(res, 200, INDEX, { "X-App": "1" });
  send(res, 404, "Page introuvable");
}).listen(PORT, () => console.log("Cap Mariage en écoute sur le port " + PORT));

// Rappels du soir (notifications Web Push) pour « Mon Cap ».
// Les clés d'envoi (VAPID) sont créées une fois puis gardées dans la base : rien à configurer.
// Un réveil externe (GitHub Actions) appelle /cron/remind toutes les 30 minutes ; chaque personne
// reçoit au plus un rappel par jour, à partir de l'heure qu'elle a choisie, et seulement si sa journée n'est pas notée.
const webpush = require("web-push");

let keysPromise = null;
function vapid(store) {
  if (!keysPromise) keysPromise = (async () => {
    let pub = process.env.VAPID_PUBLIC_KEY || await store.getSetting("vapid_public");
    let priv = process.env.VAPID_PRIVATE_KEY || await store.getSetting("vapid_private");
    if (!pub || !priv) {
      const k = webpush.generateVAPIDKeys(); pub = k.publicKey; priv = k.privateKey;
      await store.setSetting("vapid_public", pub); await store.setSetting("vapid_private", priv);
    }
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:rappels@mon-cap.app", pub, priv);
    return { pub, priv };
  })().catch(e => { keysPromise = null; throw e; });
  return keysPromise;
}

const parisNow = () => {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  const p = Object.fromEntries(f.formatToParts(new Date()).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, min: (Number(p.hour) % 24) * 60 + Number(p.minute) };
};
const toMin = s => { const [h, m] = String(s || "20:30").split(":").map(Number); return (h || 0) * 60 + (m || 0); };

// Texte du rappel selon ce qui manque aujourd'hui (null = journée déjà notée, pas de rappel).
function reminderFor(data, day, name) {
  if (!data || !data.profile) return null;
  const meals = (data.meals || []).filter(m => m.date === day && m.slot !== "boisson").length;
  const steps = data.steps && data.steps[day];
  const first = String(name || "").split(" ")[0];
  if (meals >= 2 && steps) return null;
  const missing = [meals === 0 ? "tes repas" : meals < 2 ? "tes autres repas" : null, steps ? null : "tes pas"].filter(Boolean);
  return {
    title: first ? `${first}, petit rappel 📝` : "Petit rappel 📝",
    body: `Tu n'as pas encore noté ${missing.join(" ni ")} aujourd'hui. 1 minute suffit pour garder ton bilan juste 💪`,
    tag: "rappel-" + day,
  };
}

async function send(store, s, payload) {
  try { await webpush.sendNotification(s.sub, JSON.stringify(payload), { TTL: 3 * 3600 }); return true; }
  catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) await store.removeSub(s.endpoint); // abonnement expiré
    else console.error("Rappel non envoyé :", e.statusCode || e.message);
    return false;
  }
}

async function runReminders(store) {
  await vapid(store);
  const { day, min } = parisNow();
  let sent = 0, skipped = 0;
  for (const s of await store.allSubs()) {
    const at = toMin(s.at);
    if (s.lastDay === day || min < at || min > at + 150) { skipped++; continue; } // fenêtre : de l'heure choisie à +2 h 30
    const user = await store.getUser(s.userId), d = await store.getData(s.userId);
    const msg = reminderFor(d && d.data, day, user && user.name);
    await store.markSent(s.endpoint, day);
    if (msg && await send(store, s, msg)) sent++; else skipped++;
  }
  return { day, sent, skipped };
}

// Lundi matin : « Ton bilan de la semaine est prêt » (une fois par jour au plus, seulement le lundi).
async function runWeekly(store) {
  await vapid(store);
  const { day } = parisNow();
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Paris", weekday: "short" }).format(new Date());
  if (weekday !== "Mon") return { day, sent: 0, note: "pas lundi" };
  if (await store.getSetting("weekly_sent") === day) return { day, sent: 0, note: "déjà envoyé" };
  await store.setSetting("weekly_sent", day);
  let sent = 0;
  for (const s of await store.allSubs()) {
    const user = await store.getUser(s.userId), first = user ? String(user.name).split(" ")[0] : "";
    if (await send(store, s, { title: "📅 Ton bilan de la semaine", body: `${first ? first + ", ton" : "Ton"} bilan est prêt : ce qui a marché, et l'objectif de la semaine. Et les nouveaux défis famille sont lancés 🏆`, tag: "bilan-" + day })) sent++;
  }
  return { day, sent };
}

async function sendTest(store, uid, name) {
  await vapid(store);
  let n = 0;
  for (const s of await store.subsFor(uid)) if (await send(store, s, { title: "Mon Cap", body: `C'est bon${name ? " " + String(name).split(" ")[0] : ""}, les rappels marchent ! 🎉`, tag: "test" })) n++;
  return n;
}

module.exports = { vapid, runReminders, runWeekly, sendTest, reminderFor };

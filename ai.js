// IA de « Mon Cap » : analyse des repas, point du jour, chat avec le coach, idées de repas (Claude).
const Anthropic = require("@anthropic-ai/sdk");

// Clé de l'API Claude : variable ANTHROPIC_API_KEY sur Render. Sans elle, l'appli marche mais sans IA.
const ai = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;
const MODEL = "claude-opus-5-5";
// Garde-fous sur le coût : par personne et pour toute la famille, par jour.
const PER_USER_LIMIT = Number(process.env.AI_USER_DAILY_LIMIT || 40);
const GLOBAL_LIMIT = Number(process.env.AI_DAILY_LIMIT || 400);
let day = "", total = 0; const perUser = new Map();

function aiAllowed(uid) {
  const d = new Date().toISOString().slice(0, 10);
  if (d !== day) { day = d; total = 0; perUser.clear(); }
  const n = perUser.get(uid) || 0;
  if (n >= PER_USER_LIMIT || total >= GLOBAL_LIMIT) return false;
  perUser.set(uid, n + 1); total++;
  return true;
}

const PERSON = `une personne qui suit un objectif de forme avant une date importante. Son objectif est dans les données ("objectif" : type "perdre" du poids, "garder" son poids, ou "prendre" du poids/du muscle ; l'événement et sa date). Adapte tout ce que tu dis à CET objectif : pour "garder", vise l'équilibre (ni déficit ni surplus marqué) ; pour "prendre", un léger surplus avec assez de protéines et de la musculation ; pour "perdre", un déficit raisonnable`;

const MEAL_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["is_food", "name", "kcal", "items", "confidence", "note"],
  properties: {
    is_food: { type: "boolean" }, name: { type: "string" }, kcal: { type: "integer" },
    items: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "kcal"], properties: { name: { type: "string" }, kcal: { type: "integer" } } } },
    confidence: { type: "string", enum: ["faible", "moyenne", "bonne"] }, note: { type: "string" },
  },
};
const COACH_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["title", "message", "tip", "improve", "tone"],
  properties: { title: { type: "string" }, message: { type: "string" }, tip: { type: "string" }, improve: { type: "string" }, tone: { type: "string", enum: ["bravo", "conseil", "attention"] } },
};
const CHAT_SCHEMA = {
  type: "object", additionalProperties: false, required: ["reply", "changes"],
  properties: {
    reply: { type: "string" },
    changes: { type: "array", items: { type: "object", additionalProperties: false, required: ["field", "value", "label"], properties: {
      field: { type: "string", enum: ["kcalGoal", "goalWeight", "weddingDate", "eventName", "goalType", "activity", "height", "age", "sex", "note"] },
      value: { type: "string" }, label: { type: "string" } } } },
  },
};
const WEEK_SCHEMA = {
  type: "object", additionalProperties: false, required: ["title", "wins", "focus", "goal"],
  properties: { title: { type: "string" }, wins: { type: "array", items: { type: "string" } }, focus: { type: "string" }, goal: { type: "string" } },
};
const WEEK_PROMPT = `Tu es le coach bienveillant d'${PERSON}. On est en début de semaine : fais-lui le bilan de la semaine passée, en français, en la tutoyant, à partir des données (pesées, repas, calories, sport, pas, eau, défis famille, progression vers l'objectif).
- "title" : 3 à 7 mots qui résument la semaine (ex. « Belle semaine régulière ! »).
- "wins" : 2 ou 3 réussites concrètes, avec des chiffres quand c'est possible (ex. « 5 jours sur 7 sous ton budget »). Si la semaine a été difficile, trouve quand même du positif, sans mentir.
- "focus" : le point principal à travailler cette semaine, expliqué simplement en 1 à 2 phrases.
- "goal" : UN mini-objectif concret et mesurable pour la semaine qui commence (ex. « Noter ton dîner tous les soirs », « 3 marches de 30 minutes »).
Chaque élément fait 160 caractères au maximum. Bienveillant, jamais culpabilisant. Ne donne jamais le poids d'autres personnes.`;

const IDEAS_SCHEMA = {
  type: "object", additionalProperties: false, required: ["ideas"],
  properties: { ideas: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "kcal", "why", "ingredients", "minutes"], properties: {
    name: { type: "string" }, kcal: { type: "integer" }, why: { type: "string" }, ingredients: { type: "array", items: { type: "string" } }, minutes: { type: "integer" } } } } },
};

const MEAL_PROMPT = `Tu es nutritionniste. Estime les calories du repas visible sur la photo.
- Identifie chaque aliment et estime sa portion d'après ce que tu vois (taille de l'assiette, des couverts, de l'emballage).
- Donne un total réaliste en kcal pour ce qui est dans l'assiette, pas pour une portion « type ».
- "name" : un nom court et naturel du plat, en français (ex. « Poulet, riz et haricots verts »).
- "items" : le détail par aliment, en français, avec les kcal de chacun ; la somme doit faire "kcal".
- "confidence" : "bonne" si les aliments et portions sont clairs, "faible" si la photo est floue, partielle ou ambiguë (sauces, fritures, quantités cachées).
- "note" : une phrase courte, utile pour corriger l'estimation (ex. « La sauce peut ajouter 100 à 150 kcal. »). Pas de morale.
- Si la photo ne montre pas de nourriture, mets is_food à false, kcal à 0, items vide et explique dans note.`;
const MEAL_TEXT_EXTRA = `\n\nIci il n'y a pas de photo : estime d'après la description. Sans quantité précisée, prends une portion normale pour un adulte (au restaurant : une portion de restaurant). Mets "confidence" à "moyenne" par défaut, "bonne" seulement si les quantités sont données, "faible" si c'est très vague. Dans "note", indique comment ajuster si la portion était plus petite ou plus grande. Si le texte ne décrit pas de nourriture ni de boisson, mets is_food à false.`;

const COACH_PROMPT = `Tu es le coach bienveillant d'${PERSON}.
On te donne les données de sa journée et de sa progression. Fais-lui un point à l'ouverture de l'appli, en français, en la tutoyant, en trois parties :
1. "message" : ce qu'elle devrait faire maintenant ou pour la suite de la journée (le plus important).
2. "tip" : une astuce pratique et concrète liée à sa situation (repas, faim, sommeil, eau, sport, organisation) ; varie les astuces d'une fois à l'autre, évite les banalités.
3. "improve" : le point principal à améliorer, tiré des tendances des 7 derniers jours (régularité des pesées, repas non notés, eau, sport, bilan calorique mal adapté à l'objectif, boissons sucrées ou alcool…). Si tout va bien, dis ce qui marche et comment le consolider.
Chaque partie fait 1 à 2 phrases, 220 caractères au maximum.
- Base-toi sur les données : heure qu'il est, calories déjà mangées vs budget, repas notés ou non, sport et pas, tendance du poids, avance ou retard sur l'objectif, jours restants.
- Utilise le bilan calorique (mangé et bu moins dépensé) et dis ce que ça implique pour la suite de la journée selon l'objectif. La dépense est prévue pour la journée entière : le matin, le déficit affiché est normalement grand puisque les repas ne sont pas encore pris, ne le présente pas comme un exploit.
- Compare la moyenne des 7 derniers jours au rythme nécessaire. Un déficit au-delà de 1000 kcal par jour de façon répétée est trop agressif ; une prise de plus de 0,5 kg par semaine, c'est surtout du gras : dis-le avec douceur.
- Sois concret et actionnable maintenant (ex. une idée de dîner adaptée au budget restant, une marche de 20 minutes si peu de pas, boire de l'eau, se peser demain matin).
- Pas de culpabilisation, pas de régime extrême : ne propose jamais de manger moins de 1200 kcal sur la journée ni de sauter des repas.
- "title" : 2 à 6 mots, qui résume le point du moment.
- "tone" : "bravo" si c'est surtout une félicitation, "attention" si quelque chose demande vraiment de l'attention, sinon "conseil".`;

const CHAT_PROMPT = `Tu es le coach personnel, bienveillant et compétent, d'${PERSON}. Tu discutes avec elle dans son appli « Mon Cap », en français, en la tutoyant.
Tu connais ses données (profil, objectif, journée en cours, 7 derniers jours, bilan calorique, ce qu'elle t'a déjà confié) : elles sont fournies plus bas. Utilise-les pour des réponses personnalisées et concrètes.

Style :
- Réponses courtes et claires (en général 2 à 6 phrases), des mots simples : la personne n'y connaît pas grand-chose en nutrition. Explique les termes techniques quand tu les utilises.
- Des listes courtes seulement quand c'est vraiment utile (idées de repas, étapes). Pas de titres.
- Bienveillant, jamais culpabilisant. Pas de régime extrême : jamais sous 1200 kcal/jour (1500 pour un homme), pas de jeûne prolongé, pas de produits miracles. Pour un problème de santé (douleur, malaise, trouble alimentaire, médicament, grossesse), conseille d'en parler à un médecin.

Adapter le profil :
- Quand la personne te donne une info qui devrait changer son profil, propose le changement dans "changes" (elle devra le valider d'un bouton ; ne dis pas que c'est déjà fait, dis que tu le proposes).
- Champs possibles :
  • kcalGoal : budget calories par jour (entier, ex. "1900"). Ajuste par paliers de 100 à 200 kcal.
  • goalWeight : poids visé en kg (ex. "74.5").
  • goalType : "lose" (perdre du poids), "keep" (garder son poids) ou "gain" (prendre du poids / du muscle).
  • eventName : le nom de l'événement visé (ex. "le mariage de Léa", "les vacances").
  • weddingDate : la date de l'objectif, format AAAA-MM-JJ.
  • activity : niveau d'activité quotidienne, exactement une de ces valeurs : "1.2" (sédentaire), "1.375" (légèrement actif), "1.55" (actif), "1.725" (très actif).
  • height (cm, entier), age (entier), sex ("h" ou "f").
  • note : une info durable à retenir (goûts, allergies, horaires, contraintes, sport pratiqué, motivations…), en une phrase courte à la 3e personne (ex. "N'aime pas le poisson").
- "label" : une phrase courte qui décrit le changement pour le bouton (ex. "Budget : 1850 → 1950 kcal/jour", "Retenir : n'aime pas le poisson").
- Ne propose pas de changement si rien de nouveau n'a été dit. Ne redemande pas une info déjà présente dans les données.
- "changes" est une liste vide quand il n'y a rien à changer.`;

const IDEAS_PROMPT = `Tu es un coach en nutrition, pratique et gourmand. Propose exactement 3 idées pour le repas demandé, en français, pour ${PERSON}.
- Chaque idée doit tenir dans le nombre de calories visé pour ce repas (fourni), sans trop le dépasser ni être ridiculement petite. Varie les styles (une très rapide, une plus gourmande, une originale).
- Respecte absolument ses goûts, allergies et contraintes ("ce_que_tu_sais_de_moi") et sa demande éventuelle (ex. « rapide », « végétarien », « avec ce que j'ai : … »).
- Tiens compte de ce qu'elle a déjà mangé aujourd'hui pour équilibrer (ex. plus de légumes ou de protéines si la journée en a manqué).
- Des plats simples, avec des ingrédients de supermarché français, des portions réalistes en grammes.
- "name" : nom court et appétissant. "kcal" : estimation réaliste du total. "why" : une phrase sur pourquoi c'est un bon choix maintenant. "ingredients" : 3 à 7 éléments avec quantités (ex. "120 g de blanc de poulet"). "minutes" : temps de préparation.`;

async function askClaude(content, system, schema, history) {
  const params = {
    model: MODEL, max_tokens: 16000,
    output_config: { effort: "high", format: { type: "json_schema", schema } },
    system, messages: history || [{ role: "user", content }],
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
  return JSON.parse(response.content.filter(b => b.type === "text").map(b => b.text).join(""));
}

// kind : meal | ideas | chat | coach. Retourne [status, objet JSON].
async function runAi(kind, body, uid) {
  if (!ai) return [503, { error: "L'IA n'est pas encore branchée : ajoute la clé ANTHROPIC_API_KEY sur Render." }];
  if (!aiAllowed(uid)) return [429, { error: "Tu as atteint ta limite d'IA pour aujourd'hui (elle se remet à zéro demain)." }];
  try {
    if (kind === "meal" && typeof body.text === "string") {
      const text = body.text.trim().slice(0, 600);
      if (text.length < 2) return [400, { error: "Décris ce que tu as mangé." }];
      return [200, await askClaude([{ type: "text", text: `Repas décrit par l'utilisateur (pas de photo) : « ${text} »` }], MEAL_PROMPT + MEAL_TEXT_EXTRA, MEAL_SCHEMA)];
    }
    if (kind === "meal") {
      const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ""));
      if (!m) return [400, { error: "Photo illisible." }];
      const hint = String(body.hint || "").slice(0, 200);
      return [200, await askClaude([
        { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } },
        { type: "text", text: hint ? `Précision de l'utilisateur : ${hint}` : "Estime les calories de ce repas." },
      ], MEAL_PROMPT, MEAL_SCHEMA)];
    }
    if (kind === "ideas") {
      const req = { repas: String(body.meal || "").slice(0, 40), calories_visees_pour_ce_repas: Math.max(80, Math.min(2000, Math.round(Number(body.kcal) || 500))), demande: String(body.wish || "").slice(0, 300) };
      const data = JSON.stringify({ demande_du_repas: req, donnees: body.summary || {} }).slice(0, 16000);
      return [200, await askClaude([{ type: "text", text: data }], IDEAS_PROMPT, IDEAS_SCHEMA)];
    }
    if (kind === "weekly") {
      const data = JSON.stringify(body.summary || {}).slice(0, 16000);
      return [200, await askClaude([{ type: "text", text: `Données (JSON) :\n${data}` }], WEEK_PROMPT, WEEK_SCHEMA)];
    }
    if (kind === "chat") {
      const hist = (Array.isArray(body.history) ? body.history : []).slice(-16)
        .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim())
        .map(m => ({ role: m.role, content: m.text.slice(0, 2000) }));
      while (hist.length && hist[0].role !== "user") hist.shift();
      if (!hist.length || hist[hist.length - 1].role !== "user") return [400, { error: "Message vide." }];
      const data = JSON.stringify(body.summary || {}).slice(0, 16000);
      return [200, await askClaude(null, `${CHAT_PROMPT}\n\nDonnées actuelles de la personne (JSON) :\n${data}`, CHAT_SCHEMA, hist)];
    }
    const summary = JSON.stringify(body.summary || {}).slice(0, 12000);
    return [200, await askClaude([{ type: "text", text: `Données (JSON) :\n${summary}` }], COACH_PROMPT, COACH_SCHEMA)];
  } catch (e) {
    console.error("IA :", e && (e.status || e.code), e && e.message);
    if (e instanceof Anthropic.AuthenticationError) return [502, { error: "La clé ANTHROPIC_API_KEY est refusée. Vérifie-la sur Render." }];
    if (e instanceof Anthropic.RateLimitError) return [503, { error: "L'IA est très demandée. Réessaie dans un instant." }];
    if (e && e.code === "refusal") return [422, { error: "L'IA n'a pas pu analyser ça." }];
    return [502, { error: "L'IA n'a pas répondu. Réessaie dans un instant." }];
  }
}

module.exports = { runAi, aiEnabled: () => !!ai };

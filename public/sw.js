// Mon Cap : garde l'appli en cache pour qu'elle s'ouvre tout de suite, même hors connexion
// ou pendant que le serveur gratuit de Render se réveille, et affiche les rappels (notifications).
const CACHE = "mon-cap-v1";
const ASSETS = ["/manifest.webmanifest", "/icon-180.png", "/icon-192.png", "/icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname === "/logout" || url.pathname === "/login" || url.pathname === "/signup") return;

  if (req.mode === "navigate") {
    // Écran de connexion (?mode=…) : toujours le réseau, jamais le cache.
    if (url.pathname !== "/" || url.searchParams.has("mode")) return;
    // L'appli : version en cache tout de suite, mise à jour en arrière-plan.
    // Seule la vraie appli (réponse 200 avec X-App) est mise en cache, jamais l'écran de connexion.
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match("/");
      const fresh = fetch(req).then(res => {
        if (res.ok && res.headers.get("x-app") === "1") cache.put("/", res.clone());
        return res;
      });
      if (cached) { e.waitUntil(fresh.catch(() => {})); return cached; }
      return fresh;
    })());
    return;
  }
  e.respondWith(caches.match(req).then(c => c || fetch(req)));
});

/* ---------- Rappels ---------- */
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "Mon Cap", {
    body: d.body || "Pense à noter ta journée 🙂",
    icon: "/icon-192.png", badge: "/icon-192.png", tag: d.tag || "rappel", data: { url: d.url || "/" },
  }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) { if ("focus" in c) { c.focus(); return; } }
    return self.clients.openWindow((e.notification.data && e.notification.data.url) || "/");
  })());
});

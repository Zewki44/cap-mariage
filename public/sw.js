// Garde l'appli en cache : elle s'ouvre tout de suite, même hors connexion
// ou pendant que le serveur gratuit de Render se réveille. La mise à jour se fait en arrière-plan.
const CACHE = "cap-mariage-v11";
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
  if (url.pathname === "/logout" || url.pathname === "/login") return;

  if (req.mode === "navigate" || url.pathname === "/") {
    // L'appli : version en cache tout de suite, et mise à jour en arrière-plan.
    // Seule une page obtenue après connexion (réponse 200) est mise en cache.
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

// 오프라인 실행용 서비스 워커.
// 온라인이면 항상 최신 파일을 받아 캐시를 갱신하고, 오프라인이면 캐시에 있는 마지막 버전을 쓴다.
const CACHE = "planner-v5";
const FILES = [
  "./", "index.html", "styles.css", "app.js", "chat.js", "lock.js", "rules.js", "sync.js", "holidays.json", "version.json",
  "manifest.webmanifest", "vendor/anthropic.js", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return; // API 요청은 건드리지 않는다
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const fresh = await Promise.race([
        fetch(e.request, { cache: "no-cache" }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 8000)),
      ]);
      if (fresh.ok && !url.search) cache.put(e.request, fresh.clone());
      return fresh;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) || (await cache.match("index.html")) || Response.error();
    }
  })());
});

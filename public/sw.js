// AI Reading Helper の Service Worker
// 1) アプリ本体をキャッシュしてオフラインで起動できるようにする
// 2) WASMのマルチスレッドに必要な COOP/COEP ヘッダーを付ける
// OCRモデルはアプリ側が IndexedDB に保存するので、ここではキャッシュしない。
const CACHE = "arh-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

function isolate(res) {
  if (!res || res.status === 0) return res;
  const headers = new Headers(res.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Gemini などの外部通信には手を出さない

  e.respondWith(
    (async () => {
      if (url.pathname.includes("/models/")) return isolate(await fetch(req));
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req, { ignoreSearch: req.mode === "navigate" });
      const fresh = fetch(req)
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => null);
      // ページ本体は新しいものを優先し、オフラインならキャッシュ。それ以外はキャッシュ優先
      const res = req.mode === "navigate" ? (await fresh) ?? cached : cached ?? (await fresh);
      return isolate(res) ?? new Response("オフラインです", { status: 503 });
    })(),
  );
});

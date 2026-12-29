/*
 * Open GBR offline-first PWA Service Worker (scope "/").
 * Caches the offline shell fallback (de-redirected so Workers Assets 307 redirects
 * never cause a browser navigation refusal) and serves saved watermarked test eTickets
 * from `open-gbr-tickets-v1` when passengers lose signal in tunnels or underground stations.
 */

const SHELL_CACHE = "open-gbr-shell-v1";
const TICKET_CACHE = "open-gbr-tickets-v1";
const OFFLINE_URL = "/offline.html";

const ownResponse = (response) =>
  response.redirected
    ? response.blob().then(
        (body) =>
          new Response(body, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          }),
      )
    : Promise.resolve(response);

self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all([
      fetch(new Request(OFFLINE_URL, { cache: "reload" }))
        .then((res) => (res.ok ? ownResponse(res) : Promise.reject(new TypeError("offline page failed"))))
        .then((page) => caches.open(SHELL_CACHE).then((cache) => cache.put(OFFLINE_URL, page))),
      caches.open(SHELL_CACHE).then((cache) => cache.addAll(["/manifest.webmanifest", "/icon.svg"])),
    ]).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("open-gbr-shell-") && key !== SHELL_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  if (url.pathname.startsWith("/offline-wallet/")) {
    event.respondWith(
      caches
        .open(TICKET_CACHE)
        .then((cache) => cache.match(event.request))
        .then((cached) => cached || new Response(JSON.stringify({ ok: false }), { status: 404 })),
    );
    return;
  }

  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).catch(() =>
        caches
          .open(SHELL_CACHE)
          .then((cache) => cache.match(OFFLINE_URL))
          .then((page) => page || Response.error()),
      ),
    );
  }
});

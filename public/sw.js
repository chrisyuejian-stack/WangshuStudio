const CACHE_NAME = "wangshu-studio-pwa-v4.6.0";
const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icon.svg",
  "/css/studio.css",
  "/js/main.js",
  "/js/state.js",
  "/js/demo_seed.js",
  "/js/video_qa_strip.js",
  "/js/qr_svg.js",
  "/js/inpaint_modal.js",
  "/js/views/sku_hub.js",
  "/js/views/image_studio.js",
  "/js/views/video_studio.js",
  "/js/views/video_node_graph.js",
  "/js/views/asset_explorer.js",
  "/js/views/engines_ci.js",
  "/js/views/mcp_hub.js",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((c) => c.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname === "/mobile-upload.html") return;
  if (e.request.method !== "GET") return;
  e.respondWith(
    fetch(e.request)
      .then((resp) => {
        if (resp && resp.status === 200 && url.origin === self.location.origin) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(e.request, clone));
        }
        return resp;
      })
      .catch(() => caches.match(e.request))
  );
});

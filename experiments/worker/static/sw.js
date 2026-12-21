const CACHE = "fud-shell-v1"
const PRECACHE = ["/", "/client.js", "/signin", "/favicon.svg"]

const shellKey = (request) => {
  const { pathname } = new URL(request.url)
  return request.mode === "navigate" && pathname !== "/signin" ? "/" : pathname
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()))
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener("fetch", (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== "GET" || url.origin !== location.origin) return
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/mcp")) return
  const key = shellKey(request)
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(key)
      const refresh = fetch(request).then((response) => {
        if (response.ok) cache.put(key, response.clone())
        return response
      })
      if (hit) {
        refresh.catch(() => {})
        return hit
      }
      return refresh
    })
  )
})

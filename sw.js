/* ECHO | إيكو — service worker.
   Its only job is push. It deliberately does not cache anything: a cached copy
   of index.html or app.js would serve an old app after a deploy, and this site
   has been taken down twice by exactly that kind of half-landed state. Every
   request goes to the network as if there were no worker at all. */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Only caches this app made are cleared, and it makes none: a sibling app on
  // the same github.io origin (NABD) keeps its own offline copy, and wiping
  // another app's cache from here would be a silent breakage of that app.
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.indexOf("echo") === 0).map((k) => caches.delete(k)));
    } catch (e) {}
    await self.clients.claim();
  })());
});

// The sender (see push/echo-push.gs) sends data-only messages, so the payload
// arrives here as plain JSON and this handler decides what the phone shows.
function readPayload(event) {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch (e) {
    payload = { body: event.data ? event.data.text() : "" };
  }
  // FCM puts the data fields at the top level of the push payload, but a
  // plain web-push payload nests them under "data" or "notification".
  const data = payload.data || payload;
  const note = payload.notification || {};
  const title = data.title || note.title || "إيكو";
  const body = data.body || note.body || "";
  const url = data.url || payload.url || "./";
  return { title: String(title), body: String(body), url: String(url), tag: data.tag || "echo" };
}

self.addEventListener("push", (event) => {
  const p = readPayload(event);
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const visible = clients.filter((c) => c.visibilityState === "visible");
    if (visible.length) {
      // The app is open in front of the person: the app says it in its own
      // words and its own chime, and no system notification is raised on top.
      visible.forEach((c) => c.postMessage({ type: "echo-push", title: p.title, body: p.body, url: p.url }));
      return;
    }
    await self.registration.showNotification(p.title, {
      body: p.body,
      icon: "./icons/icon-192.png",
      badge: "./icons/icon-32.png",
      dir: "rtl",
      lang: "ar",
      tag: p.tag,
      data: { url: p.url }
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "./";
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of clients) {
      if (c.url.indexOf(self.registration.scope) === 0) {
        try { await c.focus(); } catch (e) {}
        if (c.navigate) { try { await c.navigate(url); } catch (e) {} }
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(url);
  })());
});

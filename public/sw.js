// Follow alerts. Every push shows a notification: browsers (Safari first) revoke a
// subscription that receives pushes without one.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {}
  const title = typeof data.title === "string" && data.title ? data.title : "وش تغيّر؟";
  const url = typeof data.url === "string" && data.url.startsWith("/story/") ? data.url : "/following";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "تطور جديد في قصة تتابعها.",
      tag: typeof data.tag === "string" ? data.tag : undefined,
      renotify: Boolean(data.tag),
      icon: "/static/icon-192.png",
      badge: "/static/icon-192.png",
      lang: "ar",
      dir: "rtl",
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/following", self.location.origin).href;
  event.waitUntil(
    (async () => {
      // Trial counter: one alert opened, nothing about who opened it.
      fetch("/api/app/event", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "alert_opened", platform: "web" }) }).catch(() => {});
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of open) {
        if (client.url === url && "focus" in client) return client.focus();
      }
      return self.clients.openWindow(url);
    })(),
  );
});

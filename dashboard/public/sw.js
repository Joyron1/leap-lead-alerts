// Service worker: shows Web Push notifications even when the dashboard is closed.
// The payload is {title, body, tag, url}, sent (encrypted) by the push-send edge function.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : "" }; }
  event.waitUntil((async () => {
    // If the dashboard is open and visible, it already plays the ka-ching — keep the OS notification
    // quiet so the two sounds don't stack. With the dashboard closed, the OS sound plays as usual.
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const visible = windows.some((w) => w.visibilityState === "visible");
    await self.registration.showNotification(data.title || "Snap Loans", {
      body: data.body || "",
      tag: data.tag || undefined,          // one notification per lead, even if it arrives twice
      renotify: !!data.tag && !visible,
      silent: visible,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      lang: "he",
      dir: "rtl",
      data: { url: data.url || "/" },
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of windows) {
      if (!("focus" in w)) continue;
      // A plain lead alert only brings the dashboard forward; a stock alert has to open the portfolio side.
      if (url !== "/") { try { await w.navigate(url); } catch { continue; } }
      return w.focus();
    }
    return self.clients.openWindow(url);
  })());
});

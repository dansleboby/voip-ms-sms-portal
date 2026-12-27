/*
 * Service worker: displays push notifications and opens the conversation
 * when one is clicked. It does not cache anything; the app always loads
 * from the server.
 */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const work = [
    self.registration.showNotification(data.title || 'SMS', {
      body: data.body || '',
      tag: data.tag,
      // A new text in the same conversation replaces the notification but still alerts.
      renotify: Boolean(data.tag),
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      timestamp: data.timestamp,
      data: { url: data.url || '/' },
    }),
  ];
  // Unread count on the app icon (iPhone, Windows, macOS; Android counts notifications itself).
  if (typeof data.unread === 'number' && 'setAppBadge' in self.navigator) {
    const badge = data.unread > 0 ? self.navigator.setAppBadge(data.unread) : self.navigator.clearAppBadge();
    work.push(badge.catch(() => undefined));
  }
  event.waitUntil(Promise.all(work));
});

/*
 * The installed app and a browser tab are both windows of the portal: on
 * Android, a tab left open in Chrome would take the click from the app. The
 * app's windows say so (message "app") when they open, when a new worker takes
 * over and each time they come back on screen; the worker keeps their ids, and
 * when the app was last seen, in IndexedDB, since it is stopped and started
 * again between pushes.
 */
const APP_FORGOTTEN_AFTER_MS = 60 * 24 * 60 * 60 * 1000;

function remembered(mode, use) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('sms-portal-sw', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('values');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('values', mode);
      const request = use(tx.objectStore('values'));
      tx.oncomplete = () => {
        db.close();
        resolve(request.result);
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}
const recall = (key) => remembered('readonly', (store) => store.get(key)).catch(() => undefined);
const remember = (key, value) => remembered('readwrite', (store) => store.put(value, key)).catch(() => undefined);

/**
 * The window a notification click goes to; null to open a new one. With the
 * app installed on Android, a new window unless the app is on screen: Android
 * opens it in the app, and brings the app forward when it is already open,
 * which focus() may fail to do for an app in the background. Elsewhere a new
 * window is a browser tab, so an app window first, then an open tab, the
 * visible ones first.
 */
function pickWindow(windows, appIds, appSeenAt, now, android) {
  const shown = (list) => list.find((c) => c.visibilityState === 'visible');
  const app = windows.filter((c) => appIds.includes(c.id));
  if (android && now - appSeenAt < APP_FORGOTTEN_AFTER_MS) return shown(app) || null;
  return shown(app) || app[0] || shown(windows) || windows[0] || null;
}

self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'app' || !event.source) return;
  event.waitUntil(
    (async () => {
      const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).map((c) => c.id);
      const ids = [...((await recall('appWindows')) || []), event.source.id];
      await remember('appWindows', [...new Set(ids)].filter((id) => open.includes(id)));
      await remember('appSeenAt', Date.now());
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const appIds = (await recall('appWindows')) || [];
      const appSeenAt = (await recall('appSeenAt')) || 0;
      const client = pickWindow(windows, appIds, appSeenAt, Date.now(), /Android/.test(self.navigator.userAgent));
      if (client) {
        await client.focus().catch(() => undefined);
        client.postMessage({ type: 'open', url: path });
        return;
      }
      await self.clients.openWindow(new URL(path, self.location.origin).href);
    })(),
  );
});

// The browser renewed the subscription: hand the new one to the server.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const old = event.oldSubscription;
      let subscription = event.newSubscription;
      if (!subscription) {
        const key =
          (old && old.options && old.options.applicationServerKey) ||
          (await fetch('/api/push/key').then((r) => r.json())).publicKey;
        subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }
      await fetch('/api/push/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...subscription.toJSON(), replaces: old ? old.endpoint : undefined }),
      });
    })(),
  );
});

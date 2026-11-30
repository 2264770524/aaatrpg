/* 小机 PWA service worker
   策略：
   - 页面导航：网络优先，断网时回缓存（保证更新能立刻生效）
   - 静态资源（js/css/图标/语音）：缓存优先，后台更新
   - /api/ 一律不走缓存
*/
const VERSION = 'xj-v11';
const SHELL = [
  '/', '/index.html', '/agent-tools.js', '/agent.js', '/agent-panel.js',
  '/manifest.json', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate' || /\.html$/.test(url.pathname)) {
    e.respondWith(
      fetch(req).then(r => {
        const copy = r.clone();
        caches.open(VERSION).then(c => c.put('/index.html', copy));
        return r;
      }).catch(() => caches.match('/index.html').then(r => r || new Response('离线了', { status: 503 })))
    );
    return;
  }

  e.respondWith(
    caches.match(req).then(hit => {
      const net = fetch(req).then(r => {
        if (r && r.ok) caches.open(VERSION).then(c => c.put(req, r.clone()));
        return r;
      }).catch(() => hit);
      return hit || net;
    })
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'skip-waiting') self.skipWaiting();
});


/* ---------- Web Push ---------- */
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let n = { title: '小机', body: '在呢。' };
    try {
      const r = await fetch('/api/push/note', { cache: 'no-store' });
      if (r.ok) { const j = await r.json(); n = { title: j.title || n.title, body: j.body || n.body }; }
    } catch (err) {}
    await self.registration.showNotification(n.title, { body: n.body, tag: 'xj', icon: '/icon-192.png', badge: '/icon-192.png' });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if ('focus' in c) return c.focus(); }
    return self.clients.openWindow('/');
  })());
});

/* 主页发来的"立刻推一条"（调试用） */
self.addEventListener('message', (e) => {
  if (e.data === 'skip-waiting') self.skipWaiting();
  if (e.data && e.data.type === 'test-notify') {
    self.registration.showNotification(e.data.title || '小机', { body: e.data.body || '测试通知', icon: '/icon-192.png' });
  }
});

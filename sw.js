/* 알림 받기 (서비스 워커) — 홈 화면에 추가한 앱에서만 동작 */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (e) {
    var d = {};
    try { d = e.data ? e.data.json() : {}; } catch (x) { d = { title: '새 메시지', body: e.data ? e.data.text() : '' }; }
    e.waitUntil((async function () {
        var cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        var visible = cs.some(function (c) { return c.visibilityState === 'visible'; });
        cs.forEach(function (c) { c.postMessage({ type: 'push' }); });     // 열려 있으면 새로 고침
        await self.registration.showNotification(d.title || '새 메시지', {
            body: d.body || '', tag: d.tag || 'chat', renotify: true,
            icon: 'icon-192.png', badge: 'icon-192.png', data: { url: './' }
        });
        if (visible) {      // 앱을 보고 있을 땐 알림을 바로 치움
            setTimeout(async function () {
                var ns = await self.registration.getNotifications({ tag: d.tag || 'chat' });
                ns.forEach(function (n) { n.close(); });
            }, 800);
        }
    })());
});

self.addEventListener('notificationclick', function (e) {
    e.notification.close();
    e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (cs) {
        for (var i = 0; i < cs.length; i++) if ('focus' in cs[i]) return cs[i].focus();
        return self.clients.openWindow('./');
    }));
});

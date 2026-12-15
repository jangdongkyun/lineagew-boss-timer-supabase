/* LINEAGE W Botam - PWA lifecycle + locally triggered notification display. */
self.addEventListener("install",event=>self.skipWaiting());
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));

self.addEventListener("push",event=>{
  let payload={};
  try{
    payload=event.data ? event.data.json() : {};
  }catch(_){
    payload={body:event.data ? event.data.text() : ""};
  }
  const title=String(payload.title || "보탐봇 보스 알림");
  const options={
    body:String(payload.body || "보스 출현 시각입니다."),
    tag:String(payload.tag || "botam-server-push"),
    renotify:false,
    requireInteraction:false,
    icon:"./assets/pwa-icon-512.png",
    badge:"./assets/pwa-icon-512.png",
    data:{url:payload.url || "./"}
  };
  event.waitUntil(self.registration.showNotification(title,options));
});

self.addEventListener("notificationclick",event=>{
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url || "./", self.location.origin).href;
  event.waitUntil((async()=>{
    const windows = await self.clients.matchAll({ type:"window", includeUncontrolled:true });
    for(const client of windows){
      if("focus" in client) return client.focus();
    }
    if(self.clients.openWindow) return self.clients.openWindow(targetUrl);
  })());
});

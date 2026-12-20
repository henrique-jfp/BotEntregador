/**
 * SERVICE WORKER - PWA com Cache Inteligente e Background Sync
 * Permite funcionamento offline completo do sistema
 */

// Bump this version to force clients to refresh cached assets on next load
const CACHE_VERSION = 'v3.0.33-despachai-loop-street-fix';
const CACHE_NAME = `despachai-${CACHE_VERSION}`;

// Recursos estáticos para cache (sempre disponíveis offline)
const STATIC_CACHE = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png'
];

// Recursos dinâmicos que podem ser cacheados sob demanda
const DYNAMIC_CACHE = [
  '/api/deliverer/route',
  '/api/session/state',
  '/api/admin/stats'
];

// ============================================
// INSTALAÇÃO DO SERVICE WORKER
// ============================================
self.addEventListener('install', (event) => {
  console.log('🔧 Service Worker: Instalando...');
  
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      console.log('📦 Service Worker: Cache criado');
      
      // ✅ Usa Promise.allSettled + fetch manual para falhas gracefulosas
      for (const url of STATIC_CACHE) {
        try {
          const response = await fetch(url);
          if (response.ok) {
            await cache.put(url, response);
            console.log('✅ Cacheado:', url);
          } else {
            console.warn(`⚠️ Status ${response.status} para ${url} (não cacheado)`);
          }
        } catch (err) {
          console.warn(`⚠️ Falha ao cachear ${url}:`, err.message);
          // Continua instalação mesmo se falhar
        }
      }
    }).then(() => {
      console.log('✅ Service Worker: Instalado com sucesso');
      return self.skipWaiting(); // Ativa imediatamente
    }).catch(err => {
      console.error('❌ Erro na instalação:', err);
    })
  );
});

// ============================================
// ATIVAÇÃO E LIMPEZA DE CACHES ANTIGOS
// ============================================
self.addEventListener('activate', (event) => {
  console.log('🚀 Service Worker: Ativando...');
  
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            console.log('🗑️ Service Worker: Removendo cache antigo:', cacheName);
            return caches.delete(cacheName);
          }
        })
      );
    }).then(() => {
      console.log('✅ Service Worker: Ativado');
      return self.clients.claim(); // Assume controle de todas as páginas
    })
  );
});

// ============================================
// ESTRATÉGIA DE FETCH (Network First + Cache Fallback)
// ============================================
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Ignora requisições non-GET ou de outros domínios
  if (request.method !== 'GET' || !url.origin.includes(self.location.origin)) {
    return;
  }

  // Redirecionamento para o app Waze: deixa o navegador seguir o 302 nativamente (sem interceptar)
  if (url.pathname === '/api/waze/go') {
    return;
  }

  // Nunca cacheia API para evitar dados antigos
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(request));
    return;
  }

  const isNavigation = request.mode === 'navigate' || request.destination === 'document';

  // ESTRATÉGIA: Network First (tenta rede primeiro, fallback para cache)
  event.respondWith(
    fetch(request, isNavigation ? { cache: 'no-store' } : undefined)
      .then((response) => {
        // Se a resposta é válida, salva no cache
        if (response && response.status === 200) {
          const responseClone = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, responseClone);
          });
        }
        return response;
      })
      .catch(() => {
        // Se falhar (offline), tenta buscar do cache
        return caches.match(request).then((cachedResponse) => {
          if (cachedResponse) {
            console.log('📦 Service Worker: Servindo do cache:', request.url);
            return cachedResponse;
          }

          // Se não há cache, retorna página offline
          if (isNavigation) {
            return caches.match('/index.html');
          }

          // Para outros recursos, retorna resposta vazia
          return new Response('Offline', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: new Headers({
              'Content-Type': 'text/plain'
            })
          });
        });
      })
  );
});

// ============================================
// BACKGROUND SYNC (Sincroniza dados quando online)
// ============================================
self.addEventListener('sync', (event) => {
  console.log('🔄 Service Worker: Background Sync disparado:', event.tag);

  if (event.tag === 'sync-deliveries') {
    event.waitUntil(syncPendingDeliveries());
  }

  if (event.tag === 'sync-location') {
    event.waitUntil(syncLocationUpdates());
  }
});

/**
 * Sincroniza entregas marcadas offline
 */
async function syncPendingDeliveries() {
  try {
    // Busca entregas pendentes do IndexedDB
    const db = await openDB();
    const tx = db.transaction('pending_deliveries', 'readonly');
    const store = tx.objectStore('pending_deliveries');
    const pendingDeliveries = await store.getAll();

    console.log(`📤 Sincronizando ${pendingDeliveries.length} entregas offline...`);

    // Envia cada entrega para o servidor
    for (const delivery of pendingDeliveries) {
      try {
        const response = await fetch('/api/deliverer/mark-delivered', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${delivery.token}`
          },
          body: JSON.stringify({
            package_id: delivery.package_id,
            status: delivery.status,
            timestamp: delivery.timestamp,
            location: delivery.location
          })
        });

        if (response.ok) {
          // Remove do IndexedDB após sync bem-sucedido
          const delTx = db.transaction('pending_deliveries', 'readwrite');
          const delStore = delTx.objectStore('pending_deliveries');
          await delStore.delete(delivery.id);
          console.log('✅ Entrega sincronizada:', delivery.package_id);
        }
      } catch (err) {
        console.error('❌ Erro ao sincronizar entrega:', err);
      }
    }

    // Notifica o cliente sobre a sincronização
    const clients = await self.clients.matchAll();
    clients.forEach((client) => {
      client.postMessage({
        type: 'SYNC_COMPLETE',
        count: pendingDeliveries.length
      });
    });
  } catch (error) {
    console.error('❌ Erro no background sync:', error);
  }
}

/**
 * Sincroniza atualizações de localização
 */
async function syncLocationUpdates() {
  try {
    const db = await openDB();
    const tx = db.transaction('pending_locations', 'readonly');
    const store = tx.objectStore('pending_locations');
    const locations = await store.getAll();

    for (const loc of locations) {
      try {
        await fetch('/api/deliverer/update-location', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${loc.token}`
          },
          body: JSON.stringify({
            lat: loc.lat,
            lng: loc.lng,
            timestamp: loc.timestamp
          })
        });

        // Remove após sync
        const delTx = db.transaction('pending_locations', 'readwrite');
        await delTx.objectStore('pending_locations').delete(loc.id);
      } catch (err) {
        console.error('❌ Erro ao sincronizar localização:', err);
      }
    }
  } catch (error) {
    console.error('❌ Erro ao sincronizar localizações:', error);
  }
}

/**
 * Abre conexão com IndexedDB
 */
function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('BotEntregadorDB', 1);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      // Cria object stores se não existirem
      if (!db.objectStoreNames.contains('pending_deliveries')) {
        const deliveriesStore = db.createObjectStore('pending_deliveries', {
          keyPath: 'id',
          autoIncrement: true
        });
        deliveriesStore.createIndex('package_id', 'package_id', { unique: false });
        deliveriesStore.createIndex('timestamp', 'timestamp', { unique: false });
      }

      if (!db.objectStoreNames.contains('pending_locations')) {
        const locationsStore = db.createObjectStore('pending_locations', {
          keyPath: 'id',
          autoIncrement: true
        });
        locationsStore.createIndex('timestamp', 'timestamp', { unique: false });
      }

      if (!db.objectStoreNames.contains('route_cache')) {
        db.createObjectStore('route_cache', { keyPath: 'route_id' });
      }
    };
  });
}

// ============================================
// NOTIFICAÇÕES PUSH (Web Push VAPID)
// ============================================
self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch {
      data = { body: event.data.text() };
    }
  }

  const options = {
    body: data.body || 'Nova atualização no Despachaí',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: data.tag || 'despachai-notification',
    renotify: true,
    vibrate: [200, 100, 200],
    data: {
      url: data.url || '/',
      ...data
    }
  };

  event.waitUntil(
    self.registration.showNotification(data.title || 'Despachaí', options)
  );
});

// ==================== NOTIFICAÇÃO INTERATIVA DA PARADA ATIVA (MODO WAZE) ====================

async function showActiveStopNotification(payload) {
  if (!payload || !payload.routeId || !payload.stopIndex) return;
  const title = `📍 Parada #${payload.stopIndex}/${payload.totalStops || '?'} • Despachaí`;
  const pkgInfo = payload.packagesCount > 1 ? ` (${payload.packagesCount} pcts)` : '';
  const body = `${payload.address || 'Próxima entrega'}${pkgInfo}`;
  const options = {
    body,
    icon: '/despachai-192.png',
    badge: '/badge-despachai.png',
    tag: 'despachai-active-stop',
    renotify: true,
    requireInteraction: true,
    vibrate: [60],
    actions: [
      { action: 'delivered', title: '✅ Entregue → Waze' },
      { action: 'open_fail', title: '❌ Insucesso' },
    ],
    data: {
      type: 'active_stop',
      url: '/',
      routeId: payload.routeId,
      stopIndex: payload.stopIndex,
      totalStops: payload.totalStops,
      address: payload.address,
      lat: payload.lat,
      lng: payload.lng,
      packagesCount: payload.packagesCount || 1,
      nextLat: payload.nextLat ?? null,
      nextLng: payload.nextLng ?? null,
      nextAddress: payload.nextAddress ?? null,
    },
  };
  await self.registration.showNotification(title, options);
}

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  if (msg.type === 'SHOW_ACTIVE_STOP_NOTIFICATION') {
    event.waitUntil(showActiveStopNotification(msg.payload));
  } else if (msg.type === 'CLEAR_ACTIVE_STOP_NOTIFICATION') {
    event.waitUntil(
      self.registration.getNotifications({ tag: 'despachai-active-stop' }).then((list) => {
        list.forEach((n) => n.close());
      })
    );
  }
});

self.addEventListener('notificationclick', (event) => {
  const data = event.notification.data || {};
  const action = event.action;

  // Ação rápida 1: Abrir Insucesso direto no app já com o modal da parada aberto
  if (action === 'open_fail' && data.type === 'active_stop') {
    event.notification.close();
    const targetUrl = `/?tab=analysis&fail_stop=${encodeURIComponent(data.stopIndex || '')}`;
    event.waitUntil((async () => {
      const windowClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windowClients) {
        if ('focus' in client) {
          client.postMessage({
            type: 'OPEN_FAILURE_MODAL',
            stopIndex: Number(data.stopIndex || 0),
          });
          return client.focus();
        }
      }
      return clients.openWindow(targetUrl);
    })());
    return;
  }

  // Ação rápida 2: Dar baixa de ENTREGUE, atualizar notificação E já abrir o Waze na próxima parada!
  if (action === 'delivered' && data.type === 'active_stop' && data.routeId && data.stopIndex) {
    event.notification.close();

    // CRÍTICO NO CHROME ANDROID: clients.openWindow() PRECISA ser chamado SINCRONAMENTE
    // no evento notificationclick (ANTES de qualquer await/fetch), senão o Android descarta
    // o token de User Activation e bloqueia a abertura do Waze silenciosamente!
    // Usa a ponte /open-waze.html (intent://...package=com.waze), que é o único caminho que
    // comprovadamente abre o APP do Waze (o link https://waze.com/ul abre só o site no Chrome).
    let openWazePromise = Promise.resolve(null);
    const hasEmbeddedNext = Boolean((data.nextLat && data.nextLng) || data.nextAddress);
    if (hasEmbeddedNext) {
      const bridgeParams = new URLSearchParams();
      if (data.nextLat && data.nextLng) {
        bridgeParams.set('ll', `${data.nextLat},${data.nextLng}`);
      } else {
        bridgeParams.set('q', data.nextAddress || '');
      }
      if (data.nextAddress) bridgeParams.set('addr', data.nextAddress);
      bridgeParams.set('t', String(Date.now()));
      const immediateWazeUrl = `/api/waze/go?${bridgeParams.toString()}`;
      openWazePromise = clients.openWindow(immediateWazeUrl).catch((err) => {
        console.warn('⚠️ Falha ao abrir Waze direto:', err);
        return null;
      });
    }

    const completeAndRefreshPromise = (async () => {
      try {
        const res = await fetch(`/api/solo-routes/${data.routeId}/stops/${data.stopIndex}`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'delivered' }),
        });
        if (!res.ok) throw new Error('Falha ao atualizar parada');
        const json = await res.json();
        const route = json?.route;

        // Sincroniza todas as abas abertas do Despachaí em segundo plano
        const windowClients = await clients.matchAll({ type: 'window', includeUncontrolled: true });
        windowClients.forEach((client) => {
          client.postMessage({ type: 'SOLO_ROUTE_UPDATED', route });
        });

        const pendingStops = (route?.stops || []).filter((s) => s.status === 'pending');
        const nextPending = pendingStops[0];
        const afterNextPending = pendingStops[1];

        if (nextPending) {
          // Atualiza a notificação para a próxima parada já embutindo a seguinte para o próximo clique 1-tap
          await showActiveStopNotification({
            routeId: route.id,
            stopIndex: nextPending.index,
            totalStops: route.total_stops || route.stops.length,
            address: nextPending.address,
            lat: nextPending.lat,
            lng: nextPending.lng,
            packagesCount: nextPending.packages_count || 1,
            nextLat: afterNextPending?.lat ?? null,
            nextLng: afterNextPending?.lng ?? null,
            nextAddress: afterNextPending?.address ?? null,
          });
          // Fallback: notificação antiga (sem a próxima parada embutida) → tenta abrir a ponte após a baixa
          if (!hasEmbeddedNext && (nextPending.lat && nextPending.lng || nextPending.address)) {
            const fbParams = new URLSearchParams();
            if (nextPending.lat && nextPending.lng) fbParams.set('ll', `${nextPending.lat},${nextPending.lng}`);
            else fbParams.set('q', nextPending.address || '');
            if (nextPending.address) fbParams.set('addr', nextPending.address);
            fbParams.set('t', String(Date.now()));
            await clients.openWindow(`/api/waze/go?${fbParams.toString()}`).catch(() => null);
          }
        } else {
          await self.registration.showNotification('🎉 Rota Concluída! • Despachaí', {
            body: 'Todas as entregas foram finalizadas. Toque para informar os valores e salvar no Histórico.',
            icon: '/despachai-192.png',
            badge: '/badge-despachai.png',
            tag: 'despachai-active-stop',
            renotify: true,
            data: { url: '/' },
          });
          // Última parada concluída: abre o Despachaí para o modal de fechamento
          for (const client of windowClients) {
            if ('focus' in client) return client.focus();
          }
          await clients.openWindow('/');
        }
      } catch (err) {
        await self.registration.showNotification('⚠️ Despachaí', {
          body: 'Não foi possível dar baixa em segundo plano. Toque para abrir o app.',
          icon: '/despachai-192.png',
          badge: '/badge-despachai.png',
          tag: 'despachai-active-stop',
          data: { url: '/' },
        });
      }
    })();

    event.waitUntil(Promise.all([openWazePromise, completeAndRefreshPromise]));
    return;
  }

  // Clique padrão no corpo da notificação: abre/foca o Despachaí
  event.notification.close();
  const targetUrl = data.url || '/';

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.navigate(targetUrl).catch(() => {});
          return client.focus();
        }
      }
      return clients.openWindow(targetUrl);
    })
  );
});

console.log('🤖 Service Worker Despachaí: Inicializado');

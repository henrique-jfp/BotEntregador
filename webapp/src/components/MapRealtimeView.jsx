import React, { useState, useEffect, useRef, useCallback } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Maximize, Minimize, Crosshair, RefreshCw, MapPin } from 'lucide-react';
import { CARTO_VOYAGER_TILES } from '../lib/mapTiles';

/**
 * MapRealtimeView
 * Mostra mapa com rotas coloridas
 * Atualiza em tempo real via WebSocket quando entregador completa entrega
 */
export default function MapRealtimeView({ sessionId }) {
  const mapContainer = useRef(null);
  const map = useRef(null);
  const markersLayer = useRef(null);
  const markersById = useRef({});
  const [mapData, setMapData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [emptyState, setEmptyState] = useState(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const wsRef = useRef(null);
  const pingIntervalRef = useRef(null);
  const reconnectTimeoutRef = useRef(null);
  const [activeSessionId, setActiveSessionId] = useState(sessionId || null);
  const routesSummary = mapData?.routes_summary || [];
  const [isFullscreen, setIsFullscreen] = useState(false);
  const viewContainerRef = useRef(null);

  // Resolver sessão ativa quando sessionId não é fornecido
  useEffect(() => {
    if (sessionId) {
      setActiveSessionId(sessionId);
      return;
    }

    const loadActiveSession = async () => {
      try {
        const response = await fetch('/api/map/realtime/active');
        if (response.ok) {
          const data = await response.json();
          setActiveSessionId(data.session_id);
          setError(null);
          return;
        }

        const stateResponse = await fetch('/api/session/state');
        if (stateResponse.ok) {
          const stateData = await stateResponse.json();
          if (stateData?.active && stateData.session_id) {
            setActiveSessionId(stateData.session_id);
            setError(null);
            return;
          }
        }

        setError('Nenhuma sessão ativa');
        setLoading(false);
      } catch (err) {
        setError(err.message);
        setLoading(false);
      }
    };

    loadActiveSession();
  }, [sessionId]);

  // Função para carregar mapa (separada para ser reutilizada no resync)
  const loadInitialMap = useCallback(async (isResync = false) => {
    if (!activeSessionId) return;
    if (!isResync) setLoading(true);

    try {
      const response = await fetch(`/api/map/realtime/${activeSessionId}`);
      if (!response.ok) {
        const errData = await response.json().catch(() => null);
        throw new Error(errData?.detail || 'Erro ao carregar mapa');
      }
      
      const data = await response.json();
      const points = Array.isArray(data?.points) ? data.points : [];
      setMapData({ ...data, points });
      if (data?.status === 'empty' || points.length === 0) {
        setEmptyState('Nenhuma rota iniciada. Otimize as rotas para ver o mapa.');
      } else {
        setEmptyState(null);
      }
      setError(null);
      if (!isResync) setLoading(false);
      if (isResync) console.log('🔄 Mapa sincronizado após reconexão');
    } catch (err) {
      if (!isResync) {
        setError(err.message);
        setLoading(false);
      }
    }
  }, [activeSessionId]);

  // Carregar mapa inicial
  useEffect(() => {
    loadInitialMap();
  }, [loadInitialMap]);

  const updatePointMarker = useCallback((update) => {
    const marker = markersById.current[update.point_id];
    if (marker) {
      marker.setStyle({ fillColor: update.new_color });
    }

    setMapData(prev => {
      if (!prev) return prev;
      const updatedPoints = prev.points.map(p => {
        if (p.id === update.point_id) {
          return { ...p, color: update.new_color, status: update.status };
        }
        return p;
      });

      const updatedRoutes = prev.routes_summary.map(r => {
        if (r.route_id === update.route_id) {
          return {
            ...r,
            delivered: update.delivered,
            completion_rate: update.route_completion
          };
        }
        return r;
      });

      return {
        ...prev,
        points: updatedPoints,
        routes_summary: updatedRoutes
      };
    });
  }, []);

  const updateRoutesSummary = useCallback((update) => {
    setMapData(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        routes_summary: prev.routes_summary.map(r => {
          const newRoute = update.routes.find(u => u.route_id === r.route_id);
          return newRoute
            ? { ...r, delivered: newRoute.delivered, completion_rate: newRoute.completion }
            : r;
        })
      };
    });
  }, []);

  // Inicializar mapa (sem reiniciar WebSocket)
  useEffect(() => {
    if (!mapData || !mapContainer.current || !activeSessionId) return;
    if (!Array.isArray(mapData.points) || mapData.points.length === 0) return;

    // Criar mapa
    if (!map.current) {
      map.current = L.map(mapContainer.current, { zoomControl: false }).setView([-22.9068, -43.1729], 13);
      L.control.zoom({ position: 'bottomright' }).addTo(map.current);
      L.tileLayer(CARTO_VOYAGER_TILES, {
        attribution: '© OpenStreetMap © CARTO',
        maxZoom: 19,
      }).addTo(map.current);
      markersLayer.current = L.layerGroup().addTo(map.current);
    }

    // Limpar marcadores anteriores
    if (markersLayer.current) {
      markersLayer.current.clearLayers();
    }

    // Adicionar pontos ao mapa
    const group = new L.FeatureGroup();
    markersById.current = {};
      mapData.points.forEach(point => {
      if (!point.lat || !point.lng) return;
      const marker = L.circleMarker(
        [point.lat, point.lng],
        {
          radius: 9,
          fillColor: point.color,
          color: '#0F172A',
          weight: 2,
          opacity: 1,
          fillOpacity: 0.92
        }
      );

      // Criar popup com botão Navegar + botão Marcar entregue quando aplicável
      const popupHtml = `
        <div style="font-size:12px; width:220px">
          <strong>${point.address}</strong><br/>
          <small>Rota: ${point.route_color} | Parada: ${point.sequence}</small><br/>
          <small>Status: ${point.status === 'delivered' ? '✅ Entregue' : '⏳ Pendente'}</small>
          <div style="margin-top:8px; display:flex; gap:6px">
            <a target="_blank" rel="noreferrer" href="https://www.google.com/maps/dir/?api=1&destination=${point.lat},${point.lng}" style="flex:1;padding:6px 8px;background:#2563eb;color:white;border-radius:8px;text-decoration:none;font-size:12px;text-align:center">Navegar</a>
            ${point.status !== 'delivered' ? `<button data-point-id="${point.id}" data-route-id="${point.route_id}" data-sequence="${point.sequence}" style="flex:1;padding:6px 8px;background:#16a34a;color:white;border-radius:8px;border:none;font-size:12px;cursor:pointer">Entregar</button>` : ''}
            <button class="generate-link" data-route-id="${point.route_id}" style="padding:6px 8px;background:#f59e0b;color:white;border-radius:8px;border:none;font-size:12px;cursor:pointer">Gerar link</button>
          </div>
        </div>
      `;

      marker.bindPopup(popupHtml);
      
      markersById.current[point.id] = marker;
      group.addLayer(marker);
      markersLayer.current?.addLayer(marker);
    });

    if (group.getLayers().length > 0) {
      const bounds = group.getBounds();
      setTimeout(() => {
        try {
          map.current?.invalidateSize({ animate: false });
          map.current?.fitBounds(bounds.pad(0.12), { maxZoom: 16 });
        } catch (e) {}
      }, 120);
    }

    // Delegação de clique para botões dentro dos popups (marcar entrega)
    map.current.on('popupopen', (e) => {
      try {
        const popupNode = e.popup.getElement();
        if (!popupNode) return;
        const btn = popupNode.querySelector('button[data-point-id]');
        if (btn) {
          const handler = async (ev) => {
            ev.preventDefault();
            const pointId = btn.getAttribute('data-point-id');
            const routeId = btn.getAttribute('data-route-id');
            const seq = parseInt(btn.getAttribute('data-sequence') || '0', 10) - 1;

            try {
              btn.disabled = true;
              // POST para marcar parada completa
              const params = new URLSearchParams({ route_id: routeId, stop_index: seq.toString(), status: 'delivered' });
              const res = await fetch(`/api/deliverer/complete-stop?${params.toString()}`, { method: 'POST' });
              if (res.ok) {
                // Atualizar visual localmente
                btn.textContent = '✅ OK';
                setTimeout(() => { if (e.popup) e.popup.close(); }, 700);
              } else {
                const body = await res.json().catch(() => ({}));
                alert('Erro: ' + (body.detail || 'Não foi possível marcar entrega'));
                btn.disabled = false;
              }
            } catch (er) {
              console.error('Erro ao marcar entrega:', er);
              alert('Erro de rede ao marcar entrega');
              btn.disabled = false;
            }
          };

          btn.addEventListener('click', handler, { once: true });
        }
        // Botão Gerar Link
        const gen = popupNode.querySelector('button.generate-link');
        if (gen) {
          gen.addEventListener('click', async (ev) => {
            ev.preventDefault();
            try {
              gen.disabled = true;
              const routeId = gen.getAttribute('data-route-id');
              const res = await fetch('/api/deliverer/link', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ route_id: routeId })
              });
              if (res.ok) {
                const body = await res.json();
                const url = body.url || (body.token ? `/deliverer/public/${body.token}` : null);
                if (url) {
                  try { await navigator.clipboard.writeText(url); } catch(e) {}
                  if (body.whatsapp_url && confirm('Link gerado. Deseja abrir o WhatsApp com a mensagem pronta?')) {
                    window.open(body.whatsapp_url, '_blank', 'noopener,noreferrer');
                  } else {
                    alert('Link gerado e copiado: ' + url);
                  }
                } else {
                  alert('Link gerado: ' + JSON.stringify(body));
                }
              } else {
                const err = await res.json().catch(() => ({}));
                alert('Erro ao gerar link: ' + (err.detail || res.statusText));
              }
            } catch (er) {
              console.error('Erro gerando link:', er);
              alert('Erro de rede ao gerar link');
            } finally {
              gen.disabled = false;
            }
          });
        }
      } catch (er) {
        console.warn('Erro no popupopen handler', er);
      }
    });

  }, [mapData, activeSessionId]);

  // Conectar WebSocket para atualizações em tempo real
  useEffect(() => {
    if (!activeSessionId) return;

    const connectWebSocket = () => {
      // Limpar conexão anterior e timeouts
      if (wsRef.current) {
        wsRef.current.onclose = null; // Evitar loop de reconexão duplicado
        wsRef.current.close();
        wsRef.current = null;
      }
      if (pingIntervalRef.current) {
        clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }

      const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${wsProtocol}//${window.location.host}/api/map/ws/${activeSessionId}`;

      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        console.log('✅ WebSocket conectado');
        setWsConnected(true);
        setReconnectAttempt(0); // Reset tentativas
        
        // Sincronizar estado ao reconectar para garantir que não perdemos nada
        loadInitialMap(true);

        if (ws.readyState === WebSocket.OPEN) {
          ws.send('ping');
        }
        pingIntervalRef.current = setInterval(() => {
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send('ping');
          }
        }, 30000);
      };

      ws.onmessage = (event) => {
        try {
          const update = JSON.parse(event.data);

          if (update.type === 'point_update') {
            updatePointMarker(update);
          } else if (update.type === 'state_update') {
            updateRoutesSummary(update);
          }
        } catch (err) {
          console.error('Erro ao processar update WebSocket:', err);
        }
      };

      ws.onerror = (error) => {
        console.error('❌ WebSocket erro:', error);
        setWsConnected(false);
      };

      ws.onclose = (event) => {
        console.log('❌ WebSocket desconectado', event.reason);
        setWsConnected(false);
        
        if (pingIntervalRef.current) {
          clearInterval(pingIntervalRef.current);
          pingIntervalRef.current = null;
        }

        // Exponential Backoff: 2s, 4s, 8s, 16s, máx 30s
        const backoff = Math.min(Math.pow(2, reconnectAttempt + 1) * 1000, 30000);
        setReconnectAttempt(prev => prev + 1);
        
        console.log(`🔄 Tentando reconectar em ${backoff/1000}s... (Tentativa ${reconnectAttempt + 1})`);
        reconnectTimeoutRef.current = setTimeout(connectWebSocket, backoff);
      };
    };

    connectWebSocket();

    return () => {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      if (pingIntervalRef.current) {
        clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
    };
  }, [activeSessionId, updatePointMarker, updateRoutesSummary]);

  useEffect(() => {
    function onFullscreenChange() {
      setIsFullscreen(Boolean(document.fullscreenElement));
    }
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const toggleFullscreen = () => {
    if (!viewContainerRef.current) return;
    if (!document.fullscreenElement) {
      viewContainerRef.current.requestFullscreen().catch(err => {
        alert(`Error attempting to enable full-screen mode: ${err.message} (${err.name})`);
      });
    } else {
      document.exitFullscreen();
    }
  };

  const handleRecenter = () => {
    if (!map.current || !mapData?.points?.length) return;
    const valid = mapData.points.filter((p) => p.lat && p.lng);
    if (valid.length === 0) return;
    const bounds = L.latLngBounds(valid.map((p) => [p.lat, p.lng]));
    map.current.invalidateSize({ animate: false });
    map.current.fitBounds(bounds.pad(0.12), { maxZoom: 16 });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-72">
        <div className="text-center space-y-3">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-[#10B981] mx-auto" />
          <p className="text-sm font-medium text-slate-500 dark:text-[#94A3B8]">Carregando mapa ao vivo...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="card-premium p-6 text-center space-y-3 animate-fade-in">
        <MapPin size={32} className="mx-auto text-[#10B981]" />
        <h3 className="font-black text-base text-slate-900 dark:text-[#F8FAFC]">Nenhuma rota ativa no mapa</h3>
        <p className="text-xs text-slate-500 dark:text-[#94A3B8]">{error}</p>
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          <button
            onClick={() => loadInitialMap()}
            className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-[#0F172A] text-slate-700 dark:text-[#F8FAFC] text-xs font-bold border border-slate-200 dark:border-[#334155] flex items-center gap-1.5"
          >
            <RefreshCw size={14} /> Atualizar
          </button>
          <a
            href="/?tab=analysis"
            className="px-4 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-[#0F172A] text-xs font-bold"
          >
            Ir para Roteirização
          </a>
        </div>
      </div>
    );
  }

  if (emptyState) {
    return (
      <div className="card-premium p-6 text-center space-y-3 animate-fade-in">
        <MapPin size={32} className="mx-auto text-[#F59E0B]" />
        <h3 className="font-black text-base text-slate-900 dark:text-[#F8FAFC]">Mapa ainda não disponível</h3>
        <p className="text-xs text-slate-500 dark:text-[#94A3B8]">{emptyState}</p>
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          <a
            href="/?tab=analysis"
            className="px-4 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-[#0F172A] text-xs font-bold"
          >
            Otimizar rotas agora
          </a>
          <button
            onClick={() => loadInitialMap()}
            className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-[#0F172A] text-slate-700 dark:text-[#F8FAFC] text-xs font-bold border border-slate-200 dark:border-[#334155]"
          >
            Recarregar
          </button>
        </div>
      </div>
    );
  }

  const deliveredTotal = mapData.points.filter(p => p.status === 'delivered').length;

  return (
    <div className="space-y-3 pb-24 animate-fade-in" ref={viewContainerRef}>
      {/* Barra superior compacta mobile-first: Status ao vivo + KPIs */}
      <div className="card-premium p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className={`w-2.5 h-2.5 rounded-full ${wsConnected ? 'bg-[#10B981] animate-pulse-soft' : 'bg-rose-500'}`} />
          <span className="text-xs font-bold text-slate-800 dark:text-[#F8FAFC]">
            {wsConnected ? 'Mapa ao vivo' : `Reconectando${reconnectAttempt > 0 ? ` (${reconnectAttempt})` : '...'}`}
          </span>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-bold">
          <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-[#0F172A] text-slate-700 dark:text-[#94A3B8]">
            {mapData.total_routes} subrota(s)
          </span>
          <span className="px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-[#10B981]/15 text-emerald-700 dark:text-[#10B981]">
            ✓ {deliveredTotal}/{mapData.total_points}
          </span>
        </div>
      </div>

      {/* Carrossel horizontal de subrotas (compacto para celular) */}
      {routesSummary.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 snap-x">
          {routesSummary.map((route, idx) => (
            <div
              key={route.route_id}
              className="snap-start flex-shrink-0 min-w-[148px] bg-white dark:bg-[#1E293B] border border-slate-200 dark:border-[#334155] rounded-xl px-3 py-2 shadow-sm"
              style={{ borderLeftColor: route.color, borderLeftWidth: '4px' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-black text-xs text-slate-900 dark:text-[#F8FAFC]">Rota {idx + 1}</span>
                <span className="text-[11px] font-black text-[#10B981]">
                  {route.completion_rate.toFixed(0)}%
                </span>
              </div>
              <p className="text-[10px] text-slate-500 dark:text-[#94A3B8] truncate mt-0.5">
                {route.deliverer || 'Admin'} • {route.delivered}/{route.total}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* Container do Mapa otimizado para celular */}
      <div className="relative rounded-2xl overflow-hidden border border-slate-200 dark:border-[#334155] shadow-lg bg-slate-100 dark:bg-[#0F172A]">
        <div
          ref={mapContainer}
          className="w-full h-[60vh] min-h-[340px] max-h-[640px]"
        />
        <div className="absolute top-3 right-3 z-[1000] flex flex-col gap-2">
          <button
            type="button"
            onClick={handleRecenter}
            className="bg-white/95 dark:bg-[#1E293B]/95 text-slate-800 dark:text-[#F8FAFC] p-2.5 rounded-xl shadow-lg border border-slate-200 dark:border-[#334155] active:scale-95 transition"
            title="Centralizar rota"
          >
            <Crosshair className="w-4 h-4 text-[#10B981]" />
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="bg-white/95 dark:bg-[#1E293B]/95 text-slate-800 dark:text-[#F8FAFC] p-2.5 rounded-xl shadow-lg border border-slate-200 dark:border-[#334155] active:scale-95 transition"
            aria-label="Tela cheia"
            title="Tela cheia"
          >
            {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}

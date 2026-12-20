/**
 * 🧠 Cérebro Geográfico — Mapa de Calor Real (Leaflet)
 * Funciona em qualquer cidade/bairro com dados reais de entregas e insucessos:
 * - Camada 🔥 Concentração (onde há mais volume de pacotes/prédios)
 * - Camada 🚨 Insucessos (endereços com falhas e motivos)
 * - Ranking de Top Ruas e Endereços Problemáticos clicáveis para focar no mapa
 */
import React, { useState, useEffect, useMemo } from 'react';
import { MapContainer, TileLayer, CircleMarker, Popup, GeoJSON, Marker, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  MapPin,
  Flame,
  AlertTriangle,
  RefreshCw,
  TrendingUp,
  CheckCircle2,
  Navigation,
} from 'lucide-react';
import { fetchWithAuth } from './api_client';
import { CARTO_VOYAGER_TILES } from './lib/mapTiles';
import { zonaSulGeoData } from './data/zonaSulGeoData';

// Coordenadas visuais limpas de cada bairro para evitar encavalamento de rótulos
const BAIRRO_LABEL_OVERRIDES = {
  'Leme': [-22.9612, -43.1672],
  'Flamengo': [-22.9345, -43.1730],
  'Laranjeiras': [-22.9365, -43.1915],
  'Catete': [-22.9265, -43.1775],
  'Glória': [-22.9185, -43.1755],
  'Cosme Velho': [-22.9425, -43.1995],
  'Botafogo': [-22.9525, -43.1855],
  'Urca': [-22.9510, -43.1645],
  'Humaitá': [-22.9565, -43.1995],
  'Copacabana': [-22.9715, -43.1865],
  'Lagoa': [-22.9715, -43.2105],
  'Jardim Botânico': [-22.9645, -43.2255],
  'Ipanema': [-22.9845, -43.2045],
  'Leblon': [-22.9845, -43.2245],
  'Gávea': [-22.9785, -43.2375],
  'Rocinha': [-22.9885, -43.2485],
  'Vidigal': [-22.9945, -43.2365],
  'São Conrado': [-22.9920, -43.2640],
};

function getFeatureCentroid(feature) {
  const name = feature?.properties?.name || '';
  if (BAIRRO_LABEL_OVERRIDES[name]) return BAIRRO_LABEL_OVERRIDES[name];
  const ring = feature?.geometry?.coordinates?.[0] || [];
  if (!ring.length) return null;
  let sumLat = 0;
  let sumLng = 0;
  ring.forEach(([lng, lat]) => {
    sumLat += Number(lat);
    sumLng += Number(lng);
  });
  return [sumLat / ring.length, sumLng / ring.length];
}

// Bounds completos da Zona Sul (com foco bem ajustado na faixa urbana)
const ZONA_SUL_BOUNDS = (() => {
  const pts = [];
  (zonaSulGeoData.features || []).forEach((f) => {
    const ring = f?.geometry?.coordinates?.[0] || [];
    ring.forEach(([lng, lat]) => pts.push([Number(lat), Number(lng)]));
  });
  return pts.length > 0 ? L.latLngBounds(pts) : null;
})();

function makeBairroLabelIcon(name, volume) {
  const countHtml = volume > 0
    ? `<span style="margin-left:3px;color:#059669;font-weight:900;">(${volume})</span>`
    : '';
  return L.divIcon({
    className: 'bairro-overlay-label',
    html: `<div style="
      pointer-events:none;
      display:inline-flex;
      align-items:center;
      white-space:nowrap;
      color:#0F172A;
      font-size:10px;
      font-weight:800;
      text-transform:uppercase;
      letter-spacing:0.04em;
      text-shadow:
        -1.5px -1.5px 0 rgba(255,255,255,0.95),
         1.5px -1.5px 0 rgba(255,255,255,0.95),
        -1.5px  1.5px 0 rgba(255,255,255,0.95),
         1.5px  1.5px 0 rgba(255,255,255,0.95),
         0 0 6px rgba(255,255,255,0.95);
      transform:translate(-50%, -50%);
    ">${name}${countHtml}</div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function HeatmapViewportController({ focusTarget }) {
  const map = useMap();

  useEffect(() => {
    const t = setTimeout(() => {
      try {
        map.invalidateSize({ animate: false });
        if (focusTarget?.lat && focusTarget?.lng) {
          map.setView([focusTarget.lat, focusTarget.lng], 16, { animate: true });
        } else if (ZONA_SUL_BOUNDS && ZONA_SUL_BOUNDS.isValid()) {
          map.fitBounds(ZONA_SUL_BOUNDS, { padding: [4, 4], maxZoom: 13.75 });
          // Se o zoom ainda ficou muito distante (< 12.75), aproxima para 13 no centro da Zona Sul
          if (map.getZoom() < 12.75) {
            map.setView([-22.962, -43.208], 13, { animate: false });
          }
        }
      } catch {}
    }, 120);
    return () => clearTimeout(t);
  }, [focusTarget, map]);

  return null;
}

export default function HeatmapView() {
  const [days, setDays] = useState(30);
  const [layerMode, setLayerMode] = useState('concentration'); // 'concentration' | 'failures'
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState(null);
  const [focusTarget, setFocusTarget] = useState(null);

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchWithAuth(`/api/analytics/heatmap?days=${days}`);
      if (!res.ok) throw new Error('Falha ao carregar mapa de calor');
      const json = await res.json();
      setData(json);
      setFocusTarget(null);
    } catch (err) {
      setError(err.message || 'Erro ao carregar dados do Cérebro Geográfico');
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [days]);

  const concentrationPoints = data?.concentration_points || [];
  const failurePoints = data?.failure_heatmap || [];
  const hotStreets = data?.hot_streets || [];
  const problemAddresses = data?.problem_addresses || [];

  const activePoints = useMemo(
    () => (layerMode === 'failures' ? failurePoints : concentrationPoints),
    [layerMode, failurePoints, concentrationPoints]
  );

  const maxVolume = useMemo(
    () => Math.max(1, ...concentrationPoints.map((p) => p.total || 1)),
    [concentrationPoints]
  );

  const bairroStatsMap = useMemo(() => {
    const map = {};
    (data?.neighborhood_stats || []).forEach((n) => {
      map[(n.name || '').toLowerCase()] = n;
    });
    return map;
  }, [data]);

  const bairroLabels = useMemo(() => {
    return (zonaSulGeoData.features || [])
      .map((f) => {
        const name = f?.properties?.name || '';
        const center = getFeatureCentroid(f);
        if (!name || !center) return null;
        const st = bairroStatsMap[name.toLowerCase()];
        return { name, center, volume: st?.volume || 0 };
      })
      .filter(Boolean);
  }, [bairroStatsMap]);

  const totalPackages = data?.total_packages ?? data?.total_deliveries ?? 0;
  const totalStops = data?.total_stops ?? 0;
  const totalDelivered = data?.total_delivered || 0;
  const totalFailed = data?.total_failed || 0;
  const uniqueLocations = data?.unique_locations || concentrationPoints.length || 0;
  const resolvedCount = totalDelivered + totalFailed;
  const successRate =
    data?.success_rate ?? (resolvedCount > 0 ? Math.round((totalDelivered / resolvedCount) * 100) : 0);

  return (
    <div className="max-w-6xl mx-auto space-y-4 pb-24 animate-fade-in">
      {/* Cabeçalho Radar Urbano */}
      <div className="card-premium p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-[#0F172A] via-[#1E293B] to-emerald-950 border border-emerald-500/30 flex items-center justify-center text-[#10B981] shadow-md">
            <MapPin size={22} />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-black text-gray-900 dark:text-white flex items-center gap-2">
              Cérebro Geográfico
              <span className="w-2 h-2 rounded-full bg-[#10B981] animate-pulse" />
            </h1>
            <p className="text-xs text-gray-500 dark:text-[#94A3B8]">
              Mapa de calor real das suas entregas e pontos de insucesso
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex bg-slate-100 dark:bg-[#0F172A] p-1 rounded-xl border border-slate-200 dark:border-[#334155]">
            {[7, 15, 30, 90].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition ${
                  days === d
                    ? 'bg-[#10B981] text-[#0F172A] shadow-sm'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                {d}d
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="p-2.5 rounded-xl bg-slate-100 dark:bg-[#1E293B] border border-slate-200 dark:border-[#334155] text-slate-600 dark:text-slate-300"
            title="Atualizar mapa"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-rose-50 dark:bg-rose-900/20 border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 p-3 rounded-xl text-xs font-bold">
          ❌ {error}
        </div>
      )}

      {/* KPIs Reais */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="card-premium p-3.5">
          <p className="text-[11px] font-bold uppercase text-slate-400">Pacotes ({days}d)</p>
          <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums mt-0.5">{totalPackages}</p>
          <p className="text-[11px] text-[#10B981] font-bold mt-0.5">{totalDelivered} entregues</p>
        </div>
        <div className="card-premium p-3.5">
          <p className="text-[11px] font-bold uppercase text-slate-400">Paradas</p>
          <p className="text-2xl font-black text-[#10B981] tabular-nums mt-0.5">{totalStops || uniqueLocations}</p>
          <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] mt-0.5">{uniqueLocations} locais únicos</p>
        </div>
        <div className="card-premium p-3.5">
          <p className="text-[11px] font-bold uppercase text-slate-400">Taxa de Sucesso</p>
          <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">{successRate}%</p>
        </div>
        <div className="card-premium p-3.5">
          <p className="text-[11px] font-bold uppercase text-slate-400">Insucessos</p>
          <p className="text-2xl font-black text-rose-500 tabular-nums mt-0.5">{totalFailed}</p>
        </div>
      </div>

      {/* Seletor de Camada + Mapa Real Leaflet */}
      <div className="card-premium p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex bg-slate-100 dark:bg-[#0F172A] p-1 rounded-xl border border-slate-200 dark:border-[#334155]">
            <button
              type="button"
              onClick={() => {
                setLayerMode('concentration');
                setFocusTarget(null);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition ${
                layerMode === 'concentration'
                  ? 'bg-[#10B981] text-[#0F172A] shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <Flame size={14} /> Concentração ({concentrationPoints.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setLayerMode('failures');
                setFocusTarget(null);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition ${
                layerMode === 'failures'
                  ? 'bg-rose-500 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <AlertTriangle size={14} /> Insucessos ({failurePoints.length})
            </button>
          </div>

          {focusTarget && (
            <button
              type="button"
              onClick={() => setFocusTarget(null)}
              className="text-xs font-bold text-[#10B981] hover:underline flex items-center gap-1"
            >
              <Navigation size={12} /> Ver região inteira
            </button>
          )}
        </div>

        <div
          className="rounded-2xl overflow-hidden border border-slate-200 dark:border-[#334155] relative"
          style={{ height: 'min(58dvh, 460px)', minHeight: '320px' }}
        >
          {loading ? (
            <div className="h-full flex items-center justify-center bg-slate-100 dark:bg-[#0F172A] text-xs font-bold text-slate-500 animate-pulse">
              Carregando pontos reais...
            </div>
          ) : activePoints.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center bg-slate-100 dark:bg-[#0F172A] p-6 text-center">
              <MapPin size={32} className="text-slate-400 mb-2" />
              <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                {layerMode === 'failures'
                  ? 'Nenhum insucesso registrado neste período 🎉'
                  : 'Nenhuma entrega com GPS registrada neste período'}
              </p>
            </div>
          ) : (
            <MapContainer
              center={[-22.962, -43.208]}
              zoom={13}
              zoomSnap={0.25}
              zoomDelta={0.5}
              style={{ height: '100%', width: '100%' }}
              attributionControl={false}
            >
              <TileLayer url={CARTO_VOYAGER_TILES} maxZoom={19} />
              <HeatmapViewportController focusTarget={focusTarget} />

              {/* Fronteiras dos Bairros da Zona Sul */}
              <GeoJSON
                data={zonaSulGeoData}
                style={(feature) => {
                  const bName = (feature?.properties?.name || '').toLowerCase();
                  const st = bairroStatsMap[bName];
                  const hasVol = (st?.volume || 0) > 0;
                  return {
                    color: hasVol ? '#059669' : '#475569',
                    weight: 2,
                    opacity: 0.85,
                    fillColor: hasVol ? '#10B981' : '#334155',
                    fillOpacity: hasVol ? 0.1 : 0.04,
                  };
                }}
              />

              {/* Nomes dos Bairros sempre sobrepostos */}
              {bairroLabels.map((b) => (
                <Marker
                  key={`lbl-${b.name}`}
                  position={b.center}
                  icon={makeBairroLabelIcon(b.name, b.volume)}
                  interactive={false}
                  zIndexOffset={1000}
                />
              ))}

              {layerMode === 'concentration'
                ? concentrationPoints.map((pt, idx) => {
                    const ratio = pt.total / maxVolume;
                    const radius = Math.min(26, Math.max(7, 7 + ratio * 18));
                    const color =
                      pt.failed > 0 && pt.failed >= pt.delivered
                        ? '#F43F5E'
                        : ratio >= 0.55
                        ? '#F59E0B'
                        : '#10B981';
                    return (
                      <CircleMarker
                        key={`${pt.lat}-${pt.lng}-${idx}`}
                        center={[pt.lat, pt.lng]}
                        radius={radius}
                        pathOptions={{
                          color,
                          fillColor: color,
                          fillOpacity: 0.48,
                          weight: 1.5,
                        }}
                      >
                        <Popup>
                          <div className="text-xs space-y-1 min-w-[170px]">
                            <p className="font-bold text-slate-900">{pt.address}</p>
                            <p className="text-slate-500">{pt.neighborhood}</p>
                            <div className="flex items-center gap-2 pt-1 font-bold">
                              <span className="text-emerald-700">📦 {pt.total} pcts</span>
                              <span>• {pt.success_rate}% sucesso</span>
                            </div>
                            {pt.failed > 0 && (
                              <p className="text-rose-600 font-bold">
                                ❌ {pt.failed} falha(s) ({pt.top_reason})
                              </p>
                            )}
                          </div>
                        </Popup>
                      </CircleMarker>
                    );
                  })
                : failurePoints.map((pt, idx) => (
                    <CircleMarker
                      key={`fail-${pt.lat}-${pt.lng}-${idx}`}
                      center={[pt.lat, pt.lng]}
                      radius={Math.min(24, Math.max(9, 8 + (pt.count || 1) * 3))}
                      pathOptions={{
                        color: '#E11D48',
                        fillColor: '#F43F5E',
                        fillOpacity: 0.55,
                        weight: 2,
                      }}
                    >
                      <Popup>
                        <div className="text-xs space-y-1 min-w-[170px]">
                          <p className="font-bold text-slate-900">{pt.address}</p>
                          <p className="text-rose-600 font-black">
                            ❌ {pt.count} insucesso(s) de {pt.total} entrega(s)
                          </p>
                          <p className="text-slate-600">Motivo: {pt.reason}</p>
                        </div>
                      </Popup>
                    </CircleMarker>
                  ))}
            </MapContainer>
          )}
        </div>
      </div>

      {/* Painéis Práticos: Top Ruas + Endereços Problemáticos */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Top Ruas */}
        <div className="card-premium p-4 space-y-3">
          <div className="flex items-center gap-2">
            <TrendingUp size={16} className="text-[#10B981]" />
            <h2 className="font-black text-sm text-slate-900 dark:text-white">
              🔥 Top Ruas com Mais Volume
            </h2>
          </div>

          {hotStreets.length === 0 ? (
            <p className="text-xs text-slate-500">Sem dados suficientes neste período.</p>
          ) : (
            <div className="space-y-1.5 max-h-72 overflow-y-auto">
              {hotStreets.map((st, idx) => (
                <button
                  key={`${st.street}-${idx}`}
                  type="button"
                  onClick={() => {
                    setLayerMode('concentration');
                    setFocusTarget({ lat: st.lat, lng: st.lng, ts: Date.now() });
                  }}
                  className="w-full text-left p-2.5 rounded-xl bg-slate-50 dark:bg-[#0F172A]/70 hover:border-[#10B981] border border-slate-200 dark:border-[#334155] flex items-center justify-between gap-2 transition"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                      {idx + 1}. {st.street}
                    </p>
                    <p className="text-[10px] text-slate-500">{st.neighborhood}</p>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <span className="text-xs font-black text-[#10B981] tabular-nums">
                      {st.total} pcts
                    </span>
                    {st.failed > 0 && (
                      <p className="text-[10px] font-bold text-rose-500">{st.failed} falha(s)</p>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Endereços com Mais Insucesso */}
        <div className="card-premium p-4 space-y-3">
          <div className="flex items-center gap-2">
            <AlertTriangle size={16} className="text-rose-500" />
            <h2 className="font-black text-sm text-slate-900 dark:text-white">
              🚨 Pontos que Mais Dão Problema
            </h2>
          </div>

          {problemAddresses.length === 0 ? (
            <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400 font-semibold py-4">
              <CheckCircle2 size={16} />
              <span>Nenhum ponto problemático recorrente neste período!</span>
            </div>
          ) : (
            <div className="space-y-1.5 max-h-72 overflow-y-auto">
              {problemAddresses.map((pt, idx) => (
                <button
                  key={`prob-${idx}`}
                  type="button"
                  onClick={() => {
                    setLayerMode('failures');
                    setFocusTarget({ lat: pt.lat, lng: pt.lng, ts: Date.now() });
                  }}
                  className="w-full text-left p-2.5 rounded-xl bg-rose-50/60 dark:bg-rose-950/20 hover:border-rose-500 border border-rose-200 dark:border-rose-900/40 flex items-center justify-between gap-2 transition"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                      {pt.address}
                    </p>
                    <p className="text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                      Motivo: {pt.reason}
                    </p>
                  </div>
                  <span className="text-xs font-black text-rose-600 dark:text-rose-400 flex-shrink-0 tabular-nums">
                    {pt.count}x
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

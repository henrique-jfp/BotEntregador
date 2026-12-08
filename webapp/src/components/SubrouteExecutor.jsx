import React, { useState, useEffect, useMemo } from 'react';
import {
  ArrowLeft, CheckCircle2, XCircle, RotateCcw, Navigation, MapPin, ChevronDown, ChevronUp,
} from 'lucide-react';
import SoloRouteMap from './SoloRouteMap';
import { fetchWithAuth } from '../api_client';

const FAILURE_REASONS = [
  'Cliente ausente',
  'Endereço não encontrado',
  'Recusado pelo cliente',
  'Local fechado',
  'Outro motivo',
];

/**
 * Execução direta de uma subrota do Romaneio pelo Admin, no mesmo estilo fluido
 * da Rota Rápida (mapa interativo + lista ordenada + Waze/Google Maps + Entregue/Falha).
 */
export default function SubrouteExecutor({
  sessionId,
  sessionName,
  route,
  routeIndex,
  baseLat,
  baseLng,
  onBack,
  onRouteUpdated,
  onSubrouteCompleted,
  onAllRoutesCompleted,
}) {
  const [currentRoute, setCurrentRoute] = useState(route);
  const [busyStopId, setBusyStopId] = useState(null);
  const [failingStopId, setFailingStopId] = useState(null);
  const [showMap, setShowMap] = useState(true);
  const [selectedStopIndex, setSelectedStopIndex] = useState(null);

  useEffect(() => {
    setCurrentRoute(route);
  }, [route]);

  const stops = useMemo(() => {
    const raw = currentRoute?.stops || currentRoute?.points_sample || [];
    return raw.map((s, idx) => ({
      index: s.index || idx + 1,
      id: s.package_id || s.id || String(idx + 1),
      address: s.address || '',
      bairro: s.bairro || '',
      cep: s.cep || '',
      lat: s.lat,
      lng: s.lng,
      status: s.status || 'pending',
      failure_reason: s.failure_reason || null,
    }));
  }, [currentRoute]);

  const nextPendingStop = useMemo(
    () => stops.find((s) => s.status === 'pending') || null,
    [stops]
  );

  const deliveredCount = stops.filter((s) => s.status === 'delivered').length;
  const failedCount = stops.filter((s) => s.status === 'failed').length;
  const totalCount = stops.length;
  const doneCount = deliveredCount + failedCount;
  const progressPct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;

  // Adapta objeto para o SoloRouteMap reutilizar exatamente o mesmo mapa interativo
  const mapRouteAdapter = useMemo(() => ({
    id: currentRoute?.route_id || currentRoute?.id,
    start_lat: baseLat || -22.9068,
    start_lng: baseLng || -43.1729,
    start_address: 'Base',
    stops: stops.filter((s) => s.lat && s.lng),
    route_geometry: currentRoute?.geometry || currentRoute?.route_geometry || null,
  }), [currentRoute, baseLat, baseLng, stops]);

  const openGoogleMaps = (stop) => {
    const dest = stop.lat && stop.lng ? `${stop.lat},${stop.lng}` : encodeURIComponent(stop.address);
    window.open(`https://www.google.com/maps/dir/?api=1&destination=${dest}`, '_blank');
  };

  const openWaze = (stop) => {
    const url = stop.lat && stop.lng
      ? `https://waze.com/ul?ll=${stop.lat},${stop.lng}&navigate=yes`
      : `https://waze.com/ul?q=${encodeURIComponent(stop.address)}&navigate=yes`;
    window.open(url, '_blank');
  };

  const handleMarkStop = async (stop, status, failureReason = null) => {
    setBusyStopId(stop.id);
    try {
      const res = await fetchWithAuth(
        `/api/session/${sessionId}/routes/${currentRoute.route_id || currentRoute.id}/stop`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            package_id: String(stop.id),
            status,
            failure_reason: failureReason,
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || 'Erro ao atualizar parada');
      }

      setFailingStopId(null);
      setCurrentRoute(data.route);
      if (onRouteUpdated) onRouteUpdated(data.route, data.session_summary);

      if (data.all_routes_completed) {
        // TODAS as subrotas da sessão terminaram -> dispara modal financeiro
        if (onAllRoutesCompleted) onAllRoutesCompleted(data.session_summary);
      } else if (data.route_completed) {
        // Só esta subrota terminou -> fecha temporariamente e volta para escolher a próxima
        if (onSubrouteCompleted) onSubrouteCompleted(data.route, data.session_summary);
      }
    } catch (err) {
      alert(err.message || 'Falha ao salvar status da parada');
    } finally {
      setBusyStopId(null);
    }
  };

  return (
    <div className="space-y-4 pb-24 animate-fade-in">
      {/* Top Bar */}
      <div className="bg-white dark:bg-[#1E293B] rounded-2xl p-4 border border-gray-200 dark:border-[#334155] shadow-sm space-y-3">
        <div className="flex items-center justify-between gap-2">
          <button
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-sm font-bold text-gray-600 dark:text-gray-300 hover:text-blue-600 px-2.5 py-1.5 rounded-lg bg-gray-100 dark:bg-gray-700"
          >
            <ArrowLeft size={16} /> Voltar às Subrotas
          </button>
          <span
            className="text-xs font-black text-white px-3 py-1 rounded-full shadow-sm"
            style={{ backgroundColor: currentRoute?.color || '#3b82f6' }}
          >
            Rota {routeIndex + 1}
          </span>
        </div>

        <div>
          <p className="text-xs font-bold text-gray-400 uppercase">{sessionName || 'Romaneio'}</p>
          <div className="flex items-center justify-between mt-1">
            <h3 className="text-lg font-black text-gray-900 dark:text-white">
              {doneCount}/{totalCount} pacotes ({progressPct}%)
            </h3>
            <div className="flex items-center gap-2 text-xs font-bold">
              <span className="text-emerald-600">✓ {deliveredCount}</span>
              <span className="text-red-500">✕ {failedCount}</span>
            </div>
          </div>
          <div className="w-full h-2.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden mt-2">
            <div
              className="h-full bg-gradient-to-r from-emerald-500 to-teal-500 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Mapa Interativo (mesmo da Rota Rápida) */}
      <div className="bg-white dark:bg-[#1E293B] rounded-2xl border border-gray-200 dark:border-[#334155] overflow-hidden shadow-sm">
        <button
          type="button"
          onClick={() => setShowMap((v) => !v)}
          className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-bold text-gray-600 dark:text-gray-300 bg-gray-50 dark:bg-[#1E293B]/80 border-b border-gray-100 dark:border-[#334155]"
        >
          <span className="flex items-center gap-1.5">
            <MapPin size={14} className="text-blue-600" />
            Mapa da Subrota {routeIndex + 1}
          </span>
          {showMap ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
        {showMap && (
          <SoloRouteMap
            route={mapRouteAdapter}
            selectedStopIndex={selectedStopIndex || nextPendingStop?.index}
            onSelectStop={(idx) => setSelectedStopIndex(idx)}
          />
        )}
      </div>

      {/* Card Destaque: Próxima Parada */}
      {nextPendingStop && (
        <div className="bg-gradient-to-br from-[#0F172A] via-[#1E293B] to-emerald-950 border border-emerald-500/30 text-white rounded-2xl p-4 shadow-lg space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-black uppercase tracking-wider bg-white/20 px-2.5 py-0.5 rounded-full">
              Próxima Parada #{nextPendingStop.index}
            </span>
            {nextPendingStop.bairro && (
              <span className="text-xs font-bold text-blue-100">{nextPendingStop.bairro}</span>
            )}
          </div>
          <p className="font-bold text-base leading-snug">{nextPendingStop.address}</p>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => openWaze(nextPendingStop)}
              className="py-2.5 rounded-xl bg-white/15 hover:bg-white/25 font-bold text-xs flex items-center justify-center gap-1.5"
            >
              <Navigation size={14} /> Waze
            </button>
            <button
              type="button"
              onClick={() => openGoogleMaps(nextPendingStop)}
              className="py-2.5 rounded-xl bg-white/15 hover:bg-white/25 font-bold text-xs flex items-center justify-center gap-1.5"
            >
              <MapPin size={14} /> Google Maps
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              disabled={busyStopId === nextPendingStop.id}
              onClick={() => handleMarkStop(nextPendingStop, 'delivered')}
              className="py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-black text-sm flex items-center justify-center gap-1.5 shadow-md active:scale-95 transition-all"
            >
              <CheckCircle2 size={18} /> Entregue
            </button>
            <button
              type="button"
              disabled={busyStopId === nextPendingStop.id}
              onClick={() => setFailingStopId(failingStopId === nextPendingStop.id ? null : nextPendingStop.id)}
              className="py-3 rounded-xl bg-rose-500 hover:bg-rose-600 text-white font-black text-sm flex items-center justify-center gap-1.5 shadow-md active:scale-95 transition-all"
            >
              <XCircle size={18} /> Falhou
            </button>
          </div>

          {failingStopId === nextPendingStop.id && (
            <div className="bg-white/15 rounded-xl p-2.5 space-y-1.5">
              <p className="text-[11px] font-bold uppercase text-blue-100">Selecione o motivo:</p>
              <div className="flex flex-wrap gap-1.5">
                {FAILURE_REASONS.map((reason) => (
                  <button
                    key={reason}
                    type="button"
                    onClick={() => handleMarkStop(nextPendingStop, 'failed', reason)}
                    className="text-xs font-bold px-2.5 py-1.5 rounded-lg bg-white text-rose-700 hover:bg-rose-50"
                  >
                    {reason}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Lista Completa de Paradas */}
      <div className="space-y-2">
        <h4 className="text-xs font-black uppercase text-gray-500 dark:text-gray-400 px-1">
          Todas as Paradas ({totalCount})
        </h4>
        {stops.map((stop) => {
          const isDone = stop.status === 'delivered';
          const isFailed = stop.status === 'failed';
          return (
            <div
              key={stop.id}
              onClick={() => setSelectedStopIndex(stop.index)}
              className={`rounded-xl p-3 border transition-all ${
                isDone
                  ? 'bg-emerald-50/70 dark:bg-emerald-900/15 border-emerald-200 dark:border-emerald-800/40 opacity-75'
                  : isFailed
                  ? 'bg-red-50/70 dark:bg-red-900/15 border-red-200 dark:border-red-800/40 opacity-80'
                  : 'bg-white dark:bg-[#1E293B] border-gray-200 dark:border-[#334155]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5 min-w-0">
                  <span
                    className={`w-6 h-6 rounded-full text-xs font-black flex items-center justify-center flex-shrink-0 mt-0.5 ${
                      isDone
                        ? 'bg-emerald-500 text-white'
                        : isFailed
                        ? 'bg-red-500 text-white'
                        : 'bg-blue-600 text-white'
                    }`}
                  >
                    {stop.index}
                  </span>
                  <div className="min-w-0">
                    <p className={`text-sm font-bold leading-snug ${isDone ? 'line-through text-gray-500' : 'text-gray-900 dark:text-white'}`}>
                      {stop.address}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] text-gray-500">
                      {stop.bairro && <span>{stop.bairro}</span>}
                      {isFailed && stop.failure_reason && (
                        <span className="text-red-600 font-bold">• {stop.failure_reason}</span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Ações rápidas */}
                <div className="flex items-center gap-1 flex-shrink-0">
                  {stop.status === 'pending' ? (
                    <>
                      <button
                        type="button"
                        disabled={busyStopId === stop.id}
                        onClick={(e) => { e.stopPropagation(); handleMarkStop(stop, 'delivered'); }}
                        className="p-2 rounded-lg bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-200"
                        title="Marcar entregue"
                      >
                        <CheckCircle2 size={16} />
                      </button>
                      <button
                        type="button"
                        disabled={busyStopId === stop.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFailingStopId(failingStopId === stop.id ? null : stop.id);
                        }}
                        className="p-2 rounded-lg bg-rose-100 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 hover:bg-rose-200"
                        title="Marcar falha"
                      >
                        <XCircle size={16} />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={busyStopId === stop.id}
                      onClick={(e) => { e.stopPropagation(); handleMarkStop(stop, 'pending'); }}
                      className="p-2 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200"
                      title="Desfazer (voltar para pendente)"
                    >
                      <RotateCcw size={15} />
                    </button>
                  )}
                </div>
              </div>

              {failingStopId === stop.id && stop.id !== nextPendingStop?.id && (
                <div className="mt-2 pt-2 border-t border-gray-100 dark:border-[#334155] flex flex-wrap gap-1.5">
                  {FAILURE_REASONS.map((reason) => (
                    <button
                      key={reason}
                      type="button"
                      onClick={(e) => { e.stopPropagation(); handleMarkStop(stop, 'failed', reason); }}
                      className="text-[11px] font-bold px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800"
                    >
                      {reason}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MapContainer, TileLayer, Polyline, Marker, Circle, Popup, useMap } from 'react-leaflet'
import { Maximize2, LocateFixed } from 'lucide-react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { CARTO_VOYAGER_TILES, computeSmartRouteBoundsPoints } from '../lib/mapTiles'

function FitBoundsHelper({ points, fitTriggerRef }) {
  const map = useMap()

  const doFit = useCallback(() => {
    if (!map || !points || points.length === 0) return
    map.invalidateSize()
    try {
      const bounds = L.latLngBounds(points)
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [42, 42], animate: false })
      }
    } catch {}
  }, [map, points])

  useEffect(() => {
    if (fitTriggerRef) fitTriggerRef.current = doFit
    const t1 = setTimeout(doFit, 80)
    const t2 = setTimeout(doFit, 450)
    return () => {
      clearTimeout(t1)
      clearTimeout(t2)
    }
  }, [doFit, fitTriggerRef])

  return null
}

function CenterUserHelper({ centerUserTriggerRef, userPos }) {
  const map = useMap()
  useEffect(() => {
    if (!centerUserTriggerRef) return
    centerUserTriggerRef.current = () => {
      if (map && userPos) {
        map.flyTo([userPos.lat, userPos.lng], Math.max(map.getZoom(), 16), { duration: 0.5 })
      }
    }
  }, [map, userPos, centerUserTriggerRef])
  return null
}

function makeUserLocationIcon() {
  return L.divIcon({
    className: 'solo-user-gps-pin',
    html: `<div style="position:relative;width:20px;height:20px;display:flex;align-items:center;justify-content:center">
      <span style="position:absolute;inset:-6px;border-radius:50%;background:rgba(37,99,235,0.28);animation:pulse 1.8s infinite"></span>
      <span style="width:14px;height:14px;border-radius:50%;background:#2563EB;border:2.5px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.45)"></span>
    </div>`,
    iconSize: [20, 20],
    iconAnchor: [10, 10],
  })
}

function makeStartIcon() {
  return L.divIcon({
    className: 'solo-map-pin',
    html: `<div style="background:#059669;color:#fff;font-weight:900;font-size:10px;padding:3px 8px;border-radius:999px;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.35);white-space:nowrap">INÍCIO</div>`,
    iconSize: [54, 22],
    iconAnchor: [27, 11],
  })
}

function makeEndIcon() {
  return L.divIcon({
    className: 'solo-map-pin',
    html: `<div style="background:#7c3aed;color:#fff;font-weight:900;font-size:10px;padding:3px 8px;border-radius:999px;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.35);white-space:nowrap">FIM</div>`,
    iconSize: [40, 22],
    iconAnchor: [20, 11],
  })
}

function makeStopIcon(index, status, isCurrent, packagesCount = 1) {
  const bg =
    status === 'delivered'
      ? '#10b981'
      : status === 'failed'
      ? '#f43f5e'
      : isCurrent
      ? '#4f46e5'
      : '#334155'
  const ring = isCurrent
    ? '0 0 0 4px rgba(79,70,229,0.35), 0 3px 8px rgba(0,0,0,0.4)'
    : '0 2px 6px rgba(0,0,0,0.35)'
  const pkgBadge =
    packagesCount > 1
      ? `<span style="position:absolute;top:-7px;right:-8px;min-width:17px;height:17px;padding:0 4px;border-radius:999px;background:#F59E0B;color:#0F172A;font-weight:900;font-size:10px;line-height:15px;text-align:center;border:1.5px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.35);">${packagesCount}</span>`
      : ''

  return L.divIcon({
    className: 'solo-map-pin',
    html: `<div style="position:relative;width:28px;height:28px;border-radius:50%;background:${bg};color:#fff;font-weight:900;font-size:12px;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:${ring}">${index}${pkgBadge}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  })
}

/**
 * Mapa interativo (react-leaflet) da Rota Rápida (Solo).
 * Altura inline explícita para garantir renderização em qualquer layout mobile/desktop.
 */
export default function SoloRouteMap({ route, nextStopIndex = null, selectedStopIndex = null, onSelectStop = null }) {
  const fitTriggerRef = useRef(null)
  const centerUserTriggerRef = useRef(null)
  const [userPos, setUserPos] = useState(null)

  // Rastreia posição GPS ao vivo enquanto o mapa estiver aberto na rota
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setUserPos({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy || 0,
        })
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    )
    return () => {
      try {
        navigator.geolocation.clearWatch(watchId)
      } catch {}
    }
  }, [])

  const { polylineCoords, boundsPoints, center, showEndPin } = useMemo(() => {
    if (!route) {
      return {
        polylineCoords: [],
        boundsPoints: [],
        center: [-22.9068, -43.1729],
        showEndPin: false,
      }
    }

    const stopCoords = (route.stops || [])
      .filter((s) => s.lat != null && s.lng != null)
      .map((s) => [Number(s.lat), Number(s.lng)])
    const startCoord =
      route.start_lat != null && route.start_lng != null
        ? [Number(route.start_lat), Number(route.start_lng)]
        : null
    const endCoord =
      route.end_lat != null && route.end_lng != null
        ? [Number(route.end_lat), Number(route.end_lng)]
        : null
    const pts = computeSmartRouteBoundsPoints(stopCoords, startCoord, endCoord)

    let poly = []
    if (route.route_geometry && Array.isArray(route.route_geometry.coordinates)) {
      poly = route.route_geometry.coordinates
        .filter((c) => Array.isArray(c) && c.length >= 2)
        .map(([lng, lat]) => [Number(lat), Number(lng)])
    } else if (Array.isArray(route.route_geometry) && route.route_geometry.length >= 2) {
      const [firstA, firstB] = route.route_geometry[0] || []
      const looksLikeLngLat = Math.abs(Number(firstA)) > 34 && Math.abs(Number(firstB)) <= 34
      poly = route.route_geometry
        .filter((c) => Array.isArray(c) && c.length >= 2)
        .map((c) => (looksLikeLngLat ? [Number(c[1]), Number(c[0])] : [Number(c[0]), Number(c[1])]))
    }
    if (poly.length < 2) {
      poly = pts
    }

    const hasEnd =
      route.end_lat != null &&
      route.end_lng != null &&
      (route.start_lat == null ||
        Math.abs(Number(route.end_lat) - Number(route.start_lat)) > 0.0001 ||
        Math.abs(Number(route.end_lng) - Number(route.start_lng)) > 0.0001)

    return {
      polylineCoords: poly,
      boundsPoints: pts,
      center: pts[0] || [-22.9068, -43.1729],
      showEndPin: hasEnd,
    }
  }, [route])

  if (!route) return null

  return (
    <div
      style={{ height: '300px', width: '100%', position: 'relative', zIndex: 1 }}
      className="rounded-2xl overflow-hidden border border-gray-200 dark:border-[#334155]"
    >
      <div className="absolute top-2.5 right-2.5 z-[400] flex flex-col gap-1.5 items-end">
        <button
          type="button"
          onClick={() => fitTriggerRef.current && fitTriggerRef.current()}
          title="Centralizar nas paradas"
          className="px-2.5 py-1.5 rounded-xl bg-white/95 dark:bg-[#0F172A]/95 text-gray-800 dark:text-white text-xs font-bold shadow-md border border-gray-200 dark:border-[#334155] flex items-center gap-1 hover:bg-emerald-50"
        >
          <Maximize2 size={13} /> Centralizar paradas
        </button>
        {userPos && (
          <button
            type="button"
            onClick={() => centerUserTriggerRef.current && centerUserTriggerRef.current()}
            title="Ir para minha localização atual"
            className="px-2.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-md flex items-center gap-1"
          >
            <LocateFixed size={13} /> Minha posição
          </button>
        )}
      </div>

      <MapContainer
        key={route.id}
        center={center}
        zoom={13}
        style={{ height: '100%', width: '100%' }}
        scrollWheelZoom={true}
        attributionControl={false}
      >
        <TileLayer url={CARTO_VOYAGER_TILES} maxZoom={19} />

        <FitBoundsHelper points={boundsPoints} fitTriggerRef={fitTriggerRef} />
        <CenterUserHelper centerUserTriggerRef={centerUserTriggerRef} userPos={userPos} />

        {polylineCoords.length >= 2 && (
          <Polyline
            positions={polylineCoords}
            pathOptions={{
              color: route.vehicle === 'bike' ? '#10b981' : '#4f46e5',
              weight: 4,
              opacity: 0.9,
            }}
          />
        )}

        {route.start_lat != null && route.start_lng != null && (
          <Marker position={[Number(route.start_lat), Number(route.start_lng)]} icon={makeStartIcon()}>
            <Popup>
              <div className="text-xs space-y-1">
                <p className="font-bold">Ponto de Partida</p>
                <p>{route.start_address}</p>
              </div>
            </Popup>
          </Marker>
        )}

        {(route.stops || []).map((stop) => {
          if (stop.lat == null || stop.lng == null) return null
          const activeTarget = selectedStopIndex ?? nextStopIndex
          const isCurrent = activeTarget === stop.index
          const pkgCount = Number(stop.packages_count || 1)
          return (
            <Marker
              key={stop.index}
              position={[Number(stop.lat), Number(stop.lng)]}
              icon={makeStopIcon(stop.index, stop.status, isCurrent, pkgCount)}
              zIndexOffset={isCurrent ? 500 : 100}
              eventHandlers={onSelectStop ? { click: () => onSelectStop(stop.index) } : undefined}
            >
              <Popup>
                <div className="text-xs space-y-1.5">
                  <p className="font-bold">
                    Parada #{stop.index}
                    {pkgCount > 1 ? ` • 📦 ${pkgCount} pacotes` : ''}
                  </p>
                  <p>{stop.address}</p>
                  <a
                    href={`https://waze.com/ul?ll=${stop.lat},${stop.lng}&navigate=yes`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-block px-2.5 py-1 rounded-lg bg-sky-400 text-slate-950 font-bold"
                  >
                    Abrir no Waze
                  </a>
                </div>
              </Popup>
            </Marker>
          )
        })}

        {showEndPin && (
          <Marker position={[Number(route.end_lat), Number(route.end_lng)]} icon={makeEndIcon()}>
            <Popup>
              <div className="text-xs space-y-1">
                <p className="font-bold">Destino Final</p>
                <p>{route.end_address}</p>
              </div>
            </Popup>
          </Marker>
        )}

        {userPos && (
          <>
            {userPos.accuracy > 0 && userPos.accuracy <= 150 && (
              <Circle
                center={[userPos.lat, userPos.lng]}
                radius={userPos.accuracy}
                pathOptions={{
                  color: '#2563EB',
                  fillColor: '#3B82F6',
                  fillOpacity: 0.12,
                  weight: 1,
                }}
              />
            )}
            <Marker
              position={[userPos.lat, userPos.lng]}
              icon={makeUserLocationIcon()}
              zIndexOffset={900}
            >
              <Popup>
                <div className="text-xs font-bold">📍 Você está aqui</div>
              </Popup>
            </Marker>
          </>
        )}
      </MapContainer>
    </div>
  )
}

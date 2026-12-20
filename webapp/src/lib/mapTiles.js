// Configuração centralizada de tiles CartoDB (lê VITE_CARTO_API_KEY no build)

const CARTO_KEY = (import.meta.env.VITE_CARTO_API_KEY || '').trim()

export const CARTO_VOYAGER_TILES = CARTO_KEY
  ? `https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png?key=${CARTO_KEY}`
  : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'

export const CARTO_LIGHT_TILES = CARTO_KEY
  ? `https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png?key=${CARTO_KEY}`
  : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'

export const CARTO_VOYAGER_VECTOR_STYLE = CARTO_KEY
  ? `https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json?key=${CARTO_KEY}`
  : ''

function haversineKm(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180
  const dLat = toRad(b[0] - a[0])
  const dLng = toRad(b[1] - a[1])
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, s)))
}

/**
 * Retorna os pontos para o `fitBounds` do mapa:
 * - Se o ponto de início/fim estiver perto da área de entregas (<= 1,8 km da parada mais próxima),
 *   inclui no enquadramento.
 * - Se estiver longe (ex.: saída do galpão em outro bairro), ignora a base no zoom e foca apenas nas paradas.
 */
export function computeSmartRouteBoundsPoints(stopsCoords, startCoord = null, endCoord = null) {
  const validStops = (stopsCoords || []).filter(
    (c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && (Math.abs(c[0]) > 0.01 || Math.abs(c[1]) > 0.01)
  )
  if (validStops.length === 0) {
    const fallback = []
    if (startCoord && Math.abs(startCoord[0]) > 0.01) fallback.push(startCoord)
    if (endCoord && Math.abs(endCoord[0]) > 0.01) fallback.push(endCoord)
    return fallback
  }

  const pts = [...validStops]
  const NEAR_THRESHOLD_KM = 1.8

  const isNearStops = (coord) => {
    if (!coord || !Number.isFinite(coord[0]) || !Number.isFinite(coord[1])) return false
    if (Math.abs(coord[0]) < 0.01 && Math.abs(coord[1]) < 0.01) return false
    return validStops.some((st) => haversineKm(coord, st) <= NEAR_THRESHOLD_KM)
  }

  if (isNearStops(startCoord)) pts.push(startCoord)
  if (isNearStops(endCoord)) pts.push(endCoord)
  return pts
}

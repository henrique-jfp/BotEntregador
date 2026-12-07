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

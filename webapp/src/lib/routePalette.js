// Paleta de sub-rotas/clusters "Radar Urbano" (Despachaí)
// Alto contraste em mapas claros e escuros, evitando vermelho puro (reservado para falhas/erros)
export const ROUTE_COLORS = [
  { id: 'emerald', hex: '#10B981', label: 'Esmeralda' },
  { id: 'cyan', hex: '#06B6D4', label: 'Ciano' },
  { id: 'violet', hex: '#8B5CF6', label: 'Violeta' },
  { id: 'amber', hex: '#F59E0B', label: 'Âmbar' },
  { id: 'sky', hex: '#38BDF8', label: 'Azul Céu' },
  { id: 'pink', hex: '#EC4899', label: 'Magenta' },
  { id: 'orange', hex: '#FB923C', label: 'Laranja' },
  { id: 'indigo', hex: '#818CF8', label: 'Índigo' },
];

export const normalizeRouteColor = (color) => {
  if (!color) return null;
  const match = ROUTE_COLORS.find((item) => item.hex.toLowerCase() === String(color).toLowerCase());
  return match ? match.hex : color;
};

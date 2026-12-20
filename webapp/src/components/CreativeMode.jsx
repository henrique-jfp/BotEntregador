import React, { useState, useMemo, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { MapContainer, TileLayer, Marker, Popup, Circle, useMap, useMapEvents, LayersControl } from 'react-leaflet';
import { CARTO_VOYAGER_TILES } from '../lib/mapTiles';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Filter,
  MapPin,
  CheckSquare,
  Square,
  Save,
  Palette,
  Layers,
  PaintBucket,
  Eye,
  EyeOff,
  Navigation2,
  Crosshair,
  ChevronDown,
  ChevronRight,
  List as ListIcon,
  Map as MapIcon,
  Search,
  Eraser,
  Undo2,
  Bike,
  Car,
  X,
  Lasso,
  CircleDot,
  MousePointerClick,
  Trash2,
  RotateCcw,
} from 'lucide-react';
import { fetchWithAuth } from '../api_client';
import { ROUTE_COLORS, normalizeRouteColor } from '../lib/routePalette';

/**
 * Cria ícone de marcador para uma Parada/Prédio.
 * Exibe a quantidade de pacotes quando houver mais de 1 pacote no mesmo endereço.
 */
const createStopMarkerIcon = (color, isSelected, count = 1, isMixed = false) => {
  const label = count > 1 ? String(count) : '';
  const size = count > 1 ? (isSelected ? 34 : 30) : (isSelected ? 26 : 22);
  const borderStyle = isMixed ? '2px dashed #FFF' : isSelected ? '3px solid #FFF' : '2px solid #FFF';
  return L.divIcon({
    html: `<div style="
      background-color: ${color || '#64748B'};
      border: ${borderStyle};
      box-shadow: ${isSelected ? '0 0 0 3px #10B981, 0 4px 10px rgba(0,0,0,0.45)' : '0 2px 5px rgba(0,0,0,0.4)'};
      border-radius: 50%;
      width: ${size}px;
      height: ${size}px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #FFFFFF;
      font-weight: 800;
      font-size: ${count > 99 ? '10px' : '11px'};
      line-height: 1;
      transition: transform 0.15s ease;
      transform: ${isSelected ? 'scale(1.12)' : 'scale(1)'};
    ">${label}</div>`,
    className: 'custom-stop-marker',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
};

function haversineDistance(coords1, coords2) {
  const R = 6371;
  const dLat = ((coords2.lat - coords1.lat) * Math.PI) / 180;
  const dLon = ((coords2.lng - coords1.lng) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((coords1.lat * Math.PI) / 180) *
      Math.cos((coords2.lat * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c * 1000;
}

/**
 * Extrai número do imóvel de forma robusta (evitando capturar CEP, bloco ou apto).
 */
function extractHouseNumber(addr) {
  if (!addr) return null;
  // Remove CEP antes para não confundir com número de casa
  const withoutCep = addr.replace(/\b\d{5}-?\d{3}\b/g, ' ');
  // Caso 1: número logo após vírgula (ex: "Rua Barata Ribeiro, 540")
  const afterComma = withoutCep.match(/,\s*(\d{1,5})\b/);
  if (afterComma) return parseInt(afterComma[1], 10);
  // Caso 2: pega trecho antes do primeiro traço/parêntese e usa o primeiro número válido
  const head = withoutCep.split(/\s+-\s+|\(/)[0];
  const match = head.match(/\b(\d{1,5})\b/);
  return match ? parseInt(match[1], 10) : null;
}

function normalizeStreet(street) {
  if (!street) return 'RUA DESCONHECIDA';
  let s = street
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  // Remove complementos após barra (ex: "Rua Professor Álvaro Rodrigues/ Easy Botafogo")
  s = s.replace(/\s*\/.*$/, '');
  s = s.replace(/\s*\(.*?\)/g, '').replace(/\(+/g, '');
  // Remove tipo de logradouro no início (com ou sem ponto, sem exigir espaço duplo)
  s = s.replace(
    /^(RUA|R\.?|AVENIDA|AV\.?|TRAVESSA|TRV\.?|TV\.?|PRACA|PCA\.?|PRC\.?|ALAMEDA|AL\.?|LADEIRA|LAD\.?|ESTRADA|EST\.?|BECO|VILA|RODOVIA|ROD\.?|LARGO|LGO\.?)(?:\s+|\.(?=\S|$))/i,
    ''
  );
  // Remove preposições soltas no início (ex: "DA", "DE", "DO")
  s = s.replace(/^(DO|DA|DE|DOS|DAS)\s+/i, '');
  // Remove abreviações comuns de título/logradouro no meio para evitar duplicidade
  s = s.replace(/\bPROF\.?\s+/g, 'PROFESSOR ');
  s = s.replace(/\bDR\.?\s+/g, 'DOUTOR ');
  s = s.replace(/\bVOL\.?\s+/g, 'VOLUNTARIOS ');
  s = s.replace(/\s+(Nº|N°|N\.|NUMERO|NO|N\s*|NUM|NR\.?)$/i, '');
  s = s.replace(/,\s*S\/N\.?$/i, '');
  s = s.replace(/\s+\d+.*$/, '');
  s = s.replace(/[^\w\s]/gi, ' ').replace(/\s+/g, ' ').trim();
  return s || 'RUA DESCONHECIDA';
}

function pointInPolygon(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersect =
      yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function MapUpdater({ center, zoom, bounds, visible, mapRef }) {
  const map = useMap();
  useEffect(() => {
    if (mapRef) mapRef.current = map;
  }, [map, mapRef]);

  useEffect(() => {
    const sync = () => {
      try {
        map.invalidateSize({ animate: false });
        if (bounds && bounds.isValid()) {
          map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
        } else if (center) {
          map.setView(center, zoom);
        }
      } catch {}
    };
    const t1 = setTimeout(sync, 80);
    const t2 = setTimeout(sync, 320);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [center, zoom, bounds, visible, map]);

  return null;
}

function MapRadiusClickHandler({ active, onPickCenter }) {
  useMapEvents({
    click(e) {
      if (active && onPickCenter) {
        onPickCenter({ lat: e.latlng.lat, lng: e.latlng.lng });
      }
    },
  });
  return null;
}

export default function CreativeMode({ sessionId, sessionBase, onSaved, initialBlank = false }) {
  const [packages, setPackages] = useState([]);
  const [undoStack, setUndoStack] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [toastMsg, setToastMsg] = useState('');

  // Ferramentas de pintura & veículo
  const [activeColor, setActiveColor] = useState(ROUTE_COLORS[0].hex); // hex ou 'eraser'
  const [defaultVehicle, setDefaultVehicle] = useState('bike'); // 'bike' (contramão) | 'car'
  const [returnToBase, setReturnToBase] = useState(false); // true = fecha laço retornando à base
  const [mapTool, setMapTool] = useState('brush'); // 'brush' | 'lasso' | 'radius' | 'inspect'
  const [selectedIds, setSelectedIds] = useState(new Set());

  // Raio interativo no mapa
  const [radiusCenter, setRadiusCenter] = useState(null); // { lat, lng }
  const [radiusMeters, setRadiusMeters] = useState(300);

  // Desenho do laço no mapa
  const [lassoPoints, setLassoPoints] = useState([]); // [{x, y}]
  const isDrawingRef = useRef(false);
  const mapInstanceRef = useRef(null);

  // Filtros & Agrupamento
  const [showFiltersDrawer, setShowFiltersDrawer] = useState(false);
  const [groupMode, setGroupMode] = useState('bairro'); // 'bairro' | 'street' | 'stop' | 'cep' | 'none'
  const [searchTerm, setSearchTerm] = useState('');
  const [colorFilter, setColorFilter] = useState('all'); // 'all' | 'unassigned' | 'assigned' | hex
  const [selectedBairros, setSelectedBairros] = useState(new Set());
  const [selectedStreets, setSelectedStreets] = useState(new Set());
  const [numberSideFilter, setNumberSideFilter] = useState('all'); // 'all' | 'even' | 'odd'
  const [minNumber, setMinNumber] = useState('');
  const [maxNumber, setMaxNumber] = useState('');
  const [minStopPackages, setMinStopPackages] = useState(1);
  const [hiddenGroups, setHiddenGroups] = useState(new Set());
  const [collapsedGroups, setCollapsedGroups] = useState(new Set());

  // Controle de tela mobile: abre direto no Mapa para quebrar visualmente
  const [mobileView, setMobileView] = useState('map'); // 'map' | 'list'
  const listRef = useRef({});
  const toastTimerRef = useRef(null);

  const showToast = (msg) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(''), 2800);
  };

  useEffect(() => {
    if (sessionId) {
      loadPackages();
    }
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [sessionId, initialBlank]);

  const loadPackages = async () => {
    setLoading(true);
    setError(null);
    try {
      const mapRes = await fetchWithAuth(`/map/realtime/${sessionId}`);
      if (!mapRes.ok) {
        throw new Error(`Erro ao carregar dados do mapa: ${mapRes.statusText}`);
      }
      const mapData = await mapRes.json();

      if (mapData.points) {
        const pkgs = mapData.points.map((p) => {
          const addr = p.address || '';
          const number = extractHouseNumber(addr);
          const bairro = (p.bairro || 'Sem Bairro').toUpperCase();
          let cep = p.cep || 'Sem CEP';
          if (cep === 'Sem CEP') {
            const cepMatch = addr.match(/\b\d{5}-?\d{3}\b/);
            if (cepMatch) cep = cepMatch[0];
          }
          const parts = addr.split(',');
          const rawStreet = parts.length >= 2 ? parts[0].trim() : addr.replace(/\s+\d+.*$/, '').trim();
          const cleanStreet = normalizeStreet(rawStreet);
          const stopKey = `${cleanStreet}|${number ?? addr.toUpperCase()}`;

          return {
            ...p,
            package_id: p.package_id || p.id,
            street: cleanStreet,
            number,
            bairro,
            cep,
            stopKey,
            assignedColor:
              !initialBlank && p.route_id !== 'unassigned' ? normalizeRouteColor(p.route_color) : null,
            assignedRouteId: !initialBlank && p.route_id !== 'unassigned' ? p.route_id : null,
          };
        });
        setPackages(pkgs);
        setUndoStack([]);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // Salva snapshot antes de alterações de pintura para permitir Desfazer
  const applyPackagesUpdate = (updaterFn) => {
    setPackages((prev) => {
      const snapshot = prev.map((p) => ({ id: p.id, assignedColor: p.assignedColor, assignedRouteId: p.assignedRouteId }));
      setUndoStack((st) => [...st.slice(-14), snapshot]);
      return updaterFn(prev);
    });
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const last = undoStack[undoStack.length - 1];
    const mapColor = new Map(last.map((item) => [item.id, item]));
    setPackages((prev) =>
      prev.map((p) => {
        const old = mapColor.get(p.id);
        return old ? { ...p, assignedColor: old.assignedColor, assignedRouteId: old.assignedRouteId } : p;
      })
    );
    setUndoStack((st) => st.slice(0, -1));
    showToast('↩️ Última pintura desfeita');
  };

  // Metadados para filtros (bairros e top ruas)
  const filterMeta = useMemo(() => {
    const bairroMap = {};
    const streetMap = {};
    const stopCountMap = {};
    packages.forEach((p) => {
      bairroMap[p.bairro] = (bairroMap[p.bairro] || 0) + 1;
      streetMap[p.street] = (streetMap[p.street] || 0) + 1;
      stopCountMap[p.stopKey] = (stopCountMap[p.stopKey] || 0) + 1;
    });
    const bairros = Object.entries(bairroMap).sort((a, b) => b[1] - a[1]);
    const topStreets = Object.entries(streetMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15);
    return { bairros, topStreets, stopCountMap };
  }, [packages]);

  // Lógica de filtragem
  const filteredPackages = useMemo(() => {
    const normalizedSearch = searchTerm.trim().toUpperCase();
    const minN = minNumber !== '' ? parseInt(minNumber, 10) : null;
    const maxN = maxNumber !== '' ? parseInt(maxNumber, 10) : null;

    return packages.filter((pkg) => {
      if (normalizedSearch) {
        const haystack = [pkg.address, pkg.street, pkg.bairro, pkg.cep, pkg.id, pkg.package_id, pkg.tracking_code]
          .filter(Boolean)
          .join(' ')
          .toUpperCase();
        if (!haystack.includes(normalizedSearch)) return false;
      }

      if (selectedBairros.size > 0 && !selectedBairros.has(pkg.bairro)) return false;
      if (selectedStreets.size > 0 && !selectedStreets.has(pkg.street)) return false;

      if (colorFilter === 'unassigned' && pkg.assignedColor) return false;
      if (colorFilter === 'assigned' && !pkg.assignedColor) return false;
      if (colorFilter.startsWith('#') && normalizeRouteColor(pkg.assignedColor) !== colorFilter) return false;

      if (numberSideFilter !== 'all') {
        if (pkg.number === null || isNaN(pkg.number)) return false;
        const isEven = pkg.number % 2 === 0;
        if (numberSideFilter === 'even' && !isEven) return false;
        if (numberSideFilter === 'odd' && isEven) return false;
      }

      if (minN !== null && !isNaN(minN)) {
        if (pkg.number === null || pkg.number < minN) return false;
      }
      if (maxN !== null && !isNaN(maxN)) {
        if (pkg.number === null || pkg.number > maxN) return false;
      }

      if (minStopPackages > 1) {
        if ((filterMeta.stopCountMap[pkg.stopKey] || 1) < minStopPackages) return false;
      }

      return true;
    });
  }, [
    packages,
    searchTerm,
    selectedBairros,
    selectedStreets,
    colorFilter,
    numberSideFilter,
    minNumber,
    maxNumber,
    minStopPackages,
    filterMeta.stopCountMap,
  ]);

  const filteredIds = useMemo(() => new Set(filteredPackages.map((p) => p.id)), [filteredPackages]);

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (searchTerm.trim()) count++;
    if (selectedBairros.size > 0) count++;
    if (selectedStreets.size > 0) count++;
    if (colorFilter !== 'all') count++;
    if (numberSideFilter !== 'all') count++;
    if (minNumber !== '' || maxNumber !== '') count++;
    if (minStopPackages > 1) count++;
    return count;
  }, [searchTerm, selectedBairros, selectedStreets, colorFilter, numberSideFilter, minNumber, maxNumber, minStopPackages]);

  // Agrupamento de pinos no mapa por parada/prédio (1 pino só com o número de pacotes!)
  const mapStops = useMemo(() => {
    const groups = new Map();
    packages.forEach((pkg) => {
      if (!pkg.lat || !pkg.lng) return;
      // Agrupa por coordenada precisa (~5m) + stopKey para juntar exatamente pacotes do mesmo prédio
      const key = `${Number(pkg.lat).toFixed(5)},${Number(pkg.lng).toFixed(5)}`;
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          lat: Number(pkg.lat),
          lng: Number(pkg.lng),
          address: pkg.address,
          bairro: pkg.bairro,
          street: pkg.street,
          cep: pkg.cep,
          packages: [],
        });
      }
      groups.get(key).packages.push(pkg);
    });

    return Array.from(groups.values()).map((stop) => {
      const ids = stop.packages.map((p) => p.id);
      const anyFiltered = stop.packages.some((p) => filteredIds.has(p.id));
      const anySelected = stop.packages.some((p) => selectedIds.has(p.id));
      const colors = Array.from(new Set(stop.packages.map((p) => p.assignedColor).filter(Boolean)));
      const allColored = stop.packages.every((p) => Boolean(p.assignedColor));
      const primaryColor = colors[0] || (anyFiltered ? '#3B82F6' : '#94A3B8');
      const isMixed = colors.length > 1 || (colors.length === 1 && !allColored);
      return {
        ...stop,
        ids,
        count: stop.packages.length,
        anyFiltered,
        anySelected,
        primaryColor,
        isMixed,
        allColored,
      };
    });
  }, [packages, filteredIds, selectedIds]);

  // Pacotes dentro do raio ativo no mapa
  const radiusMatchedIds = useMemo(() => {
    if (!radiusCenter || !radiusMeters) return new Set();
    const matched = new Set();
    packages.forEach((p) => {
      if (!p.lat || !p.lng) return;
      if (!filteredIds.has(p.id)) return;
      const dist = haversineDistance(radiusCenter, { lat: Number(p.lat), lng: Number(p.lng) });
      if (dist <= radiusMeters) matched.add(p.id);
    });
    return matched;
  }, [radiusCenter, radiusMeters, packages, filteredIds]);

  // Estatísticas das rotas (pacotes e paradas únicas por cor)
  const routeStats = useMemo(() => {
    const byColor = {};
    ROUTE_COLORS.forEach((c) => {
      const matching = packages.filter((p) => normalizeRouteColor(p.assignedColor) === c.hex);
      const stopsSet = new Set(matching.map((p) => p.stopKey));
      byColor[c.hex] = { packages: matching.length, stops: stopsSet.size };
    });
    const unassigned = packages.filter((p) => !p.assignedColor).length;
    return {
      total: packages.length,
      filtered: filteredPackages.length,
      selected: selectedIds.size,
      unassigned,
      byColor,
    };
  }, [packages, filteredPackages.length, selectedIds.size]);

  const groupedPackages = useMemo(() => {
    if (groupMode === 'none') return { 'Todos os Pacotes': filteredPackages };
    const groups = {};
    filteredPackages.forEach((pkg) => {
      let key = 'Outros';
      if (groupMode === 'bairro') key = pkg.bairro || 'Sem Bairro';
      if (groupMode === 'street') key = pkg.street || 'RUA DESCONHECIDA';
      if (groupMode === 'stop') key = `${pkg.street}${pkg.number ? `, ${pkg.number}` : ''}`;
      if (groupMode === 'cep') key = pkg.cep || 'Sem CEP';
      if (!groups[key]) groups[key] = [];
      groups[key].push(pkg);
    });
    const sorted = {};
    Object.keys(groups)
      .sort()
      .forEach((k) => {
        sorted[k] = groups[k];
      });
    return sorted;
  }, [filteredPackages, groupMode]);

  const mapBounds = useMemo(() => {
    const visibleStops = mapStops.filter((st) => st.anyFiltered || st.allColored);
    const pts = visibleStops.length > 0 ? visibleStops : mapStops;
    if (pts.length === 0) return null;
    return L.latLngBounds(pts.map((s) => [s.lat, s.lng]));
  }, [mapStops]);

  const mapCenter = useMemo(() => {
    if (sessionBase?.lat && sessionBase?.lng) return [sessionBase.lat, sessionBase.lng];
    return [-22.9068, -43.1729];
  }, [sessionBase]);

  // --- Ações de Pintura ---
  const paintIds = (idsSet, targetColor = activeColor) => {
    if (!idsSet || idsSet.size === 0) return;
    const finalColor = targetColor === 'eraser' ? null : targetColor;
    applyPackagesUpdate((prev) =>
      prev.map((p) => (idsSet.has(p.id) ? { ...p, assignedColor: finalColor, assignedRouteId: null } : p))
    );
  };

  const handleToggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectGroup = (pkgs) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSel = pkgs.every((p) => next.has(p.id));
      pkgs.forEach((p) => {
        if (allSel) next.delete(p.id);
        else next.add(p.id);
      });
      return next;
    });
  };

  const handlePaintGroup = (pkgs) => {
    const ids = new Set(pkgs.map((p) => p.id));
    paintIds(ids);
    const routeIdx = ROUTE_COLORS.findIndex((c) => c.hex === activeColor);
    showToast(
      activeColor === 'eraser'
        ? `🧹 ${ids.size} pacote(s) removidos da rota`
        : `🎨 ${ids.size} pacote(s) pintados na Rota ${routeIdx + 1}`
    );
  };

  const handlePaintFiltered = () => {
    if (filteredIds.size === 0) return;
    paintIds(filteredIds);
    const routeIdx = ROUTE_COLORS.findIndex((c) => c.hex === activeColor);
    showToast(
      activeColor === 'eraser'
        ? `🧹 ${filteredIds.size} pacote(s) filtrados limpos`
        : `🎨 ${filteredIds.size} pacote(s) filtrados → Rota ${routeIdx + 1}`
    );
    setShowFiltersDrawer(false);
  };

  const handlePaintSelected = () => {
    if (selectedIds.size === 0) return;
    paintIds(selectedIds);
    setSelectedIds(new Set());
    showToast('🎨 Seleção pintada com sucesso!');
  };

  const handleRemovePackagesFromRomaneio = async (idsList) => {
    const cleanIds = (idsList || []).map((id) => String(id)).filter(Boolean);
    if (cleanIds.length === 0) return;
    if (!window.confirm(`Excluir ${cleanIds.length} pacote(s) deste romaneio? (Ex.: devolução/cancelado)`)) {
      return;
    }
    try {
      const res = await fetchWithAuth('/api/romaneio/remove-packages', {
        method: 'POST',
        body: JSON.stringify({ session_id: String(sessionId), package_ids: cleanIds }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Falha ao excluir pacote(s)');
      }
      const removeSet = new Set(cleanIds);
      setPackages((prev) => prev.filter((p) => !removeSet.has(String(p.package_id || p.id))));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        cleanIds.forEach((id) => next.delete(id));
        return next;
      });
      showToast(`🗑️ ${cleanIds.length} pacote(s) excluído(s) do romaneio`);
    } catch (err) {
      setError(err.message);
    }
  };

  const handleClearFilters = () => {
    setSearchTerm('');
    setSelectedBairros(new Set());
    setSelectedStreets(new Set());
    setColorFilter('all');
    setNumberSideFilter('all');
    setMinNumber('');
    setMaxNumber('');
    setMinStopPackages(1);
    setHiddenGroups(new Set());
  };

  const handleStopMarkerClick = (stop) => {
    if (mapTool === 'brush') {
      const ids = new Set(stop.ids);
      paintIds(ids);
      const routeIdx = ROUTE_COLORS.findIndex((c) => c.hex === activeColor);
      showToast(
        activeColor === 'eraser'
          ? `🧹 ${stop.count} pct(s) removidos`
          : `🎨 +${stop.count} pct(s) → Rota ${routeIdx + 1}`
      );
      return;
    }
    if (mapTool === 'radius') {
      setRadiusCenter({ lat: stop.lat, lng: stop.lng });
      return;
    }
    if (mapTool === 'inspect') {
      // Seleciona/desseleciona todos os pacotes do prédio SEM fechar o mapa
      setSelectedIds((prev) => {
        const next = new Set(prev);
        const allSel = stop.ids.every((id) => next.has(id));
        stop.ids.forEach((id) => {
          if (allSel) next.delete(id);
          else next.add(id);
        });
        return next;
      });
    }
  };

  // --- Eventos de Laço (Desenho Livre com Dedo / Mouse) ---
  const getRelativePoint = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handleLassoPointerDown = (e) => {
    if (mapTool !== 'lasso') return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    isDrawingRef.current = true;
    setLassoPoints([getRelativePoint(e)]);
  };

  const handleLassoPointerMove = (e) => {
    if (!isDrawingRef.current || mapTool !== 'lasso') return;
    e.preventDefault();
    const pt = getRelativePoint(e);
    setLassoPoints((prev) => {
      if (prev.length === 0) return [pt];
      const last = prev[prev.length - 1];
      if (Math.hypot(pt.x - last.x, pt.y - last.y) < 6) return prev;
      return [...prev, pt];
    });
  };

  const handleLassoPointerUp = (e) => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}

    const map = mapInstanceRef.current;
    if (map && lassoPoints.length >= 3) {
      const matchedIds = new Set();
      let matchedStops = 0;
      mapStops.forEach((stop) => {
        if (!stop.anyFiltered && !stop.allColored) return;
        const px = map.latLngToContainerPoint([stop.lat, stop.lng]);
        if (pointInPolygon({ x: px.x, y: px.y }, lassoPoints)) {
          matchedStops++;
          stop.ids.forEach((id) => matchedIds.add(id));
        }
      });

      if (matchedIds.size > 0) {
        paintIds(matchedIds);
        const routeIdx = ROUTE_COLORS.findIndex((c) => c.hex === activeColor);
        showToast(
          activeColor === 'eraser'
            ? `🧹 Laço: ${matchedIds.size} pcts (${matchedStops} paradas) limpos`
            : `✍️ Laço: +${matchedIds.size} pcts (${matchedStops} paradas) → Rota ${routeIdx + 1}`
        );
      } else {
        showToast('Nenhum pino dentro do laço desenhado');
      }
    }
    setLassoPoints([]);
  };

  // --- Salvar & Otimizar Subrotas ---
  const handleSaveCreativeRoutes = async () => {
    setSaving(true);
    setError(null);
    try {
      const coloredPackages = packages.filter((p) => p.assignedColor);
      if (coloredPackages.length === 0) {
        throw new Error('Pinte pelo menos 1 pacote em alguma rota antes de finalizar.');
      }
      const routesMap = {};
      coloredPackages.forEach((p) => {
        if (!routesMap[p.assignedColor]) routesMap[p.assignedColor] = [];
        routesMap[p.assignedColor].push(String(p.package_id || p.id));
      });

      const creativeRoutes = Object.entries(routesMap).map(([color, ids], idx) => ({
        id: `CREATIVE_${idx + 1}`,
        color,
        vehicle: defaultVehicle,
        return_to_base: returnToBase,
        package_ids: ids,
      }));

      const hasValidBase =
        sessionBase &&
        Number.isFinite(Number(sessionBase.lat)) &&
        Number.isFinite(Number(sessionBase.lng)) &&
        Math.abs(Number(sessionBase.lat)) > 0.01 &&
        Math.abs(Number(sessionBase.lng)) > 0.01;

      const res = await fetchWithAuth('/api/routes/creative/save', {
        method: 'POST',
        body: JSON.stringify({
          session_id: String(sessionId),
          vehicle: defaultVehicle,
          return_to_base: returnToBase,
          ...(hasValidBase
            ? {
                base_lat: Number(sessionBase.lat),
                base_lng: Number(sessionBase.lng),
                base_address: sessionBase.address || '',
              }
            : {}),
          routes: creativeRoutes,
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Erro ao salvar rotas: ${errText.slice(0, 140)}`);
      }
      const savedData = await res.json();
      if (onSaved) onSaved(savedData);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="p-8 text-center text-slate-500 dark:text-slate-400 font-semibold animate-pulse">
        Carregando mapa e pacotes do romaneio...
      </div>
    );
  }

  const activeRouteIndex = ROUTE_COLORS.findIndex((c) => c.hex === activeColor);

  return (
    <div className="flex flex-col gap-2.5">
      {error && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 px-3 py-2.5 rounded-xl text-xs font-bold flex justify-between items-center">
          <span>❌ {error}</span>
          <button onClick={() => setError(null)} className="px-2 font-black">✕</button>
        </div>
      )}

      {/* BARRA SUPERIOR COMPACTA: PINCEL DE ROTAS + VEÍCULO + DESFAZER */}
      <div className="card-premium p-2.5 sm:p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Palette size={15} className="text-[#10B981]" />
            <span className="text-xs font-black uppercase tracking-wide text-slate-700 dark:text-slate-200">
              Pincel de Rotas
            </span>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300">
              {routeStats.unassigned} sem rota
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {/* Seletor de Veículo Padrão */}
            <div className="flex bg-slate-100 dark:bg-[#0F172A] p-0.5 rounded-lg border border-slate-200 dark:border-[#334155]">
              <button
                type="button"
                onClick={() => setDefaultVehicle('bike')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all ${
                  defaultVehicle === 'bike'
                    ? 'bg-[#10B981] text-[#0F172A] shadow-sm'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
                title="Bicicleta (permite contramão e atalhos)"
              >
                <Bike size={13} /> Bike
              </button>
              <button
                type="button"
                onClick={() => setDefaultVehicle('car')}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all ${
                  defaultVehicle === 'car'
                    ? 'bg-[#10B981] text-[#0F172A] shadow-sm'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
                title="Carro (respeita mão única)"
              >
                <Car size={13} /> Carro
              </button>
            </div>

            {/* Toggle de Fechamento de Laço (return_to_base) */}
            <button
              type="button"
              onClick={() => setReturnToBase((prev) => !prev)}
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1 transition-all ${
                returnToBase
                  ? 'bg-emerald-500/15 border-emerald-500 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-100 dark:bg-[#0F172A] border-slate-200 dark:border-[#334155] text-slate-500 dark:text-slate-400'
              }`}
              title="Quando ativo, a otimização fecha cada subrota voltando à base (preservado ao trocar Bike ↔ Carro)"
            >
              <RotateCcw size={12} /> Fechar na base
            </button>

            {undoStack.length > 0 && (
              <button
                type="button"
                onClick={handleUndo}
                className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-[#0F172A] border border-slate-200 dark:border-[#334155] text-slate-700 dark:text-slate-200 text-[11px] font-bold flex items-center gap-1 active:scale-95"
                title="Desfazer última pintura"
              >
                <Undo2 size={13} /> Desfazer
              </button>
            )}
          </div>
        </div>

        {/* Pills das Subrotas com contador real */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
          {ROUTE_COLORS.map((c, idx) => {
            const st = routeStats.byColor[c.hex] || { packages: 0, stops: 0 };
            const isActive = activeColor === c.hex;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setActiveColor(c.hex);
                  if (selectedIds.size > 0) {
                    paintIds(selectedIds, c.hex);
                    setSelectedIds(new Set());
                    showToast(`🎨 Seleção pintada na Rota ${idx + 1}`);
                  }
                }}
                className={`flex-shrink-0 px-2.5 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition-all ${
                  isActive
                    ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white shadow-md scale-[1.02]'
                    : 'bg-white dark:bg-[#0F172A] text-slate-700 dark:text-slate-200 border-slate-200 dark:border-[#334155]'
                }`}
              >
                <span className="w-3 h-3 rounded-full flex-shrink-0 border border-white/50" style={{ backgroundColor: c.hex }} />
                <span>R{idx + 1}</span>
                <span className={`text-[10px] tabular-nums px-1.5 py-0.2 rounded-full ${isActive ? 'bg-white/20 dark:bg-slate-900/15' : 'bg-slate-100 dark:bg-[#1E293B] text-slate-500 dark:text-slate-400'}`}>
                  {st.packages}
                  {st.stops > 0 ? ` (${st.stops}p)` : ''}
                </span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setActiveColor('eraser')}
            className={`flex-shrink-0 px-2.5 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1 transition-all ${
              activeColor === 'eraser'
                ? 'bg-red-600 text-white border-red-600 shadow-md'
                : 'bg-white dark:bg-[#0F172A] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#334155]'
            }`}
          >
            <Eraser size={13} /> Limpar
          </button>
        </div>

        {/* Barra de Controle Mobile + Ferramentas */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Toggle Mapa | Lista no Mobile */}
          <div className="flex md:hidden bg-slate-100 dark:bg-[#0F172A] p-0.5 rounded-xl border border-slate-200 dark:border-[#334155] flex-1">
            <button
              type="button"
              onClick={() => setMobileView('map')}
              className={`flex-1 py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 ${
                mobileView === 'map'
                  ? 'bg-[#10B981] text-[#0F172A] shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <MapIcon size={14} /> Mapa
            </button>
            <button
              type="button"
              onClick={() => setMobileView('list')}
              className={`flex-1 py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 ${
                mobileView === 'list'
                  ? 'bg-[#10B981] text-[#0F172A] shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <ListIcon size={14} /> Lista ({routeStats.filtered})
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowFiltersDrawer(true)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition-all ${
              activeFiltersCount > 0
                ? 'bg-emerald-500/15 border-emerald-500 text-emerald-700 dark:text-emerald-300'
                : 'bg-white dark:bg-[#0F172A] border-slate-200 dark:border-[#334155] text-slate-700 dark:text-slate-200'
            }`}
          >
            <Filter size={14} />
            <span>Filtros</span>
            {activeFiltersCount > 0 && (
              <span className="bg-[#10B981] text-[#0F172A] text-[10px] font-black px-1.5 rounded-full">
                {activeFiltersCount}
              </span>
            )}
          </button>

          {activeFiltersCount > 0 && (
            <button
              type="button"
              onClick={handlePaintFiltered}
              className="px-3 py-1.5 rounded-xl text-xs font-black bg-[#10B981] text-[#0F172A] flex items-center gap-1 shadow-sm active:scale-95"
            >
              <PaintBucket size={13} /> Pintar {filteredIds.size}
            </button>
          )}
        </div>
      </div>

      {/* ÁREA PRINCIPAL: LISTA (Desktop esquerda / Mobile aba Lista) + MAPA (Desktop direita / Mobile aba Mapa) */}
      <div className="flex flex-col md:flex-row gap-3">
        {/* LISTA DE PACOTES */}
        <div
          className={`w-full md:w-[38%] flex flex-col bg-white dark:bg-[#1E293B] rounded-2xl border border-slate-200 dark:border-[#334155] overflow-hidden ${
            mobileView === 'map' ? 'hidden md:flex' : 'flex'
          }`}
          style={{ height: 'min(64dvh, 620px)' }}
        >
          {/* Barra rápida da Lista */}
          <div className="p-2.5 border-b border-slate-200 dark:border-[#334155] space-y-2 bg-slate-50 dark:bg-[#0F172A]/60">
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar rua, bairro, CEP ou código..."
                className="w-full pl-8 pr-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-[#334155] bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white"
              />
            </div>
            <div className="grid grid-cols-5 gap-1 bg-slate-200/70 dark:bg-[#1E293B] p-0.5 rounded-lg">
              {[
                { id: 'bairro', label: 'Bairro' },
                { id: 'street', label: 'Rua' },
                { id: 'stop', label: 'Prédio' },
                { id: 'cep', label: 'CEP' },
                { id: 'none', label: 'Tudo' },
              ].map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setGroupMode(g.id)}
                  className={`py-1 rounded-md text-[10px] font-bold ${
                    groupMode === g.id
                      ? 'bg-white dark:bg-[#334155] text-[#10B981] shadow-sm'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>

          {/* Lista com Scroll */}
          <div className="flex-1 overflow-y-auto p-2 space-y-2.5">
            {Object.entries(groupedPackages).map(([groupName, pkgs]) => (
              <div key={groupName} className="space-y-1">
                {groupMode !== 'none' && (
                  <div className="sticky top-0 z-10 flex items-center justify-between bg-slate-100/95 dark:bg-[#0F172A]/95 backdrop-blur-sm px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-[#334155]">
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedGroups((prev) => {
                          const next = new Set(prev);
                          if (next.has(groupName)) next.delete(groupName);
                          else next.add(groupName);
                          return next;
                        })
                      }
                      className="flex items-center gap-1.5 overflow-hidden flex-1 text-left"
                    >
                      {collapsedGroups.has(groupName) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                      <span className="text-[11px] font-black truncate uppercase text-slate-700 dark:text-slate-100">
                        {groupName}
                      </span>
                      <span className="text-[10px] font-bold bg-white dark:bg-[#1E293B] px-1.5 rounded-full text-slate-500">
                        {pkgs.length}
                      </span>
                    </button>

                    <div className="flex items-center gap-1 ml-1">
                      <button
                        type="button"
                        onClick={() => handlePaintGroup(pkgs)}
                        className="px-2 py-1 rounded-lg bg-[#10B981] text-[#0F172A] text-[10px] font-black active:scale-95"
                        title="Pintar grupo inteiro"
                      >
                        Pintar
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectGroup(pkgs)}
                        className="p-1 text-slate-500 hover:text-[#10B981]"
                        title="Selecionar grupo"
                      >
                        <CheckSquare size={15} />
                      </button>
                    </div>
                  </div>
                )}

                {!collapsedGroups.has(groupName) &&
                  pkgs.map((pkg) => (
                    <div
                      key={pkg.id}
                      ref={(el) => (listRef.current[pkg.id] = el)}
                      onClick={() => handleToggleSelect(pkg.id)}
                      className={`p-2 rounded-xl border flex gap-2.5 items-center cursor-pointer transition-all ${
                        selectedIds.has(pkg.id)
                          ? 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-400'
                          : 'bg-white dark:bg-[#1E293B] border-slate-100 dark:border-[#334155]'
                      }`}
                    >
                      <div className="flex-shrink-0">
                        {selectedIds.has(pkg.id) ? (
                          <CheckSquare size={18} className="text-[#10B981]" />
                        ) : (
                          <Square size={18} className="text-slate-300 dark:text-slate-600" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-[11px] font-bold text-slate-800 dark:text-slate-100 truncate">
                          {pkg.address}
                        </p>
                        <div className="flex items-center gap-1.5 mt-0.5 text-[9px] text-slate-400">
                          {pkg.number !== null && (
                            <span className="font-bold text-emerald-600 dark:text-emerald-400">
                              Nº {pkg.number}
                            </span>
                          )}
                          <span>• {pkg.bairro}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            paintIds(new Set([pkg.id]));
                          }}
                          className="w-6 h-6 rounded-full border-2 border-white dark:border-[#334155] shadow-sm"
                          style={{ backgroundColor: pkg.assignedColor || '#E2E8F0' }}
                          title="Pintar pacote"
                        />
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemovePackagesFromRomaneio([pkg.package_id || pkg.id]);
                          }}
                          className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/20"
                          title="Excluir pacote do romaneio"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            ))}
          </div>

          {selectedIds.size > 0 && (
            <div className="p-2 border-t border-slate-200 dark:border-[#334155] bg-emerald-50 dark:bg-emerald-900/20 flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-emerald-800 dark:text-emerald-200">
                {selectedIds.size} selecionado(s)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleRemovePackagesFromRomaneio(Array.from(selectedIds))}
                  className="px-2.5 py-1 rounded-lg bg-rose-600 text-white text-xs font-bold flex items-center gap-1"
                >
                  <Trash2 size={12} /> Excluir
                </button>
                <button
                  type="button"
                  onClick={handlePaintSelected}
                  className="px-3 py-1 rounded-lg bg-[#10B981] text-[#0F172A] text-xs font-black"
                >
                  Pintar Seleção
                </button>
              </div>
            </div>
          )}
        </div>

        {/* MAPA INTERATIVO */}
        <div
          className={`w-full md:w-[62%] bg-slate-100 dark:bg-[#0F172A] rounded-2xl overflow-hidden relative border border-slate-200 dark:border-[#334155] ${
            mobileView === 'list' ? 'hidden md:block' : 'block'
          }`}
          style={{ height: 'min(64dvh, 620px)', minHeight: '420px' }}
        >
          {/* Barra de Ferramentas Flutuante no Topo do Mapa */}
          <div className="absolute top-2.5 left-2.5 z-[1000] flex flex-wrap gap-1 bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-md p-1 rounded-xl shadow-lg border border-slate-200 dark:border-[#334155]">
            {[
              { id: 'brush', icon: PaintBucket, label: '1-Toque' },
              { id: 'lasso', icon: Lasso, label: 'Laço' },
              { id: 'radius', icon: CircleDot, label: 'Raio' },
              { id: 'inspect', icon: MousePointerClick, label: 'Detalhes' },
            ].map((tool) => {
              const Icon = tool.icon;
              const active = mapTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => {
                    setMapTool(tool.id);
                    setLassoPoints([]);
                    if (tool.id !== 'radius') setRadiusCenter(null);
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-all ${
                    active
                      ? 'bg-[#10B981] text-[#0F172A] shadow-sm'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1E293B]'
                  }`}
                >
                  <Icon size={13} />
                  <span>{tool.label}</span>
                </button>
              );
            })}
          </div>

          {/* Toast de Feedback no Mapa */}
          {toastMsg && (
            <div className="absolute top-14 left-1/2 -translate-x-1/2 z-[1002] bg-slate-900/95 text-white px-3.5 py-1.5 rounded-full text-xs font-bold shadow-xl border border-emerald-500/40 whitespace-nowrap pointer-events-none">
              {toastMsg}
            </div>
          )}

          {/* Controles do Raio quando ativo */}
          {mapTool === 'radius' && (
            <div className="absolute bottom-3 left-3 right-3 z-[1001] bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur-md p-2.5 rounded-xl shadow-xl border border-slate-200 dark:border-[#334155] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                  {radiusCenter ? `⭕ ${radiusMatchedIds.size} pcts em ${radiusMeters}m` : 'Toque no mapa ou pino para marcar o centro'}
                </span>
                <div className="flex gap-1">
                  {[150, 300, 500, 1000].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setRadiusMeters(m)}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                        radiusMeters === m
                          ? 'bg-[#10B981] text-[#0F172A]'
                          : 'bg-slate-100 dark:bg-[#1E293B] text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {m >= 1000 ? `${m / 1000}km` : `${m}m`}
                    </button>
                  ))}
                </div>
              </div>
              {radiusCenter && radiusMatchedIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    paintIds(radiusMatchedIds);
                    showToast(
                      activeColor === 'eraser'
                        ? `🧹 Raio: ${radiusMatchedIds.size} pcts limpos`
                        : `⭕ Raio: +${radiusMatchedIds.size} pcts → Rota ${activeRouteIndex + 1}`
                    );
                    setRadiusCenter(null);
                  }}
                  className="w-full py-2 rounded-lg bg-[#10B981] text-[#0F172A] font-black text-xs shadow-md"
                >
                  {activeColor === 'eraser'
                    ? `Limpar ${radiusMatchedIds.size} pacotes do raio`
                    : `Pintar ${radiusMatchedIds.size} pacotes na Rota ${activeRouteIndex + 1}`}
                </button>
              )}
            </div>
          )}

          {/* Overlay de Desenho do Laço (ativado só no modo 'lasso') */}
          {mapTool === 'lasso' && (
            <div
              onPointerDown={handleLassoPointerDown}
              onPointerMove={handleLassoPointerMove}
              onPointerUp={handleLassoPointerUp}
              onPointerCancel={handleLassoPointerUp}
              className="absolute inset-0 z-[999] cursor-crosshair touch-none"
            >
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 bg-slate-900/90 text-white px-3 py-1.5 rounded-full text-[11px] font-bold pointer-events-none shadow-lg border border-emerald-500/40 whitespace-nowrap">
                ✍️ Circule os pinos com o dedo para pintar na {activeColor === 'eraser' ? 'Borracha' : `Rota ${activeRouteIndex + 1}`}
              </div>
              {lassoPoints.length > 1 && (
                <svg className="w-full h-full pointer-events-none">
                  <polygon
                    points={lassoPoints.map((pt) => `${pt.x},${pt.y}`).join(' ')}
                    fill={activeColor === 'eraser' ? 'rgba(239,68,68,0.22)' : 'rgba(16,185,129,0.25)'}
                    stroke={activeColor === 'eraser' ? '#EF4444' : activeColor}
                    strokeWidth="3"
                    strokeDasharray="6 4"
                  />
                </svg>
              )}
            </div>
          )}

          <MapContainer center={mapCenter} zoom={14} style={{ height: '100%', width: '100%', zIndex: 10 }}>
            <LayersControl position="topright">
              <LayersControl.BaseLayer name="Mapa Suave" checked>
                <TileLayer url={CARTO_VOYAGER_TILES} />
              </LayersControl.BaseLayer>
              <LayersControl.BaseLayer name="Satélite">
                <TileLayer url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" />
              </LayersControl.BaseLayer>
            </LayersControl>

            <MapUpdater
              center={mapCenter}
              zoom={14}
              bounds={mapBounds}
              visible={mobileView === 'map'}
              mapRef={mapInstanceRef}
            />
            <MapRadiusClickHandler
              active={mapTool === 'radius'}
              onPickCenter={(pos) => setRadiusCenter(pos)}
            />

            {mapTool === 'radius' && radiusCenter && (
              <Circle
                center={[radiusCenter.lat, radiusCenter.lng]}
                radius={radiusMeters}
                pathOptions={{
                  color: activeColor === 'eraser' ? '#EF4444' : activeColor,
                  fillColor: activeColor === 'eraser' ? '#EF4444' : activeColor,
                  fillOpacity: 0.18,
                  weight: 2,
                }}
              />
            )}

            {mapStops.map((stop) => {
              const opacity = stop.anyFiltered || stop.allColored ? 1.0 : 0.22;
              return (
                <Marker
                  key={stop.key}
                  position={[stop.lat, stop.lng]}
                  icon={createStopMarkerIcon(stop.primaryColor, stop.anySelected, stop.count, stop.isMixed)}
                  opacity={opacity}
                  eventHandlers={{ click: () => handleStopMarkerClick(stop) }}
                >
                  {mapTool === 'inspect' && (
                    <Popup>
                      <div className="p-1 min-w-[190px] space-y-2">
                        <p className="font-bold text-xs text-slate-800">{stop.address}</p>
                        <p className="text-[11px] font-semibold text-slate-500">
                          {stop.count} {stop.count === 1 ? 'pacote' : 'pacotes'} neste endereço
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            paintIds(new Set(stop.ids));
                            showToast(`🎨 +${stop.count} pct(s) atualizados`);
                          }}
                          className="w-full text-white px-2.5 py-1.5 rounded-lg text-xs font-bold"
                          style={{ backgroundColor: activeColor === 'eraser' ? '#EF4444' : activeColor }}
                        >
                          {activeColor === 'eraser' ? 'Limpar prédio' : `Pintar prédio (${stop.count} pcts)`}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemovePackagesFromRomaneio(stop.ids)}
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold bg-rose-50 text-rose-600 border border-rose-200 flex items-center justify-center gap-1"
                        >
                          <Trash2 size={12} /> Excluir do romaneio
                        </button>
                      </div>
                    </Popup>
                  )}
                </Marker>
              );
            })}
          </MapContainer>
        </div>
      </div>

      {/* RODAPÉ FIXO PARA FINALIZAR SEM OBSTRUÇÃO */}
      <div className="card-premium p-3 flex flex-col sm:flex-row items-center justify-between gap-2.5">
        <div className="text-xs text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
          <Navigation2 size={14} className="text-[#10B981]" />
          <span>
            Padrão: <strong>{defaultVehicle === 'bike' ? '🚲 Bike (contramão)' : '🚗 Carro'}</strong> — sequencia e calcula KM/ETA automaticamente.
          </span>
        </div>
        <button
          type="button"
          onClick={handleSaveCreativeRoutes}
          disabled={saving || !packages.some((p) => p.assignedColor)}
          className="w-full sm:w-auto px-5 py-3 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-40 text-[#0F172A] font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 active:scale-95 transition-all"
        >
          <Save size={18} />
          {saving ? 'Otimizando subrotas...' : 'Finalizar e Otimizar Subrotas'}
        </button>
      </div>

      {/* GAVETA DE FILTROS AVANÇADOS (PORTAL SOBREPOSTO) */}
      {showFiltersDrawer &&
        createPortal(
          <div className="fixed inset-0 z-[9999] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
            <div className="bg-white dark:bg-[#1E293B] w-full sm:max-w-lg max-h-[88dvh] rounded-t-3xl sm:rounded-2xl border border-slate-200 dark:border-[#334155] shadow-2xl flex flex-col overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-[#334155] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Filter size={16} className="text-[#10B981]" />
                  <h3 className="font-black text-sm text-slate-900 dark:text-white">
                    Filtros Inteligentes ({filteredIds.size} de {packages.length} pcts)
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowFiltersDrawer(false)}
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-[#334155]"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {/* Busca */}
                <div>
                  <label className="text-[11px] font-bold uppercase text-slate-400 block mb-1">
                    Busca livre
                  </label>
                  <input
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Endereço, rua, bairro, CEP ou código Shopee"
                    className="input-premium text-xs"
                  />
                </div>

                {/* Bairros */}
                {filterMeta.bairros.length > 1 && (
                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-400 block mb-1.5">
                      Bairros (toque para filtrar)
                    </label>
                    <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                      {filterMeta.bairros.map(([b, cnt]) => {
                        const active = selectedBairros.has(b);
                        return (
                          <button
                            key={b}
                            type="button"
                            onClick={() =>
                              setSelectedBairros((prev) => {
                                const next = new Set(prev);
                                if (next.has(b)) next.delete(b);
                                else next.add(b);
                                return next;
                              })
                            }
                            className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                              active
                                ? 'bg-[#10B981] text-[#0F172A] border-[#10B981]'
                                : 'bg-slate-50 dark:bg-[#0F172A] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#334155]'
                            }`}
                          >
                            {b} ({cnt})
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Top Ruas */}
                {filterMeta.topStreets.length > 0 && (
                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-400 block mb-1.5">
                      Ruas mais concentradas
                    </label>
                    <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                      {filterMeta.topStreets.map(([st, cnt]) => {
                        const active = selectedStreets.has(st);
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() =>
                              setSelectedStreets((prev) => {
                                const next = new Set(prev);
                                if (next.has(st)) next.delete(st);
                                else next.add(st);
                                return next;
                              })
                            }
                            className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                              active
                                ? 'bg-blue-600 text-white border-blue-600'
                                : 'bg-slate-50 dark:bg-[#0F172A] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#334155]'
                            }`}
                          >
                            {st} ({cnt})
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Lado da Via + Faixa Numérica */}
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-400 block mb-1">
                      Lado da Via
                    </label>
                    <select
                      value={numberSideFilter}
                      onChange={(e) => setNumberSideFilter(e.target.value)}
                      className="input-premium text-xs"
                    >
                      <option value="all">Ambos</option>
                      <option value="even">Pares</option>
                      <option value="odd">Ímpares</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-400 block mb-1">
                      Nº De
                    </label>
                    <input
                      type="number"
                      value={minNumber}
                      onChange={(e) => setMinNumber(e.target.value)}
                      placeholder="Ex: 100"
                      className="input-premium text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-400 block mb-1">
                      Nº Até
                    </label>
                    <input
                      type="number"
                      value={maxNumber}
                      onChange={(e) => setMaxNumber(e.target.value)}
                      placeholder="Ex: 600"
                      className="input-premium text-xs"
                    />
                  </div>
                </div>

                {/* Status da Rota + Volume do Prédio */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-400 block mb-1">
                      Status na Rota
                    </label>
                    <select
                      value={colorFilter}
                      onChange={(e) => setColorFilter(e.target.value)}
                      className="input-premium text-xs"
                    >
                      <option value="all">Todos</option>
                      <option value="unassigned">Sem rota</option>
                      <option value="assigned">Já pintados</option>
                      {ROUTE_COLORS.map((c, idx) => (
                        <option key={c.hex} value={c.hex}>
                          Rota {idx + 1} ({routeStats.byColor[c.hex]?.packages || 0})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-bold uppercase text-slate-400 block mb-1">
                      Mín. pacotes/prédio
                    </label>
                    <select
                      value={minStopPackages}
                      onChange={(e) => setMinStopPackages(Number(e.target.value))}
                      className="input-premium text-xs"
                    >
                      <option value={1}>Qualquer (1+)</option>
                      <option value={2}>Prédios (2+ pcts)</option>
                      <option value={3}>Concentrados (3+ pcts)</option>
                      <option value={5}>Grandes (5+ pcts)</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="p-3 border-t border-slate-200 dark:border-[#334155] grid grid-cols-3 gap-2 bg-slate-50 dark:bg-[#0F172A]">
                <button
                  type="button"
                  onClick={handleClearFilters}
                  className="py-2.5 rounded-xl border border-slate-300 dark:border-[#334155] text-xs font-bold text-slate-600 dark:text-slate-300"
                >
                  Limpar
                </button>
                <button
                  type="button"
                  onClick={() => setShowFiltersDrawer(false)}
                  className="py-2.5 rounded-xl bg-slate-800 dark:bg-slate-700 text-white text-xs font-bold"
                >
                  Aplicar ({filteredIds.size})
                </button>
                <button
                  type="button"
                  onClick={handlePaintFiltered}
                  disabled={filteredIds.size === 0}
                  className="py-2.5 rounded-xl bg-[#10B981] disabled:opacity-40 text-[#0F172A] text-xs font-black"
                >
                  Pintar ({filteredIds.size})
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

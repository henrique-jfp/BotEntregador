import React, { useState, useRef, useEffect } from 'react';
import { FileUp, Sparkles, MapPin, AlertCircle, Users, Send, Map, TrendingUp, Navigation, Play, CheckCircle2, Flag, Tag, Bike, Car, Package, Trash2, Search, ChevronDown, ChevronUp, Crosshair, Loader2 } from 'lucide-react';
import { useResponsive } from './hooks/useResponsive';
import BarcodeScanner from './components/BarcodeScanner';
import RoutePreviewMap from './components/RoutePreviewMap';
import BaseLocationSelector from './components/BaseLocationSelector';
import AddressAutocompleteInput from './components/AddressAutocompleteInput';
import CreativeMode from './components/CreativeMode';
import SubrouteExecutor from './components/SubrouteExecutor';
import RouteClosingModal from './components/RouteClosingModal';
import { fetchWithAuth } from './api_client';

const LAST_BASE_STORAGE_KEY = 'despachai_last_base';

function isValidCoordPair(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  return (
    Number.isFinite(nLat) &&
    Number.isFinite(nLng) &&
    nLat >= -90 &&
    nLat <= 90 &&
    nLng >= -180 &&
    nLng <= 180 &&
    Math.abs(nLat) > 0.01 &&
    Math.abs(nLng) > 0.01
  );
}

function loadSavedBaseFromStorage() {
  try {
    const raw = localStorage.getItem(LAST_BASE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (isValidCoordPair(parsed?.lat, parsed?.lng)) {
      return {
        lat: Number(parsed.lat),
        lng: Number(parsed.lng),
        address: typeof parsed.address === 'string' ? parsed.address : '',
      };
    }
  } catch {}
  return null;
}

export default function RouteAnalysisView({ externalMode = null, onModeChange = null, onGoToSeparation = null }) {
  const responsive = useResponsive();
  
  
  // Roteirizador: 'creative' ou 'automatic'
  const [roteirizadorMode, setRoteirizadorModeState] = useState(externalMode || 'automatic');
  const setRoteirizadorMode = (nextMode) => {
    setRoteirizadorModeState(nextMode);
    if (onModeChange && (nextMode === 'automatic' || nextMode === 'creative')) {
      onModeChange(nextMode);
    }
  };

  useEffect(() => {
    if (externalMode && (externalMode === 'automatic' || externalMode === 'creative')) {
      setRoteirizadorModeState(externalMode);
    }
  }, [externalMode]);
  
  // Simple Analysis
  const [addressesText, setAddressesText] = useState('');
  const [simpleRouteValue, setSimpleRouteValue] = useState('');
  const [simpleAnalysis, setSimpleAnalysis] = useState(null);
  const [simpleLoading, setSimpleLoading] = useState(false);
  const [mapUrl, setMapUrl] = useState(null);
  const [mapLoading, setMapLoading] = useState(false);
  
  // ===== IMPORTAÇÃO ROMANEIO (fluxo multi-import) =====
  const [file, setFile] = useState(null);
  const [importAddressesText, setImportAddressesText] = useState('');
  const [importRouteValue, setImportRouteValue] = useState('');
  const [hasRomaneio, setHasRomaneio] = useState(false);
  const [sessionId, setSessionId] = useState(null);
  const [sessionName, setSessionName] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [importAnalysis, setImportAnalysis] = useState(null);
  const [numDeliverers, setNumDeliverers] = useState(2);
  const [autoVehicle, setAutoVehicle] = useState('bike'); // 'bike' | 'car'
  const [autoStrategy, setAutoStrategy] = useState('loop'); // 'loop' | 'street'
  const [loopBalanceMode, setLoopBalanceMode] = useState('equal'); // 'equal' | 'lighter_far'
  const [suspiciousPins, setSuspiciousPins] = useState([]);
  const [changingVehicleRouteId, setChangingVehicleRouteId] = useState(null);
  const [routes, setRoutes] = useState([]);
  const [assignments, setAssignments] = useState({});
  const [editorInitialBlank, setEditorInitialBlank] = useState(false);
  const [executingRoute, setExecutingRoute] = useState(null); // { route, index }
  const [subrouteBanner, setSubrouteBanner] = useState('');
  const [showClosingModal, setShowClosingModal] = useState(false);
  const [closingSummary, setClosingSummary] = useState(null);
  const [finalizingSession, setFinalizingSession] = useState(false);
  const [showPackagesReview, setShowPackagesReview] = useState(false);
  const [sessionPackages, setSessionPackages] = useState([]);
  const [packagesSearch, setPackagesSearch] = useState('');
  const [loadingPackages, setLoadingPackages] = useState(false);
  
  // ===== LOCALIZAÇÃO DA BASE =====
  const initialSavedBase = loadSavedBaseFromStorage();
  const [baseAddress, setBaseAddress] = useState(initialSavedBase?.address || '');
  const [baseLat, setBaseLat] = useState(initialSavedBase?.lat ?? -22.9068);
  const [baseLng, setBaseLng] = useState(initialSavedBase?.lng ?? -43.1729);
  const [baseLatInput, setBaseLatInput] = useState(String(initialSavedBase?.lat ?? -22.9068));
  const [baseLngInput, setBaseLngInput] = useState(String(initialSavedBase?.lng ?? -43.1729));
  const [baseGpsLoading, setBaseGpsLoading] = useState(false);
  const [baseStatusMsg, setBaseStatusMsg] = useState('');
  const [showBaseMap, setShowBaseMap] = useState(false);
  
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [deliverers, setDeliverers] = useState([]);
  const fileInputRef = useRef(null);
  const [showScanner, setShowScanner] = useState(false);

  const updateBaseLocation = async (lat, lng, address = null, { persist = true, targetSessionId = null } = {}) => {
    if (!isValidCoordPair(lat, lng)) return;
    const nLat = Number(Number(lat).toFixed(6));
    const nLng = Number(Number(lng).toFixed(6));
    const nextAddress = address !== null ? address : baseAddress;

    setBaseLat(nLat);
    setBaseLng(nLng);
    setBaseLatInput(String(nLat));
    setBaseLngInput(String(nLng));
    if (address !== null) setBaseAddress(address);

    try {
      localStorage.setItem(
        LAST_BASE_STORAGE_KEY,
        JSON.stringify({ lat: nLat, lng: nLng, address: nextAddress || '' })
      );
    } catch {}

    const activeSid = targetSessionId || sessionId;
    if (persist && activeSid) {
      try {
        await fetchWithAuth('/api/session/base', {
          method: 'POST',
          body: JSON.stringify({
            session_id: activeSid,
            base_lat: nLat,
            base_lng: nLng,
            base_address: nextAddress || '',
          }),
        });
      } catch (e) {
        console.warn('Falha ao sincronizar base na sessão:', e);
      }
    }
  };

  const handleUseCurrentBaseLocation = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError('Geolocalização não está disponível neste navegador.');
      return;
    }
    setBaseGpsLoading(true);
    setBaseStatusMsg('');
    setError(null);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        const label = `Minha localização atual (${latitude.toFixed(5)}, ${longitude.toFixed(5)})`;
        await updateBaseLocation(latitude, longitude, label, { persist: true });
        setBaseStatusMsg(`📍 Base definida pela sua localização atual (${latitude.toFixed(5)}, ${longitude.toFixed(5)})`);
        setBaseGpsLoading(false);
      },
      (err) => {
        let msg = 'Não foi possível obter sua localização atual.';
        if (err?.code === 1) msg = 'Permissão de localização negada. Libere o GPS no navegador para usar sua posição atual.';
        else if (err?.code === 2) msg = 'Sinal de GPS indisponível no momento.';
        else if (err?.code === 3) msg = 'Tempo esgotado ao buscar localização GPS. Tente novamente.';
        setError(msg);
        setBaseGpsLoading(false);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const refreshSessionState = async () => {
    try {
      const r = await fetchWithAuth(`/session/state`);
      const data = await r.json();
      if (data.active) {
        if (data.has_romaneio) {
          setHasRomaneio(true);
          setSessionId(data.session_id);
          if (data.session_name) setSessionName(data.session_name);
          if (data.num_deliverers) setNumDeliverers(data.num_deliverers);
          if (isValidCoordPair(data.base_lat, data.base_lng)) {
            const sLat = Number(data.base_lat);
            const sLng = Number(data.base_lng);
            setBaseLat(sLat);
            setBaseLng(sLng);
            setBaseLatInput(String(sLat));
            setBaseLngInput(String(sLng));
            if (data.base_address) setBaseAddress(data.base_address);
          }
          if (data.routes && data.routes.length > 0) {
            setRoutes(data.routes);
            setAssignments(data.assignments || {});
          }
          fetchWithAuth(`/session/report`)
            .then(resp => resp.json())
            .then(rep => setImportAnalysis(rep))
            .catch(e => console.error("Erro recarregar report", e));
        }
      }
    } catch (e) {
      console.error("Erro ao checar estado", e);
    }
  };

  useEffect(() => {
    // 1. Carregar Entregadores
    fetchWithAuth(`/admin/team`)
      .then(r => r.json())
      .then(data => setDeliverers(data))
      .catch(() => setDeliverers([]));

    // 2. Restaurar Estado da Sessão (Cross-Device)
    refreshSessionState();
  }, []);

  const loadSessionPackages = async (targetSessionId = sessionId) => {
    if (!targetSessionId) return;
    setLoadingPackages(true);
    try {
      const res = await fetchWithAuth(`/api/romaneio/session/${targetSessionId}/packages`);
      if (res.ok) {
        const data = await res.json();
        setSessionPackages(data.packages || []);
      }
    } catch (e) {
      console.error('Erro ao listar pacotes:', e);
    } finally {
      setLoadingPackages(false);
    }
  };

  const handleRemoveSessionPackage = async (packageId) => {
    if (!sessionId || !packageId) return;
    try {
      const res = await fetchWithAuth('/api/romaneio/remove-packages', {
        method: 'POST',
        body: JSON.stringify({ session_id: sessionId, package_ids: [String(packageId)] }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Falha ao excluir pacote');
      }
      setSessionPackages((prev) => prev.filter((p) => String(p.package_id) !== String(packageId)));
      await refreshSessionState();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleRenameSession = async (customName) => {
    const targetName = (customName ?? sessionName).trim();
    if (!sessionId || !targetName) return;
    setSavingName(true);
    try {
      const res = await fetchWithAuth('/api/session/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, session_name: targetName }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.session_name) setSessionName(data.session_name);
      }
    } catch (e) {
      console.error('Erro ao renomear sessão:', e);
    } finally {
      setSavingName(false);
    }
  };

  const handleFinalizeSessionWithFinance = async ({ revenue = 0, cost = 0 }) => {
    if (!sessionId) return;
    setFinalizingSession(true);
    try {
      const res = await fetchWithAuth('/api/session/finalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId,
          revenue,
          other_costs: cost,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Falha ao finalizar sessão');
      }
      setShowClosingModal(false);
      setExecutingRoute(null);
      setSubrouteBanner('');
      alert(`✅ "${sessionName || 'Rota'}" finalizada e salva no Histórico!`);
      // Limpa tela para o próximo romaneio
      setHasRomaneio(false);
      setSessionId(null);
      setSessionName('');
      setImportAnalysis(null);
      setRoutes([]);
      setAssignments({});
      setImportRouteValue('');
      setFile(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setFinalizingSession(false);
    }
  };

  // ====== ABA 1: ANÁLISE SIMPLES POR ENDEREÇOS ======
  
  const handleAnalyzeAddresses = async () => {
    if (!addressesText.trim() || !simpleRouteValue) {
      setError('Preencha os endereços e o valor total');
      return;
    }

    setSimpleLoading(true);
    setError(null);
    setSimpleAnalysis(null);

    const formData = new FormData();
    formData.append('addresses_text', addressesText);
    formData.append('route_value', parseFloat(simpleRouteValue));

    try {
      const res = await fetchWithAuth('/api/routes/analyze-addresses', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.detail || 'Falha ao analisar');
      }

      const data = await res.json();
      setSimpleAnalysis(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setSimpleLoading(false);
    }
  };

  const handleClearSimple = () => {
    setAddressesText('');
    setSimpleRouteValue('');
    setSimpleAnalysis(null);
    setMapUrl(null);
    setError(null);
  };

  const handleGenerateMap = async () => {
    if (!addressesText.trim()) {
      setError('Cole os endereços primeiro');
      return;
    }

    setMapLoading(true);
    setError(null);

    const formData = new FormData();
    formData.append('addresses_text', addressesText);

    try {
      const res = await fetchWithAuth('/api/routes/generate-map', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.detail || 'Falha ao gerar mapa');
      }

      const data = await res.json();
      setMapUrl(data.map_url);
    } catch (err) {
      setError(err.message);
    } finally {
      setMapLoading(false);
    }
  };

  // ====== ABA 2: IMPORTAR ROMANEIO =====

  const handleFileChange = (e) => {
    if (e.target.files.length > 0) {
      setFile(e.target.files[0]);
      setError(null);
    }
  };

  const handleImport = async () => {
    if (!file && !importAddressesText.trim()) {
      setError('Selecione arquivo ou cole endereços para importar');
      return;
    }

    setLoading(true);
    setError(null);

    const formData = new FormData();
    if (file) formData.append('file', file);
    if (importAddressesText.trim()) formData.append('manual_addresses', importAddressesText.trim());
    // Importação principal cria sempre uma sessão limpa (nunca herda sessão cancelada)
    formData.append('new_session', 'true');

    try {
      const res = await fetchWithAuth('/api/romaneio/import', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.detail || 'Falha ao importar romaneio');
      }

      const data = await res.json();
      
      // Atualizar estados imediatamente (mantém o usuário no modo atual: Manual ou Automático)
      setHasRomaneio(true);
      if (data.session_id) setSessionId(data.session_id);
      
      // Mostrar feedback imediato com dados do response
      setImportAnalysis({
        total_romaneios: data.imported_romaneios || 1,
        total_packages: data.session_total_packages || data.total_addresses,
        romaneios: [{
          id: data.romaneio_id,
          filename: file?.name || 'Endereços colados',
          uploaded_at: new Date().toISOString(),
          package_count: data.total_addresses
        }]
      });
      if (data.session_name) setSessionName(data.session_name);
      setSuspiciousPins(Array.isArray(data.suspicious_pins) ? data.suspicious_pins : []);
      
      // Limpar arquivo
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';

    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleImportAdditional = async () => {
    if (!file && !importAddressesText.trim()) {
      setError('Selecione arquivo ou cole endereços para importar');
      return;
    }

    setLoading(true);
    setError(null);

    const formData = new FormData();
    if (file) formData.append('file', file);
    if (importAddressesText.trim()) formData.append('manual_addresses', importAddressesText.trim());
    if (sessionId) formData.append('session_id', String(sessionId));

    try {
      const res = await fetchWithAuth('/api/romaneio/import', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.detail || 'Falha ao importar adicional');
      }

      const data = await res.json();
      if (data.session_id) setSessionId(data.session_id);
      
      // Atualizar lista de romaneios localmente
      setImportAnalysis(prev => ({
        ...prev,
        total_romaneios: data.imported_romaneios || (prev?.total_romaneios || 0) + 1,
        total_packages: data.session_total_packages || (prev?.total_packages || 0) + data.total_addresses,
        romaneios: [
          ...(prev?.romaneios || []),
          {
            id: data.romaneio_id,
            filename: file.name,
            uploaded_at: new Date().toISOString(),
            package_count: data.total_addresses
          }
        ]
      }));
      if (Array.isArray(data.suspicious_pins) && data.suspicious_pins.length > 0) {
        setSuspiciousPins(prev => [...prev, ...data.suspicious_pins]);
      }
      
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';

    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSessionReport = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWithAuth('/api/session/report');
      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.detail || 'Falha ao gerar relatório');
      }
      const data = await res.json();
      setImportAnalysis(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const openEditorWithCurrentRoutes = () => {
    setEditorInitialBlank(false);
    setRoteirizadorMode('creative');
  };

  const openBlankEditor = () => {
    setEditorInitialBlank(true);
    setRoteirizadorMode('creative');
  };

  const handleOptimize = async () => {
    if (!sessionId) {
      setError('Nenhuma sessão ativa. Importe um romaneio primeiro.');
      return;
    }

    setLoading(true);
    setError(null);
    setRoutes([]);

    try {
      // Se o usuário digitou um nome personalizado, garante que está salvo
      if (sessionName.trim()) {
        await handleRenameSession(sessionName.trim());
      }

      // Chamar endpoint de divisão de rotas (sem exigir valor financeiro antecipado)
      const parsedLat = Number(baseLatInput);
      const parsedLng = Number(baseLngInput);
      const effectiveLat = isValidCoordPair(parsedLat, parsedLng) ? parsedLat : baseLat;
      const effectiveLng = isValidCoordPair(parsedLat, parsedLng) ? parsedLng : baseLng;

      if (isValidCoordPair(effectiveLat, effectiveLng)) {
        await updateBaseLocation(effectiveLat, effectiveLng, baseAddress, { persist: true });
      }

      const res = await fetchWithAuth('/api/routes/divide-and-assign', {
        method: 'POST',
        body: JSON.stringify({ 
          session_id: sessionId,
          num_deliverers: Number(numDeliverers) || 1,
          vehicle: autoVehicle,
          strategy: autoStrategy,
          balance_mode: autoStrategy === 'loop' ? loopBalanceMode : 'equal',
          deliverer_ids: [],
          base_lat: effectiveLat,
          base_lng: effectiveLng,
          base_address: baseAddress || ''
        })
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.detail || 'Falha ao otimizar rotas');
      }

      await res.json();
      await refreshSessionState();
      setEditorInitialBlank(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleAssign = async (routeId, delivererId) => {
    // Se vazio, apenas remove a atribuição localmente
    if (!delivererId) {
      setAssignments(prev => {
        const next = { ...prev };
        delete next[routeId];
        return next;
      });
      return;
    }

    // Atualiza UI imediatamente (optimistic update) - mantém como string para consistência com select
    const delivererIdStr = String(delivererId);
    setAssignments(prev => ({ ...prev, [routeId]: delivererIdStr }));

    try {
      console.log(`🚀 Atribuindo rota ${routeId} ao entregador ${delivererIdStr}`);
      const res = await fetchWithAuth('/api/routes/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ route_id: routeId, deliverer_id: Number(delivererIdStr) })
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({ detail: 'Erro desconhecido' }));
        console.error('❌ Erro na atribuição:', errData);
        // NÃO reverter - mantém a seleção local para o usuário continuar
        // A atribuição será enviada novamente quando clicar em "Confirmar e Enviar"
        console.warn('⚠️ Atribuição local mantida, será sincronizada ao enviar rotas');
        return; // Não lança erro - permite continuar
      }

      const result = await res.json();
      console.log('✅ Atribuição confirmada:', result);
    } catch (err) {
      // Em caso de erro de rede, mantém a atribuição local
      console.error('❌ Erro handleAssign (rede?):', err);
      console.warn('⚠️ Atribuição salva localmente, será sincronizada ao enviar');
      // Não reverte e não mostra erro - permite o usuário continuar
    }
  };

  const handleCancelSession = async () => {
    const hasRoutes = routes && routes.length > 0;
    const msg = hasRoutes
      ? '🛑 Tem certeza que deseja CANCELAR e apagar esta sessão (romaneio e rotas inacabadas)?\n\nEla será removida permanentemente para você importar um novo romaneio do zero.'
      : '🛑 Tem certeza? Isso apagará o romaneio atual para você começar uma nova sessão limpa.';
    if (!confirm(msg)) return;

    setLoading(true);
    setError(null);
    try {
      if (sessionId) {
        const res = await fetchWithAuth(`/api/session/${sessionId}?force=true`, { method: 'DELETE' });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || 'Falha ao cancelar sessão');
        }
      } else {
        await fetchWithAuth('/api/session/cancel-import', { method: 'POST' });
      }
      // Limpa todo o estado local
      setHasRomaneio(false);
      setSessionId(null);
      setSessionName('');
      setImportAnalysis(null);
      setSuspiciousPins([]);
      setRoutes([]);
      setAssignments({});
      setImportRouteValue('');
      setImportAddressesText('');
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setRoteirizadorMode('creative');
    } catch (err) {
      setError('Erro ao cancelar: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleStartRoutes = async () => {
    const allAssigned = routes.length > 0 && routes.every(r => assignments[r.route_id]);
    if (!allAssigned) {
      setError('Selecione um entregador para cada rota antes de iniciar.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      // Converte assignments para formato {route_id: deliverer_telegram_id (number)}
      const assignmentsPayload = {};
      for (const [routeId, delivererId] of Object.entries(assignments)) {
        assignmentsPayload[routeId] = Number(delivererId);
      }
      
      console.log('📤 Enviando atribuições:', { session_id: sessionId, assignments: assignmentsPayload });
      
      const res = await fetchWithAuth(`/routes/assign-multiple`, { 
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId,
          assignments: assignmentsPayload
        })
      });
      
      if (!res.ok) {
        const errData = await res.json().catch(() => ({ detail: 'Erro desconhecido' }));
        throw new Error(errData.detail || 'Falha ao enviar rotas');
      }
      
      const result = await res.json();
      console.log('✅ Rotas enviadas com sucesso:', result);
      
      // Sucesso! Permite usuário escolher próximo passo
      alert('🚀 Rotas enviadas com sucesso! Entregadores foram notificados.');

      // Liberar automaticamente a aba Análise para permitir novo romaneio
      try {
        const rel = await fetchWithAuth(`/api/session/${sessionId}/release`, { method: 'POST' });
        if (rel.ok) {
          // Limpa interface de análise para permitir novo fluxo
          setHasRomaneio(false);
          setSessionId(null);
          setImportAnalysis(null);
          setRoutes([]);
          setAssignments({});
          setImportRouteValue('');
          setFile(null);
          setRoteirizadorMode('creative');
          console.log('✅ Aba Análise liberada automaticamente após envio de rotas');
        } else {
          console.warn('⚠️ Falha ao liberar sessão automaticamente:', await rel.text().catch(() => ''));
        }
      } catch (e) {
        console.warn('⚠️ Erro ao chamar release after assign:', e);
      }
      // Não força redirecionamento - deixa usuário escolher entre mapa ou separação
    } catch (err) {
      console.error('❌ Erro ao enviar rotas:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const allAssigned = routes.length > 0 && routes.every((r) => assignments[r.route_id]);
  const someAssigned = routes.some((r) => assignments[r.route_id]);

  const computeSessionSummary = () => {
    const total = routes.reduce((acc, r) => acc + (r.total_packages || r.stops?.length || 0), 0);
    const delivered = routes.reduce((acc, r) => acc + (r.delivered_count || 0), 0);
    const failed = routes.reduce((acc, r) => acc + (r.failed_count || 0), 0);
    return { total, delivered, failed, subroutesCount: routes.length };
  };

  const handleChangeSubrouteVehicle = async (routeId, nextVehicle) => {
    if (!sessionId || !routeId) return;
    setChangingVehicleRouteId(routeId);
    setError(null);
    try {
      const res = await fetchWithAuth(`/api/routes/${sessionId}/${routeId}/vehicle`, {
        method: 'POST',
        body: JSON.stringify({ vehicle: nextVehicle }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Falha ao trocar veículo da subrota');
      }
      const data = await res.json();
      if (data?.route) {
        setRoutes((prev) =>
          prev.map((r) => ((r.route_id || r.id) === routeId ? { ...r, ...data.route } : r))
        );
      }
      await refreshSessionState();
    } catch (err) {
      setError(err.message);
    } finally {
      setChangingVehicleRouteId(null);
    }
  };

  // Se o Admin abriu uma subrota para executar diretamente (estilo Rota Rápida)
  if (executingRoute) {
    return (
      <>
        <SubrouteExecutor
          sessionId={sessionId}
          sessionName={sessionName || `Sessão ${sessionId?.slice(0, 8) || ''}`}
          route={executingRoute.route}
          routeIndex={executingRoute.index}
          baseLat={baseLat}
          baseLng={baseLng}
          onBack={() => {
            setExecutingRoute(null);
            refreshSessionState();
          }}
          onRouteUpdated={(updatedRoute) => {
            setRoutes((prev) =>
              prev.map((r) => ((r.route_id || r.id) === (updatedRoute.route_id || updatedRoute.id) ? { ...r, ...updatedRoute } : r))
            );
            setExecutingRoute((prev) => (prev ? { ...prev, route: updatedRoute } : null));
          }}
          onSubrouteCompleted={(updatedRoute, summary) => {
            setRoutes((prev) =>
              prev.map((r) => ((r.route_id || r.id) === (updatedRoute.route_id || updatedRoute.id) ? { ...r, ...updatedRoute } : r))
            );
            setExecutingRoute(null);
            setSubrouteBanner(
              `✅ Rota ${executingRoute.index + 1} concluída! (${summary.routes_completed}/${summary.routes_total} subrotas finalizadas). Selecione a próxima subrota.`
            );
            refreshSessionState();
          }}
          onAllRoutesCompleted={(summary) => {
            setClosingSummary({
              total: summary?.total_packages ?? computeSessionSummary().total,
              delivered: summary?.delivered ?? computeSessionSummary().delivered,
              failed: summary?.failed ?? computeSessionSummary().failed,
              subroutesCount: summary?.routes_total ?? routes.length,
            });
            setShowClosingModal(true);
          }}
        />
        <RouteClosingModal
          open={showClosingModal}
          title="Todas as Subrotas Concluídas!"
          subtitle={`"${sessionName || 'Rota do Romaneio'}" (${routes.length} subrotas) — informe os valores antes de salvar no Histórico:`}
          summary={closingSummary || computeSessionSummary()}
          saving={finalizingSession}
          onCancel={() => setShowClosingModal(false)}
          onConfirm={handleFinalizeSessionWithFinance}
        />
      </>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in pb-20">
      {/* Header e Abas internas exibidos apenas se aberto fora do RoteirizadorHub */}
      {!externalMode && (
        <>
          <div className={`rounded-3xl p-6 shadow-lg text-white bg-gradient-to-r from-[#0F172A] via-[#1E293B] to-emerald-950 border border-emerald-500/30 ${responsive.isDesktop ? 'mb-8' : 'mb-5'}`}>
            <h2 className={`font-bold flex items-center gap-2 mb-2 ${responsive.isDesktop ? 'text-3xl' : 'text-2xl'}`}>
              <Sparkles size={responsive.isDesktop ? 36 : 32} /> Roteirizador de Romaneio
            </h2>
            <p className={`${responsive.isDesktop ? 'text-base' : 'text-emerald-100'} opacity-90`}>
              Importe seu romaneio e divida em subrotas no modo automático ou manual.
            </p>
          </div>

          <div className={`grid gap-3 ${responsive.isDesktop ? 'grid-cols-4' : 'grid-cols-2'}`}>
            <button
              onClick={openEditorWithCurrentRoutes}
              className={`${responsive.isDesktop ? 'py-4 px-6' : 'py-3 px-4'} rounded-xl font-bold transition-all flex items-center justify-center ${
                roteirizadorMode === 'creative'
                  ? 'bg-emerald-600 text-white shadow-lg scale-105'
                  : 'bg-white dark:bg-[#1E293B] text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-[#334155] hover:bg-gray-50 dark:hover:bg-gray-700'
              }`}
            >
              <Sparkles size={responsive.isDesktop ? 20 : 18} className="mr-2" />
              {responsive.isDesktop ? 'Roteirizador Manual' : 'Manual'}
            </button>
            <button
              onClick={() => {
                setEditorInitialBlank(false);
                setRoteirizadorMode('automatic');
              }}
              className={`${responsive.isDesktop ? 'py-4 px-6' : 'py-3 px-4'} rounded-xl font-bold transition-all flex items-center justify-center ${
                roteirizadorMode === 'automatic'
                  ? 'bg-blue-600 text-white shadow-lg scale-105'
                  : 'bg-white dark:bg-[#1E293B] text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-[#334155] hover:bg-gray-50 dark:hover:bg-gray-700'
              }`}
            >
              <FileUp size={responsive.isDesktop ? 20 : 18} className="mr-2" />
              {responsive.isDesktop ? 'Roteirizador Automático' : 'Automático'}
            </button>
          </div>
        </>
      )}

      {/* ERRO GLOBAL */}
      {error && (
        <div className={`bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl p-4 flex gap-3 ${responsive.isDesktop ? 'text-base' : 'text-sm'}`}>
          <AlertCircle className="text-red-600 flex-shrink-0" size={responsive.isDesktop ? 24 : 20} />
          <div className="flex-1">
            <p className="font-bold text-red-800 dark:text-red-300">Erro detectado</p>
            <p className="text-red-700 dark:text-red-400 mt-1">{error}</p>
          </div>

          {/* Pasted Addresses (optional for import) */}
          <div className={`bg-white dark:bg-[#1E293B] rounded-xl border border-gray-200 dark:border-[#334155] ${responsive.isDesktop ? 'p-4' : 'p-3'}`}>
            <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-2">📋 Cole lista de endereços para importar (opcional)</label>
            <textarea
              value={importAddressesText}
              onChange={(e) => setImportAddressesText(e.target.value)}
              placeholder={`Bairro\tEndereço completo\nIPANEMA\tEpitácio Pessoa, 2030 202\nLEBLON\tAvenida General San Martin 900\n...`}
              className={`w-full border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white font-mono text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all outline-none resize-none ${responsive.isDesktop ? 'h-28 p-3' : 'h-20 p-2'}`}
            />
            <p className="text-xs text-gray-400 mt-2">Aceita linhas no formato "Bairro[TAB]Endereço" ou apenas endereço por linha. Isso será importado como romaneio e criará uma sessão.</p>
          </div>
          
          <button onClick={() => setError(null)} className="text-red-500 hover:text-red-700">✕</button>
        </div>
      )}

      {/* ===== ABA 1: MODO CRIATIVO ===== */}
      {roteirizadorMode === 'creative' && (
        <div className="space-y-4">
          {!hasRomaneio ? (
            <div className="bg-white dark:bg-[#1E293B] p-5 sm:p-8 rounded-2xl border border-gray-200 dark:border-[#334155] text-center shadow-sm space-y-4">
              <Sparkles className="mx-auto text-emerald-500" size={42} />
              <div>
                <h3 className="font-black text-xl text-gray-800 dark:text-white mb-1">Quebrador Manual de Rotas</h3>
                <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400">
                  Importe seu romaneio (Excel Shopee, CSV ou PDF) para dividir os pacotes no mapa com laço, raio e filtros.
                </p>
              </div>

              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-emerald-400/60 dark:border-emerald-500/40 rounded-2xl p-6 text-center cursor-pointer hover:bg-emerald-50/40 dark:hover:bg-emerald-900/10 transition-colors"
              >
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleFileChange}
                  accept=".xlsx,.xls,.csv,.pdf"
                  className="hidden"
                />
                <FileUp size={36} className="mx-auto text-emerald-500 mb-2" />
                {file ? (
                  <div>
                    <p className="font-bold text-emerald-600 text-base">{file.name}</p>
                    <p className="text-xs text-gray-500">{(file.size / 1024).toFixed(1)} KB</p>
                  </div>
                ) : (
                  <div>
                    <p className="font-bold text-gray-700 dark:text-gray-200 text-sm sm:text-base">
                      Toque para escolher o Romaneio
                    </p>
                    <p className="text-xs text-gray-500">Suporta .xlsx, .xls, .csv e .pdf</p>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleImport}
                disabled={loading || (!file && !importAddressesText.trim())}
                className="w-full py-3.5 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-40 text-[#0F172A] font-black text-sm flex items-center justify-center gap-2 shadow-lg"
              >
                <FileUp size={18} />
                {loading ? 'Importando e abrindo mapa...' : 'Importar Romaneio e Abrir Mapa'}
              </button>
            </div>
          ) : (
            <CreativeMode 
              sessionId={sessionId} 
              sessionBase={{lat: baseLat, lng: baseLng, address: baseAddress}}
              initialBlank={editorInitialBlank}
              onSaved={async () => {
                setRoteirizadorMode('automatic');
                await refreshSessionState();
              }} 
            />
          )}
        </div>
      )}

      {/* ===== ABA 2: IMPORTAR ROMANEIO ===== */}
      {roteirizadorMode === 'automatic' && (
        <div className="space-y-4">
          {/* Upload File */}
          <div className={`bg-white dark:bg-[#1E293B] rounded-xl border border-gray-200 dark:border-[#334155] ${responsive.isDesktop ? 'p-6' : 'p-4'}`}>
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-gray-300 dark:border-gray-600 rounded-xl p-8 text-center cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
            >
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileChange}
                accept=".xlsx,.xls"
                className="hidden"
              />
              <FileUp size={48} className="mx-auto text-gray-400 mb-4" />
              {file ? (
                <div>
                  <p className="font-bold text-green-600 text-lg">{file.name}</p>
                  <p className="text-sm text-gray-500">{(file.size / 1024).toFixed(1)} KB</p>
                </div>
              ) : (
                <div>
                  <p className="font-bold text-gray-700 dark:text-gray-300 text-lg">Clique ou arraste arquivo Excel</p>
                  <p className="text-sm text-gray-500">Suporta .xlsx ou .xls (Shopee)</p>
                </div>
              )}
            </div>
          </div>

          {/* Botões Import */}
          {!hasRomaneio ? (
            <button
              onClick={handleImport}
                disabled={loading || (!file && !importAddressesText.trim())}
              className={`w-full btn-primary flex items-center justify-center gap-2 ${responsive.isDesktop ? 'py-4 text-lg' : 'py-3'} ${!file ? '!bg-gray-300 dark:!bg-gray-700 !shadow-none cursor-not-allowed' : ''}`}
            >
              {loading ? (
                <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-white"></div>
              ) : (
                <>
                  <FileUp size={24} />
                  <span>Importar Romaneio</span>
                </>
              )}
            </button>
          ) : (
            <div className="space-y-4">
              {/* Nome Personalizado da Rota / Sessão */}
              <div className={`bg-white dark:bg-[#1E293B] rounded-xl border border-gray-200 dark:border-[#334155] ${responsive.isDesktop ? 'p-6' : 'p-4'}`}>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-2 flex items-center gap-2">
                  <Tag size={16} className="text-emerald-600" />
                  Nome desta Rota (como vai aparecer no Histórico)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={sessionName}
                    onChange={(e) => setSessionName(e.target.value)}
                    onBlur={() => handleRenameSession()}
                    placeholder="Ex: Rota Shopee, Romaneio Manhã..."
                    className="input-premium flex-1"
                  />
                  <button
                    type="button"
                    disabled={savingName || !sessionName.trim()}
                    onClick={() => handleRenameSession()}
                    className="px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm disabled:opacity-50"
                  >
                    {savingName ? '...' : 'Salvar'}
                  </button>
                </div>
                <p className="text-xs text-gray-400 mt-1.5">
                  Todas as subrotas (Rota 1, 2, 3...) ficarão agrupadas dentro deste nome no Histórico.
                </p>
              </div>

              {/* Seção: Romaneios Importados */}
              <div className={`bg-gradient-to-br from-blue-50 to-cyan-50 dark:from-blue-900/20 dark:to-cyan-900/20 border-2 border-blue-200 dark:border-blue-800 rounded-xl p-4`}>
                <h4 className="font-bold text-blue-900 dark:text-blue-300 mb-3 flex items-center gap-2">
                  📂 Romaneios Importados ({sessionId && importAnalysis?.total_romaneios ? importAnalysis.total_romaneios : '0'})
                </h4>
                
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {importAnalysis?.romaneios && importAnalysis.romaneios.length > 0 ? (
                    importAnalysis.romaneios.map((rom, idx) => (
                      <div key={rom.id} className="bg-white dark:bg-[#1E293B] p-3 rounded-lg flex items-start justify-between border border-blue-200 dark:border-blue-700 hover:shadow-md transition-shadow">
                        <div className="flex-1">
                          <p className="font-bold text-gray-900 dark:text-white text-sm">{idx + 1}. {rom.filename || 'Sem nome'}</p>
                          <p className="text-xs text-gray-600 dark:text-gray-400">
                            {rom.package_count} pacotes • {new Date(rom.uploaded_at).toLocaleTimeString()}
                          </p>
                        </div>
                        <button
                          onClick={() => {
                            if (confirm(`❌ Remover "${rom.filename}"?`)) {
                              fetchWithAuth(`/api/romaneio/romaneio/${sessionId}/${rom.id}`, { method: 'DELETE' })
                                .then(() => handleSessionReport())
                                .catch(e => setError(`Erro ao remover: ${e.message}`));
                            }
                          }}
                          className="text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/30 p-1 rounded ml-2"
                          title="Remover romaneio"
                        >
                          ✕
                        </button>
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-gray-500 italic">Nenhum romaneio listado</p>
                  )}
                </div>
              </div>

              {/* Botões: + Add / Relatório / Cancelar */}
              <div className={`grid gap-3 ${responsive.isDesktop ? 'grid-cols-2' : 'grid-cols-1'}`}>
                <button
                  onClick={handleImportAdditional}
                    disabled={loading || (!file && !importAddressesText.trim())}
                  className="btn-secondary flex items-center justify-center gap-2 !border-blue-300 dark:!border-blue-700 !text-blue-700 dark:!text-blue-300 hover:!bg-blue-50 dark:hover:!bg-blue-900/30"
                >
                  <FileUp size={20} />
                  {loading ? 'Importando...' : '+ Add Outro Romaneio'}
                </button>
                <button
                  onClick={handleSessionReport}
                  disabled={loading}
                  className="btn-primary flex items-center justify-center gap-2"
                >
                  <Sparkles size={20} />
                  {loading ? 'Carregando...' : '✨ Gerar Relatório Completo'}
                </button>
              </div>
              
              {/* Botão Cancelar separado */}
              <button
                onClick={handleCancelSession}
                disabled={loading}
                className="w-full btn-danger-outline flex items-center justify-center gap-2"
              >
                ● Cancelar Sessão (Limpar tudo)
              </button>

              {/* Revisar / Excluir Pacotes do Romaneio antes da quebra */}
              <div className="bg-white dark:bg-[#1E293B] rounded-xl border border-gray-200 dark:border-[#334155] overflow-hidden">
                <button
                  type="button"
                  onClick={() => {
                    const next = !showPackagesReview;
                    setShowPackagesReview(next);
                    if (next) loadSessionPackages();
                  }}
                  className="w-full px-4 py-3 flex items-center justify-between text-sm font-bold text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-[#0F172A]/40"
                >
                  <span className="flex items-center gap-2">
                    <Package size={16} className="text-amber-500" />
                    Revisar / Excluir Endereços do Romaneio ({sessionPackages.length || importAnalysis?.romaneios?.reduce((a, r) => a + (r.package_count || 0), 0) || 'ver'})
                  </span>
                  {showPackagesReview ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </button>

                {showPackagesReview && (
                  <div className="p-3 border-t border-gray-200 dark:border-[#334155] space-y-2.5">
                    <div className="relative">
                      <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                      <input
                        type="text"
                        value={packagesSearch}
                        onChange={(e) => setPackagesSearch(e.target.value)}
                        placeholder="Filtrar endereço, bairro ou código para excluir..."
                        className="input-premium !pl-9 text-xs"
                      />
                    </div>
                    {loadingPackages ? (
                      <p className="text-xs text-gray-500 py-3 text-center">Carregando endereços...</p>
                    ) : (
                      <div className="max-h-60 overflow-y-auto space-y-1.5">
                        {sessionPackages
                          .filter((p) => {
                            const q = packagesSearch.trim().toLowerCase();
                            if (!q) return true;
                            return `${p.address} ${p.bairro} ${p.package_id}`.toLowerCase().includes(q);
                          })
                          .map((p) => (
                            <div
                              key={p.package_id}
                              className="flex items-center justify-between gap-2 p-2 rounded-lg bg-gray-50 dark:bg-[#0F172A]/60 border border-gray-100 dark:border-[#334155]"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-bold text-gray-800 dark:text-gray-100 truncate">{p.address}</p>
                                <p className="text-[10px] text-gray-500 truncate">
                                  {p.bairro ? `${p.bairro} • ` : ''}{p.package_id}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleRemoveSessionPackage(p.package_id)}
                                className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-100 dark:hover:bg-rose-900/30 flex-shrink-0"
                                title="Excluir pacote do romaneio"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Resultado da Importação */}
          {importAnalysis && (
            <div className="space-y-4 animate-fade-in">
              <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-xl p-4 flex items-center gap-3">
                <div className="bg-green-100 p-2 rounded-full text-green-600">
                  <Sparkles size={24} />
                </div>
                <div>
                  <p className="font-bold text-green-900 dark:text-green-300">Sessão Gerada!</p>
                  <p className="text-sm text-green-800 dark:text-green-400">Próximo: Otimizar e distribuir entregadores</p>
                </div>
              </div>

              {importAnalysis.formatted && (
                <div className={`bg-white dark:bg-[#1E293B] rounded-xl border border-gray-200 dark:border-[#334155] space-y-4 ${responsive.isDesktop ? 'p-6' : 'p-4'}`}>
                  <h4 className="font-bold text-gray-900 dark:text-white flex items-center gap-2">
                    <TrendingUp size={20} className="text-blue-600" />
                    Análise da Sessão
                  </h4>

                  <div className={`grid gap-3 ${responsive.isDesktop ? 'grid-cols-3' : 'grid-cols-2'}`}>
                    <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg text-center">
                      <p className="text-xs text-gray-500 uppercase">Tipo</p>
                      <p className="font-bold text-gray-900 dark:text-white text-lg">{importAnalysis.formatted.header?.type}</p>
                    </div>
                    <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg text-center">
                      <p className="text-xs text-gray-500 uppercase">Score Logístico</p>
                      <p className="font-bold text-gray-900 dark:text-white text-2xl text-blue-600">{importAnalysis.formatted.header?.score}</p>
                    </div>
                    <div className="bg-gray-50 dark:bg-gray-700 p-3 rounded-lg text-center">
                      <p className="text-xs text-gray-500 uppercase">Tempo Total Est.</p>
                      <p className="font-bold text-gray-900 dark:text-white">{importAnalysis.formatted.earnings?.time_estimate}</p>
                    </div>
                  </div>

                  {importAnalysis.formatted.top_drops?.length > 0 && (
                    <div>
                      <p className="text-sm font-bold text-gray-900 dark:text-white mb-2">🔥 Top Drops</p>
                      <div className="grid gap-2 grid-cols-1 md:grid-cols-2">
                        {importAnalysis.formatted.top_drops.map((drop, i) => (
                          <div key={i} className="flex items-center justify-between bg-gray-50 dark:bg-gray-700 rounded-lg p-3 border border-gray-100 dark:border-gray-600">
                            <div className="flex items-center gap-3">
                              <span className="text-2xl">{drop.emoji}</span>
                              <span className="font-semibold text-gray-900 dark:text-white">{drop.street}</span>
                            </div>
                            <span className="text-xs font-bold bg-white dark:bg-gray-600 px-2 py-1 rounded text-gray-600 dark:text-gray-300">{drop.count} entregas</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {importAnalysis.minimap_url && (
                <div className="bg-white dark:bg-[#1E293B] rounded-xl border border-gray-200 dark:border-[#334155] overflow-hidden">
                  <div className="bg-gradient-to-r from-[#0F172A] to-emerald-900 p-4 text-white font-bold flex items-center gap-2">
                    <Map size={20} /> Minimapa da Sessão
                  </div>
                  <iframe
                    src={importAnalysis.minimap_url}
                    className="w-full h-96 border-0"
                    title="Minimapa da Sessão"
                    allowFullScreen=""
                  />
                </div>
              )}
            </div>
          )}

          {/* Alerta de Pinos Suspeitos detectados na importação */}
          {suspiciousPins.length > 0 && (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700 rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-bold text-amber-800 dark:text-amber-200">
                  ⚠️ {suspiciousPins.length} pino(s) com coordenada suspeita detectado(s) no romaneio
                </p>
                <button
                  type="button"
                  onClick={() => setSuspiciousPins([])}
                  className="text-xs font-bold text-amber-700 dark:text-amber-300 hover:underline"
                >
                  Dispensar
                </button>
              </div>
              <ul className="space-y-1 text-xs text-amber-900 dark:text-amber-100">
                {suspiciousPins.slice(0, 6).map((pin, idx) => (
                  <li key={`${pin.package_id || idx}-${idx}`} className="flex flex-wrap gap-x-2">
                    <span className="font-bold">{pin.address}</span>
                    <span className="opacity-80">— {pin.reason}</span>
                  </li>
                ))}
                {suspiciousPins.length > 6 && (
                  <li className="italic opacity-75">
                    ... e mais {suspiciousPins.length - 6} pino(s) suspeito(s).
                  </li>
                )}
              </ul>
            </div>
          )}

          {/* Configuração da Base + Otimize Section */}
          {hasRomaneio && (
            <div className={`bg-white dark:bg-[#1E293B] rounded-xl border border-gray-200 dark:border-[#334155] ${responsive.isDesktop ? 'p-6' : 'p-4'} space-y-4`}>
              
              {/* Localização da Base */}
              <div className="bg-orange-50 dark:bg-orange-900/20 rounded-lg p-4 border border-orange-200 dark:border-orange-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-sm font-bold text-orange-700 dark:text-orange-300">
                    🏠 Localização da Base (ponto de partida das rotas)
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={handleUseCurrentBaseLocation}
                      disabled={baseGpsLoading}
                      className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white flex items-center gap-1.5 shadow-sm transition-all active:scale-95"
                    >
                      {baseGpsLoading ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Crosshair size={14} />
                      )}
                      {baseGpsLoading ? 'Obtendo GPS...' : 'Usar minha localização atual'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowBaseMap(!showBaseMap)}
                      className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white dark:bg-[#1E293B] text-orange-700 dark:text-orange-300 border border-orange-300 dark:border-orange-700 hover:bg-orange-100/60 dark:hover:bg-orange-900/30 flex items-center gap-1.5 transition-all"
                    >
                      <MapPin size={14} /> {showBaseMap ? 'Ocultar Mapa' : 'Selecionar no Mapa'}
                    </button>
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-2">
                  <div>
                    <label className="text-xs text-gray-500 dark:text-gray-400 mb-1 block">
                      Endereço da base (busca automática)
                    </label>
                    <AddressAutocompleteInput
                      value={baseAddress}
                      onChange={(val) => setBaseAddress(val)}
                      onSelectSuggestion={(item) => {
                        if (item && isValidCoordPair(item.lat, item.lng)) {
                          updateBaseLocation(item.lat, item.lng, item.address || '', { persist: true });
                          setBaseStatusMsg(`📍 Base definida: ${item.address}`);
                        }
                      }}
                      biasCoords={isValidCoordPair(baseLat, baseLng) ? { lat: baseLat, lng: baseLng } : null}
                      placeholder="Digite o endereço da base..."
                    />
                  </div>
                  <div className="flex gap-2">
                    <div className="flex-1">
                      <label className="text-xs text-gray-500 dark:text-gray-400 mb-1 block">Latitude</label>
                      <input
                        type="number"
                        step="0.0001"
                        value={baseLatInput}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setBaseLatInput(raw);
                          const n = parseFloat(raw);
                          if (isValidCoordPair(n, baseLng)) {
                            setBaseLat(n);
                          }
                        }}
                        onBlur={() => {
                          const n = parseFloat(baseLatInput);
                          if (isValidCoordPair(n, baseLng)) {
                            updateBaseLocation(n, baseLng, baseAddress, { persist: true });
                          } else {
                            setBaseLatInput(String(baseLat));
                          }
                        }}
                        className="input-premium text-sm"
                      />
                    </div>
                    <div className="flex-1">
                      <label className="text-xs text-gray-500 dark:text-gray-400 mb-1 block">Longitude</label>
                      <input
                        type="number"
                        step="0.0001"
                        value={baseLngInput}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setBaseLngInput(raw);
                          const n = parseFloat(raw);
                          if (isValidCoordPair(baseLat, n)) {
                            setBaseLng(n);
                          }
                        }}
                        onBlur={() => {
                          const n = parseFloat(baseLngInput);
                          if (isValidCoordPair(baseLat, n)) {
                            updateBaseLocation(baseLat, n, baseAddress, { persist: true });
                          } else {
                            setBaseLngInput(String(baseLng));
                          }
                        }}
                        className="input-premium text-sm"
                      />
                    </div>
                  </div>
                </div>

                {baseStatusMsg && (
                  <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                    {baseStatusMsg}
                  </p>
                )}
                
                {showBaseMap && (
                  <div className="mt-2">
                    <BaseLocationSelector
                      lat={baseLat}
                      lng={baseLng}
                      onLocationChange={(lat, lng) => {
                        updateBaseLocation(lat, lng, `Ponto no mapa (${lat.toFixed(5)}, ${lng.toFixed(5)})`, { persist: true });
                        setBaseStatusMsg(`📍 Base ajustada no mapa (${lat.toFixed(5)}, ${lng.toFixed(5)})`);
                      }}
                      height="256px"
                    />
                  </div>
                )}
              </div>
              
              {/* Quantidade de Entregadores + Veículo Padrão */}
              <div className="grid gap-3 md:grid-cols-2">
                {autoStrategy === 'street' ? (
                  <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 flex items-center gap-2.5">
                    <span className="text-lg">🛣️</span>
                    <div>
                      <p className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
                        Subrotas automáticas por rua
                      </p>
                      <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                        Cria automaticamente 1 subrota para cada rua única do romaneio.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div>
                    <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-2">
                      📍 Quantos Entregadores / Subrotas?
                    </label>
                    <div className="relative">
                      <Users className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={20}/>
                      <input
                        type="number"
                        min="1"
                        max="10"
                        value={numDeliverers}
                        onChange={(e) => setNumDeliverers(e.target.value)}
                        className="input-premium !pl-10"
                      />
                    </div>
                  </div>
                )}
                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-2">
                    🚲 Veículo Padrão da Quebra
                  </label>
                  <div className="grid grid-cols-2 gap-2 bg-slate-100 dark:bg-[#0F172A] p-1 rounded-xl border border-slate-200 dark:border-[#334155]">
                    <button
                      type="button"
                      onClick={() => setAutoVehicle('bike')}
                      className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                        autoVehicle === 'bike'
                          ? 'bg-[#10B981] text-[#0F172A] shadow-sm'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <Bike size={15} /> Bike (contramão)
                    </button>
                    <button
                      type="button"
                      onClick={() => setAutoVehicle('car')}
                      className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                        autoVehicle === 'car'
                          ? 'bg-[#10B981] text-[#0F172A] shadow-sm'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <Car size={15} /> Carro
                    </button>
                  </div>
                </div>
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-2">
                  🧭 Estratégia de Quebra Automática
                </label>
                <div className="grid grid-cols-2 gap-2 bg-slate-100 dark:bg-[#0F172A] p-1 rounded-xl border border-slate-200 dark:border-[#334155]">
                  {[
                    { id: 'loop', label: 'Laço Perfeito', desc: 'Zigue-zague por rua + volta à base' },
                    { id: 'street', label: 'Por Rua', desc: '1 subrota por rua' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setAutoStrategy(opt.id)}
                      className={`py-2 px-2 rounded-lg text-center transition-all ${
                        autoStrategy === opt.id
                          ? 'bg-[#10B981] text-[#0F172A] shadow-sm'
                          : 'text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      <div className="text-xs font-bold">{opt.label}</div>
                      <div className={`text-[10px] leading-tight mt-0.5 ${autoStrategy === opt.id ? 'text-[#0F172A]/80 font-semibold' : 'text-slate-400'}`}>
                        {opt.desc}
                      </div>
                    </button>
                  ))}
                </div>
                {autoStrategy === 'loop' && (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 dark:bg-[#0F172A]/70 border border-slate-200 dark:border-[#334155] px-3 py-2">
                    <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                      ⚖️ Balanceamento do Laço:
                    </span>
                    <div className="flex gap-1.5">
                      {[
                        { id: 'equal', label: 'Igual por rota' },
                        { id: 'lighter_far', label: 'Distante + leve' },
                      ].map((bm) => (
                        <button
                          key={bm.id}
                          type="button"
                          onClick={() => setLoopBalanceMode(bm.id)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                            loopBalanceMode === bm.id
                              ? 'bg-[#10B981] text-[#0F172A] shadow-sm'
                              : 'bg-white dark:bg-[#1E293B] text-slate-500 dark:text-slate-300 border border-slate-200 dark:border-[#334155]'
                          }`}
                        >
                          {bm.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <button
                onClick={handleOptimize}
                disabled={loading || !hasRomaneio}
                className="w-full btn-success flex items-center justify-center gap-2 py-3.5"
              >
                {loading ? 'Processando...' : '🚀 Otimizar Subrotas'}
              </button>
            </div>
          )}

          {/* Subrotas da Sessão (Execução Direta + Atribuição Opcional) */}
          {routes.length > 0 && (
            <div className="space-y-4 animate-fade-in-up">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold text-xl text-gray-900 dark:text-white flex items-center gap-2">
                    <Navigation size={22} className="text-emerald-600" />
                    {sessionName || 'Subrotas do Romaneio'} ({routes.length} {routes.length === 1 ? 'subrota' : 'subrotas'})
                  </h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Execute qualquer subrota direto por aqui (estilo Rota Rápida) ou delegue para um entregador.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setClosingSummary(computeSessionSummary());
                    setShowClosingModal(true);
                  }}
                  className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-md"
                >
                  <Flag size={15} /> Finalizar Rota Completa
                </button>
              </div>

              {subrouteBanner && (
                <div className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200 rounded-xl p-3.5 text-sm font-bold flex items-center justify-between gap-2">
                  <span>{subrouteBanner}</span>
                  <button onClick={() => setSubrouteBanner('')} className="text-emerald-600 hover:text-emerald-800 px-1">✕</button>
                </div>
              )}
              
              <div className={`grid gap-4 ${responsive.isDesktop ? 'grid-cols-2' : 'grid-cols-1'}`}>
                {routes.map((route, idx) => {
                  const delivered = route.delivered_count || 0;
                  const failed = route.failed_count || 0;
                  const total = route.total_packages || route.stops?.length || 0;
                  const done = delivered + failed;
                  const isCompleted = Boolean(route.is_completed) || (total > 0 && done >= total);
                  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

                  return (
                  <div 
                    key={route.route_id} 
                    className={`bg-white dark:bg-[#1E293B] rounded-xl p-5 border-2 transition-all shadow-sm ${
                      isCompleted
                        ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/30 dark:bg-emerald-900/10'
                        : 'border-gray-100 dark:border-[#334155] hover:border-emerald-200 dark:hover:border-emerald-900'
                    }`}
                    style={{ borderLeftColor: route.color, borderLeftWidth: '5px' }}
                  >
                    <div className="flex justify-between items-start mb-3">
                      <div className="flex items-center gap-2">
                        <div 
                          className="w-4 h-4 rounded-full flex-shrink-0" 
                          style={{ backgroundColor: route.color }}
                        />
                        <div>
                          <p className="font-bold text-lg text-gray-900 dark:text-white flex items-center gap-2">
                            Rota {idx + 1}
                            {isCompleted && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-black bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 rounded-full">
                                <CheckCircle2 size={12} /> Concluída
                              </span>
                            )}
                          </p>
                          <p className="text-sm text-gray-500">
                            {route.unique_stops_count ? `${route.unique_stops_count} paradas • ` : ''}{total} pacotes • {done}/{total} finalizados ({pct}%)
                          </p>
                          {(route.distance_km > 0 || route.estimated_duration_min) && (
                            <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400 mt-0.5 tabular-nums">
                              {route.vehicle === 'car' ? '🚗 Carro' : '🚲 Bike'} • {Number(route.distance_km || 0).toFixed(1)} km
                              {route.estimated_duration_min ? ` • ~${Math.round(route.estimated_duration_min)} min` : ''}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <div className="bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 px-3 py-1 rounded-full text-xs font-bold">
                          {route.percentage_load ? `${route.percentage_load}% volume` : 'Auto'}
                        </div>
                        {/* Troca rápida de veículo por subrota */}
                        <div className="flex bg-slate-100 dark:bg-[#0F172A] p-0.5 rounded-lg border border-slate-200 dark:border-[#334155]">
                          <button
                            type="button"
                            disabled={changingVehicleRouteId === (route.route_id || route.id)}
                            onClick={() => handleChangeSubrouteVehicle(route.route_id || route.id, 'bike')}
                            className={`px-2 py-0.5 rounded text-[10px] font-bold flex items-center gap-1 ${
                              (route.vehicle || 'bike') === 'bike'
                                ? 'bg-[#10B981] text-[#0F172A]'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            <Bike size={11} /> Bike
                          </button>
                          <button
                            type="button"
                            disabled={changingVehicleRouteId === (route.route_id || route.id)}
                            onClick={() => handleChangeSubrouteVehicle(route.route_id || route.id, 'car')}
                            className={`px-2 py-0.5 rounded text-[10px] font-bold flex items-center gap-1 ${
                              route.vehicle === 'car'
                                ? 'bg-[#10B981] text-[#0F172A]'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            <Car size={11} /> Carro
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Barra de progresso da subrota */}
                    <div className="w-full h-2 bg-gray-100 dark:bg-gray-700 rounded-full overflow-hidden mb-3">
                      <div
                        className="h-full bg-emerald-500 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    {/* MAPA VISUAL DA ROTA */}
                    {route.points_sample && route.points_sample.length > 0 && (
                      <div className="mb-4">
                        <RoutePreviewMap
                          points={route.points_sample}
                          baseLat={baseLat}
                          baseLng={baseLng}
                          color={route.color}
                          routeIndex={idx}
                          height="190px"
                          geometry={route.geometry || route.route_geometry || null}
                        />
                      </div>
                    )}

                    {/* Botão Principal: Executar Subrota Diretamente (+ Separação se houver rastreio) */}
                    <div className={`flex gap-2 mb-3 ${route.has_tracking && onGoToSeparation ? 'flex-col sm:flex-row' : ''}`}>
                      <button
                        type="button"
                        onClick={() => setExecutingRoute({ route, index: idx })}
                        className={`flex-1 py-3 rounded-xl font-black text-sm flex items-center justify-center gap-2 shadow-md transition-all active:scale-95 ${
                          isCompleted
                            ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-200'
                            : 'bg-blue-600 hover:bg-blue-700 text-white'
                        }`}
                      >
                        <Play size={16} />
                        {isCompleted ? `Revisar Rota ${idx + 1}` : done > 0 ? `Continuar Rota ${idx + 1}` : `Executar Rota ${idx + 1} agora`}
                      </button>
                      {route.has_tracking && onGoToSeparation && (
                        <button
                          type="button"
                          onClick={onGoToSeparation}
                          className="px-4 py-3 rounded-xl font-black text-xs sm:text-sm bg-amber-500 hover:bg-amber-600 text-slate-950 flex items-center justify-center gap-1.5 shadow-md active:scale-95"
                        >
                          <Package size={16} /> Separar Pacotes
                        </button>
                      )}
                    </div>

                    {/* Atribuição Opcional para Equipe */}
                    <div className="pt-2 border-t border-gray-100 dark:border-[#334155]">
                      <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">
                        Opcional: Delegar para entregador
                      </label>
                      <select
                        value={String(assignments[route.route_id] || '')}
                        onChange={(e) => {
                          const value = e.target.value;
                          handleAssign(route.route_id, value);
                        }}
                        className="w-full p-2.5 text-sm border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 text-gray-900 dark:text-white font-medium focus:ring-2 focus:ring-emerald-500 outline-none cursor-pointer"
                      >
                        <option value="">Eu mesmo (Admin)</option>
                        {deliverers.map(d => (
                          <option key={d.id} value={String(d.id)}>{d.name}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                );
                })}
              </div>

              {someAssigned && (
                <div className="pt-2">
                  <button
                    onClick={handleStartRoutes}
                    disabled={!allAssigned || loading}
                    className={`w-full flex items-center justify-center gap-2 text-base ${allAssigned ? 'btn-success' : 'btn-secondary !cursor-not-allowed !opacity-60'}`}
                  >
                    {loading ? 'Enviando...' : (
                      <>
                        <Send size={20} />
                        Enviar Rotas Atribuídas para Equipe
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Modal de Fechamento Financeiro (Valor Recebido + Custo) */}
      <RouteClosingModal
        open={showClosingModal}
        title="Finalizar Rota Completa"
        subtitle={`"${sessionName || 'Rota do Romaneio'}" (${routes.length} subrotas) — informe os valores antes de salvar no Histórico:`}
        summary={closingSummary || computeSessionSummary()}
        saving={finalizingSession}
        onCancel={() => setShowClosingModal(false)}
        onConfirm={handleFinalizeSessionWithFinance}
      />

      {/* BarcodeScanner Modal */}
      {showScanner && (
        <BarcodeScanner 
          onScan={(codes) => {
            if (codes && codes.length > 0) {
              // Adicionar códigos escaneados ao campo de endereços
              const newCodes = codes.join('\n');
              setAddressesText(prev => prev ? prev + '\n' + newCodes : newCodes);
            }
          }}
          onClose={() => setShowScanner(false)}
        />
      )}
    </div>
  );
}

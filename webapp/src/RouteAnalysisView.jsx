import React, { useState, useRef, useEffect } from 'react';
import { FileUp, Sparkles, MapPin, AlertCircle, Users, Send, Map, TrendingUp, Navigation, Play, CheckCircle2, Flag, Tag } from 'lucide-react';
import { useResponsive } from './hooks/useResponsive';
import BarcodeScanner from './components/BarcodeScanner';
import RoutePreviewMap from './components/RoutePreviewMap';
import BaseLocationSelector from './components/BaseLocationSelector';
import CreativeMode from './components/CreativeMode';
import SubrouteExecutor from './components/SubrouteExecutor';
import RouteClosingModal from './components/RouteClosingModal';
import { fetchWithAuth } from './api_client';

export default function RouteAnalysisView({ externalMode = null, onModeChange = null }) {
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
  const [routes, setRoutes] = useState([]);
  const [assignments, setAssignments] = useState({});
  const [editorInitialBlank, setEditorInitialBlank] = useState(false);
  const [executingRoute, setExecutingRoute] = useState(null); // { route, index }
  const [subrouteBanner, setSubrouteBanner] = useState('');
  const [showClosingModal, setShowClosingModal] = useState(false);
  const [closingSummary, setClosingSummary] = useState(null);
  const [finalizingSession, setFinalizingSession] = useState(false);
  
  // ===== LOCALIZAÇÃO DA BASE =====
  const [baseAddress, setBaseAddress] = useState('');
  const [baseLat, setBaseLat] = useState(-22.9068);
  const [baseLng, setBaseLng] = useState(-43.1729);
  const [showBaseMap, setShowBaseMap] = useState(false);
  
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [deliverers, setDeliverers] = useState([]);
  const fileInputRef = useRef(null);
  const [showScanner, setShowScanner] = useState(false);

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
          if (data.base_lat) setBaseLat(data.base_lat);
          if (data.base_lng) setBaseLng(data.base_lng);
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
      
      // Atualizar estados imediatamente
      setHasRomaneio(true);
      setRoteirizadorMode('automatic');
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
      const res = await fetchWithAuth('/api/routes/divide-and-assign', {
        method: 'POST',
        body: JSON.stringify({ 
          session_id: sessionId,
          num_deliverers: Number(numDeliverers) || 1,
          deliverer_ids: [],
          base_lat: baseLat,
          base_lng: baseLng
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
    // Se já existirem rotas geradas e/ou atribuídas, NÃO limpar a sessão completamente
    // — ao invés disso apenas libera a aba Análise para permitir novo romaneio.
    const hasRoutes = routes && routes.length > 0;
    const hasAssignments = assignments && Object.keys(assignments).length > 0;

    if (hasRoutes || hasAssignments) {
      if (!confirm('🟡 Existem rotas/atribuições geradas. Deseja LIBERAR a aba Análise (recomendado) em vez de apagar tudo?\n\nOK = Liberar Análise • Cancel = Apagar tudo')) return;

      setLoading(true);
      try {
        // Chama endpoint que apenas desassocia a sessão do foco (mantém ativa para mapa/separação)
        const res = await fetchWithAuth(`/api/session/${sessionId}/release`, { method: 'POST' });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || 'Falha ao liberar sessão');
        }

        // Atualiza estado local: libera a tela de Análise sem apagar a sessão
        setHasRomaneio(false);
        setSessionId(null);
        setImportAnalysis(null);
        setRoutes([]);
        setAssignments({});
        setImportRouteValue('');
        setFile(null);
        setRoteirizadorMode('creative');
      } catch (err) {
        setError('Erro ao liberar: ' + err.message);
      } finally {
        setLoading(false);
      }

      return;
    }

    // Caso não haja rotas/atribuições, manter comportamento antigo: limpar import
    if (!confirm('🛑 Tem certeza? Isso apagará todos os romaneios e rotas atuais.')) return;

    setLoading(true);
    try {
      await fetchWithAuth('/api/session/cancel-import', { method: 'POST' });
      // Reset local state
      setHasRomaneio(false);
      setSessionId(null);
      setImportAnalysis(null);
      setRoutes([]);
      setAssignments({});
      setImportRouteValue('');
      setFile(null);
      setRoteirizadorMode('creative'); // Volta por padrão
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
            <div className="bg-white dark:bg-[#1E293B] p-8 rounded-xl border border-gray-200 dark:border-[#334155] text-center shadow-sm">
              <Sparkles className="mx-auto text-emerald-500 mb-4" size={48} />
              <h3 className="font-bold text-xl text-gray-800 dark:text-white mb-2">Bem-vindo ao Modo Criativo</h3>
              <p className="text-gray-600 dark:text-gray-400 mb-6">
                Para começar a criar suas rotas manualmente com filtros inteligentes e mapa interativo, primeiro importe um romaneio.
              </p>
              <button 
                onClick={() => setRoteirizadorMode('automatic')}
                className="btn-primary"
              >
                Ir para Importação
              </button>
            </div>
          ) : (
            <CreativeMode 
              sessionId={sessionId} 
              sessionBase={{lat: baseLat, lng: baseLng}}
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

          {/* Configuração da Base + Otimize Section */}
          {hasRomaneio && (
            <div className={`bg-white dark:bg-[#1E293B] rounded-xl border border-gray-200 dark:border-[#334155] ${responsive.isDesktop ? 'p-6' : 'p-4'} space-y-4`}>
              
              {/* Localização da Base */}
              <div className="bg-orange-50 dark:bg-orange-900/20 rounded-lg p-4 border border-orange-200 dark:border-orange-800">
                <label className="block text-sm font-bold text-orange-700 dark:text-orange-300 mb-2">
                  🏠 Localização da Base (ponto de partida das rotas)
                </label>
                <div className="grid gap-3 md:grid-cols-3">
                  <div>
                    <input
                      type="text"
                      placeholder="Endereço da base (opcional)"
                      value={baseAddress}
                      onChange={(e) => setBaseAddress(e.target.value)}
                      className="input-premium text-sm"
                    />
                  </div>
                  <div className="flex gap-2">
                    <div className="flex-1">
                      <label className="text-xs text-gray-500">Latitude</label>
                      <input
                        type="number"
                        step="0.0001"
                        value={baseLat}
                        onChange={(e) => setBaseLat(parseFloat(e.target.value))}
                        className="input-premium text-sm"
                      />
                    </div>
                    <div className="flex-1">
                      <label className="text-xs text-gray-500">Longitude</label>
                      <input
                        type="number"
                        step="0.0001"
                        value={baseLng}
                        onChange={(e) => setBaseLng(parseFloat(e.target.value))}
                        className="input-premium text-sm"
                      />
                    </div>
                  </div>
                  <button
                    onClick={() => setShowBaseMap(!showBaseMap)}
                    className="btn-secondary text-sm flex items-center justify-center gap-1"
                  >
                    <MapPin size={16} /> {showBaseMap ? 'Ocultar Mapa' : 'Selecionar no Mapa'}
                  </button>
                </div>
                
                {showBaseMap && (
                  <div className="mt-3">
                    <BaseLocationSelector
                      lat={baseLat}
                      lng={baseLng}
                      onLocationChange={(lat, lng) => {
                        setBaseLat(lat);
                        setBaseLng(lng);
                      }}
                      height="256px"
                    />
                  </div>
                )}
              </div>
              
              {/* Quantidade de Entregadores */}
              <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-2">
                📍 Quantos Entregadores para dividir?
              </label>
              <div className={`flex gap-3 ${responsive.isDesktop ? 'flex-row items-center' : 'flex-col'}`}>
                <div className="relative flex-1">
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
                <button
                  onClick={handleOptimize}
                  disabled={loading || !hasRomaneio}
                  className={`btn-success flex items-center justify-center gap-2 ${responsive.isDesktop ? '' : 'w-full'}`}
                >
                  {loading ? 'Processando...' : '🚀 Otimizar Rotas'}
                </button>
              </div>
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
                            {total} pacotes • {done}/{total} finalizados ({pct}%)
                          </p>
                        </div>
                      </div>
                      <div className="bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 px-3 py-1 rounded-full text-xs font-bold">
                        {route.percentage_load ? `${route.percentage_load}% volume` : 'Auto'}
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

                    {/* Botão Principal: Executar Subrota Diretamente */}
                    <button
                      type="button"
                      onClick={() => setExecutingRoute({ route, index: idx })}
                      className={`w-full mb-3 py-3 rounded-xl font-black text-sm flex items-center justify-center gap-2 shadow-md transition-all active:scale-95 ${
                        isCompleted
                          ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-200'
                          : 'bg-blue-600 hover:bg-blue-700 text-white'
                      }`}
                    >
                      <Play size={16} />
                      {isCompleted ? `Revisar Rota ${idx + 1}` : done > 0 ? `Continuar Rota ${idx + 1}` : `Executar Rota ${idx + 1} agora`}
                    </button>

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

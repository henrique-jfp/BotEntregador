import { useState, useEffect } from 'react'
import { LayoutDashboard, Package, Map as MapIcon, Users, RefreshCw, Navigation, Sparkles, Zap, TrendingUp, Award, Moon, Sun, Archive, Trash2, Laptop, LogOut, Bike, Car, MapPin, Clock, Play, BarChart3 } from 'lucide-react'
import MapCircuitPremium from './pages/MapCircuitPremium.jsx'
import MapRealtimeView from './components/MapRealtimeView'
import TeamView from './TeamView'
import RoteirizadorHub from './pages/RoteirizadorHub.jsx'
import SeparationMode from './SeparationMode'
import HistoryView from './pages/HistoryView'
import OperationAnalyticsView from './pages/OperationAnalyticsView'
import AnalyticsPage from './pages/AnalyticsPage'
import HeatmapView from './HeatmapView'
import MapsView from './pages/MapsView'
import DelivererPublicView from './pages/DelivererPublicView'
import DelivererRouteView from './pages/DelivererRouteView.jsx'
import LoginPage from './pages/LoginPage.jsx'
import PwaControls from './components/PwaControls'
import ProgressBar from './components/ProgressBar'
import OfflineIndicator from './components/OfflineIndicator'
import ZonaSulWarMap from './components/ZonaSulWarMap'
import { useResponsive } from './hooks/useResponsive'
import offlineSync from './services/offlineSync'

import { fetchWithAuth, fetchJsonWithAuth } from './api_client'

function App() {
  const [activeTab, setActiveTab] = useState('dashboard')
  const [roteirizadorInitialMode, setRoteirizadorInitialMode] = useState('rapida')
  const openRoteirizador = (mode = 'rapida') => {
    setRoteirizadorInitialMode(mode)
    setActiveTab('analysis')
  }
  const [tgUser, setTgUser] = useState(null)
  const [roleInfo, setRoleInfo] = useState({ role: 'loading' })
  const [routeInfo, setRouteInfo] = useState(null)
  const [adminStats, setAdminStats] = useState(null)
  const [loading, setLoading] = useState(false)
  const [darkMode, setDarkMode] = useState(false)
  const [loadingProgress, setLoadingProgress] = useState(0)
  const [teamMembers, setTeamMembers] = useState([])
  const [zonalMapData, setZonalMapData] = useState({})
  const [topNeighborhoods, setTopNeighborhoods] = useState([])
  const [dashboardPeriod, setDashboardPeriod] = useState('today') // 'today' | 'week' | 'month'
  const responsive = useResponsive()


  // 1. Inicialização e Auth
  useEffect(() => {
    let userId = null;

    // Detectar dark mode automático
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    setDarkMode(prefersDark);
    if (prefersDark) {
      document.documentElement.classList.add('dark')
    }

    // Listener para mudanças de dark mode
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleDarkModeChange = (e) => {
      setDarkMode(e.matches);
      if (e.matches) {
        document.documentElement.classList.add('dark')
      } else {
        document.documentElement.classList.remove('dark')
      }
    };
    mediaQuery.addEventListener('change', handleDarkModeChange);

    // Verifica query param ?tab= para navegação direta
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab')) {
      const tabMap = {
        'myroute': 'routes',
        'route': 'routes',
      };
      const requestedTab = params.get('tab');
      setActiveTab(tabMap[requestedTab] || requestedTab);
    }

    // Autenticação PWA por sessão cookie HttpOnly (Admin ou Entregador)
    fetch('/api/auth/session', { credentials: 'include' })
      .then((response) => {
        if (!response.ok) throw new Error('Não autenticado')
        return response.json()
      })
      .then((data) => {
        setTgUser({ id: data.id ?? 0, first_name: data.name })
        fetchUserData(data.id ?? 0)
      })
      .catch(() => setRoleInfo({ role: 'guest' }));

    return () => mediaQuery.removeEventListener('change', handleDarkModeChange);
  }, [])

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' })
    } catch {}
    setTgUser(null)
    setRouteInfo(null)
    setAdminStats(null)
    setRoleInfo({ role: 'guest' })
  }

  // 2. Fetch de Dados
  const fetchUserData = async (id) => {
    setLoading(true)
    try {
      const authData = await fetchJsonWithAuth(`/auth/me`)
      setRoleInfo(authData)

      const promises = []

      if (authData.role === 'admin') {
        promises.push(
            fetchWithAuth(`/admin/stats?period=${dashboardPeriod}`)
                .then(r => r.json())
                .then(data => setAdminStats(data))
        )
        promises.push(
            fetchWithAuth(`/analytics/neighborhood-stats?days=7`)
                .then(r => r.json())
                .then(data => {
                  const list = data.neighborhoods || [];
                  setTopNeighborhoods(list.slice(0, 5));
                  const mapData = {};
                  list.forEach(n => {
                    mapData[n.name] = { volume: n.total_deliveries || 0, status: n.success_rate > 90 ? 'bom' : n.success_rate > 70 ? 'medio' : 'ruim' };
                  });
                  setZonalMapData(mapData);
                })
                .catch(() => {
                  setTopNeighborhoods([]);
                  setZonalMapData({});
                })
        )
      } else if (authData.role === 'deliverer') {
        promises.push(
            fetchWithAuth(`/api/deliverer/route`)
                .then(r => r.json())
                .then(data => setRouteInfo(data))
        )
      }
      
      await Promise.all(promises)

    } catch (e) {
      console.error("Erro fetching data", e)
      // Em caso de erro de rede ou auth, evita splash eterno definindo acesso como guest
      setRoleInfo({ role: 'guest' })
    } finally {
      setLoading(false)
    }
  }

  const handleRefresh = () => {
    if (tgUser?.id) {
      setLoadingProgress(0);
      setLoading(true);
      
      // Simular progresso
      const interval = setInterval(() => {
        setLoadingProgress(prev => {
          if (prev >= 80) {
            clearInterval(interval);
            return prev;
          }
          return prev + Math.random() * 40;
        });
      }, 300);

      fetchUserData(tgUser.id).finally(() => {
        setLoadingProgress(100);
        setTimeout(() => setLoadingProgress(0), 500);
      });
    }
  }

  const toggleDarkMode = () => {
    const newDarkMode = !darkMode;
    setDarkMode(newDarkMode);
    if (newDarkMode) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }

  const handleDeleteSession = async () => {
    if (!adminStats?.active_session) return;

    const sessionId = adminStats.session_id;
    // Se houver sessão ativa, oferecer liberar da análise antes de excluir
    if (adminStats?.active_session && adminStats.session_id === sessionId) {
      if (confirm('⚠️ A sessão atual está ATIVA. Clique OK para LIBERAR a aba Análise (recomendado) ou Cancel para EXCLUIR permanentemente.')) {
        setLoading(true);
        try {
          const res = await fetchWithAuth(`/api/session/${sessionId}/release`, { method: 'POST' });
          if (res.ok) {
            alert('Sessão liberada da Análise — permanece ativa para mapa/separação.');
            // Atualiza estado local
            setAdminStats(prev => ({ ...prev, active_session: false, session_id: null, session_name: null }));
            return;
          } else {
            const body = await res.json().catch(() => ({}));
            alert(body.message || 'Falha ao liberar sessão');
            return;
          }
        } catch (err) {
          console.error('Erro ao liberar sessão:', err);
          alert('Erro ao liberar sessão');
          return;
        } finally {
          setLoading(false);
        }
      }
      // Se o usuário escolher Cancel no diálogo, prossegue para exclusão
    }

    // Pergunta de segurança dupla para exclusão permanente
    if (!window.confirm("⚠️ ATENÇÃO: Tem certeza que deseja excluir esta sessão?")) return;
    if (!window.confirm("❗Essa ação removerá TODOS os dados financeiros, rotas e pacotes vinculados a essa sessão PERMANENTEMENTE.\n\nDeseja realmente continuar?")) return;

    setLoading(true);
    try {
      const response = await fetchWithAuth(`/api/session/${sessionId}`, { 
        method: 'DELETE' 
      });
      const data = await response.json();

      if (response.ok) {
        // ⚡ LIMPAR IMEDIATAMENTE O ESTADO
        setAdminStats(prev => ({
          ...prev,
          active_session: false,
          session_id: null,
          session_name: null
        }));

        alert("✅ Sessão excluída com sucesso!");
        
        // Aguardar sincronização do banco de dados (aumentado para 1s)
        await new Promise(resolve => setTimeout(resolve, 1000));
        
        // Refazer fetch completo para garantir sincronização
        if (tgUser?.id) {
          console.log('🔄 Refazendo fetch após deletar sessão...');
          await fetchUserData(tgUser.id);
          console.log('✅ Dashboard atualizado');
        }
      } else {
        alert(data.message || "❌ Erro ao excluir sessão");
      }
    } catch (error) {
      console.error('Erro ao excluir sessão:', error);
      alert("❌ Erro de conexão ao tentar excluir sessão");
    } finally {
      setLoading(false);
    }
  }

  // --- RENDERS ---

  // Rota pública minimalista para entregador (acesso via token)
  if (typeof window !== 'undefined' && window.location.pathname && window.location.pathname.startsWith('/public/deliverer')) {
    return <DelivererPublicView />;
  }

  const handlePeriodChange = async (nextPeriod) => {
    setDashboardPeriod(nextPeriod)
    try {
      const res = await fetchWithAuth(`/admin/stats?period=${nextPeriod}`)
      if (res.ok) {
        const data = await res.json()
        setAdminStats(data)
      }
    } catch {}
  }

  const renderAdminDashboard = () => {
    const acc = adminStats?.accumulated || {}
    const recentRoutes = adminStats?.recent_routes || []
    const activeRoute = adminStats?.active_route || null
    const maxBairroVolume = topNeighborhoods.length > 0
      ? Math.max(...topNeighborhoods.map((b) => b.total_deliveries || 1), 1)
      : 1

    return (
    <div className={`${responsive.isDesktop ? 'space-y-6' : 'space-y-4'} animate-fade-in`}>
      {/* Bloco 1 — Hero Visão Geral (Hoje por padrão + Semana / Mês) */}
      <div className="relative overflow-hidden gradient-primary rounded-3xl p-5 text-white shadow-glass">
        <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full blur-3xl -mr-16 -mt-16" />
        <div className="relative z-10 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-white/80">Painel Administrativo</p>
              <h2 className={`font-black ${responsive.isDesktop ? 'text-2xl' : 'text-xl'}`}>Visão Geral 🚀</h2>
            </div>

            {/* Filtros de período: Hoje (zera todo dia), Semana vigente, Mês vigente */}
            <div className="inline-flex items-center gap-1 p-1 rounded-2xl bg-black/20 backdrop-blur-sm border border-white/15">
              {[
                { id: 'today', label: 'Hoje' },
                { id: 'week', label: 'Semana' },
                { id: 'month', label: 'Mês' },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handlePeriodChange(p.id)}
                  className={`px-3 py-1 rounded-xl text-xs font-bold transition ${
                    dashboardPeriod === p.id
                      ? 'bg-white text-emerald-700 shadow-sm'
                      : 'text-white/80 hover:text-white'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className={`grid gap-2.5 ${responsive.isDesktop ? 'grid-cols-4' : 'grid-cols-2'}`}>
            <div className="bg-white/10 backdrop-blur-sm rounded-2xl p-3 border border-white/20">
              <div className="flex items-center gap-1.5 text-white/75 text-xs mb-1">
                <Package className="w-3.5 h-3.5" />
                <span>Entregas</span>
              </div>
              <p className="text-2xl font-black">{adminStats?.packages_total || 0}</p>
              <p className="text-[11px] text-white/70">{adminStats?.routes_count || 0} rota(s)</p>
            </div>

            <div className="bg-white/10 backdrop-blur-sm rounded-2xl p-3 border border-white/20">
              <div className="flex items-center gap-1.5 text-white/75 text-xs mb-1">
                <Zap className="w-3.5 h-3.5" />
                <span>Sucessos</span>
              </div>
              <p className="text-2xl font-black text-emerald-300">{adminStats?.delivered || 0}</p>
              <p className="text-[11px] text-emerald-200">{adminStats?.success_rate || 0}% taxa</p>
            </div>

            <div className="bg-white/10 backdrop-blur-sm rounded-2xl p-3 border border-white/20">
              <div className="flex items-center gap-1.5 text-white/75 text-xs mb-1">
                <TrendingUp className="w-3.5 h-3.5" />
                <span>Insucessos / Pend.</span>
              </div>
              <p className="text-2xl font-black text-amber-300">
                {adminStats?.failed || 0}
                <span className="text-sm font-bold text-white/70"> / {adminStats?.pending || 0}</span>
              </p>
              <p className="text-[11px] text-white/70">falhas / pendentes</p>
            </div>

            <div className="bg-white/10 backdrop-blur-sm rounded-2xl p-3 border border-white/20">
              <div className="flex items-center gap-1.5 text-white/75 text-xs mb-1">
                <Navigation className="w-3.5 h-3.5" />
                <span>KM / Tempo</span>
              </div>
              <p className="text-2xl font-black text-sky-200">{adminStats?.distance_km || 0} km</p>
              <p className="text-[11px] text-white/70">{Math.round(adminStats?.duration_min || 0)} min em rota</p>
            </div>
          </div>
        </div>
      </div>

      {/* Rota Ativa OU Ações Rápidas */}
      {activeRoute ? (
        <button
          type="button"
          onClick={() => openRoteirizador(activeRoute.source === 'rapida' ? 'rapida' : 'automatic')}
          className="w-full card-premium p-4 border-2 border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/25 hover:bg-emerald-100/70 transition flex items-center justify-between gap-3 text-left"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-500 text-white flex items-center justify-center flex-shrink-0 shadow">
              <Play size={18} className="fill-current" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                Rota em andamento • {activeRoute.source === 'rapida' ? 'Rápida' : 'Roteirizador'}
              </p>
              <p className="font-bold text-gray-900 dark:text-white truncate">{activeRoute.name}</p>
              <p className="text-xs text-gray-600 dark:text-gray-300">
                {activeRoute.delivered}/{activeRoute.total} concluídas • {activeRoute.pending} pendente(s)
              </p>
            </div>
          </div>
          <span className="text-emerald-600 dark:text-emerald-400 font-black text-sm whitespace-nowrap">
            Continuar →
          </span>
        </button>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => openRoteirizador('rapida')}
            className="p-4 rounded-2xl bg-[#10B981] hover:bg-[#059669] text-[#0F172A] font-black text-sm shadow-lg flex items-center justify-center gap-2 transition active:scale-95"
          >
            <Zap size={18} /> Nova Rota Rápida
          </button>
          <button
            type="button"
            onClick={() => openRoteirizador('automatic')}
            className="p-4 rounded-2xl bg-white dark:bg-[#1E293B] border border-slate-200 dark:border-[#334155] hover:border-[#10B981] text-slate-800 dark:text-[#F8FAFC] font-bold text-sm shadow-sm flex items-center justify-center gap-2 transition active:scale-95"
          >
            <Sparkles size={18} className="text-[#10B981]" /> Quebrar Romaneio
          </button>
        </div>
      )}

      {/* Métricas Reais Acumuladas (Histórico total — nunca zera) */}
      <div className="card-premium p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-black text-sm text-gray-900 dark:text-white flex items-center gap-2">
            <Award size={16} className="text-emerald-500" /> Métricas Acumuladas (Geral)
          </h3>
          <span className="text-[11px] font-semibold text-gray-400">Todo o histórico</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="p-3 rounded-xl bg-gray-50 dark:bg-[#1E293B]/70">
            <p className="text-[11px] text-gray-500 dark:text-gray-400">Entregas Concluídas</p>
            <p className="text-lg font-black text-gray-900 dark:text-white">{acc.total_delivered || 0}</p>
          </div>
          <div className="p-3 rounded-xl bg-gray-50 dark:bg-[#1E293B]/70">
            <p className="text-[11px] text-gray-500 dark:text-gray-400">Taxa de Sucesso</p>
            <p className="text-lg font-black text-emerald-600 dark:text-emerald-400">{acc.success_rate || 0}%</p>
          </div>
          <div className="p-3 rounded-xl bg-gray-50 dark:bg-[#1E293B]/70">
            <p className="text-[11px] text-gray-500 dark:text-gray-400">KM Acumulados</p>
            <p className="text-lg font-black text-emerald-600 dark:text-emerald-400">{acc.total_distance_km || 0} km</p>
          </div>
          <div className="p-3 rounded-xl bg-gray-50 dark:bg-[#1E293B]/70">
            <p className="text-[11px] text-gray-500 dark:text-gray-400">Rotas Realizadas</p>
            <p className="text-lg font-black text-gray-900 dark:text-white">{acc.total_routes || 0}</p>
          </div>
        </div>
      </div>

      {/* Grid Inferior: Top 5 Bairros (7 dias) + Últimas 3 Rotas */}
      <div className={`grid gap-4 ${responsive.isDesktop ? 'grid-cols-2' : 'grid-cols-1'}`}>
        {/* Top 5 Bairros (últimos 7 dias) — substitui o mapa SVG no Dashboard */}
        <div className="card-premium p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-black text-sm text-gray-900 dark:text-white flex items-center gap-2">
              <MapPin size={16} className="text-emerald-500" /> Top 5 Bairros (7 dias)
            </h3>
            <button
              type="button"
              onClick={() => setActiveTab('heatmap')}
              className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline"
            >
              Abrir Cérebro →
            </button>
          </div>

          {topNeighborhoods.length > 0 ? (
            <div className="space-y-2.5">
              {topNeighborhoods.map((b, idx) => {
                const pctWidth = Math.max(8, Math.round(((b.total_deliveries || 0) / maxBairroVolume) * 100))
                return (
                  <div key={b.name} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
                        <span className="w-5 h-5 rounded-full bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 text-[10px] font-black flex items-center justify-center">
                          {idx + 1}
                        </span>
                        {b.name}
                      </span>
                      <span className="font-semibold text-gray-600 dark:text-gray-300">
                        {b.total_deliveries} • <span className="text-emerald-600 dark:text-emerald-400">{b.success_rate}%</span>
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-gray-100 dark:bg-[#1E293B] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-emerald-500"
                        style={{ width: `${pctWidth}%` }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-xs text-gray-500 dark:text-gray-400 py-4 text-center">
              Nenhuma entrega registrada nos últimos 7 dias.
            </p>
          )}
        </div>

        {/* Últimas Rotas (3 mais recentes) */}
        <div className="card-premium p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-black text-sm text-gray-900 dark:text-white flex items-center gap-2">
              <Archive size={16} className="text-emerald-500" /> Últimas Rotas
            </h3>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline"
            >
              Ver histórico →
            </button>
          </div>

          {recentRoutes.length > 0 ? (
            <div className="space-y-2">
              {recentRoutes.map((r) => (
                <div
                  key={`${r.source}-${r.id}`}
                  onClick={() => setActiveTab('history')}
                  className="p-3 rounded-xl bg-gray-50 dark:bg-[#1E293B]/70 hover:bg-emerald-50/70 dark:hover:bg-emerald-950/30 cursor-pointer transition flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black ${
                        r.source === 'rapida'
                          ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300'
                          : 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300'
                      }`}>
                        {r.source === 'rapida' ? (
                          <>{r.vehicle === 'bike' ? <Bike size={10} /> : <Car size={10} />} Rápida</>
                        ) : (
                          <>Roteirizador</>
                        )}
                      </span>
                      {r.created_at && (
                        <span className="text-[10px] text-gray-400 flex items-center gap-0.5">
                          <Clock size={10} />
                          {new Date(r.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                        </span>
                      )}
                    </div>
                    <p className="text-sm font-bold text-gray-900 dark:text-white truncate mt-0.5">
                      {r.name}
                    </p>
                  </div>
                  <div className="text-right flex-shrink-0 text-xs">
                    <p className="font-bold text-emerald-600 dark:text-emerald-400">
                      ✅ {r.delivered}/{r.total_stops}
                    </p>
                    {r.distance_km > 0 && (
                      <p className="text-[11px] text-gray-500 dark:text-gray-400">{r.distance_km} km</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-gray-500 dark:text-gray-400 py-4 text-center">
              Suas 3 rotas mais recentes aparecerão aqui.
            </p>
          )}
        </div>
      </div>
    </div>
    );
  }

  const renderDelivererDashboard = () => (
    <div className="space-y-5 animate-fade-in">
      {/* Hero Greeting Card */}
      <div className="relative overflow-hidden gradient-success rounded-3xl p-6 text-white shadow-glass">
        <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full blur-2xl" />
        <div className="absolute bottom-0 left-0 w-24 h-24 bg-white/10 rounded-full blur-2xl" />
        
        <div className="relative z-10">
          <div className="flex justify-between items-start mb-3">
            <div>
              <p className="text-sm font-medium text-white/80 mb-1">Bem-vindo de volta 👋</p>
              <h2 className="text-2xl font-black">{roleInfo.name?.split(' ')[0]}</h2>
            </div>
            <div className="flex flex-col items-end gap-2">
              <div className="w-12 h-12 bg-white/20 backdrop-blur-sm rounded-2xl flex items-center justify-center">
                <Package className="w-6 h-6" />
              </div>
              {roleInfo.is_partner && (
                <span className="badge bg-yellow-400/30 text-yellow-100 border-yellow-400/50 text-[10px] px-2 py-0.5">
                  <Award className="w-3 h-3" /> SÓCIO
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-2 gap-3">
        <StatCard 
          icon={<MapIcon className="w-5 h-5" />}
          label="Mapa / Rota"
          value={routeInfo?.has_route ? 'Rota Ativa' : 'Abrir Mapa'}
          color="blue"
          isDisabled={false}
          onClick={() => setActiveTab(routeInfo?.has_route ? 'routes' : 'map')}
        />
      </div>

      {/* Active Route Details */}
      {routeInfo?.has_route && (
        <div className="card-premium overflow-hidden animate-slide-up">
          <div className="bg-gradient-to-r from-blue-50 to-emerald-50 dark:from-blue-900/20 dark:to-emerald-900/20 px-5 py-3 border-b border-gray-100 dark:border-[#334155]/50">
            <div className="flex justify-between items-center">
              <h3 className="font-bold text-gray-900 dark:text-white text-sm">Rota em Andamento</h3>
              <span className="badge badge-info">
                <Package className="w-3 h-3" />
                {routeInfo.summary.total_packages} volumes
              </span>
            </div>
          </div>
          
          <div className="grid grid-cols-3 divide-x divide-gray-100 dark:divide-gray-700/50">
            <RouteMetric 
              icon={<Navigation className="w-4 h-4" />}
              value={routeInfo.summary.total_stops}
              label="Paradas"
            />
            <RouteMetric 
              icon={<TrendingUp className="w-4 h-4" />}
              value={`${routeInfo.summary.distance_km} km`}
              label="Distância"
            />
            <RouteMetric 
              icon={<Zap className="w-4 h-4" />}
              value={`${routeInfo.summary.estimated_time_min}m`}
              label="Tempo"
            />
          </div>

          <div className="p-4">
            <button 
              onClick={() => setActiveTab('routes')}
              className="btn-primary w-full flex items-center justify-center gap-2"
            >
              <Navigation className="w-5 h-5" />
              <span>Abrir Navegação</span>
            </button>
          </div>
        </div>
      )}

      {/* Empty State */}
      {!routeInfo?.has_route && (
        <div className="card-premium p-8 text-center">
          <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-gray-100 dark:bg-[#1E293B] flex items-center justify-center">
            <MapIcon className="w-8 h-8 text-gray-400" />
          </div>
          <h3 className="font-bold text-gray-900 dark:text-white mb-2">Nenhuma rota ativa</h3>
          <p className="text-sm text-gray-500 dark:text-gray-400">Aguardando designação de entregas</p>
        </div>
      )}
    </div>
  )

  const renderContent = () => {
    // Tela de Loading Inicial - SPLASH SCREEN PREMIUM
    if (roleInfo.role === 'loading') {
        return (
            <div className="h-full w-full flex flex-col items-center justify-center bg-slate-50 dark:bg-[#0F172A]">
              {/* Logo Grande */}
              <div className="mb-8 animate-fade-in">
                <div className="w-24 h-24 rounded-2xl shadow-2xl shadow-emerald-500/30 overflow-hidden border-2 border-[#10B981]/60 mx-auto">
                  <img src="/despachai-192.png" alt="Despachaí" className="w-full h-full object-cover" />
                </div>
              </div>

              {/* Título */}
              <div className="text-center mb-12 animate-slide-up">
                <h1 className="text-4xl font-black text-slate-900 dark:text-[#F8FAFC] mb-2">Despachaí</h1>
                <p className="text-sm font-medium text-slate-600 dark:text-[#94A3B8]">Inteligência Logística & Roteirização</p>
              </div>

              {/* Loading Animation */}
              <div className="mb-12 animate-fade-in">
                <div className="relative w-16 h-16">
                  <div className="absolute inset-0 border-4 border-primary-200 dark:border-primary-900 rounded-full" />
                  <div className="absolute inset-0 border-4 border-transparent border-t-primary-600 border-r-primary-500 rounded-full animate-spin" />
                </div>
              </div>

              {/* Status Text */}
              <div className="text-center mb-8 space-y-2">
                <p className="text-sm font-semibold text-gray-900 dark:text-white">Preparando seu ambiente</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">Carregando dados e sincronizando rotas...</p>
              </div>

              {/* Progress Bar */}
              <div className="w-48 h-2 bg-gray-200 dark:bg-[#1E293B] rounded-full overflow-hidden shadow-inner">
                <div className="h-full bg-gradient-to-r from-primary-500 via-emerald-500 to-primary-500 animate-shimmer" style={{
                  backgroundSize: '200% 100%',
                  animation: 'shimmer 2s infinite'
                }} />
              </div>

              {/* Footer */}
              <div className="absolute bottom-8 text-center">
                <p className="text-xs text-gray-400 dark:text-gray-600">
                  Versão 3.0 • Sistema Hybrid
                </p>
              </div>
            </div>
        )
    }

    if (roleInfo.role === 'guest') {
      return <LoginPage onLogin={(data) => {
        setTgUser({ id: data.id ?? 0, first_name: data.name })
        if (data.role === 'deliverer') {
          setActiveTab('dashboard')
        }
        fetchUserData(data.id ?? 0)
      }} />
    }

    if (activeTab === 'dashboard') {
        if (roleInfo.role === 'admin') return renderAdminDashboard()
        if (roleInfo.role === 'deliverer') return renderDelivererDashboard()
        // Guest ou role desconhecido - mostra tela de boas-vindas
        return (
          <div className="space-y-6 animate-fade-in">
            {/* Hero Card */}
            <div className="relative overflow-hidden gradient-primary rounded-3xl p-8 text-white shadow-glass">
              <div className="absolute top-0 right-0 w-40 h-40 bg-white/10 rounded-full blur-3xl -mr-20 -mt-20" />
              <div className="relative z-10">
                <h2 className="text-3xl font-black mb-2">Bem-vindo! 👋</h2>
                <p className="text-white/80">Sistema de Gestão de Entregas Inteligente</p>
              </div>
            </div>
            
            {/* Info Card */}
            <div className="card-premium p-6 text-center">
              <div className="w-20 h-20 mx-auto mb-4 rounded-full bg-primary-100 dark:bg-primary-900/30 flex items-center justify-center">
                <Sparkles className="w-10 h-10 text-primary-500" />
              </div>
              <h3 className="font-bold text-gray-900 dark:text-white text-xl mb-2">Acesso de Visitante</h3>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
                Você está acessando como visitante. Para funcionalidades completas, 
                cadastre-se como entregador ou entre em contato com o administrador.
              </p>
              <p className="text-xs text-gray-400 dark:text-gray-500">
                ID: {tgUser?.id || 'Não identificado'}
              </p>
            </div>
          </div>
        )
    }

    if (activeTab === 'analysis' || activeTab === 'solo') {
        return (
             <div className="h-full overflow-y-auto">
                 <RoteirizadorHub
                   initialMode={activeTab === 'solo' ? 'rapida' : roteirizadorInitialMode}
                   onGoToHistory={() => setActiveTab('history')}
                 />
             </div>
        )
    }

    if (activeTab === 'operations') {
      return (
         <div className="h-full overflow-y-auto">
           <OperationAnalyticsView />
         </div>
      )
    }

    if (activeTab === 'analytics') {
      return (
         <div className="h-full overflow-y-auto">
           <AnalyticsPage />
         </div>
      )
    }

    if (activeTab === 'separation') {
        return (
             <div className="h-full overflow-y-auto">
                 <SeparationMode />
             </div>
        )
    }

    if (activeTab === 'routes') {
        if (roleInfo.role === 'deliverer' && routeInfo?.has_route) {
            return (
                <div className="h-[calc(100vh-140px)] w-full rounded-2xl overflow-hidden shadow-glass border border-gray-200 dark:border-[#334155] relative">
                    <MapCircuitPremium stops={routeInfo?.stops || []} />
                    {/* Floating Info Overlay */}
                    <div className="absolute top-3 left-3 right-3 glass-strong p-3 rounded-xl shadow-lg z-[1000] flex justify-between items-center">
                        <div className="flex items-center gap-2">
                          <div className="w-2 h-2 bg-green-500 rounded-full animate-pulse-soft" />
                          <span className="text-sm font-semibold text-gray-900 dark:text-white">Modo Navegação</span>
                        </div>
                        <span className="badge badge-info text-[10px]">{routeInfo.stops.length} pontos</span>
                    </div>
                </div>
            )
        }
        return (
          <div className="card-premium p-10 text-center">
            <div className="w-20 h-20 mx-auto mb-4 rounded-full bg-gray-100 dark:bg-[#1E293B] flex items-center justify-center">
              <MapIcon className="w-10 h-10 text-gray-400" />
            </div>
            <h3 className="font-bold text-gray-900 dark:text-white mb-2">Nenhuma rota disponível</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400">Não há rotas para exibir no mapa</p>
          </div>
        )
    }

    if (activeTab === 'map') {
      // 🗺️ REGRA DE OURO: Mostrar mapa global se for admin OU se não tiver rota específica (pré-separação)
      if (roleInfo.role === 'admin' || !routeInfo?.has_route) {
        return (
          <div className="h-full overflow-y-auto">
            <MapRealtimeView />
          </div>
        )
      }

      if (roleInfo.role === 'deliverer' && routeInfo?.has_route) {
        return (
          <div className="h-[calc(100vh-140px)] w-full rounded-2xl overflow-hidden shadow-glass border border-gray-200 dark:border-[#334155] relative">
            <MapCircuitPremium stops={routeInfo?.stops || []} />
          </div>
        )
      }

      return (
        <div className="card-premium">
          <div className="empty-state">
            <div className="empty-state-icon">
              <MapIcon className="w-10 h-10 text-gray-400" />
            </div>
            <h3 className="empty-state-title">Mapa em tempo real</h3>
            <p className="empty-state-description">
              O mapa fica disponível quando houver uma sessão ativa com rotas otimizadas (não depende da separação).
            </p>
            <div className="flex flex-col gap-2 w-full max-w-xs">
              <button 
                onClick={() => setActiveTab('analysis')}
                className="btn-primary flex items-center justify-center gap-2"
              >
                <Sparkles size={18} />
                Criar Nova Sessão
              </button>
            </div>
          </div>
        </div>
      )
    }
    
    if (activeTab === 'team') {
        return <TeamView />;
    }

    if (activeTab === 'history') {
        return <HistoryView />;
    }
    
    if (activeTab === 'heatmap') {
        return <HeatmapView />;
    }
    
    if (activeTab === 'map') {
        return <MapsView />;
    }

    return (
      <div className="card-premium">
        <div className="empty-state">
          <div className="empty-state-icon">
            <Zap className="w-10 h-10 text-primary-500" />
          </div>
          <h3 className="empty-state-title">Em Desenvolvimento</h3>
          <p className="empty-state-description">
            Esta funcionalidade está sendo preparada e estará disponível em breve. 🚧
          </p>
          <button 
            onClick={() => setActiveTab('dashboard')}
            className="btn-secondary flex items-center justify-center gap-2"
          >
            <LayoutDashboard size={18} />
            Voltar ao Dashboard
          </button>
        </div>
      </div>
    )
  }

  // Se o entregador/parceiro estiver visualizando sua rota ativamente, mostrar o DelivererRouteView em tela cheia
  if (activeTab === 'routes' && (roleInfo.role === 'deliverer' || roleInfo.is_partner)) {
    return <DelivererRouteView />;
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 via-white to-gray-50 dark:from-gray-950 dark:via-gray-900 dark:to-gray-950 text-gray-900 dark:text-gray-100 flex flex-col font-sans">
      {/* Indicador Offline/Online - DESABILITADO POR ENQUANTO */}
      {/* <OfflineIndicator /> */}
      
      {/* LAYOUT RESPONSIVO */}
      <div className={responsive.isDesktop ? 'flex h-screen overflow-hidden' : 'flex flex-col h-screen'}>
        
        {/* DESKTOP SIDEBAR */}
        {responsive.isDesktop && (
          <aside className="w-64 bg-white dark:bg-[#1E293B] border-r border-slate-200 dark:border-[#334155] flex flex-col shadow-lg">
            {/* Header Sidebar */}
            <div className="p-6 border-b border-slate-200 dark:border-[#334155]">
              <div className="flex items-center gap-3.5">
                <div className="relative">
                  <div className="w-14 h-14 rounded-xl shadow-lg shadow-emerald-500/25 overflow-hidden border-2 border-[#10B981]">
                    <img src="/despachai-192.png" alt="Despachaí" className="w-full h-full object-cover" />
                  </div>
                  <div className="absolute -top-1 -right-1 w-3 h-3 bg-[#10B981] rounded-full border-2 border-white dark:border-[#1E293B] animate-pulse-soft" />
                </div>
                <div>
                  <h1 className="text-xl font-black text-slate-900 dark:text-[#F8FAFC] tracking-tight">Despachaí</h1>
                  <p className="text-xs text-slate-500 dark:text-[#94A3B8]">Radar Urbano IA</p>
                </div>
              </div>
            </div>

            {/* Desktop Navigation */}
            <nav className="flex-1 overflow-y-auto py-6 px-4 space-y-1">
              {[
                { id: 'dashboard', icon: <LayoutDashboard size={20} />, label: 'Dashboard' },
                { id: 'analysis', icon: <Zap size={20} />, label: 'Roteirizador' },
                { id: 'operations', icon: <BarChart3 size={20} />, label: 'Análise Operação' },
                { id: 'heatmap', icon: <TrendingUp size={20} />, label: 'Cérebro Geográfico' },
                { id: 'separation', icon: <Navigation size={20} />, label: 'Separação' },
                { id: 'map', icon: <MapIcon size={20} />, label: 'Mapa' },
                { id: 'team', icon: <Users size={20} />, label: 'Equipe' },
                { id: 'history', icon: <Archive size={20} />, label: 'Histórico' },
              ].map(item => (
                <button
                  key={item.id}
                  onClick={() => {
                    if (item.id === 'analysis') openRoteirizador('rapida')
                    else setActiveTab(item.id)
                  }}
                  className={`w-full px-4 py-3.5 rounded-xl transition-all flex items-center gap-3 font-medium text-sm group min-h-[48px] ${
                    activeTab === item.id
                      ? 'bg-primary-100 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400 shadow-sm'
                      : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  <div className={`flex-shrink-0 ${activeTab === item.id ? 'text-primary-600 dark:text-primary-400' : ''}`}>{item.icon}</div>
                  <span className="flex-1 text-left">{item.label}</span>
                  {activeTab === item.id && <div className="w-1 h-6 bg-primary-600 rounded-full" />}
                </button>
              ))}
            </nav>

            {/* Sidebar Footer */}
            <div className="p-4 border-t border-gray-200 dark:border-[#334155] space-y-2.5">
              <PwaControls showPush={roleInfo.role !== 'guest' && roleInfo.role !== 'loading'} compact />
              <button 
                onClick={toggleDarkMode}
                className="w-full px-4 py-2 rounded-lg bg-gray-100 dark:bg-[#1E293B] hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center justify-center gap-2 transition-colors"
              >
                {darkMode ? (
                  <>
                    <Sun size={16} /> Claro
                  </>
                ) : (
                  <>
                    <Moon size={16} /> Escuro
                  </>
                )}
              </button>
              <button 
                onClick={handleRefresh}
                className="w-full px-4 py-2 rounded-lg bg-primary-100 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400 hover:bg-primary-200 dark:hover:bg-primary-900/50 flex items-center justify-center gap-2 transition-colors font-medium"
              >
                <RefreshCw size={16} className={loading ? 'animate-spin' : ''} /> Atualizar
              </button>
              {roleInfo.role !== 'guest' && roleInfo.role !== 'loading' && (
                <button
                  onClick={handleLogout}
                  className="w-full px-4 py-2 rounded-lg bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-950/70 flex items-center justify-center gap-2 transition-colors font-medium text-sm"
                >
                  <LogOut size={16} /> Sair
                </button>
              )}
            </div>
          </aside>
        )}

        {/* MAIN CONTENT AREA - RESPONSIVE */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* MOBILE HEADER */}
          {responsive.isMobile && (
            <header className="glass-strong sticky top-0 z-20 border-b border-gray-200/50 dark:border-[#334155]/50 pt-safe">
              <div className="px-5 py-4 flex justify-between items-center">
                <div className="flex items-center gap-3">
                  <div className="relative">
                    <div className="w-12 h-12 rounded-xl shadow-lg shadow-emerald-500/25 overflow-hidden flex-shrink-0 border-2 border-[#10B981]/60">
                      <img src="/despachai-192.png" alt="Despachaí" className="w-full h-full object-cover" />
                    </div>
                    <div className="absolute -top-1 -right-1 w-3 h-3 bg-[#10B981] rounded-full border-2 border-white dark:border-[#1E293B] animate-pulse-soft" />
                  </div>
                  <div>
                    <h1 className="text-lg font-black text-slate-900 dark:text-[#F8FAFC] leading-none">Despachaí</h1>
                    <p className="text-[10px] text-slate-500 dark:text-[#94A3B8] font-medium">Inteligência Logística</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button 
                    onClick={toggleDarkMode}
                    className="relative w-10 h-10 rounded-xl bg-gray-100 dark:bg-[#1E293B] hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center justify-center transition-all active:scale-90 group"
                  >
                    {darkMode ? (
                      <Sun size={18} className="text-gray-500 dark:text-gray-400 group-hover:text-primary-600" />
                    ) : (
                      <Moon size={18} className="text-gray-500 dark:text-gray-400 group-hover:text-primary-600" />
                    )}
                  </button>
                  <button 
                    onClick={handleRefresh} 
                    className="relative w-10 h-10 rounded-xl bg-gray-100 dark:bg-[#1E293B] hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center justify-center transition-all active:scale-90 group"
                  >
                    <RefreshCw 
                      size={18} 
                      className={`${loading ? 'animate-spin text-primary-600' : 'text-gray-500 dark:text-gray-400 group-hover:text-primary-600'} transition-colors`} 
                    />
                  </button>
                  {roleInfo.role !== 'guest' && roleInfo.role !== 'loading' && (
                    <button
                      onClick={handleLogout}
                      title="Sair"
                      className="relative w-10 h-10 rounded-xl bg-red-50 dark:bg-red-950/40 hover:bg-red-100 flex items-center justify-center transition-all active:scale-90 text-red-600 dark:text-red-400"
                    >
                      <LogOut size={18} />
                    </button>
                  )}
                </div>
              </div>
              {roleInfo.role !== 'guest' && roleInfo.role !== 'loading' && (
                <div className="px-5 pb-3">
                  <PwaControls showPush compact />
                </div>
              )}
              <ProgressBar visible={loadingProgress > 0} percentage={loadingProgress} />
            </header>
          )}

          {/* TABLET/DESKTOP HEADER */}
          {responsive.isTablet && (
            <header className="glass-strong sticky top-0 z-20 border-b border-gray-200/50 dark:border-[#334155]/50 pt-safe">
              <div className="px-6 py-4 flex justify-between items-center">
                <div className="flex items-center gap-3">
                  <div className="relative">
                    <div className="w-14 h-14 rounded-xl shadow-lg shadow-emerald-500/25 overflow-hidden flex-shrink-0 border-2 border-[#10B981]/60">
                      <img src="/despachai-192.png" alt="Despachaí" className="w-full h-full object-cover" />
                    </div>
                    <div className="absolute -top-1 -right-1 w-3 h-3 bg-[#10B981] rounded-full border-2 border-white dark:border-[#1E293B] animate-pulse-soft" />
                  </div>
                  <div>
                    <h1 className="text-xl font-black text-slate-900 dark:text-[#F8FAFC] leading-none">Despachaí</h1>
                    <p className="text-xs text-slate-500 dark:text-[#94A3B8] font-medium">Inteligência Logística</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button 
                    onClick={toggleDarkMode}
                    className="relative w-12 h-12 rounded-xl bg-gray-100 dark:bg-[#1E293B] hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center justify-center transition-all active:scale-90 group"
                  >
                    {darkMode ? (
                      <Sun size={20} className="text-gray-500 dark:text-gray-400 group-hover:text-primary-600" />
                    ) : (
                      <Moon size={20} className="text-gray-500 dark:text-gray-400 group-hover:text-primary-600" />
                    )}
                  </button>
                  <button 
                    onClick={handleRefresh} 
                    className="relative w-12 h-12 rounded-xl bg-gray-100 dark:bg-[#1E293B] hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center justify-center transition-all active:scale-90 group"
                  >
                    <RefreshCw 
                      size={20} 
                      className={`${loading ? 'animate-spin text-primary-600' : 'text-gray-500 dark:text-gray-400 group-hover:text-primary-600'} transition-colors`} 
                    />
                  </button>
                  {roleInfo.role === 'admin' && (
                    <button
                      onClick={toggleForceDesktop}
                      className="relative w-12 h-12 rounded-xl bg-gray-100 dark:bg-[#1E293B] hover:bg-gray-200 dark:hover:bg-gray-700 flex items-center justify-center transition-all active:scale-90 group"
                    >
                      <Laptop size={20} className={`${forceDesktop ? 'text-primary-600' : 'text-gray-500 dark:text-gray-400 group-hover:text-primary-600'}`} />
                    </button>
                  )}
                </div>
              </div>
              <ProgressBar visible={loadingProgress > 0} percentage={loadingProgress} />
            </header>
          )}

          {/* Content */}
          <main className="flex-1 overflow-auto">
            <div className={`mx-auto ${
              responsive.isDesktop ? 'px-8 py-8 max-w-7xl' : 
              responsive.isTablet ? 'px-6 py-6 max-w-4xl' : 
              'px-4 py-5 pb-24'
            }`}>
              {renderContent()}
            </div>
          </main>
        </div>
      </div>

      {/* MOBILE BOTTOM NAVIGATION */}
      {responsive.isMobile && (
        <nav className="fixed bottom-0 left-0 right-0 glass-strong border-t border-gray-200/50 dark:border-[#334155]/50 pb-safe z-30 shadow-glass">
          <div className="max-w-lg mx-auto">
            <div className="flex justify-around items-center h-16 px-2">
              <TabButton 
                icon={<LayoutDashboard size={20} />} 
                label="Início" 
                isActive={activeTab === 'dashboard'} 
                onClick={() => setActiveTab('dashboard')} 
              />
              <TabButton 
                icon={<Zap size={20} />} 
                label="Roteirizador" 
                isActive={activeTab === 'analysis' || activeTab === 'solo'} 
                onClick={() => openRoteirizador('rapida')} 
              />
              <TabButton 
                icon={<BarChart3 size={20} />} 
                label="Análises" 
                isActive={activeTab === 'operations'} 
                onClick={() => setActiveTab('operations')} 
              />
              <TabButton 
                icon={<TrendingUp size={22} />} 
                label="Cérebro" 
                isActive={activeTab === 'heatmap'} 
                onClick={() => setActiveTab('heatmap')} 
              />
              <TabButton 
                icon={<MapIcon size={22} />} 
                label="Mapas" 
                isActive={activeTab === 'map'} 
                onClick={() => setActiveTab('map')} 
              />
              <TabButton 
                icon={<Navigation size={22} />} 
                label="Separação" 
                isActive={activeTab === 'separation'} 
                onClick={() => setActiveTab('separation')} 
              />
              <TabButton 
                icon={<Archive size={22} />} 
                label="Histórico" 
                isActive={activeTab === 'history'} 
                onClick={() => setActiveTab('history')}
              />
            </div>
          </div>
        </nav>
      )}
    </div>
  )
}

function TabButton({ icon, label, isActive, onClick }) {
  return (
    <button 
      onClick={onClick}
      className={`relative flex flex-col items-center justify-center w-full h-full transition-all duration-300 ${
        isActive 
          ? 'text-primary-600 dark:text-primary-400' 
          : 'text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300'
      }`}
    >
      {/* Active Indicator */}
      {isActive && (
        <>
          <div className="absolute -top-[1px] left-1/2 -translate-x-1/2 w-12 h-1 gradient-primary rounded-b-full shadow-lg shadow-primary-500/30" />
          <div className="absolute inset-0 bg-primary-50/50 dark:bg-primary-900/10 rounded-2xl mx-2" />
        </>
      )}
      
      {/* Icon Container */}
      <div className={`relative z-10 transition-all duration-300 ${isActive ? 'scale-110 -translate-y-0.5' : ''}`}>
        <div className={`p-1.5 rounded-xl transition-all ${isActive ? 'bg-primary-100 dark:bg-primary-900/30' : ''}`}>
          {icon}
        </div>
      </div>
      
      {/* Label */}
      <span className={`relative z-10 text-[10px] font-semibold mt-1 transition-all ${isActive ? 'font-bold' : ''}`}>
        {label}
      </span>
    </button>
  )
}

// Helper Components
function ActionCard({ icon, label, sublabel, color, onClick }) {
  const colorClasses = {
    green: 'from-green-500 to-emerald-600 shadow-green-500/30',
    blue: 'from-blue-500 to-emerald-600 shadow-blue-500/30',
    purple: 'from-[#10B981] to-[#059669] shadow-emerald-500/30',
  }

  return (
    <button 
      onClick={onClick}
      className="group relative overflow-hidden"
    >
      <div className={`absolute inset-0 bg-gradient-to-br ${colorClasses[color]} rounded-2xl shadow-lg transition-all group-hover:shadow-xl group-active:scale-95`} />
      <div className="relative p-4 flex flex-col items-center text-center text-white">
        <div className="w-10 h-10 mb-2 bg-white/20 backdrop-blur-sm rounded-xl flex items-center justify-center">
          {icon}
        </div>
        <p className="font-bold text-sm">{label}</p>
        <p className="text-[10px] text-white/70 font-medium">{sublabel}</p>
      </div>
    </button>
  )
}

function StatCard({ icon, label, value, color, isDisabled, onClick }) {
  const colorClasses = {
    green: 'from-green-500 to-emerald-600 text-green-700 dark:text-green-400 bg-green-100 dark:bg-green-900/30',
    blue: 'from-blue-500 to-emerald-600 text-blue-700 dark:text-blue-400 bg-blue-100 dark:bg-blue-900/30',
  }

  return (
    <button 
      onClick={onClick}
      disabled={isDisabled}
      className={`card-premium p-4 flex items-center gap-3 text-left transition-all active:scale-95 ${isDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
    >
      <div className={`w-12 h-12 rounded-2xl flex items-center justify-center ${colorClasses[color].split('text-')[1]}`}>
        {icon}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-xs text-gray-500 dark:text-gray-400 font-medium mb-0.5">{label}</p>
        <p className="font-bold text-lg text-gray-900 dark:text-white truncate">{value}</p>
      </div>
    </button>
  )
}

function RouteMetric({ icon, value, label }) {
  return (
    <div className="py-4 text-center">
      <div className="flex items-center justify-center gap-1 text-gray-400 dark:text-gray-500 mb-2">
        {icon}
        <span className="text-xs font-medium">{label}</span>
      </div>
      <p className="text-xl font-black text-gray-900 dark:text-white">{value}</p>
    </div>
  )
}

export default App

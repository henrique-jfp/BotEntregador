import React, { useEffect, useMemo, useState } from 'react'
import {
  Archive,
  Bike,
  Car,
  CheckCircle2,
  ChevronDown,
  Clock,
  Flag,
  MapPin,
  Package,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Users,
  XCircle,
  Zap,
} from 'lucide-react'
import { fetchSafe } from '../api_client'

/**
 * Histórico Unificado e Otimizado:
 * Exibe todas as rotas (Roteirizador + Rota Rápida) na mesma lista cronológica,
 * no mesmo formato de card, com filtros por origem/status e expansão de detalhes.
 */
export default function HistoryView() {
  const [routes, setRoutes] = useState([])
  const [loading, setLoading] = useState(true)
  const [expandedId, setExpandedId] = useState(null)
  const [sourceFilter, setSourceFilter] = useState('all') // 'all' | 'rapida' | 'roteirizador'
  const [statusFilter, setStatusFilter] = useState('all') // 'all' | 'completed' | 'active'
  const [searchTerm, setSearchTerm] = useState('')

  const loadHistory = async () => {
    setLoading(true)
    try {
      const { ok, json } = await fetchSafe('/history/sessions?limit=100')
      if (ok) {
        setRoutes(json?.sessions || (Array.isArray(json) ? json : []))
      } else {
        setRoutes([])
      }
    } catch {
      setRoutes([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadHistory()
  }, [])

  const handleDelete = async (item, e) => {
    e.stopPropagation()
    const isRapida = item.source === 'rapida'
    const okConfirm = window.confirm(
      `Excluir permanentemente "${item.session_name}" do histórico?`
    )
    if (!okConfirm) return

    const endpoint = isRapida
      ? `/solo-routes/${item.id}`
      : `/session/${item.id}?force=true`
    const { ok, json, error } = await fetchSafe(endpoint, { method: 'DELETE' })
    if (ok) {
      setRoutes((prev) => prev.filter((r) => !(r.id === item.id && r.source === item.source)))
    } else {
      alert(json?.detail || error || 'Não foi possível excluir a rota')
    }
  }

  const handleResumeSession = async (sessionId, e) => {
    e.stopPropagation()
    const { ok, json, error } = await fetchSafe(`/session/${sessionId}/resume`, { method: 'POST' })
    if (ok) {
      window.location.href = '/?tab=analysis'
    } else {
      alert(json?.detail || error || 'Erro ao retomar sessão')
    }
  }

  const filteredRoutes = useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    return routes.filter((item) => {
      const src = item.source || 'roteirizador'
      if (sourceFilter !== 'all' && src !== sourceFilter) return false
      if (statusFilter === 'completed' && !item.is_completed) return false
      if (statusFilter === 'active' && item.is_completed) return false
      if (term) {
        const nameMatch = (item.session_name || '').toLowerCase().includes(term)
        const startMatch = (item.start_address || '').toLowerCase().includes(term)
        if (!nameMatch && !startMatch) return false
      }
      return true
    })
  }, [routes, sourceFilter, statusFilter, searchTerm])

  const summary = useMemo(() => {
    let totalDelivered = 0
    let totalFailed = 0
    routes.forEach((r) => {
      totalDelivered += r.statistics?.total_delivered || 0
      totalFailed += r.statistics?.total_failed || 0
    })
    return { total: routes.length, totalDelivered, totalFailed }
  }, [routes])

  return (
    <div className="max-w-3xl mx-auto space-y-4 pb-24 animate-fade-in">
      {/* Header compacto + métricas */}
      <div className="card-premium p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-600 to-purple-600 flex items-center justify-center text-white shadow-md">
              <Archive size={22} />
            </div>
            <div>
              <h1 className="text-xl font-black text-gray-900 dark:text-white leading-tight">
                Histórico de Rotas
              </h1>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {summary.total} rota(s) • ✅ {summary.totalDelivered} sucesso(s) • ❌ {summary.totalFailed} insucesso(s)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadHistory}
            className="p-2.5 rounded-xl bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 text-gray-600 dark:text-gray-300 transition"
            title="Atualizar histórico"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        {/* Busca + Filtros unificados */}
        <div className="space-y-2.5">
          <div className="relative">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              className="input-premium !pl-10 py-2 text-sm"
              placeholder="Buscar por nome da rota ou endereço..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'all', label: 'Todas' },
              { id: 'rapida', label: '⚡ Rápida' },
              { id: 'roteirizador', label: '📦 Roteirizador' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setSourceFilter(f.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                  sourceFilter === f.id
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200'
                }`}
              >
                {f.label}
              </button>
            ))}

            <span className="mx-1 text-gray-300 dark:text-gray-700">|</span>

            {[
              { id: 'all', label: 'Qualquer status' },
              { id: 'completed', label: 'Concluídas' },
              { id: 'active', label: 'Ativas' },
            ].map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStatusFilter(s.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                  statusFilter === s.id
                    ? 'bg-gray-900 dark:bg-white text-white dark:text-gray-900'
                    : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Lista Unificada */}
      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="skeleton h-24 rounded-2xl" />
          ))}
        </div>
      ) : filteredRoutes.length === 0 ? (
        <div className="card-premium p-10 text-center space-y-2">
          <Archive size={36} className="mx-auto text-gray-400" />
          <p className="font-bold text-gray-700 dark:text-gray-200">Nenhuma rota encontrada</p>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Suas rotas do Roteirizador e da Rota Rápida aparecerão juntas aqui.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredRoutes.map((item) => {
            const isRapida = item.source === 'rapida'
            const key = `${item.source || 'roteirizador'}-${item.id}`
            const isOpen = expandedId === key
            const delivered = item.statistics?.total_delivered || 0
            const failed = item.statistics?.total_failed || 0
            const total = item.addresses_count || 0
            const successRate = total > 0 ? Math.round((delivered / total) * 100) : 0
            const failureReasons = item.statistics?.failure_reasons || {}

            return (
              <div
                key={key}
                onClick={() => setExpandedId(isOpen ? null : key)}
                className="card-premium p-4 cursor-pointer hover:border-indigo-400 dark:hover:border-indigo-600 transition"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    {/* Badges de origem + veículo + status */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {isRapida ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-black bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300">
                          <Zap size={11} /> Rápida
                          {item.vehicle === 'bike' ? <Bike size={11} className="ml-0.5" /> : <Car size={11} className="ml-0.5" />}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-black bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300">
                          <Sparkles size={11} /> Roteirizador
                        </span>
                      )}

                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          item.is_completed
                            ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300'
                            : 'bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {item.is_completed ? 'Concluída' : 'Em andamento'}
                      </span>

                      {item.created_at && (
                        <span className="text-[11px] text-gray-400 flex items-center gap-1">
                          <Clock size={11} />
                          {new Date(item.created_at).toLocaleString('pt-BR', {
                            day: '2-digit',
                            month: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      )}
                    </div>

                    {/* Nome da rota (+ subrotas agrupadas quando for Roteirizador) */}
                    <h3 className="font-black text-base text-gray-900 dark:text-white truncate">
                      {item.session_name}
                      {!isRapida && item.subroutes?.length > 0 && (
                        <span className="font-semibold text-xs text-purple-600 dark:text-purple-400 ml-1.5">
                          : {item.subroutes.map((sr) => sr.label).join(', ')}
                        </span>
                      )}
                    </h3>

                    {/* Métricas compactas */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600 dark:text-gray-300">
                      <span className="inline-flex items-center gap-1 font-semibold">
                        <Package size={13} className="text-gray-400" /> {total} parada(s)
                      </span>
                      <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                        ✅ {delivered} ({successRate}%)
                      </span>
                      {failed > 0 && (
                        <span className="text-rose-600 dark:text-rose-400 font-bold">
                          ❌ {failed}
                        </span>
                      )}
                      {isRapida ? (
                        <span className="text-gray-500 dark:text-gray-400">
                          {item.distance_km || 0} km •{' '}
                          {item.actual_duration_min != null
                            ? `⏱ ${Math.round(item.actual_duration_min)} min reais`
                            : `~${Math.round(item.duration_min || 0)} min est.`}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-gray-500 dark:text-gray-400">
                          <Users size={13} /> {item.subroutes?.length || item.deliverers_count || 0} subrota(s)
                        </span>
                      )}
                    </div>

                    {/* Resumo financeiro (quando informado no fechamento) */}
                    {item.financial?.has_data && (
                      <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] font-bold">
                        <span className="px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300">
                          Recebido: R$ {Number(item.financial.revenue || 0).toFixed(2).replace('.', ',')}
                        </span>
                        <span className="px-2 py-0.5 rounded-lg bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300">
                          Custo: R$ {Number(item.financial.cost || 0).toFixed(2).replace('.', ',')}
                        </span>
                        <span className={`px-2 py-0.5 rounded-lg ${
                          (item.financial.profit || 0) >= 0
                            ? 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300'
                            : 'bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300'
                        }`}>
                          Líquido: R$ {Number(item.financial.profit || 0).toFixed(2).replace('.', ',')}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Ações */}
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      type="button"
                      onClick={(e) => handleDelete(item, e)}
                      className="p-2 rounded-xl text-gray-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                      title="Excluir do histórico"
                    >
                      <Trash2 size={16} />
                    </button>
                    <ChevronDown
                      size={18}
                      className={`text-gray-400 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                    />
                  </div>
                </div>

                {/* Detalhes expandidos */}
                {isOpen && (
                  <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-800 space-y-2.5 text-xs">
                    {isRapida ? (
                      <>
                        {item.start_address && (
                          <div className="flex items-center gap-1.5 text-gray-600 dark:text-gray-300">
                            <MapPin size={13} className="text-emerald-500 flex-shrink-0" />
                            <span><strong>Início:</strong> {item.start_address}</span>
                          </div>
                        )}
                        <div className="space-y-1">
                          {(item.stops || []).map((s) => (
                            <div
                              key={s.index}
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-gray-50 dark:bg-gray-800/70"
                            >
                              <span className="truncate text-gray-800 dark:text-gray-200">
                                <strong>{s.index}.</strong> {s.address}
                              </span>
                              <span className="flex-shrink-0 font-bold">
                                {s.status === 'delivered' ? (
                                  <span className="text-emerald-600 inline-flex items-center gap-1">
                                    <CheckCircle2 size={13} /> Sucesso
                                  </span>
                                ) : s.status === 'failed' ? (
                                  <span className="text-rose-600 inline-flex items-center gap-1">
                                    <XCircle size={13} /> {s.failure_reason || 'Insucesso'}
                                  </span>
                                ) : (
                                  <span className="text-gray-400">Pendente</span>
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                        {item.end_address && (
                          <div className="flex items-center gap-1.5 text-gray-600 dark:text-gray-300">
                            <Flag size={13} className="text-purple-500 flex-shrink-0" />
                            <span><strong>Fim:</strong> {item.end_address}</span>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="space-y-2">
                        {item.subroutes?.length > 0 && (
                          <div className="space-y-1.5">
                            <p className="font-bold text-gray-500 dark:text-gray-400 uppercase text-[10px]">
                              Subrotas desta rota ({item.subroutes.length})
                            </p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                              {item.subroutes.map((sr) => (
                                <div
                                  key={sr.route_id}
                                  className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-gray-50 dark:bg-gray-800/70 border border-gray-100 dark:border-gray-700"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span
                                      className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                                      style={{ backgroundColor: sr.color }}
                                    />
                                    <span className="font-bold text-gray-800 dark:text-gray-200 truncate">
                                      {sr.label}
                                    </span>
                                    <span className="text-[10px] text-gray-400 truncate">
                                      ({sr.assigned_to})
                                    </span>
                                  </div>
                                  <span className="font-bold text-[11px] flex-shrink-0">
                                    <span className="text-emerald-600">✓{sr.delivered}</span>
                                    {sr.failed > 0 && <span className="text-rose-500 ml-1">✕{sr.failed}</span>}
                                    <span className="text-gray-400 ml-1">/{sr.total}</span>
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                        {Object.keys(failureReasons).length > 0 && (
                          <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 space-y-1">
                            <p className="font-bold text-rose-700 dark:text-rose-300">Motivos de insucesso:</p>
                            {Object.entries(failureReasons).map(([reason, count]) => (
                              <div key={reason} className="flex justify-between text-rose-600 dark:text-rose-400">
                                <span>{reason}</span>
                                <span className="font-bold">{count}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {!item.is_completed && (
                          <button
                            type="button"
                            onClick={(e) => handleResumeSession(item.id, e)}
                            className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs"
                          >
                            Retomar no Roteirizador
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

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
  Pencil,
  Check,
  X,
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
  const [expandedSubrouteKey, setExpandedSubrouteKey] = useState(null)
  const [editingKey, setEditingKey] = useState(null)
  const [editingName, setEditingName] = useState('')
  const [savingName, setSavingName] = useState(false)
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

  const handleStartRename = (e, item, key) => {
    e.stopPropagation()
    setEditingKey(key)
    setEditingName(item.session_name || '')
  }

  const handleSaveRename = async (e, item) => {
    e.stopPropagation()
    const clean = editingName.trim()
    if (!clean) return
    setSavingName(true)
    try {
      const source = item.source === 'rapida' ? 'rapida' : 'roteirizador'
      const { ok, json, error } = await fetchSafe(`/history/routes/${source}/${item.id}/rename`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: clean }),
      })
      if (!ok) throw new Error(json?.detail || error || 'Falha ao renomear rota')
      setRoutes((prev) =>
        prev.map((r) => (r.id === item.id && r.source === item.source ? { ...r, session_name: clean } : r))
      )
      setEditingKey(null)
    } catch (err) {
      alert(err.message || 'Erro ao salvar novo nome')
    } finally {
      setSavingName(false)
    }
  }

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
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-[#0F172A] via-[#1E293B] to-emerald-950 border border-emerald-500/30 flex items-center justify-center text-white shadow-md">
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
            className="p-2.5 rounded-xl bg-gray-100 dark:bg-[#1E293B] hover:bg-gray-200 text-gray-600 dark:text-gray-300 transition"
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
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'bg-gray-100 dark:bg-[#1E293B] text-gray-600 dark:text-gray-300 hover:bg-gray-200'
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
                    : 'bg-gray-100 dark:bg-[#1E293B] text-gray-600 dark:text-gray-300 hover:bg-gray-200'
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
            const total = item.total_packages ?? item.addresses_count ?? 0
            const totalStops = item.total_stops ?? (isRapida ? (item.stops?.length || total) : total)
            const successRate = total > 0 ? Math.round((delivered / total) * 100) : 0
            const failureReasons = item.statistics?.failure_reasons || {}

            return (
              <div
                key={key}
                onClick={() => setExpandedId(isOpen ? null : key)}
                className="card-premium p-4 cursor-pointer hover:border-emerald-400 dark:hover:border-emerald-600 transition"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    {/* Badges de origem + veículo + status */}
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {isRapida ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-black bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300">
                          <Zap size={11} /> Rápida
                          {item.vehicle === 'bike' ? <Bike size={11} className="ml-0.5" /> : <Car size={11} className="ml-0.5" />}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-black bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300">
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

                    {/* Nome da rota (+ edição inline + subrotas agrupadas) */}
                    {editingKey === key ? (
                      <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="text"
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSaveRename(e, item)
                            if (e.key === 'Escape') setEditingKey(null)
                          }}
                          autoFocus
                          className="input-premium py-1 px-2.5 text-sm flex-1"
                        />
                        <button
                          type="button"
                          disabled={savingName}
                          onClick={(e) => handleSaveRename(e, item)}
                          className="p-1.5 rounded-lg bg-[#10B981] text-[#0F172A] font-bold"
                          title="Salvar nome"
                        >
                          <Check size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            setEditingKey(null)
                          }}
                          className="p-1.5 rounded-lg bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300"
                          title="Cancelar"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 min-w-0">
                        <h3 className="font-black text-base text-gray-900 dark:text-white truncate">
                          {item.session_name}
                          {!isRapida && item.subroutes?.length > 0 && (
                            <span className="font-semibold text-xs text-emerald-600 dark:text-emerald-400 ml-1.5">
                              : {item.subroutes.map((sr) => sr.label).join(', ')}
                            </span>
                          )}
                        </h3>
                        <button
                          type="button"
                          onClick={(e) => handleStartRename(e, item, key)}
                          className="p-1 rounded-lg text-gray-400 hover:text-[#10B981] hover:bg-emerald-50 dark:hover:bg-emerald-900/20 flex-shrink-0"
                          title="Editar nome da rota"
                        >
                          <Pencil size={13} />
                        </button>
                      </div>
                    )}

                    {/* Métricas compactas (iguais para Rápida e Roteirizador: pacotes + paradas) */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600 dark:text-gray-300">
                      <span className="inline-flex items-center gap-1 font-semibold">
                        <Package size={13} className="text-gray-400" /> {total} pct(s) • {totalStops} parada(s)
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
                            ? 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300'
                            : 'bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300'
                        }`}>
                          Líquido: R$ {Number(item.financial.profit || 0).toFixed(2).replace('.', ',')}
                        </span>
                        {(() => {
                          const durMin = Number(item.actual_duration_min || item.duration_min || 0)
                          if (durMin <= 0) return null
                          const perHour = Number(item.financial.profit || 0) / (durMin / 60)
                          const isReal = item.actual_duration_min != null && Number(item.actual_duration_min) > 0
                          return (
                            <span className="px-2 py-0.5 rounded-lg bg-sky-50 dark:bg-sky-900/30 text-sky-700 dark:text-sky-300">
                              ⚡ R$ {perHour.toFixed(2).replace('.', ',')}/h{isReal ? '' : ' (est.)'}
                            </span>
                          )
                        })()}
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
                  <div className="mt-3 pt-3 border-t border-gray-100 dark:border-[#334155] space-y-2.5 text-xs">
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
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-gray-50 dark:bg-[#1E293B]/70"
                            >
                              <span className="truncate text-gray-800 dark:text-gray-200">
                                <strong>{s.index}.</strong> {s.address}
                                {(s.packages_count || 1) > 1 && (
                                  <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                                    {s.packages_count} pcts
                                  </span>
                                )}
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
                            <Flag size={13} className="text-emerald-500 flex-shrink-0" />
                            <span><strong>Fim:</strong> {item.end_address}</span>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="space-y-2">
                        {item.subroutes?.length > 0 && (
                          <div className="space-y-2">
                            <p className="font-bold text-slate-500 dark:text-[#94A3B8] uppercase text-[10px]">
                              Subrotas desta rota ({item.subroutes.length}) — toque para ver os endereços
                            </p>
                            <div className="space-y-1.5">
                              {item.subroutes.map((sr) => {
                                const subKey = `${item.id}-${sr.route_id}`
                                const subOpen = expandedSubrouteKey === subKey
                                const subStops = sr.stops || []
                                return (
                                  <div
                                    key={sr.route_id}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      setExpandedSubrouteKey(subOpen ? null : subKey)
                                    }}
                                    className={`rounded-xl border transition-all duration-200 overflow-hidden cursor-pointer ${
                                      subOpen
                                        ? 'bg-slate-50 dark:bg-[#0F172A]/80 border-[#10B981]/60 shadow-sm'
                                        : 'bg-slate-50/70 dark:bg-[#0F172A]/40 border-slate-200/80 dark:border-[#334155] hover:border-[#10B981]/50'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span
                                          className="w-3 h-3 rounded-full flex-shrink-0 ring-2 ring-white/20"
                                          style={{ backgroundColor: sr.color }}
                                        />
                                        <span className="font-bold text-slate-800 dark:text-[#F8FAFC] truncate">
                                          {sr.label}
                                        </span>
                                        <span className="text-[10px] text-slate-400 dark:text-[#94A3B8] truncate">
                                          ({sr.assigned_to})
                                        </span>
                                      </div>
                                      <div className="flex items-center gap-2 flex-shrink-0">
                                        <span className="font-bold text-[11px]">
                                          <span className="text-[#10B981]">✓{sr.delivered}</span>
                                          {sr.failed > 0 && <span className="text-rose-500 ml-1">✕{sr.failed}</span>}
                                          <span className="text-slate-400 ml-1">/{sr.total}</span>
                                        </span>
                                        <ChevronDown
                                          size={15}
                                          className={`text-slate-400 transition-transform duration-200 ${subOpen ? 'rotate-180 text-[#10B981]' : ''}`}
                                        />
                                      </div>
                                    </div>

                                    {subOpen && (
                                      <div className="px-3 pb-3 pt-1 border-t border-slate-200/60 dark:border-[#334155] space-y-1 animate-fade-in">
                                        {subStops.length === 0 ? (
                                          <p className="text-[11px] text-slate-400 italic py-1">Nenhum endereço registrado nesta subrota.</p>
                                        ) : (
                                          subStops.map((st) => (
                                            <div
                                              key={st.id || st.index}
                                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1E293B] border border-slate-100 dark:border-[#334155]/70"
                                            >
                                              <div className="min-w-0 flex-1">
                                                <span className="text-slate-800 dark:text-[#F8FAFC] block truncate">
                                                  <strong className="text-[#10B981]">{st.index}.</strong> {st.address}
                                                </span>
                                                {st.bairro && (
                                                  <span className="text-[10px] text-slate-400 dark:text-[#94A3B8]">{st.bairro}</span>
                                                )}
                                              </div>
                                              <span className="flex-shrink-0 font-bold text-[11px]">
                                                {st.status === 'delivered' ? (
                                                  <span className="text-[#10B981] inline-flex items-center gap-1">
                                                    <CheckCircle2 size={12} /> Sucesso
                                                  </span>
                                                ) : st.status === 'failed' ? (
                                                  <span className="text-rose-500 inline-flex items-center gap-1">
                                                    <XCircle size={12} /> {st.failure_reason || 'Falhou'}
                                                  </span>
                                                ) : (
                                                  <span className="text-[#F59E0B]">Pendente</span>
                                                )}
                                              </span>
                                            </div>
                                          ))
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )
                              })}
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
                            className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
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

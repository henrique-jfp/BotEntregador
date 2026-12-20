import React, { useState, useEffect, useCallback } from 'react'
import {
  BarChart3, DollarSign, TrendingUp, TrendingDown, Package, Clock,
  Route as RouteIcon, CheckCircle2, XCircle, Zap, Sparkles, RefreshCw, MapPin, Trophy,
} from 'lucide-react'
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid,
  AreaChart, Area,
} from 'recharts'
import { fetchSafe } from '../api_client'

const PERIODS = [
  { id: 'today', label: 'Hoje' },
  { id: '7d', label: '7 dias' },
  { id: '30d', label: '30 dias' },
  { id: 'all', label: 'Tudo' },
]

const fmtBRL = (val) =>
  `R$ ${Number(val || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const fmtDuration = (mins) => {
  const m = Math.round(Number(mins || 0))
  if (m <= 0) return '—'
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  const rem = m % 60
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`
}

export default function OperationAnalyticsView() {
  const [period, setPeriod] = useState('30d')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const loadData = useCallback(async (p = period) => {
    setLoading(true)
    setError('')
    const { ok, json, error: err } = await fetchSafe(`/analytics/operations?period=${p}`)
    if (ok && json) {
      setData(json)
    } else {
      setError(json?.detail || err || 'Não foi possível carregar as análises.')
    }
    setLoading(false)
  }, [period])

  useEffect(() => {
    loadData(period)
  }, [period, loadData])

  const fin = data?.financial || {}
  const ops = data?.operations || {}
  const src = data?.by_source || {}
  const daily = data?.daily_series || []
  const failures = data?.failure_reasons || []
  const neighborhoods = data?.top_neighborhoods || []
  const appRanking = data?.app_ranking || []

  return (
    <div className="space-y-5 pb-24 animate-fade-in">
      {/* Header Radar Urbano + Filtro de Período */}
      <div className="rounded-3xl p-5 sm:p-6 bg-gradient-to-br from-[#0F172A] via-[#1E293B] to-emerald-950 border border-[#10B981]/30 text-white shadow-xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#10B981] bg-[#10B981]/15 px-2.5 py-1 rounded-full mb-2">
              <BarChart3 size={13} /> Inteligência Operacional
            </div>
            <h2 className="text-xl sm:text-2xl font-black tracking-tight">Análise de Operação</h2>
            <p className="text-xs sm:text-sm text-[#94A3B8] mt-0.5">
              Financeiro, volume de pacotes, tempo real e eficiência de todas as rotas.
            </p>
          </div>
          <button
            type="button"
            onClick={() => loadData(period)}
            className="p-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white transition active:scale-95"
            title="Atualizar métricas"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        {/* Seletor de período */}
        <div className="grid grid-cols-4 gap-1.5 bg-[#0F172A]/80 p-1 rounded-xl border border-[#334155]">
          {PERIODS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPeriod(p.id)}
              className={`py-2 rounded-lg text-xs font-bold transition-all ${
                period === p.id
                  ? 'bg-[#10B981] text-[#0F172A] shadow-md'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-2xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 p-4 text-sm text-red-700 dark:text-red-300 font-semibold">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="space-y-3">
          <div className="skeleton h-28 rounded-2xl" />
          <div className="grid grid-cols-2 gap-3">
            <div className="skeleton h-24 rounded-2xl" />
            <div className="skeleton h-24 rounded-2xl" />
          </div>
          <div className="skeleton h-56 rounded-2xl" />
        </div>
      ) : (
        <>
          {/* BLOCO 1: FINANCEIRO REAL */}
          <div className="space-y-3">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-[#94A3B8] px-1 flex items-center gap-1.5">
              <DollarSign size={14} className="text-[#10B981]" /> Desempenho Financeiro
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Lucro Líquido em destaque */}
              <div className="card-premium p-4 border-l-4 border-l-[#10B981]">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase text-slate-500 dark:text-[#94A3B8]">Lucro Líquido</span>
                  <span className={`text-[11px] font-black px-2 py-0.5 rounded-full ${
                    (fin.profit || 0) >= 0
                      ? 'bg-emerald-100 dark:bg-[#10B981]/20 text-emerald-700 dark:text-[#10B981]'
                      : 'bg-rose-100 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400'
                  }`}>
                    {fin.margin_pct || 0}% margem
                  </span>
                </div>
                <p className={`text-2xl font-black mt-1.5 ${
                  (fin.profit || 0) >= 0 ? 'text-emerald-600 dark:text-[#10B981]' : 'text-rose-600 dark:text-rose-400'
                }`}>
                  {fmtBRL(fin.profit)}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] mt-1">
                  {fmtBRL(fin.profit_per_delivery)} líquido / entrega
                </p>
              </div>

              {/* Faturamento Recebido */}
              <div className="card-premium p-4">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase text-slate-500 dark:text-[#94A3B8]">Total Recebido</span>
                  <TrendingUp size={15} className="text-[#10B981]" />
                </div>
                <p className="text-2xl font-black text-slate-900 dark:text-[#F8FAFC] mt-1.5">
                  {fmtBRL(fin.revenue)}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] mt-1">
                  Média: {fmtBRL(fin.revenue_per_delivery)} / entrega
                </p>
              </div>

              {/* Custos */}
              <div className="card-premium p-4">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase text-slate-500 dark:text-[#94A3B8]">Custos Operacionais</span>
                  <TrendingDown size={15} className="text-rose-500" />
                </div>
                <p className="text-2xl font-black text-rose-600 dark:text-rose-400 mt-1.5">
                  {fmtBRL(fin.cost)}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] mt-1">
                  {fin.profit_per_hour > 0
                    ? `Ganho real: ${fmtBRL(fin.profit_per_hour)} / hora`
                    : `${fin.routes_with_finance || 0} rota(s) com financeiro`}
                </p>
              </div>
            </div>
          </div>

          {/* BLOCO 1.5: RANKING DE VALOR POR APLICATIVO */}
          <div className="card-premium p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#94A3B8] flex items-center gap-1.5">
                <Trophy size={15} className="text-[#F59E0B]" /> Ranking de Valor por Aplicativo
              </h3>
              <span className="text-[10px] font-bold text-slate-400 dark:text-[#94A3B8]">
                Baseado no nome da rota
              </span>
            </div>

            {appRanking.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center">
                Nomeie suas rotas com o nome do app (ex.: Shopee, Mercado Livre, iFood) para montar o ranking.
              </p>
            ) : (
              <div className="space-y-2.5">
                {appRanking.map((item, idx) => {
                  const maxRev = Math.max(appRanking[0]?.revenue || 0, 1)
                  const barPct = item.revenue > 0 ? Math.max(8, Math.round((item.revenue / maxRev) * 100)) : 0
                  const medalColor =
                    idx === 0
                      ? 'bg-[#F59E0B] text-[#0F172A]'
                      : idx === 1
                      ? 'bg-slate-300 text-slate-900'
                      : idx === 2
                      ? 'bg-amber-700 text-white'
                      : 'bg-slate-100 dark:bg-[#0F172A] text-slate-500 dark:text-[#94A3B8]'

                  return (
                    <div
                      key={item.app}
                      className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F172A]/60 border border-slate-100 dark:border-[#334155] space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className={`w-6 h-6 rounded-full text-xs font-black flex items-center justify-center flex-shrink-0 ${medalColor}`}>
                            {idx + 1}
                          </span>
                          <div className="min-w-0">
                            <p className="font-black text-sm text-slate-900 dark:text-[#F8FAFC] truncate">{item.app}</p>
                            <p className="text-[11px] text-slate-500 dark:text-[#94A3B8]">
                              {item.routes} rota(s) • {item.delivered} entregue(s)
                              {item.avg_per_route > 0 && ` • Média ${fmtBRL(item.avg_per_route)}/rota`}
                            </p>
                          </div>
                        </div>
                        <div className="text-right flex-shrink-0">
                          <p className="text-base font-black text-[#10B981]">{fmtBRL(item.revenue)}</p>
                          <p className="text-[10px] font-bold text-slate-500 dark:text-[#94A3B8]">
                            Líquido: <span className={item.profit >= 0 ? 'text-emerald-500' : 'text-rose-500'}>{fmtBRL(item.profit)}</span>
                          </p>
                        </div>
                      </div>

                      {barPct > 0 && (
                        <div className="w-full h-1.5 bg-slate-200 dark:bg-[#1E293B] rounded-full overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-[#10B981] to-teal-400 rounded-full transition-all duration-500"
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* BLOCO 2: OPERAÇÃO, PACOTES, KM & TEMPO */}
          <div className="space-y-3">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-[#94A3B8] px-1 flex items-center gap-1.5">
              <Package size={14} className="text-[#F59E0B]" /> Operação & Eficiência
            </h3>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="card-premium p-3.5">
                <p className="text-[10px] font-bold uppercase text-slate-400 dark:text-[#94A3B8]">Pacotes Entregues</p>
                <p className="text-2xl font-black text-slate-900 dark:text-[#F8FAFC] mt-1">{ops.delivered || 0}</p>
                <p className="text-[11px] text-[#10B981] font-bold mt-0.5">
                  {ops.success_rate || 0}% sucesso • {ops.total_stops || 0} paradas
                </p>
              </div>

              <div className="card-premium p-3.5">
                <p className="text-[10px] font-bold uppercase text-slate-400 dark:text-[#94A3B8]">Rotas no Período</p>
                <p className="text-2xl font-black text-slate-900 dark:text-[#F8FAFC] mt-1">{ops.total_routes || 0}</p>
                <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] mt-0.5">
                  {ops.completed_routes || 0} concluída(s)
                </p>
              </div>

              <div className="card-premium p-3.5">
                <p className="text-[10px] font-bold uppercase text-slate-400 dark:text-[#94A3B8] flex items-center gap-1">
                  <RouteIcon size={11} className="text-[#10B981]" /> KM Rodados
                </p>
                <p className="text-2xl font-black text-slate-900 dark:text-[#F8FAFC] mt-1">
                  {ops.total_km || 0} <span className="text-xs font-bold text-slate-400">km</span>
                </p>
                <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] mt-0.5">
                  Média {ops.avg_km_per_route || 0} km/rota
                </p>
              </div>

              <div className="card-premium p-3.5">
                <p className="text-[10px] font-bold uppercase text-slate-400 dark:text-[#94A3B8] flex items-center gap-1">
                  <Clock size={11} className="text-[#F59E0B]" /> Tempo Real
                </p>
                <p className="text-2xl font-black text-slate-900 dark:text-[#F8FAFC] mt-1">
                  {fmtDuration(ops.total_actual_min)}
                </p>
                <p className="text-[11px] text-[#F59E0B] font-bold mt-0.5">
                  {ops.packages_per_hour > 0 ? `${ops.packages_per_hour} pcts/hora` : `Média ${fmtDuration(ops.avg_actual_min)}`}
                </p>
              </div>
            </div>

            {/* Comparativo Rápida vs Romaneio */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="card-premium p-4 flex items-center justify-between gap-3">
                <div className="space-y-1">
                  <span className="inline-flex items-center gap-1 text-[11px] font-black uppercase text-[#10B981]">
                    <Zap size={12} /> Rota Rápida
                  </span>
                  <p className="text-sm font-bold text-slate-900 dark:text-[#F8FAFC]">
                    {src.rapida?.routes || 0} rota(s) • {src.rapida?.stops || 0} paradas • {src.rapida?.delivered || 0} pcts
                  </p>
                  <p className="text-xs text-slate-500 dark:text-[#94A3B8]">
                    {src.rapida?.km || 0} km • {src.rapida?.success_rate || 0}% sucesso
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] uppercase font-bold text-slate-400">Líquido</p>
                  <p className="text-base font-black text-[#10B981]">{fmtBRL(src.rapida?.profit)}</p>
                </div>
              </div>

              <div className="card-premium p-4 flex items-center justify-between gap-3">
                <div className="space-y-1">
                  <span className="inline-flex items-center gap-1 text-[11px] font-black uppercase text-[#F59E0B]">
                    <Sparkles size={12} /> Romaneio (Subrotas)
                  </span>
                  <p className="text-sm font-bold text-slate-900 dark:text-[#F8FAFC]">
                    {src.roteirizador?.routes || 0} sessão(ões) • {src.roteirizador?.stops || 0} paradas • {src.roteirizador?.delivered || 0} pcts
                  </p>
                  <p className="text-xs text-slate-500 dark:text-[#94A3B8]">
                    {src.roteirizador?.success_rate || 0}% sucesso • {src.roteirizador?.failed || 0} falha(s)
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] uppercase font-bold text-slate-400">Líquido</p>
                  <p className="text-base font-black text-[#F59E0B]">{fmtBRL(src.roteirizador?.profit)}</p>
                </div>
              </div>
            </div>
          </div>

          {/* BLOCO 3: GRÁFICOS INTERATIVOS (RECHARTS) */}
          {daily.length > 0 && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Entregas por Dia */}
              <div className="card-premium p-4 space-y-3">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#94A3B8]">
                  📦 Entregas por Dia (Sucesso vs Falha)
                </h4>
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={daily} margin={{ top: 5, right: 8, left: -20, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                      <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94A3B8' }} />
                      <YAxis tick={{ fontSize: 11, fill: '#94A3B8' }} allowDecimals={false} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0F172A',
                          borderColor: '#334155',
                          borderRadius: '12px',
                          fontSize: '12px',
                          color: '#F8FAFC',
                        }}
                      />
                      <Bar dataKey="delivered" name="Entregues" fill="#10B981" radius={[6, 6, 0, 0]} />
                      <Bar dataKey="failed" name="Falhas" fill="#F43F5E" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Evolução Financeira Diária */}
              <div className="card-premium p-4 space-y-3">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#94A3B8]">
                  💰 Evolução Financeira (Recebido vs Lucro)
                </h4>
                <div className="h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={daily} margin={{ top: 5, right: 8, left: -10, bottom: 0 }}>
                      <defs>
                        <linearGradient id="gradRev" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10B981" stopOpacity={0.45} />
                          <stop offset="95%" stopColor="#10B981" stopOpacity={0.02} />
                        </linearGradient>
                        <linearGradient id="gradCost" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#F59E0B" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#F59E0B" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                      <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94A3B8' }} />
                      <YAxis tick={{ fontSize: 11, fill: '#94A3B8' }} />
                      <Tooltip
                        formatter={(val) => fmtBRL(val)}
                        contentStyle={{
                          backgroundColor: '#0F172A',
                          borderColor: '#334155',
                          borderRadius: '12px',
                          fontSize: '12px',
                          color: '#F8FAFC',
                        }}
                      />
                      <Area type="monotone" dataKey="revenue" name="Recebido" stroke="#10B981" strokeWidth={2.5} fill="url(#gradRev)" />
                      <Area type="monotone" dataKey="cost" name="Custo" stroke="#F59E0B" strokeWidth={2} fill="url(#gradCost)" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          )}

          {/* BLOCO 4: TOP BAIRROS & MOTIVOS DE INSUCESSO */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Top Bairros */}
            <div className="card-premium p-4 space-y-3">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#94A3B8] flex items-center gap-1.5">
                <MapPin size={14} className="text-[#10B981]" /> Top Bairros no Período
              </h4>
              {neighborhoods.length === 0 ? (
                <p className="text-xs text-slate-400 py-4 text-center">Sem entregas registradas neste período.</p>
              ) : (
                <div className="space-y-2">
                  {neighborhoods.map((nb, idx) => (
                    <div key={nb.name} className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#0F172A]/60 border border-slate-100 dark:border-[#334155]">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-5 h-5 rounded-full bg-[#10B981]/20 text-[#10B981] text-[10px] font-black flex items-center justify-center flex-shrink-0">
                          {idx + 1}
                        </span>
                        <span className="text-xs font-bold text-slate-800 dark:text-[#F8FAFC] truncate">{nb.name}</span>
                      </div>
                      <div className="flex items-center gap-2 text-xs font-bold flex-shrink-0">
                        <span className="text-slate-600 dark:text-[#94A3B8]">{nb.total} pcts</span>
                        <span className="text-[#10B981]">{nb.success_rate}%</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Motivos de Insucesso */}
            <div className="card-premium p-4 space-y-3">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#94A3B8] flex items-center gap-1.5">
                <XCircle size={14} className="text-rose-500" /> Motivos de Insucesso
              </h4>
              {failures.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-6 text-center space-y-1">
                  <CheckCircle2 size={24} className="text-[#10B981]" />
                  <p className="text-xs font-bold text-slate-600 dark:text-[#94A3B8]">
                    Nenhuma falha registrada neste período!
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {failures.map((f) => {
                    const maxCount = failures[0]?.count || 1
                    const pct = Math.round((f.count / maxCount) * 100)
                    return (
                      <div key={f.reason} className="space-y-1">
                        <div className="flex justify-between text-xs font-bold">
                          <span className="text-slate-700 dark:text-[#F8FAFC] truncate">{f.reason}</span>
                          <span className="text-rose-500">{f.count}</span>
                        </div>
                        <div className="w-full h-2 bg-slate-100 dark:bg-[#0F172A] rounded-full overflow-hidden">
                          <div className="h-full bg-rose-500 rounded-full" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

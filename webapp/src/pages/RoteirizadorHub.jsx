import React, { useState, useEffect } from 'react'
import { Zap, Sparkles, Palette } from 'lucide-react'
import SoloRouteView from './SoloRouteView'
import RouteAnalysisView from '../RouteAnalysisView'

/**
 * Hub Unificado de Roteirização do Despachaí
 * - Padrão: ⚡ Rápida (rota única linha a linha / Excel, 100% independente)
 * - 🤖 Automática ↔ 🎨 Manual (conectadas entre si para quebrar romaneios em subrotas)
 */
export default function RoteirizadorHub({ initialMode = 'rapida', onGoToHistory, onGoToSeparation }) {
  const [mode, setMode] = useState(initialMode || 'rapida')

  useEffect(() => {
    if (initialMode && ['rapida', 'automatic', 'creative'].includes(initialMode)) {
      setMode(initialMode)
    }
  }, [initialMode])

  const isSplitMode = mode === 'automatic' || mode === 'creative'

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Seletor Unificado de Modo — Paleta Radar Urbano */}
      <div className="card-premium p-2.5 sm:p-3 space-y-2">
        <div className="grid grid-cols-3 gap-1.5 bg-slate-100 dark:bg-[#0F172A] p-1 rounded-xl border border-slate-200/80 dark:border-[#334155]">
          <button
            type="button"
            onClick={() => setMode('rapida')}
            className={`py-2.5 px-2 sm:px-3 rounded-lg text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-all ${
              mode === 'rapida'
                ? 'bg-[#10B981] text-[#0F172A] shadow-md shadow-emerald-500/25'
                : 'text-slate-600 dark:text-[#94A3B8] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Zap size={15} />
            <span>Rápida</span>
          </button>

          <button
            type="button"
            onClick={() => setMode('automatic')}
            className={`py-2.5 px-2 sm:px-3 rounded-lg text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-all ${
              mode === 'automatic'
                ? 'bg-[#10B981] text-[#0F172A] shadow-md shadow-emerald-500/25'
                : 'text-slate-600 dark:text-[#94A3B8] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Sparkles size={15} />
            <span>Automática</span>
          </button>

          <button
            type="button"
            onClick={() => setMode('creative')}
            className={`py-2.5 px-2 sm:px-3 rounded-lg text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-all ${
              mode === 'creative'
                ? 'bg-[#10B981] text-[#0F172A] shadow-md shadow-emerald-500/25'
                : 'text-slate-600 dark:text-[#94A3B8] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Palette size={15} />
            <span>Manual</span>
          </button>
        </div>

        {/* Legenda contextual curta */}
        <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] text-center">
          {mode === 'rapida' ? (
            <>
              <strong className="text-[#10B981]">Rota Única (Independente):</strong> linha a linha, voz ou Excel — tudo em uma rota só.
            </>
          ) : (
            <>
              <strong className="text-[#F59E0B]">Quebrar Rotas (Automática ↔ Manual):</strong> divida romaneios em subrotas (Rota 1, 2, 3...) e ajuste no mapa.
            </>
          )}
        </p>
      </div>

      {/* Conteúdo: Rápida é totalmente independente; Automática e Manual compartilham o mesmo RouteAnalysisView */}
      {mode === 'rapida' ? (
        <SoloRouteView onGoToHistory={onGoToHistory} />
      ) : (
        <RouteAnalysisView
          externalMode={mode}
          onGoToSeparation={onGoToSeparation}
          onModeChange={(nextMode) => {
            if (nextMode === 'automatic' || nextMode === 'creative') {
              setMode(nextMode)
            }
          }}
        />
      )}
    </div>
  )
}

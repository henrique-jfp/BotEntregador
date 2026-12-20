import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { DollarSign, TrendingDown, CheckCircle2, Clock, X } from 'lucide-react';

/**
 * Modal de fechamento exibido antes de salvar uma rota concluída
 * (Rota Rápida ou Sessão completa do Roteirizador com todas as subrotas finalizadas).
 * Renderizado via React Portal no document.body para ficar sempre sobreposto à tela visível.
 * Perguntas:
 *  1) Valor recebido na rota (R$)
 *  2) Custo da rota (R$)
 *  3) Quanto tempo de rota? (opcional — se vazio, usa o cronômetro do app)
 */
export default function RouteClosingModal({
  open,
  title = 'Finalizar Rota',
  subtitle = 'Antes de salvar no histórico, informe o resumo:',
  summary = null, // { delivered, failed, total, subroutesCount }
  saving = false,
  onConfirm,
  onCancel,
}) {
  const [revenue, setRevenue] = useState('');
  const [cost, setCost] = useState('');
  const [hours, setHours] = useState('');
  const [minutes, setMinutes] = useState('');

  useEffect(() => {
    if (open) {
      setRevenue('');
      setCost('');
      setHours('');
      setMinutes('');
    }
  }, [open]);

  if (!open) return null;

  const parseVal = (v) => {
    if (v === '' || v === null || v === undefined) return 0;
    const n = parseFloat(String(v).replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };

  const revNum = parseVal(revenue);
  const costNum = parseVal(cost);
  const profit = revNum - costNum;

  const hasCustomTime = hours !== '' || minutes !== '';
  const customDurationMin = hasCustomTime
    ? Math.max(0, parseInt(hours || '0', 10) * 60 + parseInt(minutes || '0', 10))
    : null;

  const handleSubmit = (e) => {
    e.preventDefault();
    onConfirm({
      revenue: revNum,
      cost: costNum,
      actualDurationMin: customDurationMin && customDurationMin > 0 ? customDurationMin : null,
    });
  };

  const modalContent = (
    <div className="fixed inset-0 z-[9999] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto animate-fade-in">
      <div className="bg-white dark:bg-[#1E293B] w-full max-w-md rounded-2xl shadow-2xl border border-slate-200 dark:border-[#334155] overflow-hidden my-auto">
        {/* Header Radar Urbano */}
        <div className="bg-gradient-to-r from-[#0F172A] via-[#1E293B] to-emerald-950 border-b border-[#10B981]/30 p-5 text-white flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <CheckCircle2 size={22} className="text-[#10B981]" />
              <h3 className="font-bold text-lg">{title}</h3>
            </div>
            <p className="text-xs text-[#94A3B8] mt-1">{subtitle}</p>
          </div>
          {onCancel && !saving && (
            <button
              type="button"
              onClick={onCancel}
              className="p-1 rounded-lg hover:bg-white/15 transition-colors"
              title="Fechar"
            >
              <X size={18} />
            </button>
          )}
        </div>

        {/* Resumo de entregas */}
        {summary && (
          <div className="grid grid-cols-3 gap-2 px-5 pt-4">
            <div className="bg-slate-50 dark:bg-[#0F172A] rounded-xl p-2.5 text-center border border-slate-100 dark:border-[#334155]">
              <p className="text-[10px] uppercase font-bold text-slate-400">Total</p>
              <p className="text-base font-black text-slate-900 dark:text-[#F8FAFC]">{summary.total ?? 0}</p>
            </div>
            <div className="bg-emerald-50 dark:bg-[#10B981]/15 rounded-xl p-2.5 text-center border border-emerald-100 dark:border-[#10B981]/30">
              <p className="text-[10px] uppercase font-bold text-emerald-600 dark:text-[#10B981]">Entregues</p>
              <p className="text-base font-black text-emerald-700 dark:text-[#10B981]">{summary.delivered ?? 0}</p>
            </div>
            <div className="bg-red-50 dark:bg-rose-900/20 rounded-xl p-2.5 text-center border border-red-100 dark:border-rose-800/40">
              <p className="text-[10px] uppercase font-bold text-rose-500">Falhas</p>
              <p className="text-base font-black text-rose-600 dark:text-rose-400">{summary.failed ?? 0}</p>
            </div>
          </div>
        )}

        {/* Formulário */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label className="block text-sm font-bold text-slate-800 dark:text-[#F8FAFC] mb-1.5 flex items-center gap-1.5">
              <DollarSign size={16} className="text-[#10B981]" />
              1. Qual o valor recebido na rota? (R$)
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-sm">R$</span>
              <input
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                value={revenue}
                onChange={(e) => setRevenue(e.target.value)}
                placeholder="0,00"
                autoFocus
                className="w-full pl-11 pr-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#334155] bg-slate-50 dark:bg-[#0F172A] text-slate-900 dark:text-[#F8FAFC] font-bold text-base focus:ring-2 focus:ring-[#10B981] outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-bold text-slate-800 dark:text-[#F8FAFC] mb-1.5 flex items-center gap-1.5">
              <TrendingDown size={16} className="text-rose-500" />
              2. Qual o custo da rota? (R$)
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-sm">R$</span>
              <input
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                value={cost}
                onChange={(e) => setCost(e.target.value)}
                placeholder="0,00 (combustível, taxas, etc.)"
                className="w-full pl-11 pr-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#334155] bg-slate-50 dark:bg-[#0F172A] text-slate-900 dark:text-[#F8FAFC] font-bold text-base focus:ring-2 focus:ring-rose-500 outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-bold text-slate-800 dark:text-[#F8FAFC] mb-1 flex items-center gap-1.5">
              <Clock size={16} className="text-[#F59E0B]" />
              3. Quanto tempo de rota? <span className="text-[11px] font-medium text-slate-400">(opcional)</span>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <div className="relative">
                <input
                  type="number"
                  min="0"
                  max="24"
                  inputMode="numeric"
                  value={hours}
                  onChange={(e) => setHours(e.target.value.replace(/\D/g, ''))}
                  placeholder="0"
                  className="w-full pl-3.5 pr-12 py-2.5 rounded-xl border border-slate-300 dark:border-[#334155] bg-slate-50 dark:bg-[#0F172A] text-slate-900 dark:text-[#F8FAFC] font-bold text-base focus:ring-2 focus:ring-[#F59E0B] outline-none"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">horas</span>
              </div>
              <div className="relative">
                <input
                  type="number"
                  min="0"
                  max="59"
                  inputMode="numeric"
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ''))}
                  placeholder="0"
                  className="w-full pl-3.5 pr-11 py-2.5 rounded-xl border border-slate-300 dark:border-[#334155] bg-slate-50 dark:bg-[#0F172A] text-slate-900 dark:text-[#F8FAFC] font-bold text-base focus:ring-2 focus:ring-[#F59E0B] outline-none"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">min</span>
              </div>
            </div>
            <p className="text-[11px] text-slate-400 dark:text-[#94A3B8] mt-1">
              Se deixar em branco, salva automaticamente o tempo do cronômetro do app.
            </p>
          </div>

          {/* Prévia do Lucro */}
          {(revenue !== '' || cost !== '') && (
            <div className={`rounded-xl p-3 flex items-center justify-between border ${
              profit >= 0
                ? 'bg-emerald-50 dark:bg-[#10B981]/15 border-emerald-200 dark:border-[#10B981]/30'
                : 'bg-red-50 dark:bg-rose-900/20 border-red-200 dark:border-rose-800'
            }`}>
              <span className="text-xs font-bold uppercase text-slate-600 dark:text-[#94A3B8]">Saldo líquido</span>
              <span className={`text-lg font-black ${profit >= 0 ? 'text-emerald-700 dark:text-[#10B981]' : 'text-rose-600 dark:text-rose-400'}`}>
                R$ {profit.toFixed(2).replace('.', ',')}
              </span>
            </div>
          )}

          <div className="flex gap-2 pt-1">
            {onCancel && (
              <button
                type="button"
                disabled={saving}
                onClick={onCancel}
                className="flex-1 py-3 rounded-xl border border-slate-300 dark:border-[#334155] text-slate-700 dark:text-[#F8FAFC] font-bold text-sm hover:bg-slate-50 dark:hover:bg-[#0F172A] transition-colors"
              >
                Voltar
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="flex-[2] py-3 rounded-xl bg-[#10B981] hover:bg-[#059669] text-[#0F172A] font-black text-sm shadow-lg flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-60"
            >
              <CheckCircle2 size={18} />
              {saving ? 'Salvando...' : 'Salvar e Concluir Rota'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}

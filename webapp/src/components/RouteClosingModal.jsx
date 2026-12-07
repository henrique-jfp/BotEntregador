import React, { useState, useEffect } from 'react';
import { DollarSign, TrendingDown, CheckCircle2, X } from 'lucide-react';

/**
 * Modal de fechamento financeiro exibido antes de salvar uma rota concluída
 * (Rota Rápida ou Sessão completa do Roteirizador com todas as subrotas finalizadas).
 * Faz 2 perguntas objetivas:
 *  1) Valor recebido na rota (R$)
 *  2) Custo da rota (R$)
 */
export default function RouteClosingModal({
  open,
  title = 'Finalizar Rota',
  subtitle = 'Antes de salvar no histórico, informe o resumo financeiro:',
  summary = null, // { delivered, failed, total, subroutesCount }
  saving = false,
  onConfirm,
  onCancel,
}) {
  const [revenue, setRevenue] = useState('');
  const [cost, setCost] = useState('');

  useEffect(() => {
    if (open) {
      setRevenue('');
      setCost('');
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

  const handleSubmit = (e) => {
    e.preventDefault();
    onConfirm({
      revenue: revNum,
      cost: costNum,
    });
  };

  return (
    <div className="fixed inset-0 z-[3000] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
      <div className="bg-white dark:bg-gray-900 w-full max-w-md rounded-2xl shadow-2xl border border-gray-200 dark:border-gray-700 overflow-hidden">
        {/* Header */}
        <div className="bg-gradient-to-r from-emerald-600 to-teal-600 p-5 text-white flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <CheckCircle2 size={22} />
              <h3 className="font-bold text-lg">{title}</h3>
            </div>
            <p className="text-xs text-emerald-100 mt-1">{subtitle}</p>
          </div>
          {onCancel && !saving && (
            <button
              type="button"
              onClick={onCancel}
              className="p-1 rounded-lg hover:bg-white/20 transition-colors"
              title="Fechar"
            >
              <X size={18} />
            </button>
          )}
        </div>

        {/* Resumo de entregas */}
        {summary && (
          <div className="grid grid-cols-3 gap-2 px-5 pt-4">
            <div className="bg-gray-50 dark:bg-gray-800 rounded-xl p-2.5 text-center border border-gray-100 dark:border-gray-700">
              <p className="text-[10px] uppercase font-bold text-gray-400">Total</p>
              <p className="text-base font-black text-gray-900 dark:text-white">{summary.total ?? 0}</p>
            </div>
            <div className="bg-emerald-50 dark:bg-emerald-900/20 rounded-xl p-2.5 text-center border border-emerald-100 dark:border-emerald-800/40">
              <p className="text-[10px] uppercase font-bold text-emerald-600 dark:text-emerald-400">Entregues</p>
              <p className="text-base font-black text-emerald-700 dark:text-emerald-300">{summary.delivered ?? 0}</p>
            </div>
            <div className="bg-red-50 dark:bg-red-900/20 rounded-xl p-2.5 text-center border border-red-100 dark:border-red-800/40">
              <p className="text-[10px] uppercase font-bold text-red-500">Falhas</p>
              <p className="text-base font-black text-red-600 dark:text-red-400">{summary.failed ?? 0}</p>
            </div>
          </div>
        )}

        {/* Formulário com as 2 perguntas */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label className="block text-sm font-bold text-gray-800 dark:text-gray-200 mb-1.5 flex items-center gap-1.5">
              <DollarSign size={16} className="text-emerald-600" />
              1. Qual o valor recebido na rota? (R$)
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 font-bold text-sm">R$</span>
              <input
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                value={revenue}
                onChange={(e) => setRevenue(e.target.value)}
                placeholder="0,00"
                autoFocus
                className="w-full pl-11 pr-4 py-3 rounded-xl border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-800 text-gray-900 dark:text-white font-bold text-base focus:ring-2 focus:ring-emerald-500 outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-bold text-gray-800 dark:text-gray-200 mb-1.5 flex items-center gap-1.5">
              <TrendingDown size={16} className="text-rose-500" />
              2. Qual o custo da rota? (R$)
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 font-bold text-sm">R$</span>
              <input
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                value={cost}
                onChange={(e) => setCost(e.target.value)}
                placeholder="0,00 (combustível, taxas, etc.)"
                className="w-full pl-11 pr-4 py-3 rounded-xl border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-800 text-gray-900 dark:text-white font-bold text-base focus:ring-2 focus:ring-rose-500 outline-none"
              />
            </div>
          </div>

          {/* Prévia do Lucro */}
          {(revenue !== '' || cost !== '') && (
            <div className={`rounded-xl p-3 flex items-center justify-between border ${
              profit >= 0
                ? 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800'
                : 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800'
            }`}>
              <span className="text-xs font-bold uppercase text-gray-600 dark:text-gray-300">Saldo líquido</span>
              <span className={`text-lg font-black ${profit >= 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-600 dark:text-red-400'}`}>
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
                className="flex-1 py-3 rounded-xl border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 font-bold text-sm hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
              >
                Voltar
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="flex-[2] py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-lg flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-60"
            >
              <CheckCircle2 size={18} />
              {saving ? 'Salvando...' : 'Salvar e Concluir Rota'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

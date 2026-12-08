import { useState } from 'react'
import { Download, Shield, Truck, Phone, KeyRound, User, Lock } from 'lucide-react'
import { usePwaInstall } from '../components/PwaControls'

export default function LoginPage({ onLogin }) {
  const [mode, setMode] = useState('deliverer') // 'deliverer' | 'admin'
  const [phone, setPhone] = useState('')
  const [pin, setPin] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const { canInstall, installApp } = usePwaInstall()

  const submit = async (event) => {
    event.preventDefault()
    setLoading(true)
    setError('')
    try {
      const endpoint = mode === 'deliverer' ? '/api/auth/deliverer-login' : '/api/auth/login'
      const payload =
        mode === 'deliverer'
          ? { phone: phone.trim(), pin: pin.trim() }
          : { username: username.trim(), password }

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.detail || 'Não foi possível entrar')
      onLogin(data)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-[#0F172A] via-[#1E293B] to-[#0F172A] px-4 py-8">
      <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#1E293B] p-7 shadow-2xl border border-slate-200 dark:border-[#334155]">
        {/* Logo + Título */}
        <div className="flex flex-col items-center text-center mb-6">
          <img
            src="/despachai-192.png"
            alt="Despachaí"
            className="w-20 h-20 rounded-2xl shadow-lg shadow-emerald-500/20 mb-3 border-2 border-[#10B981]/50 object-cover"
          />
          <h1 className="text-2xl font-black text-slate-900 dark:text-[#F8FAFC] tracking-tight">Despachaí</h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-[#94A3B8]">
            Inteligência logística e roteirização em tempo real
          </p>
        </div>

        {/* Seletor de Perfil */}
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-100 dark:bg-[#0F172A] mb-5 border border-slate-200/70 dark:border-[#334155]">
          <button
            type="button"
            onClick={() => { setMode('deliverer'); setError('') }}
            className={`flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-bold transition ${
              mode === 'deliverer'
                ? 'bg-white dark:bg-[#1E293B] text-emerald-600 dark:text-[#10B981] shadow-sm'
                : 'text-slate-500 dark:text-[#94A3B8] hover:text-slate-700 dark:hover:text-white'
            }`}
          >
            <Truck size={15} />
            Entregador
          </button>
          <button
            type="button"
            onClick={() => { setMode('admin'); setError('') }}
            className={`flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-bold transition ${
              mode === 'admin'
                ? 'bg-white dark:bg-[#1E293B] text-emerald-600 dark:text-[#10B981] shadow-sm'
                : 'text-slate-500 dark:text-[#94A3B8] hover:text-slate-700 dark:hover:text-white'
            }`}
          >
            <Shield size={15} />
            Administrador
          </button>
        </div>

        <form onSubmit={submit} className="space-y-3">
          {mode === 'deliverer' ? (
            <>
              <div>
                <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
                  Telefone (WhatsApp com DDD)
                </label>
                <div className="relative">
                  <Phone size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    className="input-premium !pl-10"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    required
                    placeholder="Ex: 21999999999"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
                  PIN de acesso
                </label>
                <div className="relative">
                  <KeyRound size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    className="input-premium !pl-10 tracking-widest"
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    required
                    placeholder="••••"
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                  />
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
                  Usuário
                </label>
                <div className="relative">
                  <User size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    className="input-premium !pl-10"
                    autoComplete="username"
                    required
                    placeholder="Usuário admin"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
                  Senha
                </label>
                <div className="relative">
                  <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    className="input-premium !pl-10"
                    type="password"
                    autoComplete="current-password"
                    required
                    placeholder="Senha"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
              </div>
            </>
          )}

          {error && (
            <p className="rounded-xl bg-red-50 dark:bg-red-900/20 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400">
              {error}
            </p>
          )}

          <button className="btn-primary w-full mt-2" disabled={loading}>
            {loading ? 'Entrando...' : 'Entrar'}
          </button>
        </form>

        {canInstall && (
          <button
            type="button"
            onClick={installApp}
            className="mt-4 w-full flex items-center justify-center gap-2 rounded-xl border border-emerald-300 dark:border-[#10B981]/40 bg-emerald-50 dark:bg-[#10B981]/10 py-2.5 text-xs font-bold text-emerald-700 dark:text-[#10B981] hover:bg-emerald-100 dark:hover:bg-[#10B981]/20 transition"
          >
            <Download size={15} />
            Instalar Despachaí no dispositivo
          </button>
        )}
      </div>
    </div>
  )
}

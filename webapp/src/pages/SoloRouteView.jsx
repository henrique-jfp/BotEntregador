import React, { useEffect, useRef, useState } from 'react'
import {
  Bike,
  Car,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  Crosshair,
  ExternalLink,
  Flag,
  Map as MapIcon,
  MapPin,
  Mic,
  MicOff,
  Navigation,
  Play,
  Plus,
  RotateCcw,
  Route as RouteIcon,
  Sparkles,
  Timer,
  Trash2,
  XCircle,
} from 'lucide-react'
import { fetchSafe } from '../api_client'
import AddressAutocompleteInput from '../components/AddressAutocompleteInput'
import SoloRouteMap from '../components/SoloRouteMap'
import RouteClosingModal from '../components/RouteClosingModal'

const FAILURE_REASONS = [
  'Cliente Ausente',
  'Endereço Não Encontrado',
  'Recusado pelo Cliente',
  'Estabelecimento Fechado',
  'Área de Risco',
  'Outro',
]

function getSpeechRecognition() {
  if (typeof window === 'undefined') return null
  return window.SpeechRecognition || window.webkitSpeechRecognition || null
}

function openInWaze(lat, lng) {
  const url = `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`
  window.open(url, '_blank', 'noopener,noreferrer')
}

function openInGoogleMaps(lat, lng, vehicle) {
  const mode = vehicle === 'bike' ? 'bicycling' : 'driving'
  const url = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=${mode}`
  window.open(url, '_blank', 'noopener,noreferrer')
}

export default function SoloRouteView({ onGoToHistory }) {
  // Estado da rota ativa em execução
  const [activeRoute, setActiveRoute] = useState(null)
  const [loadingInitial, setLoadingInitial] = useState(true)
  const [creatingNew, setCreatingNew] = useState(false)

  // Formulário de criação (Zeo / Circuit)
  const [routeName, setRouteName] = useState('')
  const [vehicle, setVehicle] = useState('bike') // 'bike' | 'car'
  const [startAddress, setStartAddress] = useState('')
  const [startCoords, setStartCoords] = useState(null) // { lat, lng }
  const [stopInput, setStopInput] = useState('')
  const [stopsList, setStopsList] = useState([])
  const [showBulkPaste, setShowBulkPaste] = useState(false)
  const [bulkText, setBulkText] = useState('')
  const [endMode, setEndMode] = useState('open') // 'open' | 'return' | 'custom'
  const [endAddress, setEndAddress] = useState('')
  const [endCoords, setEndCoords] = useState(null) // { lat, lng }

  // Estados de UX
  const [optimizing, setOptimizing] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [warningMsg, setWarningMsg] = useState('')
  const [gpsLoading, setGpsLoading] = useState(false)
  const [listeningField, setListeningField] = useState(null) // 'start' | 'stop' | 'end' | null
  const [failureModalStop, setFailureModalStop] = useState(null)
  const [customFailureReason, setCustomFailureReason] = useState('')
  const [markingStop, setMarkingStop] = useState(null)
  const [finishNameInput, setFinishNameInput] = useState('')
  const [finishing, setFinishing] = useState(false)
  const [showClosingModal, setShowClosingModal] = useState(false)
  const [startingRoute, setStartingRoute] = useState(false)
  const [cancelingRoute, setCancelingRoute] = useState(false)
  const [showMap, setShowMap] = useState(true)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)

  const recognitionRef = useRef(null)
  const speechSupported = Boolean(getSpeechRecognition())

  // Cronômetro ao vivo após clicar em "Iniciar Rota"
  useEffect(() => {
    if (!activeRoute?.started_at) {
      setElapsedSeconds(0)
      return
    }
    const startMs = new Date(activeRoute.started_at).getTime()
    if (Number.isNaN(startMs)) return

    const computeElapsed = () => {
      const endMs = activeRoute.completed_at ? new Date(activeRoute.completed_at).getTime() : Date.now()
      return Math.max(0, Math.floor((endMs - startMs) / 1000))
    }

    setElapsedSeconds(computeElapsed())
    if (activeRoute.completed_at) return

    const id = setInterval(() => setElapsedSeconds(computeElapsed()), 1000)
    return () => clearInterval(id)
  }, [activeRoute?.started_at, activeRoute?.completed_at])

  const formatTimer = (secs) => {
    const h = Math.floor(secs / 3600)
    const m = Math.floor((secs % 3600) / 60)
    const s = secs % 60
    const pad = (n) => String(n).padStart(2, '0')
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
  }

  // Carrega rota ativa ao abrir a aba (retoma de onde parou)
  useEffect(() => {
    let mounted = true
    fetchSafe('/solo-routes/active')
      .then(({ ok, json }) => {
        if (!mounted) return
        if (ok && json?.active && json?.route) {
          setActiveRoute(json.route)
          setFinishNameInput(json.route.name || '')
          setCreatingNew(false)
        } else {
          setCreatingNew(true)
        }
      })
      .finally(() => {
        if (mounted) setLoadingInitial(false)
      })
    return () => {
      mounted = false
      if (recognitionRef.current) {
        try { recognitionRef.current.stop() } catch {}
      }
    }
  }, [])

  // Reconhecimento de voz (Web Speech API - pt-BR)
  const toggleVoiceInput = (field) => {
    const SpeechRec = getSpeechRecognition()
    if (!SpeechRec) {
      setErrorMsg('Reconhecimento de voz não suportado neste navegador. Use o Google Chrome.')
      return
    }

    if (listeningField === field && recognitionRef.current) {
      recognitionRef.current.stop()
      setListeningField(null)
      return
    }

    if (recognitionRef.current) {
      try { recognitionRef.current.stop() } catch {}
    }

    const rec = new SpeechRec()
    rec.lang = 'pt-BR'
    rec.interimResults = false
    rec.maxAlternatives = 1

    rec.onstart = () => {
      setErrorMsg('')
      setListeningField(field)
    }

    rec.onresult = (event) => {
      const transcript = (event.results?.[0]?.[0]?.transcript || '').trim()
      if (!transcript) return
      if (field === 'start') {
        setStartAddress(transcript)
        setStartCoords(null)
      } else if (field === 'end') {
        setEndAddress(transcript)
        setEndCoords(null)
      } else if (field === 'stop') {
        // Preenche o campo de texto para abrir as sugestões do autocomplete (não adiciona direto)
        setStopInput(transcript)
      }
    }

    rec.onerror = (event) => {
      if (event.error !== 'no-speech' && event.error !== 'aborted') {
        setErrorMsg(`Erro no microfone (${event.error}). Verifique a permissão de áudio no Chrome.`)
      }
      setListeningField(null)
    }

    rec.onend = () => {
      setListeningField(null)
    }

    recognitionRef.current = rec
    rec.start()
  }

  // Usar GPS atual como ponto de partida
  const handleUseMyGps = () => {
    if (!navigator.geolocation) {
      setErrorMsg('GPS não disponível neste dispositivo.')
      return
    }
    setGpsLoading(true)
    setErrorMsg('')
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords
        setStartCoords({ lat: latitude, lng: longitude })
        setStartAddress(`Minha localização GPS (${latitude.toFixed(5)}, ${longitude.toFixed(5)})`)
        setGpsLoading(false)
      },
      (err) => {
        setErrorMsg(`Não foi possível obter o GPS: ${err.message}`)
        setGpsLoading(false)
      },
      { enableHighAccuracy: true, timeout: 10000 }
    )
  }

  const addStop = () => {
    const clean = stopInput.trim()
    if (!clean) return
    setStopsList((prev) => [...prev, { address: clean, lat: null, lng: null }])
    setStopInput('')
  }

  const addStopFromSuggestion = (item) => {
    if (!item?.address) return
    setStopsList((prev) => [
      ...prev,
      {
        address: item.address,
        lat: item.lat,
        lng: item.lng,
        bairro: item.bairro || '',
        cep: item.cep || '',
      },
    ])
    setStopInput('')
  }

  const addBulkStops = () => {
    const lines = bulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((address) => ({ address, lat: null, lng: null }))
    if (lines.length > 0) {
      setStopsList((prev) => [...prev, ...lines])
      setBulkText('')
      setShowBulkPaste(false)
    }
  }

  const removeStop = (idx) => {
    setStopsList((prev) => prev.filter((_, i) => i !== idx))
  }

  const handleOptimize = async (e) => {
    e.preventDefault()
    setErrorMsg('')
    setWarningMsg('')

    // Se o usuário digitou um endereço no campo mas esqueceu de clicar em "+", inclui automaticamente
    const finalStops = [...stopsList]
    if (stopInput.trim()) {
      finalStops.push({ address: stopInput.trim(), lat: null, lng: null })
      setStopInput('')
      setStopsList(finalStops)
    }

    if (!startAddress.trim() && !startCoords) {
      setErrorMsg('Informe o endereço de início ou clique em "Meu GPS".')
      return
    }
    if (finalStops.length === 0) {
      setErrorMsg('Adicione pelo menos 1 endereço de parada para otimizar.')
      return
    }
    if (endMode === 'custom' && !endAddress.trim()) {
      setErrorMsg('Informe o endereço final ou escolha outra opção de término.')
      return
    }

    setOptimizing(true)
    try {
      const { ok, json, error } = await fetchSafe('/solo-routes/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: routeName.trim() || null,
          vehicle,
          start_address: startAddress.trim(),
          start_lat: startCoords?.lat ?? null,
          start_lng: startCoords?.lng ?? null,
          stops: finalStops,
          return_to_start: endMode === 'return',
          end_address: endMode === 'custom' ? endAddress.trim() : null,
          end_lat: endMode === 'custom' ? (endCoords?.lat ?? null) : null,
          end_lng: endMode === 'custom' ? (endCoords?.lng ?? null) : null,
        }),
      })

      if (!ok || !json?.route) {
        throw new Error(json?.detail || error || 'Não foi possível otimizar a rota')
      }

      if (json.route.failed_addresses && json.route.failed_addresses.length > 0) {
        setWarningMsg(
          `Atenção: ${json.route.failed_addresses.length} endereço(s) não foram encontrados: ${json.route.failed_addresses.join('; ')}`
        )
      }

      setActiveRoute(json.route)
      setFinishNameInput(json.route.name || '')
      setCreatingNew(false)
    } catch (err) {
      setErrorMsg(err.message)
    } finally {
      setOptimizing(false)
    }
  }

  const handleMarkStop = async (stopIndex, status, failureReason = null) => {
    if (!activeRoute) return
    setMarkingStop(stopIndex)
    setErrorMsg('')
    try {
      const { ok, json, error } = await fetchSafe(
        `/solo-routes/${activeRoute.id}/stops/${stopIndex}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status, failure_reason: failureReason }),
        }
      )
      if (!ok || !json?.route) {
        throw new Error(json?.detail || error || 'Erro ao atualizar parada')
      }
      setActiveRoute(json.route)
      setFailureModalStop(null)
      setCustomFailureReason('')
      // Quando o último pacote da rota rápida é finalizado, abre o modal financeiro (valor recebido + custo)
      if (json.route.all_stops_done && json.route.status !== 'completed') {
        setShowClosingModal(true)
      }
    } catch (err) {
      setErrorMsg(err.message)
    } finally {
      setMarkingStop(null)
    }
  }

  const handleFinishAndSave = async ({ revenue = 0, cost = 0 } = {}) => {
    if (!activeRoute) return
    setFinishing(true)
    try {
      const { ok, json, error } = await fetchSafe(`/solo-routes/${activeRoute.id}/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: finishNameInput.trim() || activeRoute.name,
          revenue_value: revenue,
          cost_value: cost,
        }),
      })
      if (!ok) throw new Error(json?.detail || error || 'Erro ao finalizar rota')
      setActiveRoute(json.route)
      setShowClosingModal(false)
      if (onGoToHistory) {
        onGoToHistory()
      }
    } catch (err) {
      setErrorMsg(err.message)
    } finally {
      setFinishing(false)
    }
  }

  const handleStartRoute = async () => {
    if (!activeRoute) return
    setStartingRoute(true)
    setErrorMsg('')
    try {
      const { ok, json, error } = await fetchSafe(`/solo-routes/${activeRoute.id}/start`, {
        method: 'POST',
      })
      if (!ok || !json?.route) throw new Error(json?.detail || error || 'Erro ao iniciar rota')
      setActiveRoute(json.route)
    } catch (err) {
      setErrorMsg(err.message)
    } finally {
      setStartingRoute(false)
    }
  }

  const handleCancelRoute = async () => {
    if (!activeRoute) return
    const confirmed = window.confirm(
      'Tem certeza que deseja cancelar e excluir esta rota? Ela será removida permanentemente.'
    )
    if (!confirmed) return
    setCancelingRoute(true)
    setErrorMsg('')
    try {
      const { ok, json, error } = await fetchSafe(`/solo-routes/${activeRoute.id}`, {
        method: 'DELETE',
      })
      if (!ok) throw new Error(json?.detail || error || 'Erro ao cancelar rota')
      setActiveRoute(null)
      setCreatingNew(true)
      setStopsList([])
      setRouteName('')
    } catch (err) {
      setErrorMsg(err.message)
    } finally {
      setCancelingRoute(false)
    }
  }

  const startFreshRoute = () => {
    setCreatingNew(true)
    setRouteName('')
    setStopsList([])
    setStopInput('')
    setWarningMsg('')
    setErrorMsg('')
  }

  if (loadingInitial) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="text-center space-y-2">
          <div className="w-10 h-10 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm text-gray-500 dark:text-gray-400">Carregando Rota Rápida...</p>
        </div>
      </div>
    )
  }

  // ==================== TELA DE CRIAÇÃO ====================
  if (creatingNew || !activeRoute) {
    return (
      <div className="max-w-2xl mx-auto space-y-5 pb-20 animate-fade-in">
        {/* Header */}
        <div className="card-premium p-5 bg-gradient-to-br from-indigo-600 to-purple-700 text-white border-0">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-black flex items-center gap-2">
                <RouteIcon size={22} /> Rota Rápida (Solo)
              </h2>
              <p className="text-xs text-white/80 mt-1">
                Fale ou digite os endereços — o app monta a rota mais rápida e curta para bike ou carro.
              </p>
            </div>
            {activeRoute && activeRoute.status === 'active' && (
              <button
                type="button"
                onClick={() => setCreatingNew(false)}
                className="px-3 py-1.5 rounded-xl bg-white/20 hover:bg-white/30 text-xs font-bold whitespace-nowrap"
              >
                Voltar à rota ativa
              </button>
            )}
          </div>
        </div>

        <form onSubmit={handleOptimize} className="space-y-4">
          {/* 1. Veículo */}
          <div className="card-premium p-4 space-y-3">
            <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              1. Qual veículo você vai usar?
            </label>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setVehicle('bike')}
                className={`p-4 rounded-2xl border-2 flex flex-col items-center gap-1.5 transition ${
                  vehicle === 'bike'
                    ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 shadow-md'
                    : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400'
                }`}
              >
                <Bike size={28} />
                <span className="font-bold text-sm">Bicicleta</span>
                <span className="text-[11px] opacity-75">Ciclovias e vias de bike</span>
              </button>
              <button
                type="button"
                onClick={() => setVehicle('car')}
                className={`p-4 rounded-2xl border-2 flex flex-col items-center gap-1.5 transition ${
                  vehicle === 'car'
                    ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 shadow-md'
                    : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400'
                }`}
              >
                <Car size={28} />
                <span className="font-bold text-sm">Carro</span>
                <span className="text-[11px] opacity-75">Mão de rua e menor tempo</span>
              </button>
            </div>
          </div>

          {/* 2. Nome da Rota (opcional) */}
          <div className="card-premium p-4 space-y-2">
            <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
              Nome da rota (opcional — para o Histórico)
            </label>
            <input
              type="text"
              className="input-premium"
              placeholder="Ex: Entregas Copacabana Manhã"
              value={routeName}
              onChange={(e) => setRouteName(e.target.value)}
            />
          </div>

          {/* 3. Endereço de Início */}
          <div className="card-premium p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                <MapPin size={14} className="text-emerald-500" /> 2. Onde começa a rota?
              </label>
              <button
                type="button"
                onClick={handleUseMyGps}
                disabled={gpsLoading}
                className="inline-flex items-center gap-1 text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                <Crosshair size={14} className={gpsLoading ? 'animate-spin' : ''} />
                {gpsLoading ? 'Localizando...' : 'Usar meu GPS'}
              </button>
            </div>
            <div className="flex gap-2">
              <AddressAutocompleteInput
                placeholder="Ex: Rua Barata Ribeiro 200, Copacabana"
                value={startAddress}
                biasCoords={startCoords}
                onChange={(val) => {
                  setStartAddress(val)
                  setStartCoords(null)
                }}
                onSelectSuggestion={(item) => {
                  setStartAddress(item.address)
                  setStartCoords({ lat: item.lat, lng: item.lng })
                }}
              />
              {speechSupported && (
                <button
                  type="button"
                  onClick={() => toggleVoiceInput('start')}
                  title="Falar endereço de início"
                  className={`px-3.5 rounded-xl flex items-center justify-center transition ${
                    listeningField === 'start'
                      ? 'bg-red-600 text-white animate-pulse'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200 hover:bg-indigo-100'
                  }`}
                >
                  {listeningField === 'start' ? <MicOff size={18} /> : <Mic size={18} />}
                </button>
              )}
            </div>
          </div>

          {/* 4. Paradas da Rota */}
          <div className="card-premium p-4 space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                3. Endereços das paradas ({stopsList.length})
              </label>
              <button
                type="button"
                onClick={() => setShowBulkPaste((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                <ClipboardPaste size={14} />
                {showBulkPaste ? 'Fechar lista' : 'Colar vários'}
              </button>
            </div>

            {showBulkPaste && (
              <div className="space-y-2 p-3 rounded-xl bg-gray-50 dark:bg-gray-800/60">
                <textarea
                  rows={4}
                  className="input-premium text-sm"
                  placeholder={'Cole 1 endereço por linha:\nRua Visconde de Pirajá 300, Ipanema\nAv Nossa Senhora de Copacabana 500'}
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                />
                <button
                  type="button"
                  onClick={addBulkStops}
                  className="btn-primary text-xs py-2 px-4"
                >
                  Adicionar todos à lista
                </button>
              </div>
            )}

            <div className="flex gap-2">
              <AddressAutocompleteInput
                placeholder="Digite ou fale um endereço e escolha na lista"
                value={stopInput}
                biasCoords={startCoords}
                onChange={setStopInput}
                onSelectSuggestion={addStopFromSuggestion}
                onEnterPress={addStop}
              />
              {speechSupported && (
                <button
                  type="button"
                  onClick={() => toggleVoiceInput('stop')}
                  title="Falar endereço da parada"
                  className={`px-3.5 rounded-xl flex items-center justify-center transition ${
                    listeningField === 'stop'
                      ? 'bg-red-600 text-white animate-pulse'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200 hover:bg-indigo-100'
                  }`}
                >
                  {listeningField === 'stop' ? <MicOff size={18} /> : <Mic size={18} />}
                </button>
              )}
              <button
                type="button"
                onClick={addStop}
                className="px-4 rounded-xl bg-indigo-600 text-white font-bold hover:bg-indigo-700 flex items-center justify-center"
              >
                <Plus size={18} />
              </button>
            </div>

            {listeningField === 'stop' && (
              <p className="text-xs font-semibold text-red-600 animate-pulse">
                🎤 Ouvindo... fale o endereço completo (rua, número e bairro).
              </p>
            )}

            {stopsList.length > 0 && (
              <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                {stopsList.map((item, idx) => {
                  const addrText = typeof item === 'string' ? item : item.address
                  const hasCoords = typeof item === 'object' && item.lat != null
                  return (
                    <div
                      key={`${addrText}-${idx}`}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-gray-50 dark:bg-gray-800/80 text-sm"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-6 h-6 rounded-full bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 text-xs font-bold flex items-center justify-center flex-shrink-0">
                          {idx + 1}
                        </span>
                        <span className="truncate text-gray-800 dark:text-gray-200">{addrText}</span>
                        {hasCoords && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 flex-shrink-0">
                            GPS ✓
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeStop(idx)}
                        className="text-gray-400 hover:text-red-500 p-1"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* 5. Onde finalizar */}
          <div className="card-premium p-4 space-y-3">
            <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
              <Flag size={14} className="text-purple-500" /> 4. Onde quer finalizar a rota?
            </label>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'open', label: 'Mais curto (livre)' },
                { id: 'return', label: 'Voltar ao início' },
                { id: 'custom', label: 'Outro endereço' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setEndMode(opt.id)}
                  className={`py-2 px-2 rounded-xl text-xs font-bold border transition ${
                    endMode === opt.id
                      ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300'
                      : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {endMode === 'custom' && (
              <div className="flex gap-2">
                <AddressAutocompleteInput
                  placeholder="Endereço final (ex: Casa ou Depósito)"
                  value={endAddress}
                  biasCoords={startCoords}
                  onChange={(val) => {
                    setEndAddress(val)
                    setEndCoords(null)
                  }}
                  onSelectSuggestion={(item) => {
                    setEndAddress(item.address)
                    setEndCoords({ lat: item.lat, lng: item.lng })
                  }}
                />
                {speechSupported && (
                  <button
                    type="button"
                    onClick={() => toggleVoiceInput('end')}
                    title="Falar endereço final"
                    className={`px-3.5 rounded-xl flex items-center justify-center transition ${
                      listeningField === 'end'
                        ? 'bg-red-600 text-white animate-pulse'
                        : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-200 hover:bg-indigo-100'
                    }`}
                  >
                    {listeningField === 'end' ? <MicOff size={18} /> : <Mic size={18} />}
                  </button>
                )}
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 text-sm font-medium">
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={optimizing}
            className="w-full py-4 rounded-2xl bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white font-black text-base shadow-xl flex items-center justify-center gap-2 disabled:opacity-60 transition"
          >
            <Sparkles size={20} className={optimizing ? 'animate-spin' : ''} />
            {optimizing ? 'Calculando rota mais rápida...' : 'Otimizar Rota Agora'}
          </button>
        </form>
      </div>
    )
  }

  // ==================== MODO EXECUÇÃO (ZEO / CIRCUIT) ====================
  const stops = activeRoute.stops || []
  const doneCount = (activeRoute.delivered_count || 0) + (activeRoute.failed_count || 0)
  const totalStops = stops.length
  const progressPct = totalStops > 0 ? Math.round((doneCount / totalStops) * 100) : 0
  const nextStop = stops.find((s) => s.status === 'pending') || null
  const isFinished = !nextStop && totalStops > 0
  const isStarted = Boolean(activeRoute.started_at)

  return (
    <div className="max-w-2xl mx-auto space-y-4 pb-24 animate-fade-in">
      {/* Cabeçalho da Rota em Execução */}
      <div className="card-premium p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300">
                {activeRoute.vehicle === 'bike' ? <Bike size={13} /> : <Car size={13} />}
                {activeRoute.vehicle === 'bike' ? 'Bicicleta' : 'Carro'}
              </span>
              <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">
                {activeRoute.total_distance_km} km • ~{Math.round(activeRoute.total_duration_min)} min
              </span>
              {isStarted && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-black bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 font-mono">
                  <Timer size={13} /> {formatTimer(elapsedSeconds)}
                </span>
              )}
            </div>
            <h2 className="text-lg font-black text-gray-900 dark:text-white truncate mt-1">
              {activeRoute.name}
            </h2>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            <button
              type="button"
              onClick={() => setShowMap((v) => !v)}
              title={showMap ? 'Ocultar mapa' : 'Mostrar mapa'}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1 transition ${
                showMap
                  ? 'bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300'
                  : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'
              }`}
            >
              <MapIcon size={14} /> Mapa
            </button>
            <button
              type="button"
              onClick={handleCancelRoute}
              disabled={cancelingRoute}
              title="Cancelar e excluir rota"
              className="px-2.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 text-rose-600 dark:text-rose-400 text-xs font-bold flex items-center gap-1"
            >
              <Trash2 size={14} /> Cancelar
            </button>
          </div>
        </div>

        {/* Botão Iniciar Rota (antes de começar a contar o tempo) */}
        {!isStarted && !isFinished && (
          <button
            type="button"
            disabled={startingRoute}
            onClick={handleStartRoute}
            className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white font-black text-base shadow-lg flex items-center justify-center gap-2 transition active:scale-95 disabled:opacity-60"
          >
            <Play size={20} className="fill-current" />
            {startingRoute ? 'Iniciando...' : 'Iniciar Rota Agora (Começar Cronômetro)'}
          </button>
        )}

        {/* Barra de progresso */}
        <div>
          <div className="flex justify-between text-xs font-semibold mb-1">
            <span className="text-gray-600 dark:text-gray-300">
              Progresso: {doneCount}/{totalStops} ({progressPct}%)
            </span>
            <span className="text-emerald-600 dark:text-emerald-400">
              ✅ {activeRoute.delivered_count || 0} • ❌ {activeRoute.failed_count || 0}
            </span>
          </div>
          <div className="h-2.5 w-full rounded-full bg-gray-200 dark:bg-gray-800 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-indigo-500 to-emerald-500 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Mapa Interativo com todos os pontos e trajeto */}
      {showMap && (
        <div className="card-premium p-2">
          <SoloRouteMap route={activeRoute} nextStopIndex={nextStop?.index ?? null} />
        </div>
      )}

      {warningMsg && (
        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300 text-xs font-medium">
          {warningMsg}
        </div>
      )}

      {errorMsg && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 text-xs font-medium">
          {errorMsg}
        </div>
      )}

      {/* Card em Destaque: Próxima Parada OU Rota Concluída */}
      {nextStop ? (
        <div className="rounded-3xl p-5 bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white shadow-2xl border border-indigo-500/30 space-y-4">
          <div className="flex items-center justify-between">
            <span className="px-3 py-1 rounded-full bg-indigo-500/30 border border-indigo-400/40 text-xs font-black uppercase tracking-wider">
              Parada #{nextStop.index} de {totalStops}
            </span>
            <span className="text-xs text-indigo-200 flex items-center gap-1">
              <Clock size={13} /> Próxima da fila
            </span>
          </div>

          <div>
            <p className="text-xl font-black leading-snug">{nextStop.address}</p>
          </div>

          {/* Botões de Navegação */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => openInWaze(nextStop.lat, nextStop.lng)}
              className="py-3.5 px-4 rounded-2xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-black text-sm flex items-center justify-center gap-2 shadow-lg transition active:scale-95"
            >
              <Navigation size={18} /> Ir no Waze
            </button>
            <button
              type="button"
              onClick={() => openInGoogleMaps(nextStop.lat, nextStop.lng, activeRoute.vehicle)}
              className="py-3.5 px-4 rounded-2xl bg-white/15 hover:bg-white/25 text-white font-bold text-sm flex items-center justify-center gap-2 transition active:scale-95"
            >
              <ExternalLink size={16} /> Google Maps
            </button>
          </div>

          {/* Botões de Baixa (avança automaticamente para a próxima) */}
          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={markingStop === nextStop.index}
              onClick={() => handleMarkStop(nextStop.index, 'delivered')}
              className="py-3.5 px-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm flex items-center justify-center gap-2 shadow-lg disabled:opacity-60 transition active:scale-95"
            >
              <CheckCircle2 size={18} /> Sucesso
            </button>
            <button
              type="button"
              disabled={markingStop === nextStop.index}
              onClick={() => setFailureModalStop(nextStop)}
              className="py-3.5 px-4 rounded-2xl bg-rose-500/90 hover:bg-rose-500 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg disabled:opacity-60 transition active:scale-95"
            >
              <XCircle size={18} /> Insucesso
            </button>
          </div>
        </div>
      ) : isFinished ? (
        <div className="card-premium p-6 text-center space-y-4 border-2 border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/20">
          <div className="text-4xl">🎉</div>
          <div>
            <h3 className="text-xl font-black text-gray-900 dark:text-white">Rota Concluída!</h3>
            <p className="text-sm text-gray-600 dark:text-gray-300 mt-1">
              {activeRoute.delivered_count} sucesso(s) • {activeRoute.failed_count} insucesso(s) • {activeRoute.total_distance_km} km
            </p>
          </div>
          {activeRoute.end_address && (
            <button
              type="button"
              onClick={() => openInWaze(activeRoute.end_lat, activeRoute.end_lng)}
              className="w-full py-3 rounded-xl bg-sky-500 hover:bg-sky-600 text-white font-bold text-sm flex items-center justify-center gap-2"
            >
              <Flag size={16} /> Navegar no Waze até o destino final
            </button>
          )}
          <div className="text-left space-y-1.5">
            <label className="text-xs font-bold text-gray-500 dark:text-gray-400">
              Nome para guardar no Histórico:
            </label>
            <input
              type="text"
              className="input-premium"
              value={finishNameInput}
              onChange={(e) => setFinishNameInput(e.target.value)}
              placeholder="Ex: Rota Centro 07/12"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={startFreshRoute}
              className="py-3 rounded-xl bg-gray-200 dark:bg-gray-800 text-gray-800 dark:text-gray-200 font-bold text-sm"
            >
              Nova Rota
            </button>
            <button
              type="button"
              disabled={finishing}
              onClick={handleFinishAndSave}
              className="py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm"
            >
              {finishing ? 'Salvando...' : 'Ver no Histórico'}
            </button>
          </div>
        </div>
      ) : null}

      {/* Lista Ordenada 1, 2, 3, 4... */}
      <div className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            Ordem Otimizada da Rota
          </h3>
          {activeRoute.status === 'active' && (
            <button
              type="button"
              onClick={() => setShowClosingModal(true)}
              className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              Finalizar e salvar no Histórico
            </button>
          )}
        </div>

        {/* Ponto de Partida */}
        <div className="px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2.5 text-xs">
          <MapPin size={15} className="text-emerald-600 flex-shrink-0" />
          <span className="font-bold text-emerald-800 dark:text-emerald-300">INÍCIO:</span>
          <span className="truncate text-emerald-900 dark:text-emerald-200">{activeRoute.start_address}</span>
        </div>

        {/* Paradas */}
        {stops.map((stop) => {
          const isCurrent = nextStop && nextStop.index === stop.index
          const isDelivered = stop.status === 'delivered'
          const isFailed = stop.status === 'failed'

          return (
            <div
              key={stop.index}
              className={`p-3.5 rounded-2xl border transition ${
                isCurrent
                  ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40 shadow-md'
                  : isDelivered
                  ? 'border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20 opacity-80'
                  : isFailed
                  ? 'border-rose-200 dark:border-rose-900/50 bg-rose-50/40 dark:bg-rose-950/20 opacity-85'
                  : 'border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900'
              }`}
            >
              <div className="flex items-start gap-3">
                <div
                  className={`w-8 h-8 rounded-full font-black text-sm flex items-center justify-center flex-shrink-0 ${
                    isDelivered
                      ? 'bg-emerald-500 text-white'
                      : isFailed
                      ? 'bg-rose-500 text-white'
                      : isCurrent
                      ? 'bg-indigo-600 text-white ring-4 ring-indigo-500/20'
                      : 'bg-gray-200 dark:bg-gray-800 text-gray-700 dark:text-gray-300'
                  }`}
                >
                  {stop.index}
                </div>

                <div className="flex-1 min-w-0">
                  <p className={`text-sm font-bold ${isDelivered ? 'line-through text-gray-500' : 'text-gray-900 dark:text-white'}`}>
                    {stop.address}
                  </p>
                  {isFailed && stop.failure_reason && (
                    <p className="text-xs text-rose-600 dark:text-rose-400 font-semibold mt-0.5">
                      Motivo: {stop.failure_reason}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <button
                      type="button"
                      onClick={() => openInWaze(stop.lat, stop.lng)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-100 dark:bg-sky-900/40 text-sky-700 dark:text-sky-300 text-xs font-bold hover:bg-sky-200"
                    >
                      <Navigation size={12} /> Waze
                    </button>

                    {stop.status === 'pending' ? (
                      <>
                        <button
                          type="button"
                          disabled={markingStop === stop.index}
                          onClick={() => handleMarkStop(stop.index, 'delivered')}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 text-xs font-bold hover:bg-emerald-200"
                        >
                          <CheckCircle2 size={12} /> Sucesso
                        </button>
                        <button
                          type="button"
                          disabled={markingStop === stop.index}
                          onClick={() => setFailureModalStop(stop)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 text-xs font-bold hover:bg-rose-200"
                        >
                          <XCircle size={12} /> Insucesso
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleMarkStop(stop.index, 'pending')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 text-xs font-semibold hover:bg-gray-200"
                      >
                        <RotateCcw size={12} /> Desfazer
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )
        })}

        {/* Ponto Final (se configurado) */}
        {activeRoute.end_address && (
          <div className="px-3.5 py-2.5 rounded-xl bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-900 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Flag size={15} className="text-purple-600 flex-shrink-0" />
              <span className="font-bold text-purple-800 dark:text-purple-300">FIM:</span>
              <span className="truncate text-purple-900 dark:text-purple-200">{activeRoute.end_address}</span>
            </div>
            <button
              type="button"
              onClick={() => openInWaze(activeRoute.end_lat, activeRoute.end_lng)}
              className="px-2 py-1 rounded-lg bg-sky-100 dark:bg-sky-900/40 text-sky-700 dark:text-sky-300 font-bold flex-shrink-0"
            >
              Waze
            </button>
          </div>
        )}
      </div>

      {/* Modal de Fechamento Financeiro (Valor Recebido + Custo) */}
      <RouteClosingModal
        open={showClosingModal}
        title="Finalizar Rota Rápida"
        subtitle={`"${finishNameInput.trim() || activeRoute?.name || 'Rota Rápida'}" — informe os valores antes de salvar:`}
        summary={{
          total: activeRoute?.total_stops || 0,
          delivered: activeRoute?.delivered_count || 0,
          failed: activeRoute?.failed_count || 0,
        }}
        saving={finishing}
        onCancel={() => setShowClosingModal(false)}
        onConfirm={handleFinishAndSave}
      />

      {/* Modal de Motivo de Insucesso */}
      {failureModalStop && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white dark:bg-gray-900 rounded-3xl p-5 w-full max-w-sm shadow-2xl space-y-3">
            <h3 className="text-base font-black text-gray-900 dark:text-white">
              Motivo do insucesso — Parada #{failureModalStop.index}
            </h3>
            <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{failureModalStop.address}</p>
            <div className="grid grid-cols-1 gap-2">
              {FAILURE_REASONS.map((reason) => (
                <button
                  key={reason}
                  type="button"
                  onClick={() => handleMarkStop(failureModalStop.index, 'failed', reason)}
                  className="w-full text-left px-3.5 py-2.5 rounded-xl bg-gray-100 dark:bg-gray-800 hover:bg-rose-100 dark:hover:bg-rose-900/40 text-sm font-semibold text-gray-800 dark:text-gray-200 transition"
                >
                  {reason}
                </button>
              ))}
            </div>
            <div className="flex gap-2 pt-1">
              <input
                type="text"
                className="input-premium flex-1 text-sm"
                placeholder="Outro motivo..."
                value={customFailureReason}
                onChange={(e) => setCustomFailureReason(e.target.value)}
              />
              <button
                type="button"
                onClick={() =>
                  handleMarkStop(
                    failureModalStop.index,
                    'failed',
                    customFailureReason.trim() || 'Insucesso'
                  )
                }
                className="px-4 rounded-xl bg-rose-600 text-white font-bold text-sm"
              >
                OK
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setFailureModalStop(null)
                setCustomFailureReason('')
              }}
              className="w-full py-2 text-xs font-bold text-gray-500 hover:text-gray-700"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

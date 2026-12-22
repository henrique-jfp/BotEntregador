import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Bell,
  BellOff,
  Bike,
  Car,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  Crosshair,
  ExternalLink,
  FileSpreadsheet,
  Flag,
  GitBranch,
  Map as MapIcon,
  MapPin,
  Mic,
  MicOff,
  Navigation,
  Package,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Route as RouteIcon,
  Sparkles,
  Timer,
  Trash2,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react'
import { fetchSafe, fetchWithAuth } from '../api_client'
import AddressAutocompleteInput from '../components/AddressAutocompleteInput'
import SoloRouteMap from '../components/SoloRouteMap'
import RouteClosingModal from '../components/RouteClosingModal'
import {
  isVoiceCopilotSupported,
  getSavedVoiceCopilot,
  setSavedVoiceCopilot,
  speakStopAnnouncement,
  stopVoiceCopilot,
} from '../lib/voiceCopilot'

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

// Emite bipe sonoro curto via Web Audio API (sem arquivo externo, funciona offline)
function playBeep(freq = 880, durationMs = 95, delayMs = 0) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0.14, ctx.currentTime + delayMs / 1000)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (delayMs + durationMs) / 1000)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(ctx.currentTime + delayMs / 1000)
    osc.stop(ctx.currentTime + (delayMs + durationMs + 20) / 1000)
    setTimeout(() => { try { ctx.close() } catch {} }, delayMs + durationMs + 100)
  } catch {}
}

async function showStopNotificationDirect(payload) {
  try {
    if (typeof window === 'undefined' || !('Notification' in window) || !('serviceWorker' in navigator)) {
      return { ok: false, reason: 'unsupported' }
    }
    let perm = Notification.permission
    if (perm === 'default') {
      perm = await Notification.requestPermission()
    }
    if (perm !== 'granted') {
      return { ok: false, reason: 'denied' }
    }
    const reg = await navigator.serviceWorker.ready
    if (!reg || typeof reg.showNotification !== 'function') {
      return { ok: false, reason: 'no_sw' }
    }
    const title = `📍 Parada #${payload.stopIndex}/${payload.totalStops || '?'} • Despachaí`
    const pkgInfo = payload.packagesCount > 1 ? ` (${payload.packagesCount} pcts)` : ''
    await reg.showNotification(title, {
      body: `${payload.address || 'Próxima entrega'}${pkgInfo}`,
      icon: '/despachai-192.png',
      badge: '/badge-despachai.png',
      tag: 'despachai-active-stop',
      renotify: true,
      requireInteraction: true,
      vibrate: [60],
      actions: [
        { action: 'delivered', title: '✅ Entregue → Waze' },
        { action: 'open_fail', title: '❌ Insucesso' },
      ],
      data: {
        type: 'active_stop',
        url: '/',
        routeId: payload.routeId,
        stopIndex: payload.stopIndex,
        totalStops: payload.totalStops,
        address: payload.address,
        lat: payload.lat,
        lng: payload.lng,
        packagesCount: payload.packagesCount || 1,
        nextLat: payload.nextLat ?? null,
        nextLng: payload.nextLng ?? null,
        nextAddress: payload.nextAddress ?? null,
      },
    })
    return { ok: true }
  } catch (err) {
    console.warn('Falha ao exibir notificação da parada:', err)
    return { ok: false, reason: String(err?.message || err) }
  }
}

async function clearStopNotificationDirect() {
  try {
    if (!('serviceWorker' in navigator)) return
    const reg = await navigator.serviceWorker.ready
    const list = await reg.getNotifications({ tag: 'despachai-active-stop' })
    list.forEach((n) => n.close())
  } catch {}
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
  const [importingFile, setImportingFile] = useState(false)
  const [importFeedback, setImportFeedback] = useState('')
  const romaneioFileInputRef = useRef(null)
  const [endMode, setEndMode] = useState('open') // 'open' | 'return' | 'custom'
  const [endAddress, setEndAddress] = useState('')
  const [endCoords, setEndCoords] = useState(null) // { lat, lng }

  // Estados de UX
  const [optimizing, setOptimizing] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [warningMsg, setWarningMsg] = useState('')
  const [gpsLoading, setGpsLoading] = useState(false)
  const [listeningField, setListeningField] = useState(null) // 'start' | 'stop' | 'end' | null
  const [voiceBurstMode, setVoiceBurstMode] = useState(false)
  const [notifBarActive, setNotifBarActive] = useState(false)
  const notifSupported = typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator
  const [failureModalStop, setFailureModalStop] = useState(null)
  const [customFailureReason, setCustomFailureReason] = useState('')
  const [markingStop, setMarkingStop] = useState(null)
  const [finishNameInput, setFinishNameInput] = useState('')
  const [finishing, setFinishing] = useState(false)
  const [showClosingModal, setShowClosingModal] = useState(false)
  const [showAddStopBox, setShowAddStopBox] = useState(false)
  const [newStopInput, setNewStopInput] = useState('')
  const [newStopPicked, setNewStopPicked] = useState(null)
  const [editingStopIndex, setEditingStopIndex] = useState(null)
  const [editStopInput, setEditStopInput] = useState('')
  const [expandedSoloStopPkgs, setExpandedSoloStopPkgs] = useState({})
  const [failingSoloPkgKey, setFailingSoloPkgKey] = useState(null)
  const [editStopPicked, setEditStopPicked] = useState(null)
  const [editingBusy, setEditingBusy] = useState(false)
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
      playBeep(880, 90)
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
    // Modo Rajada: dá bipe de confirmação e reabre o microfone automaticamente para o próximo endereço!
    if (voiceBurstMode && speechSupported) {
      playBeep(660, 70, 0)
      playBeep(1046, 80, 85)
      setTimeout(() => {
        toggleVoiceInput('stop')
      }, 220)
    }
  }

  // Escuta eventos da Notificação Interativa do Service Worker (baixa + abertura direta do modal de insucesso)
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const onSwMsg = (event) => {
      if (event.data?.type === 'SOLO_ROUTE_UPDATED' && event.data.route) {
        setActiveRoute(event.data.route)
        if (event.data.route.all_stops_done && event.data.route.status !== 'completed') {
          setShowClosingModal(true)
        }
      } else if (event.data?.type === 'OPEN_FAILURE_MODAL') {
        const idx = Number(event.data.stopIndex || 0)
        setActiveRoute((curr) => {
          if (curr?.stops) {
            const target = curr.stops.find((s) => s.index === idx) || curr.stops.find((s) => s.status === 'pending')
            if (target) setFailureModalStop(target)
          }
          return curr
        })
      }
    }
    navigator.serviceWorker.addEventListener('message', onSwMsg)
    return () => navigator.serviceWorker.removeEventListener('message', onSwMsg)
  }, [])

  // Mantém a notificação interativa atualizada com a próxima parada quando ativada
  useEffect(() => {
    if (!notifBarActive) return
    if (!activeRoute || activeRoute.status !== 'active') {
      clearStopNotificationDirect()
      setNotifBarActive(false)
      return
    }
    const pendingStops = (activeRoute.stops || []).filter((s) => s.status === 'pending')
    const currentPending = pendingStops[0]
    const upcomingPending = pendingStops[1]
    if (currentPending) {
      showStopNotificationDirect({
        routeId: activeRoute.id,
        stopIndex: currentPending.index,
        totalStops: activeRoute.total_stops || activeRoute.stops.length,
        address: currentPending.address,
        lat: currentPending.lat,
        lng: currentPending.lng,
        packagesCount: currentPending.packages_count || 1,
        nextLat: upcomingPending?.lat ?? null,
        nextLng: upcomingPending?.lng ?? null,
        nextAddress: upcomingPending?.address ?? null,
      })
    } else {
      clearStopNotificationDirect()
    }
  }, [notifBarActive, activeRoute])

  const triggerNotifBarForRoute = async (routeObj, showDeniedWarning = false) => {
    if (!notifSupported || !routeObj || routeObj.status !== 'active') return
    const pendingStops = (routeObj.stops || []).filter((s) => s.status === 'pending')
    const currentPending = pendingStops[0]
    const upcomingPending = pendingStops[1]
    if (!currentPending) return
    const res = await showStopNotificationDirect({
      routeId: routeObj.id,
      stopIndex: currentPending.index,
      totalStops: routeObj.total_stops || routeObj.stops.length,
      address: currentPending.address,
      lat: currentPending.lat,
      lng: currentPending.lng,
      packagesCount: currentPending.packages_count || 1,
      nextLat: upcomingPending?.lat ?? null,
      nextLng: upcomingPending?.lng ?? null,
      nextAddress: upcomingPending?.address ?? null,
    })
    if (res.ok) {
      setNotifBarActive(true)
    } else if (showDeniedWarning && res.reason === 'denied') {
      setErrorMsg('Notificações estão bloqueadas no Chrome. Toque no cadeado ao lado da URL → Permissões → Notificações → Permitir.')
    }
  }

  const handleToggleNotifBar = async () => {
    if (!notifSupported) {
      setErrorMsg('Notificações interativas não são suportadas neste navegador.')
      return
    }
    if (notifBarActive) {
      setNotifBarActive(false)
      await clearStopNotificationDirect()
      return
    }
    await triggerNotifBarForRoute(activeRoute, true)
  }

  const addBulkStops = () => {
    const lines = bulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((address) => ({ address, lat: null, lng: null, packages_count: 1 }))
    if (lines.length > 0) {
      setStopsList((prev) => [...prev, ...lines])
      setBulkText('')
      setShowBulkPaste(false)
    }
  }

  const handleImportRomaneioFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setImportingFile(true)
    setErrorMsg('')
    setImportFeedback('')
    try {
      const formData = new FormData()
      formData.append('file', file)
      const res = await fetchWithAuth('/api/solo-routes/parse-file', {
        method: 'POST',
        body: formData,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.detail || 'Não foi possível importar o arquivo de romaneio')
      }
      const importedStops = data.stops || []
      if (importedStops.length > 0) {
        setStopsList((prev) => [...prev, ...importedStops])
        if (!routeName.trim() && data.suggested_name) {
          setRouteName(data.suggested_name)
        }
        const msg = data.total_packages > data.unique_stops
          ? `📦 ${data.total_packages} pacotes lidos → agrupados automaticamente em ${data.unique_stops} paradas!`
          : `📦 ${data.unique_stops} parada(s) importadas de "${data.filename}"!`
        setImportFeedback(msg)
      }
    } catch (err) {
      setErrorMsg(err.message)
    } finally {
      setImportingFile(false)
      if (romaneioFileInputRef.current) romaneioFileInputRef.current.value = ''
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

  const handleMarkSoloPackage = async (stopIndex, trackingCode, status, failureReason = null) => {
    if (!activeRoute) return
    setMarkingStop(`${stopIndex}:${trackingCode}`)
    try {
      const { ok, json, error } = await fetchSafe(
        `/solo-routes/${activeRoute.id}/stops/${stopIndex}/package`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tracking_code: trackingCode,
            status,
            failure_reason: failureReason,
          }),
        }
      )
      if (!ok) {
        setErrorMsg(json?.detail || error || 'Erro ao atualizar pacote')
        return
      }
      setFailingSoloPkgKey(null)
      setActiveRoute(json.route)
    } finally {
      setMarkingStop(null)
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

  const handleEditRouteStops = async (payload) => {
    if (!activeRoute) return
    setEditingBusy(true)
    setErrorMsg('')
    try {
      const { ok, json, error } = await fetchSafe(`/solo-routes/${activeRoute.id}/edit-stops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!ok || !json?.route) {
        throw new Error(json?.detail || error || 'Não foi possível editar a rota')
      }
      setActiveRoute(json.route)
      setShowAddStopBox(false)
      setNewStopInput('')
      setNewStopPicked(null)
      setEditingStopIndex(null)
      setEditStopInput('')
      setEditStopPicked(null)
    } catch (err) {
      setErrorMsg(err.message)
    } finally {
      setEditingBusy(false)
    }
  }

  const [reoptimizingGps, setReoptimizingGps] = useState(false)
  const [loadingAlts, setLoadingAlts] = useState(false)
  const [altOptions, setAltOptions] = useState(null) // null | { alternatives: [] }
  const [selectedAltId, setSelectedAltId] = useState('original')
  const [applyingAlt, setApplyingAlt] = useState(false)
  const voiceSupported = isVoiceCopilotSupported()
  const [voiceCopilotOn, setVoiceCopilotOn] = useState(() => getSavedVoiceCopilot())
  const lastSpokenStopRef = useRef(null)

  // Copiloto por Voz: anuncia automaticamente ao avançar para uma nova parada (inclusive via notificação Waze)
  useEffect(() => {
    if (!voiceCopilotOn || !activeRoute || activeRoute.status !== 'active') return
    const curStops = activeRoute.stops || []
    const curNext = curStops.find((s) => s.status === 'pending') || null
    if (!curNext) return
    const curDone = (activeRoute.delivered_count || 0) + (activeRoute.failed_count || 0)
    const curStarted = Boolean(activeRoute.started_at)
    if (!curStarted && curDone === 0) return
    const key = `${activeRoute.id}:${curNext.index}`
    if (lastSpokenStopRef.current !== key) {
      lastSpokenStopRef.current = key
      speakStopAnnouncement(curNext, { isFirst: curDone === 0 })
    }
  }, [voiceCopilotOn, activeRoute])

  const handleToggleVoiceCopilot = () => {
    const nextVal = !voiceCopilotOn
    setVoiceCopilotOn(nextVal)
    setSavedVoiceCopilot(nextVal)
    if (nextVal && nextStop) {
      lastSpokenStopRef.current = `${activeRoute?.id}:${nextStop.index}`
      speakStopAnnouncement(nextStop, { isFirst: doneCount === 0 })
    } else if (!nextVal) {
      stopVoiceCopilot()
    }
  }

  const handleLoadAlternatives = async () => {
    if (!activeRoute || loadingAlts) return
    setLoadingAlts(true)
    setErrorMsg('')
    try {
      const { ok, json, error } = await fetchSafe(`/solo-routes/${activeRoute.id}/alternatives`, {
        method: 'POST',
      })
      if (!ok) throw new Error(json?.detail || error || 'Não foi possível gerar rotas alternativas')
      const alts = json?.alternatives || []
      setAltOptions(alts)
      setSelectedAltId(alts.length > 0 ? alts[0].id : 'original')
    } catch (err) {
      setErrorMsg(err.message || 'Erro ao buscar rotas alternativas')
    } finally {
      setLoadingAlts(false)
    }
  }

  const handleConfirmAlternative = async () => {
    if (!activeRoute || applyingAlt) return
    if (selectedAltId === 'original') {
      setAltOptions(null)
      return
    }
    const chosen = (altOptions || []).find((a) => a.id === selectedAltId)
    if (!chosen) {
      setAltOptions(null)
      return
    }
    setApplyingAlt(true)
    setErrorMsg('')
    try {
      const { ok, json, error } = await fetchSafe(`/solo-routes/${activeRoute.id}/select-alternative`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stops: chosen.stops,
          route_geometry: chosen.route_geometry || null,
          total_distance_km: chosen.total_distance_km,
          total_duration_min: chosen.total_duration_min,
        }),
      })
      if (!ok || !json?.route) throw new Error(json?.detail || error || 'Erro ao aplicar rota alternativa')
      setActiveRoute(json.route)
      setAltOptions(null)
      setSelectedAltId('original')
      if (notifBarActive) {
        await triggerNotifBarForRoute(json.route, false)
      }
    } catch (err) {
      setErrorMsg(err.message || 'Falha ao aplicar alternativa')
    } finally {
      setApplyingAlt(false)
    }
  }

  const handleReoptimizeFromGps = () => {
    if (!activeRoute || reoptimizingGps) return
    if (!navigator.geolocation) {
      setErrorMsg('GPS não disponível neste navegador.')
      return
    }
    setReoptimizingGps(true)
    setErrorMsg('')
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const { ok, json, error } = await fetchSafe(`/solo-routes/${activeRoute.id}/reoptimize-gps`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
          })
          if (!ok || !json?.route) {
            throw new Error(json?.detail || error || 'Erro ao recalcular pelo GPS')
          }
          setActiveRoute(json.route)
          if (notifBarActive) {
            await triggerNotifBarForRoute(json.route, false)
          }
        } catch (err) {
          setErrorMsg(err.message || 'Falha ao reotimizar do GPS')
        } finally {
          setReoptimizingGps(false)
        }
      },
      (geoErr) => {
        setReoptimizingGps(false)
        setErrorMsg(`Não foi possível obter o GPS (${geoErr.message}).`)
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    )
  }

  const handleDeliverAllPending = async () => {
    if (!activeRoute) return
    const pendingCnt = (activeRoute.stops || []).filter((s) => s.status === 'pending').length
    if (pendingCnt === 0) return
    const confirmed = window.confirm(
      `Marcar todas as ${pendingCnt} entrega(s) pendente(s) como ENTREGUE?\n\n(Os insucessos já marcados serão mantidos intactos.)`
    )
    if (!confirmed) return
    setEditingBusy(true)
    setErrorMsg('')
    try {
      const { ok, json, error } = await fetchSafe(`/solo-routes/${activeRoute.id}/deliver-all-pending`, {
        method: 'POST',
      })
      if (!ok || !json?.route) {
        throw new Error(json?.detail || error || 'Erro ao concluir pendentes')
      }
      setActiveRoute(json.route)
      if (json.route.all_stops_done && json.route.status !== 'completed') {
        setShowClosingModal(true)
      }
    } catch (err) {
      setErrorMsg(err.message)
    } finally {
      setEditingBusy(false)
    }
  }

  const handleFinishAndSave = async ({ revenue = 0, cost = 0, actualDurationMin = null } = {}) => {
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
          actual_duration_min: actualDurationMin,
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
      // Ativa automaticamente a notificação interativa para controle rápido no Waze
      triggerNotifBarForRoute(json.route)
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
          <div className="w-10 h-10 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto" />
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
        <div className="card-premium p-5 bg-gradient-to-br from-emerald-600 to-emerald-700 text-white border-0">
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
                    ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 shadow-md'
                    : 'border-gray-200 dark:border-[#334155] text-gray-600 dark:text-gray-400'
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
                    ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 shadow-md'
                    : 'border-gray-200 dark:border-[#334155] text-gray-600 dark:text-gray-400'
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
                className="inline-flex items-center gap-1 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline"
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
                      : 'bg-gray-100 dark:bg-[#1E293B] text-gray-700 dark:text-gray-200 hover:bg-emerald-100'
                  }`}
                >
                  {listeningField === 'start' ? <MicOff size={18} /> : <Mic size={18} />}
                </button>
              )}
            </div>
          </div>

          {/* 4. Paradas da Rota */}
          <div className="card-premium p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                3. Endereços das paradas ({stopsList.length})
              </label>
              <div className="flex items-center gap-3">
                <input
                  ref={romaneioFileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv,.pdf"
                  onChange={handleImportRomaneioFile}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={importingFile}
                  onClick={() => romaneioFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 text-xs font-bold text-[#10B981] hover:underline disabled:opacity-50"
                >
                  <FileSpreadsheet size={14} />
                  {importingFile ? 'Lendo arquivo...' : 'Importar Romaneio'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowBulkPaste((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 dark:text-[#94A3B8] hover:text-[#10B981] hover:underline"
                >
                  <ClipboardPaste size={14} />
                  {showBulkPaste ? 'Fechar lista' : 'Colar vários'}
                </button>
              </div>
            </div>

            {importFeedback && (
              <div className="rounded-xl bg-emerald-50 dark:bg-[#10B981]/15 border border-emerald-200 dark:border-[#10B981]/40 px-3 py-2 text-xs font-bold text-emerald-700 dark:text-[#10B981] flex items-center justify-between gap-2">
                <span>{importFeedback}</span>
                <button type="button" onClick={() => setImportFeedback('')} className="px-1">✕</button>
              </div>
            )}

            {showBulkPaste && (
              <div className="space-y-2 p-3 rounded-xl bg-gray-50 dark:bg-[#1E293B]/60">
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
                      : 'bg-gray-100 dark:bg-[#1E293B] text-gray-700 dark:text-gray-200 hover:bg-emerald-100'
                  }`}
                >
                  {listeningField === 'stop' ? <MicOff size={18} /> : <Mic size={18} />}
                </button>
              )}
              <button
                type="button"
                onClick={addStop}
                className="px-4 rounded-xl bg-emerald-600 text-white font-bold hover:bg-emerald-700 flex items-center justify-center"
              >
                <Plus size={18} />
              </button>
            </div>

            {/* Botão Modo Rajada em linha própria e bem visível no celular */}
            {speechSupported && (
              <button
                type="button"
                onClick={() => {
                  if (voiceBurstMode) {
                    setVoiceBurstMode(false)
                    if (recognitionRef.current) {
                      try { recognitionRef.current.stop() } catch {}
                    }
                    setListeningField(null)
                  } else {
                    setVoiceBurstMode(true)
                    if (listeningField !== 'stop') {
                      toggleVoiceInput('stop')
                    }
                  }
                }}
                className={`w-full py-2.5 px-4 rounded-xl text-xs font-black flex items-center justify-center gap-2 transition active:scale-[0.99] border ${
                  voiceBurstMode
                    ? 'bg-[#F59E0B] text-[#0F172A] border-[#F59E0B] shadow-md animate-pulse'
                    : 'bg-amber-50 dark:bg-[#F59E0B]/10 text-amber-700 dark:text-[#F59E0B] border-amber-200 dark:border-[#F59E0B]/30 hover:bg-amber-100 dark:hover:bg-[#F59E0B]/20'
                }`}
              >
                {voiceBurstMode ? (
                  <>⏹ Parar Modo Rajada por Voz (ativo)</>
                ) : (
                  <>🎙️ Ativar Modo Rajada por Voz (bipa e ouve o próximo)</>
                )}
              </button>
            )}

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
                  const pkgCount = typeof item === 'object' ? (item.packages_count || 1) : 1
                  return (
                    <div
                      key={`${addrText}-${idx}`}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-gray-50 dark:bg-[#1E293B]/80 text-sm"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-6 h-6 rounded-full bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 text-xs font-bold flex items-center justify-center flex-shrink-0">
                          {idx + 1}
                        </span>
                        {pkgCount > 1 && (
                          <span className="px-1.5 py-0.5 rounded-md bg-[#F59E0B]/20 text-amber-700 dark:text-[#F59E0B] text-[10px] font-black flex-shrink-0">
                            {pkgCount} pcts
                          </span>
                        )}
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
              <Flag size={14} className="text-emerald-500" /> 4. Onde quer finalizar a rota?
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
                      ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                      : 'border-gray-200 dark:border-[#334155] text-gray-600 dark:text-gray-400'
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
                        : 'bg-gray-100 dark:bg-[#1E293B] text-gray-700 dark:text-gray-200 hover:bg-emerald-100'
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
            className="w-full py-4 rounded-2xl bg-gradient-to-r from-[#0F172A] via-[#1E293B] to-emerald-950 border border-emerald-500/30 hover:from-emerald-700 hover:to-emerald-700 text-white font-black text-base shadow-xl flex items-center justify-center gap-2 disabled:opacity-60 transition"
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
  const pendingCount = stops.filter((s) => s.status === 'pending').length
  const totalStops = stops.length
  const progressPct = totalStops > 0 ? Math.round((doneCount / totalStops) * 100) : 0
  const nextStop = stops.find((s) => s.status === 'pending') || null
  const isFinished = !nextStop && totalStops > 0
  const isStarted = Boolean(activeRoute.started_at)

  // Ritmo ao Vivo: calcula previsão de término e adiantamento/atraso com base no ritmo real
  const livePace = (() => {
    if (!isStarted || isFinished) return null
    const remainingStops = totalStops - doneCount
    const estTotalMin = Number(activeRoute.total_duration_min || 0)
    if (doneCount >= 2 && elapsedSeconds > 0) {
      const avgSecPerStop = elapsedSeconds / doneCount
      const remSec = remainingStops * avgSecPerStop
      const projTotalMin = Math.round((elapsedSeconds + remSec) / 60)
      const etaDate = new Date(Date.now() + remSec * 1000)
      const etaStr = etaDate.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      const diffMin = estTotalMin > 0 ? Math.round(estTotalMin - projTotalMin) : 0
      return { hasRealPace: true, etaStr, diffMin, secPerStop: Math.round(avgSecPerStop) }
    }
    if (estTotalMin > 0) {
      const remSec = Math.max(0, estTotalMin * 60 - elapsedSeconds)
      const etaDate = new Date(Date.now() + remSec * 1000)
      const etaStr = etaDate.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      return { hasRealPace: false, etaStr, diffMin: 0, secPerStop: null }
    }
    return null
  })()

  return (
    <div className="max-w-2xl mx-auto space-y-4 pb-24 animate-fade-in">
      {/* Cabeçalho da Rota em Execução */}
      <div className="card-premium p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300">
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
                  ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300'
                  : 'bg-gray-100 dark:bg-[#1E293B] text-gray-600 dark:text-gray-300'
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
          <div className="space-y-2">
            <button
              type="button"
              disabled={startingRoute}
              onClick={handleStartRoute}
              className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white font-black text-base shadow-lg flex items-center justify-center gap-2 transition active:scale-95 disabled:opacity-60"
            >
              <Play size={20} className="fill-current" />
              {startingRoute ? 'Iniciando...' : 'Iniciar Rota Agora (Começar Cronômetro)'}
            </button>

            {stops.length >= 2 && !altOptions && (
              <button
                type="button"
                disabled={loadingAlts}
                onClick={handleLoadAlternatives}
                className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-[#0F172A] hover:bg-slate-200 dark:hover:bg-[#1E293B] text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-[#334155] font-bold text-xs flex items-center justify-center gap-1.5 transition disabled:opacity-60"
              >
                <GitBranch size={14} className={loadingAlts ? 'animate-pulse text-sky-500' : 'text-sky-500'} />
                {loadingAlts ? 'Calculando opções alternativas...' : 'Ver rotas alternativas (estilo Waze)'}
              </button>
            )}

            {altOptions && (
              <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#0F172A]/80 border border-sky-500/30 space-y-2.5 animate-fade-in">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black uppercase tracking-wider text-sky-600 dark:text-sky-400 flex items-center gap-1.5">
                    <GitBranch size={14} /> Escolha sua rota (prévia no mapa)
                  </span>
                  <button
                    type="button"
                    onClick={() => { setAltOptions(null); setSelectedAltId('original') }}
                    className="text-xs font-bold text-slate-400 hover:text-slate-600"
                  >
                    Fechar
                  </button>
                </div>

                {altOptions.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Nenhuma alternativa diferente vantajosa encontrada para estas paradas — a rota original já é a melhor opção.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {/* Opção Original */}
                    <button
                      type="button"
                      onClick={() => setSelectedAltId('original')}
                      className={`w-full text-left p-2.5 rounded-xl border transition ${
                        selectedAltId === 'original'
                          ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                          : 'border-slate-200 dark:border-[#334155] bg-white dark:bg-[#1E293B]/60'
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs font-black">
                        <span className="text-emerald-700 dark:text-emerald-300">Padrão (Mais rápida)</span>
                        <span className="text-slate-700 dark:text-slate-200">
                          {activeRoute.total_distance_km} km • ~{Math.round(activeRoute.total_duration_min)} min
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        Começa por: {stops.slice(0, 3).map((s) => (s.address || '').split(',')[0]).join(' → ')}
                      </p>
                    </button>

                    {/* Alternativas 1 e 2 */}
                    {altOptions.map((alt) => (
                      <button
                        key={alt.id}
                        type="button"
                        onClick={() => setSelectedAltId(alt.id)}
                        className={`w-full text-left p-2.5 rounded-xl border transition ${
                          selectedAltId === alt.id
                            ? 'border-sky-500 bg-sky-50/80 dark:bg-sky-950/30'
                            : 'border-slate-200 dark:border-[#334155] bg-white dark:bg-[#1E293B]/60'
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs font-black">
                          <span className="text-sky-700 dark:text-sky-300">{alt.label} — {alt.description}</span>
                          <span className="text-slate-700 dark:text-slate-200">
                            {alt.total_distance_km} km • ~{Math.round(alt.total_duration_min)} min
                          </span>
                        </div>
                        {alt.first_streets?.length > 0 && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                            Começa por: {alt.first_streets.join(' → ')}
                          </p>
                        )}
                      </button>
                    ))}

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => { setAltOptions(null); setSelectedAltId('original') }}
                        className="py-2.5 rounded-xl bg-slate-200 dark:bg-[#1E293B] text-slate-700 dark:text-slate-200 font-bold text-xs"
                      >
                        Manter original
                      </button>
                      <button
                        type="button"
                        disabled={applyingAlt || selectedAltId === 'original'}
                        onClick={handleConfirmAlternative}
                        className="py-2.5 rounded-xl bg-sky-500 hover:bg-sky-600 text-white font-black text-xs disabled:opacity-50"
                      >
                        {applyingAlt ? 'Aplicando...' : 'Usar esta e iniciar'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Barra de progresso */}
        <div>
          <div className="flex flex-wrap justify-between items-center gap-1 text-xs font-semibold mb-1">
            <span className="text-gray-600 dark:text-gray-300">
              📦 {activeRoute.delivered_packages_count ?? activeRoute.delivered_count ?? 0}/{activeRoute.total_packages_count ?? totalStops} pcts • 📍 {doneCount}/{totalStops} paradas ({progressPct}%)
            </span>
            <span className="text-emerald-600 dark:text-emerald-400">
              ✅ {activeRoute.delivered_packages_count ?? activeRoute.delivered_count ?? 0} • ❌ {activeRoute.failed_packages_count ?? activeRoute.failed_count ?? 0}
            </span>
          </div>
          <div className="h-2.5 w-full rounded-full bg-gray-200 dark:bg-[#1E293B] overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-emerald-500 to-emerald-500 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          {livePace && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#0F172A]/80 border border-slate-200/80 dark:border-[#334155]">
              <span className="text-slate-700 dark:text-slate-200">
                ⏱ Previsão de término: <strong className="text-emerald-600 dark:text-emerald-400">{livePace.etaStr}</strong>
              </span>
              {livePace.hasRealPace ? (
                <span className={
                  livePace.diffMin >= 2
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : livePace.diffMin <= -2
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-sky-600 dark:text-sky-400'
                }>
                  {livePace.diffMin >= 2
                    ? `⚡ ${livePace.diffMin} min adiantado`
                    : livePace.diffMin <= -2
                    ? `🐢 ${Math.abs(livePace.diffMin)} min acima do est.`
                    : '⚡ No ritmo previsto'}
                </span>
              ) : (
                <span className="text-slate-400">Calculando ritmo real...</span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Mapa Interativo com todos os pontos e trajeto (prévia da alternativa selecionada se aberta) */}
      {showMap && (() => {
        const previewAlt = altOptions && selectedAltId !== 'original'
          ? altOptions.find((a) => a.id === selectedAltId)
          : null
        const mapRoute = previewAlt
          ? { ...activeRoute, stops: previewAlt.stops, route_geometry: previewAlt.route_geometry }
          : activeRoute
        return (
          <div className="card-premium p-2">
            <SoloRouteMap route={mapRoute} nextStopIndex={nextStop?.index ?? null} />
          </div>
        )
      })()}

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
        <div className="rounded-3xl p-5 bg-gradient-to-br from-slate-900 via-emerald-950 to-slate-900 text-white shadow-2xl border border-emerald-500/30 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="px-3 py-1 rounded-full bg-emerald-500/30 border border-emerald-400/40 text-xs font-black uppercase tracking-wider">
                Parada #{nextStop.index} de {totalStops}
              </span>
              {(nextStop.packages_count || 1) > 1 && (
                <span className="px-2.5 py-1 rounded-full bg-amber-400/25 border border-amber-300/40 text-amber-200 text-xs font-black">
                  📦 {nextStop.packages_count} pacotes
                </span>
              )}
            </div>
            <span className="text-xs text-emerald-200 flex items-center gap-1">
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
              onClick={async () => {
                await triggerNotifBarForRoute(activeRoute, false)
                openInWaze(nextStop.lat, nextStop.lng)
              }}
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

          {/* Botões de Baixa (baixa padrão em todos os pacotes da parada + opção individual) */}
          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={markingStop === nextStop.index}
              onClick={() => handleMarkStop(nextStop.index, 'delivered')}
              className="py-3.5 px-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm flex items-center justify-center gap-2 shadow-lg disabled:opacity-60 transition active:scale-95"
            >
              <CheckCircle2 size={18} /> {(nextStop.packages_count || 1) > 1 ? `Sucesso (${nextStop.packages_count})` : 'Sucesso'}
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

          {((nextStop.tracking_codes && nextStop.tracking_codes.length > 1) || (nextStop.packages_count || 1) > 1) && (
            <div className="pt-1 border-t border-white/10">
              <button
                type="button"
                onClick={() =>
                  setExpandedSoloStopPkgs((prev) => ({ ...prev, [nextStop.index]: !prev[nextStop.index] }))
                }
                className="text-xs font-bold text-amber-300 hover:text-amber-200 flex items-center gap-1.5"
              >
                <Package size={14} />
                {expandedSoloStopPkgs[nextStop.index]
                  ? 'Ocultar pacotes individuais'
                  : `Baixar 1 a 1 / insucesso parcial (${nextStop.tracking_codes?.length || nextStop.packages_count} pcts)`}
              </button>

              {expandedSoloStopPkgs[nextStop.index] && (
                <div className="mt-2.5 space-y-1.5">
                  {(nextStop.tracking_codes && nextStop.tracking_codes.length > 0
                    ? nextStop.tracking_codes
                    : Array.from({ length: nextStop.packages_count || 1 }, (_, i) => `Pacote #${i + 1}`)
                  ).map((code) => {
                    const pkgInfo = (nextStop.package_statuses && nextStop.package_statuses[code]) || {
                      status: nextStop.status || 'pending',
                      failure_reason: nextStop.failure_reason || null,
                    }
                    const pkgKey = `${nextStop.index}:${code}`
                    const isPkgDone = pkgInfo.status === 'delivered'
                    const isPkgFail = pkgInfo.status === 'failed'
                    return (
                      <div
                        key={code}
                        className="p-2.5 rounded-xl bg-slate-950/60 border border-white/10 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span
                              className={`text-xs font-mono font-bold ${
                                isPkgDone
                                  ? 'line-through text-emerald-400'
                                  : isPkgFail
                                  ? 'text-rose-400'
                                  : 'text-white'
                              }`}
                            >
                              {code}
                            </span>
                            {isPkgFail && pkgInfo.failure_reason && (
                              <span className="ml-2 text-[10px] font-bold text-rose-300">
                                ({pkgInfo.failure_reason})
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1 flex-shrink-0">
                            {pkgInfo.status === 'pending' ? (
                              <>
                                <button
                                  type="button"
                                  disabled={markingStop === pkgKey}
                                  onClick={() => handleMarkSoloPackage(nextStop.index, code, 'delivered')}
                                  className="px-2 py-1 rounded bg-emerald-500/25 text-emerald-200 text-[10px] font-black"
                                >
                                  ✓ Entregue
                                </button>
                                <button
                                  type="button"
                                  disabled={markingStop === pkgKey}
                                  onClick={() =>
                                    setFailingSoloPkgKey(failingSoloPkgKey === pkgKey ? null : pkgKey)
                                  }
                                  className="px-2 py-1 rounded bg-rose-500/30 text-rose-200 text-[10px] font-black"
                                >
                                  ✕ Insucesso
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={markingStop === pkgKey}
                                onClick={() => handleMarkSoloPackage(nextStop.index, code, 'pending')}
                                className="p-1 rounded bg-white/10 text-gray-200"
                                title="Voltar pacote para pendente"
                              >
                                <RotateCcw size={12} />
                              </button>
                            )}
                          </div>
                        </div>

                        {failingSoloPkgKey === pkgKey && (
                          <div className="flex flex-wrap gap-1 pt-1">
                            {FAILURE_REASONS.map((reason) => (
                              <button
                                key={reason}
                                type="button"
                                onClick={() => handleMarkSoloPackage(nextStop.index, code, 'failed', reason)}
                                className="text-[10px] font-bold px-2 py-0.5 rounded bg-rose-500/30 text-rose-100 border border-rose-400/40"
                              >
                                {reason}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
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
              className="py-3 rounded-xl bg-gray-200 dark:bg-[#1E293B] text-gray-800 dark:text-gray-200 font-bold text-sm"
            >
              Nova Rota
            </button>
            <button
              type="button"
              disabled={finishing}
              onClick={handleFinishAndSave}
              className="py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm"
            >
              {finishing ? 'Salvando...' : 'Ver no Histórico'}
            </button>
          </div>
        </div>
      ) : null}

      {/* Lista Ordenada 1, 2, 3, 4... */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            Ordem Otimizada da Rota
          </h3>
          {activeRoute.status === 'active' && (
            <div className="flex flex-wrap items-center gap-2.5">
              {nextStop && (
                <button
                  type="button"
                  disabled={reoptimizingGps}
                  onClick={handleReoptimizeFromGps}
                  className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400 hover:bg-sky-500/25 disabled:opacity-50 transition"
                  title="Reordena apenas as paradas pendentes a partir da sua localização atual"
                >
                  <Crosshair size={13} className={reoptimizingGps ? 'animate-spin' : ''} />
                  {reoptimizingGps ? 'Recalculando...' : 'Recalcular do GPS'}
                </button>
              )}
              {voiceSupported && (
                <button
                  type="button"
                  onClick={handleToggleVoiceCopilot}
                  className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-lg transition ${
                    voiceCopilotOn
                      ? 'bg-sky-500/20 text-sky-600 dark:text-sky-400'
                      : 'text-slate-500 dark:text-[#94A3B8] hover:text-sky-500'
                  }`}
                  title="Fala automaticamente o próximo endereço e pacotes em voz alta (pt-BR)"
                >
                  {voiceCopilotOn ? <Volume2 size={13} /> : <VolumeX size={13} />}
                  {voiceCopilotOn ? 'Voz ON' : 'Copiloto Voz'}
                </button>
              )}
              {notifSupported && (
                <button
                  type="button"
                  onClick={handleToggleNotifBar}
                  className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-lg transition ${
                    notifBarActive
                      ? 'bg-[#10B981]/20 text-[#10B981]'
                      : 'text-slate-500 dark:text-[#94A3B8] hover:text-[#10B981]'
                  }`}
                  title="Mantém notificação com botões Entregue e Waze na barra do Android"
                >
                  {notifBarActive ? <Bell size={13} /> : <BellOff size={13} />}
                  {notifBarActive ? 'Barra Waze ON' : 'Barra Waze'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowAddStopBox((v) => !v)
                  setEditingStopIndex(null)
                }}
                className="inline-flex items-center gap-1 text-xs font-bold text-[#10B981] hover:underline"
              >
                <Plus size={14} /> Adicionar parada
              </button>
              <button
                type="button"
                onClick={() => setShowClosingModal(true)}
                className="text-xs font-bold text-slate-500 dark:text-[#94A3B8] hover:text-[#10B981] hover:underline"
              >
                Finalizar rota
              </button>
            </div>
          )}
        </div>

        {/* Painel inline: Adicionar nova parada à rota ativa */}
        {showAddStopBox && activeRoute.status === 'active' && (
          <div className="card-premium p-3.5 space-y-2.5 border border-[#10B981]/50 animate-fade-in">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black uppercase text-[#10B981]">Nova parada (reotimiza automaticamente)</span>
              <button
                type="button"
                onClick={() => { setShowAddStopBox(false); setNewStopInput(''); setNewStopPicked(null) }}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                <X size={15} />
              </button>
            </div>
            <div className="flex gap-2">
              <AddressAutocompleteInput
                placeholder="Digite rua, número e bairro..."
                value={newStopInput}
                biasCoords={{ lat: activeRoute.start_lat, lng: activeRoute.start_lng }}
                onChange={(val) => {
                  setNewStopInput(val)
                  setNewStopPicked(null)
                }}
                onSelectSuggestion={(item) => {
                  setNewStopInput(item.address)
                  setNewStopPicked(item)
                }}
              />
              <button
                type="button"
                disabled={editingBusy || !newStopInput.trim()}
                onClick={() =>
                  handleEditRouteStops({
                    action: 'add',
                    address: newStopPicked?.address || newStopInput.trim(),
                    lat: newStopPicked?.lat ?? null,
                    lng: newStopPicked?.lng ?? null,
                    bairro: newStopPicked?.bairro || '',
                    cep: newStopPicked?.cep || '',
                  })
                }
                className="px-4 rounded-xl bg-[#10B981] hover:bg-[#059669] text-[#0F172A] font-black text-xs disabled:opacity-50 whitespace-nowrap"
              >
                {editingBusy ? '...' : 'Incluir'}
              </button>
            </div>
          </div>
        )}

        {/* Ponto de Partida */}
        <div className="px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2.5 text-xs">
          <MapPin size={15} className="text-emerald-600 flex-shrink-0" />
          <span className="font-bold text-emerald-800 dark:text-emerald-300">INÍCIO:</span>
          <span className="truncate text-emerald-900 dark:text-emerald-200">{activeRoute.start_address}</span>
        </div>

        {/* Botão rápido: dar sucesso em todas as entregas pendentes restantes */}
        {activeRoute.status === 'active' && pendingCount > 0 && (
          <button
            type="button"
            disabled={editingBusy}
            onClick={handleDeliverAllPending}
            className="w-full py-2.5 px-4 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-[#10B981]/40 text-emerald-700 dark:text-[#10B981] font-black text-xs flex items-center justify-center gap-2 transition active:scale-[0.99] disabled:opacity-50"
          >
            <CheckCircle2 size={15} />
            {editingBusy ? 'Concluindo...' : `Dar sucesso em todas as ${pendingCount} pendente(s)`}
          </button>
        )}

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
                  ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/40 shadow-md'
                  : isDelivered
                  ? 'border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20 opacity-80'
                  : isFailed
                  ? 'border-rose-200 dark:border-rose-900/50 bg-rose-50/40 dark:bg-rose-950/20 opacity-85'
                  : 'border-gray-200 dark:border-[#334155] bg-white dark:bg-[#0F172A]'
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
                      ? 'bg-emerald-600 text-white ring-4 ring-emerald-500/20'
                      : 'bg-gray-200 dark:bg-[#1E293B] text-gray-700 dark:text-gray-300'
                  }`}
                >
                  {stop.index}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <p className={`text-sm font-bold ${isDelivered ? 'line-through text-gray-500' : 'text-gray-900 dark:text-white'}`}>
                      {stop.address}
                      {stop.packages_count > 1 && (
                        <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded-md bg-[#F59E0B]/20 text-amber-700 dark:text-[#F59E0B] text-[10px] font-black">
                          {stop.packages_count} pcts
                        </span>
                      )}
                    </p>
                    {stop.status === 'pending' && activeRoute.status === 'active' && (
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <button
                          type="button"
                          disabled={editingBusy}
                          onClick={() => {
                            setEditingStopIndex(editingStopIndex === stop.index ? null : stop.index)
                            setEditStopInput(stop.address || '')
                            setEditStopPicked(null)
                          }}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-[#10B981] hover:bg-slate-100 dark:hover:bg-[#1E293B]"
                          title="Corrigir endereço"
                        >
                          <Pencil size={13} />
                        </button>
                        {stops.length > 1 && (
                          <button
                            type="button"
                            disabled={editingBusy}
                            onClick={() => {
                              if (window.confirm(`Remover a parada #${stop.index} (${stop.address})?`)) {
                                handleEditRouteStops({ action: 'remove', stop_index: stop.index })
                              }
                            }}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                            title="Remover parada"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Editor inline do endereço da parada */}
                  {editingStopIndex === stop.index && (
                    <div className="mt-2 p-2.5 rounded-xl bg-slate-50 dark:bg-[#1E293B] border border-[#10B981]/50 space-y-2 animate-fade-in">
                      <AddressAutocompleteInput
                        placeholder="Digite o endereço correto (rua, número, bairro)..."
                        value={editStopInput}
                        biasCoords={{ lat: activeRoute.start_lat, lng: activeRoute.start_lng }}
                        onChange={(val) => {
                          setEditStopInput(val)
                          setEditStopPicked(null)
                        }}
                        onSelectSuggestion={(item) => {
                          setEditStopInput(item.address)
                          setEditStopPicked(item)
                        }}
                      />
                      <div className="flex gap-2 justify-end">
                        <button
                          type="button"
                          onClick={() => setEditingStopIndex(null)}
                          className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-500 hover:bg-slate-200 dark:hover:bg-[#0F172A]"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          disabled={editingBusy || !editStopInput.trim()}
                          onClick={() =>
                            handleEditRouteStops({
                              action: 'update',
                              stop_index: stop.index,
                              address: editStopPicked?.address || editStopInput.trim(),
                              lat: editStopPicked?.lat ?? null,
                              lng: editStopPicked?.lng ?? null,
                              bairro: editStopPicked?.bairro ?? null,
                              cep: editStopPicked?.cep ?? null,
                            })
                          }
                          className="px-3 py-1.5 rounded-lg bg-[#10B981] hover:bg-[#059669] text-[#0F172A] text-xs font-black disabled:opacity-50"
                        >
                          {editingBusy ? 'Salvando...' : 'Salvar e reotimizar'}
                        </button>
                      </div>
                    </div>
                  )}
                  {isFailed && stop.failure_reason && (
                    <p className="text-xs text-rose-600 dark:text-rose-400 font-semibold mt-0.5">
                      Motivo: {stop.failure_reason}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await triggerNotifBarForRoute(activeRoute, false)
                        openInWaze(stop.lat, stop.lng)
                      }}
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
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gray-100 dark:bg-[#1E293B] text-gray-600 dark:text-gray-300 text-xs font-semibold hover:bg-gray-200"
                      >
                        <RotateCcw size={12} /> Desfazer
                      </button>
                    )}
                  </div>

                  {/* Baixa individual por código de rastreio (quando prédio tem 2+ pacotes Shopee) */}
                  {((stop.tracking_codes && stop.tracking_codes.length > 1) || (stop.packages_count || 1) > 1) && (
                    <div className="mt-2 pt-2 border-t border-gray-100 dark:border-[#334155]">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSoloStopPkgs((prev) => ({ ...prev, [stop.index]: !prev[stop.index] }))
                        }
                        className="text-[11px] font-bold text-amber-600 dark:text-amber-400 flex items-center gap-1"
                      >
                        <Package size={12} />
                        {expandedSoloStopPkgs[stop.index]
                          ? `Ocultar ${stop.tracking_codes.length} pacotes individuais`
                          : `Baixar individualmente (${stop.tracking_codes.length} códigos)`}
                      </button>

                      {expandedSoloStopPkgs[stop.index] && (
                        <div className="mt-2 space-y-1.5">
                          {(stop.tracking_codes && stop.tracking_codes.length > 0
                            ? stop.tracking_codes
                            : Array.from({ length: stop.packages_count || 1 }, (_, i) => `Pacote #${i + 1}`)
                          ).map((code) => {
                            const pkgInfo = (stop.package_statuses && stop.package_statuses[code]) || {
                              status: stop.status || 'pending',
                              failure_reason: stop.failure_reason || null,
                            }
                            const pkgKey = `${stop.index}:${code}`
                            const isPkgDone = pkgInfo.status === 'delivered'
                            const isPkgFail = pkgInfo.status === 'failed'
                            return (
                              <div
                                key={code}
                                className="p-2 rounded-lg bg-gray-50 dark:bg-[#0F172A]/70 border border-gray-200 dark:border-[#334155] space-y-1.5"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="min-w-0">
                                    <span
                                      className={`text-xs font-mono font-bold ${
                                        isPkgDone
                                          ? 'line-through text-emerald-600'
                                          : isPkgFail
                                          ? 'text-rose-500'
                                          : 'text-gray-800 dark:text-gray-100'
                                      }`}
                                    >
                                      {code}
                                    </span>
                                    {isPkgFail && pkgInfo.failure_reason && (
                                      <span className="ml-2 text-[10px] font-bold text-rose-500">
                                        ({pkgInfo.failure_reason})
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1 flex-shrink-0">
                                    {pkgInfo.status === 'pending' ? (
                                      <>
                                        <button
                                          type="button"
                                          disabled={markingStop === pkgKey}
                                          onClick={() => handleMarkSoloPackage(stop.index, code, 'delivered')}
                                          className="px-2 py-1 rounded bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 text-[10px] font-black"
                                        >
                                          ✓ Entregue
                                        </button>
                                        <button
                                          type="button"
                                          disabled={markingStop === pkgKey}
                                          onClick={() =>
                                            setFailingSoloPkgKey(failingSoloPkgKey === pkgKey ? null : pkgKey)
                                          }
                                          className="px-2 py-1 rounded bg-rose-100 dark:bg-rose-900/40 text-rose-700 dark:text-rose-300 text-[10px] font-black"
                                        >
                                          ✕ Falhou
                                        </button>
                                      </>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={markingStop === pkgKey}
                                        onClick={() => handleMarkSoloPackage(stop.index, code, 'pending')}
                                        className="p-1 rounded bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-300"
                                        title="Voltar pacote para pendente"
                                      >
                                        <RotateCcw size={12} />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {failingSoloPkgKey === pkgKey && (
                                  <div className="flex flex-wrap gap-1 pt-1">
                                    {FAILURE_REASONS.map((reason) => (
                                      <button
                                        key={reason}
                                        type="button"
                                        onClick={() => handleMarkSoloPackage(stop.index, code, 'failed', reason)}
                                        className="text-[10px] font-bold px-2 py-0.5 rounded bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800"
                                      >
                                        {reason}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )
        })}

        {/* Ponto Final (se configurado) */}
        {activeRoute.end_address && (
          <div className="px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Flag size={15} className="text-emerald-600 flex-shrink-0" />
              <span className="font-bold text-emerald-800 dark:text-emerald-300">FIM:</span>
              <span className="truncate text-emerald-900 dark:text-emerald-200">{activeRoute.end_address}</span>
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

      {/* Modal de Motivo de Insucesso (via React Portal no document.body -> sempre sobreposto na tela visível) */}
      {failureModalStop && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 bg-black/70 z-[9999] flex items-end sm:items-center justify-center p-4 backdrop-blur-sm"
          onClick={() => {
            setFailureModalStop(null)
            setCustomFailureReason('')
          }}
        >
          <div
            className="bg-white dark:bg-[#1E293B] border border-slate-200 dark:border-[#334155] rounded-3xl p-5 w-full max-w-sm shadow-2xl space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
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
                  className="w-full text-left px-3.5 py-2.5 rounded-xl bg-gray-100 dark:bg-[#0F172A] hover:bg-rose-100 dark:hover:bg-rose-900/40 text-sm font-semibold text-gray-800 dark:text-gray-200 transition"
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
              className="w-full py-2 text-xs font-bold text-gray-500 hover:text-gray-700 dark:text-gray-400"
            >
              Cancelar
            </button>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}

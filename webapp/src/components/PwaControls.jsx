import { useEffect, useState } from 'react'
import { Bell, BellRing, Download, Check } from 'lucide-react'
import {
  getCurrentPushSubscription,
  isPushSupported,
  sendTestPush,
  subscribeToPush,
} from '../lib/pushNotifications'

export function usePwaInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState(null)
  const [isInstalled, setIsInstalled] = useState(false)

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true
    setIsInstalled(standalone)

    const onBeforeInstall = (e) => {
      e.preventDefault()
      setDeferredPrompt(e)
    }
    const onAppInstalled = () => {
      setIsInstalled(true)
      setDeferredPrompt(null)
    }

    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    window.addEventListener('appinstalled', onAppInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall)
      window.removeEventListener('appinstalled', onAppInstalled)
    }
  }, [])

  const installApp = async () => {
    if (!deferredPrompt) return false
    deferredPrompt.prompt()
    const { outcome } = await deferredPrompt.userChoice
    setDeferredPrompt(null)
    if (outcome === 'accepted') setIsInstalled(true)
    return outcome === 'accepted'
  }

  return { canInstall: Boolean(deferredPrompt) && !isInstalled, isInstalled, installApp }
}

export default function PwaControls({ showPush = true, compact = false }) {
  const { canInstall, installApp } = usePwaInstall()
  const [pushSubscribed, setPushSubscribed] = useState(false)
  const [pushBusy, setPushBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const pushSupported = isPushSupported()

  useEffect(() => {
    if (!showPush || !pushSupported) return
    getCurrentPushSubscription()
      .then((sub) => setPushSubscribed(Boolean(sub)))
      .catch(() => {})
  }, [showPush, pushSupported])

  const handleEnablePush = async () => {
    setPushBusy(true)
    setFeedback('')
    try {
      await subscribeToPush()
      setPushSubscribed(true)
      await sendTestPush().catch(() => {})
      setFeedback('Notificações ativadas!')
      setTimeout(() => setFeedback(''), 3000)
    } catch (err) {
      setFeedback(err.message || 'Erro ao ativar notificações')
      setTimeout(() => setFeedback(''), 4000)
    } finally {
      setPushBusy(false)
    }
  }

  const handleTestPush = async () => {
    setPushBusy(true)
    setFeedback('')
    try {
      const res = await sendTestPush()
      setFeedback(res.sent > 0 ? 'Notificação enviada!' : 'Ative novamente neste dispositivo')
      setTimeout(() => setFeedback(''), 3000)
    } catch (err) {
      setFeedback(err.message || 'Falha no envio')
      setTimeout(() => setFeedback(''), 4000)
    } finally {
      setPushBusy(false)
    }
  }

  if (!canInstall && (!showPush || !pushSupported)) return null

  return (
    <div className={`flex flex-wrap items-center gap-2 ${compact ? '' : 'mb-3'}`}>
      {canInstall && (
        <button
          type="button"
          onClick={installApp}
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow hover:bg-emerald-700 transition"
        >
          <Download size={14} />
          Instalar App
        </button>
      )}

      {showPush && pushSupported && !pushSubscribed && (
        <button
          type="button"
          onClick={handleEnablePush}
          disabled={pushBusy}
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow hover:bg-emerald-700 disabled:opacity-60 transition"
        >
          <Bell size={14} />
          {pushBusy ? 'Ativando...' : 'Ativar Alertas'}
        </button>
      )}

      {showPush && pushSupported && pushSubscribed && (
        <button
          type="button"
          onClick={handleTestPush}
          disabled={pushBusy}
          title="Notificações ativas — clique para enviar um teste"
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25 transition"
        >
          <BellRing size={14} />
          <span>Alertas ativos</span>
          <Check size={12} />
        </button>
      )}

      {feedback && (
        <span className="text-xs font-medium text-emerald-600 dark:text-emerald-300">{feedback}</span>
      )}
    </div>
  )
}

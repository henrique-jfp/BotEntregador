import React, { useEffect, useRef, useState } from 'react'
import { Loader2, MapPin } from 'lucide-react'

const LOCAL_CACHE = new Map()

/**
 * Campo de endereço com Autocomplete em tempo real (com AbortController + cache local).
 * Funciona tanto digitando quanto recebendo texto via reconhecimento de voz.
 */
export default function AddressAutocompleteInput({
  value,
  onChange,
  onSelectSuggestion,
  onEnterPress,
  placeholder = 'Digite o endereço...',
  biasCoords = null,
  className = '',
}) {
  const [suggestions, setSuggestions] = useState([])
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const containerRef = useRef(null)
  const timerRef = useRef(null)
  const abortRef = useRef(null)
  const skipNextSearchRef = useRef(false)

  // Fecha dropdown ao clicar/tocar fora
  useEffect(() => {
    const handleOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', handleOutside)
    return () => document.removeEventListener('pointerdown', handleOutside)
  }, [])

  // Busca com debounce curto + cancelamento de requisições antigas
  useEffect(() => {
    if (skipNextSearchRef.current) {
      skipNextSearchRef.current = false
      return
    }

    const q = (value || '').trim()
    if (q.length < 3) {
      if (abortRef.current) abortRef.current.abort()
      setSuggestions([])
      setOpen(false)
      setLoading(false)
      return
    }

    const cacheKey = `${q.toLowerCase()}|${biasCoords?.lat ? biasCoords.lat.toFixed(2) : ''}|${biasCoords?.lng ? biasCoords.lng.toFixed(2) : ''}`
    if (LOCAL_CACHE.has(cacheKey)) {
      const cached = LOCAL_CACHE.get(cacheKey)
      setSuggestions(cached)
      setOpen(cached.length > 0)
      setLoading(false)
      return
    }

    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(async () => {
      if (abortRef.current) abortRef.current.abort()
      const controller = new AbortController()
      abortRef.current = controller

      setLoading(true)
      try {
        const params = new URLSearchParams({ q })
        if (biasCoords?.lat && biasCoords?.lng) {
          params.set('lat', String(biasCoords.lat))
          params.set('lng', String(biasCoords.lng))
        }
        const res = await fetch(`/api/solo-routes/autocomplete?${params.toString()}`, {
          credentials: 'include',
          signal: controller.signal,
        })
        if (!res.ok) throw new Error('Erro autocomplete')
        const json = await res.json().catch(() => ({}))
        const list = Array.isArray(json?.suggestions) ? json.suggestions : []

        if (LOCAL_CACHE.size > 120) LOCAL_CACHE.clear()
        if (list.length > 0) LOCAL_CACHE.set(cacheKey, list)

        setSuggestions(list)
        setOpen(list.length > 0)
      } catch (err) {
        if (err?.name === 'AbortError') return
        setSuggestions([])
        setOpen(false)
      } finally {
        if (abortRef.current === controller) {
          setLoading(false)
        }
      }
    }, 200)

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [value, biasCoords?.lat, biasCoords?.lng])

  const handlePick = (item) => {
    if (abortRef.current) abortRef.current.abort()
    skipNextSearchRef.current = true
    setSuggestions([])
    setOpen(false)
    setLoading(false)
    if (onSelectSuggestion) {
      onSelectSuggestion({
        address: item.label,
        lat: item.lat,
        lng: item.lng,
        bairro: item.bairro || '',
        cep: item.cep || '',
      })
    }
  }

  return (
    <div ref={containerRef} className={`relative flex-1 ${className}`}>
      <div className="relative">
        <input
          type="text"
          className="input-premium w-full !pr-9"
          placeholder={placeholder}
          value={value}
          onFocus={() => {
            if (suggestions.length > 0) setOpen(true)
          }}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              if (open && suggestions.length > 0) {
                handlePick(suggestions[0])
              } else if (onEnterPress) {
                onEnterPress()
              }
            } else if (e.key === 'Escape') {
              setOpen(false)
            }
          }}
        />
        {loading && (
          <Loader2
            size={16}
            className="animate-spin text-emerald-500 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none"
          />
        )}
      </div>

      {open && suggestions.length > 0 && (
        <ul className="absolute left-0 right-0 top-full mt-1.5 z-[999] max-h-72 overflow-y-auto rounded-2xl bg-white dark:bg-[#0F172A] border border-gray-200 dark:border-[#334155] shadow-2xl divide-y divide-gray-100 dark:divide-gray-800">
          {suggestions.map((item, idx) => (
            <li key={`${item.lat}-${item.lng}-${idx}`}>
              <button
                type="button"
                onClick={() => handlePick(item)}
                className="w-full text-left px-3.5 py-2.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 active:bg-emerald-100 flex items-start gap-2.5 transition"
              >
                <div className="w-7 h-7 rounded-full bg-emerald-50 dark:bg-emerald-950/60 flex items-center justify-center flex-shrink-0 mt-0.5">
                  <MapPin size={14} className="text-emerald-600 dark:text-emerald-400" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-gray-900 dark:text-white leading-snug">
                    {item.primary || item.label}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                    {(item.bairro || item.secondary) && (
                      <span className="text-xs text-gray-600 dark:text-gray-300 truncate">
                        {item.bairro
                          ? `${item.bairro}${item.city_state ? ` • ${item.city_state}` : ''}`
                          : item.secondary}
                      </span>
                    )}
                    {item.cep && (
                      <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-gray-100 dark:bg-[#1E293B] text-gray-700 dark:text-gray-300">
                        CEP {item.cep}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

"use client"

// Guided map: the guide keeps asking what you are looking to do, finds real
// practices for it, and drives the 3D map.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import dynamic from "next/dynamic"
import { Globe, MapPin, Phone } from "lucide-react"
import { supabase } from "@/lib/supabase"
import MapGuide, { type GuideTurnView } from "@/components/network/MapGuide"
import type { SignalMapControls, SignalMapPoint } from "@/components/network/SignalMap"

const SignalMap = dynamic(() => import("@/components/network/SignalMap"), { ssr: false })

interface Place {
  id: string
  name: string
  lat: number
  lng: number
  address: string
  phone: string | null
  website: string | null
  note: string
}
type Home = { lat: number; lng: number; label: string }
type Msg = { role: "user" | "assistant"; content: string }

interface GuideResponse extends GuideTurnView {
  action: "none" | "tour" | "clear" | "use_my_location"
  focus: string | null
  maxMiles: number | null
  center: Home | null
  points: Place[] | null
  error?: string
}

const OPENING: GuideTurnView = {
  say: "I am your guide to this map. Tell me who you want to meet and I will find them.",
  ask: "What are you looking to do?",
  chips: ["Network with GLP-1 clinics near Tampa", "Find specialists to refer to", "Find practices that could send me patients"],
}

function milesBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (d: number) => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 3958.8 * 2 * Math.asin(Math.sqrt(h))
}

const locate = () =>
  new Promise<{ lat: number; lng: number } | null>((resolve) => {
    if (!navigator.geolocation) return resolve(null)
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { timeout: 10000 },
    )
  })

export default function ExploreClient() {
  const [places, setPlaces] = useState<Place[]>([])
  const [home, setHome] = useState<Home | null>(null)
  const [maxMiles, setMaxMiles] = useState<number | null>(null)
  const [turn, setTurn] = useState<GuideTurnView>(OPENING)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lastUser, setLastUser] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // The map fills the screen under the page heading.
  const [mapHeight, setMapHeight] = useState(720)
  useEffect(() => {
    const fit = () => setMapHeight(Math.max(560, window.innerHeight - 130))
    fit()
    window.addEventListener("resize", fit)
    return () => window.removeEventListener("resize", fit)
  }, [])
  const history = useRef<Msg[]>([])
  const controls = useRef<SignalMapControls | null>(null)

  // Distance from the home point drives rank, beam height and color.
  const shown = useMemo(() => {
    const rows = places.map((p) => ({ ...p, miles: home ? milesBetween(home, p) : null }))
    return rows
      .filter((p) => maxMiles == null || p.miles == null || p.miles <= maxMiles)
      .sort((a, b) => (a.miles ?? 0) - (b.miles ?? 0))
  }, [places, home, maxMiles])
  const byId = useMemo(() => new Map(shown.map((p) => [p.id, p])), [shown])
  const points = useMemo<SignalMapPoint[]>(
    () =>
      shown.map((p) => ({
        id: p.id,
        name: p.name,
        subtitle: p.miles != null ? `${p.miles.toFixed(1)} mi away` : undefined,
        lat: p.lat,
        lng: p.lng,
        score: p.miles != null ? Math.round(Math.max(42, Math.min(96, 96 - p.miles * 2.4))) : 70,
      })),
    [shown],
  )

  const stateRef = useRef({ shown, home, selectedId })
  stateRef.current = { shown, home, selectedId }

  const send = useCallback(async (text: string) => {
    const s = stateRef.current
    setBusy(true)
    setError(null)
    setLastUser(text)
    history.current = [...history.current, { role: "user" as const, content: text }].slice(-12)
    try {
      const { data } = await supabase.auth.getSession()
      const session = data.session
      const res = await fetch("/api/network/guide", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({
          messages: history.current,
          state: {
            home: s.home,
            userName: (session?.user?.user_metadata?.full_name as string | undefined) || null,
            selected: s.selectedId ? s.shown.find((p) => p.id === s.selectedId)?.name ?? null : null,
            practices: s.shown.map((p) => ({ name: p.name, miles: p.miles, note: p.note })),
          },
        }),
      })
      const out = (await res.json()) as GuideResponse
      if (!res.ok || out.error) {
        setError(out.error || "The guide hit a problem. Try again.")
        return
      }

      let say = out.say
      let list = s.shown as Place[]
      if (out.points) {
        setPlaces(out.points)
        setMaxMiles(null)
        list = out.points
      }
      if (out.action === "clear") {
        setPlaces([])
        setMaxMiles(null)
        list = []
      }
      if (out.center) setHome(out.center)
      if (out.maxMiles != null && out.maxMiles > 0) setMaxMiles(out.maxMiles)
      if (out.action === "use_my_location") {
        const here = await locate()
        if (here) setHome({ ...here, label: "You" })
        else say = "I could not read your location. Give me a ZIP code instead and I will measure from there."
      }
      if (out.focus) {
        const want = out.focus.toLowerCase()
        const hit = list.find((p) => p.name.toLowerCase() === want) || list.find((p) => p.name.toLowerCase().includes(want))
        if (hit) setTimeout(() => controls.current?.select(hit.id), out.points ? 3200 : 150)
      }
      // Let new practices land and the links draw before the tour takes off.
      if (out.action === "tour" && list.length) setTimeout(() => controls.current?.toggleTour(), out.points ? 3600 : 150)

      setTurn({ say, ask: out.ask, chips: out.chips || [], draft: out.draft })
      history.current = [
        ...history.current,
        { role: "assistant" as const, content: [say, out.draft ? `Draft: ${out.draft}` : "", out.ask].filter(Boolean).join(" ") },
      ].slice(-12)
    } catch {
      setError("The guide could not be reached. Check your connection and try again.")
    } finally {
      setBusy(false)
    }
  }, [])

  return (
    <main className="min-h-screen bg-slate-950 px-3 py-4 sm:px-6 sm:py-6">
      <div className="mx-auto max-w-[1500px]">
        <h1 className="mb-1 text-2xl font-bold text-white">Guided map</h1>
        <p className="mb-4 text-base text-slate-400">Tell the guide who you want to meet. It finds them and flies you there.</p>
        <SignalMap
          points={points}
          center={home}
          centerLabel={home?.label || "You"}
          height={mapHeight}
          bottomInset={240}
          controls={controls}
          onSelect={setSelectedId}
          overlay={
            <MapGuide turn={turn} busy={busy} error={error} lastUser={lastUser} tuckOnMobile={!!selectedId} onSend={send} />
          }
          renderDetail={(point) => {
            const p = byId.get(point.id)
            if (!p) return null
            return (
              <div className="p-4 pr-9">
                <h3 className="text-lg font-bold text-white">{p.name}</h3>
                {p.miles != null && <p className="text-sm font-semibold text-cyan-300">{p.miles.toFixed(1)} miles from {home?.label || "you"}</p>}
                <p className="mt-2 text-base leading-snug text-slate-200">{p.note}</p>
                <div className="mt-3 space-y-2 text-base text-slate-200">
                  <p className="flex items-start gap-2"><MapPin className="mt-1 h-4 w-4 flex-shrink-0 text-cyan-300" />{p.address}</p>
                  {p.phone && (
                    <a href={`tel:${p.phone.replace(/[^\d+]/g, "")}`} className="flex items-center gap-2 hover:text-white">
                      <Phone className="h-4 w-4 flex-shrink-0 text-cyan-300" />{p.phone}
                    </a>
                  )}
                  {p.website && /^https?:\/\//i.test(p.website) && (
                    <a href={p.website} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 hover:text-white">
                      <Globe className="h-4 w-4 flex-shrink-0 text-cyan-300" />
                      <span className="truncate">{p.website.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/.*$/, "")}</span>
                    </a>
                  )}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => send(`Draft an intro message to ${p.name}`)}
                  className="mt-4 w-full rounded-lg bg-cyan-400 px-4 py-2.5 text-base font-bold text-slate-950 hover:bg-cyan-300 disabled:opacity-50"
                >
                  Draft an intro
                </button>
                <p className="mt-3 text-xs text-slate-400">Found by AI web search. Confirm the details before you reach out.</p>
              </div>
            )
          }}
        />
      </div>
    </main>
  )
}

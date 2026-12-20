"use client"

// Signal network map: a tilted 3D night-city map with light-beam markers,
// animated referral links and game-style camera controls.
// Built on MapLibre GL + OpenFreeMap tiles. No Mapbox, no Google, no API key.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { Map as MLMap, GeoJSONSource, MapLayerMouseEvent } from "maplibre-gl"
import {
  Plus,
  Minus,
  Orbit,
  Crosshair,
  Maximize2,
  Minimize2,
  Box,
  Square,
  X,
  ChevronLeft,
  Loader2,
  Search,
} from "lucide-react"
import "maplibre-gl/dist/maplibre-gl.css"
import "./signal-map.css"
import { buildSignalMapStyle } from "@/lib/signal-map-style"

export interface SignalMapPoint {
  id: string
  name: string
  subtitle?: string
  lat: number
  lng: number
  /** 0 to 100. Drives beam height and color. */
  score?: number
}

interface SignalMapProps {
  points: SignalMapPoint[]
  center?: { lat: number; lng: number } | null
  centerLabel?: string
  height?: number
  /** Content of the side panel when a point is selected. */
  renderDetail?: (point: SignalMapPoint) => ReactNode
  className?: string
}

type LngLat = [number, number]
const MAX_LINKS = 80
const ARC_STEPS = 40
const YOU = "__you__"

export function scoreColor(score = 60): string {
  if (score >= 85) return "#34d399"
  if (score >= 70) return "#22d3ee"
  if (score >= 50) return "#60a5fa"
  return "#a78bfa"
}

const LEGEND = [
  { label: "Top match", color: "#34d399" },
  { label: "Strong", color: "#22d3ee" },
  { label: "Good", color: "#60a5fa" },
  { label: "Possible", color: "#a78bfa" },
]

/** Meters per screen pixel at a zoom and latitude (MapLibre uses 512px tiles). */
const metersPerPixel = (zoom: number, lat: number) =>
  (78271.517 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom)

function circlePolygon(lng: number, lat: number, radiusM: number, sides = 14): LngLat[][] {
  const dLat = radiusM / 111320
  const dLng = radiusM / (111320 * Math.cos((lat * Math.PI) / 180))
  const ring: LngLat[] = []
  for (let i = 0; i <= sides; i++) {
    const a = (i / sides) * Math.PI * 2
    ring.push([lng + Math.cos(a) * dLng, lat + Math.sin(a) * dLat])
  }
  return [ring]
}

/** A gently curved line between two places. */
function arc(from: LngLat, to: LngLat, bend = 0.16): LngLat[] {
  const k = Math.cos((from[1] * Math.PI) / 180)
  const dx = (to[0] - from[0]) * k
  const dy = to[1] - from[1]
  const cx = (from[0] + to[0]) / 2 + (-dy * bend) / k
  const cy = (from[1] + to[1]) / 2 + dx * bend
  const out: LngLat[] = []
  for (let i = 0; i <= ARC_STEPS; i++) {
    const t = i / ARC_STEPS
    const u = 1 - t
    out.push([
      u * u * from[0] + 2 * u * t * cx + t * t * to[0],
      u * u * from[1] + 2 * u * t * cy + t * t * to[1],
    ])
  }
  return out
}

/** The first part of a link, so it can be drawn out over time. `p` runs 0 to 1. */
function partial(coords: LngLat[], p: number): LngLat[] {
  if (p >= 1) return coords
  if (p <= 0) return []
  const f = p * (coords.length - 1)
  const k = Math.floor(f)
  const u = f - k
  const out = coords.slice(0, k + 1)
  if (u > 0.001) {
    const a = coords[k]
    const b = coords[k + 1]
    out.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u])
  }
  return out.length >= 2 ? out : []
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
const easeOut = (x: number) => 1 - Math.pow(1 - x, 3)
const LINK_DRAW_MS = 900
const ACTIVE_DRAW_MS = 1500

interface Link { id: string; color: string; coords: LngLat[] }
const linkFeature = (l: Link, coords: LngLat[]): GeoJSON.Feature => ({
  type: "Feature",
  properties: { id: l.id, color: l.color },
  geometry: { type: "LineString", coordinates: coords },
})

const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features })

export default function SignalMap({
  points,
  center,
  centerLabel = "You",
  height = 680,
  renderDetail,
  className = "",
}: SignalMapProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MLMap | null>(null)
  const readoutRef = useRef<HTMLSpanElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)

  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [orbit, setOrbit] = useState(true)
  const [tilted, setTilted] = useState(true)
  const [fullscreen, setFullscreen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [query, setQuery] = useState("")

  const valid = useMemo(
    () =>
      points
        .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0)),
    [points],
  )
  const byId = useMemo(() => new Map(valid.map((p) => [p.id, p])), [valid])
  const selected = selectedId ? byId.get(selectedId) ?? null : null
  const hovered = hoveredId ? byId.get(hoveredId) ?? null : null

  // Live values the animation loop and map handlers read without re-binding.
  const live = useRef({ valid, center, selectedId, orbit, flying: false, reduced: false })
  live.current.valid = valid
  live.current.center = center
  live.current.selectedId = selectedId
  live.current.orbit = orbit

  const links = useMemo(() => {
    if (!center) return [] as Link[]
    return valid.slice(0, MAX_LINKS).map((p, i) => ({
      id: p.id,
      color: scoreColor(p.score),
      coords: arc([center.lng, center.lat], [p.lng, p.lat], i % 2 ? 0.16 : -0.16),
    }))
  }, [valid, center])
  const linksRef = useRef(links)
  linksRef.current = links

  const ranked = useMemo(() => valid.map((p, i) => ({ p, rank: i + 1 })), [valid])
  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return ranked
    return ranked.filter(({ p }) => p.name.toLowerCase().includes(q) || (p.subtitle ?? "").toLowerCase().includes(q))
  }, [ranked, query])

  // Link drawing: links draw out from the center one by one, and the selected
  // practice's link draws again in white while the camera flies to it.
  const anim = useRef({ revealing: false, revealAt: 0, activeId: null as string | null, activeAt: 0, activeDone: true })
  const startReveal = useCallback((delayMs: number) => {
    if (live.current.reduced) return
    anim.current.revealing = true
    anim.current.revealAt = performance.now() + delayMs
  }, [])

  const sidePadding = useCallback(() => {
    const w = wrapRef.current?.clientWidth ?? 0
    return w >= 900 ? { top: 0, bottom: 0, left: 0, right: 380 } : { top: 0, bottom: 260, left: 0, right: 0 }
  }, [])

  /** Light beams are rebuilt as you zoom so they stay the same size on screen. */
  const rebuildBeams = useCallback(() => {
    const map = mapRef.current
    if (!map || !map.getSource("sm-beams")) return
    const { valid, center, selectedId } = live.current
    const zoom = map.getZoom()
    const feats: GeoJSON.Feature[] = []
    const add = (id: string, lng: number, lat: number, color: string, px: number, widthPx: number, kind: string) => {
      const mpp = metersPerPixel(zoom, lat)
      feats.push({
        type: "Feature",
        properties: { id, color, height: px * mpp, kind },
        geometry: { type: "Polygon", coordinates: circlePolygon(lng, lat, widthPx * mpp) },
      })
    }
    for (const p of valid) {
      const isSel = p.id === selectedId
      const px = (46 + (p.score ?? 60) * 0.9) * (isSel ? 1.6 : 1)
      const color = isSel ? "#ffffff" : scoreColor(p.score)
      add(p.id, p.lng, p.lat, color, px, isSel ? 3.4 : 2.2, "core")
      add(p.id, p.lng, p.lat, scoreColor(p.score), px * 0.82, isSel ? 10 : 6.5, "halo")
    }
    if (center) {
      add(YOU, center.lng, center.lat, "#ffffff", 190, 3, "core")
      add(YOU, center.lng, center.lat, "#60a5fa", 150, 9, "halo")
    }
    ;(map.getSource("sm-beams") as GeoJSONSource).setData(fc(feats))
  }, [])

  const syncData = useCallback(() => {
    const map = mapRef.current
    if (!map || !map.getSource("sm-points")) return
    const { valid, center } = live.current
    const pts: GeoJSON.Feature[] = valid.map((p) => ({
      type: "Feature",
      properties: { id: p.id, name: p.name, color: scoreColor(p.score), score: p.score ?? 0 },
      geometry: { type: "Point", coordinates: [p.lng, p.lat] },
    }))
    ;(map.getSource("sm-points") as GeoJSONSource).setData(fc(pts))
    ;(map.getSource("sm-you") as GeoJSONSource).setData(
      fc(
        center
          ? [{ type: "Feature", properties: { name: centerLabel }, geometry: { type: "Point", coordinates: [center.lng, center.lat] } }]
          : [],
      ),
    )
    // While links are drawing in, the animation loop fills this source.
    ;(map.getSource("sm-links") as GeoJSONSource).setData(
      fc(anim.current.revealing ? [] : linksRef.current.map((l) => linkFeature(l, l.coords))),
    )
    const active = anim.current.activeId ? linksRef.current.find((l) => l.id === anim.current.activeId) : null
    if (anim.current.activeDone || !active) {
      ;(map.getSource("sm-active") as GeoJSONSource).setData(fc(active ? [linkFeature(active, active.coords)] : []))
    }
    rebuildBeams()
  }, [centerLabel, rebuildBeams])

  const flyHome = useCallback((intro = false) => {
    const map = mapRef.current
    if (!map) return
    const { valid, center, reduced } = live.current
    const coords: LngLat[] = valid.map((p) => [p.lng, p.lat])
    if (center) coords.push([center.lng, center.lat])
    if (!coords.length) return
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const [x, y] of coords) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minY = Math.min(minY, y); maxY = Math.max(maxY, y)
    }
    const cam = map.cameraForBounds([[minX, minY], [maxX, maxY]], { padding: 90, maxZoom: 14.5 })
    live.current.flying = true
    map.once("moveend", () => { live.current.flying = false })
    map.flyTo({
      center: cam?.center ?? coords[0],
      // Tilting the camera shows more ground, so pull in slightly.
      zoom: Math.min((cam?.zoom ?? 12) + 0.35, 15),
      pitch: 58,
      bearing: -18,
      padding: { top: 0, bottom: 0, left: 0, right: 0 },
      duration: reduced ? 0 : intro ? 4200 : 1800,
      essential: true,
    })
  }, [])

  const select = useCallback((id: string | null) => {
    setSelectedId(id)
    live.current.selectedId = id
    rebuildBeams()
    const map = mapRef.current
    if (!map) return
    map.setFilter("sm-selected-ring", ["==", ["get", "id"], id ?? ""])
    const link = id ? linksRef.current.find((l) => l.id === id) ?? null : null
    const an = anim.current
    an.activeId = link ? link.id : null
    an.activeAt = performance.now()
    an.activeDone = !link || live.current.reduced
    ;(map.getSource("sm-active") as GeoJSONSource | undefined)?.setData(
      fc(link && live.current.reduced ? [linkFeature(link, link.coords)] : []),
    )
    const p = id ? live.current.valid.find((v) => v.id === id) : null
    if (!p) return
    live.current.flying = true
    map.once("moveend", () => { live.current.flying = false })
    map.flyTo({
      center: [p.lng, p.lat],
      zoom: Math.max(map.getZoom(), 15.6),
      pitch: 66,
      bearing: map.getBearing() + 50,
      padding: sidePadding(),
      duration: live.current.reduced ? 0 : 2600,
      essential: true,
    })
  }, [rebuildBeams, sidePadding])

  // Build the map once.
  useEffect(() => {
    let cancelled = false
    let raf = 0
    let map: MLMap | null = null
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    live.current.reduced = reduced
    if (reduced) setOrbit(false)

    ;(async () => {
      try {
        const maplibregl = (await import("maplibre-gl")).default
        if (cancelled || !containerRef.current) return
        const { center, valid } = live.current
        const start: LngLat = center ? [center.lng, center.lat] : valid[0] ? [valid[0].lng, valid[0].lat] : [-98.58, 39.83]
        map = new maplibregl.Map({
          container: containerRef.current,
          style: buildSignalMapStyle(),
          center: start,
          zoom: center || valid[0] ? 8.2 : 3.4,
          pitch: 0,
          bearing: 0,
          maxPitch: 78,
          minZoom: 2.5,
          attributionControl: { compact: true },
          canvasContextAttributes: { antialias: true },
        })
        mapRef.current = map
        map.on("error", (e) => {
          // Tile hiccups are fine; a dead WebGL context is not.
          if (String(e?.error?.message || "").toLowerCase().includes("webgl")) setFailed(true)
        })

        map.on("load", () => {
          if (cancelled || !map) return
          const empty = fc([])
          map.addSource("sm-links", { type: "geojson", data: empty, lineMetrics: true })
          map.addSource("sm-active", { type: "geojson", data: empty })
          map.addSource("sm-pulses", { type: "geojson", data: empty })
          map.addSource("sm-points", { type: "geojson", data: empty })
          map.addSource("sm-you", { type: "geojson", data: empty })
          map.addSource("sm-beams", { type: "geojson", data: empty })

          // Referral links: soft glow, thin core, and a brighter line for the selected practice.
          map.addLayer({
            id: "sm-link-glow", type: "line", source: "sm-links",
            layout: { "line-cap": "round" },
            paint: { "line-color": ["get", "color"], "line-width": 7, "line-blur": 7, "line-opacity": 0.22 },
          })
          map.addLayer({
            id: "sm-link", type: "line", source: "sm-links",
            layout: { "line-cap": "round" },
            paint: {
              "line-width": 1.4,
              "line-gradient": [
                "interpolate", ["linear"], ["line-progress"],
                0, "rgba(255,255,255,0.75)", 0.25, "rgba(96,165,250,0.5)", 1, "rgba(34,211,238,0.18)",
              ],
            },
          })
          map.addLayer({
            id: "sm-link-active", type: "line", source: "sm-active",
            layout: { "line-cap": "round" },
            paint: { "line-color": "#ffffff", "line-width": 3, "line-blur": 1, "line-opacity": 0.95 },
          })
          // Signals travelling along each link.
          map.addLayer({
            id: "sm-pulse-glow", type: "circle", source: "sm-pulses",
            paint: { "circle-radius": 9, "circle-blur": 1, "circle-color": ["get", "color"], "circle-opacity": 0.75, "circle-pitch-alignment": "map" },
          })
          map.addLayer({
            id: "sm-pulse", type: "circle", source: "sm-pulses",
            paint: { "circle-radius": 2.4, "circle-color": "#ffffff", "circle-pitch-alignment": "map" },
          })

          // Ground rings under every practice (two expanding ripples).
          for (const id of ["sm-ring-a", "sm-ring-b"]) {
            map.addLayer({
              id, type: "circle", source: "sm-points",
              paint: {
                "circle-radius": 10, "circle-color": "rgba(0,0,0,0)",
                "circle-stroke-color": ["get", "color"], "circle-stroke-width": 1.6, "circle-stroke-opacity": 0.6,
                "circle-pitch-alignment": "map",
              },
            })
          }
          map.addLayer({
            id: "sm-selected-ring", type: "circle", source: "sm-points",
            filter: ["==", ["get", "id"], ""],
            paint: {
              "circle-radius": 26, "circle-color": "rgba(255,255,255,0.08)",
              "circle-stroke-color": "#ffffff", "circle-stroke-width": 2.5, "circle-pitch-alignment": "map",
            },
          })
          map.addLayer({
            id: "sm-base-glow", type: "circle", source: "sm-points",
            paint: { "circle-radius": 20, "circle-blur": 1, "circle-color": ["get", "color"], "circle-opacity": 0.55, "circle-pitch-alignment": "map" },
          })
          map.addLayer({
            id: "sm-you-glow", type: "circle", source: "sm-you",
            paint: { "circle-radius": 34, "circle-blur": 1, "circle-color": "#3b82f6", "circle-opacity": 0.6, "circle-pitch-alignment": "map" },
          })
          map.addLayer({
            id: "sm-you-ring", type: "circle", source: "sm-you",
            paint: {
              "circle-radius": 16, "circle-color": "rgba(0,0,0,0)",
              "circle-stroke-color": "#ffffff", "circle-stroke-width": 2, "circle-stroke-opacity": 0.8, "circle-pitch-alignment": "map",
            },
          })

          // Light beams.
          map.addLayer({
            id: "sm-beam-halo", type: "fill-extrusion", source: "sm-beams",
            filter: ["==", ["get", "kind"], "halo"],
            paint: { "fill-extrusion-color": ["get", "color"], "fill-extrusion-height": ["get", "height"], "fill-extrusion-opacity": 0.16, "fill-extrusion-vertical-gradient": false },
          })
          map.addLayer({
            id: "sm-beam-core", type: "fill-extrusion", source: "sm-beams",
            filter: ["==", ["get", "kind"], "core"],
            paint: { "fill-extrusion-color": ["get", "color"], "fill-extrusion-height": ["get", "height"], "fill-extrusion-opacity": 0.82, "fill-extrusion-vertical-gradient": false },
          })

          // Clickable dot + name on top of everything.
          map.addLayer({
            id: "sm-dot", type: "circle", source: "sm-points",
            paint: { "circle-radius": 6, "circle-color": ["get", "color"], "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 },
          })
          map.addLayer({
            id: "sm-you-dot", type: "circle", source: "sm-you",
            paint: { "circle-radius": 8, "circle-color": "#2563eb", "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 },
          })
          map.addLayer({
            id: "sm-label", type: "symbol", source: "sm-points", minzoom: 11.5,
            layout: {
              "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 13,
              "text-offset": [0, 1.2], "text-anchor": "top", "text-max-width": 11,
              "symbol-sort-key": ["-", 100, ["get", "score"]],
            },
            paint: { "text-color": "#f1f5f9", "text-halo-color": "#020617", "text-halo-width": 2 },
          })
          map.addLayer({
            id: "sm-you-label", type: "symbol", source: "sm-you",
            layout: {
              "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 14,
              "text-offset": [0, 1.3], "text-anchor": "top", "text-allow-overlap": true,
            },
            paint: { "text-color": "#ffffff", "text-halo-color": "#1d4ed8", "text-halo-width": 2 },
          })

          startReveal(1700)
          syncData()
          setReady(true)
          flyHome(true)
        })

        // Pointer interaction.
        const HIT = ["sm-dot", "sm-base-glow"]
        const onMove = (e: MapLayerMouseEvent) => {
          const id = e.features?.[0]?.properties?.id as string | undefined
          if (!id || !map) return
          map.getCanvas().style.cursor = "pointer"
          setHoveredId(id)
          if (tipRef.current) tipRef.current.style.transform = `translate(${e.point.x + 16}px, ${e.point.y - 12}px)`
        }
        const onLeave = () => {
          if (map) map.getCanvas().style.cursor = ""
          setHoveredId(null)
        }
        for (const layer of HIT) {
          map.on("mousemove", layer, onMove)
          map.on("mouseleave", layer, onLeave)
        }
        map.on("click", (e) => {
          if (!map) return
          const hit = map.queryRenderedFeatures(e.point, { layers: HIT })[0]
          selectRef.current(hit ? (hit.properties?.id as string) : null)
        })
        // Any hands-on camera move stops the auto-orbit.
        const stopOrbit = () => setOrbit(false)
        map.on("dragstart", stopOrbit)
        map.on("wheel", stopOrbit)
        map.on("touchstart", stopOrbit)

        let beamQueued = false
        map.on("zoom", () => {
          if (beamQueued) return
          beamQueued = true
          requestAnimationFrame(() => { beamQueued = false; rebuildBeamsRef.current() })
        })
        map.on("move", () => {
          if (!map || !readoutRef.current) return
          const c = map.getCenter()
          readoutRef.current.textContent =
            `${c.lat.toFixed(4)}°, ${c.lng.toFixed(4)}°  ·  zoom ${map.getZoom().toFixed(1)}  ·  heading ${Math.round((map.getBearing() + 360) % 360)}°`
        })

        // Animation loop: ripples, travelling signals, slow orbit.
        let last = performance.now()
        let frame = 0
        const tick = (now: number) => {
          raf = requestAnimationFrame(tick)
          const dt = Math.min(now - last, 100) / 1000
          last = now
          if (!map || document.hidden || !map.getLayer("sm-ring-a")) return
          const s = live.current
          if (s.orbit && !s.flying && !s.reduced) {
            map.setBearing(map.getBearing() + dt * (s.selectedId ? 5 : 2.2))
          }
          if (s.reduced) return
          const ls = linksRef.current
          const an = anim.current
          const stagger = Math.min(45, 2600 / Math.max(ls.length, 1))
          const drawn = (i: number) =>
            an.revealing ? clamp01((now - an.revealAt - i * stagger) / LINK_DRAW_MS) : 1
          if (an.revealing) {
            const feats: GeoJSON.Feature[] = []
            let done = true
            for (let i = 0; i < ls.length; i++) {
              const p = drawn(i)
              if (p < 1) done = false
              const coords = partial(ls[i].coords, easeOut(p))
              if (coords.length) feats.push(linkFeature(ls[i], coords))
            }
            ;(map.getSource("sm-links") as GeoJSONSource | undefined)?.setData(fc(feats))
            if (done) an.revealing = false
          }
          if (an.activeId && !an.activeDone) {
            const l = ls.find((x) => x.id === an.activeId)
            const p = clamp01((now - an.activeAt) / ACTIVE_DRAW_MS)
            const coords = l ? partial(l.coords, easeOut(p)) : []
            ;(map.getSource("sm-active") as GeoJSONSource | undefined)?.setData(fc(l && coords.length ? [linkFeature(l, coords)] : []))
            if (p >= 1 || !l) an.activeDone = true
          }
          const t = now / 1000
          const a = (t % 2.6) / 2.6
          const b = ((t + 1.3) % 2.6) / 2.6
          map.setPaintProperty("sm-ring-a", "circle-radius", 8 + a * 30)
          map.setPaintProperty("sm-ring-a", "circle-stroke-opacity", 0.75 * (1 - a))
          map.setPaintProperty("sm-ring-b", "circle-radius", 8 + b * 30)
          map.setPaintProperty("sm-ring-b", "circle-stroke-opacity", 0.75 * (1 - b))
          map.setPaintProperty("sm-you-ring", "circle-radius", 14 + a * 40)
          map.setPaintProperty("sm-you-ring", "circle-stroke-opacity", 0.9 * (1 - a))
          if (frame++ % 2 === 0) {
            const feats: GeoJSON.Feature[] = []
            for (let i = 0; i < ls.length; i++) {
              if (drawn(i) < 1) continue
              const f = ((t * 0.28 + i * 0.137) % 1) * ARC_STEPS
              const k = Math.floor(f)
              const p0 = ls[i].coords[k]
              const p1 = ls[i].coords[Math.min(k + 1, ARC_STEPS)]
              const u = f - k
              feats.push({
                type: "Feature",
                properties: { color: ls[i].color },
                geometry: { type: "Point", coordinates: [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u] },
              })
            }
            ;(map.getSource("sm-pulses") as GeoJSONSource | undefined)?.setData(fc(feats))
          }
        }
        raf = requestAnimationFrame(tick)
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()

    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
      map?.remove()
      mapRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Handlers bound once inside the map read the latest callbacks through refs.
  const selectRef = useRef(select)
  selectRef.current = select
  const rebuildBeamsRef = useRef(rebuildBeams)
  rebuildBeamsRef.current = rebuildBeams

  // New data from the page: redraw and re-frame.
  const dataKey = useMemo(
    () => valid.map((p) => p.id).join("|") + (center ? `@${center.lat},${center.lng}` : ""),
    [valid, center],
  )
  const firstData = useRef(true)
  useEffect(() => {
    if (!ready) return
    if (firstData.current) { firstData.current = false; return }
    startReveal(500)
    syncData()
    flyHome()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataKey, ready])

  useEffect(() => {
    const onFs = () => setFullscreen(document.fullscreenElement === wrapRef.current)
    document.addEventListener("fullscreenchange", onFs)
    return () => document.removeEventListener("fullscreenchange", onFs)
  }, [])

  const toggleTilt = () => {
    const map = mapRef.current
    if (!map) return
    const next = !tilted
    setTilted(next)
    if (!next) setOrbit(false)
    map.easeTo({ pitch: next ? 60 : 0, bearing: next ? map.getBearing() : 0, duration: 900 })
  }
  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else wrapRef.current?.requestFullscreen?.()
  }
  const reset = () => {
    select(null)
    setTilted(true)
    flyHome()
  }

  if (failed) {
    return (
      <div className={`rounded-2xl border border-slate-700 bg-slate-800/50 p-12 text-center ${className}`}>
        <h3 className="text-xl font-bold text-white mb-2">The 3D map could not start</h3>
        <p className="text-slate-400 text-base">
          Your browser has 3D graphics turned off. Use list view, or try another browser.
        </p>
      </div>
    )
  }

  return (
    <div
      ref={wrapRef}
      className={`signal-map relative overflow-hidden rounded-2xl border border-cyan-400/25 bg-[#040813] ${className}`}
      style={{ height: fullscreen ? "100vh" : height }}
    >
      {/* MapLibre's own CSS forces position: relative, so size this with width and height. */}
      <div ref={containerRef} style={{ width: "100%", height: "100%" }} />

      {/* Screen effects */}
      <div className="sm-vignette" aria-hidden />
      <div className="sm-scan" aria-hidden />
      <span className="sm-corner sm-tl" aria-hidden />
      <span className="sm-corner sm-tr" aria-hidden />
      <span className="sm-corner sm-bl" aria-hidden />
      <span className="sm-corner sm-br" aria-hidden />

      {!ready && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#040813]">
          <Loader2 className="h-8 w-8 animate-spin text-cyan-400" />
          <p className="text-sm font-semibold uppercase tracking-[0.25em] text-cyan-300/80">Loading your network</p>
        </div>
      )}

      {/* Top status bar */}
      <div className="pointer-events-none absolute left-0 right-0 top-0 z-10 flex items-start justify-between gap-3 p-3 sm:p-4">
        <div className="sm-panel pointer-events-auto flex items-center gap-3 px-3 py-2">
          <button
            type="button"
            onClick={() => setListOpen((v) => !v)}
            className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-cyan-200 hover:text-white"
            aria-expanded={listOpen}
          >
            {listOpen ? <ChevronLeft className="h-4 w-4" /> : <Search className="h-4 w-4" />}
            <span className="sm-live-dot" />
            {valid.length} {valid.length === 1 ? "practice" : "practices"} in range
          </button>
        </div>
        <div className="sm-panel hidden px-3 py-2 md:block">
          <span ref={readoutRef} className="font-mono text-xs text-cyan-200/80">
            Locating
          </span>
        </div>
      </div>

      {/* Practice list */}
      {listOpen && (
        <div className="sm-panel absolute bottom-16 left-3 top-16 z-10 flex w-[min(300px,calc(100%-1.5rem))] flex-col sm:left-4">
          <p className="border-b border-cyan-400/20 px-3 py-2 text-xs font-bold uppercase tracking-[0.2em] text-cyan-300/80">
            Ranked by match
          </p>
          <form
            className="flex items-center gap-2 border-b border-cyan-400/20 px-3 py-2"
            onSubmit={(e) => {
              e.preventDefault()
              const first = results[0]
              if (!first) return
              select(first.p.id)
              if ((wrapRef.current?.clientWidth ?? 0) < 900) setListOpen(false)
            }}
          >
            <Search className="h-4 w-4 flex-shrink-0 text-cyan-300/80" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a practice"
              aria-label="Find a practice"
              autoFocus={(wrapRef.current?.clientWidth ?? 0) >= 900}
              className="w-full bg-transparent text-base text-white placeholder:text-slate-500 focus:outline-none"
            />
          </form>
          <div className="sm-scroll flex-1 overflow-y-auto p-1.5">
            {results.length === 0 && (
              <p className="px-2.5 py-3 text-sm text-slate-400">No practice matches that name.</p>
            )}
            {results.map(({ p, rank }) => (
              <button
                key={p.id}
                type="button"
                onClick={() => { select(p.id); if ((wrapRef.current?.clientWidth ?? 0) < 900) setListOpen(false) }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                  p.id === selectedId ? "bg-cyan-400/15" : "hover:bg-white/5"
                }`}
              >
                <span className="w-5 font-mono text-xs text-slate-500">{rank}</span>
                <span className="h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ background: scoreColor(p.score), boxShadow: `0 0 8px ${scoreColor(p.score)}` }} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-white">{p.name}</span>
                  {p.subtitle && <span className="block truncate text-xs text-slate-400">{p.subtitle}</span>}
                </span>
                {p.score != null && <span className="font-mono text-xs font-bold text-cyan-300">{Math.round(p.score)}</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Hover tag */}
      <div ref={tipRef} className={`sm-tip ${hovered && hovered.id !== selectedId ? "opacity-100" : "opacity-0"}`}>
        {hovered && (
          <>
            <span className="block text-sm font-bold text-white">{hovered.name}</span>
            {hovered.subtitle && <span className="block text-xs text-cyan-200/80">{hovered.subtitle}</span>}
          </>
        )}
      </div>

      {/* Selected practice */}
      {selected && (
        <div className="sm-panel sm-detail sm-scroll absolute z-10 overflow-y-auto">
          <button
            type="button"
            onClick={() => select(null)}
            aria-label="Close"
            className="absolute right-2 top-2 z-10 rounded-md p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
          {renderDetail ? (
            renderDetail(selected)
          ) : (
            <div className="p-4 pr-9">
              <h3 className="text-lg font-bold text-white">{selected.name}</h3>
              {selected.subtitle && <p className="text-sm text-slate-300">{selected.subtitle}</p>}
            </div>
          )}
        </div>
      )}

      {/* Legend */}
      <div className="sm-panel absolute bottom-3 left-3 z-10 hidden items-center gap-3 px-3 py-2 sm:left-4 sm:flex">
        {LEGEND.map((l) => (
          <span key={l.label} className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: l.color, boxShadow: `0 0 8px ${l.color}` }} />
            {l.label}
          </span>
        ))}
      </div>

      {/* Camera controls */}
      <div className="absolute bottom-10 right-3 z-10 flex flex-col gap-1.5 sm:right-4">
        <CtrlButton label="Zoom in" onClick={() => mapRef.current?.zoomIn()}><Plus className="h-4 w-4" /></CtrlButton>
        <CtrlButton label="Zoom out" onClick={() => mapRef.current?.zoomOut()}><Minus className="h-4 w-4" /></CtrlButton>
        <CtrlButton label={orbit ? "Stop orbit" : "Orbit camera"} active={orbit} onClick={() => { if (!tilted) toggleTilt(); setOrbit((v) => !v) }}>
          <Orbit className="h-4 w-4" />
        </CtrlButton>
        <CtrlButton label={tilted ? "Flat view" : "3D view"} onClick={toggleTilt}>
          {tilted ? <Square className="h-4 w-4" /> : <Box className="h-4 w-4" />}
        </CtrlButton>
        <CtrlButton label="Show everyone" onClick={reset}><Crosshair className="h-4 w-4" /></CtrlButton>
        <CtrlButton label={fullscreen ? "Exit full screen" : "Full screen"} onClick={toggleFullscreen}>
          {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </CtrlButton>
      </div>
    </div>
  )
}

function CtrlButton({
  label,
  onClick,
  active,
  children,
}: {
  label: string
  onClick: () => void
  active?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`sm-ctrl ${active ? "sm-ctrl-on" : ""}`}
    >
      {children}
    </button>
  )
}

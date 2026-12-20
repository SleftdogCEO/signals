// Night-city map style for the Signal network map.
// Tiles: OpenFreeMap (OpenStreetMap data, OpenMapTiles schema). No API key, no Mapbox.
import type { StyleSpecification, LayerSpecification } from "maplibre-gl"

const SRC = "omt"
const FONT_BOLD = ["Noto Sans Bold"]
const FONT_REG = ["Noto Sans Regular"]

const C = {
  void: "#040813",
  land: "#070d1c",
  residential: "#0a1224",
  park: "#08241f",
  wood: "#07201c",
  water: "#041a33",
  waterEdge: "#1fb6ff",
  minor: "#27456f",
  mid: "#3b82f6",
  major: "#22d3ee",
  motorway: "#fbbf24",
  rail: "#64748b",
  label: "#a5d8ff",
  labelDim: "#6f8fb5",
  halo: "#030712",
}

type Filter = LayerSpecification extends { filter?: infer F } ? F : never

const roadClass = (...classes: string[]) =>
  ["all", ["in", ["get", "class"], ["literal", classes]], ["!=", ["get", "brunnel"], "tunnel"]] as unknown as Filter

/** A road drawn twice: a wide blurred glow underneath and a thin bright core on top. */
function neonRoad(
  id: string,
  filter: Filter,
  color: string,
  minzoom: number,
  width: [number, number][],
  glow: number,
): LayerSpecification[] {
  const w = (mult: number) =>
    ["interpolate", ["exponential", 1.6], ["zoom"], ...width.flatMap(([z, v]) => [z, v * mult])] as unknown as number
  return [
    {
      id: `${id}-glow`,
      type: "line",
      source: SRC,
      "source-layer": "transportation",
      minzoom,
      filter,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": color, "line-width": w(4.5), "line-blur": w(4), "line-opacity": glow },
    },
    {
      id: `${id}-core`,
      type: "line",
      source: SRC,
      "source-layer": "transportation",
      minzoom,
      filter,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": color, "line-width": w(1), "line-opacity": 0.9 },
    },
  ]
}

export function buildSignalMapStyle(): StyleSpecification {
  const layers: LayerSpecification[] = [
    { id: "bg", type: "background", paint: { "background-color": C.land } },
    {
      id: "residential",
      type: "fill",
      source: SRC,
      "source-layer": "landuse",
      filter: ["in", ["get", "class"], ["literal", ["residential", "suburb", "neighbourhood", "commercial", "retail"]]],
      paint: { "fill-color": C.residential },
    },
    {
      id: "industrial",
      type: "fill",
      source: SRC,
      "source-layer": "landuse",
      filter: ["in", ["get", "class"], ["literal", ["industrial", "railway"]]],
      paint: { "fill-color": "#0c1322" },
    },
    {
      id: "hospital-grounds",
      type: "fill",
      source: SRC,
      "source-layer": "landuse",
      filter: ["==", ["get", "class"], "hospital"],
      paint: { "fill-color": "#1a1030", "fill-outline-color": "#a78bfa" },
    },
    {
      id: "wood",
      type: "fill",
      source: SRC,
      "source-layer": "landcover",
      filter: ["in", ["get", "class"], ["literal", ["wood", "grass", "wetland", "farmland"]]],
      paint: { "fill-color": C.wood, "fill-opacity": 0.8 },
    },
    {
      id: "park",
      type: "fill",
      source: SRC,
      "source-layer": "park",
      paint: { "fill-color": C.park, "fill-opacity": 0.85 },
    },
    {
      id: "park-edge",
      type: "line",
      source: SRC,
      "source-layer": "park",
      minzoom: 11,
      paint: { "line-color": "#10b981", "line-opacity": 0.22, "line-width": 1 },
    },
    { id: "water", type: "fill", source: SRC, "source-layer": "water", paint: { "fill-color": C.water } },
    {
      id: "water-shore-glow",
      type: "line",
      source: SRC,
      "source-layer": "water",
      paint: {
        "line-color": C.waterEdge,
        "line-opacity": 0.28,
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 2, 14, 9],
        "line-blur": ["interpolate", ["linear"], ["zoom"], 6, 2, 14, 8],
      },
    },
    {
      id: "water-shore",
      type: "line",
      source: SRC,
      "source-layer": "water",
      paint: { "line-color": C.waterEdge, "line-opacity": 0.55, "line-width": 0.8 },
    },
    {
      id: "waterway",
      type: "line",
      source: SRC,
      "source-layer": "waterway",
      paint: { "line-color": "#0b3b66", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.5, 16, 4] },
    },
    {
      id: "runway",
      type: "line",
      source: SRC,
      "source-layer": "aeroway",
      minzoom: 10,
      filter: ["in", ["get", "class"], ["literal", ["runway", "taxiway"]]],
      paint: {
        "line-color": "#e2e8f0",
        "line-opacity": 0.16,
        "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], 10, 1, 16, 14],
      },
    },
    {
      id: "paths",
      type: "line",
      source: SRC,
      "source-layer": "transportation",
      minzoom: 14.5,
      filter: roadClass("path", "track"),
      paint: { "line-color": "#1f3a5f", "line-width": 1, "line-dasharray": [2, 2] },
    },
    ...neonRoad("road-minor", roadClass("minor", "service"), C.minor, 12, [[12, 0.4], [16, 2.2], [20, 12]], 0.12),
    ...neonRoad("road-mid", roadClass("secondary", "tertiary"), C.mid, 9, [[9, 0.5], [14, 1.8], [20, 16]], 0.22),
    ...neonRoad("road-major", roadClass("primary", "trunk"), C.major, 7, [[7, 0.5], [14, 2.4], [20, 20]], 0.3),
    ...neonRoad("road-motorway", roadClass("motorway"), C.motorway, 5, [[5, 0.6], [14, 3], [20, 24]], 0.34),
    {
      id: "rail",
      type: "line",
      source: SRC,
      "source-layer": "transportation",
      minzoom: 11,
      filter: ["in", ["get", "class"], ["literal", ["rail", "transit"]]],
      paint: { "line-color": C.rail, "line-opacity": 0.5, "line-width": 1, "line-dasharray": [4, 3] },
    },
    {
      id: "building-footprint",
      type: "line",
      source: SRC,
      "source-layer": "building",
      minzoom: 14,
      paint: { "line-color": "#38bdf8", "line-opacity": 0.22, "line-width": 0.8 },
    },
    {
      id: "building-3d",
      type: "fill-extrusion",
      source: SRC,
      "source-layer": "building",
      minzoom: 13,
      paint: {
        "fill-extrusion-color": [
          "interpolate",
          ["linear"],
          ["coalesce", ["get", "render_height"], 6],
          0, "#101c36",
          15, "#17305a",
          40, "#1f4d8f",
          90, "#2b79c9",
          200, "#5cc8ff",
        ],
        "fill-extrusion-height": [
          "interpolate", ["linear"], ["zoom"],
          13, 0,
          14.2, ["coalesce", ["get", "render_height"], 6],
        ],
        "fill-extrusion-base": [
          "interpolate", ["linear"], ["zoom"],
          13, 0,
          14.2, ["coalesce", ["get", "render_min_height"], 0],
        ],
        "fill-extrusion-vertical-gradient": true,
        "fill-extrusion-opacity": 0.92,
      },
    },
    {
      id: "road-label",
      type: "symbol",
      source: SRC,
      "source-layer": "transportation_name",
      minzoom: 13.5,
      layout: {
        "symbol-placement": "line",
        "text-field": ["coalesce", ["get", "name_en"], ["get", "name"]],
        "text-font": FONT_REG,
        "text-size": ["interpolate", ["linear"], ["zoom"], 13.5, 11, 18, 14],
        "text-letter-spacing": 0.08,
      },
      paint: { "text-color": C.labelDim, "text-halo-color": C.halo, "text-halo-width": 1.6 },
    },
    {
      id: "water-label",
      type: "symbol",
      source: SRC,
      "source-layer": "water_name",
      minzoom: 8,
      layout: {
        "text-field": ["coalesce", ["get", "name_en"], ["get", "name"]],
        "text-font": FONT_REG,
        "text-size": 12,
        "text-letter-spacing": 0.25,
        "text-transform": "uppercase",
        "text-max-width": 7,
      },
      paint: { "text-color": "#3f8fc7", "text-halo-color": C.halo, "text-halo-width": 1.2 },
    },
    {
      id: "place-small",
      type: "symbol",
      source: SRC,
      "source-layer": "place",
      minzoom: 10.5,
      filter: ["in", ["get", "class"], ["literal", ["suburb", "neighbourhood", "village", "hamlet", "quarter"]]],
      layout: {
        "text-field": ["coalesce", ["get", "name_en"], ["get", "name"]],
        "text-font": FONT_REG,
        "text-size": ["interpolate", ["linear"], ["zoom"], 10.5, 11, 16, 14],
        "text-letter-spacing": 0.18,
        "text-transform": "uppercase",
        "text-max-width": 8,
      },
      paint: { "text-color": C.labelDim, "text-halo-color": C.halo, "text-halo-width": 1.6 },
    },
    {
      id: "place-city",
      type: "symbol",
      source: SRC,
      "source-layer": "place",
      filter: ["in", ["get", "class"], ["literal", ["city", "town"]]],
      layout: {
        "text-field": ["coalesce", ["get", "name_en"], ["get", "name"]],
        "text-font": FONT_BOLD,
        "text-size": [
          "interpolate", ["linear"], ["zoom"],
          5, ["match", ["get", "class"], "city", 12, 0],
          9, ["match", ["get", "class"], "city", 16, 12],
          14, ["match", ["get", "class"], "city", 22, 16],
        ],
        "text-letter-spacing": 0.22,
        "text-transform": "uppercase",
        "text-max-width": 8,
      },
      paint: { "text-color": C.label, "text-halo-color": C.halo, "text-halo-width": 2 },
    },
  ]

  return {
    version: 8,
    name: "Signal Night",
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: {
      [SRC]: { type: "vector", url: "https://tiles.openfreemap.org/planet" },
    },
    sky: {
      "sky-color": "#020617",
      "horizon-color": "#0e4a86",
      "fog-color": "#06142b",
      "sky-horizon-blend": 0.7,
      "horizon-fog-blend": 0.75,
      "fog-ground-blend": 0.55,
      "atmosphere-blend": 0,
    },
    light: { anchor: "viewport", color: "#a9d3ff", intensity: 0.55, position: [1.4, 215, 38] },
    layers,
  }
}

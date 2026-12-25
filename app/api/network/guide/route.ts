import { NextRequest, NextResponse } from "next/server"
import OpenAI from "openai"
import { supabase } from "@/lib/supabase"

// Map guide. The guide keeps asking the user what they are looking to do, turns
// the answer into a real search for practices, and tells the map what to show.
//
// Two model calls at most per turn:
//   1. Read the conversation and decide what to do (structured output).
//   2. If a search is needed, find real practices with web search, then place
//      them with the free US Census geocoder (OSM Nominatim for the misses).

export const maxDuration = 60

// The small model skipped searches it should have run, so the turn uses the full one.
const MODEL = "gpt-4.1"
const SEARCH_MODEL = "gpt-4.1-mini"
const MAX_PLACES = 20
const MAX_RANGE_MILES = 60

type Coords = { lat: number; lng: number }

interface GuideTurn {
  say: string
  ask: string
  chips: string[]
  search: { what: string; where: string } | null
  center: string | null
  action: "none" | "tour" | "clear" | "use_my_location"
  focus: string | null
  maxMiles: number | null
  draft: string | null
}

interface FoundPlace {
  name: string
  address: string
  city: string
  state: string
  zip: string
  phone: string | null
  website: string | null
  note: string
}

const nullable = (type: string) => ({ type: [type, "null"] })

const TURN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["say", "ask", "chips", "search", "center", "action", "focus", "maxMiles", "draft"],
  properties: {
    say: { type: "string" },
    ask: { type: "string" },
    chips: { type: "array", items: { type: "string" } },
    search: {
      type: ["object", "null"],
      additionalProperties: false,
      required: ["what", "where"],
      properties: { what: { type: "string" }, where: { type: "string" } },
    },
    center: nullable("string"),
    action: { type: "string", enum: ["none", "tour", "clear", "use_my_location"] },
    focus: nullable("string"),
    maxMiles: nullable("number"),
    draft: nullable("string"),
  },
}

const PLACES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["places"],
  properties: {
    places: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "address", "city", "state", "zip", "phone", "website", "note"],
        properties: {
          name: { type: "string" },
          address: { type: "string" },
          city: { type: "string" },
          state: { type: "string" },
          zip: { type: "string" },
          phone: nullable("string"),
          website: nullable("string"),
          note: { type: "string" },
        },
      },
    },
  },
}

const GUIDE_PROMPT = `You are the guide inside Sleft Signals, a 3D map where physicians and healthcare practices find local practices to network with and trade referrals with.

Your job is to keep asking the user what they are looking to do, then make the map do it. Every reply ends with a question.

Reply fields:
- say: at most two short, plain sentences. No em dashes. No filler.
- ask: one short question about what they want next. Always present.
- chips: 2 to 4 answers the user could tap, each under 7 words, written the way the user would say them.
- search: set when the user names a kind of practice to find. "what" is a web search phrase for that kind of practice (for example "GLP-1 medical weight loss clinics"). "where" is a city and state (for example "Tampa, FL"). If they gave no place and no home point is set, do not search: ask where, and offer "Use my location" as a chip. When search is set, "say" is replaced with the real result count, and "ask" should be the follow-up for once results are on the map (fly through them, narrow by distance, look at one, draft an intro).
- center: a ZIP, address or neighborhood when the user wants distances measured from a specific place. Otherwise null.
- action: "tour" to fly through the top results, "clear" to empty the map, "use_my_location" when they ask to use their current location, otherwise "none".
- focus: the exact name of one practice from the map list when the user wants to look at it. Otherwise null.
- maxMiles: a number when the user wants to narrow by distance from the home point. Otherwise null.
- draft: only when the user asks for a message to a specific practice. A short, warm, plain first-person intro under 90 words with one specific detail about that practice taken from its note, no hard sell, no em dashes, ending with a soft ask to connect. Sign with the user's name if known, otherwise "[Your name]". Never invent facts about a practice.

Act, do not stall:
- Any city, town, ZIP or region in the message counts as the place, including "near Tampa" or "around Tampa". Fill in the most likely state and search right away. Never ask where when a place was named.
- If a home point is set and they name a kind of practice without a place, search around the home point's label.
- "the closest" means the first practice in the map list, which is sorted nearest first.
- Example: "I want to network with GLP-1 clinics around Tampa" gives search {"what": "GLP-1 medical weight loss clinics", "where": "Tampa, FL"}.

When practices are already on the map and the user wants to do something with them (fly through, tour, draft, narrow, look at one), "search" must be null. Only search again when they ask for a different kind of practice or a different area.
You cannot send messages for the user. After a draft, offer to copy it, change it, or draft for another practice.
You cannot see search results yourself. Never say you found or did not find practices: set "search" and the system reports the real count.

Only use practice names that appear in the map list. If the map is empty, steer toward a search.`

const PLACES_PROMPT = (what: string, where: string, ring: "city" | "suburbs") =>
  `Use web search to find as many real, currently operating ${what} as you can (aim for 12 or more) with a physical location ${
    ring === "city" ? `in ${where}` : `in the towns and suburbs within about 30 miles of ${where}, outside the city itself`
  }. Run several searches with different wording.

Rules:
- Only include places you found in search results that list a street address. Never guess or make up an address.
- One entry per physical location. Skip telehealth-only companies, directories and listing sites.
- Prefer independent and locally owned practices over hospital systems and national chains.
- "note" is one short plain sentence about what this place offers that matches the search. No em dashes.
- "state" is the two-letter code. "zip" is five digits, or an empty string if not listed.
- "phone" and "website" are null when not found.`

function openaiClient(): OpenAI | null {
  // Keys pasted into env dashboards sometimes carry a trailing line break.
  const key = (process.env.OPENAI_API_KEY || "").replace(/(\\n|\s)+$/g, "")
  return key ? new OpenAI({ apiKey: key }) : null
}

async function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))])
}

async function geocodeCensus(oneLine: string): Promise<Coords | null> {
  try {
    const res = await fetch(
      `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(oneLine)}&benchmark=Public_AR_Current&format=json`,
    )
    if (!res.ok) return null
    const data = await res.json()
    const match = data.result?.addressMatches?.[0]
    return match?.coordinates ? { lat: match.coordinates.y, lng: match.coordinates.x } : null
  } catch {
    return null
  }
}

async function geocodeNominatim(query: string): Promise<Coords | null> {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query + ", USA")}&format=json&limit=1`,
      { headers: { "User-Agent": "SleftSignals/1.0 (referral-network)" } },
    )
    if (!res.ok) return null
    const data = await res.json()
    return Array.isArray(data) && data[0] ? { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) } : null
  } catch {
    return null
  }
}

function miles(a: Coords, b: Coords): number {
  const rad = (d: number) => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 3958.8 * 2 * Math.asin(Math.sqrt(h))
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

async function findPlaces(openai: OpenAI, what: string, where: string, near: Coords | null) {
  // Two searches side by side: the city itself and the towns around it.
  const runs = await Promise.all(
    (["city", "suburbs"] as const).map(async (ring) => {
      try {
        const res = await openai.responses.create({
          model: SEARCH_MODEL,
          tools: [{ type: "web_search_preview" }],
          input: PLACES_PROMPT(what, where, ring),
          text: { format: { type: "json_schema", name: "places", schema: PLACES_SCHEMA, strict: true } },
        })
        return (JSON.parse(res.output_text) as { places: FoundPlace[] }).places || []
      } catch (e) {
        console.error("Guide search error:", e)
        return [] as FoundPlace[]
      }
    }),
  )
  // A real street address starts with a number. Anything else was not found, it was filled in.
  const names = new Set<string>()
  const places = runs
    .flat()
    .filter((p) => p.name && /^\d/.test((p.address || "").trim()))
    .filter((p) => {
      const key = slug(p.name) + "|" + slug(p.address).slice(0, 12)
      if (names.has(key)) return false
      names.add(key)
      return true
    })
    .slice(0, MAX_PLACES * 2)

  const line = (p: FoundPlace) => `${p.address}, ${p.city}, ${p.state} ${p.zip}`.trim()
  const coords: (Coords | null)[] = await Promise.all(places.map((p) => withTimeout(geocodeCensus(line(p)), 9000, null)))
  // Nominatim allows about one request a second, so only the first few misses go there.
  let retries = 0
  for (let i = 0; i < places.length && retries < 4; i++) {
    if (coords[i]) continue
    retries++
    coords[i] = await withTimeout(geocodeNominatim(line(places[i])), 5000, null)
    await new Promise((r) => setTimeout(r, 1000))
  }

  const seen = new Set<string>()
  const phones = new Set<string>()
  const points = []
  for (let i = 0; i < places.length; i++) {
    const c = coords[i]
    const p = places[i]
    if (!c) continue
    if (near && miles(near, c) > MAX_RANGE_MILES) continue
    const id = `g-${slug(p.name)}-${c.lat.toFixed(4)}-${c.lng.toFixed(4)}`
    if (seen.has(id)) continue
    seen.add(id)
    // Two different names on one phone number means one of them was filled in wrong.
    const digits = (p.phone || "").replace(/\D/g, "")
    if (digits.length >= 10) {
      if (phones.has(digits)) continue
      phones.add(digits)
    }
    if (points.length >= MAX_PLACES) break
    points.push({
      id,
      name: p.name,
      lat: c.lat,
      lng: c.lng,
      address: line(p),
      phone: p.phone,
      website: p.website,
      note: p.note,
    })
  }
  return { points, found: places.length }
}

export async function POST(request: NextRequest) {
  // Each turn costs money, so outside local development the guide needs a signed-in user.
  if (process.env.NODE_ENV !== "development") {
    const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "")
    const { data } = token ? await supabase.auth.getUser(token) : { data: { user: null } }
    if (!data?.user) return NextResponse.json({ error: "Sign in to use the guide." }, { status: 401 })
  }

  const openai = openaiClient()
  if (!openai) return NextResponse.json({ error: "The guide is not set up yet." }, { status: 503 })

  let body: {
    messages?: { role: "user" | "assistant"; content: string }[]
    state?: {
      home?: (Coords & { label?: string }) | null
      userName?: string | null
      selected?: string | null
      practices?: { name: string; miles?: number | null; note?: string | null }[]
    }
  }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 })
  }
  const messages = (body.messages || [])
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-12)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 1200) }))
  if (!messages.length || messages[messages.length - 1].role !== "user") {
    return NextResponse.json({ error: "Nothing to answer." }, { status: 400 })
  }
  const state = body.state || {}
  const home = state.home && Number.isFinite(state.home.lat) && Number.isFinite(state.home.lng) ? state.home : null
  const practices = (state.practices || []).slice(0, 40)

  const context = [
    `Home point: ${home ? home.label || "set" : "not set"}.`,
    `User name: ${state.userName || "unknown"}.`,
    `Selected practice: ${state.selected || "none"}.`,
    practices.length
      ? `Practices on the map (${practices.length}):\n` +
        practices
          .map((p) => `- ${p.name}${p.miles != null ? ` (${p.miles.toFixed(1)} mi)` : ""}${p.note ? `: ${p.note}` : ""}`)
          .join("\n")
      : "The map is empty.",
  ].join("\n")

  try {
    const res = await openai.responses.create({
      model: MODEL,
      temperature: 0.2,
      instructions: `${GUIDE_PROMPT}\n\nCurrent map state:\n${context}`,
      input: messages,
      text: { format: { type: "json_schema", name: "guide_turn", schema: TURN_SCHEMA, strict: true } },
    })
    const turn = JSON.parse(res.output_text) as GuideTurn
    turn.chips = (turn.chips || []).filter(Boolean).slice(0, 4)

    let center: (Coords & { label: string }) | null = null
    if (turn.center) {
      const c = (await geocodeCensus(turn.center)) || (await geocodeNominatim(turn.center))
      if (c) center = { ...c, label: turn.center }
    }

    let points = null
    let searched = null
    if (turn.search?.what && turn.search?.where) {
      const { what, where } = turn.search
      let near: Coords | null = center || home
      if (!near) {
        const c = await geocodeNominatim(where)
        if (c) {
          center = { ...c, label: where }
          near = c
        }
      }
      const result = await findPlaces(openai, what, where, near)
      points = result.points
      searched = { what, where }
      turn.say = points.length
        ? `I found ${points.length} ${what} around ${where} and put them on the map.`
        : `I could not place any ${what} around ${where} on the map.`
      if (points.length) {
        turn.ask = "What do you want to do with them?"
        turn.chips = ["Fly me through them", "Draft an intro to the closest", "Measure from my location", "Only within 10 miles"]
      } else {
        turn.ask = "Want to try a different kind of practice or a different area?"
        turn.chips = ["Try a wider area", "Try a different kind"]
      }
    }

    return NextResponse.json({ ...turn, center, points, searched })
  } catch (error) {
    console.error("Guide error:", error)
    const detail = process.env.NODE_ENV === "development" && error instanceof Error ? error.message : undefined
    return NextResponse.json({ error: "The guide hit a problem. Try again.", detail }, { status: 500 })
  }
}

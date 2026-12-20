"use client"

// Preview of the 3D network map with made-up sample practices around Tampa.
// Lets the map be checked without signing in. Not linked from anywhere and not indexed.
import dynamic from "next/dynamic"
import type { SignalMapPoint } from "@/components/network/SignalMap"

const SignalMap = dynamic(() => import("@/components/network/SignalMap"), { ssr: false })

const SPECIALTIES = [
  "Cardiology", "Orthopedics", "Dermatology", "Physical Therapy", "Gastroenterology",
  "Endocrinology", "Podiatry", "Neurology", "Urology", "Pain Management", "ENT", "Rheumatology",
]

// Spread sample points over Tampa, deterministically.
const SAMPLE: SignalMapPoint[] = Array.from({ length: 28 }).map((_, i) => {
  const a = i * 2.39996
  const r = 0.012 + (i % 9) * 0.011
  const spec = SPECIALTIES[i % SPECIALTIES.length]
  return {
    id: `sample-${i}`,
    name: `Sample ${spec} Practice ${i + 1}`,
    subtitle: spec,
    lat: 27.9506 + Math.sin(a) * r,
    lng: -82.4572 + Math.cos(a) * r * 1.15,
    score: 96 - ((i * 7) % 58),
  }
})

export default function MapPreviewClient() {
  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 sm:px-8">
      <div className="mx-auto max-w-7xl">
        <h1 className="mb-1 text-2xl font-bold text-white">Network map preview</h1>
        <p className="mb-6 text-base text-slate-400">Sample data. The practices shown here are made up.</p>
        <SignalMap points={SAMPLE} center={{ lat: 27.9506, lng: -82.4572 }} centerLabel="Your practice" height={720} />
      </div>
    </main>
  )
}

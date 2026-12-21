"use client"

// The guide's dialogue box, drawn over the Signal map. It shows what the guide
// just said, the question it is asking next, tappable answers and a text box.

import { useEffect, useState, type FormEvent } from "react"
import { ChevronDown, Copy, Check, Loader2, MessageCircle, Send } from "lucide-react"

export interface GuideTurnView {
  say: string
  ask: string
  chips: string[]
  draft?: string | null
}

interface MapGuideProps {
  turn: GuideTurnView
  busy: boolean
  error?: string | null
  lastUser?: string | null
  /** A practice panel is open: make room for it on wide screens and hide on small ones. */
  tuckOnMobile?: boolean
  onSend: (text: string) => void
}

const BUSY_STEPS = ["Reading your request", "Searching the area", "Placing practices on the map", "Almost there"]

export default function MapGuide({ turn, busy, error, lastUser, tuckOnMobile, onSend }: MapGuideProps) {
  const [text, setText] = useState("")
  const [open, setOpen] = useState(true)
  const [copied, setCopied] = useState(false)
  const [step, setStep] = useState(0)

  useEffect(() => {
    if (!busy) { setStep(0); return }
    const timers = [2500, 6500, 11000].map((ms, i) => setTimeout(() => setStep(i + 1), ms))
    return () => timers.forEach(clearTimeout)
  }, [busy])

  useEffect(() => { setCopied(false) }, [turn.draft])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const t = text.trim()
    if (!t || busy) return
    setText("")
    onSend(t)
  }

  // With a practice panel open: step aside on wide screens, hide on small ones.
  const frame = `absolute bottom-14 left-3 right-3 z-10 mx-auto md:left-[190px] ${
    tuckOnMobile ? "md:right-[440px] max-[899px]:hidden" : "md:right-[72px]"
  }`

  if (!open) {
    return (
      <div className={`${frame} flex justify-center`}>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="sm-panel flex max-w-full items-center gap-2 px-4 py-2.5 text-base font-bold text-cyan-200 hover:text-white"
        >
          <MessageCircle className="h-4 w-4 flex-shrink-0" />
          <span className="truncate">{busy ? "Working on it" : turn.ask}</span>
        </button>
      </div>
    )
  }

  return (
    <div className={`${frame} sm-panel sm-guide max-w-[640px]`}>
      <div className="flex items-center justify-between border-b border-cyan-400/20 px-4 py-2">
        <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-cyan-300">
          <span className="sm-live-dot" />
          Guide
        </span>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Minimize guide"
          className="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-white"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      </div>

      <div className="sm-scroll max-h-[38vh] overflow-y-auto px-4 py-3">
        {lastUser && <p className="mb-2 truncate text-sm text-slate-400">You: {lastUser}</p>}

        {busy ? (
          <p className="flex items-center gap-2.5 text-lg font-bold text-cyan-200">
            <Loader2 className="h-5 w-5 animate-spin" />
            {BUSY_STEPS[step]}
          </p>
        ) : (
          <>
            {error && <p className="mb-2 text-base font-semibold text-rose-300">{error}</p>}
            {turn.say && <p className="text-base leading-snug text-slate-100">{turn.say}</p>}

            {turn.draft && (
              <div className="mt-3 rounded-lg border border-emerald-400/35 bg-emerald-400/5 p-3">
                <p className="whitespace-pre-wrap text-base leading-relaxed text-slate-100">{turn.draft}</p>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(turn.draft || "")
                      setCopied(true)
                    } catch {
                      setCopied(false)
                    }
                  }}
                  className="mt-2 flex items-center gap-1.5 rounded-md border border-emerald-400/50 px-3 py-1.5 text-sm font-bold text-emerald-200 hover:bg-emerald-400/15"
                >
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copied ? "Copied" : "Copy message"}
                </button>
              </div>
            )}

            <p className="mt-2 text-lg font-bold leading-snug text-cyan-200">{turn.ask}</p>

            {turn.chips.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-2">
                {turn.chips.map((c) => (
                  <button key={c} type="button" onClick={() => onSend(c)} className="sm-chip">
                    {c}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <form onSubmit={submit} className="flex items-center gap-2 border-t border-cyan-400/20 px-3 py-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Tell me what you are looking to do"
          aria-label="Tell the guide what you are looking to do"
          disabled={busy}
          className="w-full bg-transparent px-1 text-base text-white placeholder:text-slate-500 focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={busy || !text.trim()}
          aria-label="Send"
          className="sm-ctrl sm-ctrl-on flex-shrink-0 disabled:opacity-40"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  )
}

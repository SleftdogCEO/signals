// Small synthesized sound effects for the Signal network map.
// Web Audio only: no audio files, nothing to download. Off until the user turns it on.

type Cue = "hover" | "select" | "discover" | "complete" | "tour"

let ctx: AudioContext | null = null
let master: GainNode | null = null

function ensure(): AudioContext | null {
  if (typeof window === "undefined") return null
  if (!ctx) {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AC) return null
    ctx = new AC()
    master = ctx.createGain()
    master.gain.value = 0.5
    master.connect(ctx.destination)
  }
  if (ctx.state === "suspended") void ctx.resume()
  return ctx
}

function tone(freq: number, at: number, dur: number, vol: number, type: OscillatorType = "sine", slideTo?: number) {
  if (!ctx || !master) return
  const t0 = ctx.currentTime + at
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(freq, t0)
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur)
  gain.gain.setValueAtTime(0.0001, t0)
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.012)
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
  osc.connect(gain)
  gain.connect(master)
  osc.start(t0)
  osc.stop(t0 + dur + 0.05)
}

/** Call from a click so the browser allows audio to start. */
export function unlockAudio() {
  ensure()
}

export function playCue(cue: Cue) {
  if (!ensure()) return
  switch (cue) {
    case "hover":
      tone(1400, 0, 0.05, 0.05)
      break
    case "select":
      tone(520, 0, 0.12, 0.16, "triangle")
      tone(780, 0.07, 0.18, 0.16, "triangle")
      break
    case "discover":
      tone(660, 0, 0.14, 0.15, "triangle")
      tone(880, 0.09, 0.14, 0.15, "triangle")
      tone(1320, 0.18, 0.32, 0.15, "triangle")
      break
    case "complete":
      ;[523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.11, 0.4, 0.16, "triangle"))
      break
    case "tour":
      tone(180, 0, 0.7, 0.14, "sawtooth", 720)
      break
  }
}

/**
 * Zero-VRAM completion chime synthesized purely via Web Audio API.
 */
export function playCompletionChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const now = ctx.currentTime

    const notes = [659.25, 880.0, 1046.5] // E5 -> A5 -> C6 gentle bell triad
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + idx * 0.1)
      gain.gain.setValueAtTime(0.0001, now + idx * 0.1)
      gain.gain.exponentialRampToValueAtTime(0.11, now + idx * 0.1 + 0.025)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.1 + 0.42)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + idx * 0.1)
      osc.stop(now + idx * 0.1 + 0.45)
    })

    window.setTimeout(() => {
      void ctx.close().catch(() => {})
    }, 1200)
  } catch {
    // ignore browser autoplay restriction
  }
}

// Decorative: the voice plays outside the browser, so there is no audio to
// analyse. The bars are only rendered while the DJ is speaking.

export default function DJWaveform({ bars = 6 }: { bars?: number }) {
  return (
    <span className="dj-waveform" aria-hidden="true">
      {Array.from({ length: bars }, (_, i) => (
        <span key={i} className="dj-bar" style={{ animationDelay: `${-((i * 7) % 11) * 0.08}s` }} />
      ))}
    </span>
  )
}

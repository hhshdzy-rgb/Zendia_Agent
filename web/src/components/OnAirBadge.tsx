import DJWaveform from './DJWaveform'

type Props = {
  speaking: boolean
  thinking: boolean
}

// What the DJ is doing right now, beside its name.
//   - Speaking → green pulse + moving bars
//   - Thinking → amber blink
//   - Idle     → green slow pulse
// There is no room for a second word, so only screen readers get one.

export default function OnAirBadge({ speaking, thinking }: Props) {
  const stateClass = speaking ? 'is-speaking' : thinking ? 'is-thinking' : 'is-idle'
  const subLabel = speaking ? 'BROADCASTING' : thinking ? 'STANDBY' : null

  return (
    <div className={`on-air ${stateClass}`} aria-live="polite">
      <span className="on-air-dot" aria-hidden="true" />
      <span className="on-air-label">ON AIR</span>
      {subLabel && <span className="sr-only">{subLabel}</span>}
      {speaking && <DJWaveform />}
    </div>
  )
}

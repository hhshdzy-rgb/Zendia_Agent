import DJWaveform from './DJWaveform'

type Props = {
  speaking: boolean
  thinking: boolean
}

// The status line: what the DJ is doing right now.
//   - Speaking → green pulse + "BROADCASTING" + moving bars
//   - Thinking → amber blink + "STANDBY"
//   - Idle     → green slow pulse + "ON THE LINE"

export default function OnAirBadge({ speaking, thinking }: Props) {
  const stateClass = speaking ? 'is-speaking' : thinking ? 'is-thinking' : 'is-idle'
  const subLabel = speaking ? 'BROADCASTING' : thinking ? 'STANDBY' : 'ON THE LINE'

  return (
    <div className={`on-air ${stateClass}`} aria-live="polite">
      <span className="on-air-dot" aria-hidden="true" />
      <span className="on-air-label">ON AIR</span>
      <span className="on-air-sep" aria-hidden="true">
        ·
      </span>
      <span>{subLabel}</span>
      {speaking && <DJWaveform />}
    </div>
  )
}

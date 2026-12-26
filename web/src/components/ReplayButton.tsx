/** Plays a DJ line's cached audio again. */
export default function ReplayButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="message-replay pixel"
      onClick={onClick}
      aria-label="Replay this message"
      title="Replay"
    >
      <svg
        viewBox="0 0 24 24"
        width="11"
        height="11"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M7 4.5v15l13-7.5z" />
      </svg>
      REPLAY
    </button>
  )
}

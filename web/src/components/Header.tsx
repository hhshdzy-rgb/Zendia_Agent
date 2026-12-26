import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import Clock from './Clock'

// The avatar, name and whatever is passed in share one backing, so they read
// as a single assistant; the clock stands apart.
export default function Header({ children }: { children?: ReactNode }) {
  return (
    <header className="player-header">
      <div className="identity">
        <Link to="/profile" className="avatar" aria-label="Open profile">
          Z
        </Link>
        <div className="brand">Zendia</div>
        {children}
      </div>
      <Clock />
    </header>
  )
}

import { Link } from 'react-router-dom'
import Clock from './Clock'

export default function Header() {
  return (
    <header className="player-header">
      <Link to="/profile" className="avatar" aria-label="Open profile">
        Z
      </Link>
      <div className="brand">Zendia</div>
      <Clock />
    </header>
  )
}

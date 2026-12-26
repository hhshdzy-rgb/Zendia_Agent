import { Component, type ReactNode, type RefObject } from 'react'
import { GLIDE, motionAllowed } from '../lib/motion'

// The message list. When the current line changes, boxes can swap places (the
// old one goes back above what was said after it); each glides to its new spot
// instead of jumping. A class, because only a class can read where things were
// just before React moves them.

type Props = {
  listRef: RefObject<HTMLDivElement | null>
  currentId: string | undefined
  /** Called once the list has changed, before anything is measured. */
  onSettle: () => void
  children: ReactNode
}

type Tops = Map<Element, number> | null

export default class GlideList extends Component<Props> {
  getSnapshotBeforeUpdate(prev: Props): Tops {
    const list = this.props.listRef.current
    if (!list || prev.currentId === this.props.currentId || !motionAllowed()) return null
    return new Map([...list.children].map((el) => [el, el.getBoundingClientRect().top]))
  }

  componentDidUpdate(_prev: Props, _state: unknown, before?: Tops) {
    if (!before) return
    this.props.onSettle()
    for (const [el, top] of before) {
      if (!el.isConnected) continue
      const moved = top - el.getBoundingClientRect().top
      if (Math.abs(moved) < 1) continue
      el.animate([{ translate: `0 ${moved}px` }, { translate: '0 0' }], GLIDE)
    }
  }

  render() {
    return (
      <div ref={this.props.listRef} className="message-list">
        {this.props.children}
      </div>
    )
  }
}

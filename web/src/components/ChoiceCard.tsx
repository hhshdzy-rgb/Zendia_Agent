import { useEffect, useRef, useState } from 'react'
import { A2uiSurface, type ReactComponentImplementation } from '@a2ui/react/v0_9'
import { MessageProcessor, type SurfaceModel } from '@a2ui/web_core/v0_9'
import { catalog } from '../lib/a2uiCatalog'
import type { A2uiAction, A2uiMessage } from '../types'

type Props = {
  messages: A2uiMessage[]
  onAction: (action: A2uiAction) => void
}

/** A card the server describes in A2UI; more messages for it may follow. */
export default function ChoiceCard({ messages, onAction }: Props) {
  const [surface, setSurface] = useState<SurfaceModel<ReactComponentImplementation>>()
  const actionRef = useRef(onAction)
  useEffect(() => {
    actionRef.current = onAction
  })
  const processorRef = useRef<MessageProcessor<ReactComponentImplementation>>(null)
  // How many of `messages` the processor has had.
  const doneRef = useRef(0)

  useEffect(() => {
    let processor = processorRef.current
    if (!processor) {
      processor = new MessageProcessor([catalog], (action) =>
        actionRef.current({
          name: action.name,
          surfaceId: action.surfaceId,
          context: action.context,
        }),
      )
      processorRef.current = processor
      processor.onSurfaceCreated(setSurface)
    }
    const fresh = messages.slice(doneRef.current)
    doneRef.current = messages.length
    if (fresh.length > 0) {
      processor.processMessages(fresh as Parameters<typeof processor.processMessages>[0])
    }
  }, [messages])

  return <div className="choice-card">{surface && <A2uiSurface surface={surface} />}</div>
}

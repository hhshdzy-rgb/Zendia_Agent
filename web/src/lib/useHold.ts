import { useEffect, useState } from 'react'

/** `value`, and after it goes away, the same for `ms` longer. */
export function useHold<T>(value: T | undefined, ms: number): T | undefined {
  const [held, setHeld] = useState(value)
  if (value !== undefined && value !== held) setHeld(value)

  useEffect(() => {
    if (value !== undefined) return
    const timer = setTimeout(() => setHeld(undefined), ms)
    return () => clearTimeout(timer)
  }, [value, ms])

  return value ?? held
}

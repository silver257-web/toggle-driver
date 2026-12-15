// Small hook for loading live data on a Driver Portal page.
// The loader reads from Supabase; errors are turned into a plain
// message (never a raw Supabase error dump) by friendlyError.

import { useCallback, useEffect, useState } from 'react'
import { friendlyError } from '../lib/format'

export function useLiveData<T>(
  load: () => Promise<T>,
  deps: readonly unknown[],
  fallbackMessage: string,
) {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setData(await load())
    } catch (err) {
      setError(friendlyError(err, fallbackMessage))
    } finally {
      setLoading(false)
    }
    // The loader closure is rebuilt by the caller when its deps
    // change; refresh itself only depends on the passed deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  useEffect(() => {
    void refresh()
  }, [refresh])

  return { data, loading, error, refresh }
}

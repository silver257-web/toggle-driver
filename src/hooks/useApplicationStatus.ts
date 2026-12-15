// Loads the signed-in driver's application status from the live
// rows (profiles + driver_profiles + driver_documents + vehicle).
// Used by the dashboard banner, the sidebar nav and the Application
// page so they all agree on what is still missing.

import { useCallback, useEffect, useState } from 'react'
import {
  loadApplicationSummary,
  type ApplicationSummary,
} from '../lib/driverProfile'
import { useDriver } from '../state/driver'

export function useApplicationStatus() {
  const { userId, signedIn } = useDriver()
  const [summary, setSummary] = useState<ApplicationSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    if (!userId) {
      setSummary(null)
      return
    }
    setLoading(true)
    setError('')
    try {
      setSummary(await loadApplicationSummary(userId))
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not load your application status.',
      )
    } finally {
      setLoading(false)
    }
  }, [userId])

  useEffect(() => {
    if (signedIn && userId) void refresh()
    else setSummary(null)
  }, [signedIn, userId, refresh])

  return { summary, loading, error, refresh }
}

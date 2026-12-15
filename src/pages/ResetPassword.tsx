import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Field from '../components/Field'
import PillButton from '../components/PillButton'
import ToggleLogo from '../components/ToggleLogo'
import LoadingScreen from '../components/LoadingScreen'
import { getSession, onAuthStateChange, supabase } from '../lib/supabase'

export default function ResetPassword() {
  const navigate = useNavigate()
  // The recovery link carries a session in the URL; Supabase picks it
  // up automatically (detectSessionInUrl). Until that session exists,
  // the link is treated as expired or invalid.
  const [hasSession, setHasSession] = useState(false)
  const [checking, setChecking] = useState(true)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    let cancelled = false
    getSession()
      .then((session) => {
        if (cancelled) return
        setHasSession(Boolean(session))
        setChecking(false)
      })
      .catch(() => {
        if (!cancelled) setChecking(false)
      })
    const unsubscribe = onAuthStateChange((event, session) => {
      if (cancelled) return
      if (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN') {
        setHasSession(Boolean(session))
        setChecking(false)
      }
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (password.length < 6) {
      setError('Choose a password of 6+ characters.')
      return
    }
    if (password !== confirm) {
      setError('The two passwords do not match.')
      return
    }
    setError('')
    setLoading(true)
    const { error: updateError } = await supabase.auth.updateUser({
      password,
    })
    setLoading(false)
    if (updateError) {
      setError(updateError.message)
      return
    }
    setDone(true)
  }

  return (
    <div className="phone auth">
      <div className="auth-head">
        <ToggleLogo variant="white" height={28} />
        <h2>Choose a new password</h2>
        <p>Pick a new password for your driver account.</p>
      </div>
      {done ? (
        <>
          <p className="sent-note">
            Your password has been changed. You can now sign in with your new
            password.
          </p>
          <PillButton type="button" onClick={() => navigate('/login')}>
            Go to Sign in
          </PillButton>
        </>
      ) : checking ? (
        <p className="auth-intro">Checking your reset link…</p>
      ) : !hasSession ? (
        <>
          <p className="error">
            This password reset link has expired or is invalid. Request a new
            one and try again.
          </p>
          <PillButton type="button" onClick={() => navigate('/forgot-password')}>
            Request a new link
          </PillButton>
        </>
      ) : (
        <form onSubmit={submit} className="auth-form">
          <Field
            label="New password*"
            type="password"
            placeholder="6+ characters"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Field
            label="Confirm new password*"
            type="password"
            placeholder="Repeat your new password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
          {error && <p className="error">{error}</p>}
          <PillButton type="submit" disabled={loading}>
            {loading ? (
              <>
                <LoadingScreen size="sm" /> Saving…
              </>
            ) : (
              'Save new password'
            )}
          </PillButton>
        </form>
      )}
      {!done && (
        <p className="auth-alt">
          <Link to="/login">Back to Sign in</Link>
        </p>
      )}
    </div>
  )
}

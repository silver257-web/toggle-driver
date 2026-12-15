import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import Field from '../components/Field'
import PillButton from '../components/PillButton'
import ToggleLogo from '../components/ToggleLogo'
import LoadingScreen from '../components/LoadingScreen'
import { supabase } from '../lib/supabase'

export default function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [sent, setSent] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!email.includes('@')) {
      setError('Enter the email from your driver account.')
      return
    }
    setError('')
    setLoading(true)
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(
      email.trim(),
      { redirectTo: `${window.location.origin}/reset-password` },
    )
    setLoading(false)
    if (resetError) {
      setError(resetError.message)
      return
    }
    setSent(true)
  }

  return (
    <div className="phone auth">
      <div className="auth-head">
        <ToggleLogo variant="white" height={28} />
        <h2>Forgot password</h2>
        <p>We&apos;ll send you a link to choose a new password.</p>
      </div>
      {sent ? (
        <>
          <p className="sent-note">
            If an account exists for that email, we&apos;ve sent a password
            reset link.
          </p>
          <p className="auth-intro">
            The link takes you back here to set a new password. If you
            don&apos;t see the email, check your spam folder.
          </p>
          <PillButton type="button" onClick={() => setSent(false)}>
            Send it again
          </PillButton>
          <p className="auth-alt">
            <Link to="/login">Back to Sign in</Link>
          </p>
        </>
      ) : (
        <form onSubmit={submit} className="auth-form">
          <Field
            label="Email*"
            type="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value)
              setError('')
            }}
          />
          {/* Stage 12 fix (item 30): the hint is neutral-coloured
              before submit and only turns red after a validation
              failure — the error below replaces it, it is never red
              on first sight. */}
          {!error && (
            <p className="field-hint">
              Enter the email from your driver account.
            </p>
          )}
          {error && <p className="error">{error}</p>}
          <PillButton type="submit" disabled={loading}>
            {loading ? (
              <>
                <LoadingScreen size="sm" /> Sending…
              </>
            ) : (
              'Send reset link'
            )}
          </PillButton>
        </form>
      )}
      {!sent && (
        <p className="auth-alt">
          Remembered it? <Link to="/login">Sign in</Link>
        </p>
      )}
    </div>
  )
}

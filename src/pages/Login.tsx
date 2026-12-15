import { useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import LoadingScreen from '../components/LoadingScreen'
import toggleMark from '../assets/toggle-mark.png'
import { supabase } from '../lib/supabase'
import { loadAdminRolesAndPermissions } from '../lib/adminData'
import { useDriver } from '../state/driver'

// Login redesign (2026-12-08): email-first two-step flow matching the
// sample Ann sent — the real Walmart Toggle Driver sign-in page.
// Step 1: email only, with the privacy lines and a Continue button.
// Step 2: password for that email.
//
// There is no clean read-only way to check whether an email already
// has an account: profiles is readable only by its owner or an admin
// (RLS policy "profiles_select_own_or_admin"), and an anonymous REST
// query for a known profile email returns []. No email-exists RPC
// exists either. So step 2 signs in with the password, and an
// "Invalid login credentials" error shows a "Don't have an account
// yet? Sign up" link to /register with the email prefilled. A tiny
// SECURITY DEFINER RPC (for example account_exists(email)) would make
// the check exact — that needs a migration, so it waits for Ann's
// go-ahead.

export default function Login() {
  const navigate = useNavigate()
  const location = useLocation()
  const { signedIn, authLoading, userId, roles } = useDriver()
  // An email can arrive prefilled from /register ("Sign in with that
  // email" after a signup attempt found an existing account).
  const prefilledEmail =
    (location.state as { email?: string } | null)?.email ?? ''
  const [step, setStep] = useState<1 | 2>(1)
  const [email, setEmail] = useState(prefilledEmail)
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  // Shown with the wrong-password error: without an email-exists
  // check the app cannot tell "no account" from "wrong password",
  // so the create-account link is offered as a question.
  const [unknownAccount, setUnknownAccount] = useState(false)
  const [loading, setLoading] = useState(false)
  // Set once the password check has passed, while the session is
  // still being applied: the redirect below fires only after the
  // session is fully applied (signed in + auth no longer loading).
  const [signingIn, setSigningIn] = useState(false)

  // Signed in (for example after clicking the email confirmation
  // link, which lands back here with a session): admins go to the
  // Admin Control Center, drivers to the Driver Portal — the access
  // gate then sends a driver who has not finished their KYC
  // application to the form, and a driver under review to Home.
  // Stage 12 fix (item 15): this used to send every admin to
  // /driver first, flashing an error and an empty portal before
  // /admin loaded.
  //
  // Sign-in flash fix (2026-12-05): this effect is the ONLY place
  // that navigates after a sign-in. The submit handler below does
  // NOT navigate: it used to send the driver to /driver the moment
  // signInWithPassword resolved, before the SIGNED_IN event had
  // applied the session — the portal then mounted with no driver
  // state and flashed before the access gate could redirect it.
  // Now the navigation waits for the session to be applied, and
  // the gate holds a bare loading state until it knows where the
  // driver belongs.
  useEffect(() => {
    if (authLoading || !signedIn || !userId) return
    let cancelled = false
    // The session apply already fetched this user's roles (see
    // src/state/driver.tsx) — reuse them instead of spending another
    // round trip deciding /admin vs /driver. They are set before
    // authLoading clears, so by the time this effect runs they are
    // known. Only when they are unknown (the roles load failed, or a
    // re-sign-in in the same page lifetime) fall back to loading
    // them here, as before.
    if (roles !== null) {
      navigate(roles.length > 0 ? '/admin' : '/driver', {
        replace: true,
      })
      return
    }
    loadAdminRolesAndPermissions(userId)
      .then(({ roles: fetchedRoles }) => {
        if (cancelled) return
        navigate(fetchedRoles.length > 0 ? '/admin' : '/driver', {
          replace: true,
        })
      })
      .catch(() => {
        if (!cancelled) navigate('/driver', { replace: true })
      })
    return () => {
      cancelled = true
    }
  }, [authLoading, signedIn, userId, roles, navigate])

  // If the password check passed but the session never applied
  // (for example the session event was lost), do not leave the
  // driver staring at "Signing you in…" — show an error instead.
  useEffect(() => {
    if (signingIn && !authLoading && !signedIn) {
      setSigningIn(false)
      setError('Could not sign you in. Try again.')
    }
  }, [signingIn, authLoading, signedIn])

  const submitEmail = (e: FormEvent) => {
    e.preventDefault()
    if (!email.trim().includes('@')) {
      setError('Enter a valid email address.')
      return
    }
    setError('')
    setUnknownAccount(false)
    setStep(2)
  }

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault()
    if (!password) {
      setError('Enter your password.')
      return
    }
    setError('')
    setUnknownAccount(false)
    setLoading(true)
    const { data, error: signInError } =
      await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      })
    setLoading(false)
    if (signInError) {
      if (
        signInError.message.toLowerCase().includes('email not confirmed')
      ) {
        setError(
          'Check your inbox — confirm your email first, then try again.',
        )
      } else {
        setError('Incorrect email or password.')
        setUnknownAccount(true)
      }
      return
    }
    if (data.session) {
      // Do NOT navigate here — the effect above navigates once the
      // session is applied (see the sign-in flash fix note there).
      setSigningIn(true)
    } else {
      setError('Could not sign you in. Try again.')
    }
  }

  // While the session is still loading, or a signed-in driver is
  // about to be redirected to their portal, hold the loading
  // screen — never flash the login form at someone who is
  // already signed in (Ann, 2026-12-11).
  if (authLoading || signedIn) {
    return <LoadingScreen />
  }

  return (
    <div className="phone login">
      <img className="login-mark" src={toggleMark} alt="Toggle Driver" />
      {step === 1 ? (
        <>
          <h1 className="login-title">
            Sign up or log in to your Toggle Driver&trade; account
          </h1>
          <p className="login-sub">
            Not sure if you have an account?
            <br />
            Enter your email and we&rsquo;ll check for you.
          </p>
          <form onSubmit={submitEmail}>
            <label className="login-label" htmlFor="login-email">
              Email Address
            </label>
            <input
              id="login-email"
              className="login-input"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setError('')
                setEmail(e.target.value)
              }}
            />
            {error && <p className="error login-error">{error}</p>}
            <div className="login-legal">
              <p>
                View{' '}
                <Link to="/privacy">Toggle Driver Privacy Statement</Link>{' '}
                and <Link to="/privacy">Notice at Collection.</Link>
              </p>
              <p>
                You can create a request for your personal information at{' '}
                <Link to="/privacy">
                  <svg
                    className="login-privacy-icon"
                    width="22"
                    height="16"
                    viewBox="0 0 22 16"
                    aria-hidden="true"
                  >
                    <rect
                      x="0.5"
                      y="0.5"
                      width="21"
                      height="15"
                      rx="7.5"
                      fill="#0071dc"
                    />
                    <path
                      d="M6 8.2l2.4 2.4L15 4.5"
                      stroke="#fff"
                      strokeWidth="2"
                      fill="none"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  Your Privacy Choices.
                </Link>
              </p>
              <p>
                Learn more about the Toggle Driver app at{' '}
                <a
                  href="https://toggledriver.delivery/"
                  target="_blank"
                  rel="noreferrer"
                >
                  toggledriver.delivery.
                </a>
              </p>
            </div>
            <button className="login-continue" type="submit">
              Continue
            </button>
          </form>
        </>
      ) : (
        <>
          <h1 className="login-title">Enter your password</h1>
          <p className="login-sub">
            Signing in as {email.trim()}.{' '}
            <button
              type="button"
              className="link"
              onClick={() => {
                setError('')
                setUnknownAccount(false)
                setPassword('')
                setStep(1)
              }}
            >
              Change
            </button>
          </p>
          <form onSubmit={submitPassword}>
            <label className="login-label" htmlFor="login-password">
              Password
            </label>
            <input
              id="login-password"
              className="login-input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setError('')
                setUnknownAccount(false)
                setPassword(e.target.value)
              }}
            />
            {error && <p className="error login-error">{error}</p>}
            {unknownAccount && (
              <p className="login-alt">
                Don&apos;t have an account yet?{' '}
                <Link to="/register" state={{ email: email.trim() }}>
                  Sign up
                </Link>
              </p>
            )}
            <div className="login-links">
              <Link to="/forgot-password" className="link">
                Forgot password?
              </Link>
            </div>
            <button
              className="login-continue"
              type="submit"
              disabled={loading || signingIn}
            >
              {loading ? (
                <>
                  <LoadingScreen size="sm" /> Signing in…
                </>
              ) : signingIn ? (
                <>
                  <LoadingScreen size="sm" /> Signing you in…
                </>
              ) : (
                'Continue'
              )}
            </button>
          </form>
        </>
      )}
    </div>
  )
}

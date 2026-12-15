import { useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import Field from '../components/Field'
import LoadingScreen from '../components/LoadingScreen'
import toggleMark from '../assets/toggle-mark.png'
import StateCityFields from '../components/StateCityFields'
import { supabase } from '../lib/supabase'
import { loadAdminRolesAndPermissions } from '../lib/adminData'
import { useDriver } from '../state/driver'

const ZONES = ['Riverside', 'Downtown', 'North Hills', 'Airport / Westside']
const VEHICLES = [
  'Sedan',
  'SUV / Crossover',
  'Hatchback',
  'Pickup truck',
  'Van',
]

export default function Register() {
  const navigate = useNavigate()
  const location = useLocation()
  const { signedIn, authLoading, userId } = useDriver()
  // An email can arrive prefilled from /login step 2 ("Don't have an
  // account yet? Sign up" after a failed sign-in) so the driver
  // does not retype it.
  const prefilledEmail =
    (location.state as { email?: string } | null)?.email ?? ''
  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    email: prefilledEmail,
    phone: '',
    city: '',
    state: '',
    zone: 'Riverside',
    vehicle: 'Sedan',
    password: '',
    agree: false,
  })
  const [error, setError] = useState('')
  // Stage 12 fix (item 32): field-specific messages (which field,
  // what is wrong) instead of one generic message.
  const [fieldErrors, setFieldErrors] = useState<{
    firstName?: string
    lastName?: string
    email?: string
    password?: string
    agree?: string
  }>({})
  const [alreadyExists, setAlreadyExists] = useState(false)
  const [loading, setLoading] = useState(false)
  const [sentEmail, setSentEmail] = useState('')

  // Already signed in: no need to sign up again. Admins go to the
  // Admin Control Center, drivers to the Driver Portal.
  useEffect(() => {
    if (authLoading || !signedIn || !userId) return
    let cancelled = false
    loadAdminRolesAndPermissions(userId)
      .then(({ roles }) => {
        if (!cancelled)
          navigate(roles.length > 0 ? '/admin' : '/driver', {
            replace: true,
          })
      })
      .catch(() => {
        if (!cancelled) navigate('/driver', { replace: true })
      })
    return () => {
      cancelled = true
    }
  }, [authLoading, signedIn, userId, navigate])

  const set =
    (key: keyof typeof form) =>
    (
      e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>,
    ) => {
      const value =
        e.target.type === 'checkbox'
          ? (e.target as HTMLInputElement).checked
          : e.target.value
      setForm((prev) => ({ ...prev, [key]: value }) as typeof prev)
      setFieldErrors((prev) => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key as keyof typeof fieldErrors]
        return next
      })
    }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const problems: typeof fieldErrors = {}
    if (!form.firstName.trim())
      problems.firstName = 'Enter your first name.'
    if (!form.lastName.trim()) problems.lastName = 'Enter your last name.'
    if (!form.email.includes('@'))
      problems.email = 'Enter a valid email address.'
    if (form.password.length < 6)
      problems.password = 'Choose a password of 6 or more characters.'
    if (!form.agree)
      problems.agree =
        'Agree to the Driver Terms to continue — a background check is required before your first trip.'
    setFieldErrors(problems)
    if (Object.keys(problems).length > 0) return
    setError('')
    setAlreadyExists(false)
    setLoading(true)
    const { data, error: signUpError } = await supabase.auth.signUp({
      email: form.email.trim(),
      password: form.password,
      options: {
        data: {
          first_name: form.firstName.trim(),
          last_name: form.lastName.trim(),
          phone: form.phone.trim(),
          city: form.city.trim(),
          state: form.state.trim(),
          zone: form.zone,
          vehicle_type: form.vehicle,
        },
        emailRedirectTo: `${window.location.origin}/login`,
      },
    })
    setLoading(false)
    if (signUpError) {
      const message = signUpError.message.toLowerCase()
      if (
        message.includes('already registered') ||
        message.includes('already exists')
      ) {
        setFieldErrors({
          email: 'An account already exists for that email.',
        })
        setAlreadyExists(true)
      } else if (
        // Supabase's built-in email sender allows only a couple of
        // auth emails per hour for the whole project, so a signup
        // right after other auth emails can hit this. Show the
        // plain-language version, not the raw error.
        message.includes('email rate limit') ||
        message.includes('rate limit') ||
        signUpError.code === 'over_email_send_rate_limit'
      ) {
        setError(
          'Too many confirmation emails were sent in the last hour. Please wait a little while and try signing up again.',
        )
      } else {
        setError(signUpError.message)
      }
      return
    }
    // Email confirmation is on: no session yet. Do not navigate to the
    // portal until the email is confirmed.
    if (data.session) {
      // A brand-new driver goes straight to the KYC application
      // form — the access gate would send them there anyway.
      navigate('/driver/kyc')
      return
    }
    setSentEmail(form.email.trim())
  }

  if (sentEmail) {
    return (
      <div className="phone login register">
        <img className="login-mark" src={toggleMark} alt="Toggle Driver" />
        <h1 className="login-title">Check your inbox</h1>
        <p className="login-sub">
          We&apos;ve sent a confirmation email to {sentEmail}. Click the
          link in it, then sign in.
        </p>
        <p className="login-sub">
          The link takes you back here to sign in. If you don&apos;t see
          the email, check your spam folder.
        </p>
        <button
          className="login-continue"
          type="button"
          onClick={() => navigate('/login')}
        >
          Go to Sign in
        </button>
      </div>
    )
  }

  // While the session is still loading, or a signed-in driver is
  // about to be redirected to their portal, hold the loading
  // screen — never flash the sign-up form at someone who is
  // already signed in (Ann, 2026-12-11). The check-your-email
  // state still shows after a sign-up that needs confirmation.
  if (authLoading || (signedIn && !sentEmail)) {
    return <LoadingScreen />
  }

  return (
    <div className="phone login register">
      <img className="login-mark" src={toggleMark} alt="Toggle Driver" />
      <h1 className="login-title">
        Create your Toggle Driver&trade; account
      </h1>
      <p className="login-sub">
        Create your driver account. You can finish verification after
        signing up.
      </p>
      <form onSubmit={submit}>
        <Field
          label="First name*"
          placeholder="Ann"
          value={form.firstName}
          onChange={set('firstName')}
        />
        {fieldErrors.firstName && (
          <p className="error">{fieldErrors.firstName}</p>
        )}
        <Field
          label="Last name*"
          placeholder="Silver"
          value={form.lastName}
          onChange={set('lastName')}
        />
        {fieldErrors.lastName && (
          <p className="error">{fieldErrors.lastName}</p>
        )}
        <Field
          label="Email*"
          type="email"
          placeholder="you@example.com"
          value={form.email}
          onChange={set('email')}
        />
        {fieldErrors.email && <p className="error">{fieldErrors.email}</p>}
        <Field
          label="Mobile phone*"
          type="tel"
          placeholder="(555) 123-4567"
          value={form.phone}
          onChange={set('phone')}
        />
        <p className="field-hint">
          We use this to contact you about your application.
        </p>
        <StateCityFields
          idPrefix="register"
          stateLabel="State*"
          cityLabel="City*"
          cityPlaceholder="Your city"
          state={form.state}
          city={form.city}
          onStateChange={(value) =>
            setForm((prev) => ({ ...prev, state: value }))
          }
          onCityChange={(value) =>
            setForm((prev) => ({ ...prev, city: value }))
          }
        />
        <label className="field">
          <span>Zone*</span>
          <select value={form.zone} onChange={set('zone')}>
            {ZONES.map((zone) => (
              <option key={zone}>{zone}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Vehicle type*</span>
          <select value={form.vehicle} onChange={set('vehicle')}>
            {VEHICLES.map((vehicle) => (
              <option key={vehicle}>{vehicle}</option>
            ))}
          </select>
        </label>
        <Field
          label="Create password*"
          type="password"
          placeholder="6+ characters"
          value={form.password}
          onChange={set('password')}
        />
        {fieldErrors.password && (
          <p className="error">{fieldErrors.password}</p>
        )}
        <label className="agree">
          <input
            type="checkbox"
            checked={form.agree}
            onChange={set('agree')}
          />
          <span>
            I agree to the Driver Terms and understand a background check is
            required before my first trip.
          </span>
        </label>
        {fieldErrors.agree && <p className="error">{fieldErrors.agree}</p>}
        {error && <p className="error">{error}</p>}
        {alreadyExists && (
          <p className="login-alt">
            <Link to="/login" state={{ email: form.email.trim() }}>
              Sign in with that email
            </Link>
          </p>
        )}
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
        <button className="login-continue" type="submit" disabled={loading}>
          {loading ? (
            <>
              <LoadingScreen size="sm" /> Signing up…
            </>
          ) : (
            'Sign Up'
          )}
        </button>
      </form>
      <p className="login-alt">
        Already a driver? <Link to="/login">Sign in</Link>
      </p>
    </div>
  )
}

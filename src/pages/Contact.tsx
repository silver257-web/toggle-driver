// Contact Us (public) — Stage 12 fix (F1).
//
// The form used to only set local state and tell the visitor their
// message had been received, while the message itself was discarded.
// It now writes through submitContactMessage() (src/lib/contactData.ts,
// migration 0009): the success note is shown ONLY after the write
// succeeds, and a plain error is shown when it fails. Field-specific
// validation messages come from validateContactMessage().

import { useState, type FormEvent } from 'react'
import Field from '../components/Field'
import PillButton from '../components/PillButton'
import {
  submitContactMessage,
  validateContactMessage,
} from '../lib/contactData'
import { friendlyError } from '../lib/format'

export default function Contact() {
  const [sent, setSent] = useState(false)
  const [sentEmail, setSentEmail] = useState('')
  const [form, setForm] = useState({ name: '', email: '', message: '' })
  const [fieldError, setFieldError] = useState('')
  const [submitError, setSubmitError] = useState('')
  const [sending, setSending] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const problem = validateContactMessage(form)
    if (problem) {
      setFieldError(problem)
      setSubmitError('')
      return
    }
    setFieldError('')
    setSubmitError('')
    setSending(true)
    try {
      await submitContactMessage(form)
      setSentEmail(form.email.trim())
      setSent(true)
    } catch (err) {
      setSubmitError(
        friendlyError(
          err,
          'Your message could not be sent. Try again, or contact us another way.',
        ),
      )
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="page-wrap prose-page">
      <h1>Contact Us</h1>
      <p>
        Questions about driving, your account, or a payout? Send us a message
        and our support team will get back to you.
      </p>
      {sent ? (
        <p className="sent-note">
          Thanks — your message has been received. We will reply to{' '}
          {sentEmail} as soon as we can.
        </p>
      ) : (
        <form onSubmit={submit} className="contact-form">
          <Field
            label="Name*"
            placeholder="Your name"
            value={form.name}
            onChange={(e) => {
              setForm({ ...form, name: e.target.value })
              setFieldError('')
            }}
          />
          <Field
            label="Email*"
            type="email"
            placeholder="you@example.com"
            value={form.email}
            onChange={(e) => {
              setForm({ ...form, email: e.target.value })
              setFieldError('')
            }}
          />
          <label className="field">
            <span>Message*</span>
            <textarea
              rows={5}
              placeholder="How can we help?"
              value={form.message}
              onChange={(e) => {
                setForm({ ...form, message: e.target.value })
                setFieldError('')
              }}
            />
          </label>
          {fieldError && <p className="error">{fieldError}</p>}
          {submitError && <p className="error">{submitError}</p>}
          <PillButton type="submit" disabled={sending}>
            {sending ? 'Sending…' : 'Send message'}
          </PillButton>
        </form>
      )}
    </div>
  )
}

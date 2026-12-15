// New delivery (Stage 6) — creation form. The reference number is
// generated automatically when the delivery is saved; the admin does
// not enter one. On success the admin lands on the new delivery's
// detail page.

import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  createDelivery,
  emptyDeliveryForm,
  validateDeliveryInput,
  type DeliveryFormInput,
} from '../../lib/deliveryData'
import { friendlyError } from '../../lib/format'
import DeliveryFormFields from '../../components/DeliveryForm'
import PillButton from '../../components/PillButton'

export default function DeliveryNew() {
  const navigate = useNavigate()
  const [form, setForm] = useState<DeliveryFormInput>(emptyDeliveryForm())
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setFormError('')
    try {
      validateDeliveryInput(form)
    } catch (err) {
      setFormError(
        friendlyError(err, 'Check the form and try again.'),
      )
      return
    }
    setSaving(true)
    try {
      const created = await createDelivery(form)
      navigate(`/admin/deliveries/${created.id}`)
    } catch (err) {
      setFormError(
        friendlyError(err, 'Could not create this delivery. Try again.'),
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <section>
      <h1>New delivery</h1>
      <p>
        Enter the pickup and destination details and the items to be
        delivered. The reference number is generated automatically when
        you save.
      </p>

      {formError && <p className="error">{formError}</p>}

      <form onSubmit={handleSubmit}>
        <DeliveryFormFields
          value={form}
          onChange={setForm}
          disabled={saving}
        />
        <div className="offer-actions">
          <PillButton type="submit" disabled={saving}>
            {saving ? 'Creating…' : 'Create delivery'}
          </PillButton>
          <Link className="btn btn-ghost btn-inline" to="/admin/deliveries">
            Cancel
          </Link>
        </div>
      </form>
    </section>
  )
}

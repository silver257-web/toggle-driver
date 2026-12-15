// Driver picker (Stage 10) — choose who an offer or a notification
// goes to: individual approved drivers, or all approved drivers.
//
// There is no driver-group table in the schema, so no grouping
// system is invented here: "all approved drivers" is a filter on
// the existing driver status, and individual choice is a list of
// approved drivers. Only approved drivers are ever targeted.

import { displayName, type DriverListItem } from '../lib/adminData'

export default function DriverPicker({
  drivers,
  selected,
  allApproved,
  onToggle,
  onToggleAll,
}: {
  drivers: DriverListItem[]
  selected: string[]
  allApproved: boolean
  onToggle: (driverId: string) => void
  onToggleAll: (checked: boolean) => void
}) {
  return (
    <div>
      <label className="field">
        <span>Who can see this</span>
      </label>
      <label className="field">
        <span>
          <input
            type="checkbox"
            checked={allApproved}
            onChange={(e) => onToggleAll(e.target.checked)}
          />{' '}
          All approved drivers
        </span>
      </label>
      {!allApproved && (
        <>
          {drivers.length === 0 && (
            <p className="empty">
              No approved drivers yet — approve a driver first.
            </p>
          )}
          {drivers.map((item) => (
            <label className="field" key={item.driver.id}>
              <span>
                <input
                  type="checkbox"
                  checked={selected.includes(item.driver.id)}
                  onChange={() => onToggle(item.driver.id)}
                />{' '}
                {displayName(item.account, 'Unknown')} —{' '}
                {item.account?.email ?? 'No email on file'}
              </span>
            </label>
          ))}
        </>
      )}
    </div>
  )
}

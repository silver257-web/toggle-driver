// Invite & Earn (fidelity pass, 2026-12-09) — the real app's
// referral screen (screenshot 06, "New Driver Referral"). There is
// NO driver referral program in Toggle Driver yet — no referral
// code, link or reward exists in the database — so this page is an
// honest empty state, never an invented invite link. When a program
// launches, the driver's invite link belongs here.

import { NavIcon } from '../../components/NavIcons'

export default function Invite() {
  return (
    <section>
      <h2 className="section-title">Invite &amp; Earn</h2>
      <div className="card portal-invite">
        <span className="portal-incentive-icon" aria-hidden="true">
          <NavIcon name="invite" size={24} />
        </span>
        <h3>Driver referrals aren&apos;t available yet</h3>
        <p>
          There&apos;s no referral program in Toggle Driver right now,
          so there&apos;s no invite link to share. When one launches,
          your personal invite link will appear here.
        </p>
      </div>
    </section>
  )
}

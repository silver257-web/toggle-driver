// NavIcons — small (20px) icons for the driver + admin left nav bars
// and the driver phone bottom nav.
//
// The six bottom-nav icons (home, car, dollar, notifications, profile,
// more) are drawn as THIN-LINE OUTLINES exactly like the reference
// screenshots Ann sent (2026-12-08): pure outline strokes, no fills —
// a house with an open doorway, a side-profile car, a plain "$", a
// bell with a small clapper, a person (head circle + shoulders arc),
// three hollow dots. Outlines use currentColor so the SAME icon reads
// blue when active and grey when inactive, on white or navy.
// The other icons keep the same flat style as Ann's custom SVGs
// (car.svg, Delivery__1.svg, Shopping-and-Delivery__1.svg) and
// FlatArt.tsx: flat blue #216cff fills, teal #00cbb7 accents, yellow
// #ffc220 sparingly.
//
// No icon sets, no emoji, no photographs.

import type { ReactNode } from 'react'

export type NavIconName =
  | 'home'
  | 'dashboard'
  | 'onboarding'
  | 'application'
  | 'assignments'
  | 'offers'
  | 'history'
  | 'earnings'
  | 'payouts'
  | 'notifications'
  | 'profile'
  | 'support'
  | 'ticket'
  | 'drivers'
  | 'kyc'
  | 'deliveries'
  | 'dispatch'
  | 'tracking'
  | 'reports'
  | 'roles'
  | 'audit'
  | 'car'
  | 'dollar'
  | 'more'
  | 'zone'
  | 'incentives'
  | 'invite'
  | 'gear'

type IconProps = {
  size?: number
}

function Base({
  size = 20,
  children,
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export function HomeIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M3.5 11 L12 4 L20.5 11" />
      <path d="M6 9.8 V20 h4 v-4.5 h4 V20 h4 V9.8" />
    </Base>
  )
}

export function DashboardIcon(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="4" y="4" width="7" height="7" rx="1.5" fill="#216cff" stroke="none" />
      <rect x="13" y="4" width="7" height="7" rx="1.5" />
      <rect x="4" y="13" width="7" height="7" rx="1.5" />
      <rect x="13" y="13" width="7" height="7" rx="1.5" fill="#00cbb7" stroke="none" />
    </Base>
  )
}

export function OnboardingIcon(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="6" y="4" width="12" height="17" rx="2" />
      <rect x="9.5" y="2.5" width="5" height="3" rx="1" fill="#216cff" stroke="none" />
      <path d="M9 13.5 l2 2 l4 -4.5" stroke="#00cbb7" />
    </Base>
  )
}

export function ApplicationIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M7 3 h7 l4 4 v14 H7 z" />
      <path d="M14 3 v4 h4" />
      <path d="M9.5 12 h5" stroke="#216cff" />
      <path d="M9.5 16 h5" stroke="#216cff" />
    </Base>
  )
}

export function AssignmentsIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M3 21 C7 19 9 16.5 10.5 13.5" stroke="#00cbb7" strokeDasharray="2.5 2.5" />
      <path d="M12 21 C12 21 5.5 15.8 5.5 10.5 a6.5 6.5 0 0 1 13 0 C18.5 15.8 12 21 12 21 Z" />
      <circle cx="12" cy="10.5" r="2.3" fill="#216cff" stroke="none" />
    </Base>
  )
}

export function OffersIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4 9 h16 l-1.6 3.2 h-12.8 Z" fill="#00cbb7" stroke="none" />
      <path d="M5.5 12.2 V20 h13 v-7.8" />
      <path d="M12 12.2 V20" />
      <path d="M9.5 15.5 h1 M13.5 15.5 h1" stroke="#216cff" />
    </Base>
  )
}

export function HistoryIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5 V12 l3.2 2" stroke="#216cff" />
    </Base>
  )
}

export function EarningsIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4 20 V12 M10 20 V8 M16 20 v-5" stroke="#216cff" strokeWidth={3} />
      <path d="M4 12 L10 8 L14 10.5 L20 4.5" stroke="#00cbb7" />
      <path d="M17 4.5 h3 v3" stroke="#00cbb7" />
    </Base>
  )
}

export function PayoutsIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M3 9.5 L12 4 L21 9.5 Z" fill="#216cff" stroke="none" />
      <path d="M5.5 11.5 V17 M10 11.5 V17 M14 11.5 V17 M18.5 11.5 V17" />
      <path d="M3.5 19.5 h17" />
    </Base>
  )
}

export function NotificationsIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M12 3.2 v1.6" />
      <path d="M6 16 v-5 a6 6 0 0 1 12 0 v5 l1.6 2.6 H4.4 Z" />
      <circle cx="12" cy="20" r="1.2" />
    </Base>
  )
}

export function ProfileIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="12" cy="8" r="3.8" />
      <path d="M5 20 a7 7 0 0 1 14 0" />
    </Base>
  )
}

export function SupportIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4.5 15 v-2 a7.5 7.5 0 0 1 15 0 v2" />
      <rect x="3" y="13.5" width="3.6" height="6" rx="1.6" fill="#216cff" stroke="none" />
      <rect x="17.4" y="13.5" width="3.6" height="6" rx="1.6" fill="#216cff" stroke="none" />
      <path d="M19.2 19.5 a4 4 0 0 1 -4 3.5 h-1.5" stroke="#00cbb7" />
    </Base>
  )
}

export function TicketIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M7 6 h10 a2 2 0 0 1 2 2 v1.5 a2.5 2.5 0 0 0 0 5 V16 a2 2 0 0 1 -2 2 H7 a2 2 0 0 1 -2 -2 v-1.5 a2.5 2.5 0 0 0 0 -5 V8 a2 2 0 0 1 2 -2 Z" />
      <path d="M14.5 6.5 v2 M14.5 11 v2 M14.5 15.5 v2" stroke="#216cff" />
      <circle cx="9.5" cy="12" r="1.3" fill="#00cbb7" stroke="none" />
    </Base>
  )
}

export function DriversIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4.5 13 l1.4 -4.2 A2 2 0 0 1 7.8 7.5 h8.4 a2 2 0 0 1 1.9 1.3 L19.5 13" />
      <path d="M3.5 13 h17 v4.2 a1.3 1.3 0 0 1 -1.3 1.3 H4.8 a1.3 1.3 0 0 1 -1.3 -1.3 Z" fill="#216cff" stroke="none" />
      <circle cx="7.6" cy="18.5" r="1.7" fill="#fff" />
      <circle cx="16.4" cy="18.5" r="1.7" fill="#fff" />
    </Base>
  )
}

export function KycIcon(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="8.5" cy="10.5" r="2" fill="#216cff" stroke="none" />
      <path d="M5.5 16.5 a3 3 0 0 1 6 0" />
      <path d="M14 10 h4 M14 13.5 h4" stroke="#216cff" />
      <circle cx="17.5" cy="16.8" r="2.6" fill="#00cbb7" stroke="none" />
      <path d="M16.4 16.8 l.8 .8 l1.4 -1.5" stroke="#fff" strokeWidth={1.6} />
    </Base>
  )
}

export function DeliveriesIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M12 3 L20 7 L12 11 L4 7 Z" fill="#216cff" stroke="none" />
      <path d="M4 7 v10 L12 21 v-10" />
      <path d="M20 7 v10 L12 21" />
    </Base>
  )
}

export function DispatchIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M21 3 L10.5 13.5" />
      <path d="M21 3 L14.5 21 L10.5 13.5 L3 10.5 Z" fill="#216cff" stroke="none" />
    </Base>
  )
}

export function TrackingIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M12 21 C12 21 5.5 15.8 5.5 10.5 a6.5 6.5 0 0 1 13 0 C18.5 15.8 12 21 12 21 Z" />
      <circle cx="12" cy="10.5" r="2.3" fill="#00cbb7" stroke="none" />
      <path d="M18.8 4.5 a8.5 8.5 0 0 1 0 12" />
    </Base>
  )
}

export function ReportsIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M7 3 h7 l4 4 v14 H7 z" />
      <path d="M14 3 v4 h4" />
      <path d="M10 16 v-3 M13 16 V9 M16 16 v-2" stroke="#216cff" strokeWidth={2.4} />
    </Base>
  )
}

export function RolesIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="7.5" cy="16.5" r="4" fill="#216cff" stroke="none" />
      <path d="M10.6 13.4 L19 5" />
      <path d="M15.5 8.5 l2.2 2.2 M18 6 l1.8 1.8" stroke="#00cbb7" />
    </Base>
  )
}

export function AuditIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="5" cy="6" r="1.3" fill="#216cff" stroke="none" />
      <path d="M9.5 6 h10" />
      <circle cx="5" cy="12" r="1.3" fill="#216cff" stroke="none" />
      <path d="M9.5 12 h10" />
      <circle cx="5" cy="18" r="1.3" fill="#00cbb7" stroke="none" />
      <path d="M9.5 18 h10" />
    </Base>
  )
}

export function CarIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M4.2 15.5 L5.5 12 a1 1 0 0 1 .95 -.7 h1.8 l1.85 -2.6 a1 1 0 0 1 .8 -.45 h4.2 a1 1 0 0 1 .8 .45 l1.85 2.6 h1.8 a1 1 0 0 1 .95 .7 L19.8 15.5" />
      <path d="M3 15.5 h2.5 M9.9 15.5 h4.2 M18.1 15.5 H21" />
      <circle cx="7.7" cy="17.2" r="1.8" />
      <circle cx="16.3" cy="17.2" r="1.8" />
    </Base>
  )
}

export function DollarIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M12 3.5 V20.5" />
      <path d="M16.8 6.8 C16 5.2 14.2 4.5 12 4.5 C9.2 4.5 7.5 6 7.5 7.8 C7.5 10.4 12 10.8 15 12 C17.5 13 17.5 15 16 16.6 C14.8 17.9 13.4 18.5 12 18.5 C10 18.5 8.2 17.6 7.3 16.2" />
    </Base>
  )
}

export function MoreIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="5.5" cy="12" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <circle cx="18.5" cy="12" r="1.5" />
    </Base>
  )
}

/** Zone: a map pin with a toggle centre — the same thin-line style
 *  as the other nav icons, for the Your Zone page. */
export function ZoneIcon(props: IconProps) {
  return (
    <Base {...props}>
      <path d="M12 21 C12 21 5.5 15.8 5.5 10.5 a6.5 6.5 0 0 1 13 0 C18.5 15.8 12 21 12 21 Z" />
      <circle cx="12" cy="10.5" r="2.3" fill="#216cff" stroke="none" />
    </Base>
  )
}

/** Incentives: a gift box — the Incentive Programs page. */
export function IncentivesIcon(props: IconProps) {
  return (
    <Base {...props}>
      <rect x="4" y="9" width="16" height="11" rx="1.5" />
      <path d="M12 9 V20" />
      <path d="M4 13.5 h16" />
      <path d="M12 9 C12 9 9.5 9 8.8 7.6 C8.2 6.4 9 5 10.3 5.2 C11.6 5.4 12 7 12 9 Z" />
      <path d="M12 9 C12 9 14.5 9 15.2 7.6 C15.8 6.4 15 5 13.7 5.2 C12.4 5.4 12 7 12 9 Z" />
    </Base>
  )
}

/** Invite & Earn: a person with a plus — inviting a driver. */
export function InviteIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="10" cy="8" r="3.5" />
      <path d="M3.5 20 C3.5 16 6.5 14 10 14 C12 14 13.8 14.7 15 16" />
      <path d="M18.5 14.5 V20 M15.8 17.2 h5.4" stroke="#00cbb7" />
    </Base>
  )
}

/** Gear: settings — the "Getting more offers" row on Home when
 *  online (Ann's 2026-12-09 photo). Same thin-line outline style
 *  as the other icons: a centre circle with eight short spokes. */
export function GearIcon(props: IconProps) {
  return (
    <Base {...props}>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 2.8 V5.4" />
      <path d="M12 18.6 V21.2" />
      <path d="M2.8 12 H5.4" />
      <path d="M18.6 12 H21.2" />
      <path d="M5.5 5.5 L7.3 7.3" />
      <path d="M16.7 16.7 L18.5 18.5" />
      <path d="M18.5 5.5 L16.7 7.3" />
      <path d="M7.3 16.7 L5.5 18.5" />
    </Base>
  )
}

const ICONS: Record<NavIconName, (props: IconProps) => ReactNode> = {
  home: HomeIcon,
  dashboard: DashboardIcon,
  onboarding: OnboardingIcon,
  application: ApplicationIcon,
  assignments: AssignmentsIcon,
  offers: OffersIcon,
  history: HistoryIcon,
  earnings: EarningsIcon,
  payouts: PayoutsIcon,
  notifications: NotificationsIcon,
  profile: ProfileIcon,
  support: SupportIcon,
  ticket: TicketIcon,
  drivers: DriversIcon,
  kyc: KycIcon,
  deliveries: DeliveriesIcon,
  dispatch: DispatchIcon,
  tracking: TrackingIcon,
  reports: ReportsIcon,
  roles: RolesIcon,
  audit: AuditIcon,
  car: CarIcon,
  dollar: DollarIcon,
  more: MoreIcon,
  zone: ZoneIcon,
  incentives: IncentivesIcon,
  invite: InviteIcon,
  gear: GearIcon,
}

export function NavIcon({ name, size = 20 }: IconProps & { name: NavIconName }) {
  const Icon = ICONS[name]
  return <Icon size={size} />
}

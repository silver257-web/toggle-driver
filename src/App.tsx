import { Suspense, lazy } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
const PublicLayout = lazy(() => import('./layouts/PublicLayout'))
import DashboardLayout from './layouts/DashboardLayout'
const AdminLayout = lazy(() => import('./layouts/AdminLayout'))
import RequireAuth from './components/RequireAuth'
import RequireDriverAccess from './components/RequireDriverAccess'
const RequireAdmin = lazy(() => import('./components/RequireAdmin'))
import LoadingScreen from './components/LoadingScreen'
import UpdateBanner from './components/UpdateBanner'
import { DriverProvider } from './state/driver'
// Route-level code splitting (2026-12-11): each page loads
// as its own chunk only when visited. Before this, every
// page — public site, driver portal, admin, maps — shipped
// in one 1.1 MB bundle that even the KYC form had to load
// and hold in memory. On low-memory Android phones the
// browser killed the tab whenever the file picker or
// camera opened, losing the picked document. Now each
// page, including the KYC form, loads only its own code.
const Home = lazy(() => import('./pages/Home'))
const About = lazy(() => import('./pages/About'))
const HowItWorks = lazy(() => import('./pages/HowItWorks'))
const BecomeDriver = lazy(() => import('./pages/BecomeDriver'))
const Requirements = lazy(() => import('./pages/Requirements'))
const Register = lazy(() => import('./pages/Register'))
const Login = lazy(() => import('./pages/Login'))
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'))
const ResetPassword = lazy(() => import('./pages/ResetPassword'))
const Faq = lazy(() => import('./pages/Faq'))
const Contact = lazy(() => import('./pages/Contact'))
const Help = lazy(() => import('./pages/Help'))
const Terms = lazy(() => import('./pages/Terms'))
const Privacy = lazy(() => import('./pages/Privacy'))
const StellarDemo = lazy(() => import('./pages/StellarDemo'))
const DashboardHome = lazy(() => import('./pages/driver/DashboardHome'))
const KycApplication = lazy(() => import('./pages/driver/KycApplication'))
const Assignments = lazy(() => import('./pages/driver/Assignments'))
const History = lazy(() => import('./pages/driver/History'))
const Earnings = lazy(() => import('./pages/driver/Earnings'))
const Offers = lazy(() => import('./pages/driver/Offers'))
const OfferDetail = lazy(() => import('./pages/driver/OfferDetail'))
const Zone = lazy(() => import('./pages/driver/Zone'))
const Incentives = lazy(() => import('./pages/driver/Incentives'))
const Invite = lazy(() => import('./pages/driver/Invite'))
const Notifications = lazy(() => import('./pages/driver/Notifications'))
const Profile = lazy(() => import('./pages/driver/Profile'))
const Support = lazy(() => import('./pages/driver/Support'))
const AdminDashboard = lazy(() => import('./pages/admin/Dashboard'))
const AdminDrivers = lazy(() => import('./pages/admin/Drivers'))
const AdminDriverDetail = lazy(() => import('./pages/admin/DriverDetail'))
const AdminKycQueue = lazy(() => import('./pages/admin/KycQueue'))
const AdminKycDetail = lazy(() => import('./pages/admin/KycDetail'))
const AdminDeliveries = lazy(() => import('./pages/admin/Deliveries'))
const AdminDeliveryNew = lazy(() => import('./pages/admin/DeliveryNew'))
const AdminDeliveryDetail = lazy(() => import('./pages/admin/DeliveryDetail'))
const AdminDispatch = lazy(() => import('./pages/admin/Dispatch'))
const AdminTracking = lazy(() => import('./pages/admin/Tracking'))
const AdminTrackingDetail = lazy(() => import('./pages/admin/TrackingDetail'))
const AdminEarnings = lazy(() => import('./pages/admin/Earnings'))
const AdminPayoutDetail = lazy(() => import('./pages/admin/PayoutDetail'))
const AdminOffers = lazy(() => import('./pages/admin/Offers'))
const AdminNotifications = lazy(() => import('./pages/admin/Notifications'))
const AdminReports = lazy(() => import('./pages/admin/Reports'))
const AdminSupport = lazy(() => import('./pages/admin/Support'))
const AdminSupportDetail = lazy(() => import('./pages/admin/SupportDetail'))
const AdminRoles = lazy(() => import('./pages/admin/Roles'))
const AdminAuditLogs = lazy(() => import('./pages/admin/AuditLogs'))

export default function App() {
  return (
    <DriverProvider>
      <BrowserRouter>
        <UpdateBanner />
        <Suspense fallback={<LoadingScreen />}>
        <Routes>
          {/* Public website */}
          <Route element={<PublicLayout />}>
            <Route path="/" element={<Home />} />
            <Route path="/about" element={<About />} />
            <Route path="/how-it-works" element={<HowItWorks />} />
            <Route path="/become-a-driver" element={<BecomeDriver />} />
            <Route path="/requirements" element={<Requirements />} />
            <Route path="/faq" element={<Faq />} />
            <Route path="/contact" element={<Contact />} />
            <Route path="/help" element={<Help />} />
            <Route path="/terms" element={<Terms />} />
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/stellar" element={<StellarDemo />} />
          </Route>
          <Route path="/register" element={<Register />} />
          <Route path="/login" element={<Login />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />

          {/* Driver Portal — signed-in drivers only. The access
              gate (RequireDriverAccess) sits outside the layout and
              decides where the driver belongs before any portal
              chrome mounts: while the application summary is still
              loading it holds a bare "Loading…" page, so a sign-in
              never flashes the portal shell and then vanishes
              (2026-12-05). The gate sends a driver who has not
              finished and been accepted to the KYC application form
              first — the dashboard unlocks only once an admin
              accepts them. */}
          <Route path="/driver" element={<RequireAuth />}>
            <Route element={<RequireDriverAccess />}>
              <Route element={<DashboardLayout />}>
                <Route index element={<DashboardHome />} />
                <Route path="kyc" element={<KycApplication />} />
                {/* Onboarding is retired as a section (2026-12-04):
                    the single KYC application form replaces it. */}
                <Route
                  path="onboarding"
                  element={<Navigate to="/driver/kyc" replace />}
                />
                {/* The Application status page was removed
                    (2026-12-05): the application status message
                    (with the admin's custom message) lives on Home
                    now, so the old address sends drivers there. */}
                <Route
                  path="application"
                  element={<Navigate to="/driver" replace />}
                />
                <Route path="assignments" element={<Assignments />} />
                <Route path="history" element={<History />} />
                <Route path="earnings" element={<Earnings />} />
                {/* Payouts was merged into Earnings (2026-12-05):
                    the old /driver/payouts address sends drivers to
                    the Earnings page, where the Payouts section now
                    lives. */}
                <Route
                  path="payouts"
                  element={<Navigate to="/driver/earnings" replace />}
                />
                <Route path="offers" element={<Offers />} />
                <Route
                  path="offers/:assignmentId"
                  element={<OfferDetail />}
                />
                <Route path="zone" element={<Zone />} />
                <Route path="incentives" element={<Incentives />} />
                <Route path="invite" element={<Invite />} />
                <Route path="notifications" element={<Notifications />} />
                <Route path="profile" element={<Profile />} />
                <Route path="support" element={<Support />} />
              </Route>
            </Route>
          </Route>

          {/* Super Admin Control Center — Stage 5 foundation (admin
              guard, dashboard, driver management, roles, audit logs),
              Stage 6 delivery management (create, list, detail, edit,
              cancel, send to dispatch queue), Stage 7 manual
              dispatch (queue, assign, monitor, reassign), Stage 8
              tracking (list, timeline, proof viewing, corrections),
              Stage 9 earnings & payouts (record delivery pay,
              adjustments, payout records with ledger) and Stage 10
              offers & notifications (targeted offers, in-app driver
              notifications). Support / reports are Stage 11. */}
          <Route path="/admin" element={<RequireAdmin />}>
            <Route element={<AdminLayout />}>
              <Route index element={<AdminDashboard />} />
              <Route path="drivers" element={<AdminDrivers />} />
              <Route path="drivers/:id" element={<AdminDriverDetail />} />
              <Route path="kyc" element={<AdminKycQueue />} />
              <Route path="kyc/:driverId" element={<AdminKycDetail />} />
              <Route path="deliveries" element={<AdminDeliveries />} />
              <Route path="deliveries/new" element={<AdminDeliveryNew />} />
              <Route
                path="deliveries/:id"
                element={<AdminDeliveryDetail />}
              />
              <Route path="dispatch" element={<AdminDispatch />} />
              <Route path="tracking" element={<AdminTracking />} />
              <Route path="tracking/:id" element={<AdminTrackingDetail />} />
              <Route path="earnings" element={<AdminEarnings />} />
              <Route
                path="earnings/payouts/:id"
                element={<AdminPayoutDetail />}
              />
              <Route path="offers" element={<AdminOffers />} />
              <Route path="notifications" element={<AdminNotifications />} />
              <Route path="reports" element={<AdminReports />} />
              <Route path="support" element={<AdminSupport />} />
              <Route path="support/:id" element={<AdminSupportDetail />} />
              <Route path="roles" element={<AdminRoles />} />
              <Route path="audit-logs" element={<AdminAuditLogs />} />
            </Route>
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
      </BrowserRouter>
    </DriverProvider>
  )
}

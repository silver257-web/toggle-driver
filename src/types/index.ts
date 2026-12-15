// Shared types for the Driver Portal (Stage 4).
//
// The sample-data types (Offer, Trip, CompletedTrip, NotificationItem)
// were removed with src/data/sample.ts. Pages now use the live row
// types in src/lib/database.types.ts and the joined shapes in
// src/lib/driverData.ts.

export interface EarningsPoint {
  day: string
  amount: number
}

export interface DriverProfile {
  name: string
  firstName: string
  lastName: string
  email: string
  phone: string
  city: string
  zone: string
  vehicle: string
  /** Signed URL (60 seconds) for the driver's profile picture, or
   *  null when the driver has no picture — the portal then shows
   *  the first initial instead. */
  profilePictureUrl: string | null
}

export type EarningsRange = 'week' | 'month'

# Toggle Driver — delivery drivers, paid on Stellar

Toggle Driver is a driver + delivery-operations platform (public site,
Driver Portal, Super Admin Control Center) where **driver payouts are
sent in XLM or USDC on the Stellar network** instead of slow bank
transfers. Built for Stellar Hacks: Full Orbit.

## What it does
- Drivers onboard (KYC), go online with TOGGLE NOW, accept delivery
  offers, complete trips with proof of delivery.
- Earnings accrue per delivery; each payout moves
  `under_review → processing → paid_out` with Super Admin approval.
- **Stellar payout:** driver connects Freighter / saves a Stellar
  address (Earnings → "Get paid on Stellar", chooses XLM or USDC).
  Admin opens the payout, clicks **Pay driver with Stellar**, signs in
  Freighter (testnet), and the payment is submitted to Horizon. The
  tx hash is written to the payout ledger
  (`stellar:testnet:<ASSET>:<hash>`) and linked to stellar.expert.
- Bank details remain as a fallback payment method.

## Stellar flow (testnet)
1. Driver: Freighter on Testnet, funded via Friendbot; for USDC the
   account needs a USDC trustline (issuer in `.env.example`).
2. Admin wallet: Freighter Testnet, funded; holds XLM/USDC.
3. Approve payout (→ processing) → Pay with Stellar → sign → Horizon
   submit → status `paid_out`, tx hash + explorer link on ledger.

Evidence: _add testnet tx hash + explorer link here after first run._
Contract IDs: none — native Stellar payments (no Soroban contract
needed for payouts); tx hashes are the on-chain evidence.

## Run locally
```bash
npm install
cp .env.example .env   # fill Supabase URL + anon key (your own project)
npm run dev
npm run build
```
Apply `supabase/migrations/` in order to your Supabase project
(0029 adds Stellar columns). No secrets are committed; Freighter
signing means no server key is needed for the demo.

## Stack
React + TypeScript + Vite + Tailwind, Supabase (Auth/Postgres/RLS),
Leaflet/OpenStreetMap, `@stellar/stellar-sdk`, `@stellar/freighter-api`.

## Notes
Internal DB table names are unchanged from the original platform
(renaming them would break migrations/RLS); branding is Toggle Driver
throughout the UI. Testnet only — mainnet needs rate conversion,
trustline onboarding, and compliance review.

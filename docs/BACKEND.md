# Toggle Driver — backend

React + TypeScript frontend, Supabase (Auth/Postgres/Storage) backend, Stellar testnet payouts via Freighter/Horizon (XLM/USDC).

Setup: see SETUP.md and README.md. Run `supabase/TOGGLE_MIGRATIONS_BUNDLE.sql` in a new Supabase project, set `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`, and optionally Resend env vars (`RESEND_API_KEY`, `RESEND_FROM_EMAIL` on your own verified domain) for notification email. No secrets are committed.

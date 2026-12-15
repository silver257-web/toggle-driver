# Toggle Driver — setup checklist

Original Spark Driver repo/project are NOT used. Toggle needs its own
Supabase project and its own Vercel project.

## 1. Supabase (Ann, dashboard — connector cannot create projects)
The connected Supabase connector is bound to the Spark project only and
cannot create projects or run SQL. Ann steps (~5 min):
1. supabase.com/dashboard → New project → name `toggle-driver`,
   set a strong DB password (save it in a password manager, not chat),
   region closest to Illinois (e.g. US East).
2. Wait for provisioning → SQL Editor → New query → paste
   `supabase/TOGGLE_MIGRATIONS_BUNDLE.sql` (migrations 0001–0029 in
   order, incl. 0029 Stellar payout columns) → Run. If a statement
   errors, stop and report the exact error + line; do not re-run blindly.
3. Project Settings → API: copy Project URL + anon/publishable key.
   These go in `.env` locally and Vercel env vars — never in GitHub.
   Do NOT share the service_role/secret key in chat.
4. Auth → URL Configuration: Site URL = the Toggle Vercel URL once
   deployed; add redirect `https://<toggle-domain>/**`.
5. Create Ann's admin user (Auth → Users → Add user), then promote to
   Super Admin per docs/BACKEND.md role seeding.

## 2. Stellar testnet demo (done)
`node scripts/stellar-testnet-demo.mjs` — throwaway Friendbot accounts,
25 XLM payout. Evidence tx in README. For the live app demo: Freighter
on Testnet for admin + driver, Friendbot-funded; XLM first (USDC needs
trustline).

## 3. Vercel deploy (after Supabase env exists)
App throws at startup without VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY,
so deploying before step 1 gives a blank page. Once env values exist:
1. Vercel → Add New Project → import `silver257-web/toggle-driver`
   (private is fine for Vercel) OR deploy via connector create_deployment.
2. Framework Vite, build `npm run build`, output `dist`.
3. Env vars: VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY,
   VITE_STELLAR_HORIZON_URL=https://horizon-testnet.stellar.org,
   VITE_STELLAR_USDC_ISSUER (from .env.example).
4. Deploy, verify homepage + /stellar page, then set Supabase Site URL.
Note Hobby quota: batch pushes, one commit per logical change.

## 4. Hackathon submission (Ann's yes required)
Repo must be public for DoraHacks; keep private until Ann says.
Deadline Dec 29, 2026 2:00 PM CT. Submission: repo link, live URL,
testnet tx hash from README, demo video optional.

-- Toggle Driver: Stellar payouts (testnet first).
alter table public.driver_payout_accounts
  add column if not exists stellar_address text,
  add column if not exists stellar_asset text check (stellar_asset in ('XLM','USDC'));
alter table public.driver_payout_accounts
  drop constraint if exists driver_payout_accounts_payment_method_check;
alter table public.driver_payout_accounts
  add constraint driver_payout_accounts_payment_method_check
  check (payment_method in ('bank_transfer','stellar'));
alter table public.payouts
  add column if not exists stellar_tx_hash text,
  add column if not exists stellar_asset text,
  add column if not exists stellar_destination text;

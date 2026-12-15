// Toggle Driver — Stellar testnet payouts.
// Drivers are paid in XLM or USDC on Stellar. The admin signs with
// Freighter (no server secret in the browser); the tx hash is stored
// on the payout ledger and linked to the explorer.
import {
  Asset,
  BASE_FEE,
  Horizon,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
} from '@stellar/stellar-sdk'
import {
  getAddress,
  isConnected,
  requestAccess,
  signTransaction,
} from '@stellar/freighter-api'

export const STELLAR_NETWORK = 'testnet' as const
export const HORIZON_URL =
  import.meta.env.VITE_STELLAR_HORIZON_URL ?? 'https://horizon-testnet.stellar.org'
export const NETWORK_PASSPHRASE = Networks.TESTNET
// Circle USDC issuer on Stellar testnet.
export const USDC_TESTNET_ISSUER =
  import.meta.env.VITE_STELLAR_USDC_ISSUER ??
  'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'

export type StellarAssetCode = 'XLM' | 'USDC'

export function stellarAsset(code: StellarAssetCode): Asset {
  return code === 'XLM' ? Asset.native() : new Asset('USDC', USDC_TESTNET_ISSUER)
}

export function isValidStellarAddress(address: string): boolean {
  return StrKey.isValidEd25519PublicKey(address.trim())
}

export function explorerTxUrl(hash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`
}

export function explorerAccountUrl(address: string): string {
  return `https://stellar.expert/explorer/testnet/account/${address}`
}

const LS_KEY = 'toggle-driver-stellar-address'
export function savedStellarAddress(): string {
  try { return localStorage.getItem(LS_KEY) ?? '' } catch { return '' }
}
export function saveStellarAddress(address: string) {
  try { localStorage.setItem(LS_KEY, address.trim()) } catch { /* ignore */ }
}

/** Connect Freighter and return the driver's/admin's public key. */
export async function connectFreighter(): Promise<string> {
  const conn = await isConnected()
  if (!conn.isConnected) {
    throw new Error('Freighter wallet not found. Install Freighter, switch it to Testnet, then try again — or paste a Stellar address instead.')
  }
  await requestAccess()
  const { address, error } = await getAddress()
  if (error || !address) throw new Error(error?.message ?? 'Freighter did not return an address.')
  return address
}

export interface StellarPaymentResult {
  hash: string
  from: string
  to: string
  amount: string
  asset: StellarAssetCode
  explorerUrl: string
}

/**
 * Send a testnet payment from the connected Freighter wallet to a
 * driver. Amount is the payout amount (testnet demo: 1 unit = $1 of
 * payout; production would convert at a quoted rate / pay USDC 1:1).
 */
export async function sendStellarPayout(opts: {
  destination: string
  amount: number
  asset: StellarAssetCode
  memo?: string
}): Promise<StellarPaymentResult> {
  const destination = opts.destination.trim()
  if (!isValidStellarAddress(destination)) {
    throw new Error('That is not a valid Stellar address (it should start with G and be 56 characters).')
  }
  if (!(opts.amount > 0)) throw new Error('Payout amount must be greater than zero.')
  const from = await connectFreighter()
  const server = new Horizon.Server(HORIZON_URL)
  const account = await server.loadAccount(from)
  const amount = opts.amount.toFixed(7).replace(/\.?0+$/, '')
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      Operation.payment({
        destination,
        asset: stellarAsset(opts.asset),
        amount,
      }),
    )
    .setTimeout(180)
    .build()
  const signed = await signTransaction(tx.toXDR(), {
    networkPassphrase: NETWORK_PASSPHRASE,
    address: from,
  })
  if (signed.error || !signed.signedTxXdr) {
    throw new Error(signed.error?.message ?? 'Freighter did not sign the transaction.')
  }
  const { Transaction } = await import('@stellar/stellar-sdk')
  const result = await server.submitTransaction(
    new Transaction(signed.signedTxXdr, NETWORK_PASSPHRASE),
  )
  return {
    hash: result.hash,
    from,
    to: destination,
    amount,
    asset: opts.asset,
    explorerUrl: explorerTxUrl(result.hash),
  }
}

/** Testnet balance lookup (XLM + USDC) for display. */
export async function stellarBalances(address: string) {
  const server = new Horizon.Server(HORIZON_URL)
  const account = await server.loadAccount(address.trim())
  return account.balances.map((b) => ({
    asset: b.asset_type === 'native' ? 'XLM' : (b as { asset_code?: string }).asset_code ?? b.asset_type,
    balance: b.balance,
  }))
}

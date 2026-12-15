// Driver-facing Stellar wallet panel: connect Freighter or paste an
// address; payouts land here in XLM / USDC on Stellar testnet.
import { useState } from 'react'
import Field from './Field'
import PillButton from './PillButton'
import {
  connectFreighter,
  explorerAccountUrl,
  isValidStellarAddress,
  savedStellarAddress,
  saveStellarAddress,
  stellarBalances,
} from '../lib/stellar'
import { supabase } from '../lib/supabase'

export default function StellarWalletPanel({ driverId }: { driverId?: string }) {
  const [address, setAddress] = useState(savedStellarAddress())
  const [asset, setAsset] = useState<'XLM' | 'USDC'>('USDC')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [balances, setBalances] = useState<string>('')

  async function persist(addr: string) {
    saveStellarAddress(addr)
    if (driverId) {
      // Best-effort: column arrives with migration 0029; local save
      // above keeps the demo working before it is applied.
      await supabase
        .from('driver_payout_accounts')
        .update({ stellar_address: addr, stellar_asset: asset } as never)
        .eq('driver_id', driverId)
    }
  }

  async function onConnect() {
    setError(''); setMessage('')
    try {
      const addr = await connectFreighter()
      setAddress(addr)
      await persist(addr)
      setMessage('Freighter connected. Payouts will be sent to this Stellar address.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not connect Freighter.')
    }
  }

  async function onSave() {
    setError(''); setMessage('')
    if (!isValidStellarAddress(address)) {
      setError('Enter a valid Stellar address (starts with G, 56 characters).')
      return
    }
    await persist(address.trim())
    setMessage(`Saved. You will be paid in ${asset} on Stellar (testnet).`)
    try {
      const b = await stellarBalances(address)
      setBalances(b.map((x) => `${x.balance} ${x.asset}`).join(' · '))
    } catch {
      setBalances('Account not funded on testnet yet — fund it with Friendbot to receive payouts.')
    }
  }

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h2 className="section-title">Get paid on Stellar</h2>
      <p className="field-hint">
        Toggle Driver pays drivers in XLM or USDC on the Stellar
        network — fast, low-fee, and verifiable on-chain. Connect
        Freighter (Testnet) or paste your Stellar address.
      </p>
      <Field
        label="Stellar wallet address"
        value={address}
        onChange={(e) => setAddress(e.target.value)}
        placeholder="G..."
      />
      <label className="field-hint" style={{ display: 'block', margin: '8px 0' }}>
        Preferred payout asset:{' '}
        <select value={asset} onChange={(e) => setAsset(e.target.value as 'XLM' | 'USDC')}>
          <option value="USDC">USDC (stablecoin)</option>
          <option value="XLM">XLM</option>
        </select>
      </label>
      <div className="offer-actions">
        <PillButton onClick={() => void onConnect()}>Connect Freighter</PillButton>
        <PillButton variant="outline-light" onClick={() => void onSave()}>
          Save Stellar address
        </PillButton>
      </div>
      {message && <p className="status-banner">{message}</p>}
      {error && <p className="error">{error}</p>}
      {balances && <p className="field-hint">Testnet balance: {balances}</p>}
      {isValidStellarAddress(address) && (
        <p className="field-hint">
          <a href={explorerAccountUrl(address.trim())} target="_blank" rel="noreferrer">
            View account on Stellar explorer
          </a>
        </p>
      )}
    </div>
  )
}

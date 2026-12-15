// Public demo of the Stellar payout flow for hackathon judges:
// driver wallet panel + how an admin payout settles on-chain.
import StellarWalletPanel from '../components/StellarWalletPanel'

export default function StellarDemo() {
  return (
    <section style={{ maxWidth: 720, margin: '0 auto', padding: 24 }}>
      <h1>Toggle Driver payouts on Stellar</h1>
      <p>
        Drivers choose XLM or USDC. Admins approve a payout
        (under review → processing), then pay it on Stellar testnet
        from Freighter. The transaction hash is stored on the payout
        ledger with a stellar.expert explorer link — every payout is
        verifiable on-chain.
      </p>
      <StellarWalletPanel />
    </section>
  )
}

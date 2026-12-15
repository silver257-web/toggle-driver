// Toggle Driver — Stellar testnet payout demo (throwaway accounts, no secrets stored)
// Generates admin + driver testnet keypairs, funds via Friendbot, sends 25 XLM payout.
import {Keypair, Horizon, TransactionBuilder, Networks, Operation, Asset, BASE_FEE, Memo} from '@stellar/stellar-sdk';
const server=new Horizon.Server('https://horizon-testnet.stellar.org');
const admin=Keypair.random(), driver=Keypair.random();
console.log('Admin (payer):',admin.publicKey());
console.log('Driver (payee):',driver.publicKey());
for(const kp of [admin,driver]){
  const r=await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if(!r.ok) throw new Error('Friendbot failed: '+await r.text());
  console.log('Friendbot funded',kp.publicKey());
}
const acct=await server.loadAccount(admin.publicKey());
const tx=new TransactionBuilder(acct,{fee:BASE_FEE,networkPassphrase:Networks.TESTNET})
 .addOperation(Operation.payment({destination:driver.publicKey(),asset:Asset.native(),amount:'25'}))
 .addMemo(Memo.text('Toggle Driver payout demo')).setTimeout(120).build();
tx.sign(admin);
const res=await server.submitTransaction(tx);
console.log(JSON.stringify({hash:res.hash,ledger:res.ledger,from:admin.publicKey(),to:driver.publicKey(),amount:'25 XLM',explorer:`https://stellar.expert/explorer/testnet/tx/${res.hash}`},null,2));

import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { config, LAMPORTS } from './config';

export const connection = new Connection(config.rpcUrl, 'confirmed');
export const merchant = new PublicKey(config.merchantWallet); // throws early if invalid

export function newReference(): string {
  return Keypair.generate().publicKey.toBase58(); // only the public key is needed
}

export function isValidAddress(value: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  try {
    new PublicKey(value);
    return true;
  } catch {
    return false;
  }
}

export function toSol(lamports: number): string {
  return (lamports / LAMPORTS).toFixed(9).replace(/\.?0+$/, '');
}

export function solanaPayUri(lamports: number, reference: string): string {
  const params = new URLSearchParams({ amount: toSol(lamports), reference, label: 'PumpStreamBot' });
  return `solana:${merchant.toBase58()}?${params.toString()}`;
}

/** Returns the signature of a confirmed transaction that pays this order, or null. */
export async function findPayment(reference: string, expectedLamports: number): Promise<string | null> {
  const signatures = await connection.getSignaturesForAddress(new PublicKey(reference), { limit: 25 }, 'confirmed');
  const minimum = Math.ceil(expectedLamports * 0.99);

  for (const info of signatures) {
    if (info.err) continue;
    const tx = await connection.getTransaction(info.signature, {
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 0,
    });
    if (!tx?.meta || tx.meta.err) continue;

    const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses });
    for (let i = 0; i < keys.length; i++) {
      if (keys.get(i)?.toBase58() !== merchant.toBase58()) continue;
      const received = tx.meta.postBalances[i] - tx.meta.preBalances[i];
      if (received >= minimum) return info.signature;
    }
  }
  return null;
}

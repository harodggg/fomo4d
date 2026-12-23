import { hash } from 'starknet';

// Same logic as scripts/create_commitment.ts, browser compatible.
export function generateSalt() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(31));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `0x${hex}`;
}

export function createCommitment(roundId, playerAddress, salt = generateSalt()) {
  if (!playerAddress || BigInt(playerAddress) === 0n) {
    throw new Error('playerAddress must be a non-zero Starknet address');
  }

  const saltHex = `0x${BigInt(salt).toString(16)}`;
  const commitment = hash.computePoseidonHashOnElements([roundId, playerAddress, saltHex]);

  return { commitment, salt: saltHex };
}

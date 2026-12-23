import { hash, type BigNumberish } from 'starknet';

export interface CommitmentResult {
  commitment: string;
  salt: string;
}

export function generateSalt(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(31));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `0x${hex}`;
}

export function createCommitment(
  roundId: BigNumberish,
  playerAddress: string,
  salt: BigNumberish = generateSalt(),
): CommitmentResult {
  if (!playerAddress || BigInt(playerAddress) === 0n) {
    throw new Error('playerAddress must be a non-zero Starknet address');
  }

  const saltHex = `0x${BigInt(salt).toString(16)}`;
  const commitment = hash.computePoseidonHashOnElements([
    roundId,
    playerAddress,
    saltHex,
  ]);

  return { commitment, salt: saltHex };
}




console.log(createCommitment(1n,"0x0291aec1c63ed1db6dd4521fe7287249dd0121e684fadd323446b5e745fc3f68"))

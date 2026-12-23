import { RpcProvider, hash } from 'starknet';

export const CONTRACT = '0x03609ea25107328cf051706b7de05590c76a1002285d21e36d56816ebb4054b9';
export const STRK = '0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d';
export const RPC_URL = import.meta.env.VITE_RPC_URL || 'https://starknet-rpc.publicnode.com';
export const provider = new RpcProvider({ nodeUrl: RPC_URL });

export const hexOf = (n) => `0x${BigInt(n).toString(16)}`;
export const short = (v, a = 6, b = 4) => (v && v.length > a + b + 3 ? `${v.slice(0, a)}...${v.slice(-b)}` : v || '');
export const errorText = (e) => {
  if (!e) return '未知错误';
  if (typeof e === 'string') return e;
  if (e.message) return String(e.message);
  if (e.error?.message) return String(e.error.message);
  try {
    const text = JSON.stringify(e);
    if (text && text !== '{}') return text;
  } catch {}
  return String(e);
};
export const sameHex = (a, b) => {
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
};

const u256 = (res) => BigInt(res?.[0] ?? '0x0') + (BigInt(res?.[1] ?? '0x0') << 128n);
export const fmtStrk = (wei) => {
  if (wei === null || wei === undefined) return '-';
  const v = Number(wei) / 1e18;
  return `${v.toLocaleString('en-US', { maximumFractionDigits: 4 })} STRK`;
};

export async function fetchChainState() {
  const val = (r) => (typeof r === 'string' ? r : r.value);
  const [blockNumber, roundRes, endRes, buyerRes, costRes, potRes] = await Promise.all([
    provider.getBlockNumber(),
    provider.getStorageAt(CONTRACT, hash.starknetKeccak('round_id'), 'latest'),
    provider.getStorageAt(CONTRACT, hash.starknetKeccak('end_block'), 'latest'),
    provider.callContract({ contractAddress: CONTRACT, entrypoint: 'get_last_buyer', calldata: [] }, 'latest'),
    provider.getStorageAt(CONTRACT, hash.starknetKeccak('strk_cost'), 'latest'),
    provider.callContract({ contractAddress: STRK, entrypoint: 'balance_of', calldata: [CONTRACT] }, 'latest'),
  ]);
  return {
    blockNumber,
    roundId: BigInt(val(roundRes)),
    endBlock: BigInt(val(endRes)),
    lastBuyer: hexOf(BigInt(val(buyerRes?.[0] ?? '0x0'))),
    cost: BigInt(val(costRes)),
    pot: u256(potRes),
  };
}

export const fmtTime = (seconds) => {
  if (seconds === null) return '-';
  if (seconds <= 0) return '已结束';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0 ? `${h}时${m}分` : `${m}分${s}秒`;
};

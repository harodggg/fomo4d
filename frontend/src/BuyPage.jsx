import { useEffect, useState } from 'react';
import { CONTRACT, STRK, fmtStrk, fmtTime, sameHex, short, errorText } from './contract.js';
import { createCommitment } from './commitment.js';
import { loadSecrets, saveSecrets } from './storage.js';

function CopyField({ label, value, hint }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-field">
      <div className="copy-head">
        <span className="label">{label}</span>
        {hint && <span className="hint">{hint}</span>}
      </div>
      <div className="copy-body">
        <code>{value}</code>
        <button
          className="btn ghost sm"
          onClick={() => {
            navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? '已复制' : '复制'}
        </button>
      </div>
    </div>
  );
}

export default function BuyPage({ account, chainOk, info, refresh, connectButton }) {
  const [secrets, setSecrets] = useState(loadSecrets);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [txHash, setTxHash] = useState('');

  const roundId = info.roundId?.toString();
  const current = secrets.find(
    (s) => s.roundId === roundId && account && sameHex(s.playerAddress, account.address),
  );

  // Auto-create and persist a salt for this wallet + round.
  useEffect(() => {
    if (!account || !chainOk || !roundId || current) return;
    try {
      const result = createCommitment(info.roundId, account.address);
      const next = [
        ...loadSecrets(),
        {
          roundId,
          playerAddress: account.address,
          commitment: result.commitment,
          salt: result.salt,
          createdAt: Date.now(),
        },
      ];
      saveSecrets(next);
      setSecrets(next);
    } catch (e) {
      setError(errorText(e));
    }
  }, [account, chainOk, roundId, current, info.roundId]);

  const ended = info.endBlock !== null && info.blockNumber >= Number(info.endBlock);
  const blocksLeft = info.endBlock === null ? null : Math.max(0, Number(info.endBlock - BigInt(info.blockNumber)));
  const isLastBuyer = current && sameHex(current.commitment, info.lastBuyer);

  async function handleBuy() {
    setError('');
    setOk('');
    setTxHash('');
    if (!current?.commitment) return;
    setBusy(true);
    try {
      const cost = info.cost ?? 10_000_000_000_000_000_000n;
      const tx = await account.execute([
        {
          contractAddress: STRK,
          entrypoint: 'approve',
          calldata: [CONTRACT, cost.toString(), '0'],
        },
        {
          contractAddress: CONTRACT,
          entrypoint: 'buy_key',
          calldata: [current.commitment],
        },
      ]);
      setTxHash(tx.transaction_hash);
      setOk('交易已提交，等待链上确认...');
      await refresh();
      setOk('购买成功！你已成为当前最后买家。');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>购买钥匙</h2>
          <p>提交 commitment 成为最后买家，赢取奖池。</p>
        </div>
        <div className="stats">
          <div className="stat">
            <span>当前轮次</span>
            <strong>#{roundId ?? '-'}</strong>
          </div>
          <div className="stat">
            <span>剩余时间</span>
            <strong>{fmtTime(blocksLeft === null ? null : blocksLeft * 2)}</strong>
          </div>
          <div className="stat">
            <span>区块</span>
            <strong>{info.blockNumber} / {info.endBlock?.toString() ?? '-'}</strong>
          </div>
        </div>
      </div>

      {!account ? (
        <div className="card center-card">
          <div className="empty-icon">🔑</div>
          <h3>连接钱包开始游戏</h3>
          <p className="muted">支持 ArgentX、Braavos 等 Starknet 钱包，仅主网可用。</p>
          {connectButton}
        </div>
      ) : !chainOk ? (
        <div className="card notice warn">请先将钱包切换到 Starknet 主网后再购买。</div>
      ) : !current ? (
        <div className="card notice">正在生成并保存你的 commitment...</div>
      ) : (
        <div className="buy-layout">
          <div className="card buy-card">
            <div className="steps">
              <div className="step done">
                <span>1</span> 生成密钥
              </div>
              <div className="step-line" />
              <div className="step active">
                <span>2</span> 提交购买
              </div>
            </div>

            <div className="address-row">
              <div>
                <span className="label">购买地址</span>
                <div className="address">{short(account.address, 10, 8)}</div>
              </div>
              <span className="pill green">主网</span>
            </div>

            <CopyField label="Commitment（链上公开）" value={current.commitment} />
            <CopyField
              label="Salt（领奖凭证）"
              value={current.salt}
              hint="已自动保存到浏览器"
            />

            <div className="tip">
              请勿清除浏览器数据。开奖时需要用同一浏览器中的 Salt 领取奖池。
            </div>

            <button className="btn primary lg full" disabled={busy || ended} onClick={handleBuy}>
              {busy ? '提交中...' : ended ? '本轮已结束' : `购买钥匙 · ${fmtStrk(info.cost ?? 10_000_000_000_000_000_000n)}`}
            </button>

            {isLastBuyer && !ended && (
              <div className="status ok">你目前是最后买家，保持领先到本轮结束即可领奖。</div>
            )}
            {error && <div className="status error">{error}</div>}
            {ok && (
              <div className="status ok">
                {ok}
                {txHash && (
                  <a href={`https://voyager.online/tx/${txHash}`} target="_blank" rel="noreferrer">
                    查看交易
                  </a>
                )}
              </div>
            )}
          </div>

          <div className="side">
            <div className="card">
              <span className="label">当前最后买家 Commitment</span>
              <code className="block-code">
                {info.lastBuyer && BigInt(info.lastBuyer) !== 0n ? info.lastBuyer : '暂无'}
              </code>
              {isLastBuyer && <div className="status ok sm">这是你</div>}
            </div>
            <div className="card rules">
              <h4>规则说明</h4>
              <ul>
                <li>每次购买都会成为新的最后买家。</li>
                <li>结束前最后 30 个区块内购买，会延长 30 个区块。</li>
                <li>轮次结束后，凭借 Salt 领取奖池。</li>
              </ul>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

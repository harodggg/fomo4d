import { useState } from 'react';
import { CONTRACT, errorText, hexOf, sameHex, short } from './contract.js';
import { loadSecrets, saveSecrets } from './storage.js';

export default function ClaimPage({ account, chainOk, info, refresh, connectButton, onClaimed }) {
  const [secrets, setSecrets] = useState(loadSecrets);
  const [form, setForm] = useState(() => {
    const first = loadSecrets()[0];
    return {
      roundId: first?.roundId || String(info.roundId ?? 1),
      playerAddress: first?.playerAddress || '',
      salt: first?.salt || '',
    };
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [txHash, setTxHash] = useState('');

  const ended = info.endBlock !== null && info.blockNumber >= Number(info.endBlock);
  const roundMatches = info.roundId !== null && String(info.roundId) === String(form.roundId);
  const hasBuyer = info.lastBuyer !== null && !sameHex(info.lastBuyer, 0);

  function statusOf(record) {
    if (!hasBuyer || !sameHex(record.commitment, info.lastBuyer)) {
      return { text: '未中奖', cls: 'muted' };
    }
    if (String(record.roundId) !== String(info.roundId)) return { text: '已过期', cls: 'muted' };
    if (!ended) return { text: '等待开奖', cls: 'wait' };
    return { text: '可领取', cls: 'green' };
  }

  function pick(record) {
    setForm({ roundId: record.roundId, playerAddress: record.playerAddress, salt: record.salt });
    setError('');
    setOk('');
  }

  async function handleClaim() {
    setError('');
    setOk('');
    setTxHash('');
    setBusy(true);
    try {
      const roundId = BigInt(form.roundId.trim());
      const player = BigInt(form.playerAddress.trim());
      if (player === 0n) throw new Error('玩家地址不能为 0');
      const salt = hexOf(BigInt(form.salt.trim()));
      const tx = await account.execute([
        {
          contractAddress: CONTRACT,
          entrypoint: 'claim_jackpot',
          calldata: [roundId.toString(), hexOf(player), salt],
        },
        {
          contractAddress: CONTRACT,
          entrypoint: 'start_next_round_game',
          calldata: [],
        },
      ]);
      setTxHash(tx.transaction_hash);
      setOk('领取并开始新游戏交易已提交，等待链上确认...');
      await refresh();
      const next = loadSecrets().filter(
        (s) =>
          !(
            s.roundId === roundId.toString() &&
            sameHex(s.playerAddress, player) &&
            sameHex(s.salt, salt)
          ),
      );
      saveSecrets(next);
      setSecrets(next);
      onClaimed?.(next);
      setOk('领取成功，新一轮游戏已开始！');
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
          <h2>领取奖池</h2>
          <p>选择已保存的密钥，或手动输入 Round、地址与 Salt。</p>
        </div>
        <div className="stats">
          <div className="stat">
            <span>当前轮次</span>
            <strong>#{info.roundId?.toString() ?? '-'}</strong>
          </div>
          <div className="stat">
            <span>轮次状态</span>
            <strong className={ended ? 'green-text' : ''}>{ended ? '已结束' : '进行中'}</strong>
          </div>
        </div>
      </div>

      {!account ? (
        <div className="card center-card">
          <div className="empty-icon">🏆</div>
          <h3>连接钱包领取奖池</h3>
          <p className="muted">请连接你的 Starknet 主网钱包。</p>
          {connectButton}
        </div>
      ) : !chainOk ? (
        <div className="card notice warn">请先将钱包切换到 Starknet 主网后再领取。</div>
      ) : (
        <div className="claim-layout">
          <div className="side">
            <div className="card">
              <div className="card-title-row">
                <h4>已保存的密钥</h4>
                <span className="pill">{secrets.length}</span>
              </div>
              {secrets.length === 0 ? (
                <p className="muted small">暂无保存的 Salt，请先在「购买」页面生成。</p>
              ) : (
                <div className="secret-list">
                  {secrets.map((s) => {
                    const st = statusOf(s);
                    const active = s.salt === form.salt && s.playerAddress === form.playerAddress;
                    return (
                      <button
                        key={`${s.roundId}-${s.playerAddress}-${s.salt}`}
                        className={`secret-item ${active ? 'active' : ''}`}
                        onClick={() => pick(s)}
                      >
                        <div>
                          <strong>Round #{s.roundId}</strong>
                          <span className="mono">{short(s.commitment, 10, 8)}</span>
                        </div>
                        <span className={`pill ${st.cls}`}>{st.text}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="card">
              <span className="label">当前最后买家 Commitment</span>
              <code className="block-code">
                {hasBuyer ? info.lastBuyer : '暂无'}
              </code>
              {hasBuyer && ended && roundMatches && (
                <div className="status ok sm">本轮已结束，可凭正确 Salt 领取。</div>
              )}
              {hasBuyer && !ended && (
                <div className="status wait sm">本轮进行中，结束后才能领取。</div>
              )}
            </div>
          </div>

          <div className="card claim-card">
            <h4>验证并领取</h4>
            <div className="field">
              <label>Round ID</label>
              <input
                value={form.roundId}
                placeholder="1"
                onChange={(e) => setForm({ ...form, roundId: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Player Address</label>
              <input
                value={form.playerAddress}
                placeholder="0x..."
                onChange={(e) => setForm({ ...form, playerAddress: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Salt</label>
              <input
                value={form.salt}
                placeholder="0x..."
                onChange={(e) => setForm({ ...form, salt: e.target.value })}
              />
            </div>

            <button
              className="btn primary lg full"
              disabled={busy || !form.roundId || !form.playerAddress || !form.salt}
              onClick={handleClaim}
            >
              {busy ? '提交中...' : '领取奖池 · Claim Jackpot'}
            </button>

            <div className="tip">
              合约会校验 Poseidon(round_id, player_address, salt) 是否等于当前最后买家。领取成功后会自动调用
              start_next_round_game 开始下一轮游戏。
            </div>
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
        </div>
      )}
    </div>
  );
}

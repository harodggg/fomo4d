import { useEffect, useState } from 'react';
import { CONTRACT, STRK, errorText, fmtStrk, hexOf, provider, sameHex, short } from './contract.js';
import { createCommitment } from './commitment.js';
import { loadSecrets, saveSecrets } from './storage.js';

const DAPP_NAME = (import.meta.env.VITE_SHADOW_DAPP_NAME || 'fomo4d').trim();
const ANONYMIZER = '0x04f33230dc57855c6e7eabe66dfa0fde82c5458fd0e54827cdb7cb4c474888a7';
const POOL = '0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a';
const NONCE = '0x0';
const DEFAULT_POOL_FEE = 4_500_000_000_000_000_000n;

const decodeU256 = (res) => BigInt(res?.[0] ?? 0) + (BigInt(res?.[1] ?? 0) << 128n);
const zeroTransfer = (recipient) => ({
  contractAddress: STRK,
  entrypoint: 'transfer',
  calldata: [recipient, '0x0', '0x0'],
});

function parseAmount(value) {
  const text = value.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error('请输入有效的 STRK 数量');
  const [whole, frac = ''] = text.split('.');
  if (frac.length > 18) throw new Error('STRK 最多支持 18 位小数');
  const wei = BigInt(whole + frac.padEnd(18, '0'));
  if (wei <= 0n) throw new Error('数量必须大于 0');
  return wei;
}

function formatInputAmount(wei) {
  const text = wei.toString().padStart(19, '0');
  const whole = text.slice(0, -18);
  const frac = text.slice(-18).slice(0, 6).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

function versionAtLeast(version, target) {
  const a = String(version).split('.').map(Number);
  const b = String(target).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

async function resolveShadow(account) {
  let partial;
  try {
    partial = await account.strk20ShadowAccountCommitment(DAPP_NAME);
  } catch (e) {
    throw new Error(`钱包计算 Shadow Account commitment 失败: ${errorText(e)}`);
  }
  let res;
  try {
    res = await provider.callContract(
      {
        contractAddress: ANONYMIZER,
        entrypoint: 'get_shadow_accounts',
        calldata: [partial, NONCE, '0x1', '0x0'],
      },
      'latest',
    );
  } catch (e) {
    throw new Error(`读取 Shadow Account 链上地址失败: ${errorText(e)}`);
  }
  if (res.length < 4 || BigInt(res[0]) !== 1n) throw new Error('解析 Shadow Account 返回数据异常');
  return { address: res[2], deployed: BigInt(res[3]) !== 0n, partial };
}

export default function PrivacyPage({ account, chainOk, info, refresh, walletApiVersions = [], connectButton }) {
  const [resolveNonce, setResolveNonce] = useState(0);
  const [shadow, setShadow] = useState(null);
  const [shadowBalance, setShadowBalance] = useState(null);
  const [shielded, setShielded] = useState(null);
  const [secrets, setSecrets] = useState(loadSecrets);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [txHash, setTxHash] = useState('');
  const [needsRegister, setNeedsRegister] = useState(false);
  const [poolFee, setPoolFee] = useState(DEFAULT_POOL_FEE);

  useEffect(() => {
    if (!chainOk) return;
    provider
      .callContract({ contractAddress: POOL, entrypoint: 'get_fee_amount', calldata: [] }, 'latest')
      .then((res) => setPoolFee(decodeU256(res)))
      .catch(() => {});
  }, [chainOk]);

  const cost = info?.cost ?? 10_000_000_000_000_000_000n;
  const roundId = info?.roundId?.toString();
  const ended =
    info?.blockNumber !== null &&
    info?.blockNumber !== undefined &&
    info?.endBlock !== null &&
    info?.endBlock !== undefined &&
    info.blockNumber >= Number(info.endBlock);
  const current = secrets.find(
    (s) => s.roundId === roundId && shadow && sameHex(s.playerAddress, shadow.address),
  );

  useEffect(() => {
    if (!shadow || !roundId || !chainOk) return;
    const list = loadSecrets();
    if (list.some((s) => s.roundId === roundId && sameHex(s.playerAddress, shadow.address))) {
      setSecrets(list);
      return;
    }
    try {
      const result = createCommitment(info.roundId, shadow.address);
      const next = [
        ...list,
        {
          roundId,
          playerAddress: shadow.address,
          commitment: result.commitment,
          salt: result.salt,
          shadow: true,
          createdAt: Date.now(),
        },
      ];
      saveSecrets(next);
      setSecrets(next);
    } catch (e) {
      setError(errorText(e));
    }
  }, [shadow, roundId, chainOk, info?.roundId]);

  useEffect(() => {
    let cancelled = false;
    setShadow(null);
    setShadowBalance(null);
    setShielded(null);
    setError('');
    setOk('');
    setTxHash('');
    setNeedsRegister(false);
    if (!account || !chainOk) return undefined;
    if (
      typeof account.strk20ShadowAccountCommitment !== 'function' ||
      typeof account.strk20InvokeTransaction !== 'function'
    ) {
      setError('当前钱包不支持 STRK20 隐私池，请使用支持 Wallet API ≥ 0.10.4 的钱包（如 Ready / Xverse）。');
      return undefined;
    }
    if (walletApiVersions.length > 0 && !walletApiVersions.some((v) => versionAtLeast(v, '0.10.4'))) {
      setError(
        `当前钱包 Wallet API 版本为 ${walletApiVersions.join(', ')}，Shadow Account 需要 ≥ 0.10.4，请升级钱包扩展。`,
      );
      return undefined;
    }
    resolveShadow(account)
      .then(async (result) => {
        if (cancelled) return;
        setShadow(result);
        await refreshShadowBalance(result.address);
      })
      .catch((e) => {
        if (cancelled) return;
        const text = errorText(e);
        if (text.toUpperCase().includes('NOT_REGISTERED')) {
          setNeedsRegister(true);
          setError('当前账户尚未注册 STRK20 隐私池，请点击“注册隐私账户”或在钱包内 Shield STRK。');
        } else {
          setError(`解析 Shadow Account 失败: ${text}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [account, chainOk, resolveNonce, walletApiVersions]);

  async function refreshShadowBalance(address) {
    try {
      const res = await provider.callContract(
        { contractAddress: STRK, entrypoint: 'balance_of', calldata: [address] },
        'latest',
      );
      setShadowBalance(decodeU256(res));
    } catch {
      setShadowBalance(null);
    }
  }

  function handleError(e) {
    const text = errorText(e);
    if (text.toUpperCase().includes('NOT_REGISTERED')) {
      setNeedsRegister(true);
      setError('请先注册 STRK20 隐私账户。');
    } else if (/insufficient funds|insufficient fee|pay fee/i.test(text)) {
      setError('隐私池（Shielded）STRK 余额不足，无法支付隐私交易手续费。请先在钱包内 Shield 更多 STRK。');
    } else {
      setError(text);
    }
  }

  async function runAction(kind, actions, label) {
    setBusy(kind);
    setError('');
    setOk('');
    setTxHash('');
    setNeedsRegister(false);
    try {
      setOk('请在钱包中确认并等待生成零知识证明（可能需要几十秒）...');
      const result = await account.strk20InvokeTransaction(actions);
      setTxHash(result.transaction_hash);
      setOk('交易已提交，等待链上确认...');
      await provider.waitForTransaction(result.transaction_hash);
      if (shadow) await refreshShadowBalance(shadow.address);
      await refresh?.();
      setShielded(null);
      setOk(label);
      return true;
    } catch (e) {
      setOk('');
      handleError(e);
      return false;
    } finally {
      setBusy('');
    }
  }

  async function handleSendToShadow() {
    try {
      const wei = parseAmount(amount);
      if (shielded === null) throw new Error('请先点击「授权读取隐私余额」');
      if (shielded < wei + poolFee) {
        throw new Error(
          `隐私池余额不足：需要至少 ${fmtStrk(wei + poolFee)}（含隐私池手续费 ${fmtStrk(poolFee)}），当前 ${fmtStrk(shielded)}`,
        );
      }
      if (!shadow) throw new Error('Shadow Account 尚未解析完成');
      const actions = [
        { type: 'withdraw', token: STRK, amount: hexOf(wei), recipient: shadow.address },
        {
          type: 'shadow_account_invoke',
          dapp_name: DAPP_NAME,
          nonce: NONCE,
          calls: [zeroTransfer(shadow.address)],
          collect_policy: { type: 'exact', amount: '0x0' },
        },
      ];
      const done = await runAction('send', actions, '已从隐私池发送到 Shadow Account。');
      if (done) setAmount('');
    } catch (e) {
      setOk('');
      setError(errorText(e));
    }
  }

  async function handleBet() {
    if (!shadow) return;
    if (!current) {
      setError('正在生成下注密钥，请稍候。');
      return;
    }
    if (ended) {
      setError('本轮已结束，无法下注。');
      return;
    }
    if (shielded === null) {
      setError('请先点击「授权读取隐私余额」。');
      return;
    }
    // Shadow Account 余额不足时，同一笔隐私交易内从隐私池补足下注金额。
    const needWithdraw = shadowBalance === null || shadowBalance < cost;
    const required = needWithdraw ? cost + poolFee : poolFee;
    if (shielded < required) {
      setError(
        needWithdraw
          ? `隐私池余额不足：直接下注需要至少 ${fmtStrk(cost + poolFee)}（下注 ${fmtStrk(cost)} + 隐私池手续费 ${fmtStrk(poolFee)}），当前 ${fmtStrk(shielded)}。`
          : `隐私池余额不足：每笔隐私交易需从隐私池扣除手续费 ${fmtStrk(poolFee)}，当前 ${fmtStrk(shielded)}，请先在钱包内 Shield 更多 STRK。`,
      );
      return;
    }
    const invoke = {
      type: 'shadow_account_invoke',
      dapp_name: DAPP_NAME,
      nonce: NONCE,
      calls: [
        {
          contractAddress: STRK,
          entrypoint: 'approve',
          calldata: [CONTRACT, hexOf(cost), '0x0'],
        },
        {
          contractAddress: CONTRACT,
          entrypoint: 'buy_key',
          calldata: [current.commitment],
        },
      ],
      collect_policy: { type: 'exact', amount: '0x0' },
    };
    const actions = needWithdraw
      ? [{ type: 'withdraw', token: STRK, amount: hexOf(cost), recipient: shadow.address }, invoke]
      : [invoke];
    await runAction('bet', actions, '隐私下注成功！');
  }

  async function handleRegister() {
    const done = await runAction('register', [{ type: 'register' }], '隐私账户注册成功。');
    if (done) setResolveNonce((n) => n + 1);
  }

  async function readShielded() {
    setBusy('balance');
    setError('');
    try {
      const balances = await account.strk20Balances([STRK]);
      const entry = balances.find((b) => sameHex(b.token, STRK));
      setShielded(BigInt(entry?.balance ?? 0));
      setNeedsRegister(false);
    } catch (e) {
      handleError(e);
    } finally {
      setBusy('');
    }
  }

  const hasShadowFunds = shadowBalance !== null && shadowBalance > 0n;
  const activeStep = shadowBalance !== null && shadowBalance >= cost ? 2 : 1;
  const needWithdrawForBet = shadowBalance === null || shadowBalance < cost;
  const betRequired = needWithdrawForBet ? cost + poolFee : poolFee;
  const canSend =
    Boolean(shadow) && shielded !== null && Boolean(amount.trim()) && !busy && !needsRegister;
  const canBet =
    Boolean(shadow) &&
    Boolean(current) &&
    !ended &&
    shielded !== null &&
    shielded >= betRequired &&
    !busy &&
    !needsRegister;

  return (
    <div className="page privacy-page">
      <div className="privacy-hero">
        <div>
          <span className="eyebrow">STRK20 PRIVACY POOL</span>
          <h2>隐私中转 · Shadow Account</h2>
          <p>
            先把隐私池资金发送到与主钱包不绑定的 Shadow Account，再由 Shadow Account 隐私下注购买钥匙。
            链上出入公开透明，但不会绑定你的主钱包。
          </p>
        </div>
        <div className="privacy-hero-badges">
          <span className="pill">主网</span>
          <span className="pill green">STRK20</span>
        </div>
      </div>

      {!account ? (
        <div className="card center-card">
          <div className="empty-icon">🛡️</div>
          <h3>连接支持 STRK20 的钱包</h3>
          <p className="muted">使用支持 Wallet API ≥ 0.10.4 的钱包（如 Ready / Xverse），并先在钱包中 Shield STRK。</p>
          {connectButton}
        </div>
      ) : !chainOk ? (
        <div className="card notice warn">请先将钱包切换到 Starknet 主网。</div>
      ) : (
        <div className="privacy-grid">
          <div className="card privacy-main">
            <div className="privacy-flow-head">
              <div className={`flow-step ${activeStep === 1 ? 'active' : 'done'}`}>
                <span>1</span>
                <div>
                  <strong>发送到 Shadow Account</strong>
                  <small>从隐私池余额转出</small>
                </div>
              </div>
              <div className="flow-line" />
              <div className={`flow-step ${activeStep === 2 ? 'active' : ''}`}>
                <span>2</span>
                <div>
                  <strong>隐私下注</strong>
                  <small>Shadow Account 调用 buy_key</small>
                </div>
              </div>
            </div>

            <div className="shadow-identity">
              <div className="shadow-identity-main">
                <span className="label">你的 Shadow Account（公开伪匿名身份）</span>
                <code>{shadow ? shadow.address : '正在解析...'}</code>
              </div>
              <div className="shadow-identity-actions">
                <span className={`pill ${shadow?.deployed ? 'green' : 'wait'}`}>
                  {shadow?.deployed ? '已部署' : '首次使用时部署'}
                </span>
                {shadow && (
                  <button
                    className="btn ghost sm"
                    onClick={() => navigator.clipboard.writeText(shadow.address)}
                    title="复制地址"
                  >
                    复制
                  </button>
                )}
              </div>
            </div>

            <div className="asset-switch">
              <div className={`asset-box ${shielded === null ? 'auth-box' : ''}`}>
                <div className="asset-head">
                  <span>隐私池余额</span>
                  {shielded !== null && (
                    <button className="btn ghost sm" disabled={Boolean(busy) || !account} onClick={readShielded}>
                      {busy === 'balance' ? '读取中...' : '刷新'}
                    </button>
                  )}
                </div>
                {shielded === null ? (
                  <button
                    className="btn primary lg full auth-read-btn"
                    disabled={Boolean(busy) || !account}
                    onClick={readShielded}
                  >
                    {busy === 'balance' ? '等待钱包授权...' : '授权读取隐私余额'}
                  </button>
                ) : (
                  <>
                    <strong>{fmtStrk(shielded)}</strong>
                    <small>Shielded STRK · 手续费 {fmtStrk(poolFee)}/笔从余额扣除</small>
                  </>
                )}
              </div>
              <div className="asset-arrow">→</div>
              <div className={`asset-box ${hasShadowFunds ? 'highlight' : ''}`}>
                <div className="asset-head">
                  <span>Shadow Account 余额</span>
                  <span className="pill muted">公开</span>
                </div>
                <strong>{fmtStrk(shadowBalance)}</strong>
                <small>{hasShadowFunds ? '可用于 Shadow Account 隐私下注' : '等待接收资金'}</small>
              </div>
            </div>

            {needsRegister && (
              <div className="privacy-onboard">
                <div>
                  <strong>需要初始化隐私账户</strong>
                  <p className="muted small">首次使用 STRK20 隐私池前需要注册，或在钱包内先 Shield STRK。</p>
                </div>
                <button className="btn primary" disabled={Boolean(busy)} onClick={handleRegister}>
                  {busy === 'register' ? '注册中...' : '注册隐私账户'}
                </button>
              </div>
            )}

            <div className={`privacy-action ${activeStep === 1 ? 'is-focus' : ''}`}>
              <div className="action-title">
                <span className="action-num">01</span>
                <div>
                  <h4>发送资金到 Shadow Account</h4>
                  <p className="muted small">从隐私池余额转出；链上可见，但无法关联你的主钱包。</p>
                </div>
              </div>
              <div className="amount-row">
                <div className="amount-input">
                  <input
                    value={amount}
                    placeholder="0.0"
                    inputMode="decimal"
                    onChange={(e) => setAmount(e.target.value)}
                    disabled={!shadow || Boolean(busy)}
                  />
                  <span>STRK</span>
                </div>
                {shielded !== null && shielded > 0n && (
                  <div className="amount-presets">
                    {[25, 50, 100].map((pct) => (
                      <button
                        key={pct}
                        className="btn ghost sm"
                        disabled={Boolean(busy)}
                        onClick={() => setAmount(formatInputAmount((shielded * BigInt(pct)) / 100n))}
                      >
                        {pct === 100 ? 'MAX' : `${pct}%`}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {shielded !== null && shielded === 0n && (
                <div className="hint-line">隐私池余额为 0，请先在钱包中 Shield STRK。</div>
              )}
              <button
                className={`btn lg full ${activeStep === 1 ? 'primary' : 'ghost'}`}
                disabled={!canSend}
                onClick={handleSendToShadow}
              >
                {busy === 'send' ? '等待钱包确认与证明...' : '发送到 Shadow Account'}
              </button>
            </div>

            <div className={`privacy-action ${activeStep === 2 ? 'is-focus' : ''}`}>
              <div className="action-title">
                <span className="action-num">02</span>
                <div>
                  <h4>隐私下注 · Shadow Account</h4>
                  <p className="muted small">
                    通过 Shadow Account 调用 buy_key 下注 {fmtStrk(cost)}；Shadow Account 余额不足时自动从隐私池补足。
                  </p>
                </div>
              </div>
              <div className="shadow-identity">
                <div className="shadow-identity-main">
                  <span className="label">本轮 Commitment（链上公开）· Salt 已保存到浏览器</span>
                  <code>{current ? current.commitment : '正在生成...'}</code>
                </div>
                <div className="shadow-identity-actions">
                  <span className={`pill ${ended ? 'red' : 'green'}`}>
                    {ended ? '本轮已结束' : `Round #${roundId ?? '-'}`}
                  </span>
                </div>
              </div>
              {needWithdrawForBet && shielded !== null && shadowBalance !== null && (
                <div className="hint-line">
                  将从隐私池补足 {fmtStrk(cost > shadowBalance ? cost - shadowBalance : 0n)}，需隐私池余额 ≥{' '}
                  {fmtStrk(cost + poolFee)}（含手续费 {fmtStrk(poolFee)}）
                </div>
              )}
              <button
                className={`btn lg full ${activeStep === 2 ? 'primary' : 'ghost'}`}
                disabled={!canBet}
                onClick={handleBet}
              >
                {busy === 'bet'
                  ? '等待钱包确认与证明...'
                  : ended
                    ? '本轮已结束'
                    : `隐私下注 · ${fmtStrk(cost)}`}
              </button>
            </div>
          </div>

          <aside className="privacy-side">
            <div className="card status-card">
              <div className="card-title-row">
                <h4>交易状态</h4>
                {busy && <span className="pill wait">处理中</span>}
              </div>
              {!error && !ok && (
                <div className="guide-list">
                  <div><span>①</span>点击「授权读取隐私余额」确认隐私池额度</div>
                  <div><span>②</span>从隐私池发送 STRK 到 Shadow Account</div>
                  <div><span>③</span>通过 Shadow Account 隐私下注购买钥匙</div>
                </div>
              )}
              {error && (
                <div className="status error">
                  <span>{error}</span>
                  {!shadow && (
                    <button
                      className="btn ghost sm"
                      onClick={() => {
                        setError('');
                        setResolveNonce((n) => n + 1);
                      }}
                    >
                      重新解析
                    </button>
                  )}
                </div>
              )}
              {ok && (
                <div className="status ok">
                  <span>{ok}</span>
                  {txHash && (
                    <a href={`https://voyager.online/tx/${txHash}`} target="_blank" rel="noreferrer">
                      查看交易
                    </a>
                  )}
                </div>
              )}
            </div>

            <div className="card privacy-notes">
              <h4>为什么出入不绑定？</h4>
              <ul>
                <li>主钱包只与隐私池交互，不直接出现在 Shadow Account 的交易里。</li>
                <li>Shadow Account 是每个 DApp 独立的伪匿名地址，余额与下注调用公开。</li>
                <li>每笔隐私交易手续费 {fmtStrk(poolFee)} 从隐私池余额扣除，主钱包公开 STRK 不参与支付。</li>
                <li>下注密钥保存在浏览器，领奖时使用对应 Salt 与 Shadow Account 地址。</li>
              </ul>
              <div className="privacy-address-note">
                当前 DApp 命名空间：<code>{DAPP_NAME}</code>
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

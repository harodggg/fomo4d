import { useEffect, useState } from 'react';
import { CONTRACT, STRK, errorText, fmtStrk, hexOf, provider, sameHex, short } from './contract.js';
import { createCommitment } from './commitment.js';
import { loadPrivacySecrets, savePrivacySecrets } from './storage.js';

const DAPP_NAME = (import.meta.env.VITE_SHADOW_DAPP_NAME || 'fomo4d').trim();
const ANONYMIZER = '0x04f33230dc57855c6e7eabe66dfa0fde82c5458fd0e54827cdb7cb4c474888a7';
const NONCE = '0x0';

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

export default function PrivacyPage({ account, chainOk, walletApiVersions = [], connectButton, info, refresh }) {
  const [resolveNonce, setResolveNonce] = useState(0);
  const [shadow, setShadow] = useState(null);
  const [shadowBalance, setShadowBalance] = useState(null);
  const [shielded, setShielded] = useState(null);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [txHash, setTxHash] = useState('');
  const [needsRegister, setNeedsRegister] = useState(false);
  const [privacySecrets, setPrivacySecrets] = useState(loadPrivacySecrets);

  const roundId = info.roundId?.toString();
  const privacyCurrent =
    shadow && roundId
      ? privacySecrets.find((s) => s.roundId === roundId && sameHex(s.playerAddress, shadow.address))
      : null;
  const cost = info.cost ?? 10_000_000_000_000_000_000n;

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

  useEffect(() => {
    if (!shadow || !roundId || privacyCurrent) return;
    try {
      const result = createCommitment(info.roundId, shadow.address);
      const record = {
        roundId,
        playerAddress: shadow.address,
        commitment: result.commitment,
        salt: result.salt,
        createdAt: Date.now(),
      };
      const next = [...loadPrivacySecrets(), record];
      savePrivacySecrets(next);
      setPrivacySecrets(next);
    } catch (e) {
      setError(errorText(e));
    }
  }, [shadow, roundId, privacyCurrent, info.roundId]);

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
      if (shielded !== null && wei > shielded) throw new Error('发送数量超过当前隐私池余额');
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

  async function handlePrivacyBuy() {
    if (!shadow || !privacyCurrent) return;
    const actions = [
      {
        type: 'shadow_account_invoke',
        dapp_name: DAPP_NAME,
        nonce: NONCE,
        calls: [
          {
            contractAddress: STRK,
            entrypoint: 'approve',
            calldata: [CONTRACT, cost.toString(), '0'],
          },
          {
            contractAddress: CONTRACT,
            entrypoint: 'buy_key',
            calldata: [privacyCurrent.commitment],
          },
        ],
        collect_policy: { type: 'exact', amount: '0x0' },
      },
    ];
    const done = await runAction('buy', actions, '隐私购买成功！你已成为当前最后买家。');
    if (done) await refresh();
  }

  async function handlePrivacyClaim() {
    if (!privacyCurrent) return;
    const actions = [
      { type: 'transfer', token: STRK, amount: 'OPEN', recipient: account.address },
      {
        type: 'shadow_account_invoke',
        dapp_name: DAPP_NAME,
        nonce: NONCE,
        calls: [
          {
            contractAddress: CONTRACT,
            entrypoint: 'claim_jackpot',
            calldata: [
              privacyCurrent.roundId,
              hexOf(privacyCurrent.playerAddress),
              hexOf(privacyCurrent.salt),
            ],
          },
          { contractAddress: CONTRACT, entrypoint: 'start_next_round_game', calldata: [] },
        ],
        collect_policy: { type: 'all' },
      },
    ];
    const done = await runAction('claim', actions, '隐私领奖成功，奖励已自动收回隐私池！');
    if (done) {
      const next = loadPrivacySecrets().filter(
        (s) =>
          !(
            s.roundId === privacyCurrent.roundId &&
            sameHex(s.playerAddress, privacyCurrent.playerAddress) &&
            sameHex(s.salt, privacyCurrent.salt)
          ),
      );
      savePrivacySecrets(next);
      setPrivacySecrets(next);
      await refresh();
    }
  }

  async function handleCollectToPool() {
    if (!shadow) return;
    const actions = [
      { type: 'transfer', token: STRK, amount: 'OPEN', recipient: account.address },
      {
        type: 'shadow_account_invoke',
        dapp_name: DAPP_NAME,
        nonce: NONCE,
        calls: [zeroTransfer(shadow.address)],
        collect_policy: { type: 'all' },
      },
    ];
    await runAction('collect', actions, 'Shadow Account 余额已存入隐私池。');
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
  const ended =
    info.endBlock !== null && info.blockNumber !== null && BigInt(info.blockNumber) >= info.endBlock;
  const hasBuyer = info.lastBuyer !== null && !sameHex(info.lastBuyer, 0);
  const isLastWinner = Boolean(
    privacyCurrent && hasBuyer && sameHex(privacyCurrent.commitment, info.lastBuyer),
  );
  const claimEligible = isLastWinner && ended;
  const enoughBalance = shadowBalance !== null && shadowBalance >= cost;
  const canSend = Boolean(shadow) && Boolean(amount.trim()) && !busy && !needsRegister;
  const canBuy = Boolean(shadow && privacyCurrent && account && !ended && !busy && enoughBalance && !needsRegister);
  const canCollect = Boolean(shadow) && hasShadowFunds && !busy && !needsRegister;

  let focus = 'fund';
  if (claimEligible) focus = 'claim';
  else if (ended) focus = 'collect';
  else if (enoughBalance && privacyCurrent) focus = 'buy';
  else if (hasShadowFunds && !enoughBalance) focus = 'fund';
  else if (hasShadowFunds) focus = 'collect';

  const steps = [
    ['1', 'fund', '转入', '隐私池 → Shadow'],
    ['2', 'buy', '下注', 'Shadow 买钥匙'],
    ['3', 'claim', '领奖', '领奖并收回'],
    ['4', 'collect', '收回', '剩余余额'],
  ];

  return (
    <div className="page privacy-page">
      <div className="privacy-hero">
        <div>
          <span className="eyebrow">STRK20 PRIVACY POOL</span>
          <h2>隐私下注 · Shadow Account</h2>
          <p>
            资金通过 Shadow Account 完成购买钥匙与领取奖池；链上出入公开透明，但不会绑定你的主钱包。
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
            <div className="privacy-flow-head steps4">
              {steps.map(([num, key, title, sub], index) => (
                <div key={key} style={{ display: 'contents' }}>
                  <div className={`flow-step ${focus === key ? 'active' : ''}`}>
                    <span>{num}</span>
                    <div>
                      <strong>{title}</strong>
                      <small>{sub}</small>
                    </div>
                  </div>
                  {index < steps.length - 1 && <div className="flow-line" />}
                </div>
              ))}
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
              <div className={`asset-box ${shielded === null ? 'muted-box' : ''}`}>
                <div className="asset-head">
                  <span>隐私池余额</span>
                  <button className="btn ghost sm" disabled={Boolean(busy) || !account} onClick={readShielded}>
                    {busy === 'balance' ? '读取中...' : shielded === null ? '读取余额' : '刷新'}
                  </button>
                </div>
                <strong>{shielded === null ? '需要授权读取' : fmtStrk(shielded)}</strong>
                <small>{shielded === null ? '点击读取后可使用比例快捷输入' : 'Shielded STRK'}</small>
              </div>
              <div className="asset-arrow">→</div>
              <div className={`asset-box ${hasShadowFunds ? 'highlight' : ''}`}>
                <div className="asset-head">
                  <span>Shadow Account 余额</span>
                  <span className="pill muted">公开</span>
                </div>
                <strong>{fmtStrk(shadowBalance)}</strong>
                <small>{hasShadowFunds ? '可用于下注或一键收回' : '等待接收资金'}</small>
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

            <div className={`privacy-action ${focus === 'fund' ? 'is-focus' : ''}`}>
              <div className="action-title">
                <span className="action-num">01</span>
                <div>
                  <h4>转入 Shadow Account</h4>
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
                className={`btn lg full ${focus === 'fund' ? 'primary' : 'ghost'}`}
                disabled={!canSend}
                onClick={handleSendToShadow}
              >
                {busy === 'send' ? '等待钱包确认与证明...' : '发送到 Shadow Account'}
              </button>
            </div>

            <div className={`privacy-action ${focus === 'buy' ? 'is-focus' : ''}`}>
              <div className="action-title">
                <span className="action-num">02</span>
                <div>
                  <h4>隐私下注 · Buy Key</h4>
                  <p className="muted small">由 Shadow Account 调用合约购买钥匙，链上不暴露主钱包。</p>
                </div>
              </div>
              <div className="bet-meta">
                <div>
                  <span>当前轮次</span>
                  <strong>#{roundId ?? '-'}</strong>
                </div>
                <div>
                  <span>钥匙价格</span>
                  <strong>{fmtStrk(cost)}</strong>
                </div>
                <div className="bet-commit">
                  <span>Commitment</span>
                  <code>{privacyCurrent ? short(privacyCurrent.commitment, 10, 8) : '准备中...'}</code>
                </div>
              </div>
              {isLastWinner && (
                <div className={`status sm ${ended ? 'ok' : 'ok'}`}>
                  {ended ? '本轮已结束，你是最后买家，可立即领奖。' : '你当前是最后买家。'}
                </div>
              )}
              {!enoughBalance && shadowBalance !== null && (
                <div className="hint-line">
                  Shadow Account 余额不足，请先执行第 01 步转入至少 {fmtStrk(cost)}。
                </div>
              )}
              {shadowBalance === null && (
                <div className="hint-line">正在读取 Shadow Account 余额...</div>
              )}
              <button
                className={`btn lg full ${focus === 'buy' ? 'primary' : 'ghost'}`}
                disabled={!canBuy}
                onClick={handlePrivacyBuy}
              >
                {busy === 'buy' ? '等待钱包确认与证明...' : `隐私购买钥匙 · ${fmtStrk(cost)}`}
              </button>
              <div className="muted small" style={{ marginTop: 8 }}>
                Salt 已自动保存到浏览器；领奖时仍需使用同一浏览器。
              </div>
            </div>

            <div className={`privacy-action ${focus === 'claim' ? 'is-focus' : ''}`}>
              <div className="action-title">
                <span className="action-num">03</span>
                <div>
                  <h4>隐私领奖 · Claim Jackpot</h4>
                  <p className="muted small">由 Shadow Account 领取奖池并自动开始下一轮，奖励同时收回隐私池。</p>
                </div>
              </div>
              {!claimEligible && (
                <div className="guide-inline">
                  {!privacyCurrent
                    ? '正在准备本轮隐私承诺...'
                    : !isLastWinner
                      ? hasBuyer
                        ? '当前最后买家不是你，本轮无需领奖。'
                        : '本轮暂无买家。'
                      : !ended
                        ? '你是当前最后买家，等待轮次结束后即可领奖。'
                        : '暂不可领取。'}
                </div>
              )}
              <button
                className={`btn lg full ${focus === 'claim' ? 'primary' : 'ghost'}`}
                disabled={!claimEligible || Boolean(busy)}
                onClick={handlePrivacyClaim}
              >
                {busy === 'claim'
                  ? '等待钱包确认与证明...'
                  : claimEligible && info.pot !== null
                    ? `隐私领取奖池并收回隐私池 · ${fmtStrk(info.pot)}`
                    : '隐私领取奖池并收回隐私池'}
              </button>
            </div>

            <div className={`privacy-action ${focus === 'collect' ? 'is-focus' : ''}`}>
              <div className="action-title">
                <span className="action-num">04</span>
                <div>
                  <h4>收回隐私池</h4>
                  <p className="muted small">把 Shadow Account 中的剩余公开余额一键转回隐私池。</p>
                </div>
              </div>
              <button
                className={`btn lg full ${focus === 'collect' ? 'primary' : 'ghost'}`}
                disabled={!canCollect}
                onClick={handleCollectToPool}
              >
                {busy === 'collect'
                  ? '等待钱包确认与证明...'
                  : hasShadowFunds
                    ? `全部收回隐私池 · ${fmtStrk(shadowBalance)}`
                    : '暂无余额可收回'}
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
                  <div><span>①</span>转入 STRK 到 Shadow Account</div>
                  <div><span>②</span>隐私购买钥匙成为最后买家</div>
                  <div><span>③</span>轮次结束后隐私领奖，奖励自动收回隐私池</div>
                  <div><span>④</span>剩余余额也可一键收回隐私池</div>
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
                <li>主钱包只与隐私池交互，不直接出现在 Shadow Account 的购买与领奖交易里。</li>
                <li>Shadow Account 是每个 DApp 独立的伪匿名地址，余额与调用公开。</li>
                <li>领奖时奖励先进入 Shadow Account，并在同一笔交易中自动收回隐私池。</li>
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

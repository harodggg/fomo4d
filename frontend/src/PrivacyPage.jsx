import { useEffect, useState } from 'react';
import { CONTRACT, STRK, errorText, fmtStrk, hexOf, provider, sameHex, short } from './contract.js';
import { createCommitment } from './commitment.js';
import { loadSecrets, saveSecrets } from './storage.js';

const DAPP_NAME = (import.meta.env.VITE_SHADOW_DAPP_NAME || 'fomo4d').trim();
const ANONYMIZER = '0x04f33230dc57855c6e7eabe66dfa0fde82c5458fd0e54827cdb7cb4c474888a7';
const NONCE = '0x0';
// STRK20 交易手续费从隐私池余额扣除，预留 1 STRK 确保余额足够。
const FEE_BUFFER = 1_000_000_000_000_000_000n;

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

  const cost = info.cost ?? 10_000_000_000_000_000_000n;
  const ended = info.blockNumber !== null && info.endBlock !== null && info.blockNumber >= Number(info.endBlock);
  const roundId = info.roundId?.toString();
  const current = secrets.find(
    (s) => s.roundId === roundId && shadow && sameHex(s.playerAddress, shadow.address),
  );

  useEffect(() => {
    let cancelled = false;
    setShadow(null);
    setShadowBalance(null);
    setShielded(null);
    setError('');
    setOk('');
    if (!account || !chainOk) return undefined;
    if (
      typeof account.strk20ShadowAccountCommitment !== 'function' ||
      typeof account.strk20InvokeTransaction !== 'function' ||
      typeof account.strk20Balances !== 'function'
    ) {
      setError('当前钱包不支持 STRK20 隐私池，请使用支持 Wallet API ≥ 0.10.4 的钱包（如 Ready / Xverse）。');
      return undefined;
    }
    if (
      walletApiVersions.length > 0 &&
      !walletApiVersions.some((v) => versionAtLeast(v, '0.10.4'))
    ) {
      setError(
        `当前钱包 Wallet API 版本为 ${walletApiVersions.join(', ')}，STRK20 需要 ≥ 0.10.4，请升级钱包扩展。`,
      );
      return undefined;
    }
    resolveShadow(account)
      .then(async (result) => {
        if (cancelled) return;
        setShadow(result);
        setShadowBalance(await fetchPublicBalance(result.address));
        await loadShielded(cancelled);
      })
      .catch((e) => {
        if (cancelled) return;
        const text = errorText(e);
        if (text.toUpperCase().includes('NOT_REGISTERED')) {
          setError('当前账户尚未注册 STRK20 隐私池，请先在钱包内 Shield STRK。');
        } else {
          setError(`解析 Shadow Account 失败: ${text}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [account, chainOk, resolveNonce, walletApiVersions]);

  // 为 Shadow Account 生成并保存本轮下注密钥（用于领奖）。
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
  }, [shadow, roundId, chainOk, info.roundId]);

  async function fetchPublicBalance(address) {
    try {
      const res = await provider.callContract(
        { contractAddress: STRK, entrypoint: 'balance_of', calldata: [address] },
        'latest',
      );
      return decodeU256(res);
    } catch {
      return null;
    }
  }

  async function loadShielded(cancelled = false) {
    try {
      const balances = await account.strk20Balances([STRK]);
      const entry = balances.find((b) => sameHex(b.token, STRK));
      if (!cancelled) setShielded(BigInt(entry?.balance ?? 0));
    } catch (e) {
      if (cancelled) return;
      setShielded(null);
      const text = errorText(e);
      if (text.toUpperCase().includes('NOT_REGISTERED')) {
        setError('当前账户尚未注册 STRK20 隐私池，请先在钱包内 Shield STRK。');
      }
    }
  }

  async function refreshBalances(address) {
    if (address) setShadowBalance(await fetchPublicBalance(address));
    await loadShielded();
  }

  function handleError(e) {
    const text = errorText(e);
    if (text.toUpperCase().includes('NOT_REGISTERED')) {
      setError('请先在钱包内注册并 Shield STRK 到 STRK20 隐私池。');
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
    try {
      setOk('请在钱包中确认并等待生成零知识证明（可能需要几十秒）...');
      const result = await account.strk20InvokeTransaction(actions);
      setTxHash(result.transaction_hash);
      setOk('交易已提交，等待链上确认...');
      await provider.waitForTransaction(result.transaction_hash);
      await refreshBalances(shadow?.address);
      await refresh?.();
      setOk(label);
    } catch (e) {
      handleError(e);
    } finally {
      setBusy('');
    }
  }

  async function handleSendToShadow() {
    let wei;
    try {
      wei = parseAmount(amount);
    } catch (e) {
      setError(errorText(e));
      return;
    }
    if (shielded === null) {
      setError('无法读取隐私池余额，请先读取隐私余额。');
      return;
    }
    if (shielded < wei + FEE_BUFFER) {
      setError(`隐私池余额不足：需要至少 ${fmtStrk(wei + FEE_BUFFER)}（含 1 STRK 手续费预留），当前 ${fmtStrk(shielded)}。`);
      return;
    }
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
    setAmount('');
    await runAction('send', actions, '已通过隐私池转入 Shadow Account。');
  }

  async function handleBet() {
    if (!current) {
      setError('正在生成下注密钥，请稍候。');
      return;
    }
    if (ended) {
      setError('本轮已结束，无法下注。');
      return;
    }
    if (shadowBalance === null || shadowBalance < cost) {
      setError(`Shadow Account 余额不足：下注需要 ${fmtStrk(cost)}，请先通过隐私池转入。`);
      return;
    }
    if (shielded === null || shielded < FEE_BUFFER) {
      setError('隐私池余额不足，至少保留 1 STRK 用于支付手续费。');
      return;
    }
    const actions = [
      {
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
      },
    ];
    await runAction('bet', actions, 'Shadow Account 下注成功！');
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>STRK20 隐私池</h2>
          <p>通过隐私池把 STRK 转入 Shadow Account，再由 Shadow Account 下注购买钥匙。</p>
        </div>
        <div className="stats">
          <div className="stat">
            <span>隐私池</span>
            <strong>STRK20</strong>
          </div>
          <div className="stat">
            <span>Shadow Account</span>
            <strong>{shadow ? (shadow.deployed ? '已部署' : '待部署') : '-'}</strong>
          </div>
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
        <div className="buy-layout">
          <div className="card buy-card">
            <div className="address-row">
              <div>
                <span className="label">Shadow Account 地址（公开伪匿名身份）</span>
                <div className="address">{shadow ? short(shadow.address, 12, 10) : '解析中...'}</div>
              </div>
              <span className={`pill ${shadow?.deployed ? 'green' : 'wait'}`}>
                {shadow?.deployed ? '已部署' : '首次使用时部署'}
              </span>
            </div>

            {shadow && (
              <div className="copy-field">
                <div className="copy-body">
                  <code>{shadow.address}</code>
                  <button className="btn ghost sm" onClick={() => navigator.clipboard.writeText(shadow.address)}>
                    复制
                  </button>
                </div>
              </div>
            )}

            <div className="field">
              <label>发送数量（STRK，从隐私池余额转出）</label>
              <input
                value={amount}
                placeholder="0.0"
                onChange={(e) => setAmount(e.target.value)}
                disabled={!shadow || Boolean(busy)}
              />
            </div>
            <div className="muted small" style={{ marginBottom: 10 }}>
              隐私池余额：{shielded === null ? '读取中...' : fmtStrk(shielded)}（需 ≥ 转入数量 + 1 STRK 手续费预留）
            </div>

            <button
              className="btn primary lg full"
              disabled={
                !shadow ||
                shielded === null ||
                !amount.trim() ||
                Boolean(busy)
              }
              onClick={handleSendToShadow}
            >
              {busy === 'send' ? '等待钱包确认与证明...' : '① 通过隐私池转入 Shadow Account'}
            </button>

            <div className="address-row" style={{ marginTop: 22 }}>
              <div>
                <span className="label">Shadow Account 下注</span>
                <div className="muted small">
                  消耗 {fmtStrk(cost)} · 余额 {fmtStrk(shadowBalance)}
                </div>
              </div>
              <span className={`pill ${ended ? 'red' : 'green'}`}>{ended ? '本轮已结束' : '进行中'}</span>
            </div>
            {current && (
              <div className="copy-field">
                <div className="copy-head">
                  <span className="label">本轮 Commitment（链上公开）</span>
                  <span className="hint">Salt 已保存到浏览器</span>
                </div>
                <div className="copy-body">
                  <code>{current.commitment}</code>
                </div>
              </div>
            )}

            <button
              className="btn primary lg full"
              disabled={
                !shadow ||
                !current ||
                ended ||
                shadowBalance === null ||
                shadowBalance < cost ||
                shielded === null ||
                shielded < FEE_BUFFER ||
                Boolean(busy)
              }
              onClick={handleBet}
            >
              {busy === 'bet' ? '等待钱包确认与证明...' : `② Shadow Account 下注 · ${fmtStrk(cost)}`}
            </button>

            {needsFundsNotice(shadowBalance, cost, shielded) && (
              <div className="notice warn" style={{ marginTop: 14, marginBottom: 0 }}>
                {needsFundsNotice(shadowBalance, cost, shielded)}
              </div>
            )}
            {error && (
              <div className="status error">
                {error}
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
              <div className="card-title-row">
                <h4>余额</h4>
                <button
                  className="btn ghost sm"
                  disabled={Boolean(busy) || !account || !shadow}
                  onClick={() => loadShielded()}
                >
                  {busy === 'balance' ? '读取中...' : '刷新'}
                </button>
              </div>
              <div className="balance-row">
                <span>Shadow Account（公开）</span>
                <strong>{fmtStrk(shadowBalance)}</strong>
              </div>
              <div className="balance-row">
                <span>隐私池余额（Shielded）</span>
                <strong>{fmtStrk(shielded)}</strong>
              </div>
            </div>
            <div className="card rules">
              <h4>使用条件</h4>
              <ul>
                <li>需要支持 STRK20 的钱包（Wallet API ≥ 0.10.4）。</li>
                <li>隐私池需有剩余额度：转入数量 + 1 STRK 手续费预留。</li>
                <li>手续费（约 $0.25）从隐私池余额扣除，主钱包公开 STRK 不参与。</li>
                <li>需先在钱包内 Shield STRK 到隐私池余额。</li>
              </ul>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function needsFundsNotice(shadowBalance, cost, shielded) {
  if (shielded !== null && shielded < FEE_BUFFER) return '隐私池余额不足 1 STRK，无法支付隐私交易手续费，请先在钱包内 Shield STRK。';
  if (shadowBalance !== null && shadowBalance < cost) {
    return `Shadow Account 余额不足 ${fmtStrk(cost)}，请先通过隐私池转入。`;
  }
  return '';
}

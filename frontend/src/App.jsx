import { useEffect, useState } from 'react';
import { createStore } from '@starknet-io/get-starknet-discovery';
import { WalletAccountV6, constants, walletV6 } from 'starknet';
import { CONTRACT, fetchChainState, errorText, fmtStrk, fmtTime, provider, sameHex, short } from './contract.js';
import { loadSecrets } from './storage.js';
import BuyPage from './BuyPage.jsx';
import ClaimPage from './ClaimPage.jsx';
import PrivacyPage from './PrivacyPage.jsx';
import './style.css';

const MAINNET = constants.StarknetChainId.SN_MAIN;
const walletStore = createStore();
const pageFromHash = () => {
  const hash = location.hash;
  return hash.startsWith('#/claim') ? 'claim' : hash.startsWith('#/privacy') ? 'privacy' : 'buy';
};
const emptyInfo = { roundId: null, blockNumber: null, endBlock: null, lastBuyer: null, cost: null, pot: null };

export default function App() {
  const [selected, setSelected] = useState(null);
  const [account, setAccount] = useState(null);
  const [chainId, setChainId] = useState('');
  const [chainOk, setChainOk] = useState(false);
  const [info, setInfo] = useState(emptyInfo);
  const [rpcError, setRpcError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startState, setStartState] = useState(null);
  const [wallets, setWallets] = useState(() => [...walletStore.getWallets()]);
  const [walletApiVersions, setWalletApiVersions] = useState([]);
  const [showWalletModal, setShowWalletModal] = useState(false);
  const [page, setPage] = useState(pageFromHash);

  async function refresh() {
    try {
      setInfo(await fetchChainState());
      setRpcError('');
    } catch (e) {
      setRpcError(`链上数据读取失败: ${errorText(e)}`);
    }
  }

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 10000);
    const onHash = () => setPage(pageFromHash());
    window.addEventListener('hashchange', onHash);
    const unsubscribe = walletStore.subscribe((list) => setWallets([...list]));
    return () => {
      clearInterval(timer);
      window.removeEventListener('hashchange', onHash);
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, []);

  async function connectWallet(wallet) {
    setConnecting(true);
    setRpcError('');
    try {
      const acc = await WalletAccountV6.connect(provider, wallet);
      const id = await walletV6.requestChainId(wallet);
      if (!acc.address) throw new Error('钱包未返回账户地址');
      let apiVersions = [];
      try {
        const versions = await walletV6.supportedWalletApi(wallet);
        apiVersions = Array.isArray(versions) ? versions : [];
      } catch {}
      setSelected(wallet);
      setAccount(acc);
      setWalletApiVersions(apiVersions);
      setChainId(id);
      setChainOk(BigInt(id) === BigInt(MAINNET));
      setShowWalletModal(false);
    } catch (e) {
      setRpcError(`钱包连接失败: ${errorText(e)}`);
    } finally {
      setConnecting(false);
    }
  }

  async function handleConnect() {
    setRpcError('');
    walletStore._refreshInjectedWallets?.();
    const list = [...walletStore.getWallets()];
    setWallets(list);
    if (!list.length) {
      setRpcError('未检测到 Starknet 钱包，请先安装 Ready / Xverse / Braavos 等钱包扩展。');
      return;
    }
    if (list.length === 1) {
      await connectWallet(list[0]);
      return;
    }
    setShowWalletModal(true);
  }

  async function switchToMainnet() {
    try {
      await account.switchStarknetChain(MAINNET);
      const id = await walletV6.requestChainId(selected);
      setChainId(id);
      setChainOk(BigInt(id) === BigInt(MAINNET));
    } catch (e) {
      setRpcError(`切换主网失败: ${errorText(e)}`);
    }
  }

  async function handleStartNextRound() {
    setRpcError('');
    setStartState(null);
    if (!account) {
      handleConnect();
      return;
    }
    if (!chainOk) {
      setRpcError('请先切换到 Starknet 主网');
      return;
    }
    setStarting(true);
    try {
      const tx = await account.execute({
        contractAddress: CONTRACT,
        entrypoint: 'start_next_round_game',
        calldata: [],
      });
      setStartState({ type: 'info', text: '交易已提交，等待链上确认...' });
      await provider.waitForTransaction(tx.transaction_hash);
      await refresh();
      setStartState({ type: 'ok', text: '新游戏已开始！' });
    } catch (e) {
      setStartState({ type: 'error', text: `开始新游戏失败: ${errorText(e)}` });
    } finally {
      setStarting(false);
    }
  }

  const connectButton = (
    <button className="btn primary" onClick={handleConnect} disabled={connecting}>
      {connecting ? '连接中...' : '连接钱包'}
    </button>
  );

  const hasBuyer = info.lastBuyer !== null && !sameHex(info.lastBuyer, 0);
  const blocksLeft =
    info.blockNumber !== null && info.endBlock !== null
      ? Number(info.endBlock > BigInt(info.blockNumber) ? info.endBlock - BigInt(info.blockNumber) : 0n)
      : null;
  const ended = blocksLeft === 0;
  const canStart = ended && !hasBuyer;
  const isMine =
    account &&
    hasBuyer &&
    loadSecrets().some(
      (s) =>
        s.roundId === String(info.roundId) &&
        sameHex(s.playerAddress, account.address) &&
        sameHex(s.commitment, info.lastBuyer),
    );

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#/buy">
            <span className="brand-mark">4D</span>
            <span>FOMO4D</span>
          </a>
          <nav className="nav">
            <a href="#/buy" className={page === 'buy' ? 'active' : ''}>购买钥匙</a>
            <a href="#/claim" className={page === 'claim' ? 'active' : ''}>领取奖池</a>
            <a href="#/privacy" className={page === 'privacy' ? 'active' : ''}>隐私池</a>
          </nav>
          <div className="wallet-area">
            {account ? (
              <>
                {!chainOk && (
                  <button className="btn warn sm" onClick={switchToMainnet}>切换到主网</button>
                )}
                <span className={`pill ${chainOk ? 'green' : 'red'}`}>{chainOk ? '主网' : '网络错误'}</span>
                <span className="wallet-addr" title={account.address}>{short(account.address, 6, 6)}</span>
              </>
            ) : (
              connectButton
            )}
          </div>
        </div>
      </header>

      <main className="container">
        {rpcError && <div className="notice error">{rpcError}</div>}

        {page === 'privacy' ? (
          <PrivacyPage
            account={account}
            chainOk={chainOk}
            info={info}
            refresh={refresh}
            walletApiVersions={walletApiVersions}
            connectButton={connectButton}
          />
        ) : (
          <>
            <section className="hero">
              <div className="hero-buyer">
                <div className="hero-label">当前最后买家 · 领奖人</div>
                <div className="hero-commit-row">
                  <code className="hero-commit">
                    {hasBuyer ? info.lastBuyer : info.lastBuyer === null ? '读取中...' : '暂无买家'}
                  </code>
                  {isMine && <span className="hero-mine">这是你</span>}
                </div>
                <div className="hero-note">
                  {hasBuyer ? '本轮结束时，持有对应 Salt 的玩家可领取奖池。' : '还没有人购买钥匙，成为第一个买家吧。'}
                </div>
              </div>
              <div className={`hero-timer ${ended ? 'ended' : ''}`}>
                <div className="hero-label">距离领奖剩余区块</div>
                {info.endBlock === null ? (
                  <div className="hero-count">-</div>
                ) : ended ? (
                  <div className="hero-count ended-text">已结束</div>
                ) : (
                  <div className="hero-count">
                    {blocksLeft}
                    <span>块</span>
                  </div>
                )}
                <div className="hero-note">
                  {info.endBlock === null
                    ? '读取中...'
                    : ended
                      ? hasBuyer
                        ? '轮次已结束，最后买家领奖后将自动开始新游戏。'
                        : '轮次已结束，等待开始下一轮。'
                      : `预计还有 ${fmtTime(blocksLeft * 2)}`}
                </div>
              </div>
            </section>

            <section className="prize-banner">
              <div className="prize-trophy">🏆</div>
              <div className="prize-main">
                <div className="prize-label">当前奖池</div>
                <div className="prize-amount">{fmtStrk(info.pot)}</div>
              </div>
              <div className="prize-sub">
                每购买一把钥匙 +{fmtStrk(info.cost ?? 10_000_000_000_000_000_000n)}
              </div>
            </section>

            {page === 'buy' ? (
              <BuyPage
                account={account}
                chainOk={chainOk}
                info={info}
                refresh={refresh}
                connectButton={connectButton}
              />
            ) : (
              <ClaimPage
                account={account}
                chainOk={chainOk}
                info={info}
                refresh={refresh}
                connectButton={connectButton}
                onClaimed={refresh}
              />
            )}

            <section className="card next-round">
              <div>
                <h4>开始新游戏</h4>
                <p className="muted small">
                  {info.endBlock === null
                    ? '读取链上状态中...'
                    : !ended
                      ? '本轮还在进行中，结束后才能开始新游戏。'
                      : hasBuyer
                        ? '请等待最后买家领取奖池后再开始新游戏。'
                        : '本轮已结束，任何人都可以调用合约开始下一轮游戏。'}
                </p>
              </div>
              <button
                className="btn primary"
                disabled={starting || !canStart}
                onClick={handleStartNextRound}
                title={hasBuyer ? '需最后买家先领取奖池' : ''}
              >
                {starting ? '提交中...' : '开始新游戏'}
              </button>
              {startState && <div className={`status ${startState.type}`}>{startState.text}</div>}
            </section>
          </>
        )}
      </main>

      <footer className="footer">
        Starknet Mainnet ·{' '}
        <a href={`https://voyager.online/contract/${CONTRACT}`} target="_blank" rel="noreferrer">
          {short(CONTRACT, 10, 8)}
        </a>
      </footer>

      {showWalletModal && (
        <div className="modal-backdrop" onClick={() => setShowWalletModal(false)}>
          <div className="wallet-modal card" onClick={(e) => e.stopPropagation()}>
            <div className="card-title-row">
              <h4>选择钱包</h4>
              <button className="btn ghost sm" onClick={() => setShowWalletModal(false)}>关闭</button>
            </div>
            <div className="wallet-list">
              {wallets.map((w) => (
                <button
                  key={`${w.name}-${w.version}`}
                  className="wallet-choice"
                  disabled={connecting}
                  onClick={() => connectWallet(w)}
                >
                  {w.icon && <img src={w.icon} alt="" />}
                  <span>{w.name}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

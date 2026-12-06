import { usd, pct, num, hours, short } from './fmt.js';
import { verifyTrade, solscanTx, solscanAccount, solscanToken } from './sol.js';

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
// Majors / stables / LSTs: not "long tail", skipped by discovery.
export const MAJORS = new Set([
  SOL_MINT,
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij', // cbBTC
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', // WETH (Wormhole)
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', // mSOL
  'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1', // bSOL
  '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH', // USDG
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh', // WBTC
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
  'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA', // USDS
  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', // JUP
]);

const ago = (iso) => (Date.now() - Date.parse(iso)) / 3600e3;
const N = (x) => (x === null || x === undefined || x === '' ? null : Number(x));

function trimTrades(json, mint) {
  return (json.data || []).map((t) => t.attributes).map((a) => ({
    tx_hash: a.tx_hash, block_timestamp: a.block_timestamp, block_number: a.block_number,
    tx_from_address: a.tx_from_address, kind: a.kind,
    from_token_address: a.from_token_address, to_token_address: a.to_token_address,
    from_token_amount: a.from_token_amount, to_token_amount: a.to_token_amount,
    volume_in_usd: a.volume_in_usd, is_anomalous: a.is_anomalous,
    side: a.to_token_address === mint ? 'buy' : a.from_token_address === mint ? 'sell' : a.kind,
  }));
}

/**
 * Analyze whale activity in one Solana token.
 * ctx: { cg, rpc, ledger, env, trendingRank? }
 * Returns a signal object whose every figure references a stored evidence snapshot.
 */
export async function analyzeToken(ctx, mint, poolHint) {
  const { cg, rpc, ledger, env } = ctx;
  const WHALE_MIN = Number(env.WHALE_MIN_USD || 5000);
  const steps = [];
  const step = (s) => steps.push(s);
  const F = (k, o) => ledger.fig(k, o);

  // 1) Token + top pool (CoinGecko onchain)
  let pool = poolHint, tradePools = poolHint ? [poolHint] : [];
  try {
    const tp = await cg.tokenPools(mint);
    const list = (tp.json.data || []).filter((p) => Number(p.attributes.reserve_in_usd || 0) >= 10000 || p === tp.json.data[0]);
    if (list.length) {
      pool = list[0].attributes.address;
      tradePools = list.slice(0, Number(env.TRADE_POOLS || 3)).map((p) => p.attributes.address);
      step(`Found ${tp.json.data.length} DEX pools via CoinGecko token_pools; main pool ${short(pool)}`);
    }
  } catch (e) { if (!pool) throw e; }
  if (!pool) throw new Error('No DEX pool found for this token on CoinGecko');
  const P = await cg.pool(pool);
  const pa = P.json.data.attributes;
  const baseId = P.json.data.relationships.base_token.data.id.replace('solana_', '');
  const quoteId = P.json.data.relationships.quote_token.data.id.replace('solana_', '');
  const tokenIsBase = baseId === mint;
  const poolSnap = ledger.snap(P.source, { attributes: pa, relationships: P.json.data.relationships });
  const price = N(tokenIsBase ? pa.base_token_price_usd : pa.quote_token_price_usd);
  const poolUrl = `https://www.geckoterminal.com/solana/pools/${pool}`;
  F('price', { value: price, display: usd(price), label: 'Price (USD)', snap: poolSnap, path: tokenIsBase ? 'attributes.base_token_price_usd' : 'attributes.quote_token_price_usd', url: poolUrl });
  const pc = pa.price_change_percentage || {};
  for (const w of ['h1', 'h6', 'h24']) F(`chg_${w}`, { value: N(pc[w]), display: pct(N(pc[w])), label: `Pool price change ${w}`, snap: poolSnap, path: `attributes.price_change_percentage.${w}`, url: poolUrl });
  F('reserve', { value: N(pa.reserve_in_usd), display: usd(N(pa.reserve_in_usd)), label: 'Pool liquidity (reserve)', snap: poolSnap, path: 'attributes.reserve_in_usd', url: poolUrl });
  F('vol_h24', { value: N(pa.volume_usd.h24), display: usd(N(pa.volume_usd.h24)), label: 'Pool volume 24h', snap: poolSnap, path: 'attributes.volume_usd.h24', url: poolUrl });
  F('vol_h1', { value: N(pa.volume_usd.h1), display: usd(N(pa.volume_usd.h1)), label: 'Pool volume 1h', snap: poolSnap, path: 'attributes.volume_usd.h1', url: poolUrl });
  const fdv = N(pa.market_cap_usd) || N(pa.fdv_usd);
  F('fdv', { value: fdv, display: usd(fdv), label: pa.market_cap_usd ? 'Market cap' : 'FDV', snap: poolSnap, path: pa.market_cap_usd ? 'attributes.market_cap_usd' : 'attributes.fdv_usd', url: poolUrl });
  const tx24 = pa.transactions?.h24 || {};
  F('buys_h24', { value: tx24.buys, display: num(tx24.buys), label: 'Buy txns 24h', snap: poolSnap, path: 'attributes.transactions.h24.buys', url: poolUrl });
  F('sells_h24', { value: tx24.sells, display: num(tx24.sells), label: 'Sell txns 24h', snap: poolSnap, path: 'attributes.transactions.h24.sells', url: poolUrl });
  const ageH = pa.pool_created_at ? ago(pa.pool_created_at) : null;
  if (ageH !== null) F('pool_age', { value: ageH, display: hours(ageH), label: 'Pool age', snap: poolSnap, path: 'attributes.pool_created_at', url: poolUrl });
  step(`Read pool ${pa.name}: liquidity ${usd(N(pa.reserve_in_usd))}, 24h volume ${usd(N(pa.volume_usd.h24))}`);

  // 2) Token info: security + holders (CoinGecko onchain)
  let info = null, infoSnap = null;
  try {
    const I = await cg.tokenInfo(mint);
    info = I.json.data.attributes;
    infoSnap = ledger.snap(I.source, { attributes: info });
  } catch (e) { step(`Token info unavailable: ${e.message}`); }
  const symbol = info?.symbol || (tokenIsBase ? pa.name.split(' / ')[0] : pa.name.split(' / ')[1]) || short(mint);
  const name = info?.name || symbol;
  const tokUrl = `https://www.geckoterminal.com/solana/tokens/${mint}`;
  if (info) {
    const top10 = N(info.holders?.distribution_percentage?.top_10);
    if (top10 !== null) F('top10', { value: top10, display: pct(top10, false), label: 'Top-10 holders share', snap: infoSnap, path: 'attributes.holders.distribution_percentage.top_10', url: tokUrl });
    if (info.holders?.count) F('holders', { value: info.holders.count, display: num(info.holders.count), label: 'Holder count', snap: infoSnap, path: 'attributes.holders.count', url: tokUrl });
    if (info.gt_score !== null && info.gt_score !== undefined) F('gt_score', { value: info.gt_score, display: num(info.gt_score, 0), label: 'GeckoTerminal trust score (0-100)', snap: infoSnap, path: 'attributes.gt_score', url: tokUrl });
    if (info.developer_holding_percentage !== null && info.developer_holding_percentage !== undefined) F('dev_hold', { value: N(info.developer_holding_percentage), display: pct(N(info.developer_holding_percentage), false), label: 'Developer holding', snap: infoSnap, path: 'attributes.developer_holding_percentage', url: tokUrl });
  }

  // 3) Whale trades (CoinGecko onchain trades, >= WHALE_MIN USD)
  let raw = [], tsrc;
  if (cg.can('token_trades')) {
    const T = await cg.tokenTrades(mint, WHALE_MIN);
    raw = trimTrades(T.json, mint); tsrc = T.source;
  } else {
    // Keyless tier: no token-wide trades endpoint, so merge the top pools' trades.
    const seen = new Set();
    for (const pl of tradePools) {
      const T = await cg.poolTrades(pl, WHALE_MIN);
      tsrc ||= { ...T.source, pools: [] };
      tsrc.pools.push(T.source.path);
      for (const t of trimTrades(T.json, mint)) if (!seen.has(t.tx_hash + t.tx_from_address + t.volume_in_usd)) { seen.add(t.tx_hash + t.tx_from_address + t.volume_in_usd); raw.push({ ...t, pool: pl }); }
    }
  }
  const T = { source: tsrc };
  const trades = raw.filter((t) => !t.is_anomalous && ago(t.block_timestamp) <= 24 && Number(t.volume_in_usd) >= WHALE_MIN);
  const tradesSnap = ledger.snap(T.source, { filter: `volume_in_usd >= ${WHALE_MIN}, last 24h, non-anomalous`, trades });
  step(`Pulled ${trades.length} whale trades (>= ${usd(WHALE_MIN)}) from CoinGecko ${T.source.endpoint}${T.source.pools ? ` across ${T.source.pools.length} pools` : ''}`);

  const wallets = {};
  let buyUsd = 0, sellUsd = 0;
  for (const t of trades) {
    const v = Number(t.volume_in_usd);
    const w = (wallets[t.tx_from_address] ||= { wallet: t.tx_from_address, buyUsd: 0, sellUsd: 0, trades: 0 });
    w.trades++;
    if (t.side === 'buy') { w.buyUsd += v; buyUsd += v; } else { w.sellUsd += v; sellUsd += v; }
  }
  const wl = Object.values(wallets).map((w) => ({ ...w, netUsd: w.buyUsd - w.sellUsd })).sort((a, b) => Math.abs(b.netUsd) - Math.abs(a.netUsd));
  const buyers = wl.filter((w) => w.netUsd > 0), sellers = wl.filter((w) => w.netUsd < 0);
  const net = buyUsd - sellUsd;
  const tUrl = `${poolUrl}`;
  F('whale_buy', { value: buyUsd, display: usd(buyUsd), label: `Whale buys (trades >= ${usd(WHALE_MIN)}, 24h)`, snap: tradesSnap, path: "sum(trades[side='buy'].volume_in_usd)", url: tUrl });
  F('whale_sell', { value: sellUsd, display: usd(sellUsd), label: `Whale sells (trades >= ${usd(WHALE_MIN)}, 24h)`, snap: tradesSnap, path: "sum(trades[side='sell'].volume_in_usd)", url: tUrl });
  F('whale_net', { value: net, display: usd(net), label: 'Whale net flow 24h', snap: tradesSnap, path: 'whale_buy - whale_sell', url: tUrl });
  F('whale_net_abs', { value: Math.abs(net), display: usd(Math.abs(net)), label: `Whale net ${net >= 0 ? 'buying' : 'selling'} 24h`, snap: tradesSnap, path: '|whale_buy - whale_sell|', url: tUrl });
  F('whale_trades', { value: trades.length, display: num(trades.length), label: 'Whale trades 24h', snap: tradesSnap, path: 'count(trades)', url: tUrl });
  F('net_buyers', { value: buyers.length, display: num(buyers.length), label: 'Wallets net buying', snap: tradesSnap, path: 'count(wallets where buys > sells)', url: tUrl });
  F('net_sellers', { value: sellers.length, display: num(sellers.length), label: 'Wallets net selling', snap: tradesSnap, path: 'count(wallets where sells > buys)', url: tUrl });
  const largest = [...trades].sort((a, b) => b.volume_in_usd - a.volume_in_usd)[0];
  if (largest) F('largest', { value: Number(largest.volume_in_usd), display: usd(Number(largest.volume_in_usd)), label: `Largest whale ${largest.side}`, snap: tradesSnap, path: `trades[tx_hash=${largest.tx_hash}].volume_in_usd`, url: solscanTx(largest.tx_hash) });

  // 4) Solana: verify the biggest trades on-chain, read whale SOL balances, check mint authorities
  const verified = [];
  const toVerify = [...trades].sort((a, b) => b.volume_in_usd - a.volume_in_usd).slice(0, Number(env.VERIFY_TOP || 3));
  for (const t of toVerify) {
    try {
      const r = await rpc.getTransaction(t.tx_hash);
      const v = verifyTrade(r.result, t.tx_from_address, mint);
      const snap = ledger.snap(r.source, { signature: t.tx_hash, slot: r.result?.slot, blockTime: r.result?.blockTime, err: r.result?.meta?.err ?? null, check: v });
      verified.push({ tx: t.tx_hash, wallet: t.tx_from_address, usd: Number(t.volume_in_usd), side: t.side, ...v, snap });
    } catch (e) { verified.push({ tx: t.tx_hash, ok: false, reason: e.message }); }
  }
  const vOk = verified.filter((v) => v.ok).length;
  if (verified.length) {
    const vs = verified.find((v) => v.snap)?.snap || tradesSnap;
    F('verified', { value: vOk, display: `${vOk}/${verified.length}`, label: 'Largest whale trades confirmed on Solana', snap: vs, path: 'getTransaction(...).meta.err === null && signer/balance match', url: solscanTx(verified[0].tx) });
  }
  step(`Confirmed ${vOk}/${verified.length} largest whale trades directly on Solana via RPC getTransaction`);

  let whaleSol = null;
  const top = wl.slice(0, 20);
  if (top.length) {
    try {
      const r = await rpc.getMultipleAccounts(top.map((w) => w.wallet));
      r.result.value.forEach((acc, i) => { top[i].sol = acc ? acc.lamports / 1e9 : 0; });
      const snap = ledger.snap(r.source, { slot: r.result.context.slot, balances: top.map((w) => ({ wallet: w.wallet, sol: w.sol })) });
      whaleSol = top.filter((w) => w.netUsd > 0).reduce((s, w) => s + (w.sol || 0), 0);
      F('buyer_sol', { value: whaleSol, display: `${num(whaleSol, 1)} SOL`, label: 'SOL held by net-buying whales (live)', snap, path: 'sum(getMultipleAccounts.value[].lamports)/1e9 for net buyers', url: buyers[0] ? solscanAccount(buyers[0].wallet) : null });
    } catch (e) { step(`SOL balances unavailable: ${e.message}`); }
  }

  let onchainMint = null;
  try {
    const r = await rpc.getMint(mint);
    const p = r.result?.value?.data?.parsed?.info;
    if (p) {
      onchainMint = { mintAuthority: p.mintAuthority || null, freezeAuthority: p.freezeAuthority || null, supply: p.supply, decimals: p.decimals, program: r.result.value.owner };
      const snap = ledger.snap(r.source, { slot: r.result.context.slot, ...onchainMint });
      F('mint_auth', { value: onchainMint.mintAuthority ? 1 : 0, display: onchainMint.mintAuthority ? 'live' : 'revoked', label: 'Mint authority (read on-chain)', snap, path: 'getAccountInfo.value.data.parsed.info.mintAuthority', url: solscanToken(mint) });
      F('freeze_auth', { value: onchainMint.freezeAuthority ? 1 : 0, display: onchainMint.freezeAuthority ? 'live' : 'revoked', label: 'Freeze authority (read on-chain)', snap, path: 'getAccountInfo.value.data.parsed.info.freezeAuthority', url: solscanToken(mint) });
    }
  } catch (e) { step(`Mint account unavailable: ${e.message}`); }
  step('Read mint authority / freeze authority straight from the mint account on Solana');

  // 5) Optional Analyst-plan enrichments: smart-money track record of the whales
  const smart = [];
  if (cg.can('wallet_pnl')) {
    for (const w of wl.slice(0, 2)) {
      try {
        const r = await cg.walletPnl(w.wallet);
        const a = r.json?.data?.attributes || r.json?.data || {};
        const snap = ledger.snap(r.source, { wallet: w.wallet, summary: a.summary || a.total || a });
        smart.push({ wallet: w.wallet, snap, realized: N(a.summary?.realized_pnl_usd ?? a.realized_pnl_usd) });
      } catch (e) { step(`Wallet PnL unavailable: ${e.message}`); }
    }
    smart.forEach((s, i) => s.realized !== null && F(`pnl_${i}`, { value: s.realized, display: usd(s.realized), label: `Realized PnL of whale ${short(s.wallet)} (Solana)`, snap: s.snap, path: 'summary.realized_pnl_usd', url: solscanAccount(s.wallet) }));
  }

  // 6) Deterministic reasoning: why-factors and risk flags, each tied to figures
  const why = [], risks = [];
  const f = ledger.figs;
  const h1 = N(pa.volume_usd.h1), h24 = N(pa.volume_usd.h24);
  const tag = (buy, sell) => (trades.length === 0 ? '' : net >= 0 ? ` (${buy})` : ` (${sell})`);
  if (N(pc.h24) >= 20) why.push({ k: 'momentum', text: `price is up {chg_h24} over 24h${tag('momentum buying', 'profit-taking')}`, figs: ['chg_h24'] });
  if (N(pc.h24) <= -20) why.push({ k: 'dip', text: `price is down {chg_h24} over 24h${tag('dip-buying', 'exiting into weakness')}`, figs: ['chg_h24'] });
  if (h24 && h1 >= 2 * (h24 / 24)) {
    F('vol_ratio', { value: h1 / (h24 / 24), display: `${(h1 / (h24 / 24)).toFixed(1)}x`, label: '1h volume vs 24h hourly average', snap: poolSnap, path: 'volume_usd.h1 / (volume_usd.h24/24)', url: poolUrl });
    why.push({ k: 'volume', text: `1h volume {vol_h1} is {vol_ratio} the 24h hourly average`, figs: ['vol_h1', 'vol_ratio'] });
  }
  if (ageH !== null && ageH < 72) why.push({ k: 'fresh', text: `the pool is only {pool_age} old`, figs: ['pool_age'] });
  if (info?.launchpad_details?.completed && info.launchpad_details.completed_at && ago(info.launchpad_details.completed_at) < 72) {
    F('graduated', { value: ago(info.launchpad_details.completed_at), display: hours(ago(info.launchpad_details.completed_at)), label: 'Time since launchpad graduation', snap: infoSnap, path: 'attributes.launchpad_details.completed_at', url: tokUrl });
    why.push({ k: 'graduation', text: `it graduated from its launchpad {graduated} ago`, figs: ['graduated'] });
  }
  if (tx24.sells && tx24.buys / tx24.sells >= 1.3) {
    F('bs_ratio', { value: tx24.buys / tx24.sells, display: `${(tx24.buys / tx24.sells).toFixed(2)}x`, label: 'Buy/sell txn ratio 24h', snap: poolSnap, path: 'transactions.h24.buys / transactions.h24.sells', url: poolUrl });
    why.push({ k: 'pressure', text: `buy transactions outnumber sells {bs_ratio} ({buys_h24} vs {sells_h24})`, figs: ['bs_ratio', 'buys_h24', 'sells_h24'] });
  }
  if (ctx.trendingRank) {
    F('trend_rank', { value: ctx.trendingRank.rank, display: `#${ctx.trendingRank.rank}`, label: 'Rank in CoinGecko Solana trending pools', snap: ctx.trendingRank.snap, path: `data[${ctx.trendingRank.rank - 1}]`, url: 'https://www.geckoterminal.com/solana/pools' });
    why.push({ k: 'trending', text: `it is {trend_rank} in CoinGecko's Solana trending pools`, figs: ['trend_rank'] });
  }
  if (info?.categories?.length) why.push({ k: 'category', text: `category: ${info.categories.slice(0, 2).join(', ')}`, figs: [] });

  if (onchainMint?.mintAuthority) risks.push({ k: 'mint', sev: 'high', text: 'mint authority is still live (supply can be inflated)', figs: ['mint_auth'] });
  if (onchainMint?.freezeAuthority) risks.push({ k: 'freeze', sev: 'high', text: 'freeze authority is live (holders can be frozen)', figs: ['freeze_auth'] });
  if (info?.is_honeypot === 'yes' || info?.is_honeypot === true) risks.push({ k: 'honeypot', sev: 'high', text: 'flagged as a possible honeypot by CoinGecko', figs: [] });
  if (f.top10 && f.top10.value > 50) risks.push({ k: 'conc', sev: 'med', text: 'top-10 holders own {top10}', figs: ['top10'] });
  const res = N(pa.reserve_in_usd) || 0;
  if (res < 10000) risks.push({ k: 'thin', sev: 'high', text: 'almost no liquidity ({reserve})', figs: ['reserve'] });
  else if (res < 50000) risks.push({ k: 'thin', sev: 'med', text: 'thin liquidity ({reserve})', figs: ['reserve'] });
  if (h24 && res && h24 / res > 50) {
    F('turnover', { value: h24 / res, display: `${num(h24 / res, 0)}x`, label: '24h volume / liquidity', snap: poolSnap, path: 'volume_usd.h24 / reserve_in_usd', url: poolUrl });
    risks.push({ k: 'wash', sev: 'high', text: '24h volume is {turnover} the pool liquidity (likely wash trading)', figs: ['turnover'] });
  }
  if (/[\u0370-\u03FF\u0400-\u04FF\u0530-\u058F\u13A0-\u13FF]/.test(symbol)) risks.push({ k: 'spoof', sev: 'high', text: 'ticker uses look-alike (homoglyph) letters, a common impersonation trick', figs: [] });
  if (ageH !== null && ageH < 24) risks.push({ k: 'new', sev: 'med', text: 'pool younger than 24h ({pool_age})', figs: ['pool_age'] });
  if (f.gt_score && f.gt_score.value < 30) risks.push({ k: 'score', sev: 'med', text: 'low GeckoTerminal trust score ({gt_score})', figs: ['gt_score'] });
  if (f.dev_hold && f.dev_hold.value > 10) risks.push({ k: 'dev', sev: 'med', text: 'developer still holds {dev_hold}', figs: ['dev_hold'] });
  if (verified.length && vOk < verified.length) risks.push({ k: 'unverified', sev: 'med', text: `only {verified} of the largest trades could be confirmed on-chain`, figs: ['verified'] });

  // 7) Score (0-100), fully explainable
  const reserve = Math.max(N(pa.reserve_in_usd) || 0, 1);
  const flowPts = Math.min(40, (40 * Math.abs(net)) / Math.max(reserve * 0.1, WHALE_MIN));
  const side = net >= 0 ? buyers.length : sellers.length;
  const breadthPts = Math.min(20, 5 * side);
  const verifyPts = verified.length ? (10 * vOk) / verified.length : 0;
  const safetyPts = Math.max(0, 30 - risks.reduce((s, r) => s + (r.sev === 'high' ? 15 : 5), 0));
  // Direction consistency: one-sided whale flow scores higher than two-way churn.
  const consistency = buyUsd + sellUsd ? Math.abs(net) / (buyUsd + sellUsd) : 0;
  // A direction needs 2+ wallets on that side AND net flow of at least 20% of gross whale volume.
  const verdict = trades.length === 0 ? 'quiet' : consistency < 0.2 ? 'mixed' : net > 0 && buyers.length >= 2 ? 'accumulation' : net < 0 && sellers.length >= 2 ? 'distribution' : 'mixed';
  let score = Math.round(flowPts * consistency + breadthPts + verifyPts + safetyPts);
  if (verdict === 'mixed') score = Math.min(score, 45);
  if (verdict === 'quiet') score = Math.min(score, 20);

  return {
    mint, pool, symbol, name, image: info?.image_url || null, dex: P.json.data.relationships.dex?.data?.id, quote: quoteId,
    verdict, score, scoreParts: { flow: Math.round(flowPts * consistency), breadth: breadthPts, verification: Math.round(verifyPts), safety: safetyPts },
    netUsd: net, buyUsd, sellUsd, whaleMin: WHALE_MIN,
    wallets: wl.slice(0, 12).map((w) => ({ wallet: w.wallet, buyUsd: w.buyUsd, sellUsd: w.sellUsd, netUsd: w.netUsd, trades: w.trades, sol: w.sol ?? null })),
    trades: trades.slice(0, 25), verified, smart, why, risks, figs: ledger.figs, steps,
    coingeckoUrl: info?.coingecko_coin_id ? `https://www.coingecko.com/en/coins/${info.coingecko_coin_id}` : tokUrl,
    analyzedAt: new Date().toISOString(),
  };
}

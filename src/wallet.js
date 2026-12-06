import { TOKEN_PROGRAM, TOKEN_2022, solscanAccount, solscanToken } from './sol.js';
import { Ledger, saveSnapshots } from './evidence.js';
import { usd, pct, num, short } from './fmt.js';
import { SOL_MINT } from './analyze.js';

export const isAddress = (a) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a || '');

// Wallet lens: what you hold (Solana RPC), what it is worth (CoinGecko onchain prices),
// whether its mint is still controllable (Solana RPC), and what whales are doing in it (agent signals).
export async function walletLens(env, cg, rpc, addr, runId, client) {
  const ledger = new Ledger(`${runId}w`);
  const steps = [];
  let hold = {}, sol = 0, holdSnap;
  const prices = {}, names = {};
  let priceSnap = null, viaCg = false;
  if (cg.can('wallet_balances')) {
    // Analyst plan: CoinGecko returns balances + USD prices for the wallet in one call.
    try {
      const r = await cg.walletBalances(addr);
      const bals = (r.json.data?.attributes?.balances || []).filter((b) => b.network === 'solana');
      for (const b of bals) {
        const m = b.token_type === 'native' ? SOL_MINT : b.address;
        hold[m] = (hold[m] || 0) + Number(b.balance || 0);
        if (b.price_usd) prices[m] = b.price_usd;
        names[m] = b.symbol;
        if (b.token_type === 'native') sol = Number(b.balance || 0);
      }
      priceSnap = ledger.snap(r.source, { balances: bals.map((b) => ({ address: b.address, symbol: b.symbol, token_type: b.token_type, balance: b.balance, price_usd: b.price_usd, value_usd: b.value_usd })) });
      holdSnap = priceSnap; viaCg = true;
      steps.push(`Read ${bals.length} Solana balances with prices from CoinGecko wallet balances`);
    } catch (e) { steps.push(`CoinGecko wallet balances failed: ${e.message}`); }
  }
  if (!viaCg) try {
    // Sequential: public RPCs throttle parallel heavy calls.
    // Free endpoints throttle heavy calls with a 403: wait and retry a few times.
    const retry = async (fn) => { let err; for (let i = 0; i < 4; i++) { try { return await fn(); } catch (e) { err = e; await new Promise((r) => setTimeout(r, 2500 * (i + 1))); } } throw err; };
    const a = await retry(() => rpc.getTokenAccounts(addr, TOKEN_PROGRAM));
    const b = await retry(() => rpc.getTokenAccounts(addr, TOKEN_2022));
    const bal = await retry(() => rpc.getBalance(addr));
    for (const r of [a, b]) for (const acc of r.result.value) {
      const i = acc.account.data.parsed.info;
      const amt = Number(i.tokenAmount.uiAmountString || 0);
      if (amt > 0) hold[i.mint] = (hold[i.mint] || 0) + amt;
    }
    sol = bal.result.value / 1e9;
    holdSnap = { method: 'getTokenAccountsByOwner+getBalance (server)', slot: a.result.context.slot };
  } catch (e) {
    if (!client || !client.holdings) throw new Error(`The free public Solana RPCs refused to list this wallet's token accounts (${e.message}). Set SOLANA_RPC_URL or a CoinGecko Analyst key to enable the hosted wallet lens; it works keyless when you run WhaleTrace locally.`);
    for (const [m, v] of Object.entries(client.holdings)) if (isAddress(m) && Number(v) > 0) hold[m] = Number(v);
    sol = Number(client.sol || 0);
    holdSnap = { method: 'getTokenAccountsByOwner+getBalance (read by your browser from api.mainnet-beta.solana.com)', slot: client.slot || null };
  }
  if (!viaCg) {
    if (sol > 0) hold[SOL_MINT] = (hold[SOL_MINT] || 0) + sol;
    holdSnap = ledger.snap({ api: 'solana-rpc', method: holdSnap.method, params: [addr] }, { slot: holdSnap.slot, holdings: hold });
    steps.push(`Read ${Object.keys(hold).length} non-zero token balances from Solana RPC`);
  }
  const mints = Object.keys(hold);
  for (let i = 0; !viaCg && i < mints.length && i < 90; i += 30) {
    const chunk = mints.slice(i, i + 30);
    try {
      const r = await cg.tokenPrices(chunk);
      Object.assign(prices, r.json.data.attributes.token_prices);
      priceSnap = ledger.snap(r.source, { token_prices: r.json.data.attributes.token_prices });
    } catch (e) { steps.push(`price lookup failed: ${e.message}`); }
  }
  const rows = mints.map((m) => ({ mint: m, amount: hold[m], price: prices[m] ? Number(prices[m]) : null })).map((r) => ({ ...r, value: r.price ? r.price * r.amount : 0 }))
    .sort((x, y) => y.value - x.value);
  const total = rows.reduce((s, r) => s + r.value, 0);
  const top = rows.filter((r) => r.value > 0).slice(0, 15);
  steps.push(`Priced ${Object.keys(prices).length} tokens with CoinGecko onchain token_price`);

  // On-chain mint authorities for the top holdings (one RPC call).
  const splMints = top.map((r) => r.mint).filter((m) => m !== SOL_MINT);
  let auth = {};
  if (splMints.length) {
    const r = await rpc.call('getMultipleAccounts', [splMints, { encoding: 'jsonParsed' }]);
    r.result.value.forEach((acc, i) => {
      const p = acc?.data?.parsed?.info;
      if (p) auth[splMints[i]] = { mintAuthority: p.mintAuthority || null, freezeAuthority: p.freezeAuthority || null };
    });
    ledger.snap(r.source, { slot: r.result.context.slot, authorities: auth });
  }
  const authSnap = ledger.snaps[ledger.snaps.length - 1]?.id;
  // Join with the agent's whale signals.
  const sig = {};
  if (splMints.length) {
    const q = await env.DB.prepare(`SELECT mint, symbol, verdict, score, net_usd, updated_at FROM signals WHERE mint IN (${splMints.map(() => '?').join(',')})`).bind(...splMints).all();
    for (const s of q.results) sig[s.mint] = s;
  }
  const holdings = top.map((r, i) => {
    const k = `h${i}`;
    ledger.fig(`${k}_value`, { value: r.value, display: usd(r.value), label: `Value of ${short(r.mint)}`, snap: priceSnap, path: `token_prices[${r.mint}] * amount`, url: solscanToken(r.mint) });
    ledger.fig(`${k}_share`, { value: total ? (100 * r.value) / total : 0, display: pct(total ? (100 * r.value) / total : 0, false), label: 'Share of priced portfolio', snap: priceSnap, path: 'value / total', url: null });
    const au = auth[r.mint];
    const flags = [];
    if (au?.mintAuthority) flags.push('mint authority live');
    if (au?.freezeAuthority) flags.push('freeze authority live');
    const s = sig[r.mint];
    if (s && s.verdict === 'distribution') flags.push('whales distributing');
    return { mint: r.mint, amount: r.amount, price: r.price, value: r.value, figValue: `${k}_value`, figShare: `${k}_share`, authorities: au || null, whale: s || null, flags, symbol: s?.symbol || names[r.mint] || (r.mint === SOL_MINT ? 'SOL' : null) };
  });
  ledger.fig('total', { value: total, display: usd(total), label: 'Priced portfolio value', snap: priceSnap, path: 'sum(token_prices[mint] * amount)', url: solscanAccount(addr) });
  ledger.fig('sol', { value: sol, display: `${num(sol, 3)} SOL`, label: 'Native SOL balance', snap: holdSnap, path: 'getBalance.value / 1e9', url: solscanAccount(addr) });
  const topShare = holdings[0] && total ? (100 * holdings[0].value) / total : 0;
  const insights = [];
  if (topShare > 60) insights.push({ text: `concentration: your largest holding is {h0_share} of the portfolio`, figs: ['h0_share'] });
  const risky = holdings.filter((h) => h.flags.some((f) => f.includes('authority')));
  if (risky.length) insights.push({ text: `${risky.length} of your top holdings still have a live mint or freeze authority (read on-chain)`, figs: [] });
  const dist = holdings.filter((h) => h.whale?.verdict === 'distribution');
  if (dist.length) insights.push({ text: `whales are net-selling ${dist.map((h) => h.whale.symbol).join(', ')}, which you hold`, figs: [] });
  const accu = holdings.filter((h) => h.whale?.verdict === 'accumulation');
  if (accu.length) insights.push({ text: `whales are accumulating ${accu.map((h) => h.whale.symbol).join(', ')}, which you hold`, figs: [] });
  await saveSnapshots(env.DB, ledger);
  return { address: addr, total, holdings, insights, figs: ledger.figs, steps, unpriced: rows.length - rows.filter((r) => r.price).length };
}

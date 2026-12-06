import { CoinGecko, cgTier } from './cg.js';
import { SolanaRpc } from './sol.js';
import { Ledger, saveSnapshots } from './evidence.js';
import { analyzeToken } from './analyze.js';
import { signalNote } from './brief.js';
import { runCycle, startRun, finishRun, storeSignal, renderPlain } from './agent.js';
import { walletLens, isAddress } from './wallet.js';
import { memoTx, ACTION_HEADERS } from './actions.js';

const J = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-store', ...extra } });
const parse = (r) => (r ? { ...r, data: r.data ? JSON.parse(r.data) : undefined } : null);

async function onDemand(env, mint, poolHint) {
  const cached = await env.DB.prepare('SELECT data, updated_at FROM signals WHERE mint=?').bind(mint).first();
  if (cached && Date.now() - Date.parse(cached.updated_at) < 10 * 60e3) return { signal: JSON.parse(cached.data), cached: true };
  const runId = await startRun(env, 'on_demand');
  const calls = [], steps = [`Plan: on-demand analysis of ${mint}`];
  const cg = new CoinGecko(env, calls), rpc = new SolanaRpc(env, calls);
  const ledger = new Ledger(`${runId}t1`);
  try {
    const q = await env.DB.prepare('SELECT trending_rank, trending_snap FROM queue WHERE mint=?').bind(mint).first();
    const s = await analyzeToken({ cg, rpc, ledger, env, trendingRank: q?.trending_rank ? { rank: q.trending_rank, snap: q.trending_snap } : null }, mint, poolHint);
    await saveSnapshots(env.DB, ledger);
    await storeSignal(env, s, runId);
    steps.push(...s.steps, `Result: ${s.verdict}, score ${s.score}`);
    await finishRun(env, runId, { tier: cg.tier, status: 'ok', steps, calls, summary: steps[steps.length - 1] });
    return { signal: s, cached: false, runId };
  } catch (e) {
    steps.push(`Failed: ${e.message}`);
    await finishRun(env, runId, { tier: cg.tier, status: 'error', steps, calls, summary: e.message });
    throw e;
  }
}

async function resolveQuery(env, q) {
  if (isAddress(q)) return { mint: q };
  const cg = new CoinGecko(env, []);
  const r = await cg.searchPools(q);
  const pools = (r.json.data || []).filter((p) => p.id.startsWith('solana_'));
  if (!pools.length) throw new Error(`No Solana pool found for "${q}"`);
  // Prefer pools whose base token symbol matches the query exactly.
  const sym = (p) => (p.attributes.name || '').split(' / ')[0].trim().toUpperCase().replace(/^\$/, '');
  const exact = pools.filter((p) => sym(p) === q.toUpperCase().replace(/^\$/, ''));
  // Rank by 24h volume: fake look-alike pools can report huge reserves but rarely real volume.
  // Copycat pools are usually hours old: prefer pools older than 7 days, then the most 24h volume.
  const aged = (p) => p.attributes.pool_created_at && Date.now() - Date.parse(p.attributes.pool_created_at) > 7 * 86400e3;
  const cands = exact.length ? exact : pools;
  const pool = cands.filter(aged).length ? cands.filter(aged) : cands;
  const best = pool.sort((a, b) => Number(b.attributes.volume_usd?.h24 || 0) - Number(a.attributes.volume_usd?.h24 || 0))[0];
  return { mint: best.relationships.base_token.data.id.replace('solana_', '') };
}

async function actionGet(env, url) {
  const mint = url.searchParams.get('mint');
  const site = env.SITE_URL || url.origin;
  const icon = `${site}/icon.png`;
  if (!mint) {
    const b = parse(await env.DB.prepare("SELECT * FROM briefs WHERE kind='rolling' ORDER BY id DESC LIMIT 1").first());
    const items = b?.data?.items || [];
    return {
      type: 'action', icon, title: 'WhaleTrace: Solana whale brief', label: 'Open',
      description: (b ? renderPlain(b.data.overview.text, {}) + ' ' + items.slice(0, 3).map((i) => renderPlain(i.note.headline, i.figs)).join(' · ') : 'No brief yet.') + ' Data: CoinGecko API + Solana RPC.',
      links: { actions: items.slice(0, 3).map((i) => ({ type: 'transaction', label: `Stamp ${i.symbol} brief`, href: `/api/actions/brief?mint=${i.mint}` })) },
    };
  }
  const row = await env.DB.prepare('SELECT data FROM signals WHERE mint=?').bind(mint).first();
  if (!row) return { type: 'action', icon, title: 'WhaleTrace', description: 'No brief for this token yet. Open whaletrace to analyze it.', label: 'Unavailable', disabled: true };
  const s = JSON.parse(row.data);
  const n = signalNote(s);
  return {
    type: 'action', icon: s.image || icon, title: renderPlain(n.headline, s.figs), label: 'Stamp brief on Solana',
    description: renderPlain(n.body, s.figs).slice(0, 600) + ` (score ${s.score}/100 · data: CoinGecko API + Solana RPC)`,
    links: { actions: [{ type: 'transaction', label: 'Stamp this brief on Solana (memo, ~0.000005 SOL fee)', href: `/api/actions/brief?mint=${mint}` }] },
  };
}

async function actionPost(env, url, req) {
  const mint = url.searchParams.get('mint');
  const body = await req.json().catch(() => ({}));
  if (!isAddress(body.account)) return J({ message: 'Invalid account' }, 400, ACTION_HEADERS);
  const row = mint && await env.DB.prepare('SELECT data, updated_at FROM signals WHERE mint=?').bind(mint).first();
  if (!row) return J({ message: 'Unknown token' }, 404, ACTION_HEADERS);
  const s = JSON.parse(row.data);
  const n = signalNote(s);
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({ n, figs: s.figs, at: s.analyzedAt }))))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const rpc = new SolanaRpc(env, []);
  const bh = await rpc.getLatestBlockhash();
  const memo = `whaletrace:v1 ${s.symbol} ${s.verdict} score=${s.score} sha256=${digest.slice(0, 32)} at=${s.analyzedAt}`;
  return J({ type: 'transaction', transaction: memoTx(body.account, bh.result.value.blockhash, memo), message: `Stamped: ${memo}` }, 200, ACTION_HEADERS);
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (req.method === 'OPTIONS') return new Response(null, { headers: ACTION_HEADERS });
      if (p === '/actions.json') return J({ rules: [{ pathPattern: '/api/actions/**', apiPath: '/api/actions/**' }] }, 200, ACTION_HEADERS);
      if (p === '/api/actions/brief') return req.method === 'POST' ? actionPost(env, url, req) : J(await actionGet(env, url), 200, ACTION_HEADERS);

      if (p === '/api/health') {
        const last = await env.DB.prepare("SELECT id, started_at, finished_at, status, summary FROM runs WHERE kind='cron' ORDER BY id DESC LIMIT 1").first();
        return J({ ok: true, coingeckoTier: cgTier(env), ai: !!env.AI && env.DISABLE_AI !== '1', lastCronRun: last });
      }
      if (p === '/api/brief') {
        const id = url.searchParams.get('id');
        const r = id ? await env.DB.prepare('SELECT * FROM briefs WHERE id=?').bind(id).first() : await env.DB.prepare("SELECT * FROM briefs WHERE kind='rolling' ORDER BY id DESC LIMIT 1").first();
        return J(parse(r));
      }
      if (p === '/api/briefs') {
        const r = await env.DB.prepare("SELECT id, created_at, kind, day, sha256 FROM briefs WHERE kind='daily' ORDER BY day DESC LIMIT 30").all();
        return J(r.results);
      }
      if (p === '/api/signals') {
        const r = await env.DB.prepare("SELECT mint, symbol, verdict, score, net_usd, updated_at FROM signals WHERE updated_at > datetime('now','-1 day') ORDER BY score DESC").all();
        return J(r.results);
      }
      if (p.startsWith('/api/signal/')) return J(parse(await env.DB.prepare('SELECT * FROM signals WHERE mint=?').bind(p.split('/')[3]).first()));
      if (p === '/api/analyze') {
        const q = (url.searchParams.get('q') || '').trim();
        if (!q) return J({ error: 'q required (token mint address or ticker)' }, 400);
        const { mint, pool } = await resolveQuery(env, q);
        const r = await onDemand(env, mint, pool);
        return J({ ...r, note: signalNote(r.signal) });
      }
      if (p.startsWith('/api/evidence/')) {
        const r = await env.DB.prepare('SELECT * FROM snapshots WHERE id=?').bind(decodeURIComponent(p.split('/')[3])).first();
        if (!r) return J({ error: 'not found (evidence is kept 14 days)' }, 404);
        return J({ id: r.id, run_id: r.run_id, created_at: r.created_at, source: JSON.parse(r.source_json), body: JSON.parse(r.body) });
      }
      if (p === '/api/runs') {
        const r = await env.DB.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT ?').bind(Math.min(50, Number(url.searchParams.get('limit') || 20))).all();
        return J(r.results.map((x) => ({ ...x, steps: x.steps ? JSON.parse(x.steps) : [], calls: x.calls ? JSON.parse(x.calls) : [] })));
      }
      if (p === '/api/alerts') {
        const r = await env.DB.prepare('SELECT * FROM alerts ORDER BY id DESC LIMIT 50').all();
        return J(r.results.map(parse));
      }
      if (p === '/feed.xml') {
        const r = await env.DB.prepare('SELECT * FROM alerts ORDER BY id DESC LIMIT 30').all();
        const site = env.SITE_URL || url.origin;
        const esc = (s) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
        const items = r.results.map((a) => { const d = JSON.parse(a.data); return `<item><title>${esc(renderPlain(a.headline, d.figs))}</title><link>${site}/?t=${a.mint}</link><guid isPermaLink="false">whaletrace-${a.id}</guid><pubDate>${new Date(a.created_at).toUTCString()}</pubDate><description>${esc(renderPlain(d.note.body, d.figs))} Data: CoinGecko API.</description></item>`; }).join('');
        return new Response(`<?xml version="1.0"?><rss version="2.0"><channel><title>WhaleTrace alerts</title><link>${site}</link><description>Solana whale accumulation/distribution alerts. Data provided by CoinGecko.</description>${items}</channel></rss>`, { headers: { 'content-type': 'application/rss+xml; charset=utf-8' } });
      }
      if (p.startsWith('/api/wallet/')) {
        const addr = p.split('/')[3];
        if (!isAddress(addr)) return J({ error: 'invalid Solana address' }, 400);
        // The browser may send balances it read itself from Solana RPC (public RPCs often block
        // getTokenAccountsByOwner from cloud IPs). They are re-labelled as client-read in the evidence.
        const client = req.method === 'POST' ? await req.json().catch(() => null) : null;
        const calls = [];
        const runId = await startRun(env, 'wallet');
        try {
          const res = await walletLens(env, new CoinGecko(env, calls), new SolanaRpc(env, calls), addr, runId, client);
          await finishRun(env, runId, { tier: cgTier(env), status: 'ok', steps: res.steps, calls, summary: `wallet ${addr.slice(0, 4)}…` });
          return J(res);
        } catch (e) {
          await finishRun(env, runId, { tier: cgTier(env), status: 'error', steps: [e.message], calls, summary: e.message });
          throw e;
        }
      }
      if (p === '/api/run' && req.method === 'POST') {
        if (!env.ADMIN_SECRET || req.headers.get('authorization') !== `Bearer ${env.ADMIN_SECRET}`) return J({ error: 'unauthorized' }, 401);
        return J(await runCycle(env, url.searchParams.get('kind') === 'cron' ? 'cron' : 'manual'));
      }
      if (p.startsWith('/api/')) return J({ error: 'not found' }, 404);
      return env.ASSETS.fetch(req);
    } catch (e) {
      return J({ error: e.message }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    // Keyless CoinGecko rate-limits Cloudflare's shared IPs; without a key the hosted cron is a no-op
    // (run the agent locally with `npm run dev` instead, where the keyless tier works).
    if (cgTier(env) === 'public' && env.SKIP_KEYLESS_CRON === '1') return;
    ctx.waitUntil(runCycle(env, 'cron'));
  },
};

import { CoinGecko } from './cg.js';
import { SolanaRpc } from './sol.js';
import { Ledger, saveSnapshots } from './evidence.js';
import { analyzeToken, MAJORS } from './analyze.js';
import { signalNote, aiNarrative } from './brief.js';
import { num } from './fmt.js';

export async function sha256(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const nowIso = () => new Date().toISOString();

export async function startRun(env, kind) {
  const r = await env.DB.prepare('INSERT INTO runs (started_at, kind, status) VALUES (?,?,?) RETURNING id').bind(nowIso(), kind, 'running').first();
  return r.id;
}
export async function finishRun(env, id, { tier, status, steps, calls, summary }) {
  await env.DB.prepare('UPDATE runs SET finished_at=?, tier=?, status=?, steps=?, calls=?, summary=? WHERE id=?')
    .bind(nowIso(), tier, status, JSON.stringify(steps), JSON.stringify(calls), summary, id).run();
}

// Pick long-tail candidates from CoinGecko trending + top-volume Solana pools.
async function discover(env, cg, ledger, steps) {
  const out = new Map();
  const add = (json, source, snapId) => {
    const incl = Object.fromEntries((json.included || []).map((t) => [t.id, t.attributes]));
    (json.data || []).forEach((p, i) => {
      const base = p.relationships.base_token.data.id.replace('solana_', '');
      const quote = p.relationships.quote_token.data.id.replace('solana_', '');
      const mint = MAJORS.has(base) ? (MAJORS.has(quote) ? null : quote) : base;
      if (!mint || out.has(mint)) return;
      if (Number(p.attributes.reserve_in_usd || 0) < Number(env.MIN_LIQUIDITY_USD || 10000)) return;
      const sym = incl[`solana_${mint}`]?.symbol || p.attributes.name.split(' / ')[mint === base ? 0 : 1];
      out.set(mint, { mint, pool: p.attributes.address, symbol: sym, source, rank: source === 'trending' ? i + 1 : null, snap: source === 'trending' ? snapId : null });
    });
  };
  const tr = await cg.trendingPools();
  const trSnap = ledger.snap(tr.source, { data: (tr.json.data || []).map((p) => ({ address: p.attributes.address, name: p.attributes.name, base_token: p.relationships.base_token.data.id })) });
  add(tr.json, 'trending', trSnap);
  try { const tv = await cg.topVolumePools(); add(tv.json, 'top_volume'); } catch (e) { steps.push(`top-volume pools failed: ${e.message}`); }
  const now = nowIso();
  const stmt = env.DB.prepare(`INSERT INTO queue (mint, pool, symbol, source, trending_rank, trending_snap, discovered_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(mint) DO UPDATE SET pool=excluded.pool, symbol=excluded.symbol, source=excluded.source, trending_rank=excluded.trending_rank, trending_snap=excluded.trending_snap, discovered_at=excluded.discovered_at`);
  await env.DB.batch([...out.values()].map((c) => stmt.bind(c.mint, c.pool, c.symbol, c.source, c.rank, c.snap, now)));
  // Forget candidates that have dropped out for 24h.
  await env.DB.prepare("DELETE FROM queue WHERE discovered_at < datetime('now','-1 day')").run();
  steps.push(`Discovered ${out.size} long-tail Solana tokens from CoinGecko trending + top-volume pools (majors and stables skipped)`);
  return out.size;
}

export async function storeSignal(env, s, runId) {
  await env.DB.prepare(`INSERT INTO signals (mint, symbol, verdict, score, net_usd, updated_at, run_id, data) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(mint) DO UPDATE SET symbol=excluded.symbol, verdict=excluded.verdict, score=excluded.score, net_usd=excluded.net_usd, updated_at=excluded.updated_at, run_id=excluded.run_id, data=excluded.data`)
    .bind(s.mint, s.symbol, s.verdict, s.score, s.netUsd, s.analyzedAt, runId, JSON.stringify(s)).run();
}

async function maybeAlert(env, s, prev, steps) {
  const minScore = Number(env.ALERT_SCORE || 60);
  if (!['accumulation', 'distribution'].includes(s.verdict) || s.score < minScore) return;
  const last = await env.DB.prepare('SELECT verdict, created_at FROM alerts WHERE mint=? ORDER BY id DESC LIMIT 1').bind(s.mint).first();
  if (last && last.verdict === s.verdict && Date.now() - Date.parse(last.created_at) < 6 * 3600e3) return;
  const note = signalNote(s);
  await env.DB.prepare('INSERT INTO alerts (created_at, mint, symbol, verdict, score, headline, data) VALUES (?,?,?,?,?,?,?)')
    .bind(nowIso(), s.mint, s.symbol, s.verdict, s.score, note.headline, JSON.stringify({ note, figs: s.figs })).run();
  steps.push(`ALERT: ${s.symbol} ${s.verdict} (score ${s.score})`);
  if (env.ALERT_WEBHOOK_URL) {
    const text = renderPlain(note.headline + ' — ' + note.body, s.figs) + `\n${env.SITE_URL || ''}/?t=${s.mint}`;
    try { await fetch(env.ALERT_WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text.slice(0, 1900), text }) }); } catch {}
  }
}

export function renderPlain(t, figs) {
  return t.replace(/\{([a-z0-9_.]+)\}/gi, (m, k) => (figs[k] ? figs[k].display : m));
}

export async function composeBrief(env, runId, calls, steps) {
  const rows = (await env.DB.prepare("SELECT data FROM signals WHERE updated_at > datetime('now','-1 day') ORDER BY score DESC").all()).results.map((r) => JSON.parse(r.data));
  const active = rows.filter((s) => s.verdict !== 'quiet');
  const acc = rows.filter((s) => s.verdict === 'accumulation');
  const dist = rows.filter((s) => s.verdict === 'distribution');
  const items = active.slice(0, 8).map((s) => ({ mint: s.mint, symbol: s.symbol, name: s.name, image: s.image, verdict: s.verdict, score: s.score, scoreParts: s.scoreParts, analyzedAt: s.analyzedAt, note: signalNote(s), figs: s.figs, risks: s.risks.map((r) => r.k), pool: s.pool }));
  const overview = {
    scanned: rows.length, active: active.length, accumulation: acc.length, distribution: dist.length,
    text: `WhaleTrace analyzed ${num(rows.length)} long-tail Solana tokens in the last 24h: ${num(acc.length)} show whale accumulation, ${num(dist.length)} show whale distribution.`,
  };
  const ai = await aiNarrative(env, active.slice(0, 3), calls);
  if (ai?.rejected) steps.push(`AI narrative rejected by the evidence checker (${ai.rejected}); using template brief`);
  else if (ai) steps.push(`AI narrative passed the evidence checker (${Object.keys(ai.figIndex).length} figures, all placeholders)`);
  const brief = { generatedAt: nowIso(), runId, overview, items, ai: ai && !ai.rejected ? ai : null, aiRejected: ai?.rejected || null };
  const hash = await sha256(JSON.stringify(brief));
  await env.DB.prepare('INSERT INTO briefs (created_at, kind, day, run_id, sha256, data) VALUES (?,?,?,?,?,?)')
    .bind(brief.generatedAt, 'rolling', brief.generatedAt.slice(0, 10), runId, hash, JSON.stringify(brief)).run();
  // Daily archive: the last rolling brief of each finished UTC day becomes that day's daily brief.
  const y = new Date(Date.now() - 86400e3).toISOString().slice(0, 10);
  const have = await env.DB.prepare("SELECT id FROM briefs WHERE kind='daily' AND day=?").bind(y).first();
  if (!have) {
    const last = await env.DB.prepare("SELECT * FROM briefs WHERE kind='rolling' AND day=? ORDER BY id DESC LIMIT 1").bind(y).first();
    if (last) await env.DB.prepare('INSERT INTO briefs (created_at, kind, day, run_id, sha256, data) VALUES (?,?,?,?,?,?)').bind(nowIso(), 'daily', y, last.run_id, last.sha256, last.data).run();
  }
  // Keep the DB small on the free tier.
  await env.DB.batch([
    env.DB.prepare("DELETE FROM briefs WHERE kind='rolling' AND created_at < datetime('now','-3 day')"),
    env.DB.prepare("DELETE FROM snapshots WHERE created_at < datetime('now','-14 day')"),
    env.DB.prepare("DELETE FROM runs WHERE started_at < datetime('now','-7 day')"),
  ]);
  return { hash, brief };
}

// One autonomous cycle: discover -> analyze N tokens -> verify on Solana -> brief -> alerts.
export async function runCycle(env, kind = 'cron') {
  // Runs interrupted mid-flight (deploys, restarts) are marked so the log never shows them as running forever.
  await env.DB.prepare("UPDATE runs SET status='aborted', finished_at=? WHERE status='running' AND started_at < datetime('now','-20 minutes')").bind(nowIso()).run();
  const runId = await startRun(env, kind);
  const calls = [], steps = [];
  const cg = new CoinGecko(env, calls), rpc = new SolanaRpc(env, calls);
  let status = 'ok';
  try {
    steps.push(`Plan: CoinGecko tier "${cg.tier}". Refresh candidates if stale, analyze the ${env.TOKENS_PER_RUN || 4} least-recently-checked tokens, verify the largest trades on Solana, then rewrite the brief.`);
    const stale = await env.DB.prepare("SELECT COUNT(*) AS n, MIN(discovered_at) AS oldest FROM queue WHERE discovered_at > datetime('now','-1 hour')").first();
    if (!stale.n) {
      const dl = new Ledger(`${runId}d`);
      await discover(env, cg, dl, steps);
      await saveSnapshots(env.DB, dl);
    }
    const picks = (await env.DB.prepare('SELECT * FROM queue ORDER BY last_processed_at IS NOT NULL, last_processed_at ASC, trending_rank ASC LIMIT ?').bind(Number(env.TOKENS_PER_RUN || 4)).all()).results;
    let i = 0;
    for (const q of picks) {
      i++;
      const ledger = new Ledger(`${runId}t${i}`);
      try {
        const prev = await env.DB.prepare('SELECT verdict FROM signals WHERE mint=?').bind(q.mint).first();
        const s = await analyzeToken({ cg, rpc, ledger, env, trendingRank: q.trending_rank ? { rank: q.trending_rank, snap: q.trending_snap } : null }, q.mint, q.pool);
        await saveSnapshots(env.DB, ledger);
        await storeSignal(env, s, runId);
        steps.push(`Analyzed ${s.symbol}: ${s.verdict}, score ${s.score}, ${s.trades.length} whale trades, ${s.verified.filter((v) => v.ok).length}/${s.verified.length} verified on-chain`);
        await maybeAlert(env, s, prev, steps);
      } catch (e) {
        status = 'partial';
        steps.push(`Skipped ${q.symbol || q.mint}: ${e.message}`);
      }
      await env.DB.prepare('UPDATE queue SET last_processed_at=? WHERE mint=?').bind(nowIso(), q.mint).run();
    }
    const { hash } = await composeBrief(env, runId, calls, steps);
    steps.push(`Published brief sha256 ${hash.slice(0, 16)}…`);
  } catch (e) {
    status = 'error';
    steps.push(`Run failed: ${e.message}`);
  }
  await finishRun(env, runId, { tier: cg.tier, status, steps, calls, summary: steps[steps.length - 1] });
  return { runId, status, steps, calls: calls.length };
}

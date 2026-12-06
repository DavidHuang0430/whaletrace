import { usd } from './fmt.js';

// Templates use {figKey} placeholders. The UI renders each placeholder as the figure's value,
// linked to the evidence snapshot it came from. No number is ever typed into a template.
export function signalNote(s) {
  const verb = s.verdict === 'accumulation' ? 'net-bought' : s.verdict === 'distribution' ? 'net-sold' : s.netUsd >= 0 ? 'net-bought' : 'net-sold';
  const headline = s.verdict === 'quiet'
    ? `${s.symbol}: no whale trades above ${usd(s.whaleMin)} in the last 24h`
    : `${s.symbol}: whales ${verb} ${s.figs.whale_net_abs ? '{whale_net_abs}' : '{whale_net}'} in 24h`;
  const parts = [];
  if (s.verdict !== 'quiet') {
    parts.push(`{net_buyers} wallets net-bought and {net_sellers} net-sold across {whale_trades} trades of ${usd(s.whaleMin)}+ (buys {whale_buy}, sells {whale_sell}).`);
    if (s.figs.largest) parts.push(`Largest single trade: {largest}.`);
    if (s.figs.verified) parts.push(`{verified} of the largest trades confirmed on Solana.`);
    if (s.figs.buyer_sol && s.figs.buyer_sol.value > 0) parts.push(`Net-buying whales hold {buyer_sol} right now.`);
  }
  if (s.why.length && s.verdict !== 'quiet') parts.push(`Why now: ${s.why.map((w) => w.text).join('; ')}.`);
  else if (s.why.length) parts.push(`Signals: ${s.why.map((w) => w.text).join('; ')}.`);
  parts.push(`Context: price {price} ({chg_h24} 24h), liquidity {reserve}, 24h volume {vol_h24}.`);
  if (s.risks.length) parts.push(`Watch out: ${s.risks.map((r) => r.text).join('; ')}.`);
  else parts.push(`Safety: mint authority ${s.figs.mint_auth ? '{mint_auth}' : 'unknown'}, freeze authority ${s.figs.freeze_auth ? '{freeze_auth}' : 'unknown'}${s.figs.top10 ? ', top-10 holders own {top10}' : ''}.`);
  return { headline, body: parts.join(' ') };
}

// ---- Optional AI narrative, constrained to evidence ----
// The model must reference figures only as {tN.key}. Any digit outside a placeholder,
// or a placeholder that does not exist, rejects the text and we fall back to the template.
// Direction check: a sentence about a token must not contradict the measured whale direction.
const BUY_WORDS = /\b(net[- ]?(whale )?buy(s|ing|er|ers)?|net[- ]bought|accumulat\w*|bought more than (they )?sold)\b/i;
const SELL_WORDS = /\b(net[- ]?(whale )?sell(s|ing|er|ers)?|net[- ]sold|distribut\w*|dump\w*|sold more than (they )?bought)\b/i;
export function checkDirections(text, tokens) {
  const sentences = text.split(/(?<=[.!?])\s+/);
  for (const t of tokens) {
    for (const sen of sentences) {
      const mentions = sen.includes(t.symbol) || sen.includes(`{${t.id}.`);
      const others = tokens.filter((o) => o !== t && (sen.includes(o.symbol) || sen.includes(`{${o.id}.`)));
      if (!mentions || others.length) continue;
      if (t.verdict === 'distribution' && BUY_WORDS.test(sen)) return { ok: false, reason: `says whales bought ${t.symbol}, but they were net sellers` };
      if (t.verdict === 'accumulation' && SELL_WORDS.test(sen)) return { ok: false, reason: `says whales sold ${t.symbol}, but they were net buyers` };
    }
  }
  return { ok: true };
}

export function validateNarrative(text, figIndex, symbols) {
  if (!text || text.length < 40) return { ok: false, reason: 'empty' };
  const used = [...text.matchAll(/\{([a-z0-9_.]+)\}/gi)].map((m) => m[1]);
  const unknown = used.filter((k) => !figIndex[k]);
  if (unknown.length) return { ok: false, reason: `unknown figures: ${unknown.join(', ')}` };
  let rest = text.replace(/\{[a-z0-9_.]+\}/gi, ' ');
  for (const s of symbols) rest = rest.split(s).join(' ');
  // The look-back window itself is a fixed parameter, not a data claim.
  rest = rest.replace(/\b(1|6|24)[- ]?(h|hr|hrs|hours?)\b/gi, ' ').replace(/\btop[- ]10\b/gi, ' ');
  const word = rest.match(/\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozens?|hundreds?|thousands?|millions?|billions?|trillions?|percent|half|double|triple)\b/i);
  if (word) return { ok: false, reason: `spelled-out number "${word[0]}" not backed by evidence` };
  const stray = rest.match(/\d/);
  if (stray) return { ok: false, reason: `number not backed by evidence near "${rest.slice(Math.max(0, stray.index - 20), stray.index + 10)}"` };
  return { ok: true, used: [...new Set(used)] };
}

const modelLabel = (l) => l.replace(/\s*\([^)]*\d[^)]*\)/g, '').replace(/\bh(1|6|24)\b/g, '$1h');

export async function aiNarrative(env, signals, log) {
  if (!env.AI || env.DISABLE_AI === '1' || !signals.length) return null;
  const figIndex = {};
  // Distinct long-tail tokens often share a ticker; disambiguate with the mint prefix.
  const counts = {};
  signals.forEach((s) => { counts[s.symbol] = (counts[s.symbol] || 0) + 1; });
  signals = signals.map((s) => ({ ...s, symbol: counts[s.symbol] > 1 ? `${s.symbol}-${s.mint.slice(0, 4)}` : s.symbol }));
  const lines = signals.map((s, i) => {
    const t = `t${i + 1}`;
    // The model sees labels and directions, never the values, so it has nothing to copy or round.
    const figs = Object.entries(s.figs).map(([k, f]) => { figIndex[`${t}.${k}`] = f; return `{${t}.${k}}: ${modelLabel(f.label)}${typeof f.value === 'number' && f.value < 0 ? ' (negative)' : ''}`; });
    const dir = s.verdict === 'accumulation' ? 'Whales were net buyers' : s.verdict === 'distribution' ? 'Whales were net sellers' : 'Whale flow was mixed (no clear direction)';
    return `Token ${t} is ${s.symbol}. ${dir}. Conviction score {${t}.score}\nWhy factors: ${s.why.map((w) => w.text.replace(/\{(\w+)\}/g, `{${t}.$1}`)).join('; ') || 'none'}\nRisks: ${s.risks.map((r) => r.text.replace(/\{(\w+)\}/g, `{${t}.$1}`)).join('; ') || 'none'}\nFigures:\n${figs.join('\n')}`;
  });
  signals.forEach((s, i) => { figIndex[`t${i + 1}.score`] = { value: s.score, display: String(s.score), label: 'WhaleTrace conviction score', snap: null, path: 'scoreParts', url: null }; });
  const system = 'You are WhaleTrace, a Solana whale research agent. Write ONE paragraph of 3-4 sentences for traders about what whales did in these long-tail Solana tokens in the last 24h and the most likely data-backed reasons. HARD RULES: (1) Never write any digit (say "the last day" for the time window). Every number must be written ONLY as its placeholder exactly as given, e.g. {t1.whale_net}. (2) Use only facts listed. (3) Respect each token\'s stated whale direction exactly. (4) Do not speculate beyond the listed why-factors. (5) No financial advice. (6) Plain prose, refer to tokens by symbol (never \'t1\'), no lists, no markdown.';
  const user = lines.join('\n\n');
  const model = env.AI_MODEL || '@cf/meta/llama-3.1-8b-instruct-fast';
  const t0 = Date.now();
  try {
    const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
    let text = '', v = { ok: false, reason: 'no output' };
    // One self-correction round: the checker's reason is fed back to the model.
    for (let attempt = 0; attempt < 2 && !v.ok; attempt++) {
      const out = await env.AI.run(model, { messages, max_tokens: 260, temperature: 0.2 });
      text = (out.response || '').trim().replace(/\*\*/g, '');
      v = validateNarrative(text, figIndex, signals.map((s) => s.symbol));
      if (v.ok) { const d = checkDirections(text, signals.map((s, i) => ({ id: `t${i + 1}`, symbol: s.symbol, verdict: s.verdict }))); if (!d.ok) v = d; }
      log.push({ api: 'workers-ai', name: model, status: v.ok ? 200 : 422, ms: Date.now() - t0, note: v.ok ? `validated${attempt ? ' after self-correction' : ''}` : v.reason });
      if (!v.ok) messages.push({ role: 'assistant', content: text }, { role: 'user', content: `Rejected by the evidence checker: ${v.reason}. Rewrite as 3-4 plain sentences of prose. No digits, no spelled-out numbers, no token labels like t1; refer to tokens by their symbol and to numbers only with the exact placeholders.` });
    }
    return v.ok ? { text, model, figIndex: Object.fromEntries(v.used.map((k) => [k, figIndex[k]])) } : { rejected: v.reason, model };
  } catch (e) {
    log.push({ api: 'workers-ai', name: model, status: 0, ms: Date.now() - t0, note: String(e).slice(0, 120) });
    return null;
  }
}

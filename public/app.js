const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');
const usd = (n) => { if (n == null || isNaN(n)) return 'n/a'; const a = Math.abs(n), s = n < 0 ? '-' : ''; return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${s}$${(a / 1e3).toFixed(1)}K` : a >= 1 ? `${s}$${a.toFixed(2)}` : a === 0 ? '$0' : `${s}$${a.toPrecision(3)}`; };
const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const api = async (p) => { const r = await fetch(p); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; };

// figure registry for the evidence drawer
const FIGS = new Map(); let figSeq = 0;
function fig(f, key) {
  if (!f) return `<span class="muted">n/a</span>`;
  const id = `f${++figSeq}`; FIGS.set(id, { ...f, key });
  return `<span class="fig" data-fig="${id}" title="${esc(f.label)} — click for source">${esc(f.display)}</span>`;
}
const render = (tpl, figs, prefix = '') => esc(tpl).replace(/\{([a-z0-9_.]+)\}/gi, (m, k) => fig(figs[prefix + k] || figs[k], k));

document.addEventListener('click', async (e) => {
  const el = e.target.closest('.fig'); if (!el) return;
  const f = FIGS.get(el.dataset.fig); if (!f) return;
  $('#drawer').classList.remove('hidden');
  $('#drawerBody').innerHTML = `<h3>${esc(f.label)}</h3><div class="big">${esc(f.display)}</div>
   <div class="kv"><div>Raw value</div><div>${esc(f.value)}</div><div>Derived from</div><div><code>${esc(f.path)}</code></div>
   <div>Evidence</div><div>${f.snap ? `<a href="/api/evidence/${encodeURIComponent(f.snap)}" target="_blank">snapshot ${esc(f.snap)}</a>` : 'computed by WhaleTrace'}</div>
   ${f.url ? `<div>Public page</div><div><a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.url.replace(/^https:\/\//, '').slice(0, 60))}</a></div>` : ''}</div>
   <div id="snapBox">${f.snap ? '<span class="spinner"></span>loading stored API response…' : ''}</div>`;
  if (f.snap) {
    try {
      const s = await api(`/api/evidence/${encodeURIComponent(f.snap)}`);
      const src = s.source;
      const head = src.api === 'coingecko'
        ? `CoinGecko API <code>${esc(src.endpoint)}</code> · <code>GET ${esc(src.path)}${src.query ? '?' + esc(src.query) : ''}</code> (${esc(src.tier)} tier)${src.publicUrl ? ` · <a href="${esc(src.publicUrl)}" target="_blank" rel="noopener">re-run this call (keyless)</a>` : ''}`
        : `Solana RPC <code>${esc(src.method)}</code>`;
      $('#snapBox').innerHTML = `<p class="small">${head}<br>Captured ${esc(s.created_at)} (run #${esc(s.run_id)})</p><pre>${esc(JSON.stringify(s.body, null, 2).slice(0, 20000))}</pre>`;
    } catch (err) { $('#snapBox').textContent = `Evidence unavailable: ${err.message}`; }
  }
});
$('#drawerClose').onclick = () => $('#drawer').classList.add('hidden');
document.addEventListener('keydown', (e) => e.key === 'Escape' && $('#drawer').classList.add('hidden'));

// tabs
function show(tab) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== `tab-${tab}`));
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  if (tab === 'log') loadRuns(); if (tab === 'alerts') loadAlerts();
}
window.addEventListener('hashchange', () => show(location.hash.slice(1) || 'brief'));

function scoreBox(s) {
  const p = s.scoreParts || {};
  return `<div class="score" title="Score = whale flow ${p.flow}/40 + breadth ${p.breadth}/20 + on-chain verification ${p.verification}/10 + safety ${p.safety}/30">${s.score}<small>score</small></div>`;
}
const RISK = { mint: 'mint authority live', freeze: 'freeze authority live', honeypot: 'honeypot flag', conc: 'concentrated holders', thin: 'thin liquidity', new: 'new pool', score: 'low trust score', dev: 'dev holds a lot', unverified: 'unverified trades', wash: 'wash-trading pattern', spoof: 'look-alike ticker' };
const blinkUrl = (mint) => `https://dial.to/?action=${encodeURIComponent('solana-action:' + location.origin + '/api/actions/brief?mint=' + mint)}`;

function card(item, full) {
  const s = item;
  const note = s.note;
  const risks = (s.risks || []).map((r) => `<span class="risk">${esc(RISK[r.k || r] || r.k || r)}</span>`).join('');
  let extra = '';
  if (full) {
    const w = (s.wallets || []).map((w) => `<tr><td><a href="https://solscan.io/account/${w.wallet}" target="_blank" rel="noopener">${short(w.wallet)}</a></td><td class="num">${usd(w.buyUsd)}</td><td class="num">${usd(w.sellUsd)}</td><td class="num" style="color:${w.netUsd >= 0 ? 'var(--acc)' : 'var(--dist)'}">${usd(w.netUsd)}</td><td class="num">${w.sol == null ? '—' : w.sol.toFixed(1)}</td></tr>`).join('');
    const v = (s.verified || []).map((v) => `<li>${v.ok ? '✅' : '⚠️'} <a href="https://solscan.io/tx/${v.tx}" target="_blank" rel="noopener">${short(v.tx)}</a> ${v.side || ''} ${usd(v.usd)} by ${short(v.wallet)} ${v.ok ? `· slot ${v.slot} · success · ${v.signerMatch ? 'signer matches' : 'balance change matches'}` : esc(v.reason || 'not confirmed')}${v.snap ? ` · <a href="/api/evidence/${encodeURIComponent(v.snap)}" target="_blank">RPC evidence</a>` : ''}</li>`).join('');
    extra = `${w ? `<details open><summary>Whale wallets (net flow, live SOL balance)</summary><table><tr><th>Wallet</th><th class="num">Bought</th><th class="num">Sold</th><th class="num">Net</th><th class="num">SOL</th></tr>${w}</table></details>` : ''}
      ${v ? `<details open><summary>On-chain verification (Solana RPC getTransaction)</summary><ul class="small">${v}</ul></details>` : ''}
      <details><summary>Agent steps</summary><ol class="small">${(s.steps || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ol></details>`;
  }
  return `<article class="card">
    <div class="head">${s.image ? `<img src="${esc(s.image)}" alt="">` : '<img alt="">'}<h3>${render(note.headline, s.figs)}</h3><span class="verdict v-${s.verdict}">${s.verdict}</span>${scoreBox(s)}</div>
    <div class="body">${render(note.body, s.figs)}</div>
    <div>${risks}</div>
    <div class="meta"><a href="https://www.geckoterminal.com/solana/pools/${s.pool}?utm_source=whaletrace&utm_medium=referral" target="_blank" rel="noopener">GeckoTerminal ↗</a><a href="https://solscan.io/token/${s.mint}" target="_blank" rel="noopener">Solscan ↗</a><a href="#ask" data-mint="${s.mint}" class="deep">Full analysis</a><a class="share" href="${blinkUrl(s.mint)}" target="_blank" rel="noopener">Share as Blink ↗</a><span>analyzed ${ago(s.analyzedAt)}</span></div>
    ${extra}
  </article>`;
}

async function loadBrief() {
  try {
    const b = await api('/api/brief');
    if (!b) { $('#overview').innerHTML = '<p class="muted">The agent has not published a brief yet. It runs every 10 minutes.</p>'; return; }
    const d = b.data;
    $('#briefAge').textContent = `· updated ${ago(d.generatedAt)}`;
    $('#overview').textContent = d.overview.text;
    if (d.ai) {
      $('#ai').innerHTML = `<div class="tag">AI summary · every number is a placeholder resolved from evidence (checked automatically) · ${esc(d.ai.model.split('/').pop())}</div>${render(d.ai.text, Object.fromEntries(Object.entries(d.ai.figIndex)))}`;
    } else $('#ai').innerHTML = `<div class="tag">Template brief</div><span class="muted">${d.aiRejected ? 'The AI draft was rejected by the evidence checker (' + esc(d.aiRejected) + '), so only data-generated text is shown.' : 'Every sentence below is generated from data.'}</span>`;
    $('#cards').innerHTML = d.items.length ? d.items.map((i) => card(i)).join('') : '<p class="muted">No whale activity above the threshold in the tokens checked so far.</p>';
    $('#briefHash').innerHTML = `Brief #${b.id} · sha256 <code>${b.sha256}</code> · <a href="/api/brief?id=${b.id}" target="_blank">JSON</a>`;
  } catch (e) { $('#overview').textContent = `Could not load brief: ${e.message}`; }
}

async function loadStatus() {
  try {
    const h = await api('/api/health');
    const r = h.lastCronRun;
    $('#status').innerHTML = `<span class="dot"></span>Agent ${r ? `ran ${ago(r.started_at)}` : 'starting'} · CoinGecko ${h.coingeckoTier} tier`;
  } catch { $('#status').textContent = 'offline'; }
}

async function ask(q) {
  location.hash = 'ask'; show('ask');
  $('#askOut').innerHTML = `<p><span class="spinner"></span>Agent is working on <b>${esc(q)}</b>: CoinGecko pool + token info + whale trades, then Solana RPC verification…</p>`;
  try {
    const r = await api(`/api/analyze?q=${encodeURIComponent(q)}`);
    const s = r.signal;
    $('#askOut').innerHTML = `${r.cached ? '<p class="muted small">Analyzed less than 10 minutes ago; showing the stored result.</p>' : ''}${card({ ...s, note: r.note }, true)}<p class="attrib">Data provided by <a href="https://www.coingecko.com/en/api?utm_source=whaletrace&utm_medium=referral" target="_blank">CoinGecko API</a> · Solana mainnet RPC</p>`;
  } catch (e) { $('#askOut').innerHTML = `<p class="muted">Could not analyze: ${esc(e.message)}</p>`; }
}
$('#askForm').onsubmit = (e) => { e.preventDefault(); const q = $('#askInput').value.trim(); if (q) ask(q); };
document.addEventListener('click', (e) => {
  const ex = e.target.closest('.ex'); if (ex) { e.preventDefault(); $('#askInput').value = ex.textContent; ask(ex.textContent); }
  const d = e.target.closest('.deep'); if (d) { e.preventDefault(); ask(d.dataset.mint); }
});

async function loadRuns() {
  const runs = await api('/api/runs');
  $('#runs').innerHTML = runs.map((r) => {
    const cg = r.calls.filter((c) => c.api === 'coingecko').length, rpc = r.calls.filter((c) => c.api === 'solana-rpc').length, ai = r.calls.filter((c) => c.api === 'workers-ai');
    return `<div class="run"><b>Run #${r.id}</b> <span class="pill">${esc(r.kind)}</span><span class="pill ${esc(r.status)}">${esc(r.status)}</span><span class="pill">CoinGecko ${cg} calls</span><span class="pill">Solana RPC ${rpc} calls</span>${ai.length ? `<span class="pill">AI: ${esc(ai[0].note || '')}</span>` : ''} <span class="muted small">${ago(r.started_at)}</span>
    <ol>${r.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    <details><summary>API calls</summary><table><tr><th>API</th><th>Endpoint</th><th>Status</th><th class="num">ms</th></tr>${r.calls.map((c) => `<tr><td>${esc(c.api)}</td><td><code>${esc(c.path || c.name)}</code></td><td>${esc(c.status)}</td><td class="num">${esc(c.ms)}</td></tr>`).join('')}</table></details></div>`;
  }).join('');
}
async function loadAlerts() {
  const a = await api('/api/alerts');
  $('#alerts').innerHTML = a.length ? a.map((x) => `<div class="run"><span class="verdict v-${x.verdict}">${x.verdict}</span> <b>${render(x.headline, x.data.figs)}</b> <span class="pill">score ${x.score}</span> <span class="muted small">${ago(x.created_at)}</span><div class="small" style="margin-top:6px">${render(x.data.note.body, x.data.figs)}</div></div>`).join('') : '<p class="muted">No alerts yet.</p>';
}

// wallet lens
async function lens(addr) {
  $('#walletOut').innerHTML = `<p><span class="spinner"></span>Reading ${short(addr)} from Solana and pricing holdings with CoinGecko…</p>`;
  try {
    const r = await fetch(`/api/wallet/${addr}`).then((x) => x.json());
    if (r.error) throw new Error(r.error);
    const rows = r.holdings.map((h) => `<tr><td>${h.symbol ? esc(h.symbol) + ' ' : ''}<a href="https://solscan.io/token/${h.mint}" target="_blank" rel="noopener" class="muted">${short(h.mint)}</a></td><td class="num">${fig(r.figs[h.figValue])}</td><td class="num">${fig(r.figs[h.figShare])}</td><td>${h.whale ? `<span class="verdict v-${h.whale.verdict}">${h.whale.verdict}</span>` : '<a href="#" class="deep muted small" data-mint="' + h.mint + '">ask agent</a>'}</td><td>${h.flags.map((f) => `<span class="risk">${esc(f)}</span>`).join('') || '<span class="muted small">none</span>'}</td></tr>`).join('');
    $('#walletOut').innerHTML = `<p>Priced value ${fig(r.figs.total)} · ${fig(r.figs.sol)}${r.unpriced ? ` · <span class="muted">${r.unpriced} tokens without a CoinGecko price</span>` : ''}</p>
      ${r.insights.map((i) => `<div class="insight">${render(i.text, r.figs)}</div>`).join('')}
      <table><tr><th>Token</th><th class="num">Value</th><th class="num">Share</th><th>Whales</th><th>On-chain flags</th></tr>${rows}</table>
      <p class="attrib">Prices: <a href="https://www.coingecko.com/en/api?utm_source=whaletrace&utm_medium=referral" target="_blank">CoinGecko API</a> · balances and authorities: Solana RPC</p>`;
  } catch (e) { $('#walletOut').innerHTML = `<p class="muted">Could not analyze wallet: ${esc(e.message)}</p>`; }
}
$('#walletForm').onsubmit = (e) => { e.preventDefault(); const a = $('#walletInput').value.trim(); if (a) lens(a); };
$('#connect').onclick = async () => {
  const p = window.phantom?.solana || window.solflare || window.backpack || window.solana;
  if (!p) { window.open('https://phantom.app/', '_blank'); return; }
  try { const r = await p.connect(); const pk = (r?.publicKey || p.publicKey).toString(); $('#walletInput').value = pk; $('#connect').textContent = `Connected ${short(pk)}`; lens(pk); } catch (e) { alert(e.message); }
};

const t = new URLSearchParams(location.search).get('t');
show(location.hash.slice(1) || 'brief');
loadStatus(); loadBrief();
if (t) ask(t);
setInterval(() => { loadStatus(); if (!document.hidden && !$('#tab-brief').classList.contains('hidden')) loadBrief(); }, 60000);

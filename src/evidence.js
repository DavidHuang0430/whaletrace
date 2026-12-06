// Evidence ledger: every number the agent says is a "figure" that points at a stored
// snapshot of the exact API response (CoinGecko or Solana RPC) and the JSON path it came from.
export class Ledger {
  constructor(runId) { this.runId = runId; this.snaps = []; this.figs = {}; this.n = 0; }
  snap(source, json) {
    const id = `${this.runId}-${++this.n}`;
    this.snaps.push({ id, source, json });
    return id;
  }
  fig(key, { value, display, label, snap, path, url }) {
    this.figs[key] = { value, display, label, snap, path, url: url || null };
    return this.figs[key];
  }
}

export async function saveSnapshots(db, ledger) {
  if (!ledger.snaps.length) return;
  const now = new Date().toISOString();
  const stmt = db.prepare('INSERT OR REPLACE INTO snapshots (id, run_id, created_at, api, endpoint, source_json, body) VALUES (?,?,?,?,?,?,?)');
  await db.batch(ledger.snaps.map((s) => stmt.bind(s.id, String(ledger.runId), now, s.source.api, s.source.endpoint || s.source.method, JSON.stringify(s.source), JSON.stringify(s.json))));
}

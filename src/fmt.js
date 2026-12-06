export function usd(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return 'n/a';
  const a = Math.abs(n), s = n < 0 ? '-' : '';
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(1)}K`;
  if (a >= 1) return `${s}$${a.toFixed(2)}`;
  if (a === 0) return '$0';
  return `${s}$${a.toPrecision(3)}`;
}
export function pct(n, signed = true) {
  if (n === null || n === undefined || Number.isNaN(n)) return 'n/a';
  const v = Number(n);
  return `${signed && v > 0 ? '+' : ''}${v.toFixed(Math.abs(v) >= 100 ? 0 : 1)}%`;
}
export function num(n, d = 0) {
  if (n === null || n === undefined || Number.isNaN(n)) return 'n/a';
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: d });
}
export function hours(h) { return h >= 48 ? `${(h / 24).toFixed(1)} days` : `${h.toFixed(1)}h`; }
export const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');

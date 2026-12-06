// Solana Actions / Blinks: share a whale brief as a Blink; signing stamps the brief's
// sha256 on Solana with the Memo program, a public timestamp proving what the agent said and when.
const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58decode(s) {
  let n = 0n;
  for (const c of s) { const i = ALPHA.indexOf(c); if (i < 0) throw new Error('bad base58'); n = n * 58n + BigInt(i); }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c === '1') bytes.unshift(0); else break; }
  return Uint8Array.from(bytes);
}
const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
function cu16(n) { const out = []; while (true) { let b = n & 0x7f; n >>= 7; if (n) { out.push(b | 0x80); } else { out.push(b); return out; } } }

export function memoTx(payerB58, blockhashB58, memo) {
  const payer = b58decode(payerB58), prog = b58decode(MEMO), bh = b58decode(blockhashB58);
  if (payer.length !== 32 || bh.length !== 32) throw new Error('bad key');
  const data = new TextEncoder().encode(memo);
  const msg = [1, 0, 1, ...cu16(2), ...payer, ...prog, ...bh, ...cu16(1), 1, ...cu16(0), ...cu16(data.length), ...data];
  const tx = Uint8Array.from([...cu16(1), ...new Uint8Array(64), ...msg]);
  let s = ''; for (const b of tx) s += String.fromCharCode(b);
  return btoa(s);
}

export const ACTION_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids',
  'access-control-expose-headers': 'X-Action-Version, X-Blockchain-Ids',
  'x-action-version': '2.4',
  'x-blockchain-ids': 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  'content-type': 'application/json',
};

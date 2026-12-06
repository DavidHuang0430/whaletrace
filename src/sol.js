// Minimal Solana JSON-RPC client with free public endpoints and fallback.
// Free public endpoints. Some block shared cloud IPs or heavy methods, so we fall through the list.
const DEFAULT_RPCS = ['https://solana-rpc.publicnode.com', 'https://solana.publicnode.com', 'https://solana-mainnet.gateway.tatum.io', 'https://solana.api.pocket.network', 'https://api.mainnet-beta.solana.com'];
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const solscanTx = (sig) => `https://solscan.io/tx/${sig}`;
export const solscanAccount = (a) => `https://solscan.io/account/${a}`;
export const solscanToken = (a) => `https://solscan.io/token/${a}`;

export class SolanaRpc {
  constructor(env, log) {
    this.rpcs = env.SOLANA_RPC_URL ? [env.SOLANA_RPC_URL, ...DEFAULT_RPCS] : DEFAULT_RPCS;
    this.log = log;
    this.calls = 0;
  }
  async call(method, params) {
    let lastErr;
    for (const url of this.rpcs) {
      const t0 = Date.now();
      try {
        this.calls++;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'user-agent': 'whaletrace/0.1', accept: '*/*' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        const host = new URL(url).host;
        this.log.push({ api: 'solana-rpc', name: method, host: DEFAULT_RPCS.some((u) => u.includes(host)) ? host : 'custom', status: res.status, ms: Date.now() - t0 });
        if (!res.ok) { lastErr = new Error(`RPC ${method} ${res.status}`); continue; }
        const j = await res.json();
        if (j.error) { lastErr = new Error(`RPC ${method}: ${j.error.message}`); continue; }
        return { result: j.result, source: { api: 'solana-rpc', method, params: redactParams(params) } };
      } catch (e) { lastErr = e; }
    }
    throw lastErr;
  }
  getTransaction(sig) {
    return this.call('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
  }
  getMultipleAccounts(addrs) { return this.call('getMultipleAccounts', [addrs, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]); }
  getMint(mint) { return this.call('getAccountInfo', [mint, { encoding: 'jsonParsed' }]); }
  getTokenAccounts(owner, programId) { return this.call('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed' }]); }
  getBalance(a) { return this.call('getBalance', [a]); }
  getLatestBlockhash() { return this.call('getLatestBlockhash', [{ commitment: 'finalized' }]); }
}
function redactParams(p) { return JSON.parse(JSON.stringify(p)); }

// Check a CoinGecko-reported trade against the chain itself.
// Returns {ok, slot, blockTime, signerMatch, success, tokenDelta} where tokenDelta is the wallet's
// change in `mint` balance (UI units) computed from pre/post token balances.
export function verifyTrade(tx, wallet, mint) {
  if (!tx) return { ok: false, reason: 'not found' };
  const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey));
  const signers = tx.transaction.message.accountKeys.filter((k) => k.signer).map((k) => k.pubkey);
  const success = tx.meta && tx.meta.err === null;
  const sum = (arr) => (arr || []).filter((b) => b.owner === wallet && b.mint === mint)
    .reduce((s, b) => s + Number(b.uiTokenAmount.uiAmountString || 0), 0);
  const tokenDelta = sum(tx.meta?.postTokenBalances) - sum(tx.meta?.preTokenBalances);
  const signerMatch = signers.includes(wallet) || keys[0] === wallet;
  return { ok: success && (signerMatch || tokenDelta !== 0), success, signerMatch, slot: tx.slot, blockTime: tx.blockTime, tokenDelta, fee: tx.meta?.fee };
}

// CoinGecko API client.
// Tiers:
//   pro    -> https://pro-api.coingecko.com/api/v3        (x-cg-pro-api-key; Analyst key from the hackathon)
//   demo   -> https://api.coingecko.com/api/v3            (x-cg-demo-api-key)
//   public -> https://api.geckoterminal.com/api/v2        (CoinGecko's keyless onchain API, onchain paths only)
// Every call is recorded (endpoint, status, ms) so each agent run has an audit trail,
// and every response we use is kept as an evidence snapshot that figures link back to.

export const NETWORK = 'solana';

export function cgTier(env) {
  if (env.COINGECKO_API_KEY && (env.COINGECKO_PLAN || 'pro') === 'pro') return 'pro';
  if (env.COINGECKO_API_KEY && env.COINGECKO_PLAN === 'demo') return 'demo';
  return 'public';
}

const BASE = {
  pro: 'https://pro-api.coingecko.com/api/v3',
  demo: 'https://api.coingecko.com/api/v3',
  public: 'https://api.geckoterminal.com/api/v2',
};

// Endpoints only the paid (Analyst) plan serves.
export const PRO_ONLY = new Set(['token_trades', 'top_traders', 'top_holders', 'wallet_pnl', 'wallet_balances', 'insights']);

export class CoinGecko {
  constructor(env, log) {
    this.env = env;
    this.tier = cgTier(env);
    this.log = log; // array of call records
    this.calls = 0;
  }
  can(name) { return !PRO_ONLY.has(name) || this.tier === 'pro'; }

  // path is the onchain path WITHOUT the /onchain prefix, e.g. /networks/solana/trending_pools
  async onchain(name, path, params = {}) {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null)).toString();
    const prefix = this.tier === 'public' ? '' : '/onchain';
    const url = `${BASE[this.tier]}${prefix}${path}${qs ? '?' + qs : ''}`;
    return this._get(name, url, path, qs);
  }
  async rest(name, path, params = {}) {
    if (this.tier === 'public') throw new Error(`${name} needs a CoinGecko API key`);
    const qs = new URLSearchParams(params).toString();
    return this._get(name, `${BASE[this.tier]}${path}${qs ? '?' + qs : ''}`, path, qs);
  }
  async _get(name, url, path, qs) {
    const headers = { accept: 'application/json', 'user-agent': 'WhaleTrace/0.1 (+https://github.com/)' };
    if (this.tier === 'pro') headers['x-cg-pro-api-key'] = this.env.COINGECKO_API_KEY;
    if (this.tier === 'demo') headers['x-cg-demo-api-key'] = this.env.COINGECKO_API_KEY;
    // Keyless tier allows ~30 calls/min: pace calls so a cycle never trips it.
    const gap = this.tier === 'public' ? 2200 : this.tier === 'demo' ? 2100 : 150;
    const wait = (this.lastAt || 0) + gap - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const t0 = Date.now();
    let res, status = 0, err;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        res = await fetch(url, { headers, cf: { cacheTtl: 30 } });
        status = res.status;
        if (status !== 429) break;
      } catch (e) { err = String(e); }
      await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
    }
    this.lastAt = Date.now();
    this.calls++;
    // Public, key-free URL of the same data, for humans following a citation.
    const publicUrl = `${BASE.public}${path}${qs ? '?' + qs : ''}`;
    const rec = { api: 'coingecko', tier: this.tier, name, path, status, ms: Date.now() - t0 };
    this.log.push(rec);
    if (!res || !res.ok) throw new Error(`CoinGecko ${name} ${status || err}`);
    const json = await res.json();
    return { json, source: { api: 'coingecko', tier: this.tier, endpoint: name, path: `/onchain${path}`, query: qs, publicUrl: PRO_ONLY.has(name) ? null : publicUrl } };
  }

  trendingPools() { return this.onchain('trending_pools', `/networks/${NETWORK}/trending_pools`, { include: 'base_token', duration: '24h' }); }
  topVolumePools() { return this.onchain('top_pools', `/networks/${NETWORK}/pools`, { include: 'base_token', sort: 'h24_volume_usd_desc' }); }
  pool(addr) { return this.onchain('pool', `/networks/${NETWORK}/pools/${addr}`); }
  tokenPools(mint) { return this.onchain('token_pools', `/networks/${NETWORK}/tokens/${mint}/pools`, { sort: 'h24_volume_usd_liquidity_desc' }); }
  token(mint) { return this.onchain('token', `/networks/${NETWORK}/tokens/${mint}`, { include: 'top_pools' }); }
  tokenInfo(mint) { return this.onchain('token_info', `/networks/${NETWORK}/tokens/${mint}/info`); }
  poolTrades(pool, minUsd) { return this.onchain('pool_trades', `/networks/${NETWORK}/pools/${pool}/trades`, { trade_volume_in_usd_greater_than: minUsd }); }
  tokenTrades(mint, minUsd) { return this.onchain('token_trades', `/networks/${NETWORK}/tokens/${mint}/trades`, { trade_volume_in_usd_greater_than: minUsd, trading_period: '1d' }); }
  ohlcv(pool) { return this.onchain('pool_ohlcv', `/networks/${NETWORK}/pools/${pool}/ohlcv/hour`, { aggregate: 1, limit: 48, currency: 'usd' }); }
  topTraders(mint) { return this.onchain('top_traders', `/networks/${NETWORK}/tokens/${mint}/top_traders`, { traders: 10, include_address_label: true }); }
  topHolders(mint) { return this.onchain('top_holders', `/networks/${NETWORK}/tokens/${mint}/top_holders`, { holders: 10 }); }
  walletPnl(addr) { return this.onchain('wallet_pnl', `/wallets/${addr}/pnl`, { networks: NETWORK, per_page: 20 }); }
  walletBalances(addr) { return this.onchain('wallet_balances', `/wallets/${addr}/balances`, { networks: NETWORK, per_page: 100 }); }
  tokenPrices(mints) { return this.onchain('token_price', `/simple/networks/${NETWORK}/token_price/${mints.join(',')}`); }
}

CoinGecko.prototype.searchPools = function (q) { return this.onchain('search_pools', `/search/pools`, { query: q, network: NETWORK }); };

# 🐋 WhaleTrace: a Solana whale research agent whose every number has a source

**Live app:** https://whaletrace.whalerank.workers.dev · **Demo video:** _(link added at submission)_ · **Track:** CoinGecko × Superteam "Long Tail": AI Agents

WhaleTrace is an autonomous agent that answers one question for long-tail Solana tokens: **what are whales doing, and why?**
Every 10 minutes it chooses trending long-tail tokens from CoinGecko. It pulls every trade above the whale threshold (default $5,000) and **confirms the largest ones directly on Solana**. It reads mint and freeze authority from the mint account, checks how much SOL the buying whales hold right now, and then rewrites a brief.

**Every figure in every brief is a link.** Click any number to see which CoinGecko endpoint or Solana RPC method it came from, the JSON path, and the stored response. Optional AI narration is held to the same rule: the model may only refer to numbers through evidence placeholders. Any typed digit gets the draft rejected.

> Who is it for: a Solana trader or researcher who sees a long-tail token move and wants a 30-second, verifiable answer to "is smart money buying or dumping, and is the token even safe?" without opening five tabs.

## What it does
| Feature | What happens |
|---|---|
| **Autonomous brief** (every 10 min) | Discover (CoinGecko trending + top-volume Solana pools, majors/stables and pools under $10K liquidity skipped) → analyze 3 tokens per cycle → verify on Solana → score → rewrite the brief → raise alerts on its own |
| **Ask the agent** | Type a ticker or mint ("why did whales buy WIF?"). A full analysis runs live, with whale wallets, net flow, on-chain verification and agent steps |
| **Evidence drawer** | Click any number to see its source endpoint, query, JSON path and the stored API response, plus a keyless "re-run this call" link |
| **Wallet lens** | Connect Phantom, Solflare or Backpack (read-only) or paste an address. You get holdings (Solana RPC), USD value (CoinGecko onchain prices), live mint/freeze authority per holding (Solana RPC), and whether whales are accumulating or distributing what you hold |
| **Blink** | Each signal can be shared as a Solana Action/Blink. The unfurl shows the brief, and signing stamps the brief's sha256 on Solana with the Memo program, a public timestamp of what the agent said and when |
| **Alerts** | One-sided whale flow with a score of 60 or more creates an alert, available as an [RSS feed](https://whaletrace.whalerank.workers.dev/feed.xml), the `/api/alerts` JSON, and an optional webhook (Discord/Slack) |
| **Agent log** | Every run's plan, steps, and each API call (endpoint, status, ms) are public in the UI and at `/api/runs` |

## How the CoinGecko API is used
CoinGecko data drives every decision; nothing is hard-coded. The key is optional and set by env (`COINGECKO_API_KEY` + `COINGECKO_PLAN=demo|pro`). Supported tiers: **keyless** (CoinGecko's public onchain API at `api.geckoterminal.com/api/v2`, works from your own machine), **Demo**, and **Pro/Analyst** (`pro-api.coingecko.com/api/v3/onchain/...`, unlocks the extra endpoints marked ★).

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/trending_pools` | Discovery of candidate tokens, plus the "#N in trending" why-factor |
| `GET /onchain/networks/solana/pools?sort=h24_volume_usd_desc` | Discovery of high-activity long-tail tokens |
| `GET /onchain/search/pools` | Resolving a ticker typed by the user to a Solana mint |
| `GET /onchain/networks/solana/tokens/{mint}/pools` | Finding the token's main pools |
| `GET /onchain/networks/solana/pools/{pool}` | Price, 1h/6h/24h change, liquidity, volume, buy/sell counts, pool age, FDV or market cap |
| `GET /onchain/networks/solana/tokens/{mint}/info` | Holder count, top-10 holder share, GT score, developer holding, launchpad graduation, categories, honeypot flag |
| `GET /onchain/networks/solana/pools/{pool}/trades?trade_volume_in_usd_greater_than=` | The whale trades themselves; keyless mode merges the top 3 pools |
| ★ `GET /onchain/networks/solana/tokens/{mint}/trades` | Token-wide whale trades across all pools (Analyst) |
| ★ `GET /onchain/wallets/{address}/pnl` | Track record (realized PnL) of the biggest whales (Analyst) |
| `GET /onchain/simple/networks/solana/token_price/{mints}` | Valuing wallet holdings in the wallet lens |

The client (`src/cg.js`) logs every call into the run's audit trail and stores the trimmed response as an evidence snapshot. The API key never leaves the Worker and is never stored or shown.

## How Solana is used
- **On-chain verification of CoinGecko trades.** For the largest whale trades the agent calls `getTransaction` and checks that the transaction succeeded and that the whale signed it, or that the whale's token balance changed by the trade. Brief lines show "3/3 of the largest trades confirmed on Solana", each linked to the RPC evidence and Solscan.
- **Mint safety read from the chain.** `getAccountInfo` on the mint gives the live `mintAuthority` and `freezeAuthority`. These are checked independently of any third-party flag.
- **Whale wealth.** `getMultipleAccounts` gives the live SOL balances of the whale wallets ("net-buying whales hold 99.5 SOL right now").
- **Wallet connect plus RPC holdings.** The wallet lens reads SPL Token and Token-2022 accounts (`getTokenAccountsByOwner`), the SOL balance, and the mint authorities of each holding.
- **Solana Actions / Blinks.** `/actions.json` and `/api/actions/brief` let anyone share a signal as a Blink. Signing creates a Memo program transaction carrying the brief's hash, an immutable timestamp of the agent's call.

## Grounding: why you can trust the numbers
1. **Evidence ledger** (`src/evidence.js`). Each figure is `{value, display, label, snap, path, url}`. `snap` is the id of the stored API response, available at `GET /api/evidence/{id}`, and `path` is where the value sits in it, or the exact formula, e.g. `sum(trades[side='buy'].volume_in_usd)`.
2. **Templates never type numbers.** Brief text is built from `{figure}` placeholders that the UI resolves into links. A unit test enforces this.
3. **AI narration with an evidence checker** (`src/brief.js`). Optional: Cloudflare Workers AI, free tier, Llama 3.1 8B. The model gets the figures only as placeholders such as `{t1.whale_net}`. If its draft contains any digit, any spelled-out number, or an unknown placeholder, it is rejected and the template brief is shown, and the rejection reason is logged in the run.
4. **Deterministic scoring** (0–100) = whale-flow size vs liquidity × direction consistency (40) + breadth of wallets on that side (20) + share verified on-chain (10) + safety (30 minus risk flags). The breakdown appears on hover.
5. **Risk flags** come from data: live mint or freeze authority (on-chain), honeypot flag, top-10 holders above 50%, liquidity under $10K or $50K, volume over 50× liquidity (wash trading), pool under 24h old, low GT score, developer holding above 10%, unverified trades, and look-alike (homoglyph) tickers.

## Run it yourself (no API key needed)
Requirements: Node 20+, and a free Cloudflare account only if you want to deploy.
```bash
git clone https://github.com/DavidHuang0430/whaletrace && cd whaletrace
npm install
cp .env.example .dev.vars            # all optional; leave empty for keyless mode
echo "ADMIN_SECRET=dev" >> .dev.vars
npm run migrate:local                # local SQLite (D1) schema
npm run dev                          # http://localhost:8787
# in another terminal: run one agent cycle (about 1 minute on the keyless tier)
curl -X POST -H "authorization: Bearer dev" http://localhost:8787/api/run
npm test                             # unit tests (evidence checker, Blink tx, on-chain verification)
```
Open http://localhost:8787 to see the brief, ask about any ticker, or try the wallet lens.
Keyless CoinGecko works from a normal IP. Cloudflare's shared IPs are rate-limited, so the **hosted** cron needs a key (`SKIP_KEYLESS_CRON=1` makes it idle until one is set).

### Deploy to Cloudflare (free tier)
```bash
npx wrangler d1 create whaletrace           # put the id in wrangler.toml
npm run migrate:remote
npx wrangler secret put COINGECKO_API_KEY   # Analyst/Pro key (COINGECKO_PLAN=pro) or Demo key (COINGECKO_PLAN=demo)
npx wrangler secret put ADMIN_SECRET
npx wrangler deploy                         # Worker + static UI + cron every 10 min
```

## API
| Method | Path | |
|---|---|---|
| GET | `/api/brief` · `/api/briefs` | latest rolling brief · daily archive (sha256 per brief) |
| GET | `/api/signals` · `/api/signal/{mint}` | 24h signals, ranked |
| GET | `/api/analyze?q={ticker or mint}` | on-demand agent analysis |
| GET | `/api/evidence/{id}` | stored API response behind a figure |
| GET | `/api/wallet/{address}` | wallet lens |
| GET | `/api/runs` · `/api/alerts` · `/feed.xml` | agent log · alerts · RSS |
| GET/POST | `/actions.json` · `/api/actions/brief?mint=` | Solana Action / Blink |
| POST | `/api/run` | run one agent cycle (bearer `ADMIN_SECRET`) |

## Architecture
```
Cron (*/10) ──► runCycle ─► discover (CoinGecko trending + top pools)
                         ─► analyzeToken × 3 ─► CoinGecko: pools, pool, token info, whale trades (+★ token trades, wallet PnL)
                         │                  ─► Solana RPC: getTransaction (verify), getMultipleAccounts (SOL), getAccountInfo (mint)
                         │                  ─► evidence ledger → D1 snapshots
                         ─► score + why-factors + risk flags → signal → alert (RSS/webhook)
                         ─► brief (template + optional Workers AI narrative → evidence checker) → sha256 → D1
UI (static, same Worker) ─► brief · ask · wallet lens (wallet connect) · agent log · alerts · Blink share
```
Stack: Cloudflare Workers + D1 + Workers AI (all free tier), vanilla JS UI, zero runtime dependencies.

## Screenshots
| Live brief (AI summary + signal cards) | Evidence drawer (click any number) |
|---|---|
| ![brief](docs/screens/brief.png) | ![evidence](docs/screens/evidence.png) |

**Ask the agent:** whale wallets with live SOL balances, plus on-chain verification of the largest trades

![ask](docs/screens/ask.png)

**Wallet lens:** holdings, CoinGecko prices, live mint/freeze flags and whale direction per token

![wallet](docs/screens/wallet.png)

## What was built during the hackathon
WhaleTrace is a **new project**, written from scratch starting 6 Dec 2026 for this hackathon. The same team runs an earlier, unrelated site, WhaleRank (a pay-to-rank leaderboard on TRON and Base); no WhaleRank code is used here. Everything in this repo (agent, evidence ledger, Solana verification, wallet lens, Blink, UI) was built during the hackathon. See the git history.

## Attribution
Data provided by [CoinGecko](https://www.coingecko.com/en/api?utm_source=whaletrace&utm_medium=referral). On-chain data powered by [GeckoTerminal](https://www.geckoterminal.com?utm_source=whaletrace&utm_medium=referral). Chain data comes from Solana mainnet RPC. WhaleTrace is research, not financial advice, and is not affiliated with or endorsed by CoinGecko.

## License
MIT

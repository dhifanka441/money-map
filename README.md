# Money Map — Where is the money moving in Solana's long tail?

A one-page map of where the money is moving across Solana's long-tail tokens, built for the Superteam Long Tail Hackathon (Analytics track).

**One question, one answer:** the page groups the currently trending Solana pools into five categories — Tokenized stocks, Memecoins, New pools, Large caps, Other — and draws them as a treemap. Each block's size is its share of 24h volume; its colour is the typical pool's 24h move (green up, red down). Under the map: the biggest gainers and losers, a plain-language paragraph that says where the money went, and a "How it is made" panel that shows the sources and the counting rules.

## What it does

- **Hero** — total long-tail 24h volume, SOL and BTC prices with 24h change, and one plain-language sentence computed from the numbers ("Tokenized stocks is where the money is…").
- **The money map** — a slice-and-dice treemap of the five categories, with the top tokens named inside each block.
- **Top movers** — the five biggest gainers and five biggest losers among trending Solana pools with at least $100K of 24h volume, plus the wider market's top gainer and loser for context.
- **Where the money went** — a short paragraph computed from the numbers, not written by hand.
- **How it is made** — data sources, what is counted, the category rules, and the snapshot time.
- **Live feel** — a pulsing "updated X min ago" indicator and a "Fresh on the tape" line that rotates through the newest pools.

## Run it

Option 1: open the file directly

```text
open index.html
```

Option 2: serve it (recommended)

```bash
cd money-map
python3 -m http.server 8000
# then open http://localhost:8000/
```

No build step, no dependencies, no wallet connection, no login. The page renders from `data.json` first, then tries a background live refresh from the public CoinGecko API; if that fails it keeps showing the snapshot.

## Refresh the snapshot

```bash
python3 scripts/fetch-snapshot.py
```

This fetches fresh data through the CoinGecko Pro API (via the vault helper — see below) and rewrites `data.json`. Re-run it every 10 minutes (e.g. from a cron job) to keep the page fresh. The script exits non-zero and writes nothing if any fetch fails.

## How CoinGecko API is used

CoinGecko is the only data source, and it is core to the product — every number on the page comes from it:

| Endpoint | Used for |
|---|---|
| Onchain trending pools (Solana) | The map universe: the pools, their 24h volume, 24h change, age and FDV that feed the categories, the movers and the narrative |
| New pools (Solana) | The "Fresh on the tape" line: the newest pools and how many minutes ago they appeared |
| Coins by market cap (top 50) | Context for what counts as a large, established token |
| Top gainers & losers | The wider-market line under Top movers (global top gainer/loser) |
| Simple price (SOL, BTC) | The hero price cards |

### API key (optional for viewing, required for snapshots)

The page itself needs no key: it reads the committed `data.json` and its background refresh uses the public CoinGecko API without a key. Only `scripts/fetch-snapshot.py` needs a Pro key, and it never touches the key directly — it calls the vault helper:

```bash
python3 ~/workspace/custom-connectors/custom.coingecko/bin/coingecko.py <command>
```

Copy `.env.example` to `.env` and put your own key there if you run the fetch outside the vault helper. **Never commit a real key** — `.env` is not part of this repo and the placeholder in `.env.example` is empty on purpose.

### Caching and resilience

Snapshot-first by design. The public CoinGecko API rate-limits browsers, so the page never depends on a live call: `data.json` is the source of truth, the live refresh is a best-effort bonus, and a failed refresh is silent — the snapshot stays on screen with its fetch time shown.

### Data snapshot

`data.json` (committed) holds the fetched numbers: `fetchedAt`, SOL/BTC prices, the five categories with volume, share, median change and top tokens, the top gainers/losers, the newest pools, and the global movers.

## How Solana is used

Everything on the page is Solana data:

- The map universe is **Solana onchain pools** — the tokens people are actually trading on Solana DEXs right now (Raydium, PumpSwap, Orca, Meteora and others, as reported by CoinGecko).
- The categories are Solana-native distinctions: tokenized real-world shares trading as Solana tokens (BRK.Bx, NVDAx), memecoins, pools created in the last 24 hours, and large-cap Solana tokens.
- SOL's own price is a hero stat, so the long tail is always read against the chain's native asset.
- No wallet connection and no transactions: this is a read-only analytics page. It watches Solana; it does not move anything on it.

## Tech

Static HTML + CSS + vanilla JavaScript. No framework, no build step, no external fonts or scripts (the page works fully offline from the snapshot). The treemap is a small slice-and-dice layout computed in `app.js`. Tests are a Playwright smoke test: `node test/test-mm.js [--shots]`.

## Screenshots

![Money Map hero](screenshots/shot-1-hero.png)
![The money map treemap](screenshots/shot-2-treemap.png)
![Money Map full page](screenshots/shot-3-full.png)
![Money Map on mobile](screenshots/shot-4-mobile.png)

## Attribution

Data by [CoinGecko](https://www.coingecko.com/). Built for the Superteam Long Tail Hackathon (CoinGecko API × Superteam), Analytics track.

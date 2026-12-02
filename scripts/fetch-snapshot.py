#!/usr/bin/env python3
"""Fetch a Money Map snapshot from the CoinGecko Pro API and write data.json.

Reads ONLY through the vault helper:
    python3 ~/workspace/custom-connectors/custom.coingecko/bin/coingecko.py <command>
Never prints, records or embeds the API key value.

Universe: the top trending Solana pools returned by CoinGecko (onchain).
Categories (documented, deterministic, applied in this priority order):
  1. Tokenized stocks / RWA — either side of the pair is a tokenized-stock
     token: symbol ends in "x" whose core is a known stock ticker
     (BRK.Bx, NVDAx, AAPLx, TSLAx, ...).
  2. Large caps — base token fully-diluted valuation >= $100M.
  3. New pools — pool created less than 24h before the fetch.
  4. Memecoins — everything else.
  5. Other — base token is a stablecoin (USDC/USDT/USDS); empty when none
     is trending, and recorded as such rather than invented.

Category change is the MEDIAN 24h change of its pools. A volume-weighted
mean is not used: a single pool (e.g. Warren +3,525%) would dominate it
and misrepresent the category. The methodology is stated on the page.

Usage:
    python3 scripts/fetch-snapshot.py [--out data.json]
Exit non-zero on any fetch failure; writes nothing in that case.
"""

import json
import re
import statistics
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

HELPER = Path.home() / "workspace/custom-connectors/custom.coingecko/bin/coingecko.py"

STOCK_TICKERS = {
    "BRK.B", "NVDA", "AAPL", "TSLA", "MSFT", "PLTR", "MSTR", "SOFI",
    "BABA", "AMD", "AMZN", "GOOGL", "META", "NFLX", "COIN", "SPY",
    "QQQ", "JPM", "V", "MA", "XOM", "LLY", "AVGO", "COST", "ORCL",
    "CRM", "ABNB", "HOOD", "SI", "INTC", "DIS", "NKE",
}
STABLES = {"USDC", "USDT", "USDS", "DAI", "FDUSD", "PYUSD"}
LARGE_CAP_FDV_USD = 100_000_000
NEW_POOL_MAX_AGE_HOURS = 24
MIN_MOVER_VOLUME_USD = 100_000


def run_helper(*args):
    cmd = ["python3", str(HELPER), *args]
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if out.returncode != 0:
        raise RuntimeError(f"coingecko {' '.join(args)} failed: {out.stderr.strip()[:300]}")
    return json.loads(out.stdout)


def fnum(x):
    try:
        return float(x or 0)
    except (TypeError, ValueError):
        return 0.0


def is_stock_token(sym):
    s = (sym or "").strip()
    if not s.endswith("x"):
        return False
    core = s[:-1].rstrip(".")
    return core in STOCK_TICKERS or re.fullmatch(r"[A-Z]{1,5}(\.B)?", core) is not None


def pool_sides(name):
    return [s.strip() for s in (name or "").split("/")]


def pool_age_hours(created_at, now):
    if not created_at:
        return None
    try:
        dt = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    except ValueError:
        return None
    return (now - dt).total_seconds() / 3600


def classify(pool, now):
    attrs = pool["attributes"]
    name = attrs.get("name") or ""
    sides = pool_sides(name)
    if any(is_stock_token(s) for s in sides):
        return "rwa"
    if fnum(attrs.get("fdv_usd")) >= LARGE_CAP_FDV_USD:
        return "large"
    age = pool_age_hours(attrs.get("pool_created_at"), now)
    if age is not None and age < NEW_POOL_MAX_AGE_HOURS:
        return "new"
    if sides and sides[0].upper() in STABLES:
        return "other"
    return "meme"


CATEGORIES = [
    ("rwa", "Tokenized stocks", "RWA", "Shares of real companies, traded as Solana tokens."),
    ("meme", "Memecoins", "MEME", "Community coins with no claim on anything real."),
    ("new", "New pools", "NEW", "Pools created in the last 24 hours that are already trending."),
    ("large", "Large caps", "LARGE", "Tokens with a fully-diluted valuation above $100M."),
    ("other", "Other", "OTHER", "Stablecoin pairs and anything unclassified."),
]


def summarize_pool(pool):
    a = pool["attributes"]
    vol = fnum((a.get("volume_usd") or {}).get("h24"))
    chg = (a.get("price_change_percentage") or {}).get("h24")
    return {
        "name": a.get("name") or "",
        "base": pool_sides(a.get("name") or "")[0] if pool_sides(a.get("name") or "") else "",
        "volume24h": round(vol, 2),
        "change24h": (round(float(chg), 2) if chg is not None else None),
        "reserveUsd": round(fnum(a.get("reserve_in_usd")), 2),
        "ageHours": (round(pool_age_hours(a.get("pool_created_at"), datetime.now(timezone.utc)), 1)
                     if a.get("pool_created_at") else None),
    }


def main():
    out_path = Path(sys.argv[sys.argv.index("--out") + 1]) if "--out" in sys.argv else Path(__file__).resolve().parent.parent / "data.json"
    now = datetime.now(timezone.utc)

    trending = run_helper("trending-pools", "--network", "solana", "--limit", "50")["data"]
    new_pools = run_helper("new-pools", "--network", "solana", "--limit", "20")["data"]
    markets = run_helper("coins-markets", "--vs", "usd", "--per-page", "50")
    movers = run_helper("top-gainers-losers", "--vs", "usd")
    prices = run_helper("simple-price", "--ids", "solana,bitcoin", "--vs", "usd")

    pools = [summarize_pool(p) for p in trending]
    # classify from the raw pool records (need fdv + created_at)
    buckets = {cid: [] for cid, _, _, _ in CATEGORIES}
    for raw, s in zip(trending, pools):
        buckets[classify(raw, now)].append(s)

    total_vol = sum(p["volume24h"] for p in pools)
    categories = []
    for cid, label, short, desc in CATEGORIES:
        members = sorted(buckets[cid], key=lambda p: p["volume24h"], reverse=True)
        vol = sum(p["volume24h"] for p in members)
        changes = [p["change24h"] for p in members if p["change24h"] is not None]
        categories.append({
            "id": cid,
            "label": label,
            "short": short,
            "description": desc,
            "pools": len(members),
            "volume24h": round(vol, 2),
            "share": round(vol / total_vol, 4) if total_vol else 0,
            "medianChange24h": (round(statistics.median(changes), 2) if changes else None),
            "top": members[:3],
        })
    categories.sort(key=lambda c: c["volume24h"], reverse=True)

    tradable = [p for p in pools if p["volume24h"] >= MIN_MOVER_VOLUME_USD]
    gainers = sorted([p for p in tradable if p["change24h"] is not None],
                     key=lambda p: p["change24h"], reverse=True)[:5]
    losers = sorted([p for p in tradable if p["change24h"] is not None],
                    key=lambda p: p["change24h"])[:5]

    fresh = []
    for raw in new_pools:
        a = raw["attributes"]
        age = pool_age_hours(a.get("pool_created_at"), now)
        fresh.append({
            "name": a.get("name") or "",
            "volume24h": round(fnum((a.get("volume_usd") or {}).get("h24")), 2),
            "ageMinutes": (round(age * 60) if age is not None else None),
        })
    fresh.sort(key=lambda p: (p["ageMinutes"] is None, p["ageMinutes"]))

    sol = prices.get("solana", {})
    btc = prices.get("bitcoin", {})
    g = movers.get("top_gainers") or []
    l = movers.get("top_losers") or []

    snapshot = {
        "fetchedAt": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "CoinGecko Pro API: onchain trending pools (Solana), new pools, coins-markets, top gainers/losers, simple price",
        "sol": {"price": fnum(sol.get("usd")), "change24h": (round(float(sol["usd_24h_change"]), 2) if sol.get("usd_24h_change") is not None else None)},
        "btc": {"price": fnum(btc.get("usd")), "change24h": (round(float(btc["usd_24h_change"]), 2) if btc.get("usd_24h_change") is not None else None)},
        "universe": {
            "pools": len(pools),
            "totalVolume24h": round(total_vol, 2),
            "note": "Top trending Solana pools returned by CoinGecko at fetch time.",
        },
        "categories": categories,
        "topGainers": gainers,
        "topLosers": losers,
        "newPools": {
            "count": len(fresh),
            "volume24h": round(sum(p["volume24h"] for p in fresh), 2),
            "latest": fresh[:6],
        },
        "globalMovers": {
            "topGainer": ({ "name": g[0]["name"], "symbol": g[0]["symbol"],
                            "change24h": round(float(g[0]["usd_24h_change"]), 2),
                            "volume24h": round(fnum(g[0].get("usd_24h_vol")), 2) } if g else None),
            "topLoser": ({ "name": l[0]["name"], "symbol": l[0]["symbol"],
                           "change24h": round(float(l[0]["usd_24h_change"]), 2),
                           "volume24h": round(fnum(l[0].get("usd_24h_vol")), 2) } if l else None),
        },
    }

    out_path.write_text(json.dumps(snapshot, indent=2) + "\n")
    print(f"Wrote {out_path} ({len(pools)} pools, total 24h volume ${total_vol:,.0f})")


if __name__ == "__main__":
    main()

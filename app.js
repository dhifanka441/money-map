/* Money Map — renders data.json, then tries a background live refresh.
   Snapshot-first: if the live fetch fails, the snapshot stays on screen.
   No API key is used or stored anywhere in this file. */

"use strict";

const DATA_URL = "data.json";
const LIVE_TRENDING = "https://api.coingecko.com/api/v3/onchain/networks/solana/trending_pools";
const LIVE_PRICES = "https://api.coingecko.com/api/v3/simple/price?ids=solana,bitcoin&vs_currencies=usd&include_24hr_change=true";
const LIVE_TIMEOUT_MS = 8000;
const MIN_MOVER_VOLUME_USD = 100000;

const STOCK_TICKERS = new Set([
  "BRK.B", "NVDA", "AAPL", "TSLA", "MSFT", "PLTR", "MSTR", "SOFI",
  "BABA", "AMD", "AMZN", "GOOGL", "META", "NFLX", "COIN", "SPY",
  "QQQ", "JPM", "V", "MA", "XOM", "LLY", "AVGO", "COST", "ORCL",
  "CRM", "ABNB", "HOOD", "SI", "INTC", "DIS", "NKE",
]);
const STABLES = new Set(["USDC", "USDT", "USDS", "DAI", "FDUSD", "PYUSD"]);
const LARGE_CAP_FDV_USD = 100000000;
const NEW_POOL_MAX_AGE_HOURS = 24;

let data = null;          // snapshot or live-refreshed data
let fetchedAt = null;     // Date of the data currently shown
let tapeTimer = null;

/* ---------------- formatting ---------------- */

function fmtMoney(v) {
  if (v == null || isNaN(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
  if (abs >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
  if (abs >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
  return "$" + v.toFixed(0);
}

function fmtMoneyFull(v) {
  if (v == null || isNaN(v)) return "—";
  return "$" + Math.round(v).toLocaleString("en-US");
}

function fmtPct(v, digits) {
  if (v == null || isNaN(v)) return "—";
  const sign = v > 0 ? "+" : "";
  return sign + v.toFixed(digits == null ? 1 : digits) + "%";
}

function fmtPrice(v) {
  if (v == null || isNaN(v)) return "—";
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtAgo(date) {
  const mins = Math.max(0, Math.round((Date.now() - date.getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins === 1) return "1 min ago";
  if (mins < 60) return mins + " min ago";
  const h = Math.floor(mins / 60);
  return h + (h === 1 ? " hr ago" : " hrs ago");
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

/* ---------------- classification (same rules as scripts/fetch-snapshot.py) ---------------- */

function isStockToken(sym) {
  const s = (sym || "").trim();
  if (!s.endsWith("x")) return false;
  const core = s.slice(0, -1).replace(/\.$/, "");
  return STOCK_TICKERS.has(core) || /^[A-Z]{1,5}(\.B)?$/.test(core);
}

function classifyPool(attrs, now) {
  const sides = (attrs.name || "").split("/").map((x) => x.trim());
  if (sides.some(isStockToken)) return "rwa";
  if (Number(attrs.fdv_usd || 0) >= LARGE_CAP_FDV_USD) return "large";
  if (attrs.pool_created_at) {
    const ageH = (now - new Date(attrs.pool_created_at).getTime()) / 3600000;
    if (ageH < NEW_POOL_MAX_AGE_HOURS) return "new";
  }
  if (sides[0] && STABLES.has(sides[0].toUpperCase())) return "other";
  return "meme";
}

function median(values) {
  if (!values.length) return null;
  const s = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/* ---------------- rendering ---------------- */

function render() {
  if (!data) return;
  const d = data;

  document.getElementById("statVolume").textContent = fmtMoney(d.universe.totalVolume24h);
  document.getElementById("statPools").textContent =
    d.universe.pools + " trending pools \u00b7 24h";
  document.getElementById("statSol").textContent = fmtPrice(d.sol.price);
  document.getElementById("statSolChg").innerHTML =
    '<span class="' + (d.sol.change24h >= 0 ? "pos" : "neg") + '">' +
    fmtPct(d.sol.change24h) + " &middot; 24h</span>";
  document.getElementById("statBtc").textContent = fmtPrice(d.btc.price);
  document.getElementById("statBtcChg").innerHTML =
    '<span class="' + (d.btc.change24h >= 0 ? "pos" : "neg") + '">' +
    fmtPct(d.btc.change24h) + " &middot; 24h</span>";

  renderTakeaway();
  renderTreemap();
  renderKey();
  renderMovers();
  renderStory();

  document.getElementById("countedText").innerHTML =
    "<b>" + d.universe.pools + " trending Solana pools</b>, " +
    fmtMoney(d.universe.totalVolume24h) + " of 24h volume, plus the " +
    d.newPools.count + " newest pools (" + fmtMoney(d.newPools.volume24h) +
    " of volume &mdash; most are minutes old and barely traded). Movers only count " +
    "pools with at least " + fmtMoney(MIN_MOVER_VOLUME_USD) + " of 24h volume.";
  document.getElementById("freshText").innerHTML =
    "Snapshot from <b>" + esc(d.fetchedAt.replace("T", " ").replace("Z", " UTC")) +
    "</b>. This page also tries a background live refresh from the public CoinGecko " +
    "API; if that fails it keeps showing this snapshot.";

  startTape();
  updateAgo();
}

function renderTakeaway() {
  const d = data;
  const top = d.categories[0];
  const el = document.getElementById("takeaway");
  if (!top || top.volume24h <= 0) { el.textContent = "No volume data in this snapshot."; return; }
  const dir = top.medianChange24h == null ? "flat"
    : top.medianChange24h >= 0 ? "up" : "down";
  const chg = top.medianChange24h == null ? "no clear direction"
    : "the typical pool there is " + dir + " " + fmtPct(Math.abs(top.medianChange24h));
  el.innerHTML =
    "<b>" + esc(top.label) + "</b> is where the money is: <b>" + fmtMoney(top.volume24h) +
    "</b> of " + fmtMoney(d.universe.totalVolume24h) + " (" +
    Math.round(top.share * 100) + "%), and " + esc(chg) + ".";
}

/* Slice-and-dice treemap: largest category takes a proportional slice,
   then the remainder is split the other way, alternating. */
function renderTreemap() {
  const box = document.getElementById("treemap");
  box.innerHTML = "";
  const cats = data.categories.filter((c) => c.volume24h > 0);
  if (!cats.length) { box.textContent = "No volume data in this snapshot."; return; }

  const W = box.clientWidth || 1000;
  const H = box.clientHeight || 420;

  function place(cat, x, y, w, h) {
    const div = document.createElement("div");
    div.className = "tm-block";
    div.style.left = x + "px";
    div.style.top = y + "px";
    div.style.width = Math.max(0, w - 2) + "px";
    div.style.height = Math.max(0, h - 2) + "px";
    div.style.background = blockColor(cat.medianChange24h);
    div.setAttribute("role", "listitem");
    div.setAttribute("aria-label", cat.label + ": " + fmtMoney(cat.volume24h) +
      " of 24h volume, median change " + fmtPct(cat.medianChange24h));
    /* Content adapts to block size so small blocks never clip text. */
    let html = '<div class="tm-label">' + esc(cat.label) + '</div>' +
      '<div class="tm-share">' + Math.round(cat.share * 100) + '%</div>';
    if (h >= 110) {
      html += '<div class="tm-vol">' + fmtMoney(cat.volume24h) + ' &middot; ' + cat.pools + ' pools</div>' +
        '<div class="tm-chg ' + (cat.medianChange24h >= 0 ? "pos" : "neg") + '">' +
        "typical pool " + fmtPct(cat.medianChange24h) + '</div>';
    } else if (h >= 78) {
      html += '<div class="tm-vol">' + fmtMoney(cat.volume24h) + '</div>';
    }
    if (w > 240 && h > 150 && cat.top.length) {
      html += '<div class="tm-tokens">' + cat.top.map((t) =>
        '<span><span class="t-name">' + esc(t.name) + '</span> &middot; ' +
        '<span class="t-chg">' + fmtPct(t.change24h) + '</span></span>').join("") + "</div>";
    }
    div.innerHTML = html;
    box.appendChild(div);
  }

  function layout(items, x, y, w, h, horizontal) {
    if (!items.length) return;
    if (items.length === 1) { place(items[0], x, y, w, h); return; }
    const total = items.reduce((s, c) => s + c.volume24h, 0);
    const first = items[0];
    const share = first.volume24h / total;
    if (horizontal) {
      const w1 = w * share;
      place(first, x, y, w1, h);
      layout(items.slice(1), x + w1, y, w - w1, h, false);
    } else {
      const h1 = h * share;
      place(first, x, y, w, h1);
      layout(items.slice(1), x, y + h1, w, h - h1, true);
    }
  }

  layout(cats, 0, 0, W, H, W >= H);
}

function blockColor(medianChange) {
  if (medianChange == null) return "#1e1712";
  const strength = Math.min(1, Math.abs(medianChange) / 150);
  const alpha = (0.10 + 0.50 * strength).toFixed(2);
  if (medianChange > 0.5) return "rgba(94, 207, 142, " + alpha + ")";
  if (medianChange < -0.5) return "rgba(224, 101, 90, " + alpha + ")";
  return "#1e1712";
}

function renderKey() {
  const ul = document.getElementById("key");
  ul.innerHTML = data.categories.map((c) => {
    if (c.volume24h <= 0) {
      return "<li><b>" + esc(c.label) + '</b><span class="k-empty">No pools trending today</span><br>' +
        esc(c.description) + "</li>";
    }
    return "<li><b>" + esc(c.label) + '</b><span class="k-vol">' + fmtMoney(c.volume24h) +
      " &middot; " + Math.round(c.share * 100) + "%</span><br>" + esc(c.description) + "</li>";
  }).join("");
}

function moverRow(p) {
  const cls = p.change24h >= 0 ? "pos" : "neg";
  return "<li><span class=\"m-name\">" + esc(p.name) + "</span>" +
    '<span class="m-vol">' + fmtMoney(p.volume24h) + "</span>" +
    '<span class="m-chg ' + cls + '">' + fmtPct(p.change24h) + "</span></li>";
}

function renderMovers() {
  document.getElementById("gainers").innerHTML =
    data.topGainers.map(moverRow).join("") || "<li>No gainers in this snapshot.</li>";
  document.getElementById("losers").innerHTML =
    data.topLosers.map(moverRow).join("") || "<li>No losers in this snapshot.</li>";
  const g = data.globalMovers && data.globalMovers.topGainer;
  const l = data.globalMovers && data.globalMovers.topLoser;
  document.getElementById("globalMovers").textContent =
    (g ? "Wider market: " + g.name + " (" + g.symbol + ") leads the globe at " +
      fmtPct(g.change24h) + " on " + fmtMoney(g.volume24h) + " of volume. " : "") +
    (l ? l.name + " (" + l.symbol + ") trails it at " + fmtPct(l.change24h) + "." : "");
}

function renderStory() {
  const d = data;
  const byId = {};
  d.categories.forEach((c) => { byId[c.id] = c; });
  const parts = [];

  const top = d.categories[0];
  if (top && top.volume24h > 0) {
    const lead = top.top[0];
    let s = "<b>" + esc(top.label) + "</b> took the biggest slice &mdash; <b>" +
      fmtMoney(top.volume24h) + "</b> of " + fmtMoney(d.universe.totalVolume24h) +
      " (" + Math.round(top.share * 100) + "%)";
    if (lead) {
      s += ", led by " + esc(lead.name) + " at " + fmtMoney(lead.volume24h) +
        (lead.change24h != null ? " (" + fmtPct(lead.change24h) + ")" : "");
    }
    parts.push(s + ".");
  }

  const fresh = byId.new;
  if (fresh && fresh.volume24h > 0 && fresh.top.length >= 2) {
    const hot = fresh.top.filter((t) => t.change24h != null && t.change24h > 0)
      .sort((a, b) => b.change24h - a.change24h).slice(0, 2);
    if (hot.length >= 2) {
      parts.push("The hottest corner was <b>new pools</b>: " + esc(hot[0].name) + " " +
        fmtPct(hot[0].change24h) + " and " + esc(hot[1].name) + " " + fmtPct(hot[1].change24h) +
        " on a combined " + fmtMoney(hot[0].volume24h + hot[1].volume24h) + " of volume.");
    }
  }

  if (d.topLosers.length >= 2) {
    const l0 = d.topLosers[0], l1 = d.topLosers[1];
    parts.push("The coldest corner was <b>" + esc(l0.name) + "</b> at " +
      fmtPct(l0.change24h) + ", with " + esc(l1.name) + " close behind at " +
      fmtPct(l1.change24h) + ".");
  }

  parts.push("Solana itself was " + fmtPct(d.sol.change24h) + " at " + fmtPrice(d.sol.price) +
    " while Bitcoin was " + fmtPct(d.btc.change24h) +
    " &mdash; the long tail moved on its own stories today, not on the majors.");

  document.getElementById("storyText").innerHTML = parts.join(" ");
}

/* ---------------- live-feel: tape + updated-ago ---------------- */

function startTape() {
  const el = document.getElementById("tape");
  const latest = (data.newPools && data.newPools.latest) || [];
  if (!latest.length) { el.textContent = ""; return; }
  let i = 0;
  function tick() {
    const p = latest[i % latest.length];
    const age = p.ageMinutes == null ? "just now"
      : p.ageMinutes < 1 ? "just now"
      : p.ageMinutes < 60 ? p.ageMinutes + " min ago"
      : Math.floor(p.ageMinutes / 60) + " hr ago";
    el.innerHTML = '<span class="tape-dot"></span>Fresh on the tape: <b>' +
      esc(p.name) + "</b> appeared " + esc(age) +
      (p.volume24h > 0 ? " &middot; " + fmtMoney(p.volume24h) + " traded since" : "") +
      " &middot; " + latest.length + " new pools in the last minutes";
    i++;
  }
  tick();
  if (tapeTimer) clearInterval(tapeTimer);
  tapeTimer = setInterval(tick, 6000);
}

function updateAgo() {
  const el = document.getElementById("updatedAgo");
  if (!fetchedAt) { el.textContent = "loading…"; return; }
  el.textContent = "updated " + fmtAgo(fetchedAt);
}

/* ---------------- live refresh (public API, snapshot stays on failure) ---------------- */

async function fetchWithTimeout(url, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

async function tryLiveRefresh() {
  try {
    const [trending, prices] = await Promise.all([
      fetchWithTimeout(LIVE_TRENDING, LIVE_TIMEOUT_MS),
      fetchWithTimeout(LIVE_PRICES, LIVE_TIMEOUT_MS),
    ]);
    const raw = (trending && trending.data) || [];
    if (!raw.length) return;
    const now = new Date();
    const pools = raw.map((p) => {
      const a = p.attributes || {};
      const vol = Number(((a.volume_usd || {}).h24) || 0);
      const chg = (a.price_change_percentage || {}).h24;
      return {
        name: a.name || "",
        base: (a.name || "").split("/")[0].trim(),
        volume24h: vol,
        change24h: chg == null ? null : Number(chg),
        reserveUsd: Number(a.reserve_in_usd || 0),
        ageHours: a.pool_created_at
          ? (now - new Date(a.pool_created_at).getTime()) / 3600000 : null,
        _cat: classifyPool(a, now),
      };
    });
    const total = pools.reduce((s, p) => s + p.volume24h, 0);
    const defs = [
      ["rwa", "Tokenized stocks", "RWA", "Shares of real companies, traded as Solana tokens."],
      ["meme", "Memecoins", "MEME", "Community coins with no claim on anything real."],
      ["new", "New pools", "NEW", "Pools created in the last 24 hours that are already trending."],
      ["large", "Large caps", "LARGE", "Tokens with a fully-diluted valuation above $100M."],
      ["other", "Other", "OTHER", "Stablecoin pairs and anything unclassified."],
    ];
    const categories = defs.map(([id, label, short, description]) => {
      const members = pools.filter((p) => p._cat === id)
        .sort((a, b) => b.volume24h - a.volume24h);
      const vol = members.reduce((s, p) => s + p.volume24h, 0);
      const changes = members.map((p) => p.change24h).filter((v) => v != null);
      return {
        id, label, short, description,
        pools: members.length,
        volume24h: vol,
        share: total ? vol / total : 0,
        medianChange24h: median(changes),
        top: members.slice(0, 3).map((p) => ({
          name: p.name, base: p.base, volume24h: p.volume24h,
          change24h: p.change24h, reserveUsd: p.reserveUsd, ageHours: p.ageHours,
        })),
      };
    }).sort((a, b) => b.volume24h - a.volume24h);
    const tradable = pools.filter((p) => p.volume24h >= MIN_MOVER_VOLUME_USD && p.change24h != null);
    const gainers = tradable.slice().sort((a, b) => b.change24h - a.change24h).slice(0, 5);
    const losers = tradable.slice().sort((a, b) => a.change24h - b.change24h).slice(0, 5);
    const sol = (prices && prices.solana) || {};
    const btc = (prices && prices.bitcoin) || {};

    data = {
      fetchedAt: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
      source: data.source,
      sol: { price: Number(sol.usd || 0), change24h: sol.usd_24h_change == null ? null : Number(sol.usd_24h_change) },
      btc: { price: Number(btc.usd || 0), change24h: btc.usd_24h_change == null ? null : Number(btc.usd_24h_change) },
      universe: { pools: pools.length, totalVolume24h: total, note: data.universe.note },
      categories,
      topGainers: gainers,
      topLosers: losers,
      newPools: data.newPools,
      globalMovers: data.globalMovers,
    };
    fetchedAt = now;
    render();
  } catch (err) {
    /* Live refresh failed: keep the snapshot. Deliberately silent. */
  }
}

/* ---------------- boot ---------------- */

async function boot() {
  try {
    const res = await fetch(DATA_URL, { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    data = await res.json();
    fetchedAt = new Date(data.fetchedAt);
    render();
    setInterval(updateAgo, 30000);
    window.addEventListener("resize", () => renderTreemap());
    // Background live refresh; never blocks the snapshot render.
    setTimeout(tryLiveRefresh, 1500);
  } catch (err) {
    document.getElementById("takeaway").textContent =
      "Could not load the snapshot (data.json). Please try again in a few minutes.";
    document.getElementById("storyText").textContent =
      "The snapshot could not be loaded. No numbers are shown rather than invented ones.";
  }
}

document.addEventListener("DOMContentLoaded", boot);

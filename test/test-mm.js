#!/usr/bin/env node
/* Money Map smoke test.
   Serves the workdir over local HTTP, loads the page in headless Chromium,
   and checks that it renders from data.json with no JS errors.

   Usage:
     node test/test-mm.js [--shots]     # --shots also writes screenshots/
   Exit 0 on pass, 1 on fail.
*/
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("/home/hatch/.npm/_npx/f0a362733743bae2/node_modules/playwright");

const ROOT = path.resolve(__dirname, "..");
const PORT = 8125;
const SHOTS = process.argv.includes("--shots");

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split("?")[0]);
  const file = path.join(ROOT, urlPath === "/" ? "index.html" : urlPath);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end("not found"); return;
  }
  res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || "" });
  console.log((ok ? "PASS" : "FAIL") + "  " + name + (detail ? "  (" + detail + ")" : ""));
}

(async () => {
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const consoleErrors = [];
  const pageErrors = [];
  let failedRequests = 0;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("requestfailed", (req) => {
    // The background live refresh hits the public CoinGecko API, which the
    // sandbox cannot reach. That failure is expected here and by design.
    if (!req.url().includes("coingecko.com")) failedRequests++;
  });

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle", timeout: 30000 });
  await page.waitForTimeout(4500); // let the snapshot render + live refresh attempt finish

  const state = await page.evaluate(() => ({
    title: document.title,
    volume: document.getElementById("statVolume").textContent,
    pools: document.getElementById("statPools").textContent,
    sol: document.getElementById("statSol").textContent,
    btc: document.getElementById("statBtc").textContent,
    takeaway: document.getElementById("takeaway").textContent,
    blocks: [...document.querySelectorAll(".tm-block")].map((b) => b.textContent.slice(0, 60)),
    keyItems: document.querySelectorAll("#key li").length,
    gainers: document.querySelectorAll("#gainers li").length,
    losers: document.querySelectorAll("#losers li").length,
    story: document.getElementById("storyText").textContent,
    tape: document.getElementById("tape").textContent,
    updatedAgo: document.getElementById("updatedAgo").textContent,
    counted: document.getElementById("countedText").textContent,
    fresh: document.getElementById("freshText").textContent,
  }));

  check("page title mentions Money Map", state.title.includes("Money Map"), state.title);
  check("hero volume renders from snapshot", /^\$\d+\.\d+M$/.test(state.volume), state.volume);
  check("hero pools count renders", state.pools.includes("20 trending pools"), state.pools);
  check("SOL price renders", state.sol.startsWith("$"), state.sol);
  check("BTC price renders", state.btc.startsWith("$"), state.btc);
  check("takeaway names the top category", state.takeaway.includes("Tokenized stocks"), state.takeaway.slice(0, 80));
  check("treemap has 4 blocks (non-empty categories)", state.blocks.length === 4, state.blocks.length + " blocks");
  check("treemap first block is Tokenized stocks", state.blocks[0].includes("Tokenized stocks"), state.blocks[0].slice(0, 40));
  check("key lists all 5 categories", state.keyItems === 5, state.keyItems + " items");
  check("5 gainers rendered", state.gainers === 5, state.gainers + " rows");
  check("5 losers rendered", state.losers === 5, state.losers + " rows");
  check("story paragraph is data-driven", state.story.includes("Tokenized stocks") && state.story.length > 200, state.story.length + " chars");
  check("tape shows a fresh pool", state.tape.includes("Fresh on the tape"), state.tape.slice(0, 70));
  check("updated-ago label renders", /ago|just now/.test(state.updatedAgo), state.updatedAgo);
  check("how-it-is-made text renders", state.counted.includes("trending Solana pools") && state.fresh.includes("Snapshot from"), "ok");
  check("zero page JS errors", pageErrors.length === 0, pageErrors.join(" | "));
  const realConsoleErrors = consoleErrors.filter((m) => !/Failed to load resource|ERR_INTERNET|ERR_NAME_NOT_RESOLVED|coingecko\.com/i.test(m));
  check("zero console errors (excluding expected offline live-refresh fetch)", realConsoleErrors.length === 0, realConsoleErrors.join(" | "));
  check("no failed local requests", failedRequests === 0, failedRequests + " failed");

  if (SHOTS) {
    const dir = path.join(ROOT, "screenshots");
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, "shot-1-hero.png"), fullPage: false });
    await page.locator("#treemap").screenshot({ path: path.join(dir, "shot-2-treemap.png") });
    // Tall viewport instead of fullPage stitching: the sticky topbar would
    // otherwise be painted mid-page in the stitched image.
    const tall = await browser.newPage({ viewport: { width: 1280, height: 2600 } });
    await tall.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle", timeout: 30000 });
    await tall.waitForTimeout(2500);
    await tall.screenshot({ path: path.join(dir, "shot-3-full.png"), fullPage: false });
    await tall.close();
    const mob = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mob.on("pageerror", (e) => pageErrors.push("mobile: " + String(e)));
    await mob.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "networkidle", timeout: 30000 });
    await mob.waitForTimeout(2500);
    await mob.screenshot({ path: path.join(dir, "shot-4-mobile.png"), fullPage: true });
    await mob.close();
    console.log("screenshots written to screenshots/");
  }

  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error("TEST CRASH:", e);
  server.close();
  process.exit(1);
});

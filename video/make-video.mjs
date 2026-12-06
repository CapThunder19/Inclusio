// Renders the demo video from a real run's event log.
//
//   node video/make-video.mjs [events.jsonl]     (Windows: needs Chrome and ffmpeg)
//
// Walks a storyboard over the recorded events, renders each step in
// video/scene.html with headless Chrome, screenshots a real transaction on
// the Tachi explorer, and encodes everything to video/out/inclusio-demo.mp4.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const out = path.join(here, "out");
const frames = path.join(out, "frames");
rmSync(frames, { recursive: true, force: true });
mkdirSync(frames, { recursive: true });

const eventsFile = process.argv[2] ?? path.join(root, "runs", "video-events.jsonl");
const events = readFileSync(eventsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const dep = JSON.parse(readFileSync(path.join(root, "deployments", "tachi.json"), "utf8"));
const REPO = "github.com/CapThunder19/Inclusio";

// Feed rows worth showing (routine header relays and repeated "leaving" lines are counted, not shown).
let seenLeaving = false;
const visible = (e) => {
  if (e.agent === "relayer" && e.kind === "headers") return false;
  if (e.kind === "decision" && /^leaving /.test(e.message)) {
    if (seenLeaving) return false;
    seenLeaving = true;
  }
  return !["start", "setup"].includes(e.kind);
};

function statsUpTo(i) {
  const s = { tx: 0, rej: 0, x402: 0, blocks: 0, paid: 0, model: 0 };
  for (const e of events.slice(0, i + 1)) {
    if (e.tx) { s.tx++; if (e.tx.status === 0) s.rej++; }
    if (e.kind === "x402") s.x402++;
    if (e.kind === "block") s.blocks++;
    if (e.kind === "claim" && e.agent === "miner" && e.tx?.status === 1) s.paid++;
    if (e.data?.decidedBy === "model") s.model++;
  }
  return s;
}

// Storyboard: each beat matches the next event after the previous beat.
const beats = [
  { step: "The market", match: (e) => e.kind === "fees", caption: "Live Bitcoin mainnet fees set the price of blockspace", secs: 6 },
  { step: "The problem", match: (e) => e.agent === "buyer" && e.kind === "tx", caption: "A time-critical transaction underpays the market", sub: "An exit, a channel close, a repayment: it must confirm before a deadline block.", secs: 7 },
  { step: "The problem", match: (e) => e.agent === "miner" && /^leaving /.test(e.message), caption: "The miner agent leaves it out of its block", sub: "Below the clearing fee and nobody paying extra: it stays stuck.", secs: 6 },
  { step: "Discover", match: (e) => e.kind === "discover", caption: "The buyer agent finds an underwriter in the on-chain agent registry", sub: "ERC-8004-style identity and capability, with reputation from Bitcoin proofs.", secs: 6 },
  { step: "Price", match: (e) => e.kind === "quote", caption: "The underwriter agent prices the risk", sub: "Premium funds a miner bounty it will post if the deadline gets close.", secs: 7 },
  { step: "Pay · x402", match: (e) => e.agent === "buyer" && e.kind === "x402", caption: "The buyer pays for the signed quote over x402", sub: "HTTP 402 → 25 tSATS paid on Tachi → quote delivered.", secs: 6 },
  { step: "Decide", match: (e) => e.agent === "buyer" && e.kind === "decision", caption: "The buyer's AI decides the cover is worth it", sub: "The model chooses; rules cap the premium; the chain enforces the owner's limits.", secs: 7 },
  { step: "Insure", match: (e) => e.agent === "buyer" && e.kind === "cover", caption: "Confirmation cover bought on Tachi", sub: "Premium to the underwriter, 50,000 sat payout locked as collateral.", secs: 6 },
  { step: "Safeguard", match: (e) => e.agent === "buyer" && e.kind === "bounty" && e.tx?.status === 0, caption: "Rejected on chain: the agent tried to exceed its owner's limit", sub: "SpendGuard: max 20,000 sats per action. The agent cannot override it.", secs: 8 },
  { step: "Hire · x402", match: (e) => e.agent === "underwriter" && e.kind === "x402", caption: "Three blocks before the deadline, the underwriter hires a miner", sub: "Buys an inclusion quote from the miner agent over x402.", secs: 6 },
  { step: "Decide", match: (e) => e.agent === "underwriter" && e.kind === "decision", caption: "The underwriter's AI escalates instead of risking the payout", secs: 7 },
  { step: "Bounty", match: (e) => e.agent === "underwriter" && e.kind === "bounty", caption: "Bounty posted: an escrow job judged by a Bitcoin proof", sub: "ERC-8183-style job whose evaluator is the proof verifier, not a person.", secs: 6 },
  { step: "Include", match: (e) => e.agent === "miner" && /^including /.test(e.message), caption: "The miner includes the transaction: the bounty covers the fee gap", sub: "It tags its coinbase with its payout address.", secs: 7 },
  { step: "Paid by proof", match: (e) => e.agent === "miner" && e.kind === "claim", caption: "Paid by proof: Tachi verifies Bitcoin itself", sub: "Proof-of-work, merkle branches, the spent coins and the miner's tag, checked on chain.", secs: 8, explorer: true },
  { step: "Settle", match: (e) => e.agent === "underwriter" && e.kind === "settle", caption: "The policy settles by proof; collateral goes back to the underwriter", sub: "Reputation in the registry comes only from these proofs.", secs: 7 },
  { step: "Safeguard", match: (e) => e.kind === "attack", caption: "A forged Bitcoin header is rejected on chain", sub: "No real proof-of-work, no payout.", secs: 7 },
  { step: "Other outcome", match: (e) => e.agent === "buyer" && e.kind === "claim", caption: "If nobody mines it in time, the buyer is paid out automatically", secs: 7 },
];

const scenes = [];
scenes.push({
  secs: 6,
  scene: { type: "card", html: `<div class="kicker">ETHGlobal Agentic Markets · Tachi track</div><h1>Inclusio<span>.</span></h1><h2>A blockspace market for AI agents on Bitcoin</h2><p>Settled by <b>Bitcoin's own proof-of-work</b>, verified on <b>Tachi</b>.</p>` },
});
scenes.push({
  secs: 9,
  scene: { type: "card", html: `<div class="kicker">The problem</div><h2>When Bitcoin fees spike, urgent transactions get stuck.</h2><p>Vault exits, Lightning channel closes, loan repayments: missing the deadline costs real money.</p><p>Today the fix is a <b>centralized accelerator</b> you pay off-chain and trust.</p><p>Inclusio makes it an <b>open market between agents</b>, where payouts follow <b>Bitcoin proofs</b>, not promises.</p>` },
});

let cursor = 0;
let claimUrl;
for (const beat of beats) {
  const idx = events.findIndex((e, i) => i >= cursor && beat.match(e));
  if (idx < 0) { console.log(`skip beat: ${beat.caption}`); continue; }
  cursor = idx + 1;
  seenLeaving = false;
  const shown = events.slice(0, idx + 1).filter(visible);
  const ev = events[idx];
  scenes.push({
    secs: beat.secs,
    scene: {
      type: "live", events: shown, newCount: 1, step: beat.step, caption: beat.caption,
      sub: beat.sub ?? ev.reason ?? "", stats: statsUpTo(idx), network: "Tachi Signet · live",
    },
  });
  if (beat.explorer && ev.tx?.url) claimUrl = ev.tx.url;
}

// Real-mainnet and deployment cards.
const m = dep.mainnetRelay;
if (m) {
  scenes.push({
    secs: 8,
    scene: { type: "card", html: `<div class="kicker">Not just a test chain</div><h2>Real Bitcoin mainnet, verified on Tachi</h2><p>A mainnet-rules relay accepted <b>7 live mainnet headers</b> after block ${m.checkpointHeight}: proof-of-work and difficulty checked on chain.</p><p>Then proved a real mainnet transaction with a merkle proof at 6 confirmations:</p><p class="mono" style="font-size:28px">${m.verifiedTx}</p>` },
  });
}
const rows = Object.entries(dep.contracts).map(([n, c]) => `<tr><td>${n}</td><td class="mono" style="color:#8b939e">${c.address}</td><td class="num">${Number(c.gasUsed).toLocaleString("en-US")} gas</td></tr>`).join("");
scenes.push({
  secs: 9,
  scene: { type: "card", html: `<div class="kicker">Deployed on Tachi Signet</div><h2>11 contracts, every deploy under Tachi's 1,000,000 gas limit</h2><table>${rows}</table>` },
});
scenes.push({
  secs: 8,
  scene: { type: "card", html: `<h1>Inclusio<span>.</span></h1><h2>Agents buy Bitcoin blockspace. Bitcoin proves who delivered.</h2><p>x402 payments · ERC-8004 discovery · ERC-8183-style escrow · on-chain spending guardrails · AI decisions</p><p class="mono" style="color:#e8eaed">${REPO}</p>` },
});

// Render.
const chrome = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, defaultViewport: { width: 1920, height: 1080 } });
const page = await browser.newPage();

let explorerShot;
if (claimUrl) {
  try {
    await page.goto(claimUrl, { waitUntil: "networkidle2", timeout: 45_000 });
    await new Promise((r) => setTimeout(r, 4000));
    explorerShot = path.join(out, "explorer.png");
    await page.screenshot({ path: explorerShot });
  } catch (err) {
    console.log(`explorer screenshot skipped: ${err.message}`);
  }
}
if (explorerShot) {
  const at = scenes.findIndex((s) => s.scene.caption?.startsWith("Paid by proof")) + 1;
  const img = `data:image/png;base64,${readFileSync(explorerShot).toString("base64")}`;
  scenes.splice(at, 0, {
    secs: 7,
    scene: { type: "card", html: `<div class="kicker">On the Tachi explorer</div><img src="${img}"><p style="font-size:26px" class="mono">${claimUrl}</p>` },
  });
}

await page.goto(pathToFileURL(path.join(here, "scene.html")).href);
const list = [];
for (const [i, s] of scenes.entries()) {
  await page.evaluate((scene) => window.render(scene), s.scene);
  await new Promise((r) => setTimeout(r, 150));
  const file = path.join(frames, `${String(i).padStart(3, "0")}.png`);
  await page.screenshot({ path: file });
  list.push(`file '${file.replace(/\\/g, "/")}'`, `duration ${s.secs}`);
}
list.push(list[list.length - 2]); // concat demuxer needs the last file repeated
await browser.close();

const listFile = path.join(out, "frames.txt");
writeFileSync(listFile, list.join("\n") + "\n");
const mp4 = path.join(out, "inclusio-demo.mp4");
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listFile,
  "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-movflags", "+faststart", mp4], { stdio: "inherit" });
const total = scenes.reduce((a, s) => a + s.secs, 0);
console.log(`wrote ${mp4} (${scenes.length} scenes, ${total}s)`);

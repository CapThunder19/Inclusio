// Renders the demo video from a real run's event log.
//
//   node video/make-video.mjs [events.jsonl]     (Windows: needs Chrome and ffmpeg)
//
// Walks a storyboard over the recorded events, renders each beat in
// video/scene.html with headless Chrome, adds a real Tachi explorer shot,
// then edits it with ffmpeg: camera push-ins on the action, transitions,
// a progress bar and a generated ambient music bed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import puppeteer from "puppeteer-core";
import { speak } from "./tts.mjs";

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
const FPS = 30;
const XFADE = 0.7;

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

const CHAPTERS = ["Problem", "Discover", "Pay", "Decide", "Insure", "Guardrail", "Hire", "Include", "Proof", "Settle"];
// Camera: push in toward (cx, cy) up to zoom z. ROW = the newest feed row, WIDE = gentle centre push.
const ROW = { z: 1.28, cx: 0.27, cy: 0.16 };
const WIDE = { z: 1.06, cx: 0.5, cy: 0.5 };
const SIDE = { z: 1.15, cx: 0.78, cy: 0.25 };

// Storyboard: each beat matches the next event after the previous beat.
const beats = [
  { ch: 0, step: "The market", match: (e) => e.kind === "fees", caption: "Live Bitcoin mainnet fees set the price of blockspace", secs: 6, cam: SIDE },
  { ch: 0, step: "The problem", match: (e) => e.agent === "buyer" && e.kind === "tx", caption: "A time-critical transaction underpays the market", sub: "An exit, a channel close, a repayment: it must confirm before a deadline block.", secs: 7, cam: ROW },
  { ch: 0, step: "The problem", match: (e) => e.agent === "miner" && /^leaving /.test(e.message), caption: "The miner agent leaves it out of its block", sub: "Below the clearing fee and nobody paying extra: it stays stuck.", secs: 6, cam: WIDE },
  { ch: 1, step: "Discover", match: (e) => e.kind === "discover", caption: "The buyer agent finds an underwriter in the on-chain agent registry", sub: "ERC-8004-style identity and capability, reputation from Bitcoin proofs.", secs: 6, cam: SIDE },
  { ch: 2, step: "Price", match: (e) => e.kind === "quote", caption: "The underwriter agent prices the risk", sub: "The premium funds a miner bounty it will post if the deadline gets close.", secs: 7, cam: ROW },
  { ch: 2, step: "Pay · x402", match: (e) => e.agent === "buyer" && e.kind === "x402", caption: "The buyer pays for the signed quote over x402", sub: "HTTP 402 → 25 tSATS paid on Tachi → quote delivered.", secs: 6, cam: ROW },
  { ch: 3, step: "AI decision", match: (e) => e.agent === "buyer" && e.kind === "decision", caption: "The buyer's AI decides the cover is worth it", sub: "The model chooses, rules cap the premium, the chain enforces the owner's limits.", secs: 8, cam: ROW },
  { ch: 4, step: "Insure", match: (e) => e.agent === "buyer" && e.kind === "cover", caption: "Confirmation cover bought on Tachi", sub: "Premium to the underwriter, 50,000 sat payout locked as collateral.", secs: 6, cam: WIDE },
  { ch: 5, step: "Guardrail", match: (e) => e.agent === "buyer" && e.kind === "bounty" && e.tx?.status === 0, caption: "Rejected on chain: the agent tried to exceed its owner's limit", sub: "SpendGuard: max 20,000 sats per action. The agent cannot override it.", secs: 8, cam: ROW },
  { ch: 6, step: "Hire · x402", match: (e) => e.agent === "underwriter" && e.kind === "x402", caption: "Three blocks before the deadline, the underwriter hires a miner", sub: "Buys an inclusion quote from the miner agent over x402.", secs: 6, cam: SIDE },
  { ch: 6, step: "AI decision", match: (e) => e.agent === "underwriter" && e.kind === "decision", caption: "The underwriter's AI escalates instead of risking the payout", secs: 8, cam: ROW },
  { ch: 6, step: "Bounty", match: (e) => e.agent === "underwriter" && e.kind === "bounty", caption: "Bounty posted: an escrow job judged by a Bitcoin proof", sub: "ERC-8183-style job whose evaluator is the proof verifier, not a person.", secs: 6, cam: WIDE },
  { ch: 7, step: "Include", match: (e) => e.agent === "miner" && /^including /.test(e.message), caption: "The miner includes the transaction: the bounty covers the fee gap", sub: "It tags its coinbase with its payout address.", secs: 7, cam: ROW },
  { ch: 8, step: "Paid by proof", match: (e) => e.agent === "miner" && e.kind === "claim", caption: "Paid by proof: Tachi verifies Bitcoin itself", sub: "Proof-of-work, merkle branches, the spent coins and the miner's tag, checked on chain.", secs: 8, cam: ROW, explorer: true },
  { ch: 9, step: "Settle", match: (e) => e.agent === "underwriter" && e.kind === "settle", caption: "The policy settles by proof, collateral back to the underwriter", sub: "Reputation in the registry comes only from these proofs.", secs: 7, cam: SIDE },
  { ch: 5, step: "Guardrail", match: (e) => e.kind === "attack", caption: "A forged Bitcoin header is rejected on chain", sub: "No real proof-of-work, no payout.", secs: 7, cam: ROW },
  { ch: 9, step: "Other outcome", match: (e) => e.agent === "buyer" && e.kind === "claim", caption: "If nobody mines it in time, the buyer is paid out automatically", secs: 7, cam: ROW },
];

// Voice-over line for each beat (keyed by its caption).
const SAY = {
  "Live Bitcoin mainnet fees set the price of blockspace": "Here's a real run on Tachi Signet. Live Bitcoin mainnet fees set the clearing price for blockspace.",
  "A time-critical transaction underpays the market": "Our buyer has an urgent transaction, and it pays just one sat per byte.",
  "The miner agent leaves it out of its block": "So the miner agent leaves it out of the block. It's stuck.",
  "The buyer agent finds an underwriter in the on-chain agent registry": "The buyer agent discovers an underwriter in the on-chain agent registry.",
  "The underwriter agent prices the risk": "The underwriter prices the risk, and budgets for a miner bounty if things get tight.",
  "The buyer pays for the signed quote over x402": "The buyer pays for that quote over x402, settled right on Tachi.",
  "The buyer's AI decides the cover is worth it": "Now Gemini makes the call. The cover is worth it.",
  "Confirmation cover bought on Tachi": "Cover is bought, and the fifty thousand sat payout is locked as collateral.",
  "Rejected on chain: the agent tried to exceed its owner's limit": "Watch this. The agent tries to overspend, and the SpendGuard contract rejects it, on chain. Its owner's limit can't be bypassed.",
  "Three blocks before the deadline, the underwriter hires a miner": "Three blocks before the deadline, the underwriter goes shopping for a miner, again over x402.",
  "The underwriter's AI escalates instead of risking the payout": "Its AI decides: pay a small bounty now, instead of risking the full payout.",
  "Bounty posted: an escrow job judged by a Bitcoin proof": "The bounty is an escrow job, judged by a Bitcoin proof, not by a person.",
  "The miner includes the transaction: the bounty covers the fee gap": "The miner includes the transaction, because the bounty covers the fee gap.",
  "Paid by proof: Tachi verifies Bitcoin itself": "Then it claims the bounty with a merkle proof. Tachi checks the proof of work, the inclusion, and the miner's tag.",
  "The policy settles by proof, collateral back to the underwriter": "The policy settles by proof. And reputation comes only from proofs, never from reviews.",
  "A forged Bitcoin header is rejected on chain": "A forged block header? Rejected. No proof of work, no payout.",
  "If nobody mines it in time, the buyer is paid out automatically": "And if nobody mines it in time, the buyer gets paid out, automatically.",
};

const card = (html, secs, cam = WIDE, say) => ({ secs, cam, say, scene: { type: "card", html } });
const scenes = [];
scenes.push(card(`<div class="kicker">ETHGlobal Agentic Markets · Tachi track</div><h1>Inclusio<span>.</span></h1><h2>A blockspace market for AI agents on Bitcoin</h2><p>Settled by <b>Bitcoin's own proof-of-work</b>, verified on <b>Tachi</b>.</p>`, 6, { z: 1.12, cx: 0.4, cy: 0.45 }, "This is Inclusio. A blockspace market for AI agents on Bitcoin, where every payout is settled by Bitcoin's own proof of work, on Tachi."));
scenes.push(card(`<div class="kicker">The problem</div><h2>When Bitcoin fees spike, urgent transactions get stuck.</h2><p>Vault exits, Lightning channel closes, loan repayments: missing the deadline costs real money.</p><p>Today the fix is a <b>centralized accelerator</b> you pay off-chain and have to trust.</p>`, 7, WIDE, "When Bitcoin fees spike, urgent transactions get stuck. Vault exits. Lightning channel closes. Loan repayments. Today, the only fix is a centralized accelerator you have to trust."));
scenes.push(card(`<div class="kicker">How Inclusio works</div><h2>An open market between agents. Bitcoin decides who gets paid.</h2>
  <div class="flow">
    <div class="node buyer"><div class="t">Buyer agent</div><div class="d">needs a tx confirmed by block N</div></div>
    <div class="node uw"><div class="t">Underwriter agent</div><div class="d">sells confirmation cover</div></div>
    <div class="node miner"><div class="t">Miner agent</div><div class="d">includes it for a bounty</div></div>
  </div>
  <div class="flow" style="margin:0"><div class="arrow">pays over x402 →</div><div class="arrow">hires with a bounty →</div><div class="arrow">↓ mines &amp; proves</div></div>
  <div class="chain">Payouts are released only by a <b>Bitcoin proof verified on Tachi</b>: block headers, proof-of-work, merkle inclusion, coinbase tag</div>`, 9, WIDE, "Inclusio turns this into an open market. A buyer agent insures its transaction. An underwriter agent sells that cover, and hires a miner when fees rise. And the miner only gets paid with a Bitcoin proof, verified on Tachi."));

let cursor = 0;
let claimUrl;
for (const beat of beats) {
  const idx = events.findIndex((e, i) => i >= cursor && beat.match(e));
  if (idx < 0) { console.log(`skip beat: ${beat.caption}`); continue; }
  cursor = idx + 1;
  seenLeaving = false;
  const ev = events[idx];
  const base = {
    type: "live", step: beat.step, caption: beat.caption, sub: beat.sub ?? ev.reason ?? "",
    network: "Tachi Signet · live run", chapters: CHAPTERS, chapterIndex: beat.ch,
  };
  // "before" frame: the caption arrives first, then the new row pops in (quick dissolve)
  seenLeaving = false;
  scenes.push({ secs: 0.9, cam: { ...beat.cam, z: 1 + (beat.cam.z - 1) * 0.3 }, pre: true,
    scene: { ...base, events: events.slice(0, idx).filter(visible), newCount: 0, stats: statsUpTo(idx - 1) } });
  seenLeaving = false;
  scenes.push({ secs: beat.secs, cam: beat.cam, say: SAY[beat.caption],
    scene: { ...base, events: events.slice(0, idx + 1).filter(visible), newCount: 1, stats: statsUpTo(idx) } });
  if (beat.explorer && ev.tx?.url) claimUrl = ev.tx.url;
}

const m = dep.mainnetRelay;
if (m) {
  scenes.push(card(`<div class="kicker">Not just a test chain</div><h2>Real Bitcoin mainnet, verified on Tachi</h2><p>A mainnet-rules relay accepted <b>7 live mainnet headers</b> after block ${m.checkpointHeight}: proof-of-work and difficulty checked on chain.</p><p>Then proved a real mainnet transaction with a merkle proof at 6 confirmations:</p><p class="mono" style="font-size:28px">${m.verifiedTx}</p>`, 8, WIDE, "And this isn't just a test chain. Real Bitcoin mainnet headers, and a real mainnet transaction, verified on Tachi."));
}
const rows = Object.entries(dep.contracts).map(([n, c]) => `<tr><td>${n}</td><td class="mono" style="color:#8b939e">${c.address}</td><td class="num">${Number(c.gasUsed).toLocaleString("en-US")} gas</td></tr>`).join("");
scenes.push(card(`<div class="kicker">Deployed on Tachi Signet</div><h2>11 contracts, every deploy under Tachi's 1,000,000 gas limit</h2><table>${rows}</table>`, 8, { z: 1.05, cx: 0.5, cy: 0.55 }, "Eleven contracts on Tachi Signet, every one under the one million gas limit."));
scenes.push(card(`<h1>Inclusio<span>.</span></h1><h2>Agents buy Bitcoin blockspace. Bitcoin proves who delivered.</h2><p>x402 payments · ERC-8004 discovery · ERC-8183-style escrow · on-chain guardrails · AI decisions</p><p class="mono" style="color:#e8eaed">${REPO}</p>`, 8, { z: 1.1, cx: 0.4, cy: 0.45 }, "Inclusio. Agents buy Bitcoin blockspace, and Bitcoin proves who delivered."));


// ---- render stills
const chrome = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, defaultViewport: { width: 1920, height: 1080 } });
const page = await browser.newPage();

if (claimUrl) {
  try {
    await page.goto(claimUrl, { waitUntil: "networkidle2", timeout: 45_000 });
    await new Promise((r) => setTimeout(r, 4000));
    const shot = path.join(out, "explorer.png");
    await page.screenshot({ path: shot });
    const at = scenes.findIndex((s) => s.scene.caption?.startsWith("Paid by proof") && !s.pre) + 1;
    const img = `data:image/png;base64,${readFileSync(shot).toString("base64")}`;
    scenes.splice(at, 0, card(`<div class="kicker">On the Tachi explorer</div><img src="${img}"><p style="font-size:26px" class="mono">${claimUrl}</p>`, 5, { z: 1.32, cx: 0.45, cy: 0.42 }, "Here it is on the Tachi explorer. Confirmed."));
  } catch (err) {
    console.log(`explorer screenshot skipped: ${err.message}`);
  }
}

await page.goto(pathToFileURL(path.join(here, "scene.html")).href);
const stills = [];
for (const [i, s] of scenes.entries()) {
  await page.evaluate((scene) => window.render(scene), s.scene);
  await new Promise((r) => setTimeout(r, 150));
  const file = path.join(frames, `${String(i).padStart(3, "0")}.png`);
  await page.screenshot({ path: file });
  stills.push(file);
}
await browser.close();

// ---- voice-over (cached per line, so re-renders do not call the API again)
const voiceDir = path.join(out, "voice");
mkdirSync(voiceDir, { recursive: true });
const probe = (f) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString().trim());
for (const s of scenes) {
  if (!s.say) continue;
  const file = path.join(voiceDir, `${createHash("sha1").update(`${process.env.TTS_VOICE ?? "Charon"}|${s.say}`).digest("hex").slice(0, 16)}.wav`);
  if (!existsSync(file)) {
    process.stdout.write(`voice: ${s.say.slice(0, 60)}…\n`);
    await speak(s.say, file);
  }
  s.voice = file;
  s.voiceSecs = probe(file);
}

// ---- timing: each scene lasts as long as its line (plus a breath)
const MAIN_X = 0.5; // cut transition
const PRE_X = 0.3; // row pop-in dissolve
scenes.forEach((s, i) => {
  s.x = i === 0 ? 0 : s.pre ? MAIN_X : scenes[i - 1].pre ? PRE_X : MAIN_X; // transition INTO this scene
});
scenes.forEach((s, i) => {
  if (!s.voiceSecs) return;
  const prev = scenes[i - 1];
  const head = prev?.pre ? prev.secs - s.x : 0; // voice starts during the "before" frame
  s.secs = Math.max(2.5, s.voiceSecs + 0.7 - head);
});
let t = 0;
scenes.forEach((s, i) => {
  s.start = i === 0 ? 0 : t - s.x;
  t = s.start + s.secs;
});
const total = t;
scenes.forEach((s, i) => {
  if (s.voice) s.voiceAt = (scenes[i - 1]?.pre ? scenes[i - 1].start : s.start) + 0.2;
});

// ---- edit with ffmpeg
const cuts = ["fade", "smoothleft", "slideup", "wipeleft", "fadeblack", "smoothright", "circleopen", "slideleft"];
const f = [];
scenes.forEach((s, i) => {
  const n = Math.max(2, Math.round(s.secs * FPS));
  const { z, cx, cy } = s.cam;
  const zoom = `1+(${z}-1)*(1-cos(PI*on/${n}))/2`;
  f.push(`[${i}:v]scale=3840:2160,zoompan=z='${zoom}':x='max(0,min(iw-iw/zoom,iw*${cx}-iw/zoom/2))':y='max(0,min(ih-ih/zoom,ih*${cy}-ih/zoom/2))':d=${n}:s=1920x1080:fps=${FPS},setsar=1,format=yuv420p[v${i}]`);
});
let prev = "v0";
let cutNo = 0;
for (let i = 1; i < scenes.length; i++) {
  const s = scenes[i];
  const type = s.x === PRE_X ? "fade" : cuts[cutNo++ % cuts.length];
  f.push(`[${prev}][v${i}]xfade=transition=${type}:duration=${s.x}:offset=${s.start.toFixed(3)}[x${i}]`);
  prev = `x${i}`;
}
f.push(`color=c=0xf7931a:s=1920x6:r=${FPS}:d=${total.toFixed(3)}[bar]`);
f.push(`[${prev}][bar]overlay=x='-W+W*t/${total.toFixed(3)}':y=H-6:shortest=1[video]`);

// audio: voice lines, whooshes on cuts, music ducked under the voice
const voiced = scenes.filter((s) => s.voice);
const voiceInputBase = scenes.length;
voiced.forEach((s, k) => {
  const ms = Math.round(s.voiceAt * 1000);
  f.push(`[${voiceInputBase + k}:a]aresample=44100,aformat=channel_layouts=stereo,volume=1.6,adelay=${ms}|${ms}[vo${k}]`);
});
f.push(`${voiced.map((_, k) => `[vo${k}]`).join("")}amix=inputs=${voiced.length}:normalize=0:duration=longest,apad=whole_dur=${total.toFixed(3)},atrim=0:${total.toFixed(3)},asplit=2[voice][key]`);
const whooshAt = scenes.filter((s, i) => i > 0 && s.x === MAIN_X).map((s) => s.start);
whooshAt.forEach((at, k) => {
  const ms = Math.max(0, Math.round((at - 0.15) * 1000));
  f.push(`anoisesrc=d=0.6:c=pink:r=44100:a=0.5,highpass=f=500,lowpass=f=6000,afade=t=in:d=0.25,afade=t=out:st=0.25:d=0.35,aformat=channel_layouts=stereo,volume=0.35,adelay=${ms}|${ms}[w${k}]`);
});
f.push(`${whooshAt.map((_, k) => `[w${k}]`).join("")}amix=inputs=${whooshAt.length}:normalize=0:duration=longest,apad=whole_dur=${total.toFixed(3)},atrim=0:${total.toFixed(3)}[sfx]`);
const chords = [[130.81, 196.0, 261.63, 329.63], [110.0, 164.81, 220.0, 261.63], [87.31, 174.61, 220.0, 261.63], [98.0, 146.83, 196.0, 246.94]];
chords.forEach((c, k) => {
  const expr = c.map((hz, j) => `${(0.9 - j * 0.15).toFixed(2)}*sin(2*PI*${hz}*t)`).join("+");
  f.push(`aevalsrc='0.06*(${expr})*(0.8+0.2*sin(2*PI*0.25*t))|0.06*(${expr})*(0.8+0.2*sin(2*PI*0.25*t+1))':s=44100:d=8,afade=t=in:d=1.5,afade=t=out:st=6.5:d=1.5[c${k}]`);
});
f.push(`[c0][c1][c2][c3]concat=n=4:v=0:a=1,aloop=loop=-1:size=${4 * 8 * 44100},atrim=0:${total.toFixed(3)},lowpass=f=1500,aecho=0.8:0.7:120:0.25,afade=t=in:d=2,afade=t=out:st=${(total - 3).toFixed(3)}:d=3[music]`);
f.push(`[music][key]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=350[ducked]`);
// ETHGlobal asks for audio without music: MUSIC=1 adds the ambient bed back for other uses
if (process.env.MUSIC === "1") f.push(`[voice][ducked][sfx]amix=inputs=3:normalize=0:duration=first,alimiter=limit=0.95[audio]`);
else f.push(`[ducked]anullsink;[voice][sfx]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.95[audio]`);

const script = path.join(out, "filter.txt");
writeFileSync(script, f.join(";\n"));
const mp4 = path.join(out, process.env.VIDEO_NAME ?? "inclusio-demo-voice.mp4");
const inputs = [...stills.flatMap((s) => ["-i", s]), ...voiced.flatMap((s) => ["-i", s.voice])];
execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...inputs, "-/filter_complex", script, "-map", "[video]", "-map", "[audio]",
  "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-t", total.toFixed(3), mp4], { stdio: "inherit" });
console.log(`wrote ${mp4} (${scenes.length} shots, ${total.toFixed(1)}s, ${voiced.length} voice lines)`);

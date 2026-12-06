// Logo, cover image and screenshots for the project submission.
//   node video/make-assets.mjs   -> video/out/submission/
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, "out", "submission");
mkdirSync(dir, { recursive: true });

const font = `font-family: 'Segoe UI', ui-sans-serif, system-ui, sans-serif;`;
const logo = `<html><body style="margin:0;width:512px;height:512px;display:flex;align-items:center;justify-content:center;
  background:radial-gradient(circle at 30% 25%, #2a1a06, #0b0d10 70%);${font}">
  <svg width="360" height="360" viewBox="0 0 100 100">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb347"/><stop offset="1" stop-color="#f7931a"/></linearGradient></defs>
    <rect x="8" y="8" width="84" height="84" rx="20" fill="none" stroke="url(#g)" stroke-width="5"/>
    <rect x="24" y="24" width="24" height="24" rx="5" fill="#232831"/>
    <rect x="52" y="24" width="24" height="24" rx="5" fill="#232831"/>
    <rect x="24" y="52" width="24" height="24" rx="5" fill="#232831"/>
    <rect x="52" y="52" width="24" height="24" rx="5" fill="url(#g)"/>
    <path d="M58 64 l5 5 l9 -11" fill="none" stroke="#0b0d10" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg></body></html>`;

const cover = `<html><body style="margin:0;width:1920px;height:1080px;overflow:hidden;color:#e8eaed;${font}
  background:radial-gradient(1100px 700px at 85% 10%, rgba(247,147,26,.22), transparent 60%),
             radial-gradient(900px 600px at 0% 100%, rgba(108,155,255,.12), transparent 60%), #0b0d10;">
  <div style="position:absolute;left:150px;top:200px;">
    <div style="color:#f7931a;letter-spacing:.16em;font-size:30px;text-transform:uppercase;">AI agents · Bitcoin · Tachi</div>
    <div style="font-size:190px;font-weight:700;letter-spacing:-4px;margin:10px 0 0;">Inclusio<span style="color:#f7931a">.</span></div>
    <div style="font-size:60px;font-weight:600;max-width:1300px;line-height:1.2;">A blockspace market for AI agents on Bitcoin</div>
    <div style="font-size:38px;color:#8b939e;margin-top:30px;">Payouts settled by Bitcoin's own proof-of-work, verified on Tachi</div>
    <div style="display:flex;gap:18px;margin-top:60px;font-size:28px;">
      ${["x402 payments", "ERC-8004 discovery", "Proof-based escrow", "On-chain guardrails", "AI decisions"]
        .map((t) => `<span style="border:1px solid #3a414c;border-radius:999px;padding:8px 22px;">${t}</span>`).join("")}
    </div>
  </div>
  <svg style="position:absolute;right:130px;top:150px" width="360" height="360" viewBox="0 0 100 100">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb347"/><stop offset="1" stop-color="#f7931a"/></linearGradient></defs>
    <rect x="8" y="8" width="84" height="84" rx="20" fill="none" stroke="url(#g)" stroke-width="4"/>
    <rect x="24" y="24" width="24" height="24" rx="5" fill="#232831"/><rect x="52" y="24" width="24" height="24" rx="5" fill="#232831"/>
    <rect x="24" y="52" width="24" height="24" rx="5" fill="#232831"/><rect x="52" y="52" width="24" height="24" rx="5" fill="url(#g)"/>
    <path d="M58 64 l5 5 l9 -11" fill="none" stroke="#0b0d10" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg></body></html>`;

const chrome = ["C:/Program Files/Google/Chrome/Application/chrome.exe"].find(existsSync);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 512, height: 512 });
await page.setContent(logo);
await page.screenshot({ path: path.join(dir, "logo.png") });
await page.setViewport({ width: 1920, height: 1080 });
await page.setContent(cover);
await page.screenshot({ path: path.join(dir, "cover.png") });
await browser.close();

// Screenshots: picked frames from the rendered video (see make-video.mjs storyboard)
const frames = path.join(here, "out", "frames");
const all = readdirSync(frames).filter((f) => f.endsWith(".png")).sort();
const picks = process.argv.slice(2).length ? process.argv.slice(2) : [];
picks.forEach((f, i) => copyFileSync(path.join(frames, f), path.join(dir, `screenshot-${i + 1}.png`)));
console.log(`wrote ${dir} (logo, cover, ${picks.length} screenshots from ${all.length} frames)`);

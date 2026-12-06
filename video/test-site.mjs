// Smoke test for the live site: serves docs/, opens it in headless Chrome,
// waits for live data, runs the verifier, and saves screenshots.
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const docs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "docs");
const types = { ".html": "text/html", ".json": "application/json" };
const server = createServer((req, res) => {
  const f = path.join(docs, decodeURIComponent(new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html")));
  if (!existsSync(f)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[path.extname(f)] ?? "text/plain" }).end(readFileSync(f));
}).listen(4300);

const chrome = ["C:/Program Files/Google/Chrome/Application/chrome.exe"].find(existsSync);
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, defaultViewport: { width: 1360, height: 2400 } });
const page = await browser.newPage();
page.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
page.on("pageerror", (e) => console.log("pageerror:", e.message));
await page.goto("http://localhost:4300/", { waitUntil: "networkidle2", timeout: 60000 });
await page.waitForFunction(() => document.getElementById("updated").textContent.length > 0, { timeout: 60000 });
console.log("stats:", await page.$$eval(".stat .v", (els) => els.map((e) => e.textContent).join(" | ")));
console.log("updated:", await page.$eval("#updated", (e) => e.textContent));
await page.waitForFunction(() => document.querySelectorAll("#v-tx option").length > 1, { timeout: 60000 });
await page.click("#v-run");
await page.waitForFunction(() => /Verified|Rejected|Error/.test(document.getElementById("v-result").textContent), { timeout: 60000 });
console.log("verify:", await page.$eval("#v-result", (e) => e.textContent.slice(0, 160)));
await page.screenshot({ path: path.join(docs, "..", "video", "out", "site.png"), fullPage: true });
await page.click("#v-tamper");
await page.waitForFunction(() => /Rejected by the verifier|Error/.test(document.getElementById("v-result").textContent), { timeout: 60000 });
console.log("tampered:", await page.$eval("#v-result", (e) => e.textContent.slice(0, 120)));
await browser.close();
server.close();

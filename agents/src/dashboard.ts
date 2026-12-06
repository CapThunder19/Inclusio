// Live dashboard: streams runs/events.jsonl to the browser.
//
//   npx tsx src/dashboard.ts      then open http://localhost:4100
import { createReadStream, existsSync, readFileSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { cfg, NETWORK, ROOT } from "./config.js";
import { EVENTS_FILE } from "./lib/events.js";

const page = path.join(ROOT, "dashboard", "index.html");
const deployment = path.join(cfg.deploymentsDir, `${NETWORK}.json`);

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(readFileSync(page));
  }

  if (url.pathname === "/deployment") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(existsSync(deployment) ? readFileSync(deployment) : "{}");
  }

  if (url.pathname === "/events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    let offset = 0;
    let buffer = "";
    const pump = () => {
      if (!existsSync(EVENTS_FILE)) return;
      const size = statSync(EVENTS_FILE).size;
      if (size < offset) offset = 0; // file was reset
      if (size === offset) return;
      const stream = createReadStream(EVENTS_FILE, { start: offset, end: size - 1, encoding: "utf8" });
      offset = size;
      stream.on("data", (chunk) => {
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) res.write(`data: ${line}\n\n`);
      });
    };
    pump();
    const timer = setInterval(pump, 500);
    const watcher = existsSync(EVENTS_FILE) ? watch(EVENTS_FILE, pump) : undefined;
    req.on("close", () => {
      clearInterval(timer);
      watcher?.close();
    });
    return;
  }

  res.writeHead(404).end();
});

server.listen(cfg.ports.dashboard, "0.0.0.0", () => {
  console.log(`dashboard on http://localhost:${cfg.ports.dashboard} (${NETWORK})`);
});

import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { cfg } from "../config.js";
import type { TxResult } from "../chain/types.js";

export type Agent = "buyer" | "underwriter" | "miner" | "relayer" | "system";

export interface AgentEvent {
  ts: string;
  agent: Agent;
  kind: string;
  message: string;
  /** plain-language reasoning behind a decision */
  reason?: string;
  data?: Record<string, unknown>;
  tx?: { hash: string; url?: string; status: number; error?: string; gasUsed?: string };
}

const COLORS: Record<Agent, string> = {
  buyer: "\x1b[36m",
  underwriter: "\x1b[35m",
  miner: "\x1b[33m",
  relayer: "\x1b[34m",
  system: "\x1b[90m",
};

export const EVENTS_FILE = path.join(cfg.runsDir, "events.jsonl");
mkdirSync(cfg.runsDir, { recursive: true });

const replacer = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

/** Records an agent event to runs/events.jsonl (read by the dashboard) and the console. */
export function emit(agent: Agent, kind: string, message: string, extra: Omit<Partial<AgentEvent>, "agent" | "kind" | "message"> & { result?: TxResult } = {}) {
  const { result, ...rest } = extra;
  const event: AgentEvent = {
    ts: new Date().toISOString(),
    agent,
    kind,
    message,
    ...rest,
    ...(result
      ? { tx: { hash: result.hash, url: result.url, status: result.status, error: result.error, gasUsed: result.gasUsed.toString() } }
      : {}),
  };
  appendFileSync(EVENTS_FILE, JSON.stringify(event, replacer) + "\n");
  const status = event.tx ? (event.tx.status === 1 ? " \x1b[32m✔\x1b[0m" : ` \x1b[31m✖ ${event.tx.error ?? "reverted"}\x1b[0m`) : "";
  console.log(`${COLORS[agent]}[${agent}]\x1b[0m ${message}${status}`);
  if (event.reason) console.log(`         \x1b[90m↳ ${event.reason}\x1b[0m`);
  if (event.tx?.url) console.log(`         \x1b[90m${event.tx.url}\x1b[0m`);
}

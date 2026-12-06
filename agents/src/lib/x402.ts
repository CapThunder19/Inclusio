// x402-style payments between agents, settled in tSATS on the market chain.
//
// Seller: answers an unpaid request with HTTP 402 and a payment requirement
// (amount, token, payTo). Buyer: transfers tSATS, then retries with an
// X-PAYMENT header carrying the transfer's tx hash. Seller: checks the
// receipt for a matching Transfer event, rejects reused hashes, serves the
// response and returns X-PAYMENT-RESPONSE.
//
// Tachi has no x402 facilitator, so settlement is a plain token transfer the
// seller verifies on chain, instead of an EIP-3009 authorization.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { decodeEventLog, getAddress, type Address, type Hex } from "viem";
import type { Chain } from "../chain/types.js";
import { NETWORK } from "../config.js";
import { abiOf } from "./artifacts.js";
import type { Market } from "./market.js";

export const X402_VERSION = 1;
export const NETWORK_ID = NETWORK === "tachi" ? "tachi-signet" : "hardhat-local";

export interface PaymentRequirement {
  scheme: "exact";
  network: string;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: Address;
  maxTimeoutSeconds: number;
  asset: Address;
  extra: { name: string; decimals: number; settlement: "erc20-transfer-txhash" };
}

interface PaymentPayload {
  x402Version: number;
  scheme: "exact";
  network: string;
  payload: { txHash: Hex; from: Address };
}

const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");
const decode = <T>(s: string) => JSON.parse(Buffer.from(s, "base64").toString("utf8")) as T;

export type Handler = (req: IncomingMessage & { body?: unknown }, payer?: Address) => Promise<unknown>;

export interface Route {
  method: "GET" | "POST";
  path: string;
  /** price in tSATS; omit for a free route */
  price?: bigint;
  description: string;
  handler: Handler;
}

/** A small HTTP server whose priced routes require an x402 payment. */
export function x402Server(market: Market, routes: Route[], port: number) {
  const used = new Set<string>();

  async function verifyPayment(header: string, price: bigint): Promise<Address> {
    const p = decode<PaymentPayload>(header);
    if (p.x402Version !== X402_VERSION || p.network !== NETWORK_ID) throw new Error("unsupported payment");
    const hash = p.payload.txHash.toLowerCase();
    if (used.has(hash)) throw new Error("payment already used");
    const receipt = await market.chain.receipt(p.payload.txHash);
    if (!receipt || receipt.status !== 1) throw new Error("payment tx not found or failed");
    for (const log of receipt.logs) {
      if (getAddress(log.address) !== getAddress(market.addr.token)) continue;
      try {
        const ev = decodeEventLog({ abi: abiOf("TestSats"), data: log.data, topics: log.topics });
        if (ev.eventName !== "Transfer") continue;
        const { from, to, value } = ev.args as unknown as { from: Address; to: Address; value: bigint };
        if (getAddress(to) === getAddress(market.me) && value >= price) {
          used.add(hash);
          return getAddress(from);
        }
      } catch {
        // not a Transfer
      }
    }
    throw new Error("no matching tSATS transfer to seller");
  }

  const server = createServer(async (req: IncomingMessage & { body?: unknown }, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);
    const route = routes.find((r) => r.method === req.method && r.path === url.pathname);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*", ...headers });
      res.end(JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
    };
    if (!route) return send(404, { error: "not found" });

    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      req.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    }

    let payer: Address | undefined;
    if (route.price !== undefined) {
      const requirement: PaymentRequirement = {
        scheme: "exact",
        network: NETWORK_ID,
        maxAmountRequired: route.price.toString(),
        resource: `${url.pathname}`,
        description: route.description,
        mimeType: "application/json",
        payTo: market.me,
        maxTimeoutSeconds: 300,
        asset: market.addr.token,
        extra: { name: "tSATS", decimals: 0, settlement: "erc20-transfer-txhash" },
      };
      const header = req.headers["x-payment"];
      if (typeof header !== "string") {
        return send(402, { x402Version: X402_VERSION, error: "X-PAYMENT header is required", accepts: [requirement] });
      }
      try {
        payer = await verifyPayment(header, route.price);
      } catch (err) {
        return send(402, { x402Version: X402_VERSION, error: String((err as Error).message), accepts: [requirement] });
      }
    }

    try {
      const body = await route.handler(req, payer);
      const headers: Record<string, string> = {};
      if (payer) {
        const txHash = decode<PaymentPayload>(req.headers["x-payment"] as string).payload.txHash;
        headers["x-payment-response"] = encode({ success: true, network: NETWORK_ID, payer, transaction: txHash });
      }
      send(200, body, headers);
    } catch (err) {
      send(400, { error: String((err as Error).message) });
    }
  });
  server.listen(port, "0.0.0.0");
  return server;
}

export interface PaidResponse<T> {
  body: T;
  paid?: { amount: bigint; txHash: Hex; url?: string };
}

/**
 * Fetches a resource, paying the x402 requirement in tSATS if asked.
 * `maxPrice` is the agent's own ceiling: it refuses to pay more.
 */
export async function paidFetch<T>(
  market: Market,
  url: string,
  init: { method?: "GET" | "POST"; body?: unknown } = {},
  maxPrice = 100n,
): Promise<PaidResponse<T>> {
  const request = (headers: Record<string, string> = {}) =>
    fetch(url, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json", ...headers },
      body: init.body === undefined ? undefined : JSON.stringify(init.body, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
    });

  let res = await request();
  if (res.status !== 402) {
    if (!res.ok) throw new Error(`${url}: ${res.status} ${await res.text()}`);
    return { body: (await res.json()) as T };
  }

  const challenge = (await res.json()) as { accepts: PaymentRequirement[] };
  const req = challenge.accepts.find((a) => a.network === NETWORK_ID && getAddress(a.asset) === getAddress(market.addr.token));
  if (!req) throw new Error(`${url}: no payment option on ${NETWORK_ID} in tSATS`);
  const amount = BigInt(req.maxAmountRequired);
  if (amount > maxPrice) throw new Error(`${url}: price ${amount} tSATS is above this agent's ceiling of ${maxPrice}`);

  const tx = await market.transfer(req.payTo, amount);
  if (tx.status !== 1) throw new Error(`${url}: payment failed: ${tx.error}`);
  const payment: PaymentPayload = {
    x402Version: X402_VERSION,
    scheme: "exact",
    network: NETWORK_ID,
    payload: { txHash: tx.hash, from: market.me },
  };
  res = await request({ "x-payment": encode(payment) });
  if (!res.ok) throw new Error(`${url}: ${res.status} after payment: ${await res.text()}`);
  return { body: (await res.json()) as T, paid: { amount, txHash: tx.hash, url: tx.url } };
}

export type { Chain };

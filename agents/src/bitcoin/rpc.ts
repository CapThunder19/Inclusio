import { cfg } from "../config.js";

export class BitcoinRpcError extends Error {
  constructor(readonly method: string, readonly code: number, message: string) {
    super(`${method}: ${message} (${code})`);
  }
}

/** Minimal Bitcoin Core JSON-RPC client. */
export class BitcoinRpc {
  private id = 0;

  constructor(
    private readonly url = cfg.btcRpc,
    private readonly user = cfg.btcRpcUser,
    private readonly pass = cfg.btcRpcPass,
  ) {}

  async call<T = unknown>(method: string, params: unknown[] = [], wallet?: string): Promise<T> {
    const url = wallet ? `${this.url}/wallet/${wallet}` : this.url;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Basic ${Buffer.from(`${this.user}:${this.pass}`).toString("base64")}`,
      },
      body: JSON.stringify({ jsonrpc: "1.0", id: ++this.id, method, params }),
    });
    const body = (await res.json().catch(() => undefined)) as
      | { result: T; error: { code: number; message: string } | null }
      | undefined;
    if (!body) throw new BitcoinRpcError(method, res.status, res.statusText);
    if (body.error) throw new BitcoinRpcError(method, body.error.code, body.error.message);
    return body.result;
  }

  wallet(name: string) {
    return {
      call: <T = unknown>(method: string, params: unknown[] = []) => this.call<T>(method, params, name),
    };
  }

  blockCount = () => this.call<number>("getblockcount");
  bestBlockHash = () => this.call<string>("getbestblockhash");
  blockHash = (height: number) => this.call<string>("getblockhash", [height]);
  headerHex = (hash: string) => this.call<string>("getblockheader", [hash, false]);
  header = (hash: string) =>
    this.call<{ hash: string; height: number; previousblockhash?: string; time: number; bits: string }>(
      "getblockheader",
      [hash, true],
    );
  block = (hash: string) =>
    this.call<{ hash: string; height: number; tx: { txid: string; hex: string; vin: { txid?: string; vout?: number; coinbase?: string }[] }[] }>(
      "getblock",
      [hash, 2],
    );
  rawTx = (txid: string) => this.call<string>("getrawtransaction", [txid, false]);
  txInfo = (txid: string) =>
    this.call<{ txid: string; hex: string; blockhash?: string; confirmations?: number; vin: { txid: string; vout: number }[]; vsize: number }>(
      "getrawtransaction",
      [txid, true],
    );
  mempoolEntry = (txid: string) =>
    this.call<{ vsize: number; fees: { base: number; modified: number }; depends: string[] }>("getmempoolentry", [txid]);
  rawMempool = () => this.call<string[]>("getrawmempool");
}

export const btc = new BitcoinRpc();

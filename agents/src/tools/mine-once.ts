// Mines one regtest block with Inclusio's block builder (all template txs, tagged coinbase).
//   npx tsx src/tools/mine-once.ts [tagAddress]
import type { Address, Hex } from "viem";
import { buildBlock, getTemplate, submitBlock } from "../bitcoin/blocks.js";
import { btc } from "../bitcoin/rpc.js";

const tag = process.argv[2] as Address | undefined;
const miner = btc.wallet("miner");
const addr = await miner.call<string>("getnewaddress");
const info = await miner.call<{ scriptPubKey: string }>("getaddressinfo", [addr]);
const template = await getTemplate();
const block = buildBlock(template, template.transactions.map((_, i) => i), `0x${info.scriptPubKey}` as Hex, tag);
await submitBlock(block);
console.log(`mined ${block.height} ${block.hash} txs=${block.txids.length} reward=${block.reward}`);

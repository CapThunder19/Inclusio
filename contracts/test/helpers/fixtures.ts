import { readFileSync } from "node:fs";
import type { Hex } from "../../scripts/lib/btc.js";

interface BlockFixture {
  height: number;
  hashDisplay: string;
  header: Hex;
  time: number;
  bits: number;
}

interface BlockWithTxFixture extends BlockFixture {
  txCount: number;
  tx: {
    index: number;
    txidLE: Hex;
    raw: Hex;
    legacy: Hex;
    hasWitness: boolean;
    firstInput: { prevTxid: Hex; prevVout: number };
    proof: Hex;
  };
  coinbase: { txidLE: Hex; legacy: Hex; proof: Hex };
}

export interface MainnetFixtures {
  legacyBlock: BlockWithTxFixture;
  segwitBlock: BlockWithTxFixture;
  chain: BlockFixture[];
  chainEpochStart: BlockFixture;
  retarget: { firstOfEpoch: BlockFixture; lastOfEpoch: BlockFixture; next: BlockFixture };
}

export const mainnet = JSON.parse(
  readFileSync(new URL("../fixtures/mainnet.json", import.meta.url), "utf8"),
) as MainnetFixtures;

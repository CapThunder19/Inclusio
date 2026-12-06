import type { Hex } from "viem";
import { NETWORK, keyFor, type Role } from "../config.js";
import { LocalChain } from "./local.js";
import { TachiChain } from "./tachi.js";
import type { Chain } from "./types.js";

export type { Chain, TxResult, WriteOptions } from "./types.js";

export function chainFor(privateKey: Hex, label: string): Chain {
  return NETWORK === "tachi" ? new TachiChain(privateKey, label) : new LocalChain(privateKey, label);
}

/** Chain client for one of the demo roles, keyed from .env (or local dev keys). */
export const chainForRole = (role: Role): Chain => chainFor(keyFor(role), role);

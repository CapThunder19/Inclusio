import { decodeErrorResult, type Abi, type Hex } from "viem";
import { abiOf, type ContractName } from "./artifacts.js";

const ALL: ContractName[] = [
  "TestSats",
  "BtcRelay",
  "BtcTxVerifier",
  "SpendGuard",
  "AgentRegistry",
  "EscrowLogic",
  "InclusionEscrow",
  "CoverLogic",
  "CoverSettlement",
  "CoverPool",
];

let errorAbi: Abi | undefined;

/** Custom errors of every Inclusio contract and library, so nested reverts decode by name. */
function allErrors(): Abi {
  if (!errorAbi) {
    const seen = new Set<string>();
    errorAbi = ALL.flatMap((n) =>
      abiOf(n).filter((e) => {
        if (e.type !== "error") return false;
        const key = `${e.name}(${e.inputs.map((i) => i.type).join(",")})`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }),
    );
  }
  return errorAbi;
}

export function decodeRevertData(data?: string, fallback?: string): string {
  if (!data || data === "0x") return fallback ?? "reverted";
  try {
    const d = decodeErrorResult({ abi: allErrors(), data: data as Hex });
    const args = (d.args ?? []).map((a) => String(a)).join(", ");
    return args ? `${d.errorName}(${args})` : d.errorName;
  } catch {
    return fallback ?? `reverted (${data.slice(0, 10)})`;
  }
}

/** Finds revert data anywhere in a (viem) error's cause chain. */
export function revertDataOf(err: unknown): Hex | undefined {
  let e: unknown = err;
  for (let depth = 0; e && depth < 10; depth++) {
    const data = (e as { data?: unknown }).data;
    if (typeof data === "string" && data.startsWith("0x")) return data as Hex;
    if (data && typeof data === "object" && typeof (data as { data?: unknown }).data === "string") {
      return (data as { data: Hex }).data;
    }
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

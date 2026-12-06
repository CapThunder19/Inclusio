import { cfg } from "../config.js";

export interface FeeSnapshot {
  /** sat/vB needed to make the next block, from live Bitcoin mainnet */
  nextBlock: number;
  /** sat/vB for roughly 3 and 6 blocks */
  in3: number;
  in6: number;
  source: string;
  live: boolean;
  at: number;
}

const FALLBACK: FeeSnapshot = { nextBlock: 12, in3: 8, in6: 5, source: "fallback", live: false, at: 0 };
let cached: FeeSnapshot | undefined;

/**
 * "Shadow mode": agents price blockspace from the live Bitcoin mainnet fee
 * market (Esplora fee estimates), while settlement runs on the local regtest
 * chain. INCLUSIO_FEE_OVERRIDE (sat/vB) pins the clearing rate for demos.
 */
export async function feeSnapshot(): Promise<FeeSnapshot> {
  const override = Number(process.env.INCLUSIO_FEE_OVERRIDE ?? "");
  if (override > 0) return { nextBlock: override, in3: override * 0.7, in6: override * 0.5, source: "override", live: false, at: Date.now() };
  if (cached && Date.now() - cached.at < 60_000) return cached;
  try {
    const res = await fetch(`${cfg.esplora}/fee-estimates`, { signal: AbortSignal.timeout(8000) });
    const est = (await res.json()) as Record<string, number>;
    cached = {
      nextBlock: est["1"] ?? FALLBACK.nextBlock,
      in3: est["3"] ?? FALLBACK.in3,
      in6: est["6"] ?? FALLBACK.in6,
      source: cfg.esplora,
      live: true,
      at: Date.now(),
    };
  } catch {
    cached = { ...FALLBACK, at: Date.now() };
  }
  return cached;
}

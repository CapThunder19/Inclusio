// Model-assisted decisions for the agents.
//
// At the judgment calls (should the buyer take this cover? should the
// underwriter pay a miner now, and how much?) the agent asks a language model for a
// decision in a fixed JSON shape. The model only chooses: every number it
// returns is clamped by the agent's own rules, and the on-chain SpendGuard
// still rejects anything outside the owner's limits. Without credentials,
// or if the call fails, the agent uses its rule-based decision instead.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

const MODEL = process.env.INCLUSIO_MODEL ?? "claude-opus-5-5";

/** On when INCLUSIO_LLM=on, or when an API key is present and INCLUSIO_LLM is not "off". */
export const llmEnabled = () => {
  const flag = (process.env.INCLUSIO_LLM ?? "").toLowerCase();
  if (flag === "off") return false;
  return flag === "on" || Boolean(process.env.ANTHROPIC_API_KEY);
};

let client: Anthropic | undefined;
const getClient = () => (client ??= new Anthropic());

const SYSTEM = `You are the decision module of an autonomous agent in Inclusio, a market for Bitcoin blockspace.
Buyers insure that a Bitcoin transaction confirms before a deadline block ("confirmation cover").
Underwriters sell that cover and can hire miners with "inclusion bounties" that pay only on a Bitcoin proof of inclusion.
Amounts are in sats. Fee rates are in sat/vB. Decide using only the facts given; be economically rational for the agent you act for.
Return the decision object and a one or two sentence reason a human operator can audit.`;

export interface Decision<T> {
  value: T;
  reason: string;
  by: "model" | "rules";
}

/**
 * Asks the model for a decision matching `schema`. Falls back to `rules`
 * (the agent's deterministic decision) when the model is off or fails.
 */
export async function decide<S extends z.ZodType>(
  role: string,
  schema: S,
  facts: Record<string, unknown>,
  rules: () => { value: z.infer<S>; reason: string },
): Promise<Decision<z.infer<S>>> {
  if (!llmEnabled()) return { ...rules(), by: "rules" };
  try {
    const response = await getClient().beta.messages.parse({
      model: MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(schema) },
      system: SYSTEM,
      messages: [
        {
          role: "user",
          content: `You act for the ${role}.\n\nFacts:\n${JSON.stringify(facts, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2)}`,
        },
      ],
    });
    if (response.stop_reason === "refusal" || !response.parsed_output) throw new Error(`no decision (${response.stop_reason})`);
    const out = response.parsed_output as z.infer<S> & { reason?: string };
    return { value: out, reason: out.reason ?? "", by: "model" };
  } catch (err) {
    const fallback = rules();
    const why = err instanceof Anthropic.APIError ? `API ${err.status}` : (err as Error).message;
    return { ...fallback, reason: `${fallback.reason} (rules used: ${why})`, by: "rules" };
  }
}

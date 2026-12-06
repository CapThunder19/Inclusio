// Model-assisted decisions for the agents.
//
// At the judgment calls (should the buyer take this cover? should the
// underwriter pay a miner now, and how much?) the agent asks a language model
// for a decision in a fixed JSON shape. The model only chooses: every number
// it returns is clamped by the agent's own rules, and the on-chain SpendGuard
// still rejects anything outside the owner's limits. Without credentials, or
// if the call fails or returns something invalid, the agent uses its
// rule-based decision instead.
//
// Providers: GEMINI_API_KEY (Google Gemini) or ANTHROPIC_API_KEY.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

type Provider = "gemini" | "anthropic";

function provider(): Provider | undefined {
  const flag = (process.env.INCLUSIO_LLM ?? "").toLowerCase();
  if (flag === "off") return undefined;
  if (process.env.GEMINI_API_KEY) return "gemini";
  if (process.env.ANTHROPIC_API_KEY || flag === "on") return "anthropic";
  return undefined;
}

export const llmEnabled = () => provider() !== undefined;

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

const factsText = (role: string, facts: Record<string, unknown>) =>
  `You act for the ${role}.\n\nFacts:\n${JSON.stringify(facts, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2)}`;

// ---------------------------------------------------------------------------
// Gemini (REST)

const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta";
let geminiModels: string[] | undefined;

/** GEMINI_MODEL, else the key's flash models (stable ones first), to fall through when one is busy. */
async function geminiCandidates(key: string): Promise<string[]> {
  if (geminiModels) return geminiModels;
  if (process.env.GEMINI_MODEL) return (geminiModels = [process.env.GEMINI_MODEL]);
  const res = await fetch(`${GEMINI_API}/models?pageSize=200`, { headers: { "x-goog-api-key": key } });
  if (!res.ok) throw new Error(`Gemini models: HTTP ${res.status}`);
  const { models = [] } = (await res.json()) as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
  const names = models
    .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((n) => /flash/.test(n) && !/image|tts|audio|live|embedding/.test(n));
  // Measured fastest for short decisions (~1.3s); slower "thinking" models come last.
  const preferred = ["gemini-flash-lite-latest", "gemini-2.5-flash", "gemini-3.1-flash-lite", "gemini-3.1-flash-lite-preview"];
  const rank = (n: string) => {
    const i = preferred.indexOf(n);
    return i >= 0 ? i : preferred.length + (/preview|exp/.test(n) ? 2 : 0) + (/latest/.test(n) ? 1 : 0);
  };
  names.sort((a, b) => rank(a) - rank(b));
  if (!names.length) throw new Error("no Gemini flash model available for this key");
  return (geminiModels = names.slice(0, 5));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function askGemini<S extends z.ZodType>(role: string, schema: S, facts: Record<string, unknown>): Promise<z.infer<S>> {
  const key = process.env.GEMINI_API_KEY!;
  const shape = JSON.stringify(z.toJSONSchema(schema));
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: `${SYSTEM}\nRespond with JSON only, matching this JSON Schema: ${shape}` }] },
    contents: [{ role: "user", parts: [{ text: factsText(role, facts) }] }],
    generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
  });
  let last = "";
  for (const model of await geminiCandidates(key)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${GEMINI_API}/models/${model}:generateContent`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": key },
          signal: AbortSignal.timeout(12_000),
          body,
        });
      } catch {
        last = `${model}: timed out`;
        break; // slow model: move on to the next one
      }
      if (res.status === 429 || res.status >= 500) {
        last = `${model}: HTTP ${res.status}`;
        await sleep(1500 * (attempt + 1));
        continue; // busy or rate-limited: retry, then try the next model
      }
      if (!res.ok) throw new Error(`Gemini ${model}: HTTP ${res.status} ${(await res.text()).slice(0, 160)}`);
      const out = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      const text = out.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
      const parsed = schema.safeParse(JSON.parse(text));
      if (!parsed.success) throw new Error(`Gemini returned an invalid decision: ${parsed.error.message.slice(0, 160)}`);
      return parsed.data;
    }
  }
  throw new Error(`Gemini busy (${last})`);
}

// ---------------------------------------------------------------------------
// Anthropic

let anthropic: Anthropic | undefined;

async function askAnthropic<S extends z.ZodType>(role: string, schema: S, facts: Record<string, unknown>): Promise<z.infer<S>> {
  anthropic ??= new Anthropic();
  const response = await anthropic.beta.messages.parse({
    model: process.env.INCLUSIO_MODEL ?? "claude-opus-5-5",
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(schema) },
    system: SYSTEM,
    messages: [{ role: "user", content: factsText(role, facts) }],
  });
  if (response.stop_reason === "refusal" || !response.parsed_output) throw new Error(`no decision (${response.stop_reason})`);
  return response.parsed_output as z.infer<S>;
}

// ---------------------------------------------------------------------------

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
  const p = provider();
  if (!p) return { ...rules(), by: "rules" };
  try {
    const out = (p === "gemini" ? await askGemini(role, schema, facts) : await askAnthropic(role, schema, facts)) as z.infer<S> & {
      reason?: string;
    };
    return { value: out, reason: out.reason ?? "", by: "model" };
  } catch (err) {
    const fallback = rules();
    const why = err instanceof Anthropic.APIError ? `API ${err.status}` : (err as Error).message;
    return { ...fallback, reason: `${fallback.reason} (rules used: ${why})`, by: "rules" };
  }
}

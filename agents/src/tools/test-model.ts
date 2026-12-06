// One sample decision through the configured language model, to check the key.
//   npx tsx src/tools/test-model.ts
import { z } from "zod";
import "../config.js"; // loads .env
import { decide, llmEnabled } from "../lib/reasoner.js";

if (!llmEnabled()) {
  console.log("no model configured: set GEMINI_API_KEY (or ANTHROPIC_API_KEY) in .env");
  process.exit(1);
}
const d = await decide(
  "underwriter agent: you lose the payout if the covered coins have not moved by the deadline block",
  z.object({ postBountyNow: z.boolean(), bountySats: z.number().int(), reason: z.string() }),
  { blocksLeftUntilDeadline: 3, payoutAtRisk: 50000, minerQuote: { bounty: 575 }, allowedBountyRange: [575, 25000] },
  () => ({ value: { postBountyNow: true, bountySats: 575, reason: "" }, reason: "rules" }),
);
console.log(JSON.stringify(d, null, 2));
console.log(d.by === "model" ? "\nmodel decisions are working" : "\nmodel call failed, the agents would use rules (see reason above)");

// The owner's own AI key and model, which every paid generation runs on.
//
// Readers no longer bring a key: they buy a plan (lib/billing/plan.ts) and the
// owner pays the AI bill. Lessons and quizzes run on the VPS generator, which
// holds its own copy of the key (tools/generator, ANTHROPIC_API_KEY); the job
// kinds still worked by this app (slide pictures, cheatsheets) use this one.
// The model is chosen here for both: the generator uses the model on the job
// row, which this app writes.

import { MODEL_RE } from "@/lib/ai/services";

export const HOUSE_SERVICE = "anthropic" as const;
export { HOUSE_LABEL } from "./labels";
const DEFAULT_MODEL = "claude-sonnet-5-5";

/** The key, or null when this server can't work jobs itself. Server-only. */
export function houseKey(): string | null {
  return process.env.ANTHROPIC_API_KEY?.trim() || null;
}

export function houseModel(): string {
  const model = process.env.GENERATION_MODEL?.trim();
  return model && MODEL_RE.test(model) ? model : DEFAULT_MODEL;
}

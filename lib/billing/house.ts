// The owner's own AI key and model, which every paid generation runs on.
//
// Readers no longer bring a key: they buy a plan (lib/billing/plan.ts) and the
// owner pays the AI bill. With GENERATOR_RUNNER=vps every job runs on the VPS
// generator, which holds the key (tools/generator, ANTHROPIC_API_KEY), and
// this server needs none; without it, this app works the jobs itself on this
// one. The model is chosen here either way: the generator uses the model on
// the job row, which this app writes.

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

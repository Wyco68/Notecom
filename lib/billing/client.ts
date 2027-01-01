"use client";

// The reader's plan, as the browser sees it: fetched once per page and shared
// by the Generate and Cheatsheet dialogs, the cheatsheet's step picker and the
// Account panel. Refreshed after a run is filed, since that spends one.

import type { Allowance, Plan } from "./plan";

export interface Billing {
  allowance: Allowance | null;
  plans: Plan[];
  /** card payments are set up on this server */
  stripe: boolean;
  /** jobs can be worked: on the VPS generator, or by this server with its key */
  serverRuns: boolean;
}

let cached: Promise<Billing | null> | null = null;

export function fetchBilling(refresh = false): Promise<Billing | null> {
  if (!cached || refresh) {
    cached = fetch("/api/billing", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Billing>) : null))
      .catch(() => null);
  }
  return cached;
}

/** "12 of 40 left this month" — what the plan line says. */
export function allowanceLine(a: Allowance): string {
  return `${a.remaining} of ${a.monthly} generation${a.monthly === 1 ? "" : "s"} left this month`;
}

// A reader's plan and what is left of it this month, and the plans on sale.
// Read as the reader (RLS); every number here comes from the database, which
// is also what refuses a job over the allowance (notes_enqueue_job, 0039).

import { createClient } from "@/lib/supabase/server";

export interface Allowance {
  plan: { id: string; name: string };
  monthly: number;
  used: number;
  remaining: number;
  /** when this month's count starts again (UTC month) */
  resetsAt: string;
  subscription: {
    status: "active" | "past_due" | "canceled";
    periodEnd: string;
    source: "stripe" | "manual";
  } | null;
  isAdmin: boolean;
}

export interface Plan {
  id: string;
  name: string;
  monthly: number;
  priceLabel: string | null;
  /** can be bought through Stripe Checkout here */
  purchasable: boolean;
}

export async function allowance(): Promise<Allowance | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("notes_generation_allowance");
  if (error) {
    console.error("[billing] allowance failed:", error.message);
    throw new Error("couldn't read your plan");
  }
  const row = (data as any[])?.[0];
  if (!row) return null;
  return {
    plan: { id: row.plan_id, name: row.plan_name },
    monthly: row.monthly,
    used: row.used,
    remaining: row.remaining,
    resetsAt: row.resets_at,
    subscription: row.status
      ? { status: row.status, periodEnd: row.period_end, source: row.source }
      : null,
    isAdmin: !!row.is_admin,
  };
}

export async function plans(stripeOn: boolean): Promise<Plan[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("notes_plans")
    .select("id,name,monthly_generations,price_label,stripe_price_id")
    .eq("active", true)
    .order("sort");
  if (error) {
    console.error("[billing] plans failed:", error.message);
    throw new Error("couldn't read the plans");
  }
  return (data ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    monthly: p.monthly_generations,
    priceLabel: p.price_label,
    purchasable: stripeOn && !!p.stripe_price_id,
  }));
}

/** The Stripe Price a plan is sold as, and the reader's Stripe customer if any. */
export async function checkoutInputs(planId: string): Promise<{ price: string | null; customer: string | null }> {
  const supabase = await createClient();
  const [plan, sub] = await Promise.all([
    supabase.from("notes_plans").select("stripe_price_id").eq("id", planId).eq("active", true).maybeSingle(),
    supabase.from("notes_subscriptions").select("stripe_customer_id").maybeSingle(),
  ]);
  return { price: plan.data?.stripe_price_id ?? null, customer: sub.data?.stripe_customer_id ?? null };
}

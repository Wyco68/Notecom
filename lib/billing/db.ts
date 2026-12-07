// The Stripe webhook's one way into the database: the notes_billing role
// (migration 0039), which may call notes_billing_apply and nothing else. A
// webhook carries no reader's session, and this app has no service key — so
// it gets a login of its own that can write exactly one thing, the way the
// VPS generator does (notes_generator, 0036).
//
// BILLING_DATABASE_URL: the role's connection string, through Supavisor's
// transaction pooler (port 6543) — serverless functions open and drop
// connections constantly.

import postgres from "postgres";

let sql: ReturnType<typeof postgres> | null = null;

function db() {
  if (!sql) {
    sql = postgres(process.env.BILLING_DATABASE_URL!, {
      max: 1,
      prepare: false, // transaction pooler
      idle_timeout: 20,
      connect_timeout: 10,
    });
  }
  return sql;
}

export async function applySubscription(input: {
  userId: string | null;
  price: string | null;
  status: string;
  periodEnd: Date;
  customer: string;
  subscription: string;
  eventAt: Date;
}): Promise<string> {
  const rows = await db()`
    select public.notes_billing_apply(
      ${input.userId}::uuid, ${input.price}, ${input.status}, ${input.periodEnd}::timestamptz,
      ${input.customer}, ${input.subscription}, ${input.eventAt}::timestamptz
    ) as result`;
  return String(rows[0]?.result ?? "");
}

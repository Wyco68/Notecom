import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createPortal, stripeReady, StripeError } from "@/lib/billing/stripe";
import { isResponse, requireUser } from "../../collab/route-helpers";

// Stripe's billing page for the reader's own subscription: card, plan, cancel.
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  if (!stripeReady()) return NextResponse.json({ error: "card payments aren't set up yet" }, { status: 503 });
  try {
    const supabase = await createClient();
    // RLS: the reader's own row only.
    const { data } = await supabase.from("notes_subscriptions").select("stripe_customer_id").maybeSingle();
    if (!data?.stripe_customer_id) {
      return NextResponse.json({ error: "you have no card subscription to manage" }, { status: 404 });
    }
    const url = await createPortal(data.stripe_customer_id, `${req.nextUrl.origin}/account`);
    return NextResponse.json({ url });
  } catch (err) {
    const message = err instanceof StripeError ? err.message : "couldn't open the billing page";
    if (!(err instanceof StripeError)) console.error("[billing] portal failed:", err);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

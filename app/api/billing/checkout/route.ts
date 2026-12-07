import { NextRequest, NextResponse } from "next/server";
import { checkoutInputs } from "@/lib/billing/plan";
import { createCheckout, stripeReady, StripeError } from "@/lib/billing/stripe";
import { isResponse, readJSON, requireUser } from "../../collab/route-helpers";

const PLAN = /^[a-z][a-z0-9-]{1,31}$/;

// Starts a subscription: a Stripe Checkout page for the plan, tied to the
// reader. Nothing changes here until Stripe's webhook says it was paid.
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  if (!stripeReady()) return NextResponse.json({ error: "card payments aren't set up yet" }, { status: 503 });
  const body = await readJSON(req);
  if (isResponse(body)) return body;
  const plan = String(body?.plan ?? "");
  if (!PLAN.test(plan)) return NextResponse.json({ error: "pick a plan" }, { status: 400 });
  try {
    const { price, customer } = await checkoutInputs(plan);
    if (!price) return NextResponse.json({ error: "that plan isn't sold online" }, { status: 404 });
    const origin = req.nextUrl.origin;
    const url = await createCheckout({
      userId: user.userId,
      price,
      customer,
      successUrl: `${origin}/account?billing=done`,
      cancelUrl: `${origin}/account?billing=cancelled`,
    });
    return NextResponse.json({ url });
  } catch (err) {
    const message = err instanceof StripeError ? err.message : "couldn't start the payment";
    if (!(err instanceof StripeError)) console.error("[billing] checkout failed:", err);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

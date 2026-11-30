import { NextRequest, NextResponse } from "next/server";
import { applySubscription } from "@/lib/billing/db";
import { retrieveSubscription, stripeReady, subscriptionFacts, verifyWebhook } from "@/lib/billing/stripe";

// Stripe's webhook. The one route with no reader session: middleware lets it
// through unauthenticated, so the signature is the whole of its trust — the
// body is believed only after verifyWebhook passes, and then it can write one
// subscription row through the notes_billing role (lib/billing/db.ts).
//
// Events (configure these on the endpoint in Stripe):
//   checkout.session.completed            a new subscription, tied to its reader
//   customer.subscription.created|updated|deleted
// Anything else is acknowledged and ignored.

export async function POST(req: NextRequest) {
  if (!stripeReady()) return NextResponse.json({ error: "not configured" }, { status: 503 });
  const raw = await req.text();
  if (raw.length > 512 * 1024) return NextResponse.json({ error: "too large" }, { status: 413 });
  if (!verifyWebhook(raw, req.headers.get("stripe-signature"), process.env.STRIPE_WEBHOOK_SECRET!)) {
    return NextResponse.json({ error: "bad signature" }, { status: 400 });
  }

  let event: any;
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "bad body" }, { status: 400 });
  }
  const eventAt = new Date(Number(event?.created) * 1000);
  if (Number.isNaN(eventAt.getTime())) return NextResponse.json({ error: "bad event" }, { status: 400 });

  try {
    let sub: any = null;
    let userId: string | null = null;
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data?.object;
        if (session?.mode !== "subscription" || typeof session?.subscription !== "string") break;
        sub = await retrieveSubscription(session.subscription);
        const ref = session.client_reference_id ?? session.metadata?.user_id;
        userId = typeof ref === "string" && /^[0-9a-f-]{36}$/i.test(ref) ? ref : null;
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        sub = event.data?.object;
        break;
      default:
        return NextResponse.json({ received: true });
    }
    if (!sub) return NextResponse.json({ received: true });

    const facts = subscriptionFacts(sub);
    if (!facts) return NextResponse.json({ error: "unreadable subscription" }, { status: 400 });
    const result = await applySubscription({
      userId: userId ?? facts.userId,
      price: facts.price,
      status: facts.status,
      periodEnd: facts.periodEnd,
      customer: facts.customer,
      subscription: facts.id,
      eventAt,
    });
    return NextResponse.json({ received: true, result });
  } catch (err: any) {
    // A 500 makes Stripe retry, which is what a database hiccup wants.
    console.error("[billing] webhook failed:", event?.type, err?.message);
    return NextResponse.json({ error: "couldn't apply the event" }, { status: 500 });
  }
}

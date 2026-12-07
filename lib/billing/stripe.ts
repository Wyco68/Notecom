// Stripe, over its REST API — Checkout to start a subscription, the Billing
// Portal to change or cancel it, and the webhook signature check. No SDK: these
// three calls and one HMAC are all this app needs.
//
// Environment (all three, or Stripe stays off and plans are granted by hand):
//   STRIPE_SECRET_KEY      sk_live_… / sk_test_…
//   STRIPE_WEBHOOK_SECRET  whsec_… for this app's /api/billing/webhook endpoint
//   BILLING_DATABASE_URL   the notes_billing role's connection string (lib/billing/db.ts)

import { createHmac, timingSafeEqual } from "node:crypto";

const API = "https://api.stripe.com/v1";

export function stripeReady(): boolean {
  return !!(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET && process.env.BILLING_DATABASE_URL);
}

export class StripeError extends Error {}

async function call(method: "GET" | "POST", path: string, params?: Record<string, string>): Promise<any> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      ...(params ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: params ? new URLSearchParams(params).toString() : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Stripe's message names parameters, not secrets; log it, show less.
    console.error("[billing] stripe", method, path, res.status, data?.error?.message);
    throw new StripeError("the payment service refused the request");
  }
  return data;
}

/** A Checkout page for a subscription to `price`, tied to this reader. */
export async function createCheckout(input: {
  userId: string;
  price: string;
  customer: string | null;
  successUrl: string;
  cancelUrl: string;
}): Promise<string> {
  const params: Record<string, string> = {
    mode: "subscription",
    "line_items[0][price]": input.price,
    "line_items[0][quantity]": "1",
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: input.userId,
    "metadata[user_id]": input.userId,
    // Every later event about the subscription carries the reader with it.
    "subscription_data[metadata][user_id]": input.userId,
    allow_promotion_codes: "true",
  };
  if (input.customer) params.customer = input.customer;
  const session = await call("POST", "/checkout/sessions", params);
  if (typeof session?.url !== "string") throw new StripeError("the payment service sent no checkout page");
  return session.url;
}

/** Stripe's own page for changing the card, the plan, or cancelling. */
export async function createPortal(customer: string, returnUrl: string): Promise<string> {
  const session = await call("POST", "/billing_portal/sessions", { customer, return_url: returnUrl });
  if (typeof session?.url !== "string") throw new StripeError("the payment service sent no billing page");
  return session.url;
}

export async function retrieveSubscription(id: string): Promise<any> {
  if (!/^sub_[A-Za-z0-9]+$/.test(id)) throw new StripeError("invalid subscription");
  return call("GET", `/subscriptions/${id}`);
}

/**
 * Checks a webhook's `Stripe-Signature` against the raw body: an HMAC-SHA256
 * of "<timestamp>.<body>" with the endpoint secret, within five minutes.
 */
export function verifyWebhook(raw: string, header: string | null, secret: string, now = Date.now()): boolean {
  if (!header) return false;
  let t = "";
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k === "t") t = v ?? "";
    else if (k === "v1" && v) sigs.push(v);
  }
  const ts = Number(t);
  if (!Number.isFinite(ts) || !sigs.length || Math.abs(now / 1000 - ts) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${raw}`, "utf8").digest();
  return sigs.some((s) => {
    const got = Buffer.from(s, "hex");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

/** What notes_billing_apply needs from a subscription object, across API versions. */
export function subscriptionFacts(sub: any): {
  id: string;
  customer: string;
  status: string;
  price: string | null;
  periodEnd: Date;
  userId: string | null;
} | null {
  const id = sub?.id;
  const customer = typeof sub?.customer === "string" ? sub.customer : sub?.customer?.id;
  const item = sub?.items?.data?.[0];
  // Moved from the subscription to its items in 2025 API versions.
  const end = Number(sub?.current_period_end ?? item?.current_period_end);
  if (typeof id !== "string" || typeof customer !== "string" || !Number.isFinite(end)) return null;
  const userId = sub?.metadata?.user_id;
  return {
    id,
    customer,
    status: String(sub?.status ?? ""),
    price: typeof item?.price?.id === "string" ? item.price.id : null,
    periodEnd: new Date(end * 1000),
    userId: typeof userId === "string" && /^[0-9a-f-]{36}$/i.test(userId) ? userId : null,
  };
}

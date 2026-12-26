// In-memory, fixed-window request counters, for the middleware and for route
// handlers that limit something finer than a path (the connector's tool
// calls, app/api/mcp). Each runtime keeps its own copy of `buckets`: the
// middleware one per Edge isolate, a route one per function instance.
//
// The honest caveat: Vercel's Edge Network runs many isolates across regions,
// each with its own copy, and a cold start resets one to empty — this is
// NOT a distributed guarantee, and a determined attacker spreading requests
// across edge locations sees a higher effective ceiling than the limits
// imply. It still meaningfully throttles the common case (a single
// script or browser hammering one endpoint from one connection, which lands
// on the same warm isolate), costs nothing, and needs no new infrastructure —
// this app has no Redis/KV provisioned. A guaranteed-global limit needs
// Vercel KV or Upstash and a deliberate decision to add that dependency.

interface Bucket {
  count: number;
  resetAt: number;
}

// Bounded so a flood of distinct identities (spoofed IPs hitting
// unauthenticated routes) can't grow this without limit between cold starts —
// FIFO eviction of the oldest tracked key once full, not a full clear, so
// well-behaved callers already mid-window don't get an unearned reset.
const MAX_TRACKED_KEYS = 5000;
const buckets = new Map<string, Bucket>();

/** `null` when the request is within budget; otherwise seconds until reset. */
export function rateLimit(key: string, limit: number, windowMs: number): number | null {
  const now = Date.now();
  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= now) {
    if (buckets.size >= MAX_TRACKED_KEYS) {
      const oldest = buckets.keys().next().value;
      if (oldest !== undefined) buckets.delete(oldest);
    }
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  existing.count++;
  return existing.count > limit ? Math.ceil((existing.resetAt - now) / 1000) : null;
}

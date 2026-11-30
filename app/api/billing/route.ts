import { NextRequest, NextResponse } from "next/server";
import { allowance, plans } from "@/lib/billing/plan";
import { stripeReady } from "@/lib/billing/stripe";
import { houseKey } from "@/lib/billing/house";
import { isResponse, requireUser } from "../collab/route-helpers";

// The reader's plan, what is left of it this month, and the plans on sale.
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  try {
    const stripe = stripeReady();
    const [mine, list] = await Promise.all([allowance(), plans(stripe)]);
    return NextResponse.json(
      {
        allowance: mine,
        plans: list,
        stripe,
        // Lessons and quizzes can run on the VPS without this server's key;
        // slide pictures and cheatsheets need it here.
        serverRuns: !!houseKey(),
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err.message ?? "couldn't read your plan" }, { status: 502 });
  }
}

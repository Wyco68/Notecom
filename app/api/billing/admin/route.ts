import { NextRequest, NextResponse } from "next/server";
import { rpc } from "@/lib/collab/folders";
import { errorResponse, isResponse, MAX_SHORT_TEXT_LENGTH, readJSON, requireUser } from "../../collab/route-helpers";

// Granting plans by hand, for readers who paid another way (PromptPay, cash).
// Admins only — the notes_admin_* functions refuse everyone else; this route
// just carries the call.

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  try {
    const rows = (await rpc("notes_admin_subscribers", { p_limit: 100, p_offset: 0 })) as any[];
    return NextResponse.json({
      subscribers: (rows ?? []).map((r) => ({
        username: r.username,
        plan: r.plan_id,
        status: r.status,
        periodEnd: r.current_period_end,
        source: r.source,
        used: r.used,
      })),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  const body = await readJSON(req);
  if (isResponse(body)) return body;
  const username = String(body?.username ?? "").trim();
  const plan = String(body?.plan ?? "");
  const months = Number(body?.months);
  if (!username || username.length > MAX_SHORT_TEXT_LENGTH) return NextResponse.json({ error: "enter a username" }, { status: 400 });
  if (!Number.isInteger(months) || months < 1 || months > 24) {
    return NextResponse.json({ error: "months must be 1 to 24" }, { status: 400 });
  }
  try {
    const until = await rpc("notes_admin_grant_plan", { p_username: username, p_plan: plan, p_months: months });
    return NextResponse.json({ ok: true, until });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  const username = (req.nextUrl.searchParams.get("username") ?? "").trim();
  if (!username || username.length > MAX_SHORT_TEXT_LENGTH) return NextResponse.json({ error: "enter a username" }, { status: 400 });
  try {
    const ended = await rpc("notes_admin_end_plan", { p_username: username });
    if (!ended) return NextResponse.json({ error: "no hand-granted plan for that user" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}

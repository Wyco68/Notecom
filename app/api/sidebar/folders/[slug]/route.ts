import { NextRequest, NextResponse } from "next/server";
import { placeFolder } from "@/lib/vault/sidebar";
import { isResponse, readJSON, requireUser } from "../../../collab/route-helpers";
import { sidebarError } from "../../helpers";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Where the reader keeps one folder: `group` (a group id, or null for the main
// list) and `hidden`. Only this reader's sidebar changes.
export async function PUT(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  const { slug } = await ctx.params;
  const body = await readJSON(req);
  if (isResponse(body)) return body;
  const group = body?.group ?? null;
  if (group !== null && (typeof group !== "string" || !UUID.test(group))) {
    return NextResponse.json({ error: "group not found" }, { status: 404 });
  }
  if (typeof body?.hidden !== "boolean") {
    return NextResponse.json({ error: "hidden must be true or false" }, { status: 400 });
  }
  try {
    await placeFolder(user.userId, decodeURIComponent(slug), { group, hidden: body.hidden });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return sidebarError(err);
  }
}

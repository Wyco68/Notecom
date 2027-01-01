import { NextRequest, NextResponse } from "next/server";
import { deleteGroup, updateGroup } from "@/lib/vault/sidebar";
import { isResponse, readJSON, requireUser } from "../../../collab/route-helpers";
import { sidebarError } from "../../helpers";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ error: "group not found" }, { status: 404 });
  const body = await readJSON(req);
  if (isResponse(body)) return body;
  try {
    await updateGroup(id, { name: body?.name, hidden: body?.hidden });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return sidebarError(err);
  }
}

// Deletes the group only: its folders return to the main list.
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ error: "group not found" }, { status: 404 });
  try {
    await deleteGroup(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return sidebarError(err);
  }
}

import { NextRequest, NextResponse } from "next/server";
import { joinByLink, linkPreview } from "@/lib/collab/links";
import { errorResponse, isResponse, requireUser } from "../../route-helpers";

// An invite link, from the side of the person who opened it. GET says where it
// leads (folder name, owner, role — nothing inside the folder); POST joins.
// Joining is a POST from the Join button, never a side effect of opening the
// URL, so a link pasted into a chat preview can't make anyone a member.

export async function GET(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  try {
    const { code } = await ctx.params;
    return NextResponse.json(await linkPreview(code));
  } catch (err: any) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  try {
    const { code } = await ctx.params;
    return NextResponse.json({ ok: true, ...(await joinByLink(code)) });
  } catch (err: any) {
    return errorResponse(err);
  }
}

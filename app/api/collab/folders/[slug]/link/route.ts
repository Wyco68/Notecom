import { NextRequest, NextResponse } from "next/server";
import { folderLink, folderLinks, revokeFolderLink, type LinkRole } from "@/lib/collab/links";
import { errorResponse, isResponse, readJSON, requireFolder, requireUser } from "../../../route-helpers";

// A folder's invite links, for its managers. GET reads the live ones; POST
// gets (or, with `reset`, replaces) the link for a role; DELETE turns it off.
// Who may do any of it is the database's call (notes_can_manage_folder).

const ROLES: LinkRole[] = ["viewer", "editor"];

export async function GET(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  try {
    const { slug } = await ctx.params;
    const folder = await requireFolder(slug, req.nextUrl.searchParams.get("owner") ?? undefined);
    if (isResponse(folder)) return folder;
    return NextResponse.json({ links: await folderLinks(folder.id) });
  } catch (err: any) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  try {
    const { slug } = await ctx.params;
    const body = await readJSON(req);
    if (isResponse(body)) return body;
    const role = (body?.role ?? "viewer") as LinkRole;
    if (!ROLES.includes(role)) return NextResponse.json({ error: "invalid role" }, { status: 400 });
    const folder = await requireFolder(slug, body?.owner);
    if (isResponse(folder)) return folder;
    const code = await folderLink(folder.id, role, body?.reset === true);
    return NextResponse.json({ ok: true, role, code });
  } catch (err: any) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  try {
    const { slug } = await ctx.params;
    const role = (req.nextUrl.searchParams.get("role") ?? "viewer") as LinkRole;
    if (!ROLES.includes(role)) return NextResponse.json({ error: "invalid role" }, { status: 400 });
    const folder = await requireFolder(slug, req.nextUrl.searchParams.get("owner") ?? undefined);
    if (isResponse(folder)) return folder;
    await revokeFolderLink(folder.id, role);
    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return errorResponse(err);
  }
}

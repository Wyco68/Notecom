import { NextRequest, NextResponse } from "next/server";
import { createGroup } from "@/lib/vault/sidebar";
import { isResponse, readJSON, requireUser } from "../../collab/route-helpers";
import { sidebarError } from "../helpers";

// A new folder group, empty until a folder is moved into it.
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  const body = await readJSON(req);
  if (isResponse(body)) return body;
  try {
    return NextResponse.json({ ok: true, group: await createGroup(body?.name) });
  } catch (err) {
    return sidebarError(err);
  }
}

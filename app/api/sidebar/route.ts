import { NextRequest, NextResponse } from "next/server";
import { readSidebar } from "@/lib/vault/sidebar";
import { sidebarError } from "./helpers";
import { isResponse, requireUser } from "../collab/route-helpers";

// The reader's own sidebar organisation: their folder groups, and where each
// folder sits (a group, hidden, or neither). See lib/vault/sidebar.ts.
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (isResponse(user)) return user;
  try {
    const res = NextResponse.json(await readSidebar());
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  } catch (err) {
    return sidebarError(err);
  }
}

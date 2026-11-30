import { NextResponse } from "next/server";
import { isSidebarError } from "@/lib/vault/sidebar";

/** A sidebar data-layer error as the app's usual { error } response. */
export function sidebarError(err: unknown) {
  if (isSidebarError(err)) return NextResponse.json({ error: err.message }, { status: err.status });
  console.error("[sidebar] request failed:", err);
  return NextResponse.json({ error: "something went wrong" }, { status: 500 });
}

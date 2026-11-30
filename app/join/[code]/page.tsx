import type { Metadata } from "next";
import JoinLink from "@/components/collab/JoinLink";

export const metadata: Metadata = { title: "Join a shared folder" };

// Where an invite link lands. Not behind the sign-in gate: someone without an
// account is exactly who a link is for. The page itself shows nothing about the
// folder until they are signed in (the preview RPC is never granted to anon);
// a signed-out visitor gets the two ways in, each coming straight back here.
export default async function JoinPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <JoinLink code={code} />;
}

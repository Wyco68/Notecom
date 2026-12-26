import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import AuthShell, { AuthFootLink } from "@/components/auth/AuthShell";
import ConnectForm from "@/components/auth/ConnectForm";
import { denial, parseAuthRequest } from "@/lib/oauth/grants";
import { sealingConfigured } from "@/lib/oauth/seal";

// The connector's authorization endpoint (lib/oauth, docs/architecture.md "The
// connector"). The request is checked here, before anyone types a password:
// an unknown client or an unregistered return address is shown and never
// redirected to; any other fault goes back to the client as an OAuth error.

export const metadata: Metadata = { title: "Connect to Notecom" };

// A registering app names itself, so the name proves nothing; where the code
// goes does. These are the return addresses of Claude's own apps and of
// clients on the reader's computer — anything else is said out loud.
const KNOWN_HOSTS = /^(claude\.ai|claude\.com|localhost|127\.0\.0\.1|\[::1\])$/;

async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const proto = h.get("x-forwarded-proto")?.split(",")[0].trim() ?? "https";
  return `${proto}://${host}`;
}

function Problem({ text }: { text: string }) {
  return (
    <AuthShell title="Can't connect" subtitle={text} footer={<AuthFootLink href="/vault">Back to notes</AuthFootLink>}>
      {null}
    </AuthShell>
  );
}

export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!sealingConfigured()) return <Problem text="The Notecom connector isn't set up on this server." />;
  const query = new URLSearchParams(
    Object.entries(await searchParams).flatMap(([k, v]) => (typeof v === "string" ? [[k, v] as [string, string]] : []))
  );
  const origin = await requestOrigin();
  const parsed = await parseAuthRequest(query, origin);
  if ("redirect" in parsed) redirect(parsed.redirect);
  if ("fatal" in parsed) return <Problem text={parsed.fatal} />;

  const target = new URL(parsed.ok.redirectUri);
  return (
    <ConnectForm
      clientName={parsed.ok.client.name}
      returnHost={target.host || target.protocol.replace(/:$/, "")}
      knownHost={KNOWN_HOSTS.test(target.hostname)}
      request={query.toString()}
      denyUrl={denial(parsed.ok, origin)}
    />
  );
}

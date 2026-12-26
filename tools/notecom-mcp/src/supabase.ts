// Stands in for lib/supabase/server.ts when the app's data layer runs inside
// this MCP server (tsconfig.json maps "@/lib/supabase/server" here).
//
// Same rule as the app: anon key only, as the signed-in user, so Row Level
// Security decides every read and write. The session is the one `npm run
// login` saved, not a browser cookie; supabase-js refreshes it and writes the
// rotated refresh token back through the file storage below.

import { createClient as createSupabase, type SupabaseClient } from "@supabase/supabase-js";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** Where the session lives: private to this OS user, never in the repo. */
export const SESSION_FILE =
  process.env.NOTECOM_SESSION_FILE ??
  path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "notecom", "mcp-session.json");

function envFromFile(): Record<string, string> {
  const file = path.join(REPO, ".env.local");
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

const fileEnv = envFromFile();
const URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? fileEnv.NEXT_PUBLIC_SUPABASE_URL;
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? fileEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/** The app's own address, for links to saved lessons. */
export const APP_URL = (process.env.NOTECOM_APP_URL ?? fileEnv.NOTECOM_APP_URL ?? "").replace(/\/+$/, "");

function readStore(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(SESSION_FILE, "utf8"));
  } catch {
    return {};
  }
}

function writeStore(data: Record<string, string>) {
  mkdirSync(path.dirname(SESSION_FILE), { recursive: true, mode: 0o700 });
  writeFileSync(SESSION_FILE, JSON.stringify(data), { mode: 0o600 });
  chmodSync(SESSION_FILE, 0o600);
}

const fileStorage = {
  getItem: (key: string) => readStore()[key] ?? null,
  setItem: (key: string, value: string) => writeStore({ ...readStore(), [key]: value }),
  removeItem: (key: string) => {
    const data = readStore();
    delete data[key];
    writeStore(data);
  },
};

export function clearSession() {
  rmSync(SESSION_FILE, { force: true });
}

export function collabEnabled(): boolean {
  return !!URL && !!ANON_KEY;
}

let client: SupabaseClient | null = null;

/** The one client this process uses, as the saved session's user. */
export async function createClient(): Promise<SupabaseClient> {
  if (!URL || !ANON_KEY) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are not set (repo .env.local)");
  }
  client ??= createSupabase(URL, ANON_KEY, {
    auth: { storage: fileStorage, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return client;
}

/** A client that keeps no session: the login script's password check. */
export function ephemeralClient(): SupabaseClient {
  if (!URL || !ANON_KEY) throw new Error("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are not set");
  return createSupabase(URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** The signed-in user, or null. Never throws. */
export async function currentUser() {
  if (!collabEnabled()) return null;
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    return data.user ?? null;
  } catch {
    return null;
  }
}

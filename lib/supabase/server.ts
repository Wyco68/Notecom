// Cookie-bound Supabase client for server code (route handlers, server
// components). Anon key only — this app holds no service-role key anywhere, so
// every query runs as the signed-in user and Row Level Security decides what
// comes back. See docs/collaboration.md.
//
// Client factories only: no queries, no business logic. Those live in
// lib/collab/*.
//
// A connector request (app/api/mcp) carries the reader's access token instead
// of a cookie. Inside withAccessToken() every createClient() sends that token
// as its Authorization header — supabase-js's supported "custom header" mode,
// in which auth.getUser() asks Supabase about the header's token — so the data
// layer runs unchanged, as that reader, under RLS.

import { AsyncLocalStorage } from "node:async_hooks";
import { createServerClient } from "@supabase/ssr";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export function collabEnabled(): boolean {
  return !!URL && !!ANON_KEY;
}

const accessToken = new AsyncLocalStorage<string>();

/** A client whose session lives in its own memory only, never in a cookie:
 *  it mints and refreshes the connector's sessions (lib/oauth/grants.ts),
 *  which must never be the browser's. */
export function detachedClient() {
  if (!URL || !ANON_KEY) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are not set");
  }
  return createPlainClient(URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** Runs `fn` as the reader whose Supabase access token this is. */
export function withAccessToken<T>(token: string, fn: () => Promise<T>): Promise<T> {
  return accessToken.run(token, fn);
}

export async function createClient() {
  if (!URL || !ANON_KEY) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are not set");
  }
  const token = accessToken.getStore();
  if (token) {
    return createPlainClient(URL, ANON_KEY, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }
  const store = await cookies();
  return createServerClient(URL, ANON_KEY, {
    cookies: {
      getAll() {
        return store.getAll();
      },
      setAll(list) {
        // Server components can't set cookies; the middleware refreshes the
        // session instead, so swallowing here is the documented pattern.
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {}
      },
    },
  });
}

/** The signed-in user, or null. Never throws — callers branch on null. */
export async function currentUser() {
  if (!collabEnabled()) return null;
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  return data.user ?? null;
}

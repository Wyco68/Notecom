// What a transport hands the shared tools (tools.ts, library.ts): who is
// signed in and how to sign in, where the app is, the lesson docs, and — on
// the stdio server only — the pictures of source files read on this machine.
// The tools themselves never know which transport they run under.

import type { Picture } from "@/lib/generate/runner";

export type Result = {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  isError?: boolean;
};

export const text = (t: string): Result => ({ content: [{ type: "text", text: t }] });
export const error = (t: string): Result => ({ content: [{ type: "text", text: t }], isError: true });

export interface Host {
  /** The app's address, for links to pictures in documents read as Markdown. */
  appUrl: string;
  /** null when someone is signed in; otherwise what to tell the agent. */
  signedIn(): Promise<Result | null>;
  /** notecom_status's answer. */
  status(): Promise<string>;
  /** One of the repo's docs/*.md, by file name. */
  readDoc(name: string): Promise<string>;
  /** Added to the lesson rules, for what this transport can't do. */
  rulesNote?: string;
  /** Source files read on this machine (stdio only). */
  sources?: {
    /** The pictures a source offers, by the file name a lesson places them under. */
    pictures(sourceId: string): Promise<Map<string, () => Promise<Picture>> | null>;
    /** Its lesson is saved: drop the staging copy. */
    done(sourceId: string): Promise<void>;
  };
}

/** A tool's failure as a result the agent reads, never a thrown protocol error. */
export function guard<A>(fn: (args: A) => Promise<Result>): (args: A) => Promise<Result> {
  return async (args) => {
    try {
      return await fn(args);
    } catch (err) {
      return error(err instanceof Error ? err.message : String(err));
    }
  };
}

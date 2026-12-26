// Signs this machine's Notecom MCP server in as you. Mirrors the app's own
// sign-in (app/api/auth/collab/route.ts): the password is checked first, then
// the code Supabase emails you mints the session. Run it yourself in a
// terminal — the password and code are typed here and never pass through
// Claude.
//
//   npm --prefix tools/notecom-mcp run login
//   npm --prefix tools/notecom-mcp run logout

import readline from "readline";
import { clearSession, createClient, currentUser, ephemeralClient, SESSION_FILE } from "./supabase";

function ask(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // Echo the prompt, swallow every typed character.
      (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
        if (s.startsWith(question)) process.stdout.write(question);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

function fail(message: string): never {
  console.error(`✗ ${message}`);
  process.exit(1);
}

async function main() {
  if (process.argv.includes("--logout")) {
    const supabase = await createClient();
    await supabase.auth.signOut({ scope: "local" }).catch(() => {});
    clearSession();
    console.log("✓ signed out — the Notecom MCP server can no longer act as you");
    return;
  }

  const existing = await currentUser();
  if (existing) {
    const again = await ask(`Already signed in as ${existing.email}. Sign in again? [y/N] `);
    if (!/^y/i.test(again)) return;
  }

  const email = await ask("Notecom email: ");
  const password = await ask("Password: ", true);
  if (!email || !password) fail("email and password are required");

  const check = ephemeralClient();
  const { error: pwError } = await check.auth.signInWithPassword({ email, password });
  if (pwError) fail("invalid email or password");
  await check.auth.signOut({ scope: "local" }).catch(() => {});

  const supabase = await createClient();
  const { error: otpError } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
  if (otpError) fail(`could not send the verification code: ${otpError.message}`);

  const token = await ask("Code from the email: ");
  if (!/^\d{4,10}$/.test(token)) fail("that is not the emailed code");
  const { data, error } = await supabase.auth.verifyOtp({ email, token, type: "email" });
  if (error || !data.session) fail("the code is wrong or expired — run login again");

  console.log(`✓ signed in as ${data.user?.email}`);
  console.log(`  session saved to ${SESSION_FILE} (readable by you only)`);
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));

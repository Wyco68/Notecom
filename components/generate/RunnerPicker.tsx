"use client";

import { useEffect, useState } from "react";
import { PLAN_RUNNER, preferredRunner, setPreferredRunner, clearLegacyKeys, type Runner } from "@/lib/ai/client";
import { allowanceLine, fetchBilling, type Billing } from "@/lib/billing/client";
import { HOUSE_LABEL } from "@/lib/billing/labels";

export interface RunnerChoice {
  /** "claude-code" or the reader's plan */
  runner: Runner;
  /** set when the plan runs it */
  web: { service: typeof PLAN_RUNNER; label: string } | null;
  /** everything the chosen runner needs is in place */
  ready: boolean;
}

/** Who writes the document: Claude Code on this computer (the reader's own
 *  Claude subscription, on their own machine), or Notecom on the reader's
 *  plan — the owner's AI key, a number of generations a month. */
export default function RunnerPicker({
  cli,
  onSignIn,
  onChange,
}: {
  /** what the local Claude Code CLI can do; undefined while still checking */
  cli: { installed?: boolean; signedIn?: boolean };
  onSignIn: () => void;
  onChange: (choice: RunnerChoice) => void;
}) {
  const cliAvailable = cli.installed !== false;
  const [runner, setRunner] = useState<Runner>(() => preferredRunner() ?? (cliAvailable ? "claude-code" : PLAN_RUNNER));
  const [billing, setBilling] = useState<Billing | null | undefined>(undefined);

  useEffect(() => {
    clearLegacyKeys();
    fetchBilling(true).then(setBilling);
  }, []);

  useEffect(() => {
    if (cli.installed === false && runner === "claude-code") setRunner(PLAN_RUNNER);
  }, [cli.installed, runner]);

  const left = billing?.allowance?.remaining ?? 0;
  useEffect(() => {
    if (runner === PLAN_RUNNER) {
      onChange({ runner, web: { service: PLAN_RUNNER, label: HOUSE_LABEL }, ready: left > 0 });
    } else {
      onChange({ runner, web: null, ready: !!cli.installed && cli.signedIn !== false });
    }
  }, [runner, left, cli.installed, cli.signedIn, onChange]);

  function pick(value: Runner) {
    setRunner(value);
    setPreferredRunner(value);
  }

  const a = billing?.allowance ?? null;

  return (
    <div className="space-y-3 border-t border-line pt-4">
      {cliAvailable && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <label htmlFor="gen-runner" className="text-sm text-muted">
            Runs with
          </label>
          <select
            id="gen-runner"
            value={runner}
            onChange={(e) => pick(e.target.value as Runner)}
            className="ui-field w-auto min-w-[15rem] py-1.5 font-medium"
          >
            <option value="claude-code">Claude Code · this computer</option>
            <option value={PLAN_RUNNER}>{HOUSE_LABEL} · your plan</option>
          </select>
        </div>
      )}

      {runner === "claude-code" && cli.signedIn === false && (
        <p className="flex items-center justify-between gap-3 text-sm text-warn">
          Claude Code is signed out.
          <button onClick={onSignIn} className="ui-btn ui-btn-sm ui-btn-text">
            Sign in
          </button>
        </p>
      )}

      {runner === PLAN_RUNNER &&
        (billing === undefined ? (
          <div className="h-5 w-48 animate-pulse rounded bg-ink/[0.05]" />
        ) : !a ? (
          <p className="text-sm text-warn">Couldn&apos;t read your plan. Reload to try again.</p>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
            <span className={a.remaining > 0 ? "text-muted" : "text-warn"}>
              {a.plan.name} plan · {allowanceLine(a)}
            </span>
            {(a.remaining === 0 || a.plan.id === "free") && (
              <a href="/account#plan" className="ui-btn ui-btn-xs ui-btn-text">
                {a.remaining === 0 ? "Get more" : "Upgrade"}
              </a>
            )}
          </div>
        ))}
    </div>
  );
}

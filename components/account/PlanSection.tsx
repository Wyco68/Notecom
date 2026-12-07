"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/components/toast/ToastProvider";
import ConfirmModal from "@/components/modals/ConfirmModal";
import { allowanceLine, fetchBilling, type Billing } from "@/lib/billing/client";

const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/**
 * The reader's plan: what is left this month, what can be bought, and the
 * way to Stripe's own page for a card subscription. Generation runs on the
 * owner's AI key; this is how readers pay for it.
 */
export default function PlanSection() {
  const toast = useToast();
  const [billing, setBilling] = useState<Billing | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => setBilling(await fetchBilling(true)), []);
  useEffect(() => {
    load();
    // Back from Stripe Checkout: the webhook may land a moment after the page.
    const back = new URLSearchParams(window.location.search).get("billing");
    if (back === "done") {
      toast.success("Payment received. Your plan updates in a moment.");
      const again = setTimeout(load, 4000);
      return () => clearTimeout(again);
    }
  }, [load, toast]);

  async function go(path: string, body?: object) {
    setBusy(path);
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data.error ?? "couldn't open the payment page");
      window.location.assign(data.url);
    } catch (err: any) {
      toast.error(err.message);
      setBusy(null);
    }
  }

  if (billing === undefined) return <div className="h-16 animate-pulse rounded-lg bg-ink/[0.04]" />;
  const a = billing?.allowance;
  if (!billing || !a) return <p className="ui-empty">Couldn&apos;t read your plan. Reload to try again.</p>;

  const sub = a.subscription;
  const live = sub && sub.status !== "canceled" && new Date(sub.periodEnd) > new Date();
  const forSale = billing.plans.filter((p) => p.id !== "free" && p.id !== a.plan.id);

  return (
    <div id="plan">
      <p className="text-sm font-medium text-ink">{a.plan.name}</p>
      <p className="mt-0.5 text-sm text-muted">
        {allowanceLine(a)} · resets {date(a.resetsAt)}
      </p>
      {live && sub && (
        <p className="mt-0.5 text-xs text-muted">
          {sub.source === "stripe"
            ? sub.status === "past_due"
              ? `Payment failed — update your card before ${date(sub.periodEnd)}.`
              : `Renews ${date(sub.periodEnd)}.`
            : `Paid until ${date(sub.periodEnd)}.`}
        </p>
      )}

      {sub?.source === "stripe" && billing.stripe && (
        <button
          onClick={() => go("/api/billing/portal")}
          disabled={!!busy}
          className="ui-btn ui-btn-sm ui-btn-secondary mt-3"
        >
          {busy === "/api/billing/portal" ? "Opening..." : "Manage billing"}
        </button>
      )}

      {!live && forSale.length > 0 && (
        <div className="mt-4 space-y-2">
          {forSale.map((p) => (
            <div key={p.id} className="ui-card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink">{p.name}</p>
                <p className="text-xs text-muted">
                  {p.monthly} generations a month{p.priceLabel ? ` · ${p.priceLabel}` : ""}
                </p>
              </div>
              {p.purchasable ? (
                <button
                  onClick={() => go("/api/billing/checkout", { plan: p.id })}
                  disabled={!!busy}
                  className="ui-btn ui-btn-sm ui-btn-primary shrink-0"
                >
                  {busy === "/api/billing/checkout" ? "Opening..." : "Subscribe"}
                </button>
              ) : (
                <span className="text-xs text-muted">Ask the owner to activate it</span>
              )}
            </div>
          ))}
        </div>
      )}

      {a.isAdmin && <PlanAdmin plans={billing.plans.filter((p) => p.id !== "free")} />}
    </div>
  );
}

/** Owner only: give a plan to someone who paid another way, and see who has one. */
function PlanAdmin({ plans }: { plans: Billing["plans"] }) {
  const toast = useToast();
  const [rows, setRows] = useState<any[] | null>(null);
  const [username, setUsername] = useState("");
  const [plan, setPlan] = useState(plans[0]?.id ?? "");
  const [months, setMonths] = useState(1);
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/billing/admin", { cache: "no-store" });
    if (res.ok) setRows((await res.json()).subscribers ?? []);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function grant() {
    setBusy(true);
    try {
      const res = await fetch("/api/billing/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), plan, months }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "couldn't give the plan");
      toast.success(`${username.trim()} has ${plan} until ${date(data.until)}.`);
      setUsername("");
      load();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function end(name: string) {
    setBusy(true);
    try {
      const res = await fetch(`/api/billing/admin?username=${encodeURIComponent(name)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "couldn't end the plan");
      toast.success(`Ended ${name}'s plan.`);
      load();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(false);
      setEnding(null);
    }
  }

  return (
    <div className="mt-6 border-t border-line pt-5">
      <p className="mb-1 text-sm font-medium text-ink">Give a plan</p>
      <p className="mb-3 text-xs text-muted">For someone who paid you another way. Adds months to a plan you gave before.</p>
      <div className="flex flex-wrap gap-2">
        <input
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="Username"
          aria-label="Username"
          className="ui-field ui-field-sm min-w-0 flex-1 basis-40"
        />
        <select value={plan} onChange={(e) => setPlan(e.target.value)} aria-label="Plan" className="ui-field ui-field-sm w-auto">
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select
          value={months}
          onChange={(e) => setMonths(Number(e.target.value))}
          aria-label="Months"
          className="ui-field ui-field-sm w-auto"
        >
          {[1, 2, 3, 6, 12].map((m) => (
            <option key={m} value={m}>
              {m} {m === 1 ? "month" : "months"}
            </option>
          ))}
        </select>
        <button onClick={grant} disabled={busy || !username.trim() || !plan} className="ui-btn ui-btn-sm ui-btn-primary">
          Give plan
        </button>
      </div>

      {rows && rows.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-muted">
              <tr>
                <th className="py-1.5 pr-3 font-medium">User</th>
                <th className="py-1.5 pr-3 font-medium">Plan</th>
                <th className="py-1.5 pr-3 font-medium">Until</th>
                <th className="py-1.5 pr-3 font-medium">Used</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.username} className="border-t border-line">
                  <td className="py-1.5 pr-3 text-ink">{r.username}</td>
                  <td className="py-1.5 pr-3 text-ink-2">
                    {r.plan} · {r.source === "stripe" ? "card" : "by hand"}
                    {r.status !== "active" ? ` · ${r.status.replace("_", " ")}` : ""}
                  </td>
                  <td className="py-1.5 pr-3 text-ink-2" data-numeric>{date(r.periodEnd)}</td>
                  <td className="py-1.5 pr-3 text-ink-2" data-numeric>{r.used}</td>
                  <td className="py-1.5 text-right">
                    {r.source === "manual" && r.status === "active" && (
                      <button onClick={() => setEnding(r.username)} className="ui-btn ui-btn-xs ui-btn-ghost">
                        End
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {ending && (
        <ConfirmModal
          title="End plan"
          message={`End ${ending}'s plan now? They go back to the free allowance at once.`}
          confirmLabel="End plan"
          busyLabel="Ending..."
          busy={busy}
          onConfirm={() => end(ending)}
          onCancel={() => setEnding(null)}
        />
      )}
    </div>
  );
}

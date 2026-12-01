"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { RefreshCcw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { BOOTSTRAP_KEY, type BootstrapData } from "@/lib/queries";
import {
  refreshPricesForIngredientAction,
  type RefreshPricesResult,
} from "@/app/settings/actions";

type State =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "done" }
  | { kind: "timeout" }
  | { kind: "error"; message: string };

// Small button for the expanded ingredient row. Mirrors the Settings
// "Refresh prices now" flow but scopes the Apify run to this one
// ingredient, so the dataset comes back fast and doesn't mark every
// other code out-of-stock.
export function RefreshIngredientPricesButton({
  ingredientId,
}: {
  ingredientId: string;
}) {
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<State>({ kind: "idle" });
  const qc = useQueryClient();
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const timeoutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearTimers() {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (timeoutTimerRef.current) {
      clearTimeout(timeoutTimerRef.current);
      timeoutTimerRef.current = null;
    }
  }

  useEffect(() => clearTimers, []);

  function latestFetchedAtForThisIngredient(): string | null {
    const bootstrap = qc.getQueryData<BootstrapData>(BOOTSTRAP_KEY);
    const rows = bootstrap?.prices ?? [];
    let best: string | null = null;
    for (const r of rows) {
      if (r.ingredient_id !== ingredientId) continue;
      if (!best || r.fetched_at > best) best = r.fetched_at;
    }
    return best;
  }

  function onClick() {
    clearTimers();
    setState({ kind: "idle" });
    startTransition(async () => {
      const r: RefreshPricesResult =
        await refreshPricesForIngredientAction(ingredientId);
      if (!r.ok) {
        setState({ kind: "error", message: r.error });
        return;
      }
      const referenceIso = latestFetchedAtForThisIngredient();
      setState({ kind: "waiting" });

      // Poll bootstrap every 5s for up to 2 minutes. Scoped runs come
      // back faster than the full refresh so we poll a bit more
      // aggressively.
      pollTimerRef.current = setInterval(async () => {
        await qc.refetchQueries({ queryKey: BOOTSTRAP_KEY });
        const newest = latestFetchedAtForThisIngredient();
        if (newest && (!referenceIso || newest > referenceIso)) {
          clearTimers();
          setState({ kind: "done" });
        }
      }, 5_000);
      timeoutTimerRef.current = setTimeout(() => {
        clearTimers();
        setState((prev) =>
          prev.kind === "waiting" ? { kind: "timeout" } : prev,
        );
      }, 120_000);
    });
  }

  const busy = pending || state.kind === "waiting";

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <button
        type="button"
        onClick={onClick}
        disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] text-xs px-3 py-1 hover:bg-[var(--surface-muted)] disabled:opacity-60 transition-colors"
      >
        <RefreshCcw size={12} className={busy ? "animate-spin" : ""} />
        {busy ? "Refreshing…" : "Refresh prices"}
      </button>
      {state.kind === "waiting" && (
        <span className="text-xs italic text-[var(--muted)]">
          Running — usually 30–60 s.
        </span>
      )}
      {state.kind === "done" && (
        <span className="text-xs text-[var(--sage)]">Updated.</span>
      )}
      {state.kind === "timeout" && (
        <span className="text-xs text-amber-700">
          Still running — reload later.
        </span>
      )}
      {state.kind === "error" && (
        <span className="text-xs text-red-600">{state.message}</span>
      )}
    </div>
  );
}

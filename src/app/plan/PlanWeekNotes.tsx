"use client";

import { useEffect, useRef, useState } from "react";
import { NotebookPen } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  planNotesKey,
  usePlanWeekNotes,
} from "@/lib/queries";
import { setPlanWeekNotesAction } from "./actions";

// Freeform scratchpad per plan week. Debounced auto-save at 1s after
// the last keystroke; the parent keys this component on weekStartIso
// so navigating to a different week remounts with that week's notes.
export function PlanWeekNotes({
  weekStartIso,
  seededNotes,
}: {
  weekStartIso: string;
  // Set when this is the household's current week (bootstrap seeded the
  // value and the query has initialData). Undefined for other weeks —
  // the query will lazy-fetch.
  seededNotes: string | undefined;
}) {
  const query = usePlanWeekNotes(weekStartIso, seededNotes);
  const serverValue = query.data ?? "";
  const [draft, setDraft] = useState(serverValue);
  // While the user hasn't typed, keep the textarea in sync with the
  // server value — covers the "navigated to a new week, async fetch
  // just resolved" case. Once they've touched it, their draft wins
  // until they navigate away (this component unmounts via parent key).
  const touchedRef = useRef(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const qc = useQueryClient();

  useEffect(() => {
    if (!touchedRef.current) setDraft(serverValue);
  }, [serverValue]);

  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    },
    [],
  );

  function onChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const next = e.target.value;
    touchedRef.current = true;
    setDraft(next);
    setStatus("saving");
    setErrorMsg(null);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      const result = await setPlanWeekNotesAction(weekStartIso, next);
      if (!result.ok) {
        setStatus("error");
        setErrorMsg(result.error);
        return;
      }
      // Persist to the query cache so other components / week-nav
      // bounces don't re-fetch and clobber.
      qc.setQueryData(planNotesKey(weekStartIso), next);
      setStatus("saved");
    }, 1_000);
  }

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-sm w-full max-w-xl">
      <div className="flex items-center justify-between gap-3 px-4 pt-4">
        <div className="flex items-center gap-2 min-w-0">
          <NotebookPen size={16} className="text-[var(--accent)] shrink-0" />
          <h2 className="font-serif text-base text-[var(--foreground)]">
            Notes
          </h2>
        </div>
        <SaveStatusLabel status={status} errorMsg={errorMsg} />
      </div>
      <div className="px-3 pb-3 pt-2">
        <textarea
          value={draft}
          onChange={onChange}
          placeholder="Anything to remember for this week…"
          rows={4}
          className="w-full resize-y rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm leading-6 focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 focus:border-[var(--accent)]"
        />
      </div>
    </section>
  );
}

function SaveStatusLabel({
  status,
  errorMsg,
}: {
  status: "idle" | "saving" | "saved" | "error";
  errorMsg: string | null;
}) {
  if (status === "saving") {
    return (
      <span className="text-xs italic text-[var(--muted)]">Saving…</span>
    );
  }
  if (status === "saved") {
    return <span className="text-xs text-[var(--sage)]">Saved</span>;
  }
  if (status === "error") {
    return (
      <span className="text-xs text-red-600" title={errorMsg ?? ""}>
        Error saving
      </span>
    );
  }
  return null;
}

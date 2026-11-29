"use client";

import { useState, useTransition } from "react";
import type { ListMode } from "@/lib/types";
import { setListModeAction } from "@/app/plan/actions";

export type ListModeRow = {
  name: string;
  mode: ListMode;
};

const LABEL: Record<ListMode, string> = {
  standing: "Standing",
  rotation: "Rotation",
};

export function ListModeManager({ rows }: { rows: ListModeRow[] }) {
  const [modes, setModes] = useState<Map<string, ListMode>>(
    () => new Map(rows.map((r) => [r.name, r.mode])),
  );
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function onChange(listName: string, mode: ListMode) {
    setModes((prev) => {
      const next = new Map(prev);
      next.set(listName, mode);
      return next;
    });
    setError(null);
    startTransition(async () => {
      const result = await setListModeAction(listName, mode);
      if (!result.ok) setError(result.error);
    });
  }

  return (
    <div className="space-y-1">
      <ul className="space-y-1">
        {rows.map((row) => (
          <li
            key={row.name}
            className="flex items-center gap-2 rounded-lg bg-[var(--surface-muted)] border border-[var(--border)] p-2"
          >
            <span className="text-sm text-[var(--foreground)] font-medium flex-1 truncate">
              {row.name}
            </span>
            <select
              value={modes.get(row.name) ?? row.mode}
              onChange={(e) => onChange(row.name, e.target.value as ListMode)}
              className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-xs text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 focus:border-[var(--accent)]"
              title="How the list behaves on the Plan tab"
            >
              <option value="standing">{LABEL.standing}</option>
              <option value="rotation">{LABEL.rotation}</option>
            </select>
          </li>
        ))}
      </ul>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

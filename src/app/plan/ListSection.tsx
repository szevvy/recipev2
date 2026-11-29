"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ChevronDown, Plus, Sparkles } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { paletteColor } from "@/lib/category-palette";
import {
  BOOTSTRAP_KEY,
  useInvalidateBootstrap,
  type BootstrapData,
} from "@/lib/queries";
import type {
  CategoryMetaRow,
  Ingredient,
  ShoppingItemState,
  ShoppingItemWithIngredient,
} from "@/lib/types";
import { setStapleStateAction } from "@/app/shopping/actions";
import { StatePicker } from "@/app/shopping/StatePicker";
import { IngredientPricesDetail } from "@/components/IngredientPricesDetail";
import { PriceChips } from "@/components/PriceChips";
import type { ListMode } from "@/lib/types";
import { addOrCreateListMemberAction, setListPickAction } from "./actions";
import { QuantityPickerModal } from "./QuantityPickerModal";

export type ListMemberView = {
  ingredient_id: string;
  name: string;
  group_name: string | null;
  state: ShoppingItemState;
  last_purchased_at: string | null;
  linked_recipe_id: string | null;
  // Quantity currently on the shopping list from non-staple sources (meal,
  // manual, recipe). Null when nothing else needs it. Shown as "1 already
  // on list" so the user doesn't flag the same thing twice.
  on_list_quantity: string | null;
};

// Terse "last bought" badge. Keeps the row scannable:
//   today · yest · 3d · 2w · 3mo · 1y
//
// Compares *local* calendar days (midnight-to-midnight in the user's
// timezone) so a 11pm purchase doesn't read as "today" the next morning
// when the server happens to write the UTC timestamp.
function formatLastPurchased(iso: string): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const now = new Date();
  const thenDay = new Date(then.getFullYear(), then.getMonth(), then.getDate());
  const nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((nowDay.getTime() - thenDay.getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yest";
  if (days < 7) return `${days}d`;
  if (days < 28) {
    const weeks = Math.floor(days / 7);
    const rem = days % 7;
    return rem > 0 ? `${weeks}w ${rem}d` : `${weeks}w`;
  }
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo`;
  const years = Math.floor(days / 365);
  return `${years}y`;
}

const UNGROUPED = "__ungrouped__";

// One collapsible card per user-defined ingredient list (Staples, Dessert,
// Camping, etc.). Members render grouped by shopping category with a shared
// state picker — toggling to_buy/have creates the backing shopping_items row.
//
// Rotation lists add a leading checkbox per member tied to the plan tab's
// currently-visible week: unticked members are greyed and don't participate
// in the shopping list, ticked members show the usual state picker.
export function ListSection({
  listName,
  members,
  categoryMeta,
  defaultOpen = false,
  mode = "standing",
  weekStartIso,
  pickedIngredientIds,
}: {
  listName: string;
  members: ListMemberView[];
  categoryMeta: CategoryMetaRow[];
  defaultOpen?: boolean;
  mode?: ListMode;
  weekStartIso?: string;
  pickedIngredientIds?: string[];
}) {
  const [open, setOpen] = useState(defaultOpen);
  const pickedSet = new Set(pickedIngredientIds ?? []);
  if (members.length === 0) return null;

  // For rotation lists only picked members contribute to the "needs
  // reviewing / to_buy / have" summary counts and the shopping list.
  const effectiveMembers =
    mode === "rotation"
      ? members.filter((m) => pickedSet.has(m.ingredient_id))
      : members;
  const notReviewed = effectiveMembers.filter((m) => m.state === "not_checked").length;
  const toBuy = effectiveMembers.filter((m) => m.state === "to_buy").length;
  // Count items the user has ticked-bought in the shopping list as "have"
  // for the list-card summary so the totals match the visible row count
  // mid-shop. Without this a ticked row vanishes from every bucket and
  // the summary stops adding up.
  const have = effectiveMembers.filter(
    (m) => m.state === "have" || m.state === "bought",
  ).length;

  const metaByName = new Map<string, CategoryMetaRow>();
  for (const m of categoryMeta) metaByName.set(m.name, m);

  const byGroup = new Map<string, ListMemberView[]>();
  for (const m of members) {
    const key = m.group_name ?? UNGROUPED;
    const bucket = byGroup.get(key) ?? [];
    bucket.push(m);
    byGroup.set(key, bucket);
  }
  for (const bucket of byGroup.values()) {
    bucket.sort((a, b) => a.name.localeCompare(b.name));
  }
  const groupKeys = Array.from(byGroup.keys()).sort((a, b) => {
    if (a === UNGROUPED) return 1;
    if (b === UNGROUPED) return -1;
    const sa = metaByName.get(a)?.sort_order ?? 1_000_000;
    const sb = metaByName.get(b)?.sort_order ?? 1_000_000;
    if (sa !== sb) return sa - sb;
    return a.localeCompare(b);
  });

  return (
    <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-sm w-full max-w-xl">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={
          "w-full flex items-center justify-between gap-3 p-4 text-left hover:bg-[var(--surface-muted)] transition-colors " +
          (open ? "rounded-t-2xl" : "rounded-2xl")
        }
      >
        {/* Fixed height on the inline row means ticking the first
            rotation pick (summary flips from empty to "1 to review")
            never shifts anything below. items-center keeps the icon,
            name, and summary properly aligned vertically. */}
        <div className="flex items-center gap-3 min-w-0 h-6">
          <Sparkles size={16} className="text-[var(--accent)] shrink-0" />
          <span className="font-serif text-base text-[var(--foreground)] truncate shrink-0">
            {listName}
          </span>
          <span className="text-xs text-[var(--muted)] truncate">
            {notReviewed > 0 && (
              <span className="text-red-600 font-medium">{notReviewed} to review</span>
            )}
            {notReviewed > 0 && (toBuy > 0 || have > 0) && <span> · </span>}
            {toBuy > 0 && <span className="text-[var(--accent)]">{toBuy} to buy</span>}
            {toBuy > 0 && have > 0 && <span> · </span>}
            {have > 0 && <span className="text-[var(--sage)]">{have} have</span>}
          </span>
        </div>
        <ChevronDown
          size={16}
          className={
            "text-[var(--muted)] shrink-0 transition-transform " +
            (open ? "rotate-180" : "")
          }
        />
      </button>
      {open && (
        <div className="px-3 pb-3 border-t border-[var(--border)]/60 pt-2 space-y-3">
          {groupKeys.map((key) => {
            const label = key === UNGROUPED ? "Other" : key;
            const bucket = byGroup.get(key) ?? [];
            const color = paletteColor(metaByName.get(key)?.color ?? null);
            const headerStyle = color
              ? { backgroundColor: color.chipBg, color: color.chipText }
              : undefined;
            const ulStyle = color
              ? { backgroundColor: `${color.chipBg}30` }
              : undefined;
            return (
              <section key={key} className="space-y-1">
                <h4
                  className={
                    "inline-flex items-center font-serif text-xs uppercase tracking-wide px-2 py-0.5 rounded-full " +
                    (color ? "" : "text-[var(--muted)]")
                  }
                  style={headerStyle}
                >
                  {label}
                  <span
                    className="ml-1.5 text-[10px] font-sans normal-case font-normal opacity-70"
                    style={color ? { color: color.chipText } : undefined}
                  >
                    ({bucket.length})
                  </span>
                </h4>
                <ul
                  className={color ? "rounded-lg p-1" : "divide-y divide-[var(--border)]/40"}
                  style={ulStyle}
                >
                  {bucket.map((item) => (
                    <ListMemberRow
                      key={item.ingredient_id}
                      item={item}
                      chipText={color?.chipText ?? null}
                      mode={mode}
                      weekStartIso={weekStartIso}
                      listName={listName}
                      picked={pickedSet.has(item.ingredient_id)}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
          <AddListMemberInput listName={listName} existingMemberIds={new Set(members.map((m) => m.ingredient_id))} />
        </div>
      )}
    </section>
  );
}

// Inline "Add ingredient" input shown at the bottom of each expanded
// list card. Picks from the library with autocomplete; a typed name
// that doesn't match anything creates a bare (ungrouped) ingredient
// and adds it to the list in one step.
function AddListMemberInput({
  listName,
  existingMemberIds,
}: {
  listName: string;
  existingMemberIds: Set<string>;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const invalidate = useInvalidateBootstrap();
  const qc = useQueryClient();
  const wrapRef = useRef<HTMLDivElement>(null);

  const trimmed = query.trim();
  const trimmedLower = trimmed.toLowerCase();
  const bootstrap = qc.getQueryData<BootstrapData>(BOOTSTRAP_KEY);
  const library = bootstrap?.ingredients ?? [];
  // Rank: startswith first, then substring; drop items already on
  // this list so we don't offer them as duplicates.
  const matches = useMemo(() => {
    if (!trimmedLower) return [] as Ingredient[];
    const starts: Ingredient[] = [];
    const contains: Ingredient[] = [];
    for (const i of library) {
      if (existingMemberIds.has(i.id)) continue;
      const n = i.name.toLowerCase();
      if (n.startsWith(trimmedLower)) starts.push(i);
      else if (n.includes(trimmedLower)) contains.push(i);
    }
    return [...starts, ...contains].slice(0, 6);
  }, [trimmedLower, library, existingMemberIds]);
  const exactMatch = library.find(
    (i) => i.name.toLowerCase() === trimmedLower,
  );

  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  function patchCacheAddMembership(ingredient: {
    id: string;
    name: string;
    group_name: string | null;
  }) {
    qc.setQueryData<BootstrapData>(BOOTSTRAP_KEY, (old) => {
      if (!old) return old;
      const existingIng = old.ingredients.find((i) => i.id === ingredient.id);
      const nowIso = new Date().toISOString();
      const nextIngredients = existingIng
        ? old.ingredients.map((i) =>
            i.id === ingredient.id
              ? { ...i, lists: Array.from(new Set([...i.lists, listName])).sort() }
              : i,
          )
        : [
            ...old.ingredients,
            {
              id: ingredient.id,
              name: ingredient.name,
              group_name: ingredient.group_name,
              lists: [listName],
              linked_recipe_id: null,
              shelf_life_days: null,
              retailer_codes: { coles: [], woolworths: [], aldi: [] },
              retailer_weights: { coles: null, woolworths: null, aldi: null },
              price_display_override: null,
              auto_fetch_weight: false,
              staple_state: "not_checked" as const,
              created_at: nowIso,
              updated_at: nowIso,
            },
          ].sort((a, b) => a.name.localeCompare(b.name));
      return { ...old, ingredients: nextIngredients };
    });
  }

  function submit(opts: { existingIngredientId?: string; name?: string }) {
    const name = opts.name?.trim() ?? "";
    if (!opts.existingIngredientId && !name) {
      setError("Type a name");
      return;
    }
    setError(null);
    setQuery("");
    setOpen(false);
    startTransition(async () => {
      const result = await addOrCreateListMemberAction(
        listName,
        name,
        opts.existingIngredientId ?? null,
      );
      if (!result.ok) {
        setError(result.error);
        invalidate();
        return;
      }
      patchCacheAddMembership(result.ingredient);
    });
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (exactMatch) {
      submit({ existingIngredientId: exactMatch.id });
    } else if (trimmed) {
      submit({ name: trimmed });
    }
  }

  return (
    <div ref={wrapRef} className="relative">
      <form onSubmit={onSubmit} className="flex items-center gap-2">
        <div className="flex-1 relative">
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
              setError(null);
            }}
            onFocus={() => setOpen(true)}
            placeholder="Add ingredient…"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 focus:border-[var(--accent)]"
          />
        </div>
        <button
          type="submit"
          disabled={pending || !trimmed}
          className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] text-white text-sm px-3 py-1.5 hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors"
          title={exactMatch ? `Add ${exactMatch.name}` : `Create "${trimmed}" and add`}
        >
          <Plus size={14} />
          Add
        </button>
      </form>
      {open && trimmed && (matches.length > 0 || !exactMatch) && (
        <div className="absolute left-0 right-16 top-full mt-1 z-20 rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-lg py-1 max-h-60 overflow-auto">
          {matches.map((i) => (
            <button
              key={i.id}
              type="button"
              onClick={() => submit({ existingIngredientId: i.id })}
              className="w-full text-left px-3 py-1.5 text-sm hover:bg-[var(--accent-soft)] flex items-center justify-between gap-2"
            >
              <span className="truncate">{i.name}</span>
              {i.group_name && (
                <span className="text-[10px] text-[var(--muted)] shrink-0">
                  {i.group_name}
                </span>
              )}
            </button>
          ))}
          {!exactMatch && (
            <button
              type="button"
              onClick={() => submit({ name: trimmed })}
              className="w-full text-left px-3 py-1.5 text-sm hover:bg-[var(--accent-soft)] flex items-center gap-2 border-t border-[var(--border)]/60"
            >
              <Plus size={12} className="text-[var(--accent)]" />
              <span>
                Create <span className="font-medium">{trimmed}</span> (ungrouped)
              </span>
            </button>
          )}
        </div>
      )}
      {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
    </div>
  );
}

function ListMemberRow({
  item,
  chipText,
  mode = "standing",
  weekStartIso,
  listName,
  picked = true,
}: {
  item: ListMemberView;
  chipText: string | null;
  mode?: ListMode;
  weekStartIso?: string;
  listName?: string;
  picked?: boolean;
}) {
  const [state, setState] = useState<ShoppingItemState>(item.state);
  const [quantityModalOpen, setQuantityModalOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const invalidate = useInvalidateBootstrap();
  const qc = useQueryClient();
  // Recipe-linked ingredients are made, not bought — no prices to show.
  const canExpand = !item.linked_recipe_id;
  const isRotation = mode === "rotation";
  const inPlay = !isRotation || picked;

  useEffect(() => {
    setState(item.state);
  }, [item.state]);

  function patchCache(next: ShoppingItemState, rowId: string, qty: string | null) {
    // Mirror the server's insert/update/delete on the bootstrap cache so
    // every list + the shopping list re-derive instantly without a refetch.
    qc.setQueryData<BootstrapData>(BOOTSTRAP_KEY, (old) => {
      if (!old) return old;
      const existing = old.shoppingItems.find(
        (i) =>
          i.ingredient_id === item.ingredient_id &&
          i.unit_key == null &&
          (i.source === "staple" || i.state === "not_checked" || i.state === "to_buy" ||
            i.state === "have" || i.state === "later" || i.state === "need_to_make"),
      );
      if (next === "not_checked") {
        if (!existing) return old;
        if (existing.source === "staple") {
          return {
            ...old,
            shoppingItems: old.shoppingItems.filter((i) => i.id !== existing.id),
          };
        }
        // Non-staple primary — leave the row, just drop its state back if it
        // was need_to_make.
        return {
          ...old,
          shoppingItems: old.shoppingItems.map((i) =>
            i.id === existing.id && i.state === "need_to_make"
              ? { ...i, state: "to_buy" as const }
              : i,
          ),
        };
      }
      if (existing) {
        return {
          ...old,
          shoppingItems: old.shoppingItems.map((i) =>
            i.id === existing.id
              ? { ...i, state: next, quantity: qty ?? i.quantity }
              : i,
          ),
        };
      }
      const ingredient = old.ingredients.find((i) => i.id === item.ingredient_id);
      const newRow: ShoppingItemWithIngredient = {
        id: rowId,
        ingredient_id: item.ingredient_id,
        name: null,
        quantity: qty,
        source: "staple",
        source_ref: null,
        state: next,
        notes: null,
        unit_key: null,
        created_at: new Date().toISOString(),
        ingredients: ingredient
          ? {
              id: ingredient.id,
              name: ingredient.name,
              group_name: ingredient.group_name,
              linked_recipe_id: ingredient.linked_recipe_id,
              shelf_life_days: ingredient.shelf_life_days,
            }
          : null,
        shopping_item_sources: [],
      };
      return {
        ...old,
        shoppingItems: [...old.shoppingItems, newRow],
      };
    });
  }

  function update(next: ShoppingItemState, qty: string | null = null) {
    if (next === state && !qty) return;
    const previous = state;
    const rowId = typeof crypto !== "undefined" ? crypto.randomUUID() : "";
    setState(next);
    patchCache(next, rowId, qty);
    setError(null);
    startTransition(async () => {
      const result = await setStapleStateAction(
        item.ingredient_id,
        next,
        rowId,
        qty,
      );
      if (!result.ok) {
        setState(previous);
        setError(result.error);
        // Cache may be out of sync — fall back to a refetch.
        invalidate();
      }
    });
  }

  function togglePick(nextPicked: boolean) {
    if (!listName || !weekStartIso) return;
    setError(null);
    // Optimistic cache patch: add/remove the pick row for this week.
    qc.setQueryData<BootstrapData>(BOOTSTRAP_KEY, (old) => {
      if (!old) return old;
      const now = new Date().toISOString();
      if (nextPicked) {
        const already = old.listPicks.some(
          (p) =>
            p.list_name === listName &&
            p.ingredient_id === item.ingredient_id &&
            p.week_start === weekStartIso,
        );
        if (already) return old;
        return {
          ...old,
          listPicks: [
            ...old.listPicks,
            {
              list_name: listName,
              ingredient_id: item.ingredient_id,
              week_start: weekStartIso,
              created_at: now,
            },
          ],
        };
      }
      return {
        ...old,
        listPicks: old.listPicks.filter(
          (p) =>
            !(
              p.list_name === listName &&
              p.ingredient_id === item.ingredient_id &&
              p.week_start === weekStartIso
            ),
        ),
      };
    });
    startTransition(async () => {
      const result = await setListPickAction(
        listName,
        item.ingredient_id,
        weekStartIso,
        nextPicked,
      );
      if (!result.ok) {
        setError(result.error);
        invalidate();
      } else {
        // Picked → server ensures a staple shopping_items row exists;
        // unpicked → it may delete the row. Easiest way to reflect
        // that in the chip + shopping tabs is a refetch.
        invalidate();
      }
    });
  }

  // Have / bought rows are muted — the user has already made a decision.
  // Later doesn't exist in the list variant.
  const dimmed = state === "have" || state === "bought";
  const nameStyle = chipText
    ? { color: `${chipText}${dimmed ? "80" : "d9"}` }
    : dimmed
    ? { color: "var(--muted)" }
    : undefined;
  const ageStyle = chipText ? { color: `${chipText}99` } : undefined;
  const lastBought = item.last_purchased_at
    ? formatLastPurchased(item.last_purchased_at)
    : null;

  const rotationNameTone =
    isRotation && !inPlay
      ? { color: "var(--muted)", opacity: 0.65 }
      : nameStyle;

  return (
    <li>
      {/* Fixed min-height matches the ticked variant (text + StatePicker
          pill), so toggling a rotation pick doesn't shift rows below. */}
      <div
        className={
          "flex items-center gap-2 px-2 py-1.5 rounded-md min-h-10 " +
          (canExpand && inPlay ? "cursor-pointer" : "")
        }
        onClick={(e) => {
          // Clicks inside the state picker / quantity modal / any button
          // should not toggle expansion.
          if ((e.target as HTMLElement).closest("button,input,textarea")) return;
          if (canExpand && inPlay) setExpanded((x) => !x);
        }}
        aria-expanded={canExpand && inPlay ? expanded : undefined}
      >
        {isRotation && (
          <input
            type="checkbox"
            checked={picked}
            onChange={(e) => togglePick(e.target.checked)}
            className="h-3.5 w-3.5 accent-[var(--accent)] shrink-0"
            title={picked ? "Uncheck to drop from this week" : "Check to add to this week"}
          />
        )}
        <div className="flex-1 min-w-0 flex items-center gap-2">
          <span
            className={
              "text-sm truncate " + (state === "bought" ? "line-through" : "")
            }
            style={rotationNameTone}
          >
            {item.name}
            {inPlay && item.on_list_quantity && (
              <span className="ml-1.5 text-[10px] italic text-[var(--muted)]">
                {item.on_list_quantity} already on list
              </span>
            )}
          </span>
          {canExpand && inPlay && (
            <PriceChips
              ingredientId={item.ingredient_id}
              size="sm"
              variant="plan"
            />
          )}
        </div>
        {inPlay && lastBought && (
          <span
            className="text-[10px] tabular-nums text-[var(--muted)] shrink-0"
            style={ageStyle}
            title={`Last bought ${new Date(item.last_purchased_at!).toLocaleDateString()}`}
          >
            {lastBought}
          </span>
        )}
        {error && <span className="text-xs text-red-600">{error}</span>}
        {inPlay && (
          <StatePicker
            state={state}
            onChange={(next) => update(next)}
            canMake={!!item.linked_recipe_id}
            variant="list"
            onNeedMore={() => setQuantityModalOpen(true)}
          />
        )}
        <QuantityPickerModal
          open={quantityModalOpen}
          itemName={item.name}
          defaultQuantity={2}
          onPick={(n) => {
            setQuantityModalOpen(false);
            update("to_buy", String(n));
          }}
          onClose={() => setQuantityModalOpen(false)}
        />
      </div>
      {canExpand && inPlay && expanded && (
        <div className="px-3 pb-2 pt-1">
          <IngredientPricesDetail ingredientId={item.ingredient_id} />
        </div>
      )}
    </li>
  );
}

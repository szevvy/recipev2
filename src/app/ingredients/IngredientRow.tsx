"use client";

import { useEffect, useState, useTransition } from "react";
import { ChefHat, Pencil, Trash2, Check, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { Ingredient, PriceDisplay, Recipe } from "@/lib/types";
import { ListPicker } from "@/components/ListPicker";
import { LinkedRecipePicker } from "@/components/LinkedRecipePicker";
import { GroupCombobox } from "@/components/GroupCombobox";
import { PriceChips } from "@/components/PriceChips";
import { IngredientPricesDetail } from "@/components/IngredientPricesDetail";
import { RefreshIngredientPricesButton } from "./RefreshIngredientPricesButton";
import {
  BOOTSTRAP_KEY,
  useInvalidateBootstrap,
  type BootstrapData,
} from "@/lib/queries";
import {
  addIngredientToListAction,
  deleteIngredientAction,
  removeIngredientFromListAction,
  updateIngredientAction,
} from "./actions";
import { refreshPricesForIngredientAction } from "@/app/settings/actions";

type RecipeOption = Pick<
  Recipe,
  "id" | "name" | "image_url" | "default_servings" | "prep_minutes" | "cook_minutes"
>;

type RowAccent = { chipBg: string; chipText: string } | null;

export function IngredientRow({
  ingredient,
  groupSuggestions,
  knownLists,
  recipes,
  accent,
}: {
  ingredient: Ingredient;
  groupSuggestions: string[];
  knownLists: string[];
  recipes: RecipeOption[];
  accent?: RowAccent;
}) {
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [editLists, setEditLists] = useState<string[]>(ingredient.lists);
  const [editLinkedRecipeId, setEditLinkedRecipeId] = useState<string | null>(
    ingredient.linked_recipe_id,
  );
  const [deletedLocal, setDeletedLocal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const invalidate = useInvalidateBootstrap();
  const qc = useQueryClient();

  useEffect(() => {
    if (!editing) {
      setEditLists(ingredient.lists);
      setEditLinkedRecipeId(ingredient.linked_recipe_id);
    }
  }, [ingredient.lists, ingredient.linked_recipe_id, editing]);

  function openEdit() {
    setEditLists(ingredient.lists);
    setEditLinkedRecipeId(ingredient.linked_recipe_id);
    setError(null);
    setEditing(true);
  }

  function cancelEdit() {
    setEditing(false);
    setError(null);
  }

  function onSave(fd: FormData) {
    const nextName = String(fd.get("name") ?? "").trim();
    const nextGroup = String(fd.get("group_name") ?? "").trim();
    if (!nextName) {
      setError("Name is required");
      return;
    }
    const nextLists = [...editLists].sort((a, b) => a.localeCompare(b));
    const nextLinkedRecipeId = editLinkedRecipeId;
    function parseCodes(raw: string): string[] {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const part of raw.split(/[,\s]+/)) {
        const trimmed = part.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
      }
      return out;
    }
    const nextRetailerCodes = {
      coles: parseCodes(String(fd.get("retailer_coles") ?? "")),
      woolworths: parseCodes(String(fd.get("retailer_woolworths") ?? "")),
      aldi: parseCodes(String(fd.get("retailer_aldi") ?? "")),
    };
    // Detect code additions so we can auto-fire a single-item price
    // refresh after save — gives the user fresh chips without a
    // separate click. Only checks for added codes; removals don't
    // need a fetch.
    const prevRetailerCodes = ingredient.retailer_codes;
    const anyCodeAdded =
      nextRetailerCodes.coles.some((c) => !prevRetailerCodes.coles.includes(c)) ||
      nextRetailerCodes.woolworths.some(
        (c) => !prevRetailerCodes.woolworths.includes(c),
      ) ||
      nextRetailerCodes.aldi.some((c) => !prevRetailerCodes.aldi.includes(c));
    const nextAutoFetchWeight = fd.get("auto_fetch_weight") === "on";
    const rawDisplay = String(fd.get("price_display_override") ?? "").trim();
    const nextPriceDisplayOverride: PriceDisplay | null =
      rawDisplay === "pack" ||
      rawDisplay === "per_kg" ||
      rawDisplay === "both"
        ? rawDisplay
        : null;
    const snapshot = qc.getQueryData<BootstrapData>(BOOTSTRAP_KEY);
    qc.setQueryData<BootstrapData>(BOOTSTRAP_KEY, (old) => {
      if (!old) return old;
      const next = old.ingredients
        .map((i) =>
          i.id === ingredient.id
            ? {
                ...i,
                name: nextName,
                group_name: nextGroup || null,
                lists: nextLists,
                linked_recipe_id: nextLinkedRecipeId,
                retailer_codes: nextRetailerCodes,
                price_display_override: nextPriceDisplayOverride,
                auto_fetch_weight: nextAutoFetchWeight,
                updated_at: new Date().toISOString(),
              }
            : i,
        )
        .sort((a, b) => a.name.localeCompare(b.name));
      return { ...old, ingredients: next };
    });
    setEditing(false);
    setError(null);

    startTransition(async () => {
      const result = await updateIngredientAction(ingredient.id, fd);
      if (!result.ok) {
        if (snapshot) qc.setQueryData<BootstrapData>(BOOTSTRAP_KEY, snapshot);
        else invalidate();
        setEditing(true);
        setError(result.error);
        return;
      }
      // Added codes? Kick off a background single-item refresh. Fire-
      // and-forget: if the user wants to see progress they can reopen
      // Edit and use the Refresh button. Schedule a handful of
      // bootstrap refetches so the price chips light up without a
      // window-focus bounce.
      if (anyCodeAdded) {
        refreshPricesForIngredientAction(ingredient.id).catch(() => {});
        const delays = [10_000, 25_000, 45_000, 75_000, 110_000];
        for (const delay of delays) {
          setTimeout(() => {
            qc.refetchQueries({ queryKey: BOOTSTRAP_KEY }).catch(() => {});
          }, delay);
        }
      }
    });
  }

  function onDelete() {
    if (!confirm(`Delete "${ingredient.name}"?`)) return;
    const snapshot = qc.getQueryData<BootstrapData>(BOOTSTRAP_KEY);
    setDeletedLocal(true);
    setError(null);
    qc.setQueryData<BootstrapData>(BOOTSTRAP_KEY, (old) => {
      if (!old) return old;
      return {
        ...old,
        ingredients: old.ingredients.filter((i) => i.id !== ingredient.id),
      };
    });

    startTransition(async () => {
      const result = await deleteIngredientAction(ingredient.id);
      if (!result.ok) {
        if (snapshot) qc.setQueryData<BootstrapData>(BOOTSTRAP_KEY, snapshot);
        else invalidate();
        setDeletedLocal(false);
        setError(result.error);
      }
    });
  }

  function patchListsInCache(nextLists: string[]) {
    qc.setQueryData<BootstrapData>(BOOTSTRAP_KEY, (old) => {
      if (!old) return old;
      return {
        ...old,
        ingredients: old.ingredients.map((i) =>
          i.id === ingredient.id ? { ...i, lists: nextLists } : i,
        ),
      };
    });
  }

  function onListToggle(listName: string, nowSelected: boolean) {
    const current = ingredient.lists;
    if (nowSelected && current.includes(listName)) return;
    if (!nowSelected && !current.includes(listName)) return;
    const next = nowSelected
      ? [...current, listName].sort((a, b) => a.localeCompare(b))
      : current.filter((l) => l !== listName);
    patchListsInCache(next);
    setError(null);
    startTransition(async () => {
      const result = nowSelected
        ? await addIngredientToListAction(ingredient.id, listName)
        : await removeIngredientFromListAction(ingredient.id, listName);
      if (!result.ok) {
        patchListsInCache(current);
        setError(result.error);
      }
    });
  }

  if (deletedLocal) return null;

  const hasAnyCode =
    ingredient.retailer_codes.coles.length > 0 ||
    ingredient.retailer_codes.woolworths.length > 0 ||
    ingredient.retailer_codes.aldi.length > 0;

  if (editing) {
    return (
      <li className="rounded-xl bg-[var(--accent-soft)]/60 p-3 ring-1 ring-[var(--accent)]/30">
        <form action={onSave} className="space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-[2fr_1.5fr_auto] gap-2 items-end">
            <label className="block">
              <span className="text-xs text-[var(--muted)]">Name</span>
              <input
                name="name"
                defaultValue={ingredient.name}
                required
                maxLength={80}
                className="mt-0.5 w-full rounded-lg border border-[var(--border)] bg-white px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 focus:border-[var(--accent)]"
              />
            </label>
            <label className="block">
              <span className="text-xs text-[var(--muted)]">Group</span>
              <div className="mt-0.5">
                <GroupCombobox
                  name="group_name"
                  defaultValue={ingredient.group_name ?? ""}
                  suggestions={groupSuggestions}
                />
              </div>
            </label>
            <ListPicker
              lists={editLists}
              knownLists={knownLists}
              onToggle={(name, nowSelected) => {
                setEditLists((prev) =>
                  nowSelected
                    ? Array.from(new Set([...prev, name]))
                    : prev.filter((l) => l !== name),
                );
              }}
              size={22}
            />
          </div>
          {editLists.map((l) => (
            <input key={l} type="hidden" name="lists" value={l} />
          ))}
          <input
            type="hidden"
            name="linked_recipe_id"
            value={editLinkedRecipeId ?? ""}
          />
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <LinkedRecipePicker
              value={editLinkedRecipeId}
              recipes={recipes}
              onChange={setEditLinkedRecipeId}
            />
            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)]">
              <span>Shelf life</span>
              <input
                name="shelf_life_days"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                defaultValue={ingredient.shelf_life_days ?? ""}
                placeholder="—"
                title="1 = use the day you buy it, 2 = that day or next, etc. Blank = no limit."
                className="w-14 rounded-md border border-[var(--border)] bg-white px-2 py-1 text-sm text-center focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 focus:border-[var(--accent)]"
              />
              <span>days</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)]">
              <span>Price display</span>
              <select
                name="price_display_override"
                defaultValue={ingredient.price_display_override ?? ""}
                title="Overrides the group default. Leave on 'Group default' for most ingredients."
                className="rounded-md border border-[var(--border)] bg-white px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 focus:border-[var(--accent)]"
              >
                <option value="">Group default</option>
                <option value="pack">Pack only</option>
                <option value="per_kg">$/kg only</option>
                <option value="both">Both</option>
              </select>
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
              <span className="w-20 shrink-0">Coles IDs</span>
              <input
                name="retailer_coles"
                defaultValue={ingredient.retailer_codes.coles.join(", ")}
                placeholder="e.g. 329607, 440010"
                title="Comma-separated when the same ingredient covers multiple SKUs"
                className="flex-1 rounded-md border border-[var(--border)] bg-white px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 focus:border-[var(--accent)]"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
              <span className="w-20 shrink-0">Woolies IDs</span>
              <input
                name="retailer_woolworths"
                defaultValue={ingredient.retailer_codes.woolworths.join(", ")}
                placeholder="e.g. 12345, 67890"
                title="Comma-separated when the same ingredient covers multiple SKUs"
                className="flex-1 rounded-md border border-[var(--border)] bg-white px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/40 focus:border-[var(--accent)]"
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
            <input
              type="checkbox"
              name="auto_fetch_weight"
              defaultChecked={ingredient.auto_fetch_weight ?? false}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
            <span>
              Auto-fetch unit weight from Woolworths on each refresh
            </span>
          </label>
          <div className="flex gap-2 justify-end items-center flex-wrap">
            {hasAnyCode && (
              <div className="mr-auto">
                <RefreshIngredientPricesButton ingredientId={ingredient.id} />
              </div>
            )}
            {error && <p className="text-xs text-red-600">{error}</p>}
            <button
              type="button"
              onClick={cancelEdit}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-white text-sm px-3 py-1 hover:bg-[var(--surface-muted)]"
            >
              <X size={14} /> Cancel
            </button>
            <button
              type="submit"
              disabled={pending}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] text-white text-sm px-3 py-1 disabled:opacity-60 hover:bg-[var(--accent-hover)] transition-colors"
            >
              <Check size={14} /> {pending ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      </li>
    );
  }

  const expandedBgStyle =
    expanded && accent
      ? { backgroundColor: `${accent.chipBg}8f` }
      : undefined;
  const hoverTintClass = accent ? "" : " hover:bg-[var(--surface-muted)]";
  const nameStyle = accent ? { color: `${accent.chipText}d9` } : undefined;

  return (
    <li
      className={
        "rounded-lg transition-colors " +
        (expanded && !accent ? "bg-[var(--surface-muted)]" : hoverTintClass)
      }
      style={expandedBgStyle}
    >
      <div
        className="flex items-center gap-2 px-2 py-1.5"
        onMouseEnter={(e) => {
          if (!expanded && accent) {
            (e.currentTarget as HTMLDivElement).style.backgroundColor = `${accent.chipBg}77`;
          }
        }}
        onMouseLeave={(e) => {
          if (accent) {
            (e.currentTarget as HTMLDivElement).style.backgroundColor = "";
          }
        }}
      >
        <ListPicker
          lists={ingredient.lists}
          knownLists={knownLists}
          onToggle={onListToggle}
        />
        <button
          type="button"
          onClick={() => hasAnyCode && setExpanded((e) => !e)}
          className={
            "flex-1 min-w-0 text-left " +
            (hasAnyCode ? "cursor-pointer" : "cursor-default")
          }
          aria-expanded={expanded}
        >
          <div
            className="font-medium truncate flex items-center gap-1 text-sm"
            style={nameStyle ?? { color: "var(--foreground)" }}
          >
            <span className="truncate">{ingredient.name}</span>
            {ingredient.linked_recipe_id && (
              <ChefHat
                size={12}
                className="text-[var(--accent)] shrink-0"
                aria-label="Make from recipe"
              />
            )}
          </div>
          <PriceChips ingredientId={ingredient.id} size="sm" />
        </button>
        {error && <span className="text-xs text-red-600 mr-1">{error}</span>}
        <button
          onClick={openEdit}
          title="Edit"
          className="p-1.5 rounded-full text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--accent-soft)] transition-colors"
        >
          <Pencil size={16} />
        </button>
        <button
          onClick={onDelete}
          disabled={pending}
          title="Delete"
          className="p-1.5 rounded-full text-[var(--muted)] hover:text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50"
        >
          <Trash2 size={16} />
        </button>
      </div>
      {expanded && (
        <div className="px-3 pb-3 pt-1 border-t border-[var(--border)]/60">
          <IngredientPricesDetail ingredientId={ingredient.id} />
        </div>
      )}
    </li>
  );
}


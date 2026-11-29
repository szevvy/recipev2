"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import {
  ChefHat,
  Pencil,
  PencilLine,
  Plus,
  ShoppingCart,
} from "lucide-react";
import { format, isToday, isPast } from "date-fns";
import { useQueryClient } from "@tanstack/react-query";
import type {
  Ingredient,
  MealPlanWithRecipe,
  Recipe,
} from "@/lib/types";
import type { MealIngredientView } from "./mealIngredients";
import {
  BOOTSTRAP_KEY,
  useInvalidateBootstrap,
  type BootstrapData,
} from "@/lib/queries";
import {
  clearMealAction,
  setCustomMealAction,
  setMealAction,
  setMealSkipShoppingAction,
  type CustomMealIngredientInput,
} from "./actions";
import { RecipeModal } from "./RecipeModal";
import { CustomMealModal } from "./CustomMealModal";
import { MealIngredientRow } from "./MealIngredientRow";

type RecipeOption = Pick<
  Recipe,
  "id" | "name" | "image_url" | "default_servings" | "prep_minutes" | "cook_minutes"
>;

export function DayCard({
  date,
  meal,
  recipes,
  ingredients,
  mealIngredients,
}: {
  date: Date;
  meal: MealPlanWithRecipe | null;
  recipes: RecipeOption[];
  ingredients: Ingredient[];
  // Complete per-meal ingredient list (resolved from recipe/custom data,
  // not from shopping-item sources) — so "have" items still show up.
  mealIngredients: MealIngredientView[];
}) {
  const [picking, setPicking] = useState(false);
  const [editingCustom, setEditingCustom] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [mealLocal, setMealLocal] = useState<MealPlanWithRecipe | null>(meal);
  const [, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const invalidate = useInvalidateBootstrap();
  const qc = useQueryClient();
  const dateIso = format(date, "yyyy-MM-dd");
  const today = isToday(date);
  const past = !today && isPast(date);
  const isCustom = !!mealLocal && !mealLocal.recipes && !!mealLocal.custom_name;

  useEffect(() => {
    setMealLocal(meal);
  }, [meal]);

  // Patch every plan week cache + bootstrap.meals so the day card re-renders
  // from cached data instantly, without a bootstrap refetch (that round-trip
  // was causing a visible beat + scroll nudge on mobile).
  function patchMealCaches(nextMeal: MealPlanWithRecipe | null) {
    qc.setQueryData<BootstrapData>(BOOTSTRAP_KEY, (old) => {
      if (!old) return old;
      const filtered = old.meals.filter((m) => m.date !== dateIso);
      return {
        ...old,
        meals: nextMeal ? [...filtered, nextMeal] : filtered,
      };
    });
    qc.setQueriesData<MealPlanWithRecipe[]>({ queryKey: ["plan"] }, (old) => {
      if (!old) return old;
      const filtered = old.filter((m) => m.date !== dateIso);
      return nextMeal ? [...filtered, nextMeal] : filtered;
    });
  }

  function assign(recipeId: string) {
    const recipe = recipes.find((r) => r.id === recipeId);
    if (!recipe) return;
    const previous = mealLocal;

    // If replacing an existing meal with a *different* recipe, offer to also
    // remove its ingredients from the shopping list. Custom → recipe swap
    // doesn't prompt — its library items will re-sync and free-text items
    // get cleared server-side anyway.
    let removeOldIngredients = false;
    if (
      previous &&
      previous.recipes &&
      previous.recipes.id !== recipeId &&
      typeof window !== "undefined"
    ) {
      removeOldIngredients = window.confirm(
        `Replace "${previous.recipes.name}" with "${recipe.name}". Also remove its ingredients from the shopping list?`,
      );
    }

    const optimistic: MealPlanWithRecipe = {
      id: previous?.id ?? `temp-${Date.now()}`,
      date: dateIso,
      recipe_id: recipeId,
      custom_name: null,
      servings: previous?.servings ?? null,
      slot: null,
      shopped_at: null,
      skip_shopping: previous?.skip_shopping ?? false,
      created_at: previous?.created_at ?? new Date().toISOString(),
      recipes: {
        id: recipe.id,
        name: recipe.name,
        default_servings: recipe.default_servings,
        image_url: recipe.image_url,
        // Optimistic — real recipe_ingredients arrive with the next bootstrap
        // refetch; the day card ingredient panel just shows empty until then.
        recipe_ingredients: [],
      },
      meal_plan_custom_ingredients: [],
    };
    setMealLocal(optimistic);
    patchMealCaches(optimistic);
    setPicking(false);
    setError(null);
    startTransition(async () => {
      const result = await setMealAction(dateIso, recipeId, undefined, removeOldIngredients);
      if (!result.ok) {
        setMealLocal(previous);
        patchMealCaches(previous);
        setError(result.error);
        return;
      }
      // Always refresh bootstrap after picking a recipe: sync just ran
      // server-side (adding/merging shopping items), and the optimistic
      // meal object doesn't carry recipe_ingredients yet — the ingredient
      // panel needs the real payload to populate.
      invalidate();
    });
  }

  async function saveCustom(
    name: string,
    rows: CustomMealIngredientInput[],
  ): Promise<void> {
    const previous = mealLocal;
    // Optimistic: build a local meal-with-custom-ingredients view.
    const optimistic: MealPlanWithRecipe = {
      id: previous?.id ?? `temp-${Date.now()}`,
      date: dateIso,
      recipe_id: null,
      custom_name: name,
      servings: null,
      slot: null,
      shopped_at: null,
      skip_shopping: previous?.skip_shopping ?? false,
      created_at: previous?.created_at ?? new Date().toISOString(),
      recipes: null,
      meal_plan_custom_ingredients: rows.map((r, idx) => {
        const linked = r.ingredient_id
          ? ingredients.find((i) => i.id === r.ingredient_id) ?? null
          : null;
        return {
          id: typeof crypto !== "undefined" ? crypto.randomUUID() : String(idx),
          meal_plan_id: previous?.id ?? "",
          ingredient_id: r.ingredient_id,
          name: r.name,
          quantity: r.quantity,
          sort_order: idx,
          ingredients: linked
            ? { id: linked.id, name: linked.name, group_name: linked.group_name }
            : null,
        };
      }),
    };
    setMealLocal(optimistic);
    patchMealCaches(optimistic);
    setEditingCustom(false);
    setError(null);
    const result = await setCustomMealAction(dateIso, name, rows);
    if (!result.ok) {
      setMealLocal(previous);
      patchMealCaches(previous);
      setError(result.error);
      // Surface error inside modal by re-opening.
      setEditingCustom(true);
      throw new Error(result.error);
    }
    // Shopping items were just added server-side — refresh bootstrap so the
    // list picks them up.
    invalidate();
  }

  function clear() {
    const previous = mealLocal;
    if (!previous) return;

    const label =
      previous.recipes?.name ?? previous.custom_name ?? "this meal";
    const removeIngredients =
      typeof window !== "undefined"
        ? window.confirm(
            `Remove "${label}". Also remove its ingredients from the shopping list?`,
          )
        : false;

    setMealLocal(null);
    patchMealCaches(null);
    setError(null);
    startTransition(async () => {
      const result = await clearMealAction(dateIso, removeIngredients);
      if (!result.ok) {
        setMealLocal(previous);
        patchMealCaches(previous);
        setError(result.error);
        return;
      }
      // Custom meals' free-text items were cascaded away by the delete, so
      // refresh bootstrap regardless of the user's "remove ingredients" pick.
      if (removeIngredients || !previous.recipes) invalidate();
    });
  }

  function toggleSkipShopping() {
    const previous = mealLocal;
    if (!previous) return;
    const next: MealPlanWithRecipe = {
      ...previous,
      skip_shopping: !previous.skip_shopping,
    };
    setMealLocal(next);
    patchMealCaches(next);
    setError(null);
    startTransition(async () => {
      const result = await setMealSkipShoppingAction(
        previous.id,
        next.skip_shopping,
      );
      if (!result.ok) {
        setMealLocal(previous);
        patchMealCaches(previous);
        setError(result.error);
        return;
      }
      // Sync ran server-side (ingredients added or swept); bootstrap
      // refresh picks up the resulting shopping_items.
      invalidate();
    });
  }

  return (
    <>
      <div
        className={
          "rounded-2xl border p-4 flex flex-col gap-2 transition-colors min-h-[8rem] w-full max-w-xl " +
          (today
            ? "border-[var(--accent)] bg-[var(--accent-soft)]/40"
            : past
            ? "border-[var(--border)] bg-[var(--surface)]/60 opacity-80"
            : "border-[var(--border)] bg-[var(--surface)]")
        }
      >
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="font-serif text-lg text-[var(--foreground)] leading-none">
              {format(date, "EEEE")}
            </span>
            <span className="text-xs text-[var(--muted)] truncate">
              {format(date, "d MMM")}
              {today && (
                <span className="ml-1 text-[var(--accent)] font-medium">· Today</span>
              )}
            </span>
          </div>
          <div className="flex items-center gap-1">
            {mealLocal && (
              <button
                type="button"
                onClick={() => setExpanded((e) => !e)}
                aria-expanded={expanded}
                aria-label={
                  mealLocal.skip_shopping
                    ? "Not shopping for this meal — show ingredients"
                    : "Shopping for this meal — show ingredients"
                }
                title={
                  mealLocal.skip_shopping
                    ? "Not shopping — tap to open ingredients"
                    : "Shopping — tap to open ingredients"
                }
                className={
                  "relative inline-flex items-center justify-center rounded-full w-5 h-5 border transition-colors " +
                  (mealLocal.skip_shopping
                    ? "bg-red-50 border-red-300 hover:bg-red-100"
                    : "bg-emerald-50 border-emerald-300 hover:bg-emerald-100")
                }
              >
                <ShoppingCart
                  size={11}
                  className={
                    mealLocal.skip_shopping ? "text-red-700" : "text-emerald-700"
                  }
                />
                {mealLocal.skip_shopping && (
                  <span
                    className="absolute inset-0 flex items-center justify-center pointer-events-none"
                    aria-hidden
                  >
                    <span className="block w-[110%] h-px bg-red-300 rotate-45" />
                  </span>
                )}
              </button>
            )}
            {mealLocal && (
              <button
                onClick={() => setPicking(true)}
                title="Edit meal"
                className="p-1 rounded-full text-[var(--muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors"
              >
                <Pencil size={14} />
              </button>
            )}
          </div>
        </div>

        {mealLocal ? (
          mealLocal.recipes?.image_url ? (
            <Link
              href={`/recipes/${mealLocal.recipes.id}`}
              className="group flex-1 -mx-2 -mb-2 min-h-[7rem] max-h-56 rounded-xl overflow-hidden relative bg-cover bg-center transition-transform hover:scale-[1.01]"
              style={{ backgroundImage: `url(${mealLocal.recipes.image_url})` }}
            >
              <div className="absolute inset-x-2 bottom-2 flex justify-start">
                {/* Small translucent plate behind just the name text so
                    it reads cleanly over any image, without a full-card
                    gradient wash. */}
                <span className="inline-block max-w-full rounded-md bg-black/55 backdrop-blur-sm px-2 py-0.5 text-sm font-medium text-white truncate">
                  {mealLocal.recipes?.name ?? "(deleted recipe)"}
                </span>
              </div>
            </Link>
          ) : isCustom ? (
            <button
              onClick={() => setEditingCustom(true)}
              className="group flex-1 text-left -mx-2 -mb-2 px-2 pb-2 rounded-xl hover:bg-[var(--accent-soft)] transition-colors"
            >
              <div className="font-medium text-[var(--foreground)] group-hover:text-[var(--accent)] truncate flex items-center gap-1">
                <PencilLine size={12} className="text-[var(--accent)] shrink-0" />
                <span className="truncate">{mealLocal.custom_name}</span>
              </div>
              <div className="text-[10px] italic text-[var(--muted)] mt-0.5">
                custom meal
              </div>
            </button>
          ) : mealLocal.recipes ? (
            <Link
              href={`/recipes/${mealLocal.recipes.id}`}
              className="group flex-1 -mx-2 -mb-2 px-2 pb-2 rounded-xl hover:bg-[var(--accent-soft)] transition-colors"
            >
              <div className="font-medium text-[var(--foreground)] group-hover:text-[var(--accent)] truncate">
                {mealLocal.recipes.name}
              </div>
            </Link>
          ) : (
            <div className="flex-1 -mx-2 -mb-2 px-2 pb-2 text-[var(--muted)] italic">
              (deleted recipe)
            </div>
          )
        ) : (
          <button
            onClick={() => setPicking(true)}
            className="flex-1 flex items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--border)] text-sm text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)] hover:bg-[var(--accent-soft)]/40 transition-colors"
          >
            <Plus size={14} /> Add meal
          </button>
        )}

        {expanded && mealIngredients.length > 0 && mealLocal && (
          <div className="border-t border-[var(--border)]/60 pt-2 space-y-1">
            <label className="flex items-center gap-2 text-xs text-[var(--muted)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={!mealLocal.skip_shopping}
                onChange={toggleSkipShopping}
                className="h-3.5 w-3.5 accent-[var(--accent)]"
              />
              <span>Shop for this meal</span>
            </label>
            <ul className="space-y-0.5">
              {mealIngredients.map((view) => (
                <MealIngredientRow
                  key={view.key}
                  view={view}
                  mealId={mealLocal.id}
                />
              ))}
            </ul>
          </div>
        )}
        {mealLocal &&
          mealIngredients
            .filter((view) => view.shoppingItem?.state === "need_to_make")
            .map((view) => (
              <div
                key={`make-${view.key}`}
                className="flex items-center gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-1.5 text-xs text-amber-900"
              >
                <ChefHat size={14} className="text-amber-700 shrink-0" />
                <span>
                  Remember to make <span className="font-medium">{view.name}</span> for this
                  meal.
                </span>
              </div>
            ))}
        {error && <p className="text-xs text-red-600">{error}</p>}
      </div>

      <RecipeModal
        open={picking}
        recipes={recipes}
        selectedId={mealLocal?.recipe_id ?? null}
        onPick={assign}
        onCustom={() => {
          setPicking(false);
          setEditingCustom(true);
        }}
        onRemove={
          mealLocal
            ? () => {
                setPicking(false);
                clear();
              }
            : undefined
        }
        onClose={() => setPicking(false)}
      />

      <CustomMealModal
        open={editingCustom}
        ingredients={ingredients}
        initialName={isCustom ? mealLocal?.custom_name ?? "" : ""}
        initialIngredients={isCustom ? mealLocal?.meal_plan_custom_ingredients ?? [] : []}
        onSave={saveCustom}
        onClose={() => setEditingCustom(false)}
      />
    </>
  );
}

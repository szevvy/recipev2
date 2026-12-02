"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AppSettings,
  CategoryMetaRow,
  Ingredient,
  IngredientListMetadata,
  IngredientListWeeklyPick,
  IngredientPrice,
  MealPlanWithRecipe,
  Recipe,
  ShoppingItemWithIngredient,
} from "./types";

export type BootstrapData = {
  settings: AppSettings;
  weekStart: string;
  shoppingItems: ShoppingItemWithIngredient[];
  ingredients: Ingredient[];
  recipes: Array<
    Pick<Recipe, "id" | "name" | "image_url" | "default_servings" | "prep_minutes" | "cook_minutes"> & {
      recipe_ingredients: { id: string }[];
    }
  >;
  meals: MealPlanWithRecipe[];
  categoryMeta: CategoryMetaRow[];
  latestPurchases: Array<{ ingredient_id: string; purchased_at: string }>;
  prices: IngredientPrice[];
  listMetadata: IngredientListMetadata[];
  // Rotation-list picks for the current household week and future weeks.
  // Past weeks sit in the DB as history but aren't preloaded — the list
  // card fetches them on demand when the user navigates back.
  listPicks: IngredientListWeeklyPick[];
  // Notes for the current household week only (seed for usePlanWeekNotes).
  // Other weeks lazy-load on navigation.
  weekNotes: string;
};

async function fetchBootstrap(): Promise<BootstrapData> {
  const res = await fetch("/api/bootstrap", { cache: "no-store" });
  const json = (await res.json()) as
    | { ok: true; data: BootstrapData }
    | { ok: false; error: string };
  if (!json.ok) throw new Error(json.error);
  return json.data;
}

export const BOOTSTRAP_KEY = ["bootstrap"] as const;

export function useBootstrap() {
  return useQuery({
    queryKey: BOOTSTRAP_KEY,
    queryFn: fetchBootstrap,
  });
}

// Call after any mutation that affects shopping/plan/recipes/ingredients.
export function useInvalidateBootstrap() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: BOOTSTRAP_KEY });
    qc.invalidateQueries({ queryKey: ["plan"] });
  };
}

export const planKey = (weekStartIso: string) => ["plan", weekStartIso] as const;

async function fetchPlanWeek(weekStartIso: string): Promise<MealPlanWithRecipe[]> {
  const res = await fetch(`/api/plan?week=${weekStartIso}`, { cache: "no-store" });
  const json = (await res.json()) as
    | { ok: true; meals: MealPlanWithRecipe[] }
    | { ok: false; error: string };
  if (!json.ok) throw new Error(json.error);
  return json.meals;
}

export function usePlanWeek(
  weekStartIso: string,
  initialData?: MealPlanWithRecipe[],
) {
  return useQuery({
    queryKey: planKey(weekStartIso),
    queryFn: () => fetchPlanWeek(weekStartIso),
    initialData,
  });
}

export const planNotesKey = (weekStartIso: string) =>
  ["plan-notes", weekStartIso] as const;

async function fetchPlanWeekNotes(weekStartIso: string): Promise<string> {
  const res = await fetch(`/api/plan/notes?week=${weekStartIso}`, {
    cache: "no-store",
  });
  const json = (await res.json()) as
    | { ok: true; notes: string }
    | { ok: false; error: string };
  if (!json.ok) throw new Error(json.error);
  return json.notes;
}

export function usePlanWeekNotes(
  weekStartIso: string,
  initialData?: string,
) {
  return useQuery({
    queryKey: planNotesKey(weekStartIso),
    queryFn: () => fetchPlanWeekNotes(weekStartIso),
    initialData,
  });
}

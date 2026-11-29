import "server-only";
import { supabaseAdmin } from "./supabase";
import {
  formatQuantity,
  mergeShoppingItems,
  parseQuantity,
  scaleQuantity,
  type MergeInput,
} from "./quantity";
import type { ShoppingItemState } from "./types";

// Sync rules (4-state model):
//  * Rows the user has moved to 'have' or 'bought' are NEVER touched by sync.
//  * Rows with state='not_checked' or 'to_buy' and source='meal' are refreshed
//    from the current (unshopped) meal plan: quantity gets re-merged.
//  * Meals with shopped_at IS NOT NULL are skipped (already shopped-for).
//  * Meals with skip_shopping=true are also skipped (user opted out of
//    shopping for them — eating out / already have everything / etc.).
//  * Normally: if an ingredient is in have/bought state anywhere, sync
//    won't create a new to_buy row for it (pantry absorbs the need).
//  * Exception: forceAddMealIds lets callers (setMealAction, un-skip,
//    custom-meal save) opt specific meals out of that pantry-skip, so
//    explicit user "add this meal" actions always surface the needs.
//  * Non-perishable ingredients → one row per (ingredient, unit).
//  * Perishable ingredients (shelf_life_days set) → one row per
//    (ingredient, unit, buy-window-group). Meals whose dates span
//    more than shelf_life_days apart get their own row so the user
//    can shop for them on separate trips.
//  * Each row's shopping_item_sources are rebuilt per sync.
//
// Performance: fixed small number of parallel/bulk queries regardless of count.

function daysBetween(aIso: string, bIso: string): number {
  // Treat the ISO dates as midnight UTC. Only full-day differences
  // matter for the shelf-life grouping decision.
  const a = Date.parse(aIso);
  const b = Date.parse(bIso);
  return Math.round((b - a) / 86_400_000);
}

export async function syncShoppingList(
  opts?: { forceAddMealIds?: readonly string[] },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const forceIds = new Set(opts?.forceAddMealIds ?? []);
  const supabase = supabaseAdmin();
  const today = new Date().toISOString().slice(0, 10);

  const [mealsResp, existingMealResp, statefulResp, ingredientsResp] =
    await Promise.all([
      supabase
        .from("meal_plan")
        .select(
          "id, date, servings, shopped_at, skip_shopping, " +
            "recipes(id, default_servings, recipe_ingredients(ingredient_id, quantity)), " +
            "meal_plan_custom_ingredients(ingredient_id, quantity)",
        )
        .gte("date", today)
        .is("shopped_at", null)
        .eq("skip_shopping", false),
      supabase
        .from("shopping_items")
        .select("id, ingredient_id, quantity, state, unit_key")
        .eq("source", "meal")
        .not("ingredient_id", "is", null)
        .in("state", ["not_checked", "to_buy"]),
      supabase
        .from("shopping_items")
        .select("ingredient_id, state")
        .in("state", ["have", "bought"]),
      supabase.from("ingredients").select("id, shelf_life_days"),
    ]);

  if (mealsResp.error) return { ok: false, error: mealsResp.error.message };
  if (existingMealResp.error) return { ok: false, error: existingMealResp.error.message };
  if (statefulResp.error) return { ok: false, error: statefulResp.error.message };
  if (ingredientsResp.error) return { ok: false, error: ingredientsResp.error.message };

  const meals = (mealsResp.data ?? []) as unknown as Array<{
    id: string;
    date: string;
    servings: number | null;
    shopped_at: string | null;
    skip_shopping: boolean;
    recipes: {
      id: string;
      default_servings: number;
      recipe_ingredients: { ingredient_id: string; quantity: string | null }[];
    } | null;
    meal_plan_custom_ingredients: {
      ingredient_id: string | null;
      quantity: string | null;
    }[];
  }>;

  const shelfLifeById = new Map<string, number>();
  for (const row of (ingredientsResp.data ?? []) as Array<{
    id: string;
    shelf_life_days: number | null;
  }>) {
    if (row.shelf_life_days != null) shelfLifeById.set(row.id, row.shelf_life_days);
  }

  const mealDateById = new Map<string, string>();
  for (const m of meals) mealDateById.set(m.id, m.date);

  // Collect per-meal-per-ingredient raw contributions. We'll bucket
  // these into (ingredient, unit) first, then split each bucket into
  // shelf-life groups so we can create one shopping_items row per
  // group.
  type Contribution = { meal_plan_id: string; quantity: string | null };
  type RawContribution = Contribution & {
    ingredient_id: string;
    unit_key: string | null;
    meal_date: string;
    rawQuantity: string | null;
    factor: number;
  };
  const rawContribs: RawContribution[] = [];

  function addMealIngredient(
    mealId: string,
    mealDate: string,
    ingredientId: string,
    quantity: string | null,
    factor: number,
  ) {
    const parsed = parseQuantity(quantity);
    const scaled = scaleQuantity(parsed, factor);
    const scaledText =
      scaled.qty != null
        ? formatQuantity(scaled.qty, scaled.unit) || null
        : scaled.raw || null;
    rawContribs.push({
      ingredient_id: ingredientId,
      meal_plan_id: mealId,
      meal_date: mealDate,
      quantity: scaledText,
      unit_key: scaled.unit ?? null,
      rawQuantity: quantity,
      factor,
    });
  }

  for (const meal of meals) {
    if (meal.recipes) {
      const servings = meal.servings ?? meal.recipes.default_servings;
      const factor = servings / meal.recipes.default_servings;
      for (const ri of meal.recipes.recipe_ingredients) {
        addMealIngredient(meal.id, meal.date, ri.ingredient_id, ri.quantity, factor);
      }
    } else {
      for (const ci of meal.meal_plan_custom_ingredients ?? []) {
        if (!ci.ingredient_id) continue;
        addMealIngredient(meal.id, meal.date, ci.ingredient_id, ci.quantity, 1);
      }
    }
  }

  // Bucket per (ingredient, unit) first.
  const perBucket = new Map<string, RawContribution[]>();
  for (const c of rawContribs) {
    const key = `${c.ingredient_id}|${c.unit_key ?? ""}`;
    const list = perBucket.get(key) ?? [];
    list.push(c);
    perBucket.set(key, list);
  }

  // For each bucket, split into buy-window groups using the ingredient's
  // shelf_life_days (if any). Non-perishables → single group covering
  // every contributing meal. Group id is the earliest meal date so two
  // sync runs produce identical ids given the same meal set — stable
  // across the match loop below.
  type Group = {
    bucketKey: string; // ${ingredient}|${unit}|${groupId}
    ingredient_id: string;
    unit_key: string | null;
    contribs: RawContribution[];
  };
  const groups: Group[] = [];
  for (const [bucketKey, contribs] of perBucket) {
    const ingredientId = contribs[0].ingredient_id;
    const unitKey = contribs[0].unit_key;
    const shelfLife = shelfLifeById.get(ingredientId);
    if (shelfLife == null) {
      groups.push({
        bucketKey: `${bucketKey}|all`,
        ingredient_id: ingredientId,
        unit_key: unitKey,
        contribs,
      });
      continue;
    }
    const sorted = [...contribs].sort((a, b) =>
      a.meal_date.localeCompare(b.meal_date),
    );
    let currentContribs: RawContribution[] = [];
    let currentStart: string | null = null;
    for (const c of sorted) {
      if (currentContribs.length === 0 || currentStart == null) {
        currentContribs = [c];
        currentStart = c.meal_date;
        continue;
      }
      if (daysBetween(currentStart, c.meal_date) > shelfLife) {
        groups.push({
          bucketKey: `${bucketKey}|g:${currentStart}`,
          ingredient_id: ingredientId,
          unit_key: unitKey,
          contribs: currentContribs,
        });
        currentContribs = [c];
        currentStart = c.meal_date;
      } else {
        currentContribs.push(c);
      }
    }
    if (currentContribs.length > 0 && currentStart != null) {
      groups.push({
        bucketKey: `${bucketKey}|g:${currentStart}`,
        ingredient_id: ingredientId,
        unit_key: unitKey,
        contribs: currentContribs,
      });
    }
  }

  // Per-group merged target (quantity + unit) via mergeShoppingItems.
  // mergeShoppingItems works on a batch of MergeInputs keyed by
  // ingredient — so run it once per group, where the group has a
  // single ingredient.
  type MergedTarget = {
    bucketKey: string;
    ingredient_id: string;
    unit_key: string | null;
    quantity: string | null;
    contribs: RawContribution[];
  };
  const merged: MergedTarget[] = [];
  for (const g of groups) {
    const mergeInputs: MergeInput[] = g.contribs.map((c) => ({
      ingredient_id: c.ingredient_id,
      quantity: c.rawQuantity,
      servings_factor: c.factor,
    }));
    const [row] = mergeShoppingItems(mergeInputs);
    merged.push({
      bucketKey: g.bucketKey,
      ingredient_id: g.ingredient_id,
      unit_key: row?.unit_key ?? g.unit_key,
      quantity: row?.quantity ?? null,
      contribs: g.contribs,
    });
  }

  // Existing meal-source to_buy/not_checked rows + their meal sources
  // so we can figure out which new group each existing row belongs to.
  const existingIds = (existingMealResp.data ?? []).map((r) => r.id);
  type ExistingRow = {
    id: string;
    ingredient_id: string;
    quantity: string | null;
    state: ShoppingItemState;
    unit_key: string | null;
  };
  const existingRows: ExistingRow[] = (existingMealResp.data ?? []).map((r) => ({
    id: r.id,
    ingredient_id: r.ingredient_id!,
    quantity: r.quantity,
    state: r.state,
    unit_key: r.unit_key,
  }));

  const sourcesByExistingId = new Map<string, Set<string>>();
  if (existingIds.length > 0) {
    const { data: srcRows } = await supabase
      .from("shopping_item_sources")
      .select("shopping_item_id, meal_plan_id")
      .eq("kind", "meal")
      .in("shopping_item_id", existingIds);
    for (const s of srcRows ?? []) {
      if (!s.meal_plan_id) continue;
      const set = sourcesByExistingId.get(s.shopping_item_id) ?? new Set<string>();
      set.add(s.meal_plan_id);
      sourcesByExistingId.set(s.shopping_item_id, set);
    }
  }

  // Compute each existing row's "effective group key" using its
  // current sources + the ingredient's shelf_life. If the row's source
  // meals still line up with one of the new groups, we can reuse the
  // row (preserving its id + state). Otherwise it's orphaned.
  function existingRowGroupKey(row: ExistingRow): string | null {
    const sourceIds = Array.from(sourcesByExistingId.get(row.id) ?? []);
    if (sourceIds.length === 0) return null;
    const dates = sourceIds
      .map((id) => mealDateById.get(id))
      .filter((d): d is string => !!d);
    if (dates.length === 0) return null;
    dates.sort();
    const unitPart = row.unit_key ?? "";
    const shelf = shelfLifeById.get(row.ingredient_id);
    if (shelf == null) return `${row.ingredient_id}|${unitPart}|all`;
    return `${row.ingredient_id}|${unitPart}|g:${dates[0]}`;
  }
  const existingByBucket = new Map<string, ExistingRow>();
  for (const row of existingRows) {
    const key = existingRowGroupKey(row);
    if (!key) continue;
    if (!existingByBucket.has(key)) existingByBucket.set(key, row);
  }

  const statefulIngredients = new Set(
    (statefulResp.data ?? []).map((r) => r.ingredient_id),
  );
  // Caller asked us to force-add specific meals (e.g. user just
  // un-skipped or added a meal). Clear those meals' ingredients from
  // the pantry-skip set so the normal insert path runs for them even
  // when an existing have/bought row would otherwise suppress it.
  if (forceIds.size > 0) {
    for (const meal of meals) {
      if (!forceIds.has(meal.id)) continue;
      if (meal.recipes) {
        for (const ri of meal.recipes.recipe_ingredients) {
          statefulIngredients.delete(ri.ingredient_id);
        }
      }
      for (const ci of meal.meal_plan_custom_ingredients ?? []) {
        if (ci.ingredient_id) statefulIngredients.delete(ci.ingredient_id);
      }
    }
  }

  // Partition into inserts vs updates. Also track which existing ids
  // got matched so we can detect orphans at the end.
  const toInsert: Array<{
    bucketKey: string;
    ingredient_id: string;
    quantity: string | null;
    unit_key: string | null;
    source: "meal";
    state: "not_checked";
  }> = [];
  const toUpdate: Array<{
    id: string;
    bucketKey: string;
    quantity: string | null;
    unit_key: string | null;
  }> = [];
  const matchedExistingIds = new Set<string>();

  for (const m of merged) {
    if (statefulIngredients.has(m.ingredient_id)) continue;
    const existing = existingByBucket.get(m.bucketKey);
    if (existing) {
      matchedExistingIds.add(existing.id);
      if (existing.quantity !== m.quantity || existing.unit_key !== m.unit_key) {
        toUpdate.push({
          id: existing.id,
          bucketKey: m.bucketKey,
          quantity: m.quantity,
          unit_key: m.unit_key,
        });
      }
    } else {
      toInsert.push({
        bucketKey: m.bucketKey,
        ingredient_id: m.ingredient_id,
        quantity: m.quantity,
        unit_key: m.unit_key,
        source: "meal",
        state: "not_checked",
      });
    }
  }

  // Detect orphan existing rows (meal, in to_buy/not_checked, unmatched
  // by any merged bucket). For perishables we want these cleaned up
  // eagerly because they represent out-of-date groupings; for non-
  // perishables the historical "preserve rows with any lingering
  // source" protection still applies.
  const unmatched = existingRows.filter((r) => !matchedExistingIds.has(r.id));
  let orphanToDelete: string[] = [];
  if (unmatched.length > 0) {
    for (const row of unmatched) {
      if (shelfLifeById.has(row.ingredient_id)) {
        // Perishable: drop so a fresh group-row takes over.
        orphanToDelete.push(row.id);
      } else {
        // Non-perishable: keep if it still has any source attached.
        const sources = sourcesByExistingId.get(row.id);
        if (!sources || sources.size === 0) orphanToDelete.push(row.id);
      }
    }
  }

  // Fire off the mutations.
  const insertPromise =
    toInsert.length > 0
      ? supabase
          .from("shopping_items")
          .insert(
            toInsert.map(({ bucketKey: _bk, ...row }) => {
              void _bk;
              return row;
            }),
          )
          .select("id, ingredient_id, unit_key")
      : Promise.resolve({
          data: [] as Array<{
            id: string;
            ingredient_id: string;
            unit_key: string | null;
          }>,
          error: null,
        });

  const updatePromises = toUpdate.map((u) =>
    supabase
      .from("shopping_items")
      .update({ quantity: u.quantity, unit_key: u.unit_key })
      .eq("id", u.id),
  );

  const orphanDeletePromise =
    orphanToDelete.length > 0
      ? supabase.from("shopping_items").delete().in("id", orphanToDelete)
      : Promise.resolve({ error: null });

  const [insertResult, orphanResult, ...updateResults] = await Promise.all([
    insertPromise,
    orphanDeletePromise,
    ...updatePromises,
  ]);

  if (insertResult.error) return { ok: false, error: insertResult.error.message };
  if (orphanResult.error) return { ok: false, error: orphanResult.error.message };
  for (const r of updateResults) {
    if (r.error) return { ok: false, error: r.error.message };
  }

  // Build bucketKey -> shopping_item_id for every synced group so we
  // can rebuild sources below. Inserted rows come back in the same
  // order we sent them in, matched to our toInsert list by index.
  const idByBucket = new Map<string, string>();
  const insertedRows = insertResult.data ?? [];
  toInsert.forEach((row, idx) => {
    const inserted = insertedRows[idx];
    if (inserted) idByBucket.set(row.bucketKey, inserted.id);
  });
  for (const u of toUpdate) idByBucket.set(u.bucketKey, u.id);
  for (const m of merged) {
    if (idByBucket.has(m.bucketKey)) continue;
    if (statefulIngredients.has(m.ingredient_id)) continue;
    const existing = existingByBucket.get(m.bucketKey);
    if (existing) idByBucket.set(m.bucketKey, existing.id);
  }

  const allTouchedIds = Array.from(idByBucket.values());

  // Rebuild meal-kind sources in bulk — one row per (group, meal).
  const sourceRows: Array<{
    shopping_item_id: string;
    kind: "meal";
    meal_plan_id: string;
    quantity: string | null;
  }> = [];
  for (const m of merged) {
    const itemId = idByBucket.get(m.bucketKey);
    if (!itemId) continue;
    for (const c of m.contribs) {
      sourceRows.push({
        shopping_item_id: itemId,
        kind: "meal",
        meal_plan_id: c.meal_plan_id,
        quantity: c.quantity,
      });
    }
  }

  if (allTouchedIds.length > 0) {
    const { error } = await supabase
      .from("shopping_item_sources")
      .delete()
      .in("shopping_item_id", allTouchedIds)
      .eq("kind", "meal");
    if (error) return { ok: false, error: error.message };
  }

  if (sourceRows.length > 0) {
    const { error } = await supabase.from("shopping_item_sources").insert(sourceRows);
    if (error) return { ok: false, error: error.message };
  }

  return { ok: true };
}

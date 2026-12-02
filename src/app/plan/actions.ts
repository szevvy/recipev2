"use server";

import { supabaseAdmin } from "@/lib/supabase";
import { syncShoppingList } from "@/lib/shopping-sync";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import type { ShoppingItemState } from "@/lib/types";

export type ActionResult = { ok: true } | { ok: false; error: string };

// Fallback for the plan's expanded ingredient list: when the user picks a
// state for an ingredient whose shopping_items row has disappeared (e.g.
// they bought it, finished shopping, then cleared the pantry), we can't
// rely on sync to recreate it because the meal's shopped_at is still set.
// So we ensure a row exists + link it to this meal via a 'meal' source.
export async function setMealIngredientStateAction(
  mealPlanId: string,
  ingredientId: string,
  state: ShoppingItemState,
): Promise<ActionResult> {
  if (
    !["not_checked", "to_buy", "have", "bought", "later", "need_to_make"].includes(
      state,
    )
  ) {
    return { ok: false, error: "Invalid state" };
  }
  const supabase = supabaseAdmin();

  // Find any existing row for this ingredient (unit_key=null bucket) so we
  // merge instead of duplicating — same policy as setStapleStateAction.
  const { data: rows } = await supabase
    .from("shopping_items")
    .select("id, source, state")
    .eq("ingredient_id", ingredientId)
    .is("unit_key", null);
  const candidates = rows ?? [];
  const target = candidates[0] ?? null;

  if (state === "not_checked") {
    // Nothing more to do — if a row exists, drop our meal source row only.
    // If the row was pure-meal-source with no other sources, let the usual
    // orphan sweep handle it on next clear/sync.
    if (target) {
      const { error: delSrcErr } = await supabase
        .from("shopping_item_sources")
        .delete()
        .eq("shopping_item_id", target.id)
        .eq("kind", "meal")
        .eq("meal_plan_id", mealPlanId);
      if (delSrcErr) return { ok: false, error: delSrcErr.message };
    }
    return { ok: true };
  }

  if (target) {
    const { error: updErr } = await supabase
      .from("shopping_items")
      .update({ state })
      .eq("id", target.id);
    if (updErr) return { ok: false, error: updErr.message };

    // Ensure we have a meal-source row pointing at this specific meal.
    const { data: existingSrc } = await supabase
      .from("shopping_item_sources")
      .select("id")
      .eq("shopping_item_id", target.id)
      .eq("kind", "meal")
      .eq("meal_plan_id", mealPlanId)
      .maybeSingle();
    if (!existingSrc) {
      const { error: srcErr } = await supabase
        .from("shopping_item_sources")
        .insert({
          shopping_item_id: target.id,
          kind: "meal",
          meal_plan_id: mealPlanId,
        });
      if (srcErr) return { ok: false, error: srcErr.message };
    }
  } else {
    const { data: inserted, error } = await supabase
      .from("shopping_items")
      .insert({
        ingredient_id: ingredientId,
        source: "meal",
        state,
      })
      .select("id")
      .single();
    if (error || !inserted) return { ok: false, error: error?.message ?? "insert failed" };
    const { error: srcErr } = await supabase.from("shopping_item_sources").insert({
      shopping_item_id: inserted.id,
      kind: "meal",
      meal_plan_id: mealPlanId,
    });
    if (srcErr) return { ok: false, error: srcErr.message };
  }

  return { ok: true };
}

type Supa = SupabaseClient<Database>;

function isValidISODate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

// After a meal is deleted or its recipe changes, some source='meal' shopping
// items may no longer have any live meal contributing to them. This clears
// those orphans (only ones the user hasn't touched: not_checked / to_buy).
async function cleanupOrphanMealItems(supabase: Supa): Promise<string | null> {
  const { data: liveSources, error: liveErr } = await supabase
    .from("shopping_item_sources")
    .select("shopping_item_id")
    .not("meal_plan_id", "is", null);
  if (liveErr) return liveErr.message;
  const liveIds = new Set((liveSources ?? []).map((s) => s.shopping_item_id));

  const { data: mealItems, error: itemsErr } = await supabase
    .from("shopping_items")
    .select("id")
    .eq("source", "meal")
    .in("state", ["not_checked", "to_buy"]);
  if (itemsErr) return itemsErr.message;

  const toDelete = (mealItems ?? [])
    .filter((i) => !liveIds.has(i.id))
    .map((i) => i.id);

  if (toDelete.length === 0) return null;
  const { error: delErr } = await supabase
    .from("shopping_items")
    .delete()
    .in("id", toDelete);
  return delErr ? delErr.message : null;
}

export async function setMealAction(
  date: string,
  recipeId: string,
  servings?: number | null,
  removeOldIngredients?: boolean,
): Promise<ActionResult> {
  if (!isValidISODate(date)) return { ok: false, error: "Invalid date" };
  if (!recipeId) return { ok: false, error: "Pick a recipe" };

  const supabase = supabaseAdmin();
  const { data: existing } = await supabase
    .from("meal_plan")
    .select("id")
    .eq("date", date)
    .is("slot", null)
    .maybeSingle();

  let mealId: string;
  if (existing) {
    // Switching away from a custom meal: clear the custom fields and
    // its own free-text shopping items (library ones go through sync).
    await clearCustomSideEffects(supabase, existing.id);
    const { error } = await supabase
      .from("meal_plan")
      .update({
        recipe_id: recipeId,
        custom_name: null,
        servings: servings ?? null,
        shopped_at: null,
      })
      .eq("id", existing.id);
    if (error) return { ok: false, error: error.message };
    mealId = existing.id;
  } else {
    const { data: inserted, error } = await supabase
      .from("meal_plan")
      .insert({ date, recipe_id: recipeId, servings: servings ?? null })
      .select("id")
      .single();
    if (error || !inserted) {
      return { ok: false, error: error?.message ?? "insert failed" };
    }
    mealId = inserted.id;
  }

  // Force-add this meal's ingredients to the shopping list even if
  // they're already in have/bought state — the user just explicitly
  // added/switched this meal, they want its needs visible.
  const sync = await syncShoppingList({ forceAddMealIds: [mealId] });
  if (!sync.ok) return sync;
  if (removeOldIngredients) {
    const cleanupErr = await cleanupOrphanMealItems(supabase);
    if (cleanupErr) return { ok: false, error: cleanupErr };
  }

  return { ok: true };
}

export type CustomMealIngredientInput = {
  // One of ingredient_id OR name is required.
  ingredient_id: string | null;
  name: string | null;
  quantity: string | null;
};

// Create or update a custom one-off meal for a date. Custom meals have no
// recipes row; library-backed custom ingredients flow through syncShoppingList,
// free-text ones are inserted directly as shopping_items here.
export async function setCustomMealAction(
  date: string,
  name: string,
  ingredients: CustomMealIngredientInput[],
): Promise<ActionResult> {
  if (!isValidISODate(date)) return { ok: false, error: "Invalid date" };
  const trimmedName = name.trim();
  if (!trimmedName) return { ok: false, error: "Give it a name" };

  const clean = ingredients
    .map((ing) => {
      const n = ing.name?.trim() ?? "";
      const q = ing.quantity?.trim() ?? "";
      return {
        ingredient_id: ing.ingredient_id ?? null,
        name: ing.ingredient_id ? null : n || null,
        quantity: q || null,
      };
    })
    .filter((ing) => ing.ingredient_id || ing.name);

  const supabase = supabaseAdmin();
  const { data: existing } = await supabase
    .from("meal_plan")
    .select("id")
    .eq("date", date)
    .is("slot", null)
    .maybeSingle();

  let mealId: string;
  if (existing) {
    // Blow away any prior free-text shopping items tied to this meal; they
    // get rebuilt below.
    await clearCustomSideEffects(supabase, existing.id);
    const { error } = await supabase
      .from("meal_plan")
      .update({
        recipe_id: null,
        custom_name: trimmedName,
        servings: null,
        shopped_at: null,
      })
      .eq("id", existing.id);
    if (error) return { ok: false, error: error.message };
    mealId = existing.id;
  } else {
    const { data: inserted, error } = await supabase
      .from("meal_plan")
      .insert({
        date,
        recipe_id: null,
        custom_name: trimmedName,
        servings: null,
      })
      .select("id")
      .single();
    if (error || !inserted) {
      return { ok: false, error: error?.message ?? "insert failed" };
    }
    mealId = inserted.id;
  }

  // Replace the meal's custom ingredient list.
  const { error: delErr } = await supabase
    .from("meal_plan_custom_ingredients")
    .delete()
    .eq("meal_plan_id", mealId);
  if (delErr) return { ok: false, error: delErr.message };

  if (clean.length > 0) {
    const rows = clean.map((ing, idx) => ({
      meal_plan_id: mealId,
      ingredient_id: ing.ingredient_id,
      name: ing.name,
      quantity: ing.quantity,
      sort_order: idx,
    }));
    const { error: insErr } = await supabase
      .from("meal_plan_custom_ingredients")
      .insert(rows);
    if (insErr) return { ok: false, error: insErr.message };
  }

  // Library-backed ingredients enter the shopping list via sync.
  // Force-add for this meal so pantry state doesn't suppress a brand-new
  // custom meal's needs.
  const sync = await syncShoppingList({ forceAddMealIds: [mealId] });
  if (!sync.ok) return sync;

  // Free-text ingredients don't participate in sync; create their own
  // shopping_items here, linked via source rows so a later meal delete
  // cascades them away.
  const freeText = clean.filter((ing) => !ing.ingredient_id && ing.name);
  if (freeText.length > 0) {
    const itemRows = freeText.map((ing) => ({
      ingredient_id: null,
      name: ing.name,
      quantity: ing.quantity,
      source: "meal" as const,
      state: "not_checked" as const,
    }));
    const { data: insertedItems, error: itemErr } = await supabase
      .from("shopping_items")
      .insert(itemRows)
      .select("id");
    if (itemErr || !insertedItems) {
      return { ok: false, error: itemErr?.message ?? "insert failed" };
    }
    const sourceRows = insertedItems.map((row, idx) => ({
      shopping_item_id: row.id,
      kind: "meal" as const,
      meal_plan_id: mealId,
      quantity: freeText[idx].quantity,
    }));
    const { error: srcErr } = await supabase
      .from("shopping_item_sources")
      .insert(sourceRows);
    if (srcErr) return { ok: false, error: srcErr.message };
  }

  return { ok: true };
}

// When transitioning a meal row away from (or re-saving) a custom entry,
// drop its free-text shopping_items. Library-backed items are left for
// syncShoppingList + cleanupOrphanMealItems to handle.
async function clearCustomSideEffects(supabase: Supa, mealPlanId: string): Promise<void> {
  const { data: sources } = await supabase
    .from("shopping_item_sources")
    .select("shopping_item_id, shopping_items(id, ingredient_id)")
    .eq("meal_plan_id", mealPlanId);
  if (!sources) return;
  const toDelete = (sources as unknown as Array<{
    shopping_item_id: string;
    shopping_items: { id: string; ingredient_id: string | null } | null;
  }>)
    .filter((s) => s.shopping_items && s.shopping_items.ingredient_id === null)
    .map((s) => s.shopping_item_id);
  if (toDelete.length === 0) return;
  await supabase.from("shopping_items").delete().in("id", toDelete);
}

// Opt a meal out of (or back into) the shopping list. When skip=true we
// also sweep any shopping_items that were created from this meal so
// they disappear immediately. When skip=false we resync so items land.
export async function setMealSkipShoppingAction(
  mealPlanId: string,
  skip: boolean,
): Promise<ActionResult> {
  const supabase = supabaseAdmin();
  // Un-skipping also clears shopped_at: if the meal had been stamped
  // as "already shopped for" (e.g. from a previous Finish Shopping),
  // syncShoppingList would otherwise still skip it and the ingredients
  // would never re-appear. User's intent in toggling back is clearly
  // "I want this meal's ingredients on the list again".
  const patch: { skip_shopping: boolean; shopped_at?: string | null } = {
    skip_shopping: skip,
  };
  if (!skip) patch.shopped_at = null;
  const { error: updErr } = await supabase
    .from("meal_plan")
    .update(patch)
    .eq("id", mealPlanId);
  if (updErr) return { ok: false, error: updErr.message };

  // When skipping, actively delete the source rows tying any shopping
  // items back to this meal — otherwise cleanupOrphanMealItems sees
  // the stale sources and thinks the shopping_items are still "live",
  // and the ingredients never disappear from the shopping list.
  // Un-skipping doesn't need this: the sync pass rebuilds meal-source
  // rows for every active meal.
  if (skip) {
    const { error: delSrcErr } = await supabase
      .from("shopping_item_sources")
      .delete()
      .eq("kind", "meal")
      .eq("meal_plan_id", mealPlanId);
    if (delSrcErr) return { ok: false, error: delSrcErr.message };
  }

  // Re-run sync so the shopping list reflects the change. When skipping,
  // this meal's items are filtered out and cleanupOrphanMealItems will
  // sweep orphans whose only source was this meal. When un-skipping,
  // force-add so pantry ('have'/'bought') rows don't suppress this
  // meal's ingredients — the user explicitly asked for them back.
  const sync = await syncShoppingList(
    skip ? undefined : { forceAddMealIds: [mealPlanId] },
  );
  if (!sync.ok) return sync;
  const cleanupErr = await cleanupOrphanMealItems(supabase);
  if (cleanupErr) return { ok: false, error: cleanupErr };
  return { ok: true };
}

// --- List membership actions (plan tab) -----------------------------------

// Add an ingredient to a list from the plan tab. If an existing
// ingredient id is passed we just wire up the membership. If only a
// name is passed we look up case-insensitively first; on a miss we
// create a bare ingredient (name only, no group) and link it. Lets
// the user type something like "waffles" on Kid's breakfasts without
// first jumping to the Ingredients tab — it lands ungrouped and can
// be sorted into a group later.
export type AddOrCreateListMemberResult =
  | { ok: true; ingredient: { id: string; name: string; group_name: string | null }; created: boolean }
  | { ok: false; error: string };

export async function addOrCreateListMemberAction(
  listName: string,
  name: string,
  existingIngredientId?: string | null,
): Promise<AddOrCreateListMemberResult> {
  const listTrimmed = listName.trim();
  if (!listTrimmed) return { ok: false, error: "List name required" };
  const nameTrimmed = name.trim();
  if (!nameTrimmed && !existingIngredientId) {
    return { ok: false, error: "Name is required" };
  }
  if (nameTrimmed.length > 80) {
    return { ok: false, error: "Name too long" };
  }
  const supabase = supabaseAdmin();

  type IngredientRef = { id: string; name: string; group_name: string | null };
  let ingredient: IngredientRef | null = null;
  let created = false;
  if (existingIngredientId) {
    const { data } = await supabase
      .from("ingredients")
      .select("id, name, group_name")
      .eq("id", existingIngredientId)
      .maybeSingle();
    ingredient = (data as IngredientRef | null) ?? null;
  }
  if (!ingredient && nameTrimmed) {
    const { data: existing } = await supabase
      .from("ingredients")
      .select("id, name, group_name")
      .ilike("name", nameTrimmed)
      .maybeSingle();
    if (existing) {
      ingredient = existing as IngredientRef;
    } else {
      const { data: inserted, error: insertErr } = await supabase
        .from("ingredients")
        .insert({ name: nameTrimmed })
        .select("id, name, group_name")
        .single();
      if (insertErr || !inserted) {
        if (insertErr?.code === "23505") {
          // Lost a race to a concurrent create — re-fetch.
          const { data: afterConflict } = await supabase
            .from("ingredients")
            .select("id, name, group_name")
            .ilike("name", nameTrimmed)
            .maybeSingle();
          if (afterConflict) ingredient = afterConflict as IngredientRef;
        }
        if (!ingredient) {
          return { ok: false, error: insertErr?.message ?? "Insert failed" };
        }
      } else {
        ingredient = inserted as IngredientRef;
        created = true;
      }
    }
  }
  if (!ingredient) return { ok: false, error: "Could not resolve ingredient" };

  const { error: memErr } = await supabase
    .from("ingredient_list_memberships")
    .insert({ ingredient_id: ingredient.id, list_name: listTrimmed });
  if (memErr && memErr.code !== "23505") {
    // 23505 = already a member, treat as success.
    return { ok: false, error: memErr.message };
  }

  return { ok: true, ingredient, created };
}

// --- Rotation-list actions -------------------------------------------------

export async function setListModeAction(
  listName: string,
  mode: "standing" | "rotation",
): Promise<ActionResult> {
  const trimmed = listName.trim();
  if (!trimmed) return { ok: false, error: "List name required" };
  if (mode !== "standing" && mode !== "rotation") {
    return { ok: false, error: "Invalid mode" };
  }
  const { error } = await supabaseAdmin()
    .from("ingredient_list_metadata")
    .upsert(
      {
        list_name: trimmed,
        mode,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "list_name" },
    );
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

// Toggle whether an ingredient is picked for a given week on a rotation
// list. Picking creates a pick row and ensures a staple shopping_items
// row exists at state='not_checked' so it appears on the shopping list.
// Un-picking removes the pick row and deletes the shopping_items row
// IF no other picks reference the ingredient AND the state is still
// 'not_checked' or 'to_buy' (user hasn't interacted with it in the
// shopping list yet — if they have, we preserve their decision).
export async function setListPickAction(
  listName: string,
  ingredientId: string,
  weekStartIso: string,
  picked: boolean,
): Promise<ActionResult> {
  const trimmed = listName.trim();
  if (!trimmed) return { ok: false, error: "List name required" };
  if (!ingredientId) return { ok: false, error: "Ingredient required" };
  if (!isValidISODate(weekStartIso)) {
    return { ok: false, error: "Invalid week start" };
  }
  const supabase = supabaseAdmin();

  if (picked) {
    const { error: insertErr } = await supabase
      .from("ingredient_list_weekly_picks")
      .upsert(
        {
          list_name: trimmed,
          ingredient_id: ingredientId,
          week_start: weekStartIso,
        },
        { onConflict: "list_name,ingredient_id,week_start" },
      );
    if (insertErr) return { ok: false, error: insertErr.message };

    // Ensure a staple shopping_items row exists for this ingredient.
    // Same merge pattern as setStapleStateAction: find any existing
    // row (meal/manual/staple) for this ingredient with no unit_key
    // and land on it.
    const { data: existing } = await supabase
      .from("shopping_items")
      .select("id, state")
      .eq("ingredient_id", ingredientId)
      .is("unit_key", null)
      .maybeSingle();
    if (!existing) {
      const { error: itemErr } = await supabase
        .from("shopping_items")
        .insert({
          ingredient_id: ingredientId,
          source: "staple",
          state: "not_checked",
        });
      if (itemErr) return { ok: false, error: itemErr.message };
    }
    return { ok: true };
  }

  // Un-pick path.
  const { error: delErr } = await supabase
    .from("ingredient_list_weekly_picks")
    .delete()
    .eq("list_name", trimmed)
    .eq("ingredient_id", ingredientId)
    .eq("week_start", weekStartIso);
  if (delErr) return { ok: false, error: delErr.message };

  // If no other active picks remain for this ingredient (current week
  // or future), remove the auto-created staple row. Only when the row
  // is still in 'not_checked' or 'to_buy' — anything else means the
  // user has acted on it manually and we don't second-guess that.
  const today = new Date().toISOString().slice(0, 10);
  const { data: otherPicks } = await supabase
    .from("ingredient_list_weekly_picks")
    .select("list_name")
    .eq("ingredient_id", ingredientId)
    .gte("week_start", today)
    .limit(1);
  if (otherPicks && otherPicks.length > 0) return { ok: true };

  const { data: existing } = await supabase
    .from("shopping_items")
    .select("id, state, source")
    .eq("ingredient_id", ingredientId)
    .is("unit_key", null)
    .maybeSingle();
  if (
    existing &&
    existing.source === "staple" &&
    (existing.state === "not_checked" || existing.state === "to_buy")
  ) {
    const { error: itemDelErr } = await supabase
      .from("shopping_items")
      .delete()
      .eq("id", existing.id);
    if (itemDelErr) return { ok: false, error: itemDelErr.message };
  }
  return { ok: true };
}

export async function clearMealAction(
  date: string,
  removeIngredients?: boolean,
): Promise<ActionResult> {
  if (!isValidISODate(date)) return { ok: false, error: "Invalid date" };
  const supabase = supabaseAdmin();

  // Free-text shopping items are owned by the custom meal — always drop them
  // before deleting the meal_plan row, regardless of removeIngredients (which
  // only governs library-backed items going through sync).
  const { data: existing } = await supabase
    .from("meal_plan")
    .select("id")
    .eq("date", date)
    .is("slot", null)
    .maybeSingle();
  if (existing) await clearCustomSideEffects(supabase, existing.id);

  const { error } = await supabase
    .from("meal_plan")
    .delete()
    .eq("date", date)
    .is("slot", null);
  if (error) return { ok: false, error: error.message };

  if (removeIngredients) {
    const cleanupErr = await cleanupOrphanMealItems(supabase);
    if (cleanupErr) return { ok: false, error: cleanupErr };
  }

  return { ok: true };
}

export async function updateServingsAction(
  date: string,
  servings: number | null,
): Promise<ActionResult> {
  if (!isValidISODate(date)) return { ok: false, error: "Invalid date" };
  const { error } = await supabaseAdmin()
    .from("meal_plan")
    .update({ servings, shopped_at: null })
    .eq("date", date)
    .is("slot", null);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

// Upsert the freeform notes for a given plan week. Empty string is a
// valid value — we don't delete the row on empty, so the row stands
// as a witness that the week has been visited and (then) cleared.
export async function setPlanWeekNotesAction(
  weekStart: string,
  notes: string,
): Promise<ActionResult> {
  if (!isValidISODate(weekStart)) {
    return { ok: false, error: "Invalid week_start" };
  }
  // Hard cap so a runaway paste doesn't blow up the row.
  if (notes.length > 20_000) {
    return { ok: false, error: "Notes too long (20k char limit)" };
  }
  const { error } = await supabaseAdmin()
    .from("plan_week_notes")
    .upsert(
      {
        week_start: weekStart,
        notes,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "week_start" },
    );
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

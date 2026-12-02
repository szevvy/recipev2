import { AppHeader } from "@/components/AppHeader";
import { getSettings } from "@/lib/settings";
import { supabaseAdmin } from "@/lib/supabase";
import type {
  CategoryMetaRow,
  Ingredient,
  IngredientListMetadata,
} from "@/lib/types";
import { CategoryManager, type CategoryRow } from "./CategoryManager";
import { ListModeManager, type ListModeRow } from "./ListModeManager";
import { PostcodeInput } from "./PostcodeInput";
import { RefreshPricesButton } from "./RefreshPricesButton";
import { WeekStartPicker } from "./WeekStartPicker";

export const instant = false;

export default async function SettingsPage() {
  const settings = await getSettings();

  const supabase = supabaseAdmin();
  const [
    ingredientsResp,
    metaResp,
    latestPriceResp,
    listMembershipsResp,
    listMetadataResp,
  ] = await Promise.all([
    supabase.from("ingredients").select("group_name"),
    supabase.from("category_meta").select("*"),
    // "Last refreshed" = oldest fetched_at across all rows, not newest.
    // A bulk refresh writes the same timestamp to every row, so the min
    // tracks the bulk. Single-item refreshes only move one row forward,
    // so the min stays put — the label doesn't jump when the user hits
    // "Refresh prices" on a single ingredient in the edit form.
    supabase
      .from("ingredient_prices")
      .select("fetched_at")
      .order("fetched_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
    supabase.from("ingredient_list_memberships").select("list_name"),
    supabase.from("ingredient_list_metadata").select("*"),
  ]);
  const lastRefreshedAt =
    (latestPriceResp.data as { fetched_at: string | null } | null)?.fetched_at ??
    null;

  const ingredientsErr = ingredientsResp.error;
  const metaErr = metaResp.error;

  const groupNames = new Set<string>();
  for (const row of (ingredientsResp.data ?? []) as unknown as Pick<Ingredient, "group_name">[]) {
    if (row.group_name && row.group_name.trim()) groupNames.add(row.group_name.trim());
  }

  const metaByName = new Map<string, CategoryMetaRow>();
  for (const m of (metaResp.data ?? []) as unknown as CategoryMetaRow[]) {
    metaByName.set(m.name, m);
  }

  const categories: CategoryRow[] = Array.from(groupNames).map((name) => ({
    name,
    color: metaByName.get(name)?.color ?? null,
    price_display: metaByName.get(name)?.price_display ?? "both",
  }));

  // Sort by sort_order (lower first), fall back to alphabetical when no meta.
  categories.sort((a, b) => {
    const sa = metaByName.get(a.name)?.sort_order ?? 1_000_000;
    const sb = metaByName.get(b.name)?.sort_order ?? 1_000_000;
    if (sa !== sb) return sa - sb;
    return a.name.localeCompare(b.name);
  });

  const listNameSet = new Set<string>();
  for (const row of (listMembershipsResp.data ?? []) as Array<{ list_name: string }>) {
    if (row.list_name && row.list_name.trim()) listNameSet.add(row.list_name.trim());
  }
  const listModeByName = new Map<string, IngredientListMetadata>();
  for (const m of (listMetadataResp.data ?? []) as IngredientListMetadata[]) {
    listModeByName.set(m.list_name, m);
  }
  const listRows: ListModeRow[] = Array.from(listNameSet)
    .map((name) => ({
      name,
      mode: listModeByName.get(name)?.mode ?? ("standing" as const),
    }))
    .sort((a, b) => {
      if (a.name === "Staples") return -1;
      if (b.name === "Staples") return 1;
      return a.name.localeCompare(b.name);
    });

  return (
    <main className="min-h-screen p-6 max-w-6xl mx-auto space-y-6">
      <AppHeader current="/settings" />
      <div className="max-w-3xl mx-auto w-full space-y-6">
        <div>
          <h1 className="font-serif text-3xl text-[var(--foreground)]">Settings</h1>
          <p className="text-sm text-[var(--muted)] mt-1">
            Household-wide preferences. Changes save instantly.
          </p>
        </div>

        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-sm p-5 space-y-3">
          <div>
            <h2 className="font-serif text-xl text-[var(--foreground)]">Week starts on</h2>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Determines how the meal planner week lays out.
            </p>
          </div>
          <WeekStartPicker initial={settings.week_starts_on} />
        </section>

        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-sm p-5 space-y-3">
          <div>
            <h2 className="font-serif text-xl text-[var(--foreground)]">Postcode</h2>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Four-digit Australian postcode used when pulling prices from
              Coles / Woolworths / ALDI, so the prices reflect your nearest
              store.
            </p>
          </div>
          <PostcodeInput initial={settings.postcode} />
        </section>

        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-sm p-5 space-y-3">
          <div>
            <h2 className="font-serif text-xl text-[var(--foreground)]">Prices</h2>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Pulls fresh prices for every ingredient with a retailer stock
              code via Apify&apos;s scraper. Runs daily on a Vercel cron
              (6am AEST); hit this button if you want an on-demand refresh.
              Needs <code>APIFY_TOKEN</code> set in Vercel env.
            </p>
          </div>
          <RefreshPricesButton initialLastRefreshedAt={lastRefreshedAt} />
        </section>

        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-sm p-5 space-y-3">
          <div>
            <h2 className="font-serif text-xl text-[var(--foreground)]">Categories</h2>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              Reorder with drag or arrows — top of this list is top of the shopping list.
              Pick a colour chip for each to colour-code the shopping sections.
              &ldquo;Show&rdquo; sets the default price chip for the group
              (per-ingredient override on each ingredient).
            </p>
          </div>
          {ingredientsErr || metaErr ? (
            <p className="text-sm text-red-600">
              Failed to load categories: {(ingredientsErr ?? metaErr)?.message}
            </p>
          ) : (
            <CategoryManager categories={categories} />
          )}
        </section>

        <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-sm p-5 space-y-3">
          <div>
            <h2 className="font-serif text-xl text-[var(--foreground)]">Lists</h2>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              <strong>Standing</strong>: every member is up for review each
              shop (default). <strong>Rotation</strong>: each week on the
              Plan tab you tick which members you want this week; unticked
              ones sit greyed and don&apos;t touch the shopping list. Pick
              rotation for things like &ldquo;kid&apos;s breakfasts&rdquo;
              where you cycle through options week-to-week.
            </p>
          </div>
          {listRows.length === 0 ? (
            <p className="text-sm text-[var(--muted)] italic">
              No lists yet — star an ingredient into a list from the
              Ingredients tab to see it here.
            </p>
          ) : (
            <ListModeManager rows={listRows} />
          )}
        </section>
      </div>
    </main>
  );
}

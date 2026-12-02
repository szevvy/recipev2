import type {
  AppSettings,
  CategoryMetaRow,
  Ingredient,
  IngredientListMembership,
  IngredientListMetadata,
  IngredientListWeeklyPick,
  IngredientPrice,
  IngredientRetailerCode,
  ListMode,
  MealPlanCustomIngredient,
  MealPlanEntry,
  PlanWeekNote,
  PurchaseHistoryRow,
  Recipe,
  RecipeIngredient,
  Retailer,
  ShoppingItem,
  ShoppingItemSource,
  ShoppingItemSourceKind,
  ShoppingItemSourceRow,
  ShoppingItemState,
  StapleState,
  WeekStart,
} from "./types";

// Row shape as stored in Postgres — the `lists`, `retailer_codes`, and
// `retailer_weights` fields on the client-side Ingredient type are
// populated by the bootstrap API from separate tables and are not
// columns here.
type IngredientRow = Omit<
  Ingredient,
  "lists" | "retailer_codes" | "retailer_weights"
>;

type IngredientInsert = {
  id?: string;
  name: string;
  group_name?: string | null;
  linked_recipe_id?: string | null;
  shelf_life_days?: number | null;
  price_display_override?: "pack" | "per_kg" | "both" | null;
  auto_fetch_weight?: boolean;
  staple_state?: StapleState;
};

type IngredientUpdate = Partial<Omit<IngredientRow, "id" | "created_at" | "updated_at">>;

type RecipeInsert = {
  id?: string;
  name: string;
  instructions?: string | null;
  source_url?: string | null;
  default_servings?: number;
  prep_minutes?: number | null;
  cook_minutes?: number | null;
  image_url?: string | null;
  notes?: string | null;
};

type RecipeUpdate = Partial<Omit<Recipe, "id" | "created_at" | "updated_at">>;

type RecipeIngredientInsert = {
  id?: string;
  recipe_id: string;
  ingredient_id: string;
  quantity?: string | null;
  note?: string | null;
  sort_order?: number;
};

export type Database = {
  public: {
    Tables: {
      ingredients: {
        Row: IngredientRow;
        Insert: IngredientInsert;
        Update: IngredientUpdate;
        Relationships: [];
      };
      ingredient_list_memberships: {
        Row: IngredientListMembership;
        Insert: {
          ingredient_id: string;
          list_name: string;
        };
        Update: { list_name?: string };
        Relationships: [];
      };
      ingredient_list_metadata: {
        Row: IngredientListMetadata;
        Insert: {
          list_name: string;
          mode?: ListMode;
          updated_at?: string;
        };
        Update: {
          mode?: ListMode;
          updated_at?: string;
        };
        Relationships: [];
      };
      ingredient_list_weekly_picks: {
        Row: IngredientListWeeklyPick;
        Insert: {
          list_name: string;
          ingredient_id: string;
          week_start: string;
        };
        Update: Record<string, never>;
        Relationships: [];
      };
      plan_week_notes: {
        Row: PlanWeekNote;
        Insert: {
          week_start: string;
          notes?: string;
          updated_at?: string;
        };
        Update: {
          notes?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      ingredient_retailer_codes: {
        Row: IngredientRetailerCode;
        Insert: {
          ingredient_id: string;
          retailer: Retailer;
          stock_code: string;
        };
        Update: {
          stock_code?: string;
        };
        Relationships: [];
      };
      ingredient_retailer_weights: {
        Row: {
          ingredient_id: string;
          retailer: Retailer;
          unit_weight_g: number;
          updated_at: string;
        };
        Insert: {
          ingredient_id: string;
          retailer: Retailer;
          unit_weight_g: number;
          updated_at?: string;
        };
        Update: {
          unit_weight_g?: number;
          updated_at?: string;
        };
        Relationships: [];
      };
      ingredient_prices: {
        Row: IngredientPrice;
        Insert: {
          ingredient_id: string;
          retailer: Retailer;
          stock_code: string;
          price_cents?: number | null;
          regular_price_cents?: number | null;
          on_sale?: boolean;
          in_stock?: boolean;
          unit_price_cents?: number | null;
          unit_of_measure?: string | null;
          unit_price_text?: string | null;
          product_title?: string | null;
          product_url?: string | null;
          image_url?: string | null;
          promo_text?: string | null;
          fetched_at?: string;
        };
        Update: {
          price_cents?: number | null;
          regular_price_cents?: number | null;
          on_sale?: boolean;
          in_stock?: boolean;
          unit_price_cents?: number | null;
          unit_of_measure?: string | null;
          unit_price_text?: string | null;
          product_title?: string | null;
          product_url?: string | null;
          image_url?: string | null;
          promo_text?: string | null;
          fetched_at?: string;
        };
        Relationships: [];
      };
      recipes: {
        Row: Recipe;
        Insert: RecipeInsert;
        Update: RecipeUpdate;
        Relationships: [];
      };
      recipe_ingredients: {
        Row: RecipeIngredient;
        Insert: RecipeIngredientInsert;
        Update: Partial<RecipeIngredientInsert>;
        Relationships: [];
      };
      app_settings: {
        Row: AppSettings;
        Insert: {
          id?: number;
          week_starts_on?: WeekStart;
          postcode?: string | null;
        };
        Update: {
          week_starts_on?: WeekStart;
          postcode?: string | null;
        };
        Relationships: [];
      };
      meal_plan: {
        Row: MealPlanEntry;
        Insert: {
          id?: string;
          date: string;
          recipe_id?: string | null;
          custom_name?: string | null;
          servings?: number | null;
          slot?: string | null;
          shopped_at?: string | null;
          skip_shopping?: boolean;
        };
        Update: {
          date?: string;
          recipe_id?: string | null;
          custom_name?: string | null;
          servings?: number | null;
          slot?: string | null;
          shopped_at?: string | null;
          skip_shopping?: boolean;
        };
        Relationships: [];
      };
      meal_plan_custom_ingredients: {
        Row: MealPlanCustomIngredient;
        Insert: {
          id?: string;
          meal_plan_id: string;
          ingredient_id?: string | null;
          name?: string | null;
          quantity?: string | null;
          sort_order?: number;
        };
        Update: {
          ingredient_id?: string | null;
          name?: string | null;
          quantity?: string | null;
          sort_order?: number;
        };
        Relationships: [];
      };
      shopping_items: {
        Row: ShoppingItem;
        Insert: {
          id?: string;
          ingredient_id?: string | null;
          name?: string | null;
          quantity?: string | null;
          source: ShoppingItemSource;
          source_ref?: string | null;
          state?: ShoppingItemState;
          notes?: string | null;
          unit_key?: string | null;
        };
        Update: {
          ingredient_id?: string | null;
          name?: string | null;
          quantity?: string | null;
          state?: ShoppingItemState;
          notes?: string | null;
          unit_key?: string | null;
        };
        Relationships: [];
      };
      shopping_item_sources: {
        Row: ShoppingItemSourceRow;
        Insert: {
          id?: string;
          shopping_item_id: string;
          kind: ShoppingItemSourceKind;
          meal_plan_id?: string | null;
          source_ref?: string | null;
          quantity?: string | null;
        };
        Update: {
          quantity?: string | null;
          source_ref?: string | null;
        };
        Relationships: [];
      };
      purchase_history: {
        Row: PurchaseHistoryRow;
        Insert: {
          id?: string;
          ingredient_id: string;
          quantity?: string | null;
          purchased_at?: string;
        };
        Update: {
          quantity?: string | null;
          purchased_at?: string;
        };
        Relationships: [];
      };
      category_meta: {
        Row: CategoryMetaRow;
        Insert: {
          name: string;
          color?: string | null;
          sort_order?: number;
          price_display?: "pack" | "per_kg" | "both";
        };
        Update: {
          color?: string | null;
          sort_order?: number;
          price_display?: "pack" | "per_kg" | "both";
        };
        Relationships: [];
      };
    };
    Views: {
      latest_purchases: {
        Row: {
          ingredient_id: string;
          purchased_at: string;
        };
        Relationships: [];
      };
    };
    Functions: { [_ in never]: never };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};

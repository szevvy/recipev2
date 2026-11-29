-- Per-list mode + per-week pick records for "rotation" lists (where the
-- user picks a weekly subset rather than reviewing every member every
-- trip). Standing lists (default) keep today's behaviour.
--
-- - ingredient_list_metadata: one row per list naming its mode.
--   Rows only exist for lists that have been explicitly configured;
--   anything without a row is treated as 'standing'.
-- - ingredient_list_weekly_picks: rotation-list picks per week. Row
--   existing = "this list wants this ingredient this week". State
--   lives on shopping_items (the normal place) — this table just
--   records *which* ingredients were in play each week so you can
--   look back at history or plan ahead.
--
-- Run in Supabase SQL editor.

create table if not exists ingredient_list_metadata (
  list_name text primary key,
  mode text not null default 'standing'
    check (mode in ('standing', 'rotation')),
  updated_at timestamptz not null default now()
);

alter table ingredient_list_metadata enable row level security;

create table if not exists ingredient_list_weekly_picks (
  list_name text not null,
  ingredient_id uuid not null references ingredients(id) on delete cascade,
  week_start date not null,
  created_at timestamptz not null default now(),
  primary key (list_name, ingredient_id, week_start)
);

create index if not exists ingredient_list_weekly_picks_week_idx
  on ingredient_list_weekly_picks (week_start);

alter table ingredient_list_weekly_picks enable row level security;

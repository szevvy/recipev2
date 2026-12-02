-- Freeform notes attached to a specific plan week. One row per
-- week_start, created lazily on first save. Nothing cascades off this
-- table — the Plan tab just reads/writes `notes` for the visible week.
--
-- Run in Supabase SQL editor.

create table if not exists plan_week_notes (
  week_start date primary key,
  notes text not null default '',
  updated_at timestamptz not null default now()
);

alter table plan_week_notes enable row level security;

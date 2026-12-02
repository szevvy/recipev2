import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

// Per-week freeform notes. Lazy-loaded by usePlanWeekNotes when the
// Plan tab navigates to a week that wasn't seeded by bootstrap.
// Missing row → empty string (we don't create the row on read).
export async function GET(req: NextRequest) {
  const week = req.nextUrl.searchParams.get("week");
  if (!week || !/^\d{4}-\d{2}-\d{2}$/.test(week)) {
    return NextResponse.json(
      { ok: false, error: "Invalid week parameter" },
      { status: 400 },
    );
  }
  const { data, error } = await supabaseAdmin()
    .from("plan_week_notes")
    .select("notes")
    .eq("week_start", week)
    .maybeSingle();
  if (error) {
    return NextResponse.json(
      { ok: false, error: error.message },
      { status: 500 },
    );
  }
  return NextResponse.json({ ok: true, notes: data?.notes ?? "" });
}

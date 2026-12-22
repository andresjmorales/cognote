import { NextRequest, NextResponse } from "next/server";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { closureCreateSchema, parseBody } from "@/lib/server/api-schemas";
import { clearClosedLessons } from "@/lib/server/closures";
import { readJsonObject } from "@/lib/server/http";

/** Close the studio for some days and take that time's lessons off. */
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const user = await getSessionUser(supabase);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = parseBody(closureCreateSchema, await readJsonObject(req));
  if (!parsed.ok) return parsed.response;
  const { title, startDate, endDate = startDate } = parsed.data;

  // The closure goes in first, so nothing can re-create a lesson that the
  // next step removes.
  const { data: closure, error } = await supabase
    .from("studio_closures")
    .insert({
      teacher_id: user.id,
      title: title ?? "",
      start_date: startDate,
      end_date: endDate,
    })
    .select("id, title, start_date, end_date")
    .single();
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  try {
    const { removed, kept } = await clearClosedLessons(
      supabase,
      user.id,
      startDate,
      endDate
    );
    return NextResponse.json({ closure, removed, kept });
  } catch (e) {
    console.error("closure lessons:", e);
    // Not half-applied: without its lessons cleared, the closure is a lie.
    await supabase
      .from("studio_closures")
      .delete()
      .eq("id", closure.id)
      .eq("teacher_id", user.id);
    return NextResponse.json(
      { error: "Couldn't clear the lessons on those days. Please try again." },
      { status: 500 }
    );
  }
}

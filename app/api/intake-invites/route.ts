import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { generateShortToken } from "@/lib/token";
import { intakeExpiryFrom } from "@/lib/intake";
import { parseBody, intakeInviteCreateSchema } from "@/lib/server/api-schemas";

const INVITE_COLUMNS = "id, token, label, expires_at, completed_at, created_at";

/** Open (unused) intake links, newest first. */
export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await supabase
    .from("family_intake_invites")
    .select(INVITE_COLUMNS)
    .eq("teacher_id", user.id)
    .is("completed_at", null)
    .order("created_at", { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json(data);
}

/** Create a single-use intake link for a new family. */
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = parseBody(
    intakeInviteCreateSchema,
    await req.json().catch(() => ({}))
  );
  if (!parsed.ok) return parsed.response;

  const { data, error } = await supabase
    .from("family_intake_invites")
    .insert({
      teacher_id: user.id,
      token: generateShortToken(),
      label: parsed.data.label ?? "",
      expires_at: intakeExpiryFrom(),
    })
    .select(INVITE_COLUMNS)
    .single();

  if (error || !data) {
    return NextResponse.json(
      { error: error?.message ?? "Failed to create link" },
      { status: 500 }
    );
  }
  return NextResponse.json(data, { status: 201 });
}

import { NextRequest, NextResponse } from "next/server";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { retireEmptyGuardians } from "@/lib/server/families";
import { parseBody, guardianUpdateSchema } from "@/lib/server/api-schemas";

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const user = await getSessionUser(supabase);

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = parseBody(guardianUpdateSchema, await req.json().catch(() => null));
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const update: Record<string, unknown> = {
    name: body.name?.trim(),
    email: body.email?.trim() || null,
    phone: body.phone?.trim() || null,
  };
  if (body.familyName !== undefined)
    update.family_name = body.familyName?.trim() || null;
  if (body.secondaryName !== undefined)
    update.secondary_name = body.secondaryName?.trim() || null;
  if (body.secondaryEmail !== undefined)
    update.secondary_email = body.secondaryEmail?.trim() || null;
  if (body.secondaryPhone !== undefined)
    update.secondary_phone = body.secondaryPhone?.trim() || null;
  if (body.emailRecipients !== undefined)
    update.email_recipients = body.emailRecipients;

  const { data: guardian, error } = await supabase
    .from("guardians")
    .update(update)
    .eq("id", id)
    .eq("teacher_id", user.id)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const previousGuardianIds: string[] = [];

  if (Array.isArray(body.studentIds)) {
    if (body.studentIds.length > 0) {
      const { data: moving } = await supabase
        .from("students")
        .select("id, guardian_id")
        .in("id", body.studentIds)
        .eq("teacher_id", user.id);
      for (const s of moving ?? []) {
        if (s.guardian_id && s.guardian_id !== id) {
          previousGuardianIds.push(s.guardian_id);
        }
      }
    }

    await supabase
      .from("students")
      .update({ guardian_id: null })
      .eq("guardian_id", id)
      .eq("teacher_id", user.id);
    if (body.studentIds.length > 0) {
      await supabase
        .from("students")
        .update({ guardian_id: id })
        .in("id", body.studentIds)
        .eq("teacher_id", user.id);
    }
  }

  if (Array.isArray(body.newStudents)) {
    const rows = body.newStudents
      .filter((s) => s.name.trim())
      .map((s) => ({
        teacher_id: user.id,
        name: s.name.trim(),
        guardian_id: id,
        birthdate: s.birthdate || null,
      }));
    if (rows.length > 0) {
      const {
        assertWithinHostedLimit,
        limitReachedResponse,
      } = await import("@/lib/server/entitlements");
      const limitCheck = await assertWithinHostedLimit(
        supabase,
        user.id,
        "students",
        rows.length
      );
      if (!limitCheck.allowed) {
        return NextResponse.json(limitReachedResponse(limitCheck), {
          status: 403,
        });
      }
      await supabase.from("students").insert(rows);
    }
  }

  await retireEmptyGuardians(supabase, user.id, previousGuardianIds);

  return NextResponse.json(guardian);
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const user = await getSessionUser(supabase);

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Invoices reference their family with ON DELETE RESTRICT, so billing
  // history is never lost by deleting a family. Say so instead of surfacing
  // the raw foreign key error.
  const { count: invoiceCount } = await supabase
    .from("invoices")
    .select("id", { count: "exact", head: true })
    .eq("teacher_id", user.id)
    .eq("guardian_id", id);
  if ((invoiceCount ?? 0) > 0) {
    return NextResponse.json(
      { error: familyHasInvoicesMessage(invoiceCount ?? 0), canArchive: true },
      { status: 409 }
    );
  }

  const { error } = await supabase
    .from("guardians")
    .delete()
    .eq("id", id)
    .eq("teacher_id", user.id);

  if (error) {
    // An invoice created between the check above and the delete.
    if (error.code === "23503") {
      return NextResponse.json(
        { error: familyHasInvoicesMessage(1), canArchive: true },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}

function familyHasInvoicesMessage(count: number): string {
  const noun = count === 1 ? "an invoice" : `${count} invoices`;
  return `This family has ${noun}, so it can't be deleted: invoices are kept for your records. Archive the family instead to hide it from your families list.`;
}

import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { intakeInviteState } from "@/lib/intake";
import { parseBody, intakeSubmitSchema } from "@/lib/server/api-schemas";
import {
  completeFamilyIntake,
  loadIntakeInvite,
} from "@/lib/server/family-intake";
import { requestOrigin } from "@/lib/server/http";
import {
  recordTokenLookupFailure,
  rejectIfTokenLookupsBlocked,
} from "@/lib/server/token-guard";

/**
 * Public: a new family submits the intake form behind a teacher's
 * single-use link. Creates the family + students and returns the portal
 * token so the page can take them straight to their portal.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const blocked = rejectIfTokenLookupsBlocked(req);
  if (blocked) return blocked;

  const { token } = await params;
  const supabase = createServiceClient();
  const invite = await loadIntakeInvite(supabase, token);

  if (!invite) {
    recordTokenLookupFailure(req);
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (intakeInviteState(invite) !== "open") {
    return NextResponse.json(
      {
        error:
          "This link has already been used or has expired. Please ask your teacher for a new one.",
      },
      { status: 410 }
    );
  }

  const parsed = parseBody(intakeSubmitSchema, await req.json().catch(() => null));
  if (!parsed.ok) return parsed.response;

  const result = await completeFamilyIntake({
    supabase,
    invite,
    submission: parsed.data,
    origin: requestOrigin(req),
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status }
    );
  }

  return NextResponse.json({
    portalToken: result.portalToken,
    emailed: result.emailed,
  });
}

import { NextRequest, NextResponse } from "next/server";
import { createClient, getSessionUser } from "@/lib/supabase/server";
import { getPolicy } from "@/lib/server/scheduling";
import { loadRateImpact } from "@/lib/server/rate-impact";
import { parseBody, rateImpactSchema } from "@/lib/server/api-schemas";
import { toLocalDateString } from "@/lib/schedule";
import type { ProposedRates } from "@/lib/rate-history";

/**
 * Which past lessons a rate change would reprice, if backdated. Saves nothing.
 * Body: the fields being changed, plus studentId for a student's own rates.
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const user = await getSessionUser(supabase);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = parseBody(rateImpactSchema, await req.json().catch(() => null));
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const studentId = body.studentId ?? null;
  const values: ProposedRates["values"] = {
    ...(body.defaultRateCents !== undefined && {
      [studentId ? "student_rate" : "studio_rate"]: body.defaultRateCents,
    }),
    ...(body.travelFeeCents !== undefined && {
      [studentId ? "student_travel_fee" : "studio_travel_fee"]: body.travelFeeCents,
    }),
    ...(!studentId &&
      body.durationRateCents !== undefined && {
        length_rates: body.durationRateCents,
      }),
    ...(!studentId &&
      body.rateBasis !== undefined && { rate_basis: body.rateBasis }),
  };

  try {
    const policy = await getPolicy(supabase, user.id);
    const today = toLocalDateString(new Date(), policy.timezone);
    const lessons = await loadRateImpact(supabase, {
      teacherId: user.id,
      policy,
      proposed: { studentId, values },
      today,
    });
    return NextResponse.json({ today, lessons });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

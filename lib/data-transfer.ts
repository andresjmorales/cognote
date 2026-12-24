import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/server/fetch-all";

export const DATA_EXPORT_VERSION = 2 as const;
/** v1 files (pre music/events/profile) import fine; missing tables are empty. */
const SUPPORTED_IMPORT_VERSIONS: readonly number[] = [1, 2];

export type StudioDataExport = {
  version: number;
  exportedAt: string;
  teacherId: string;
  /** Non-entitlement profile subset (v2+). Never includes hosted/Stripe fields. */
  teacher_profile?: { display_name?: string } | null;
  tables: {
    studio_policies: Record<string, unknown> | null;
    guardians: Record<string, unknown>[];
    students: Record<string, unknown>[];
    plans: Record<string, unknown>[];
    lesson_slots: Record<string, unknown>[];
    lessons: Record<string, unknown>[];
    attendance: Record<string, unknown>[];
    lesson_notes: Record<string, unknown>[];
    student_plans: Record<string, unknown>[];
    practice_sessions: Record<string, unknown>[];
    note_attempts: Record<string, unknown>[];
    flashcard_progress: Record<string, unknown>[];
    skill_dimensions: Record<string, unknown>[];
    skill_assessments: Record<string, unknown>[];
    invoices: Record<string, unknown>[];
    invoice_items: Record<string, unknown>[];
    payments: Record<string, unknown>[];
    // v2 additions (absent in v1 files)
    music_library_items?: Record<string, unknown>[];
    sheet_music_assignments?: Record<string, unknown>[];
    events?: Record<string, unknown>[];
    event_students?: Record<string, unknown>[];
    event_rsvps?: Record<string, unknown>[];
    credit_packages?: Record<string, unknown>[];
    credit_redemptions?: Record<string, unknown>[];
    studio_documents?: Record<string, unknown>[];
    studio_closures?: Record<string, unknown>[];
    reschedule_requests?: Record<string, unknown>[];
    practice_logs?: Record<string, unknown>[];
    rate_changes?: Record<string, unknown>[];
  };
};

/**
 * BYO payment/AI credentials never leave the account in an export file.
 * (Old export files that still contain them import fine; the keys are just
 * re-saved as configured.)
 */
const POLICY_SECRET_FIELDS = [
  "stripe_secret_key",
  "stripe_publishable_key",
  "stripe_webhook_secret",
  "ai_api_key",
] as const;

function stripPolicySecrets(
  policy: Record<string, unknown> | null
): Record<string, unknown> | null {
  if (!policy) return policy;
  const cleaned = { ...policy };
  for (const field of POLICY_SECRET_FIELDS) {
    cleaned[field] = null;
  }
  return cleaned;
}

/**
 * An export carries its credentials as null. Restoring those nulls would wipe
 * the keys the account has now, so leave the columns out instead.
 */
function omitEmptySecrets(policy: Record<string, unknown>): Record<string, unknown> {
  const kept = { ...policy };
  for (const field of POLICY_SECRET_FIELDS) {
    if (kept[field] == null) delete kept[field];
  }
  return kept;
}

type Row = Record<string, unknown> & { id: string };

/** Tables with their own teacher_id column. */
const OWNED_TABLES = [
  "guardians",
  "students",
  "plans",
  "lesson_slots",
  "lessons",
  "skill_dimensions",
  "invoices",
  "music_library_items",
  "events",
  "credit_packages",
  "credit_redemptions",
  "studio_documents",
  "studio_closures",
  "reschedule_requests",
  "practice_logs",
  "rate_changes",
] as const;

/**
 * Tables owned through a parent: the inner join that reaches the teacher, and
 * the filter path on it. The empty embed returns no extra columns of its own;
 * the key it leaves on each row is removed below. Filtering on the join, not on
 * a list of parent ids, keeps the request short however large the studio is.
 */
const CHILD_TABLES = {
  attendance: ["lessons!lesson_id!inner()", "lessons.teacher_id"],
  lesson_notes: ["lessons!inner()", "lessons.teacher_id"],
  student_plans: ["students!inner()", "students.teacher_id"],
  skill_assessments: ["students!inner()", "students.teacher_id"],
  practice_sessions: [
    "student_plans!inner(students!inner())",
    "student_plans.students.teacher_id",
  ],
  flashcard_progress: [
    "student_plans!inner(students!inner())",
    "student_plans.students.teacher_id",
  ],
  note_attempts: [
    "practice_sessions!inner(student_plans!inner(students!inner()))",
    "practice_sessions.student_plans.students.teacher_id",
  ],
  invoice_items: ["invoices!inner()", "invoices.teacher_id"],
  payments: ["invoices!inner()", "invoices.teacher_id"],
  sheet_music_assignments: [
    "music_library_items!inner()",
    "music_library_items.teacher_id",
  ],
  event_students: ["events!inner()", "events.teacher_id"],
  event_rsvps: ["events!inner()", "events.teacher_id"],
} as const satisfies Record<string, readonly [string, string]>;

/** Name the table in a failure, so the teacher's error says what broke. */
async function readTable(table: string, read: () => Promise<Row[]>) {
  try {
    return [table, await read()] as const;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`Could not export ${table.replaceAll("_", " ")}: ${reason}`);
  }
}

/**
 * Fetch every teacher-owned row for backup / migration. Throws if any table
 * cannot be read in full: a backup with silent gaps is worse than none.
 */
export async function buildStudioExport(
  supabase: SupabaseClient,
  teacherId: string
): Promise<StudioDataExport> {
  const [policyRes, profileRes, owned, children] = await Promise.all([
    supabase.from("studio_policies").select("*").eq("teacher_id", teacherId).maybeSingle(),
    supabase.from("teachers").select("display_name").eq("id", teacherId).maybeSingle(),
    Promise.all(
      OWNED_TABLES.map((table) =>
        readTable(table, () =>
          fetchAllRows<Row>(() =>
            supabase.from(table).select("*").eq("teacher_id", teacherId)
          )
        )
      )
    ),
    Promise.all(
      Object.entries(CHILD_TABLES).map(([table, [join, ownerPath]]) =>
        readTable(table, async () => {
          const rows = await fetchAllRows<Row>(() =>
            supabase.from(table).select(`*, ${join}`).eq(ownerPath, teacherId)
          );
          const joinKey = ownerPath.split(".")[0];
          for (const row of rows) delete row[joinKey];
          return rows;
        })
      )
    ),
  ]);
  if (policyRes.error) {
    throw new Error(`Could not export studio settings: ${policyRes.error.message}`);
  }
  if (profileRes.error) {
    throw new Error(`Could not export your profile: ${profileRes.error.message}`);
  }

  const rows = Object.fromEntries([...owned, ...children]) as Record<
    (typeof OWNED_TABLES)[number] | keyof typeof CHILD_TABLES,
    Row[]
  >;

  return {
    version: DATA_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    teacherId,
    teacher_profile: profileRes.data
      ? { display_name: (profileRes.data as { display_name?: string }).display_name ?? "" }
      : null,
    tables: {
      studio_policies: stripPolicySecrets(
        (policyRes.data as Record<string, unknown> | null) ?? null
      ),
      // Sheet music and studio documents are details only; the uploaded files
      // stay in Storage and are not part of the export file.
      ...rows,
    },
  };
}

function withTeacherId(
  rows: Record<string, unknown>[],
  teacherId: string
): Record<string, unknown>[] {
  return rows.map((row) => ({ ...row, teacher_id: teacherId }));
}

async function upsertAll(
  supabase: SupabaseClient,
  table: string,
  rows: Record<string, unknown>[],
  options?: { ignoreDuplicates: boolean }
): Promise<string | null> {
  if (rows.length === 0) return null;
  // Chunk to avoid payload limits
  const chunkSize = 200;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const { error } = await supabase.from(table).upsert(chunk, options);
    if (error) return `${table}: ${error.message}`;
  }
  return null;
}

/**
 * Restore a studio export into the current teacher's account.
 * Rows keep their original IDs; teacher_id is rewritten to the importer.
 * Existing rows with the same IDs are updated (upsert).
 */
export async function importStudioExport(
  supabase: SupabaseClient,
  teacherId: string,
  payload: StudioDataExport
): Promise<{ ok: true; counts: Record<string, number> } | { ok: false; error: string }> {
  if (!payload || !SUPPORTED_IMPORT_VERSIONS.includes(payload.version)) {
    return {
      ok: false,
      error: `Unsupported export version (expected one of ${SUPPORTED_IMPORT_VERSIONS.join(", ")})`,
    };
  }
  if (!payload.tables || typeof payload.tables !== "object") {
    return { ok: false, error: "Invalid export: missing tables" };
  }

  const t = payload.tables;
  const counts: Record<string, number> = {};

  const steps: {
    name: string;
    rows: Record<string, unknown>[];
    /** The table takes new rows only; ones already there are left as is. */
    appendOnly?: boolean;
  }[] = [
    {
      name: "studio_policies",
      rows: t.studio_policies
        ? [{ ...omitEmptySecrets(t.studio_policies), teacher_id: teacherId }]
        : [],
    },
    { name: "guardians", rows: withTeacherId(t.guardians ?? [], teacherId) },
    { name: "students", rows: withTeacherId(t.students ?? [], teacherId) },
    { name: "plans", rows: withTeacherId(t.plans ?? [], teacherId) },
    { name: "lesson_slots", rows: withTeacherId(t.lesson_slots ?? [], teacherId) },
    // Before lessons: with none yet, the rates restored above went in without
    // being logged as changes, so this log is the whole story.
    {
      name: "rate_changes",
      rows: withTeacherId(t.rate_changes ?? [], teacherId),
      appendOnly: true,
    },
    { name: "lessons", rows: withTeacherId(t.lessons ?? [], teacherId) },
    { name: "attendance", rows: t.attendance ?? [] },
    { name: "lesson_notes", rows: t.lesson_notes ?? [] },
    { name: "student_plans", rows: t.student_plans ?? [] },
    { name: "practice_sessions", rows: t.practice_sessions ?? [] },
    { name: "note_attempts", rows: t.note_attempts ?? [] },
    { name: "flashcard_progress", rows: t.flashcard_progress ?? [] },
    {
      name: "skill_dimensions",
      rows: withTeacherId(t.skill_dimensions ?? [], teacherId),
    },
    { name: "skill_assessments", rows: t.skill_assessments ?? [] },
    { name: "invoices", rows: withTeacherId(t.invoices ?? [], teacherId) },
    { name: "invoice_items", rows: t.invoice_items ?? [] },
    { name: "payments", rows: t.payments ?? [] },
    // v2 tables; absent (empty) in v1 files
    {
      name: "music_library_items",
      rows: withTeacherId(t.music_library_items ?? [], teacherId),
    },
    { name: "sheet_music_assignments", rows: t.sheet_music_assignments ?? [] },
    { name: "events", rows: withTeacherId(t.events ?? [], teacherId) },
    { name: "event_students", rows: t.event_students ?? [] },
    { name: "event_rsvps", rows: t.event_rsvps ?? [] },
    // Prepaid credits; after invoices and lessons, which they reference.
    {
      name: "credit_packages",
      rows: withTeacherId(t.credit_packages ?? [], teacherId),
    },
    {
      name: "credit_redemptions",
      rows: withTeacherId(t.credit_redemptions ?? [], teacherId),
    },
    {
      name: "studio_closures",
      rows: withTeacherId(t.studio_closures ?? [], teacherId),
    },
    {
      name: "reschedule_requests",
      rows: withTeacherId(t.reschedule_requests ?? [], teacherId),
    },
    {
      name: "practice_logs",
      rows: withTeacherId(t.practice_logs ?? [], teacherId),
    },
    // An export has no files in it, so a document is only worth restoring to
    // the account whose storage still holds its file.
    {
      name: "studio_documents",
      rows: withTeacherId(
        (t.studio_documents ?? []).filter((doc) =>
          String(doc.storage_path ?? "").startsWith(`${teacherId}/`)
        ),
        teacherId
      ),
    },
  ];

  for (const step of steps) {
    const err = await upsertAll(
      supabase,
      step.name,
      step.rows,
      step.appendOnly ? { ignoreDuplicates: true } : undefined
    );
    if (err) return { ok: false, error: err };
    counts[step.name] = step.rows.length;
  }

  // Teacher profile subset (v2): only fill in a display name if the account
  // doesn't have one yet. Never touches entitlement or Stripe columns.
  const importedName = payload.teacher_profile?.display_name?.trim();
  if (importedName) {
    const { data: teacherRow } = await supabase
      .from("teachers")
      .select("display_name")
      .eq("id", teacherId)
      .maybeSingle();
    if (teacherRow && !(teacherRow.display_name as string | null)?.trim()) {
      await supabase
        .from("teachers")
        .update({ display_name: importedName })
        .eq("id", teacherId);
      counts.teacher_profile = 1;
    }
  }

  return { ok: true, counts };
}

export function parseExportPayload(raw: unknown): StudioDataExport | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as StudioDataExport;
  if (!SUPPORTED_IMPORT_VERSIONS.includes(obj.version)) return null;
  if (!obj.tables || typeof obj.tables !== "object") return null;
  return obj;
}

/**
 * Client helper: archive or restore a family, optionally archiving its active
 * students too. Returns an error message on failure, null on success.
 */
export async function setFamilyArchived(
  guardianId: string,
  archived: boolean,
  opts: { includeStudents?: boolean } = {}
): Promise<string | null> {
  const fallback = archived
    ? "Couldn't archive this family"
    : "Couldn't restore this family";
  try {
    const res = await fetch(`/api/guardians/${guardianId}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        archived,
        includeStudents: Boolean(opts.includeStudents),
      }),
    });
    if (res.ok) return null;
    const data = await res.json().catch(() => ({}));
    return data.error ?? fallback;
  } catch {
    return fallback;
  }
}

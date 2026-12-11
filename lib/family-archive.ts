/** Client helper: archive or restore a family. Returns an error message on failure. */
export async function setFamilyArchived(
  guardianId: string,
  archived: boolean
): Promise<string | null> {
  try {
    const res = await fetch(`/api/guardians/${guardianId}/archive`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archived }),
    });
    if (res.ok) return null;
    const data = await res.json().catch(() => ({}));
    return data.error ?? (archived ? "Couldn't archive this family" : "Couldn't restore this family");
  } catch {
    return archived ? "Couldn't archive this family" : "Couldn't restore this family";
  }
}

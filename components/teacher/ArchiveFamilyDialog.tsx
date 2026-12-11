"use client";

import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { familyDisplayName } from "@/lib/guardians";
import { setFamilyArchived } from "@/lib/family-archive";
import type { FamilyGuardian, FamilyStudent } from "@/components/teacher/FamilyForm";

/**
 * Confirm archiving a family that still has active students, with the option
 * (on by default) to archive those students too. A family is usually archived
 * because it left, and its students left with it.
 */
export function ArchiveFamilyDialog({
  guardian,
  activeStudents,
  onClose,
  onArchived,
}: {
  guardian: FamilyGuardian;
  activeStudents: FamilyStudent[];
  onClose: () => void;
  onArchived: (archivedStudents: boolean) => void;
}) {
  const [includeStudents, setIncludeStudents] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = activeStudents.map((s) => s.name).join(", ");

  async function archive() {
    setBusy(true);
    setError(null);
    const err = await setFamilyArchived(guardian.id, true, { includeStudents });
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    onArchived(includeStudents);
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <Card className="max-w-sm w-full">
        <h3 className="font-semibold mb-2">
          Archive {familyDisplayName(guardian)}?
        </h3>
        <p className="text-sm text-muted mb-4">
          The family is hidden from your families list. Its invoices, history
          and portal link are kept, and you can restore it any time.
        </p>
        <label className="flex items-start gap-2 text-sm mb-4 cursor-pointer">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={includeStudents}
            onChange={(e) => setIncludeStudents(e.target.checked)}
          />
          <span>
            Also archive {activeStudents.length === 1 ? "its student" : "its students"}:{" "}
            <span className="font-medium">{names}</span>
          </span>
        </label>
        {error && (
          <p className="text-sm text-error mb-4" role="alert">
            {error}
          </p>
        )}
        <div className="flex gap-2 justify-end">
          <Button size="sm" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" disabled={busy} onClick={archive}>
            {busy ? "Archiving..." : "Archive"}
          </Button>
        </div>
      </Card>
    </div>
  );
}

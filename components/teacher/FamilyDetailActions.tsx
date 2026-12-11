"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { CopyLinkClient } from "@/components/teacher/CopyLinkClient";
import {
  FamilyForm,
  type FamilyGuardian,
  type FamilyStudent,
} from "@/components/teacher/FamilyForm";
import { familyDisplayName } from "@/lib/guardians";
import { setFamilyArchived } from "@/lib/family-archive";
import { useToast } from "@/components/ui/toast";
import { ArchiveFamilyDialog } from "@/components/teacher/ArchiveFamilyDialog";

/**
 * Action row + inline edit form for the family detail page. Server
 * components re-render via router.refresh() after mutations.
 */
export function FamilyDetailActions({
  guardian,
  students,
}: {
  guardian: FamilyGuardian;
  students: FamilyStudent[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<{
    message: string;
    canArchive: boolean;
  } | null>(null);
  const { showToast } = useToast();
  const archived = Boolean(guardian.archived_at);
  const [archiveDialog, setArchiveDialog] = useState(false);
  const activeMembers = students.filter(
    (s) => s.guardian_id === guardian.id && !s.archived_at
  );

  async function handleRotate() {
    setBusy(true);
    const res = await fetch(`/api/guardians/${guardian.id}/rotate-token`, {
      method: "POST",
    });
    setBusy(false);
    if (res.ok) router.refresh();
  }

  async function handleDelete() {
    setBusy(true);
    setDeleteError(null);
    const res = await fetch(`/api/guardians/${guardian.id}`, { method: "DELETE" });
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setDeleteError({
        message: data.error ?? "Couldn't delete this family",
        canArchive: data.canArchive === true,
      });
      return;
    }
    setConfirmDelete(false);
    router.push("/families");
    router.refresh();
  }

  async function handleArchive(next: boolean) {
    setBusy(true);
    const error = await setFamilyArchived(guardian.id, next);
    setBusy(false);
    if (error) {
      showToast(error, "error");
      return;
    }
    closeDeleteDialog();
    showToast(
      next
        ? `${familyDisplayName(guardian)} archived`
        : `${familyDisplayName(guardian)} restored`,
      "success"
    );
    router.refresh();
  }

  /** Ask about the family's students first when it still has active ones. */
  function requestArchive() {
    closeDeleteDialog();
    if (activeMembers.length > 0) {
      setArchiveDialog(true);
    } else {
      handleArchive(true);
    }
  }

  function closeDeleteDialog() {
    setConfirmDelete(false);
    setDeleteError(null);
  }

  return (
    <div>
      <div className="flex items-center gap-2 flex-wrap mb-4">
        <CopyLinkClient
          url={`/portal/${guardian.portal_token}`}
          title="Family portal link"
          label="Portal Link"
        />
        <Button size="sm" variant="secondary" onClick={() => setEditing((v) => !v)}>
          {editing ? "Close Editor" : "Edit Family"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={handleRotate}
          title="Generate a new family portal link. The old one stops working."
        >
          Reset Portal Link
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => (archived ? handleArchive(false) : requestArchive())}
          title={
            archived
              ? "Show this family in your families list again"
              : "Hide this family from your families list. Invoices, history and the portal link are kept."
          }
        >
          {archived ? "Restore Family" : "Archive Family"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-error"
          onClick={() => setConfirmDelete(true)}
        >
          Delete Family
        </Button>
      </div>

      {editing && (
        <FamilyForm
          guardian={guardian}
          students={students}
          onClose={() => setEditing(false)}
        />
      )}

      {archiveDialog && (
        <ArchiveFamilyDialog
          guardian={guardian}
          activeStudents={activeMembers}
          onClose={() => setArchiveDialog(false)}
          onArchived={(withStudents) => {
            setArchiveDialog(false);
            showToast(
              withStudents
                ? `${familyDisplayName(guardian)} and its students archived`
                : `${familyDisplayName(guardian)} archived`,
              "success"
            );
            router.refresh();
          }}
        />
      )}

      {confirmDelete && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <Card className="max-w-sm w-full">
            <h3 className="font-semibold mb-2">
              Delete {familyDisplayName(guardian)}?
            </h3>
            <p className="text-sm text-muted mb-4">
              The portal link stops working and students are unlinked from this
              family. Students and their practice history are kept.
            </p>
            {deleteError && (
              <p className="text-sm text-error mb-4" role="alert">
                {deleteError.canArchive && archived
                  ? "This family has invoices, so it can't be deleted: invoices are kept for your records. It's already archived and hidden from your families list."
                  : deleteError.message}
              </p>
            )}
            <div className="flex gap-2 justify-end">
              <Button size="sm" variant="secondary" onClick={closeDeleteDialog}>
                Cancel
              </Button>
              {deleteError?.canArchive && !archived ? (
                <Button size="sm" disabled={busy} onClick={requestArchive}>
                  {busy ? "Archiving..." : "Archive Instead"}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="error"
                  disabled={busy || deleteError?.canArchive}
                  onClick={handleDelete}
                >
                  {busy ? "Deleting..." : "Delete"}
                </Button>
              )}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

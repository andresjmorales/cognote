"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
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
import {
  IntakeInvitesPanel,
  type IntakeInvite,
} from "@/components/teacher/IntakeInvitesPanel";

export function FamiliesManager({
  guardians,
  students,
  intakeInvites,
  studioName,
  timezone,
  studentCap,
}: {
  guardians: FamilyGuardian[];
  students: FamilyStudent[];
  intakeInvites: IntakeInvite[];
  studioName: string | null;
  timezone: string;
  studentCap: { limit: number; active: number } | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<FamilyGuardian | null>(null);
  const [deleteError, setDeleteError] = useState<{
    message: string;
    canArchive: boolean;
  } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [archiving, setArchiving] = useState<FamilyGuardian | null>(null);
  const { showToast } = useToast();
  const editorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!editing) return;
    // Tall form: bring the card to the top of the viewport so the fields
    // are not stranded below the fold when Edit is clicked near the bottom.
    editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [editing]);

  async function handleDelete() {
    if (!confirmDelete) return;
    setBusy(true);
    setDeleteError(null);
    const res = await fetch(`/api/guardians/${confirmDelete.id}`, {
      method: "DELETE",
    });
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setDeleteError({
        message: data.error ?? "Couldn't delete this family",
        canArchive: data.canArchive === true,
      });
      return;
    }
    setConfirmDelete(null);
    router.refresh();
  }

  async function handleArchive(g: FamilyGuardian, archived: boolean) {
    setBusy(true);
    const error = await setFamilyArchived(g.id, archived);
    setBusy(false);
    if (error) {
      showToast(error, "error");
      return;
    }
    if (confirmDelete?.id === g.id) closeDeleteDialog();
    if (editing === g.id) setEditing(null);
    showToast(
      archived
        ? `${familyDisplayName(g)} archived`
        : `${familyDisplayName(g)} restored`,
      "success"
    );
    router.refresh();
  }

  function closeDeleteDialog() {
    setConfirmDelete(null);
    setDeleteError(null);
  }

  function activeMembers(g: FamilyGuardian) {
    return students.filter((s) => s.guardian_id === g.id && !s.archived_at);
  }

  /** Ask about the family's students first when it still has active ones. */
  function requestArchive(g: FamilyGuardian) {
    closeDeleteDialog();
    if (activeMembers(g).length > 0) {
      setArchiving(g);
    } else {
      handleArchive(g, true);
    }
  }

  function onArchivedFromDialog(g: FamilyGuardian, withStudents: boolean) {
    setArchiving(null);
    if (editing === g.id) setEditing(null);
    showToast(
      withStudents
        ? `${familyDisplayName(g)} and its students archived`
        : `${familyDisplayName(g)} archived`,
      "success"
    );
    router.refresh();
  }

  const activeGuardians = guardians.filter((g) => !g.archived_at);
  const archivedGuardians = guardians.filter((g) => g.archived_at);
  const visibleGuardians = showArchived
    ? [...activeGuardians, ...archivedGuardians]
    : activeGuardians;

  return (
    <div>
      {editing === "new" ? (
        <div ref={editorRef} className="scroll-mt-4">
          <FamilyForm
            key="new"
            guardian={null}
            students={students}
            onClose={() => setEditing(null)}
          />
        </div>
      ) : (
        <div className="mb-4 flex gap-2 flex-wrap">
          <Button size="sm" onClick={() => setEditing("new")}>
            Add Family
          </Button>
          {!intakeOpen && (
            <Button size="sm" variant="secondary" onClick={() => setIntakeOpen(true)}>
              Send Intake Form
            </Button>
          )}
        </div>
      )}

      <IntakeInvitesPanel
        invites={intakeInvites}
        studioName={studioName}
        timezone={timezone}
        studentCap={studentCap}
        open={intakeOpen}
        onClose={() => setIntakeOpen(false)}
      />

      {activeGuardians.length === 0 && editing === null && !showArchived ? (
        archivedGuardians.length > 0 ? (
          <Card className="text-center text-muted py-12">
            <p className="text-lg">No active families</p>
            <p className="text-sm">
              Archived families are hidden. Use Show Archived below to see them.
            </p>
          </Card>
        ) : (
        <Card className="text-center text-muted py-12">
          <p className="text-lg">No families yet</p>
          <p className="text-sm">
            Add a family yourself, or send an intake form so the parent can
            fill in their own details.
          </p>
        </Card>
        )
      ) : (
        <div className="flex flex-col gap-3">
          {visibleGuardians.map((g) => {
            const members = students.filter((s) => s.guardian_id === g.id);
            const primaryContact = [g.email, g.phone].filter(Boolean).join(" · ");
            const contacts = [
              // With an explicit family name, say who the primary contact is
              g.family_name
                ? `${g.name}${primaryContact ? ` — ${primaryContact}` : ""}`
                : primaryContact,
              g.secondary_name
                ? `${g.secondary_name}${
                    [g.secondary_email, g.secondary_phone].filter(Boolean).length > 0
                      ? ` — ${[g.secondary_email, g.secondary_phone].filter(Boolean).join(" · ")}`
                      : ""
                  }`
                : null,
            ].filter(Boolean);
            const isEditing = editing === g.id;
            return (
              <Card
                key={g.id}
                ref={isEditing ? editorRef : undefined}
                padding="sm"
                className={
                  isEditing
                    ? "scroll-mt-4 ring-2 ring-primary/35 border-primary/40"
                    : undefined
                }
              >
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <Link
                      href={`/families/${g.id}`}
                      className="font-semibold text-lg hover:text-primary transition-colors"
                    >
                      {familyDisplayName(g)}
                    </Link>
                    {g.archived_at && (
                      <span className="ml-2 align-middle text-xs font-medium text-muted border border-border rounded px-1.5 py-0.5">
                        Archived
                      </span>
                    )}
                    {contacts.length > 0 ? (
                      contacts.map((line, i) => (
                        <div key={i} className="text-sm text-muted">
                          {line}
                        </div>
                      ))
                    ) : (
                      <div className="text-sm text-muted">No contact info</div>
                    )}
                    <div className="text-xs text-muted mt-1">
                      {members.length > 0
                        ? `Students: ${members.map((m) => m.name).join(", ")}`
                        : "No students linked"}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <CopyLinkClient
                      url={`/portal/${g.portal_token}`}
                      title="Family portal link"
                      label="Portal Link"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-expanded={isEditing}
                      onClick={() => setEditing(isEditing ? null : g.id)}
                    >
                      {isEditing ? "Close" : "Edit"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        g.archived_at ? handleArchive(g, false) : requestArchive(g)
                      }
                      title={
                        g.archived_at
                          ? "Show this family in your families list again"
                          : "Hide this family from your families list. Invoices, history and the portal link are kept."
                      }
                    >
                      {g.archived_at ? "Restore" : "Archive"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-error"
                      onClick={() => setConfirmDelete(g)}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
                {isEditing && (
                  <div className="mt-4 pt-4 border-t border-border">
                    <FamilyForm
                      key={g.id}
                      guardian={g}
                      students={students}
                      onClose={() => setEditing(null)}
                      embedded
                    />
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {archivedGuardians.length > 0 && (
        <div className="mt-4">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={showArchived}
            onClick={() => setShowArchived((v) => !v)}
          >
            {showArchived
              ? "Hide Archived"
              : `Show Archived (${archivedGuardians.length})`}
          </Button>
        </div>
      )}

      {archiving && (
        <ArchiveFamilyDialog
          guardian={archiving}
          activeStudents={activeMembers(archiving)}
          onClose={() => setArchiving(null)}
          onArchived={(withStudents) => onArchivedFromDialog(archiving, withStudents)}
        />
      )}

      {confirmDelete && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <Card className="max-w-sm w-full">
            <h3 className="font-semibold mb-2">
              Delete {familyDisplayName(confirmDelete)}?
            </h3>
            <p className="text-sm text-muted mb-4">
              The portal link stops working and students are unlinked from this family.
              Students and their practice history are kept.
            </p>
            {deleteError && (
              <p className="text-sm text-error mb-4" role="alert">
                {deleteError.canArchive && confirmDelete.archived_at
                  ? "This family has invoices, so it can't be deleted: invoices are kept for your records. It's already archived and hidden from your families list."
                  : deleteError.message}
              </p>
            )}
            <div className="flex gap-2 justify-end">
              <Button size="sm" variant="secondary" onClick={closeDeleteDialog}>
                Cancel
              </Button>
              {deleteError?.canArchive && !confirmDelete.archived_at ? (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => requestArchive(confirmDelete)}
                >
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

"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { messageFromUploadResponse } from "@/lib/upload-errors";
import {
  STUDIO_DOCUMENT_ACCEPT,
  STUDIO_DOCUMENT_MAX_BYTES,
  STUDIO_DOCUMENT_TYPES_LABEL,
  documentKindLabel,
  fileTypeFor,
  formatBytes,
} from "@/lib/studio-documents";

export interface StudioDocument {
  id: string;
  title: string;
  description: string;
  originalFilename: string;
  byteSize: number;
  createdAt: string;
  sharedWithFamilies: boolean;
}

const fieldClass =
  "w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30";

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function UploadForm({ onDone }: { onDone: () => void }) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setError("Choose a file to upload.");
      return;
    }
    if (file.size > STUDIO_DOCUMENT_MAX_BYTES) {
      setError(`File exceeds ${STUDIO_DOCUMENT_MAX_BYTES / (1024 * 1024)}MB limit`);
      return;
    }
    setBusy(true);
    setError(null);
    const data = new FormData();
    data.set("file", file);
    data.set("title", title);
    data.set("description", description);
    data.set("shared_with_families", String(shared));
    try {
      const res = await fetch("/api/documents", { method: "POST", body: data });
      if (!res.ok) {
        setError((await messageFromUploadResponse(res)).message);
        return;
      }
      router.refresh();
      onDone();
    } catch {
      setError("Network error while uploading. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mb-3 space-y-3 rounded-xl border border-border bg-surface-dim/40 p-3"
    >
      <input
        ref={fileInputRef}
        id="studio-document-file"
        type="file"
        accept={STUDIO_DOCUMENT_ACCEPT}
        className="sr-only"
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null);
          setError(null);
        }}
      />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => fileInputRef.current?.click()}
        >
          {file ? "Change file" : "Choose file"}
        </Button>
        <span className="min-w-0 truncate text-sm text-muted" title={file?.name}>
          {file
            ? `${file.name} · ${formatBytes(file.size)}`
            : `${STUDIO_DOCUMENT_TYPES_LABEL}, up to ${STUDIO_DOCUMENT_MAX_BYTES / (1024 * 1024)}MB`}
        </span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor="studio-document-title"
            className="mb-1 block text-xs font-medium text-muted"
          >
            Title
          </label>
          <input
            id="studio-document-title"
            className={fieldClass}
            value={title}
            maxLength={200}
            placeholder="Optional (uses filename)"
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div>
          <label
            htmlFor="studio-document-description"
            className="mb-1 block text-xs font-medium text-muted"
          >
            Note
          </label>
          <input
            id="studio-document-description"
            className={fieldClass}
            value={description}
            maxLength={1000}
            placeholder="Optional, e.g. 2026–27 season"
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </div>
      <label className="flex cursor-pointer items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={shared}
          onChange={(e) => setShared(e.target.checked)}
        />
        <span>
          Share with families
          <span className="block text-xs text-muted">
            Every family can open it from their portal, under Studio Policies.
          </span>
        </span>
      </label>
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || !file}>
          {busy ? "Uploading…" : "Upload"}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function DocumentRow({ doc }: { doc: StudioDocument }) {
  const router = useRouter();
  const confirm = useConfirm();
  const { showToast } = useToast();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(doc.title);
  const [description, setDescription] = useState(doc.description);
  const [shared, setShared] = useState(doc.sharedWithFamilies);
  const [busy, setBusy] = useState(false);
  const opensInline = fileTypeFor(doc.originalFilename)?.inline ?? false;
  const fileUrl = `/api/documents/${doc.id}/file`;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    const res = await fetch(`/api/documents/${doc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, description }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      showToast("Could not save changes", "error");
      return;
    }
    setEditing(false);
    router.refresh();
  }

  async function toggleShared() {
    const next = !shared;
    setShared(next); // optimistic
    const res = await fetch(`/api/documents/${doc.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shared_with_families: next }),
    }).catch(() => null);
    if (!res?.ok) {
      setShared(!next);
      showToast("Could not change sharing", "error");
      return;
    }
    showToast(next ? "Shared with families" : "No longer shared with families", "success");
    router.refresh();
  }

  async function remove() {
    const ok = await confirm({
      title: "Delete document?",
      message: shared
        ? `“${doc.title}” will be permanently deleted and removed from every family's portal.`
        : `“${doc.title}” will be permanently deleted.`,
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    setBusy(true);
    const res = await fetch(`/api/documents/${doc.id}`, { method: "DELETE" }).catch(
      () => null
    );
    setBusy(false);
    if (!res?.ok) {
      showToast("Could not delete document", "error");
      return;
    }
    router.refresh();
  }

  if (editing) {
    return (
      <li className="py-3">
        <form onSubmit={save} className="space-y-2">
          <input
            aria-label="Title"
            className={fieldClass}
            value={title}
            maxLength={200}
            required
            autoFocus
            onChange={(e) => setTitle(e.target.value)}
          />
          <input
            aria-label="Note"
            className={fieldClass}
            value={description}
            maxLength={1000}
            placeholder="Note (optional)"
            onChange={(e) => setDescription(e.target.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy || !title.trim()}>
              Save
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setTitle(doc.title);
                setDescription(doc.description);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li className="flex items-start justify-between gap-3 py-3">
      <a
        href={opensInline ? fileUrl : `${fileUrl}?download=1`}
        target={opensInline ? "_blank" : undefined}
        rel={opensInline ? "noopener" : undefined}
        className="group min-w-0 flex-1"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium transition-colors group-hover:text-primary">
            {doc.title}
          </span>
          {shared && (
            <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
              Shared
            </span>
          )}
        </div>
        {doc.description && (
          <div className="truncate text-sm text-muted">{doc.description}</div>
        )}
        <div className="mt-0.5 text-xs text-muted">
          {documentKindLabel(doc.originalFilename)} · {formatBytes(doc.byteSize)} · Added{" "}
          {fmtDate(doc.createdAt)}
        </div>
      </a>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
        <button
          type="button"
          role="switch"
          aria-checked={shared}
          aria-label={`Share ${doc.title} with families`}
          title={shared ? "Visible on family portals" : "Only you can see this"}
          className="cursor-pointer rounded-lg px-2 py-1 text-sm text-muted hover:bg-surface-dim hover:text-foreground disabled:opacity-50"
          disabled={busy}
          onClick={toggleShared}
        >
          {shared ? "Unshare" : "Share"}
        </button>
        <a
          href={`${fileUrl}?download=1`}
          className="rounded-lg px-2 py-1 text-sm text-muted hover:bg-surface-dim hover:text-foreground"
          aria-label={`Download ${doc.title}`}
        >
          Download
        </a>
        <button
          type="button"
          className="cursor-pointer rounded-lg px-2 py-1 text-sm text-muted hover:bg-surface-dim hover:text-foreground disabled:opacity-50"
          disabled={busy}
          onClick={() => setEditing(true)}
          aria-label={`Rename ${doc.title}`}
        >
          Edit
        </button>
        <button
          type="button"
          className="cursor-pointer rounded-lg px-2 py-1 text-sm text-muted hover:bg-error/10 hover:text-error disabled:opacity-50"
          disabled={busy}
          onClick={remove}
          aria-label={`Delete ${doc.title}`}
        >
          Delete
        </button>
      </div>
    </li>
  );
}

export function StudioDocuments({ documents }: { documents: StudioDocument[] }) {
  const [uploading, setUploading] = useState(false);

  return (
    <Card padding="sm" id="documents">
      <div className="mb-1 flex items-start justify-between gap-3">
        <h2 className="font-semibold">Documents</h2>
        {!uploading && (
          <Button type="button" size="sm" onClick={() => setUploading(true)}>
            Upload
          </Button>
        )}
      </div>
      <p className="mb-3 text-sm text-muted">
        Keep your studio policy, contracts, syllabi, and other handouts in one
        place. Documents are private unless you share them, which puts them on
        every family&apos;s portal.
      </p>
      {uploading && <UploadForm onDone={() => setUploading(false)} />}
      {documents.length === 0 ? (
        !uploading && (
          <p className="rounded-xl border border-dashed border-border px-3 py-4 text-center text-sm text-muted">
            No documents yet.
          </p>
        )
      ) : (
        <ul className="divide-y divide-border">
          {documents.map((doc) => (
            <DocumentRow key={doc.id} doc={doc} />
          ))}
        </ul>
      )}
    </Card>
  );
}

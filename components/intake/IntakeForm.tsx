"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

interface StudentDraft {
  name: string;
  birthdate: string;
  notes: string;
}

const inputClass =
  "w-full px-3 py-2.5 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-base sm:text-sm";
const labelClass = "text-xs font-semibold text-muted uppercase tracking-wide";

const emptyStudent = (): StudentDraft => ({ name: "", birthdate: "", notes: "" });

/**
 * Public intake form a parent fills in from the teacher's personal link.
 * Mobile-first: most parents open it from a text message on a phone.
 */
export function IntakeForm({ token }: { token: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [showSecondary, setShowSecondary] = useState(false);
  const [secondaryName, setSecondaryName] = useState("");
  const [secondaryEmail, setSecondaryEmail] = useState("");
  const [secondaryPhone, setSecondaryPhone] = useState("");
  const [students, setStudents] = useState<StudentDraft[]>([emptyStudent()]);

  function updateStudent(index: number, patch: Partial<StudentDraft>) {
    setStudents((list) => list.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);

    const res = await fetch(`/api/join/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        email,
        phone,
        ...(showSecondary ? { secondaryName, secondaryEmail, secondaryPhone } : {}),
        students: students
          .filter((s) => s.name.trim())
          .map((s) => ({
            name: s.name,
            birthdate: s.birthdate || null,
            notes: s.notes,
          })),
      }),
    }).catch(() => null);

    const data = res ? await res.json().catch(() => ({})) : {};
    if (!res || !res.ok || !data.portalToken) {
      setError(
        (data as { error?: string }).error ??
          "Couldn't send the form. Check your connection and try again."
      );
      setBusy(false);
      return;
    }
    router.replace(
      `/portal/${data.portalToken}?welcome=${data.emailed ? "emailed" : "1"}`
    );
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5">
      <Card padding="sm" className="flex flex-col gap-3">
        <h2 className="font-semibold">Parent / guardian</h2>
        <p className="text-xs text-muted -mt-2">
          Adult student? Enter your own details here and add yourself as the
          student below.
        </p>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Full name</span>
          <input
            type="text"
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
            required
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Email</span>
          <input
            type="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={inputClass}
            required
          />
          <span className="text-xs text-muted">
            Lesson notes, invoices and your portal link are sent here.
          </span>
        </label>
        <label className="flex flex-col gap-1">
          <span className={labelClass}>Mobile phone (optional)</span>
          <input
            type="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className={inputClass}
          />
        </label>

        {showSecondary ? (
          <div className="flex flex-col gap-3 pt-3 border-t border-border">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm">Second parent / guardian</h3>
              <button
                type="button"
                onClick={() => {
                  setShowSecondary(false);
                  setSecondaryName("");
                  setSecondaryEmail("");
                  setSecondaryPhone("");
                }}
                className="text-xs text-muted hover:text-error underline cursor-pointer"
              >
                Remove
              </button>
            </div>
            <label className="flex flex-col gap-1">
              <span className={labelClass}>Full name</span>
              <input
                type="text"
                value={secondaryName}
                onChange={(e) => setSecondaryName(e.target.value)}
                className={inputClass}
                required
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className={labelClass}>Email (optional)</span>
              <input
                type="email"
                inputMode="email"
                value={secondaryEmail}
                onChange={(e) => setSecondaryEmail(e.target.value)}
                className={inputClass}
              />
              <span className="text-xs text-muted">
                If you add one, both parents get studio emails.
              </span>
            </label>
            <label className="flex flex-col gap-1">
              <span className={labelClass}>Mobile phone (optional)</span>
              <input
                type="tel"
                value={secondaryPhone}
                onChange={(e) => setSecondaryPhone(e.target.value)}
                className={inputClass}
              />
            </label>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowSecondary(true)}
            className="self-start text-sm text-primary hover:underline cursor-pointer"
          >
            + Add a second parent / guardian
          </button>
        )}
      </Card>

      {students.map((s, i) => (
        <Card key={i} padding="sm" className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">
              {students.length > 1 ? `Student ${i + 1}` : "Student"}
            </h2>
            {students.length > 1 && (
              <button
                type="button"
                onClick={() => setStudents((list) => list.filter((_, j) => j !== i))}
                className="text-xs text-muted hover:text-error underline cursor-pointer"
              >
                Remove
              </button>
            )}
          </div>
          <label className="flex flex-col gap-1">
            <span className={labelClass}>Student&apos;s name</span>
            <input
              type="text"
              value={s.name}
              onChange={(e) => updateStudent(i, { name: e.target.value })}
              className={inputClass}
              required
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className={labelClass}>Birthday (optional)</span>
            <input
              type="date"
              value={s.birthdate}
              onChange={(e) => updateStudent(i, { birthdate: e.target.value })}
              className={inputClass}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className={labelClass}>Anything your teacher should know? (optional)</span>
            <textarea
              rows={3}
              placeholder="Past experience, goals, favorite music, learning needs…"
              value={s.notes}
              onChange={(e) => updateStudent(i, { notes: e.target.value })}
              className={inputClass}
              maxLength={2000}
            />
          </label>
        </Card>
      ))}

      {students.length < 10 && (
        <button
          type="button"
          onClick={() => setStudents((list) => [...list, emptyStudent()])}
          className="self-start text-sm text-primary hover:underline cursor-pointer"
        >
          + Add another student
        </button>
      )}

      {error && (
        <p className="text-error text-sm" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy} className="w-full sm:w-auto sm:self-start">
        {busy ? "Sending…" : "Submit"}
      </Button>
    </form>
  );
}

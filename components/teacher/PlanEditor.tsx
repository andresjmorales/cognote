"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SymbolDisplay, hasSymbolPicture } from "@/components/music/SymbolDisplay";
import {
  NOTE_PRESETS,
  KEY_SIGNATURE_OPTIONS,
  accidentalOptionsForKey,
  KEY_SIG_GROUPS,
  keySigOptionsForScaleMode,
  displayKeySignatureName,
  type KeySigScaleMode,
} from "@/lib/music";
import {
  MUSICAL_SYMBOLS,
  symbolsByCategory,
  symbolTerm,
  type MusicalSymbol,
  type NamingSystem,
} from "@/lib/symbols";
import { DEFAULT_PLAN_LABELS, normalizePlanLabels } from "@/lib/plans";

const CLEF_OPTIONS = ["treble", "bass", "both"] as const;
/** 0 = untimed; other values are seconds per question (quiz mode only) */
const TIME_LIMIT_OPTIONS = [0, 5, 10, 15, 20, 30, 45, 60] as const;
const UNTIMED = 0;
const PLAN_TYPE_OPTIONS = [
  { value: "note_identification", label: "Note Identification" },
  { value: "key_signature_identification", label: "Key Signature Identification" },
  { value: "symbol_concepts", label: "Musical Symbols & Concepts" },
] as const;

const ALL_NOTES = [
  "C2", "D2", "E2", "F2", "G2", "A2", "B2",
  "C3", "D3", "E3", "F3", "G3", "A3", "B3",
  "C4", "D4", "E4", "F4", "G4", "A4", "B4",
  "C5", "D5", "E5", "F5", "G5", "A5", "B5",
  "C6", "D6", "E6", "F6", "G6", "A6", "B6",
  "C7",
];

interface PlanEditorProps {
  mode: "create" | "edit";
  planId?: string;
  initialData?: {
    name: string;
    is_template: boolean;
    plan_type: string;
    clef: "treble" | "bass" | "both";
    key_signature: string;
    include_sharps: boolean;
    include_flats: boolean;
    measures_shown: number;
    questions_per_lesson: number;
    answer_choices: number;
    notes: string[];
    symbols: MusicalSymbol[];
    labels: string[];
    teacher_notes: string;
    show_hints: boolean;
    key_sig_scale_mode?: KeySigScaleMode;
    key_signatures?: string[];
    time_limit_seconds?: number;
  };
  /** Studio's note-value vocabulary; labels the symbol picker. */
  noteNamingSystem?: NamingSystem;
}

export function PlanEditor({
  mode,
  planId,
  initialData,
  noteNamingSystem = "us",
}: PlanEditorProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState(initialData?.name ?? "");
  const [isTemplate, setIsTemplate] = useState(initialData?.is_template ?? true);
  const [planType, setPlanType] = useState(initialData?.plan_type ?? "note_identification");
  const [clef, setClef] = useState<"treble" | "bass" | "both">(initialData?.clef ?? "treble");
  const [keySignature, setKeySignature] = useState(initialData?.key_signature ?? "C major");
  const [includeSharps, setIncludeSharps] = useState(initialData?.include_sharps ?? false);
  const [includeFlats, setIncludeFlats] = useState(initialData?.include_flats ?? false);
  // Measures Shown UI is hidden (StaffRenderer draws a single measure).
  const [measuresShown] = useState(initialData?.measures_shown ?? 1);
  const [questionsPerLesson, setQuestionsPerLesson] = useState(initialData?.questions_per_lesson ?? 10);
  const [answerChoices, setAnswerChoices] = useState(initialData?.answer_choices ?? 4);
  const [selectedNotes, setSelectedNotes] = useState<string[]>(initialData?.notes ?? ["C4", "D4", "E4", "F4", "G4"]);
  const [presetKey, setPresetKey] = useState("Middle C Position");
  const [labels, setLabels] = useState<string[]>(
    normalizePlanLabels(initialData?.labels ?? [])
  );
  const [customLabel, setCustomLabel] = useState("");
  const [teacherNotes, setTeacherNotes] = useState(initialData?.teacher_notes ?? "");
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>(
    initialData?.symbols?.map((s) => s.id) ?? []
  );
  const [showHints, setShowHints] = useState(initialData?.show_hints ?? true);
  const [timeLimitSeconds, setTimeLimitSeconds] = useState(initialData?.time_limit_seconds ?? UNTIMED);
  const [keySigScaleMode, setKeySigScaleMode] = useState<KeySigScaleMode>(
    (initialData?.key_sig_scale_mode as KeySigScaleMode) ?? "major"
  );
  const [selectedKeySigs, setSelectedKeySigs] = useState<string[]>(
    initialData?.key_signatures ?? ["C major", "G major", "D major"]
  );

  const accidentalOpts = accidentalOptionsForKey(keySignature);

  useEffect(() => {
    if (!accidentalOpts.sharpsEnabled) setIncludeSharps(false);
    if (!accidentalOpts.flatsEnabled) setIncludeFlats(false);
  }, [keySignature, accidentalOpts.sharpsEnabled, accidentalOpts.flatsEnabled]);

  const keySigOptions = keySigOptionsForScaleMode(keySigScaleMode);
  useEffect(() => {
    if (planType !== "key_signature_identification") return;
    setSelectedKeySigs((prev) => prev.filter((k) => keySigOptions.includes(k)));
  }, [keySigScaleMode]); // eslint-disable-line react-hooks/exhaustive-deps

  function toggleKeySig(keyName: string) {
    setSelectedKeySigs((prev) =>
      prev.includes(keyName) ? prev.filter((k) => k !== keyName) : [...prev, keyName]
    );
  }

  function toggleKeySigGroup(groupKeys: string[]) {
    const validInMode = groupKeys.filter((k) => keySigOptions.includes(k));
    const allSelected = validInMode.every((k) => selectedKeySigs.includes(k));
    if (allSelected) {
      setSelectedKeySigs((prev) => prev.filter((k) => !validInMode.includes(k)));
    } else {
      setSelectedKeySigs((prev) => [...new Set([...prev, ...validInMode])]);
    }
  }

  function handlePresetChange(preset: string) {
    setPresetKey(preset);
    if (NOTE_PRESETS[preset]) {
      setSelectedNotes(NOTE_PRESETS[preset]);
    }
  }

  function toggleNote(note: string) {
    setSelectedNotes((prev) =>
      prev.includes(note) ? prev.filter((n) => n !== note) : [...prev, note]
    );
  }

  function toggleSymbol(symbolId: string) {
    setSelectedSymbols((prev) =>
      prev.includes(symbolId) ? prev.filter((s) => s !== symbolId) : [...prev, symbolId]
    );
  }

  function toggleCategory(category: string) {
    const categorySymbols = MUSICAL_SYMBOLS.filter((s) => s.category === category).map((s) => s.id);
    const allSelected = categorySymbols.every((id) => selectedSymbols.includes(id));
    if (allSelected) {
      setSelectedSymbols((prev) => prev.filter((id) => !categorySymbols.includes(id)));
    } else {
      setSelectedSymbols((prev) => [...new Set([...prev, ...categorySymbols])]);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    if (planType === "note_identification" && selectedNotes.length === 0) return;
    if (planType === "key_signature_identification" && selectedKeySigs.length === 0) return;
    if (planType === "symbol_concepts" && selectedSymbols.length === 0) return;

    setLoading(true);
    setError(null);

    try {
      const supabase = createClient();
      // The local session is enough here: the write below is checked by RLS /
      // storage policies, and getUser() would add a round trip to Auth.
      const user = (await supabase.auth.getSession()).data.session?.user;

      if (!user) {
        setError("Not authenticated");
        return;
      }

      const symbolData = selectedSymbols
        .map((id) => MUSICAL_SYMBOLS.find((s) => s.id === id))
        .filter(Boolean);

      const payload = {
        teacher_id: user.id,
        name: name.trim(),
        is_template: isTemplate,
        plan_type: planType,
        clef,
        key_signature: keySignature,
        include_sharps: includeSharps,
        include_flats: includeFlats,
        include_chords: false,
        measures_shown: measuresShown,
        questions_per_lesson: questionsPerLesson,
        answer_choices: answerChoices,
        notes: planType === "note_identification" ? selectedNotes : [],
        symbols: planType === "symbol_concepts" ? symbolData : [],
        key_sig_scale_mode: planType === "key_signature_identification" ? keySigScaleMode : "major",
        key_signatures: planType === "key_signature_identification" ? selectedKeySigs : [],
        labels: normalizePlanLabels(labels),
        teacher_notes: teacherNotes.trim(),
        show_hints: planType === "symbol_concepts" ? showHints : true,
        time_limit_seconds: timeLimitSeconds,
      };

      let resultId: string | null = null;
      if (mode === "edit" && planId) {
        const { teacher_id, ...updatePayload } = payload;
        void teacher_id;
        const result = await supabase
          .from("plans")
          .update(updatePayload)
          .eq("id", planId)
          .eq("teacher_id", user.id)
          .select()
          .single();
        if (result.error) {
          setError(result.error.message);
          return;
        }
        resultId = result.data.id;
      } else {
        const res = await fetch("/api/lessons", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: payload.name,
            isTemplate: payload.is_template,
            planType: payload.plan_type,
            clef: payload.clef,
            keySignature: payload.key_signature,
            includeSharps: payload.include_sharps,
            includeFlats: payload.include_flats,
            includeChords: payload.include_chords,
            measuresShown: payload.measures_shown,
            questionsPerLesson: payload.questions_per_lesson,
            answerChoices: payload.answer_choices,
            notes: payload.notes,
            symbols: payload.symbols,
            keySigScaleMode: payload.key_sig_scale_mode,
            keySignatures: payload.key_signatures,
            labels: payload.labels,
            teacherNotes: payload.teacher_notes,
            showHints: payload.show_hints,
            timeLimitSeconds: payload.time_limit_seconds,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(data.error ?? "Failed to create lesson");
          return;
        }
        resultId = data.id;
      }

      if (!resultId) {
        setError("Something went wrong");
        return;
      }

      router.push("/lessons");
      router.refresh();
    } catch {
      setError("Could not save the lesson. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  const isNoteMode = planType === "note_identification";
  const isKeySigMode = planType === "key_signature_identification";
  const grouped = symbolsByCategory();

  return (
    <form onSubmit={handleSubmit}>
      <Card className="mb-4">
        <h2 className="font-semibold mb-3">Basic Info</h2>
        <div className="space-y-3">
          <div>
            <label className="block text-sm text-muted mb-1">Plan Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder='e.g., "Week 3 — Treble Clef Basics"'
              className="w-full px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40"
              required
            />
          </div>

          <div>
            <label className="block text-sm text-muted mb-1">Plan Type</label>
            <div className="flex flex-wrap gap-2">
              {PLAN_TYPE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setPlanType(opt.value)}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                    planType === opt.value
                      ? "bg-primary text-white"
                      : "bg-surface-dim text-foreground hover:bg-border"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-sm text-muted mb-1">Labels</label>
            <p className="text-xs text-muted mb-2">
              Optional tags for organizing plans. They do not change the quiz.
            </p>
            <div className="flex flex-wrap gap-2 mb-2">
              {DEFAULT_PLAN_LABELS.map((preset) => {
                const selected = labels.some(
                  (l) => l.toLowerCase() === preset.toLowerCase()
                );
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setLabels((prev) =>
                        selected
                          ? prev.filter(
                              (l) => l.toLowerCase() !== preset.toLowerCase()
                            )
                          : normalizePlanLabels([...prev, preset])
                      );
                    }}
                    className={`px-3 py-1 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                      selected
                        ? "bg-primary text-white"
                        : "bg-surface-dim text-foreground hover:bg-border"
                    }`}
                  >
                    {preset}
                  </button>
                );
              })}
              {labels
                .filter(
                  (l) =>
                    !DEFAULT_PLAN_LABELS.some(
                      (p) => p.toLowerCase() === l.toLowerCase()
                    )
                )
                .map((custom) => (
                  <button
                    key={custom}
                    type="button"
                    onClick={() =>
                      setLabels((prev) => prev.filter((l) => l !== custom))
                    }
                    className="px-3 py-1 rounded-lg text-sm font-medium bg-primary text-white cursor-pointer"
                    title="Remove label"
                  >
                    {custom} ×
                  </button>
                ))}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={customLabel}
                onChange={(e) => setCustomLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const next = customLabel.trim();
                    if (!next) return;
                    setLabels((prev) => normalizePlanLabels([...prev, next]));
                    setCustomLabel("");
                  }
                }}
                placeholder="Add custom label"
                className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  const next = customLabel.trim();
                  if (!next) return;
                  setLabels((prev) => normalizePlanLabels([...prev, next]));
                  setCustomLabel("");
                }}
              >
                Add
              </Button>
            </div>
          </div>

          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={isTemplate}
              onChange={(e) => setIsTemplate(e.target.checked)}
              className="rounded"
            />
            Template (reusable)
          </label>

          <div>
            <label className="block text-sm text-muted mb-1">Teacher Notes</label>
            <textarea
              value={teacherNotes}
              onChange={(e) => setTeacherNotes(e.target.value)}
              placeholder="Private notes about this lesson plan (only you can see these)"
              rows={2}
              className="w-full px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40 text-sm resize-y"
            />
          </div>
        </div>
      </Card>

      {isNoteMode ? (
        <>
          <Card className="mb-4">
            <h2 className="font-semibold mb-3">Music Settings</h2>
            <div className="space-y-4">
              <div>
                <label className="block text-sm text-muted mb-1">Clef</label>
                <div className="flex gap-2">
                  {CLEF_OPTIONS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setClef(c)}
                      className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                        clef === c
                          ? "bg-primary text-white"
                          : "bg-surface-dim text-foreground hover:bg-border"
                      }`}
                    >
                      {c.charAt(0).toUpperCase() + c.slice(1)}
                    </button>
                  ))}
                </div>
              </div>

              {/* Key signature hidden for note-ID (staff doesn't show key sig; we still store default "C major") */}
              <div className="hidden" aria-hidden>
                <label className="block text-sm text-muted mb-1">Key Signature</label>
                <select
                  value={keySignature}
                  onChange={(e) => setKeySignature(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background"
                >
                  {KEY_SIGNATURE_OPTIONS.map((ks) => (
                    <option key={ks} value={ks}>{ks}</option>
                  ))}
                </select>
              </div>

              <div className="flex gap-4">
                <label
                  className={`flex items-center gap-2 text-sm ${
                    accidentalOpts.sharpsEnabled
                      ? "cursor-pointer"
                      : "opacity-40 cursor-not-allowed"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={includeSharps}
                    onChange={(e) => setIncludeSharps(e.target.checked)}
                    disabled={!accidentalOpts.sharpsEnabled}
                    className="rounded"
                  />
                  Include Sharps
                  {!accidentalOpts.sharpsEnabled && (
                    <span className="text-xs text-muted">(not used in {keySignature})</span>
                  )}
                </label>
                <label
                  className={`flex items-center gap-2 text-sm ${
                    accidentalOpts.flatsEnabled
                      ? "cursor-pointer"
                      : "opacity-40 cursor-not-allowed"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={includeFlats}
                    onChange={(e) => setIncludeFlats(e.target.checked)}
                    disabled={!accidentalOpts.flatsEnabled}
                    className="rounded"
                  />
                  Include Flats
                  {!accidentalOpts.flatsEnabled && (
                    <span className="text-xs text-muted">(not used in {keySignature})</span>
                  )}
                </label>
              </div>
            </div>
          </Card>

          <Card className="mb-4">
            <h2 className="font-semibold mb-3">Notes</h2>
            <div className="space-y-3">
              <div>
                <label className="block text-sm text-muted mb-1">Preset</label>
                <select
                  value={presetKey}
                  onChange={(e) => handlePresetChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40"
                >
                  {Object.keys(NOTE_PRESETS).map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm text-muted mb-2">
                  Selected Notes ({selectedNotes.length})
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {ALL_NOTES.map((note) => (
                    <button
                      key={note}
                      type="button"
                      onClick={() => toggleNote(note)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-mono font-semibold transition-colors cursor-pointer ${
                        selectedNotes.includes(note)
                          ? "bg-primary text-white"
                          : "bg-surface-dim text-muted hover:bg-border"
                      }`}
                    >
                      {note}
                    </button>
                  ))}
                </div>
          </div>
        </div>
      </Card>
        </>
      ) : isKeySigMode ? (
        <>
          <Card className="mb-4">
            <h2 className="font-semibold mb-3">Key Signature Settings</h2>
            <div className="space-y-4">
              <div>
                <label className="block text-sm text-muted mb-1">Scale</label>
                <div className="flex gap-2">
                  {(["major", "minor", "both"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setKeySigScaleMode(m)}
                      className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                        keySigScaleMode === m
                          ? "bg-primary text-white"
                          : "bg-surface-dim text-foreground hover:bg-border"
                      }`}
                    >
                      {m.charAt(0).toUpperCase() + m.slice(1)}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted mt-1">
                  Major only, minor only, or both (same signature can mean e.g. A major or F♯ minor).
                </p>
              </div>
              <div>
                <label className="block text-sm text-muted mb-1">Clef</label>
                <div className="flex gap-2">
                  {CLEF_OPTIONS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setClef(c)}
                      className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                        clef === c
                          ? "bg-primary text-white"
                          : "bg-surface-dim text-foreground hover:bg-border"
                      }`}
                    >
                      {c.charAt(0).toUpperCase() + c.slice(1)}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-sm text-muted mb-2">
                  Key signatures to quiz ({selectedKeySigs.length} selected)
                </label>
                <div className="space-y-3">
                  {KEY_SIG_GROUPS.map((group) => {
                    const keysInGroup = group.keys.filter((k) => keySigOptions.includes(k));
                    if (keysInGroup.length === 0) return null;
                    const allSelected = keysInGroup.every((k) => selectedKeySigs.includes(k));
                    const someSelected = keysInGroup.some((k) => selectedKeySigs.includes(k));
                    return (
                      <div key={group.label}>
                        <button
                          type="button"
                          onClick={() => toggleKeySigGroup(keysInGroup)}
                          className={`px-2.5 py-1 rounded text-xs font-semibold transition-colors mb-1.5 ${
                            allSelected
                              ? "bg-primary text-white"
                              : someSelected
                                ? "bg-primary/30 text-primary"
                                : "bg-surface-dim text-muted hover:bg-border"
                          }`}
                        >
                          {allSelected ? "✓ " : ""}{group.label}
                        </button>
                        <div className="flex flex-wrap gap-1.5">
                          {keysInGroup.map((keyName) => (
                            <button
                              key={keyName}
                              type="button"
                              onClick={() => toggleKeySig(keyName)}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                                selectedKeySigs.includes(keyName)
                                  ? "bg-primary text-white"
                                  : "bg-surface-dim text-muted hover:bg-border"
                              }`}
                            >
                              {displayKeySignatureName(keyName)}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </Card>
        </>
      ) : (
        <Card className="mb-4">
          <h2 className="font-semibold mb-3">
            Symbols &amp; Concepts ({selectedSymbols.length} selected)
          </h2>
          <div className="space-y-4">
            {Object.entries(grouped).map(([category, symbols]) => {
              const allSelected = symbols.every((s) => selectedSymbols.includes(s.id));
              const someSelected = symbols.some((s) => selectedSymbols.includes(s.id));
              return (
                <div key={category}>
                  <div className="flex items-center gap-2 mb-2">
                    <button
                      type="button"
                      onClick={() => toggleCategory(category)}
                      className={`px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                        allSelected
                          ? "bg-primary text-white"
                          : someSelected
                            ? "bg-primary/30 text-primary"
                            : "bg-surface-dim text-muted hover:bg-border"
                      }`}
                    >
                      {allSelected ? "✓" : ""} {category}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {symbols.map((sym) => (
                      <button
                        key={sym.id}
                        type="button"
                        onClick={() => toggleSymbol(sym.id)}
                        title={sym.definition}
                        className={`inline-flex min-h-9 items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                          selectedSymbols.includes(sym.id)
                            ? "bg-primary text-white"
                            : "bg-surface-dim text-muted hover:bg-border"
                        }`}
                      >
                        {hasSymbolPicture(sym.id) && (
                          <span aria-hidden="true" className="flex">
                            <SymbolDisplay symbolId={sym.id} symbolText={sym.symbol} size={18} />
                          </span>
                        )}
                        {symbolTerm(sym, noteNamingSystem)}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <Card className="mb-6">
        <h2 className="font-semibold mb-3">Lesson Settings</h2>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm text-muted mb-1">Questions per Lesson</label>
            <input
              type="number"
              min={5}
              max={30}
              value={questionsPerLesson}
              onChange={(e) => setQuestionsPerLesson(parseInt(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <div>
            <label className="block text-sm text-muted mb-1">Answer Choices</label>
            <select
              value={answerChoices}
              onChange={(e) => setAnswerChoices(parseInt(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40"
            >
              <option value={2}>2</option>
              <option value={4}>4</option>
              <option value={6}>6</option>
            </select>
          </div>
          <div className="col-span-2">
            <label className="block text-sm text-muted mb-1">Time Limit per Question</label>
            <select
              value={timeLimitSeconds}
              onChange={(e) => setTimeLimitSeconds(parseInt(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40"
            >
              {TIME_LIMIT_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s === UNTIMED ? "No limit (untimed)" : `${s} seconds`}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted mt-1">
              Applies to Quiz mode only. If time runs out, the question counts as incorrect. Free Practice and Flashcards are never timed.
            </p>
          </div>
          {/* Measures Shown hidden — StaffRenderer currently only supports single-measure display */}
          {!isNoteMode && (
            <div className="col-span-2">
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={showHints}
                  onChange={(e) => setShowHints(e.target.checked)}
                  className="rounded"
                />
                Show hints during quiz
              </label>
              <p className="text-xs text-muted mt-1 ml-6">
                When enabled, definitions (e.g. &ldquo;4 beats&rdquo;, &ldquo;Very loud&rdquo;) are shown beneath symbols. Disable for harder quizzes that require visual-only recognition.
              </p>
            </div>
          )}
        </div>
      </Card>

      {error && (
        <p className="text-error text-sm mb-4 text-center">{error}</p>
      )}

      <div className="flex gap-3 justify-end">
        <Button type="button" variant="secondary" onClick={() => router.back()}>
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={
            loading ||
            (isNoteMode && selectedNotes.length === 0) ||
            (isKeySigMode && selectedKeySigs.length === 0) ||
            (planType === "symbol_concepts" && selectedSymbols.length === 0)
          }
        >
          {loading ? "Saving..." : mode === "edit" ? "Save Changes" : "Create Lesson"}
        </Button>
      </div>
    </form>
  );
}

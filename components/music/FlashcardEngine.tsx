"use client";

import { useCallback, useRef, useState } from "react";
import { SoundToggle, usePlayNotes } from "./note-sound";
import { StaffRenderer } from "./StaffRenderer";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  type FlashcardState,
  type SRSRating,
  SRS_KID_LABELS,
  nextReviewState,
} from "@/lib/srs";
import { noteName, displayNoteName, displayKeySignatureName, shuffle, KEY_SIGNATURES } from "@/lib/music";
import { keyTriad, soundingMidi } from "@/lib/note-sound";
import { SymbolDisplay } from "./SymbolDisplay";
import { SymbolMemoryAid } from "./symbol-art";
import type { FlashcardItem } from "@/lib/flashcards";

export type { FlashcardItem };

export interface FlashcardReviewData {
  itemType: "note" | "symbol" | "key_signature";
  itemId: string;
  clef: "treble" | "bass" | "none";
  rating: SRSRating;
  newState: FlashcardState;
}

interface FlashcardEngineProps {
  cards: FlashcardItem[];
  keySignature?: string;
  onReview?: (data: FlashcardReviewData) => void;
  onQuit?: () => void;
}

/**
 * Anki-style session logic:
 * - "Got it!" or "Too easy!" (rating >= 3) → card graduates, removed from the pile
 * - "No clue" or "Tricky" (rating < 3)    → card goes back into the remaining pile
 * - Session ends when all cards have graduated
 */
export function FlashcardEngine({
  cards: initialCards,
  keySignature = "C major",
  onReview,
  onQuit,
}: FlashcardEngineProps) {
  const [queue, setQueue] = useState<FlashcardItem[]>(() => shuffle(initialCards));
  const [flipped, setFlipped] = useState(false);
  const [graduated, setGraduated] = useState(0);
  const total = initialCards.length;
  const playNotes = usePlayNotes();
  const hasSound = initialCards.some((c) => c.itemType !== "symbol");

  const vexKeySig = KEY_SIGNATURES[keySignature] ?? "C";
  const current = queue[0] ?? null;

  // Blocks double-taps on the rating buttons; re-armed on each flip so the
  // next card can be rated. Written only in event handlers (never in render).
  const ratingLockRef = useRef(false);

  const flip = useCallback(() => {
    ratingLockRef.current = false;
    setFlipped(true);
    if (current?.itemType === "note") {
      playNotes([soundingMidi(current.note, keySignature)]);
    } else if (current?.itemType === "key_signature") {
      playNotes(keyTriad(current.keyName));
    }
  }, [current, keySignature, playNotes]);

  const handleRating = useCallback(
    (rating: SRSRating) => {
      if (!current || ratingLockRef.current) return;
      ratingLockRef.current = true;

      const newState = nextReviewState(current.state, rating);
      onReview?.({
        itemType: current.itemType,
        itemId:
          current.itemType === "note" ? current.note :
          current.itemType === "key_signature" ? current.keyName :
          current.symbolId,
        clef: current.itemType === "note" || current.itemType === "key_signature" ? current.clef : "none",
        rating,
        newState,
      });
      setFlipped(false);

      if (rating >= 3) {
        setGraduated((g) => g + 1);
      }

      setQueue((prev) => {
        const rest = prev.slice(1);

        if (rating >= 3) {
          return rest;
        }

        const updated = { ...current, state: newState };
        const minPos = Math.max(1, Math.floor(rest.length / 2));
        const insertAt =
          rest.length <= 1
            ? rest.length
            : minPos + Math.floor(Math.random() * (rest.length - minPos + 1));
        const newQueue = [...rest];
        newQueue.splice(insertAt, 0, updated);
        return newQueue;
      });
    },
    [current, onReview]
  );

  if (!current || queue.length === 0) {
    return (
      <Card padding="lg" className="max-w-lg mx-auto text-center font-[family-name:var(--font-nunito)]">
        <div className="text-5xl mb-4">🎶</div>
        <h2 className="text-3xl font-bold mb-2">All done!</h2>
        <p className="text-lg text-muted mb-6">
          You finished all {total} card{total !== 1 ? "s" : ""}!
        </p>
        {onQuit && (
          <Button onClick={onQuit} variant="secondary">
            Go Back
          </Button>
        )}
      </Card>
    );
  }

  return (
    <div className="max-w-lg w-full mx-auto font-[family-name:var(--font-nunito)] flex flex-col">
      <div className="relative flex items-center justify-center text-sm text-muted mb-2 min-h-6">
        {graduated} of {total}
        {hasSound && (
          <span className="absolute right-0">
            <SoundToggle />
          </span>
        )}
      </div>

      <div className="h-2 bg-surface-dim rounded-full overflow-hidden mb-4">
        <div
          className="h-full bg-primary rounded-full transition-all duration-300"
          style={{ width: `${total > 0 ? (graduated / total) * 100 : 0}%` }}
        />
      </div>

      <Card
        className="mb-6 cursor-pointer select-none"
        style={{ minHeight: 280 }}
        onClick={() => !flipped && flip()}
      >
        <div className="flex flex-col items-center justify-center h-full" style={{ minHeight: 248 }}>
          {current.itemType === "note" ? (
            <>
              <StaffRenderer
                note={current.note}
                clef={current.clef}
                keySignature={vexKeySig}
              />
              {flipped && (
                <div className="mt-4 text-center">
                  <div className="text-4xl font-bold text-primary">
                    {displayNoteName(noteName(current.note))}
                  </div>
                  <div className="text-sm text-muted mt-1">
                    {displayNoteName(current.note)} — {current.clef} clef
                  </div>
                </div>
              )}
            </>
          ) : current.itemType === "key_signature" ? (
            <>
              <StaffRenderer
                clef={current.clef}
                keySignature={KEY_SIGNATURES[current.keyName] ?? "C"}
              />
              {flipped && (
                <div className="mt-4 text-center">
                  <div className="text-4xl font-bold text-primary">
                    {displayKeySignatureName(current.keyName)}
                  </div>
                  <div className="text-sm text-muted mt-1">
                    {current.clef} clef
                  </div>
                </div>
              )}
            </>
          ) : current.symbol.toLowerCase().trim() === current.term.toLowerCase().trim() ? (
            <>
              <div className="py-6 text-center">
                <div className="text-3xl font-bold">{current.term}</div>
              </div>
              {flipped && (
                <div className="text-center pb-2">
                  <div className="text-base text-muted">{current.definition}</div>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="py-4 flex flex-col items-center justify-center">
                <SymbolDisplay
                  symbolId={current.symbolId}
                  symbolText={current.symbol}
                  size={72}
                />
              </div>
              {flipped && (
                <div className="text-center pb-2">
                  <div className="text-3xl font-bold text-primary">{current.term}</div>
                  <div className="text-base text-muted mt-1">{current.definition}</div>
                  <SymbolMemoryAid symbolId={current.symbolId} />
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      <div className="grid grid-cols-4 gap-2" style={{ minHeight: 72 }}>
        {flipped ? (
          ([1, 2, 4, 5] as SRSRating[]).map((rating) => {
            const { emoji, text } = SRS_KID_LABELS[rating];
            const variant =
              rating === 5 ? "success" :
              rating === 4 ? "successLight" :
              rating === 2 ? "warning" :
              "error";
            return (
              <Button
                key={rating}
                variant={variant}
                size="lg"
                onClick={() => handleRating(rating)}
                className="flex flex-col gap-0.5 !py-3"
              >
                <span className="text-2xl">{emoji}</span>
                <span className="text-xs">{text}</span>
              </Button>
            );
          })
        ) : (
          <div className="col-span-4 flex justify-center">
            <Button size="lg" onClick={flip} className="w-full">
              Show Answer
            </Button>
          </div>
        )}
      </div>

      {onQuit && (
        <div className="mt-4 text-center">
          <Button variant="ghost" size="sm" onClick={onQuit}>
            I&apos;m Done
          </Button>
        </div>
      )}
    </div>
  );
}

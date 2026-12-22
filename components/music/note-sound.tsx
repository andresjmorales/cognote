"use client";

import { useCallback, useSyncExternalStore } from "react";
import { midiFrequency } from "@/lib/note-sound";

const STORAGE_KEY = "cognote-note-sound";

/** Relative loudness of each harmonic; phone speakers lose the lowest ones. */
const HARMONICS = [1, 0.5, 0.28, 0.14, 0.07];
const NOTE_SECONDS = 1.1;
const STAGGER_SECONDS = 0.13;

let context: AudioContext | null = null;
/** The last sound's volume, so a new one can fade it out. */
let playing: GainNode | null = null;

/**
 * Play notes softly, one after another into a chord. Call it from a tap:
 * browsers only allow sound after one. Never throws; a quiz must go on
 * without sound.
 */
function playMidi(notes: number[]): void {
  try {
    context ??= new AudioContext();
    const ctx = context;
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});

    const now = ctx.currentTime;
    playing?.gain.setTargetAtTime(0, now, 0.03);
    const master = ctx.createGain();
    master.gain.value = 0.22 / Math.sqrt(notes.length);
    master.connect(ctx.destination);
    playing = master;

    notes.forEach((midi, i) => {
      const start = now + i * STAGGER_SECONDS;
      HARMONICS.forEach((level, h) => {
        const oscillator = ctx.createOscillator();
        oscillator.frequency.value = midiFrequency(midi) * (h + 1);
        const envelope = ctx.createGain();
        // A struck string: quick attack, and higher harmonics die sooner.
        envelope.gain.setValueAtTime(0.0001, start);
        envelope.gain.exponentialRampToValueAtTime(level, start + 0.012);
        envelope.gain.exponentialRampToValueAtTime(
          0.0001,
          start + NOTE_SECONDS / (1 + h * 0.35)
        );
        oscillator.connect(envelope).connect(master);
        oscillator.start(start);
        oscillator.stop(start + NOTE_SECONDS);
      });
    });
  } catch {
    // No Web Audio here.
  }
}

const listeners = new Set<() => void>();
/** For browsers that refuse storage, the choice lasts until the page closes. */
let unsaved: boolean | null = null;

function isSoundOn(): boolean {
  if (unsaved !== null) return unsaved;
  try {
    return localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

function setSoundOn(on: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, on ? "on" : "off");
    unsaved = null;
  } catch {
    unsaved = on;
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Plays notes unless this device has sound turned off. */
export function usePlayNotes(): (midi: number[]) => void {
  return useCallback((midi: number[]) => {
    if (isSoundOn()) playMidi(midi);
  }, []);
}

/** Speaker button; the choice is remembered on this device. */
export function SoundToggle() {
  const on = useSyncExternalStore(subscribe, isSoundOn, () => true);
  return (
    <button
      type="button"
      onClick={() => {
        if (on) playing?.gain.setTargetAtTime(0, context?.currentTime ?? 0, 0.03);
        setSoundOn(!on);
      }}
      aria-pressed={on}
      aria-label="Note sounds"
      title={on ? "Turn note sounds off" : "Turn note sounds on"}
      className="p-2 -my-2 rounded-lg text-muted hover:text-foreground hover:bg-surface-dim cursor-pointer"
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M11 5 6 9H2v6h4l5 4z" fill="currentColor" />
        {on ? (
          <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
        ) : (
          <path d="m16 9 6 6M22 9l-6 6" />
        )}
      </svg>
    </button>
  );
}

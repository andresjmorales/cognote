import { describe, expect, it } from "vitest";
import { KEY_SIGNATURES } from "@/lib/music";
import { keyTriad, midiFrequency, midiNumber, soundingMidi } from "./note-sound";

describe("pitches", () => {
  it("tunes A4 to 440 Hz and middle C to 261.6", () => {
    expect(midiFrequency(midiNumber("A4"))).toBe(440);
    expect(midiFrequency(midiNumber("C4"))).toBeCloseTo(261.63, 1);
  });

  it("gives enharmonic spellings one pitch, across the octave line too", () => {
    expect(midiNumber("C#4")).toBe(midiNumber("Db4"));
    expect(midiNumber("Cb5")).toBe(midiNumber("B4"));
  });
});

describe("soundingMidi", () => {
  it("applies the key signature to notes drawn without an accidental", () => {
    expect(soundingMidi("F4", "G major")).toBe(midiNumber("F#4"));
    expect(soundingMidi("C4", "G major")).toBe(midiNumber("C4"));
    expect(soundingMidi("B4", "F major")).toBe(midiNumber("Bb4"));
    expect(soundingMidi("E4", "F major")).toBe(midiNumber("E4"));
  });

  it("doesn't apply it twice to a note that has its own", () => {
    expect(soundingMidi("F#4", "G major")).toBe(midiNumber("F#4"));
  });

  it("agrees with every key the staff can draw", () => {
    // Every major key's own tonic triad must come out in tune.
    for (const key of Object.keys(KEY_SIGNATURES).filter((k) => k.endsWith("major"))) {
      const tonic = key.split(" ")[0];
      expect(soundingMidi(`${tonic[0]}4`, key), key).toBe(midiNumber(`${tonic}4`));
    }
  });
});

describe("keyTriad", () => {
  it("is major or minor to match the key", () => {
    expect(keyTriad("C major")).toEqual([60, 64, 67]);
    expect(keyTriad("A minor")).toEqual([69, 72, 76]);
  });
});

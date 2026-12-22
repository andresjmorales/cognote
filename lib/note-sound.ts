import { KEY_SIGNATURES, parseNote } from "@/lib/music";

const SEMITONES: Record<string, number> = {
  C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11,
};
const ACCIDENTAL: Record<string, number> = { "#": 1, b: -1 };

const SHARP_ORDER = "FCGDAEB";
/** Sharps (positive) or flats (negative) in each signature the staff can draw. */
const SIGNATURE_ACCIDENTALS: Record<string, number> = {
  C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, "F#": 6, "C#": 7,
  F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7,
  Am: 0, Em: 1, Dm: -1, Gm: -2, Cm: -3,
};

/** MIDI number of a note name: "A4" is 69, "Cb4" is 59. */
export function midiNumber(note: string): number {
  const { name, octave } = parseNote(note);
  return 12 * (octave + 1) + SEMITONES[name[0]] + (ACCIDENTAL[name[1]] ?? 0);
}

export function midiFrequency(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

/**
 * The pitch a note on the staff sounds at: a note drawn without its own
 * accidental takes the key signature's.
 */
export function soundingMidi(note: string, keySignature = "C major"): number {
  const midi = midiNumber(note);
  const { name } = parseNote(note);
  if (name.length > 1) return midi;
  const count = SIGNATURE_ACCIDENTALS[KEY_SIGNATURES[keySignature] ?? "C"] ?? 0;
  if (count > 0 && SHARP_ORDER.slice(0, count).includes(name)) return midi + 1;
  // Flats are added in the opposite order: BEADGCF.
  if (count < 0 && SHARP_ORDER.slice(count).includes(name)) return midi - 1;
  return midi;
}

/** Root, third and fifth of a key such as "G major" or "F# minor". */
export function keyTriad(keyName: string): number[] {
  const [tonic, mode] = keyName.split(" ");
  const root = midiNumber(`${tonic}4`);
  return [root, root + (mode === "minor" ? 3 : 4), root + 7];
}

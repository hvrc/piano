// Piano-roll notes → engraved score: the pure half of Sheet view.
//
// The roll stores performed notes (any start, any length). Notation needs the opposite: a single
// voice per staff, every moment accounted for by a note or a rest, and every duration one of the
// shapes a notehead can actually take. So this module quantises, splits the notes between two
// staves, fills the gaps with rests, breaks durations that cross a beat or a bar into tied notes,
// guesses a key signature, and spells each pitch inside it.
//
// Plain JS + types only, so Node can import it with type stripping (tests).
import type { NoteData } from './../model/note.ts';
import { BEATS_PER_BAR } from './../timeline/grid.ts';

export type Clef = 'treble' | 'bass';

/** Where the two staves divide. Middle C and up is read in the treble clef. */
export const STAFF_SPLIT = 60;

/** Smallest value Sheet view will write. Anything shorter is rounded up to it. */
export const DEFAULT_UNIT = 0.25; // a sixteenth

const EPS = 1e-6;

// --- durations ---------------------------------------------------------------

/** The note shapes, longest first: [beats, undotted beats, dots]. A dot adds half the value. */
const SHAPES: { beats: number; base: number; dots: 0 | 1 | 2 }[] = [
  { beats: 4, base: 4, dots: 0 }, // whole
  { beats: 3, base: 2, dots: 1 }, // dotted half
  { beats: 2, base: 2, dots: 0 }, // half
  { beats: 1.5, base: 1, dots: 1 }, // dotted quarter
  { beats: 1, base: 1, dots: 0 }, // quarter
  { beats: 0.75, base: 0.5, dots: 1 }, // dotted eighth
  { beats: 0.5, base: 0.5, dots: 0 }, // eighth
  { beats: 0.375, base: 0.25, dots: 1 }, // dotted sixteenth
  { beats: 0.25, base: 0.25, dots: 0 }, // sixteenth
  { beats: 0.125, base: 0.125, dots: 0 }, // thirty-second
];

export interface Shape {
  base: number;
  dots: 0 | 1 | 2;
}

/**
 * Split a span into the note shapes that can be written at `start`, longest first.
 *
 * Readability rule: a note may only reach past the next quarter-note beat if it began on a beat.
 * Without it you get things like a dotted eighth hanging across beat 2, which is legal but is not
 * how anyone writes it.
 */
export function splitDuration(start: number, duration: number, unit = DEFAULT_UNIT): Shape[] {
  const out: Shape[] = [];
  let at = start;
  let left = duration;
  let guard = 0;
  while (left > unit / 2 && guard++ < 64) {
    const onBeat = Math.abs(at - Math.round(at)) < EPS;
    const nextBeat = Math.floor(at + EPS) + 1;
    const shape = SHAPES.find((s) => {
      if (s.beats > left + EPS) return false;
      if (s.beats < unit - EPS) return false;
      if (!onBeat && at + s.beats > nextBeat + EPS) return false;
      return true;
    });
    if (!shape) break;
    out.push({ base: shape.base, dots: shape.dots });
    at += shape.beats;
    left -= shape.beats;
  }
  return out;
}

/** Beats a shape lasts. */
export function shapeBeats(s: Shape): number {
  return s.base * (s.dots === 2 ? 1.75 : s.dots === 1 ? 1.5 : 1);
}

// --- key signature and spelling ---------------------------------------------

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
/** Semitones above C for each letter. */
const LETTER_SEMITONE = [0, 2, 4, 5, 7, 9, 11];
/** Order accidentals appear in a key signature. */
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]; // F C G D A E B
const FLAT_ORDER = [6, 2, 5, 1, 4, 0, 3]; // B E A D G C F

/** Which letters a signature of `fifths` alters, and by how much (+1 sharp, −1 flat). */
export function signatureAlters(fifths: number): Int8Array {
  const alters = new Int8Array(7);
  if (fifths > 0) for (let i = 0; i < fifths; i++) alters[SHARP_ORDER[i]] = 1;
  else for (let i = 0; i < -fifths; i++) alters[FLAT_ORDER[i]] = -1;
  return alters;
}

/** The pitch classes a signature makes available without an extra accidental. */
function scaleOf(fifths: number): Set<number> {
  const alters = signatureAlters(fifths);
  const pcs = new Set<number>();
  for (let l = 0; l < 7; l++) pcs.add((LETTER_SEMITONE[l] + alters[l] + 12) % 12);
  return pcs;
}

/**
 * Guess the key signature: the one needing the fewest written-in accidentals. Ties go to the
 * signature with fewer symbols, so a piece with no accidentals reads as C rather than as C♯.
 */
export function inferKey(notes: readonly NoteData[]): number {
  const weight = new Float64Array(12);
  for (const n of notes) weight[((n.pitch % 12) + 12) % 12] += Math.max(0.25, n.duration);
  let best = 0;
  let bestCost = Infinity;
  for (let fifths = -7; fifths <= 7; fifths++) {
    const scale = scaleOf(fifths);
    let cost = 0;
    for (let pc = 0; pc < 12; pc++) if (!scale.has(pc) && weight[pc] > 0) cost += weight[pc];
    cost += Math.abs(fifths) * 0.01; // nudge towards simpler signatures
    if (cost < bestCost - EPS) {
      bestCost = cost;
      best = fifths;
    }
  }
  return best;
}

export interface Spelled {
  /** 0 = C … 6 = B. */
  letter: number;
  /** −1 flat, 0 natural, +1 sharp. */
  alter: -1 | 0 | 1;
  /** Scientific octave (C4 = MIDI 60). */
  octave: number;
  /** Position on the staff: diatonic index, C0 = 0, rising by one per letter. */
  diatonic: number;
}

/** Spell a MIDI pitch inside a key signature, preferring letters the signature already alters. */
export function spell(pitch: number, fifths: number): Spelled {
  const alters = signatureAlters(fifths);
  const pc = ((pitch % 12) + 12) % 12;
  // Candidates: every letter that can name this pitch class with one accidental or none.
  let chosen: { letter: number; alter: -1 | 0 | 1 } | null = null;
  let bestScore = -Infinity;
  for (let letter = 0; letter < 7; letter++) {
    for (const alter of [0, 1, -1] as const) {
      if (((LETTER_SEMITONE[letter] + alter + 12) % 12) !== pc) continue;
      // Prefer the spelling the signature already implies, then no accidental, then match the
      // signature's flavour (sharp keys sharpen, flat keys flatten).
      let score = 0;
      if (alters[letter] === alter) score += 10;
      if (alter === 0) score += 4;
      if (fifths >= 0 && alter === 1) score += 1;
      if (fifths < 0 && alter === -1) score += 1;
      if (score > bestScore) {
        bestScore = score;
        chosen = { letter, alter };
      }
    }
  }
  const { letter, alter } = chosen!;
  // The octave follows the letter, not the pitch: B♯3 and C4 sound alike but sit an octave apart.
  const octave = Math.floor((pitch - alter) / 12) - 1;
  return { letter, alter, octave, diatonic: letter + 7 * octave };
}

/** An engraved note's written name: the letter, how far it is altered, and its octave. */
export function stepOf(n: { pitch: number; diatonic: number }): { step: string; alter: number; octave: number } {
  const letter = ((n.diatonic % 7) + 7) % 7;
  const octave = Math.floor(n.diatonic / 7);
  const natural = LETTER_SEMITONE[letter] + 12 * (octave + 1);
  return { step: LETTERS[letter], alter: n.pitch - natural, octave };
}

export function spelledName(s: Spelled): string {
  return LETTERS[s.letter] + (s.alter === 1 ? '#' : s.alter === -1 ? 'b' : '') + s.octave;
}

// --- the engraved score ------------------------------------------------------

export type Accidental = 'sharp' | 'flat' | 'natural' | null;

export interface EngravedNote {
  pitch: number;
  diatonic: number;
  accidental: Accidental;
  /** This notehead is the continuation of a tie from the previous event. */
  tiedFrom: boolean;
  /** A tie leaves this notehead towards the next event. */
  tiedTo: boolean;
}

export interface EngravedEvent {
  /** Absolute beat where it begins. */
  start: number;
  /** Beats it lasts. */
  beats: number;
  base: number;
  dots: 0 | 1 | 2;
  /** Empty for a rest. */
  notes: EngravedNote[];
  rest: boolean;
  /** Events sharing a beam group id are beamed together; −1 means unbeamed. */
  beam: number;
}

export interface EngravedStaff {
  clef: Clef;
  events: EngravedEvent[];
}

export interface EngravedMeasure {
  /** 0-based. */
  index: number;
  start: number;
  staves: EngravedStaff[];
}

export interface Score {
  measures: EngravedMeasure[];
  fifths: number;
  /** True when notes had to be shortened or moved to fit one voice per staff. */
  approximated: boolean;
}

interface Chord {
  start: number;
  beats: number;
  pitches: number[];
}

/** A stretch of one staff's single voice: a chord or (with no pitches) a rest. */
interface Span {
  start: number;
  beats: number;
  pitches: number[];
  /** It is the continuation of a tie from the previous bar. */
  tieFrom: boolean;
  /** It is tied onwards into the next bar. */
  tieTo: boolean;
}

/** Group a staff's notes into chords on the quantised grid, then make them a single voice. */
function toChords(notes: readonly NoteData[], unit: number): Chord[] {
  const byStart = new Map<number, Chord>();
  for (const n of notes) {
    const start = Math.round(n.start / unit) * unit;
    const beats = Math.max(unit, Math.round(n.duration / unit) * unit);
    let c = byStart.get(start);
    if (!c) byStart.set(start, (c = { start, beats, pitches: [] }));
    c.pitches.push(n.pitch);
    // One voice can only show one length per chord; the longest note wins.
    c.beats = Math.max(c.beats, beats);
  }
  const chords = [...byStart.values()].sort((a, b) => a.start - b.start);
  for (const c of chords) c.pitches.sort((a, b) => a - b);
  return chords;
}

/** Fill one staff's timeline with chords and the rests between them, clipped to each bar. */
function layOutVoice(chords: Chord[], bars: number, unit: number): Span[][] {
  const perBar: Span[][] = Array.from({ length: bars }, () => []);
  let at = 0;
  for (let i = 0; i < chords.length; i++) {
    const c = chords[i];
    const next = chords[i + 1];
    if (c.start < at - EPS) continue; // swallowed by the previous chord
    if (c.start > at + EPS) pushSpan(perBar, at, c.start - at, [], unit);
    // A chord stops where the next one starts: one voice cannot hold overlapping notes.
    const end = next ? Math.min(c.start + c.beats, next.start) : c.start + c.beats;
    const beats = Math.max(unit, end - c.start);
    pushSpan(perBar, c.start, beats, c.pitches, unit);
    at = c.start + beats;
  }
  const total = bars * BEATS_PER_BAR;
  if (at < total - EPS) pushSpan(perBar, at, total - at, [], unit);
  return perBar;
}

/**
 * Add a span to the bars it covers, cutting it at every bar line. A pitched span cut in two is
 * tied across the line, so it still reads as one sound.
 */
function pushSpan(perBar: Span[][], start: number, beats: number, pitches: number[], unit: number): void {
  let at = start;
  let left = beats;
  let first = true;
  while (left > unit / 2) {
    const bar = Math.floor(at / BEATS_PER_BAR + EPS);
    if (bar < 0 || bar >= perBar.length) return;
    const barEnd = (bar + 1) * BEATS_PER_BAR;
    const take = Math.min(left, barEnd - at);
    const tied = pitches.length > 0;
    perBar[bar].push({
      start: at,
      beats: take,
      pitches,
      tieFrom: tied && !first,
      tieTo: tied && left - take > unit / 2,
    });
    at += take;
    left -= take;
    first = false;
  }
}

/** Beams join runs of eighths-or-shorter inside one quarter-note beat. */
function assignBeams(events: EngravedEvent[]): void {
  let next = 0;
  let i = 0;
  while (i < events.length) {
    const e = events[i];
    if (e.rest || e.base > 0.5 + EPS) {
      i++;
      continue;
    }
    const beat = Math.floor(e.start + EPS);
    let j = i;
    while (
      j < events.length &&
      !events[j].rest &&
      events[j].base <= 0.5 + EPS &&
      Math.floor(events[j].start + EPS) === beat
    ) {
      j++;
    }
    if (j - i > 1) {
      const id = next++;
      for (let k = i; k < j; k++) events[k].beam = id;
    }
    i = Math.max(j, i + 1);
  }
}

export interface EngraveOptions {
  /** Quantisation grid in beats. */
  unit?: number;
  /** Override the inferred key signature. */
  fifths?: number;
  /** Pitch at and above which notes go on the treble staff. */
  split?: number;
}

/** Turn roll notes into measures of engraved events. */
export function engrave(notes: readonly NoteData[], opts: EngraveOptions = {}): Score {
  const unit = opts.unit ?? DEFAULT_UNIT;
  const split = opts.split ?? STAFF_SPLIT;
  const fifths = opts.fifths ?? inferKey(notes);

  let end = 0;
  for (const n of notes) end = Math.max(end, n.start + n.duration);
  const bars = Math.max(1, Math.ceil((end - EPS) / BEATS_PER_BAR));

  let approximated = false;
  const staffDefs: { clef: Clef; notes: NoteData[] }[] = [
    { clef: 'treble', notes: notes.filter((n) => n.pitch >= split) },
    { clef: 'bass', notes: notes.filter((n) => n.pitch < split) },
  ];

  // Per staff, per bar: the spans (chords and rests) that fill it.
  const spansByStaff = staffDefs.map((s) => {
    const chords = toChords(s.notes, unit);
    for (const n of s.notes) {
      if (Math.abs(Math.round(n.start / unit) * unit - n.start) > unit / 8) approximated = true;
    }
    return layOutVoice(chords, bars, unit);
  });

  const measures: EngravedMeasure[] = [];
  for (let bar = 0; bar < bars; bar++) {
    const staves: EngravedStaff[] = staffDefs.map((def, si) => {
      const events: EngravedEvent[] = [];
      // Accidentals last to the end of the bar, per letter and octave.
      const shown = new Map<number, -1 | 0 | 1>();
      const sigAlters = signatureAlters(fifths);
      for (const span of spansByStaff[si][bar]) {
        const shapes = splitDuration(span.start, span.beats, unit);
        if (!shapes.length) continue;
        let at = span.start;
        shapes.forEach((shape, k) => {
          const beats = shapeBeats(shape);
          const notes: EngravedNote[] = span.pitches.map((pitch) => {
            const s = spell(pitch, fifths);
            let accidental: Accidental = null;
            if (k === 0) {
              const seen = shown.get(s.diatonic);
              const expected = seen !== undefined ? seen : sigAlters[s.letter];
              if (s.alter !== expected) {
                // A note tied in from the last bar keeps its accidental through the tie, so the
                // sign is not written again — but it still counts as established for this bar.
                if (!span.tieFrom) accidental = s.alter === 1 ? 'sharp' : s.alter === -1 ? 'flat' : 'natural';
                shown.set(s.diatonic, s.alter);
              }
            }
            return {
              pitch,
              diatonic: s.diatonic,
              accidental,
              tiedFrom: k > 0 || span.tieFrom,
              tiedTo: k < shapes.length - 1 || span.tieTo,
            };
          });
          events.push({
            start: at,
            beats,
            base: shape.base,
            dots: shape.dots,
            notes,
            rest: span.pitches.length === 0,
            beam: -1,
          });
          at += beats;
        });
      }
      events.sort((a, b) => a.start - b.start);
      assignBeams(events);
      return { clef: def.clef, events };
    });
    measures.push({ index: bar, start: bar * BEATS_PER_BAR, staves });
  }

  return { measures, fifths, approximated };
}

/** Bottom staff line as a diatonic index: E4 for treble, G2 for bass. */
export function bottomLine(clef: Clef): number {
  return clef === 'treble' ? 2 + 7 * 4 : 4 + 7 * 2;
}

/** How many half-spaces above the bottom line a notehead sits. */
export function staffOffset(diatonic: number, clef: Clef): number {
  return diatonic - bottomLine(clef);
}

/** The accidentals a key signature draws, as staff offsets in the order they are written. */
export function signatureLayout(fifths: number, clef: Clef): { offset: number; sharp: boolean }[] {
  const out: { offset: number; sharp: boolean }[] = [];
  const sharp = fifths > 0;
  const order = sharp ? SHARP_ORDER : FLAT_ORDER;
  // Octaves chosen so the symbols land where engravers put them.
  const trebleOct: Record<number, number> = { 3: 5, 0: 5, 4: 5, 1: 5, 5: 4, 2: 5, 6: 4 };
  const trebleFlat: Record<number, number> = { 6: 4, 2: 5, 5: 4, 1: 5, 4: 4, 0: 5, 3: 4 };
  for (let i = 0; i < Math.abs(fifths); i++) {
    const letter = order[i];
    const oct = (sharp ? trebleOct : trebleFlat)[letter] - (clef === 'treble' ? 0 : 2);
    out.push({ offset: staffOffset(letter + 7 * oct, clef), sharp });
  }
  return out;
}

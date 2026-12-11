// The pure half of Sheet view: durations, key inference, spelling, measures, rests, beams.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bottomLine,
  engrave,
  inferKey,
  shapeBeats,
  signatureAlters,
  signatureLayout,
  spell,
  spelledName,
  splitDuration,
  staffOffset,
} from '../src/music/notation.ts';
import type { NoteData } from '../src/model/note.ts';

const n = (pitch: number, start: number, duration: number, velocity = 100): NoteData => ({
  pitch,
  start,
  duration,
  velocity,
});

// --- durations ---------------------------------------------------------------

test('splitDuration writes plain values as one note', () => {
  assert.deepEqual(splitDuration(0, 4), [{ base: 4, dots: 0 }]);
  assert.deepEqual(splitDuration(0, 2), [{ base: 2, dots: 0 }]);
  assert.deepEqual(splitDuration(0, 1), [{ base: 1, dots: 0 }]);
  assert.deepEqual(splitDuration(0, 0.5), [{ base: 0.5, dots: 0 }]);
  assert.deepEqual(splitDuration(0, 0.25), [{ base: 0.25, dots: 0 }]);
});

test('splitDuration uses dots instead of ties where it can', () => {
  assert.deepEqual(splitDuration(0, 3), [{ base: 2, dots: 1 }]);
  assert.deepEqual(splitDuration(0, 1.5), [{ base: 1, dots: 1 }]);
  assert.deepEqual(splitDuration(0, 0.75), [{ base: 0.5, dots: 1 }]);
});

test('splitDuration ties what no single shape can write', () => {
  // 3.5 beats = dotted half + eighth.
  assert.deepEqual(splitDuration(0, 3.5), [
    { base: 2, dots: 1 },
    { base: 0.5, dots: 0 },
  ]);
  // 1.25 = quarter + sixteenth.
  assert.deepEqual(splitDuration(0, 1.25), [
    { base: 1, dots: 0 },
    { base: 0.25, dots: 0 },
  ]);
});

test('splitDuration keeps off-beat notes from reaching across a beat', () => {
  // An eighth starting on the second half of beat 1 ends exactly on beat 2: fine as one eighth.
  assert.deepEqual(splitDuration(0.5, 0.5), [{ base: 0.5, dots: 0 }]);
  // A quarter's worth starting there must be written as two tied eighths, not one quarter.
  assert.deepEqual(splitDuration(0.5, 1), [
    { base: 0.5, dots: 0 },
    { base: 0.5, dots: 0 },
  ]);
  for (const shapes of [splitDuration(0.25, 1.5), splitDuration(0.75, 2)]) {
    let at = 0;
    for (const s of shapes) at += shapeBeats(s);
    assert.ok(shapes.length >= 2, 'off-beat spans need tying');
    assert.ok(at > 0);
  }
});

test('splitDuration conserves total length', () => {
  for (const start of [0, 0.25, 0.5, 0.75, 1, 1.5, 2.25, 3]) {
    for (const dur of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 3.75, 4]) {
      const total = splitDuration(start, dur).reduce((a, s) => a + shapeBeats(s), 0);
      assert.ok(
        Math.abs(total - dur) < 1e-9,
        `start ${start} dur ${dur}: wrote ${total}`,
      );
    }
  }
});

test('splitDuration rounds a too-short note up to the grid', () => {
  assert.deepEqual(splitDuration(0, 0.01), []);
  assert.deepEqual(splitDuration(0, 0.25, 0.25), [{ base: 0.25, dots: 0 }]);
});

// --- key signatures and spelling --------------------------------------------

test('signatureAlters follows the order of sharps and flats', () => {
  assert.deepEqual([...signatureAlters(0)], [0, 0, 0, 0, 0, 0, 0]);
  // G major: one sharp, on F.
  assert.deepEqual([...signatureAlters(1)], [0, 0, 0, 1, 0, 0, 0]);
  // F major: one flat, on B.
  assert.deepEqual([...signatureAlters(-1)], [0, 0, 0, 0, 0, 0, -1]);
  // D major: F# and C#.
  assert.deepEqual([...signatureAlters(2)], [1, 0, 0, 1, 0, 0, 0]);
});

test('inferKey picks the signature that needs fewest written accidentals', () => {
  const cMajor = [60, 62, 64, 65, 67, 69, 71].map((p, i) => n(p, i, 1));
  assert.equal(inferKey(cMajor), 0);
  // D major scale: F# and C#.
  const dMajor = [62, 64, 66, 67, 69, 71, 73].map((p, i) => n(p, i, 1));
  assert.equal(inferKey(dMajor), 2);
  // F major scale: Bb.
  const fMajor = [65, 67, 69, 70, 72, 74, 76].map((p, i) => n(p, i, 1));
  assert.equal(inferKey(fMajor), -1);
});

test('inferKey weights by duration, so passing notes do not pick the key', () => {
  const notes = [...[62, 66, 69].map((p, i) => n(p, i * 4, 4)), n(61, 20, 0.25)];
  assert.equal(inferKey(notes), 2); // still D major despite the brief C#/Db
});

test('spell names pitches inside the key', () => {
  assert.equal(spelledName(spell(60, 0)), 'C4');
  assert.equal(spelledName(spell(66, 2)), 'F#4'); // D major: F#
  assert.equal(spelledName(spell(70, -1)), 'Bb4'); // F major: Bb
  assert.equal(spelledName(spell(61, 0)), 'C#4'); // C major: a sharp by default
  assert.equal(spelledName(spell(70, -2)), 'Bb4');
});

test('spell keeps the octave with the letter', () => {
  assert.equal(spelledName(spell(59, 0)), 'B3');
  assert.equal(spelledName(spell(60, 0)), 'C4');
  assert.equal(spelledName(spell(72, 0)), 'C5');
  assert.equal(spelledName(spell(21, 0)), 'A0'); // lowest piano key
  assert.equal(spelledName(spell(108, 0)), 'C8'); // highest
});

test('staff offsets put the clefs where they belong', () => {
  // Treble: bottom line E4, middle line B4, top line F5.
  assert.equal(staffOffset(spell(64, 0).diatonic, 'treble'), 0);
  assert.equal(staffOffset(spell(71, 0).diatonic, 'treble'), 4);
  assert.equal(staffOffset(spell(77, 0).diatonic, 'treble'), 8);
  // Middle C sits one half-space below the treble staff.
  assert.equal(staffOffset(spell(60, 0).diatonic, 'treble'), -2);
  // Bass: bottom line G2, middle line D3, top line A3.
  assert.equal(staffOffset(spell(43, 0).diatonic, 'bass'), 0);
  assert.equal(staffOffset(spell(50, 0).diatonic, 'bass'), 4);
  assert.equal(staffOffset(spell(57, 0).diatonic, 'bass'), 8);
  // Middle C sits one half-space above the bass staff.
  assert.equal(staffOffset(spell(60, 0).diatonic, 'bass'), 10);
  assert.equal(bottomLine('treble') - bottomLine('bass'), 12);
});

test('signatureLayout draws one symbol per sharp or flat', () => {
  assert.equal(signatureLayout(0, 'treble').length, 0);
  assert.equal(signatureLayout(3, 'treble').length, 3);
  assert.equal(signatureLayout(-4, 'bass').length, 4);
  assert.ok(signatureLayout(2, 'treble').every((s) => s.sharp));
  assert.ok(signatureLayout(-2, 'treble').every((s) => !s.sharp));
  // F# in a sharp key sits on the top line of the treble staff.
  assert.equal(signatureLayout(1, 'treble')[0].offset, 8);
  // The same signature sits two staff steps lower in the bass clef.
  assert.equal(signatureLayout(1, 'bass')[0].offset, 6);
});

// --- engraving ---------------------------------------------------------------

test('engrave splits the hands at middle C', () => {
  const score = engrave([n(72, 0, 1), n(48, 0, 1)]);
  assert.equal(score.measures.length, 1);
  const [treble, bass] = score.measures[0].staves;
  assert.equal(treble.clef, 'treble');
  assert.equal(bass.clef, 'bass');
  assert.deepEqual(treble.events[0].notes.map((x) => x.pitch), [72]);
  assert.deepEqual(bass.events[0].notes.map((x) => x.pitch), [48]);
});

test('engrave fills every bar completely, on both staves', () => {
  const score = engrave([n(60, 0, 1), n(64, 2, 0.5), n(43, 1, 1), n(72, 9, 2)]);
  for (const m of score.measures) {
    for (const s of m.staves) {
      const total = s.events.reduce((a, e) => a + e.beats, 0);
      assert.ok(
        Math.abs(total - 4) < 1e-9,
        `bar ${m.index} ${s.clef} holds ${total} beats, not 4`,
      );
      // Events run in order with no gaps.
      let at = m.start;
      for (const e of s.events) {
        assert.ok(Math.abs(e.start - at) < 1e-9, `gap in bar ${m.index} ${s.clef}`);
        at += e.beats;
      }
    }
  }
});

test('engrave turns silence into rests', () => {
  const score = engrave([n(60, 2, 1)]);
  const treble = score.measures[0].staves[0];
  assert.ok(treble.events.length >= 2);
  assert.equal(treble.events[0].rest, true);
  const sounding = treble.events.find((e) => !e.rest)!;
  assert.equal(sounding.start, 2);
  assert.deepEqual(sounding.notes.map((x) => x.pitch), [60]);
  // An empty bass staff is a bar of rest.
  const bass = score.measures[0].staves[1];
  assert.ok(bass.events.every((e) => e.rest));
  assert.equal(bass.events.reduce((a, e) => a + e.beats, 0), 4);
});

test('engrave stacks simultaneous notes into one chord', () => {
  const score = engrave([n(60, 0, 2), n(64, 0, 2), n(67, 0, 2)]);
  const ev = score.measures[0].staves[0].events[0];
  assert.deepEqual(ev.notes.map((x) => x.pitch), [60, 64, 67]);
  assert.equal(ev.base, 2);
  assert.equal(ev.dots, 0);
});

test('engrave ties a note that crosses a bar line', () => {
  const score = engrave([n(60, 3, 2)]); // starts on beat 4, lasts into the next bar
  const first = score.measures[0].staves[0].events.find((e) => !e.rest)!;
  const second = score.measures[1].staves[0].events.find((e) => !e.rest)!;
  assert.equal(first.notes[0].tiedTo, true);
  assert.equal(second.notes[0].tiedFrom, true);
  assert.equal(first.beats + second.beats, 2);
});

test('engrave shows an accidental once per bar, then remembers it', () => {
  const score = engrave([n(61, 0, 1), n(61, 1, 1), n(61, 4, 1)], { fifths: 0 });
  const bar0 = score.measures[0].staves[0].events.filter((e) => !e.rest);
  assert.equal(bar0[0].notes[0].accidental, 'sharp');
  assert.equal(bar0[1].notes[0].accidental, null, 'repeat in the same bar needs no sign');
  const bar1 = score.measures[1].staves[0].events.filter((e) => !e.rest);
  assert.equal(bar1[0].notes[0].accidental, 'sharp', 'a new bar shows it again');
});

test('engrave writes no accidental for notes the signature covers', () => {
  const score = engrave([n(66, 0, 1)], { fifths: 2 }); // F# in D major
  const ev = score.measures[0].staves[0].events.find((e) => !e.rest)!;
  assert.equal(ev.notes[0].accidental, null);
  // The same pitch in C major does need one.
  const plain = engrave([n(66, 0, 1)], { fifths: 0 });
  assert.equal(plain.measures[0].staves[0].events.find((e) => !e.rest)!.notes[0].accidental, 'sharp');
});

test('engrave cancels the signature with a natural', () => {
  const score = engrave([n(65, 0, 1)], { fifths: 2 }); // F natural in D major
  const ev = score.measures[0].staves[0].events.find((e) => !e.rest)!;
  assert.equal(ev.notes[0].accidental, 'natural');
});

test('engrave beams eighths within a beat but not across one', () => {
  const eighths = [0, 0.5, 1, 1.5].map((s) => n(60, s, 0.5));
  const score = engrave(eighths);
  const evs = score.measures[0].staves[0].events.filter((e) => !e.rest);
  assert.equal(evs.length, 4);
  assert.notEqual(evs[0].beam, -1);
  assert.equal(evs[0].beam, evs[1].beam, 'the pair in beat 1 is beamed');
  assert.equal(evs[2].beam, evs[3].beam, 'the pair in beat 2 is beamed');
  assert.notEqual(evs[0].beam, evs[2].beam, 'different beats are separate beams');
});

test('engrave leaves a lone eighth unbeamed, and never beams quarters', () => {
  const lone = engrave([n(60, 0, 0.5), n(60, 1, 1)]);
  const evs = lone.measures[0].staves[0].events.filter((e) => !e.rest);
  assert.equal(evs[0].beam, -1);
  const quarters = engrave([0, 1, 2, 3].map((s) => n(60, s, 1)));
  assert.ok(quarters.measures[0].staves[0].events.every((e) => e.beam === -1));
});

test('engrave shortens a note that another starts under, keeping one voice', () => {
  // Two notes on the same staff overlapping: the first must stop where the second begins.
  const score = engrave([n(60, 0, 4), n(64, 1, 1)]);
  const evs = score.measures[0].staves[0].events;
  assert.equal(evs[0].notes[0].pitch, 60);
  assert.equal(evs[0].beats, 1, 'the held note is cut at the next attack');
  assert.equal(evs[1].notes[0].pitch, 64);
});

test('engrave flags that it had to approximate off-grid input', () => {
  assert.equal(engrave([n(60, 0, 1), n(62, 1, 1)]).approximated, false);
  assert.equal(engrave([n(60, 0.07, 0.93)]).approximated, true);
});

test('engrave handles an empty roll', () => {
  const score = engrave([]);
  assert.equal(score.measures.length, 1);
  for (const s of score.measures[0].staves) {
    assert.equal(s.events.reduce((a, e) => a + e.beats, 0), 4);
    assert.ok(s.events.every((e) => e.rest));
  }
});

test('engrave covers every bar up to the last note', () => {
  const score = engrave([n(60, 0, 1), n(60, 20, 1)]);
  assert.equal(score.measures.length, 6); // bars 1..6; the last note is in bar 6
  assert.equal(score.measures.at(-1)!.index, 5);
});

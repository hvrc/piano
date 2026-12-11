// MusicXML export: the shape other notation programs rely on.
import assert from 'node:assert/strict';
import test from 'node:test';
import { toMusicXml } from '../src/music/musicxml.ts';
import type { NoteData } from '../src/model/note.ts';

const n = (pitch: number, start: number, duration: number, velocity = 100): NoteData => ({
  pitch,
  start,
  duration,
  velocity,
});

/** Crude but adequate: every opened tag is closed, in order. */
function assertWellFormed(xml: string): void {
  const stack: string[] = [];
  const tag = /<(\/?)([a-zA-Z-]+)(\s[^>]*?)?(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(xml))) {
    const [, closing, name, , selfClose] = m;
    if (selfClose) continue;
    if (closing) {
      assert.equal(stack.pop(), name, `mismatched </${name}>`);
    } else {
      stack.push(name);
    }
  }
  assert.deepEqual(stack, [], 'unclosed tags');
}

test('export is well-formed and declares a two-staff piano part', () => {
  const xml = toMusicXml([n(60, 0, 1), n(48, 0, 4)], { bpm: 100, title: 'Test' });
  assertWellFormed(xml);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<score-partwise version="4\.0">/);
  assert.match(xml, /<staves>2<\/staves>/);
  assert.match(xml, /<clef number="1"><sign>G<\/sign><line>2<\/line><\/clef>/);
  assert.match(xml, /<clef number="2"><sign>F<\/sign><line>4<\/line><\/clef>/);
  assert.match(xml, /<work-title>Test<\/work-title>/);
  assert.match(xml, /<sound tempo="100"\/>/);
});

test('export escapes a title that would break the XML', () => {
  const xml = toMusicXml([n(60, 0, 1)], { title: 'Rock & <Roll>' });
  assertWellFormed(xml);
  assert.match(xml, /<work-title>Rock &amp; &lt;Roll&gt;<\/work-title>/);
  assert.doesNotMatch(xml, /<work-title>Rock & </);
});

test('every duration is a whole number of divisions', () => {
  // Includes dotted sixteenths, the shortest dotted value the engraver writes.
  const notes = [n(60, 0, 0.375), n(62, 0.375, 0.125), n(64, 0.5, 1.5), n(65, 2, 2), n(48, 0, 4)];
  const xml = toMusicXml(notes);
  assertWellFormed(xml);
  for (const m of xml.matchAll(/<duration>([^<]+)<\/duration>/g)) {
    assert.match(m[1], /^\d+$/, `duration ${m[1]} is not a whole number`);
    assert.ok(Number(m[1]) > 0);
  }
});

test('each measure balances: the two staves each fill the bar', () => {
  const xml = toMusicXml([n(72, 0, 1), n(76, 2, 1), n(40, 0, 4), n(72, 4, 4), n(40, 4, 2)]);
  const measures = xml.split('<measure ').slice(1);
  assert.ok(measures.length >= 2);
  for (const [i, body] of measures.entries()) {
    // A chord note shares its predecessor's time, so it must not be counted again.
    const notes = body.split('<note>').slice(1);
    const halves: number[] = [0, 0];
    let staff = 0;
    for (const note of notes) {
      // Splitting on <note> leaves the <backup> at the tail of the previous note's chunk, so
      // this note still belongs to the staff we were on; the switch takes effect after it.
      const dur = Number(/<duration>(\d+)<\/duration>/.exec(note)?.[1] ?? 0);
      if (!/<chord\/>/.test(note)) halves[staff] += dur;
      if (/<backup>/.test(note)) staff = 1;
    }
    // 4/4 at 8 divisions per quarter = 32 divisions a bar.
    const backups = (body.match(/<backup>/g) ?? []).length;
    assert.equal(backups, 1, `measure ${i + 1} should rewind once for the second staff`);
    assert.equal(halves[0], 32, `measure ${i + 1} staff 1 holds ${halves[0]}/32`);
    assert.equal(halves[1], 32, `measure ${i + 1} staff 2 holds ${halves[1]}/32`);
  }
});

test('ties are written as both sound and slur', () => {
  const xml = toMusicXml([n(60, 3, 2)]); // crosses the bar line
  assertWellFormed(xml);
  assert.match(xml, /<tie type="start"\/>/);
  assert.match(xml, /<tie type="stop"\/>/);
  assert.match(xml, /<tied type="start"\/>/);
  assert.match(xml, /<tied type="stop"\/>/);
});

test('chords mark every note after the first', () => {
  const xml = toMusicXml([n(60, 0, 4), n(64, 0, 4), n(67, 0, 4)]);
  assert.equal((xml.match(/<chord\/>/g) ?? []).length, 2);
});

test('pitches carry their alteration, and the key signature is declared', () => {
  const xml = toMusicXml([n(66, 0, 4), n(61, 4, 4)], { fifths: 2 });
  assertWellFormed(xml);
  assert.match(xml, /<fifths>2<\/fifths>/);
  // F#4 and C#4: step plus alter 1.
  assert.match(xml, /<step>F<\/step>\s*<alter>1<\/alter>\s*<octave>4<\/octave>/);
  assert.match(xml, /<step>C<\/step>\s*<alter>1<\/alter>\s*<octave>4<\/octave>/);
});

test('beams are marked begin, continue and end', () => {
  const xml = toMusicXml([0, 0.25, 0.5, 0.75].map((s) => n(60, s, 0.25)));
  assert.match(xml, /<beam number="1">begin<\/beam>/);
  assert.match(xml, /<beam number="1">continue<\/beam>/);
  assert.match(xml, /<beam number="1">end<\/beam>/);
});

test('an empty roll still exports a valid one-bar score', () => {
  const xml = toMusicXml([]);
  assertWellFormed(xml);
  assert.equal((xml.match(/<measure /g) ?? []).length, 1);
  assert.match(xml, /<rest\/>/);
});

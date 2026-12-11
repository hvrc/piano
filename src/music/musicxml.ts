// The engraved score as MusicXML, so a roll can leave here for MuseScore, Sibelius or Finale —
// which is also the way to get a printed page or a PDF out of it.
//
// Plain JS + types only, so Node can import it with type stripping (tests).
import type { NoteData } from './../model/note.ts';
import { BEATS_PER_BAR } from './../timeline/grid.ts';
import type { EngravedEvent, EngraveOptions } from './notation.ts';
import { engrave, stepOf } from './notation.ts';

/**
 * Divisions per quarter note. Eight covers every value the engraver writes — a dotted sixteenth
 * is three divisions — so no duration ever has to be rounded here.
 */
const DIVISIONS = 8;

const TYPE_NAMES: { beats: number; name: string }[] = [
  { beats: 4, name: 'whole' },
  { beats: 2, name: 'half' },
  { beats: 1, name: 'quarter' },
  { beats: 0.5, name: 'eighth' },
  { beats: 0.25, name: '16th' },
  { beats: 0.125, name: '32nd' },
];

function typeName(base: number): string {
  let best = TYPE_NAMES[0];
  for (const t of TYPE_NAMES) if (Math.abs(t.beats - base) < Math.abs(best.beats - base)) best = t;
  return best.name;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Where each note sits in its beam group, for `<beam>`. */
function beamRole(events: EngravedEvent[], i: number): string | null {
  const e = events[i];
  if (e.beam < 0) return null;
  const prev = events[i - 1]?.beam === e.beam;
  const next = events[i + 1]?.beam === e.beam;
  if (prev && next) return 'continue';
  if (next) return 'begin';
  if (prev) return 'end';
  return null;
}

function noteXml(e: EngravedEvent, events: EngravedEvent[], i: number, staff: 1 | 2, out: string[]): void {
  const duration = Math.round(e.beats * DIVISIONS);
  const voice = staff;
  const type = typeName(e.base);
  const beam = beamRole(events, i);

  if (e.rest) {
    out.push('      <note>');
    out.push('        <rest/>');
    out.push(`        <duration>${duration}</duration>`);
    out.push(`        <voice>${voice}</voice>`);
    out.push(`        <type>${type}</type>`);
    for (let d = 0; d < e.dots; d++) out.push('        <dot/>');
    out.push(`        <staff>${staff}</staff>`);
    out.push('      </note>');
    return;
  }

  e.notes.forEach((n, k) => {
    const { step, alter, octave } = stepOf(n);
    out.push('      <note>');
    if (k > 0) out.push('        <chord/>');
    out.push('        <pitch>');
    out.push(`          <step>${step}</step>`);
    if (alter !== 0) out.push(`          <alter>${alter}</alter>`);
    out.push(`          <octave>${octave}</octave>`);
    out.push('        </pitch>');
    out.push(`        <duration>${duration}</duration>`);
    // <tie> is the sound; <tied> inside <notations> is the printed slur. Both are wanted.
    if (n.tiedFrom) out.push('        <tie type="stop"/>');
    if (n.tiedTo) out.push('        <tie type="start"/>');
    out.push(`        <voice>${voice}</voice>`);
    out.push(`        <type>${type}</type>`);
    for (let d = 0; d < e.dots; d++) out.push('        <dot/>');
    if (n.accidental) out.push(`        <accidental>${n.accidental}</accidental>`);
    out.push(`        <staff>${staff}</staff>`);
    if (beam && k === 0) out.push(`        <beam number="1">${beam}</beam>`);
    if (n.tiedFrom || n.tiedTo) {
      out.push('        <notations>');
      if (n.tiedFrom) out.push('          <tied type="stop"/>');
      if (n.tiedTo) out.push('          <tied type="start"/>');
      out.push('        </notations>');
    }
    out.push('      </note>');
  });
}

export interface MusicXmlOptions extends EngraveOptions {
  title?: string;
  bpm?: number;
}

/** Engrave the notes and write them out as a MusicXML 4.0 part-wise score. */
export function toMusicXml(notes: readonly NoteData[], opts: MusicXmlOptions = {}): string {
  const score = engrave(notes, opts);
  const bpm = Math.round((opts.bpm ?? 120) * 100) / 100;
  const title = opts.title?.trim() || 'Untitled';

  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push(
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
  );
  out.push('<score-partwise version="4.0">');
  out.push(`  <work><work-title>${esc(title)}</work-title></work>`);
  out.push('  <identification>');
  out.push('    <encoding>');
  out.push('      <software>piano — piano.hvrc.place</software>');
  out.push(`      <encoding-date>${new Date().toISOString().slice(0, 10)}</encoding-date>`);
  out.push('    </encoding>');
  out.push('  </identification>');
  out.push('  <part-list>');
  out.push('    <score-part id="P1"><part-name>Piano</part-name></score-part>');
  out.push('  </part-list>');
  out.push('  <part id="P1">');

  score.measures.forEach((m, mi) => {
    out.push(`    <measure number="${mi + 1}">`);
    if (mi === 0) {
      out.push('      <attributes>');
      out.push(`        <divisions>${DIVISIONS}</divisions>`);
      out.push(`        <key><fifths>${score.fifths}</fifths><mode>major</mode></key>`);
      out.push(`        <time><beats>${BEATS_PER_BAR}</beats><beat-type>4</beat-type></time>`);
      out.push('        <staves>2</staves>');
      out.push('        <clef number="1"><sign>G</sign><line>2</line></clef>');
      out.push('        <clef number="2"><sign>F</sign><line>4</line></clef>');
      out.push('      </attributes>');
      out.push('      <direction placement="above">');
      out.push('        <direction-type>');
      out.push(`          <metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome>`);
      out.push('        </direction-type>');
      out.push(`        <sound tempo="${bpm}"/>`);
      out.push('      </direction>');
    }
    m.staves.forEach((s, si) => {
      const staff = (si + 1) as 1 | 2;
      if (si > 0) {
        // Rewind to the start of the bar to write the other hand.
        out.push(`      <backup><duration>${BEATS_PER_BAR * DIVISIONS}</duration></backup>`);
      }
      s.events.forEach((e, i) => noteXml(e, s.events, i, staff, out));
    });
    out.push('    </measure>');
  });

  out.push('  </part>');
  out.push('</score-partwise>');
  return out.join('\n') + '\n';
}

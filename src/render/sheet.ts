// Sheet view: the engraved score drawn on the same canvas as the roll.
//
// `music/notation.ts` decides what the notes are; this file decides where they go and draws them.
// Glyphs come from Bravura (SMuFL), so the font's own em is four staff spaces: setting the canvas
// font to `4 * SP` px makes every glyph the right size for a staff of spacing SP, and each glyph's
// baseline is the staff position it hangs from.
import type { EngravedEvent, EngravedMeasure, Score } from '../music/notation';
import { engrave, signatureLayout, staffOffset } from '../music/notation';
import type { Store } from '../state/store';
import { BEATS_PER_BAR } from '../timeline/grid';
import type { Layout } from './layout';
import { paginate } from './paging';
import { C, SERIF } from './theme';

// --- SMuFL code points -------------------------------------------------------

const GLYPH = {
  gClef: '',
  fClef: '',
  brace: '',
  noteheadWhole: '',
  noteheadHalf: '',
  noteheadBlack: '',
  flag8thUp: '',
  flag8thDown: '',
  flag16thUp: '',
  flag16thDown: '',
  flag32ndUp: '',
  flag32ndDown: '',
  restWhole: '',
  restHalf: '',
  restQuarter: '',
  rest8th: '',
  rest16th: '',
  rest32nd: '',
  sharp: '',
  flat: '',
  natural: '',
  dot: '',
  digits: ['', '', '', '', '', '', '', '', '', ''],
} as const;

export const MUSIC_FONT = 'Bravura';

// --- geometry, in staff spaces ----------------------------------------------

const STAFF_LINES = 5;
const STAFF_H = 4; // a five-line staff is four spaces tall
const STAVES_GAP = 7; // between the treble staff's bottom line and the bass staff's top line
const SYSTEM_PAD = 8; // room above and below a system for ledger lines and stems
const SYSTEM_H = STAFF_H * 2 + STAVES_GAP;
const LINE_W = 0.13;
const STEM_W = 0.12;
const STEM_LEN = 3.5;
const MIN_STEM = 2.5; // a beamed stem never gets shorter than this
const BEAM_H = 0.5;
const BEAM_GAP = 0.25;
const LEDGER_EXT = 0.4; // how far a ledger line sticks out past the notehead
const INDENT = 2; // paper before the brace
const CLEF_W = 3.2;
const SIG_W = 1.1; // per accidental in the key signature
const TIME_W = 2.6;
const MEASURE_PAD = 1.2; // after the last column, before the bar line
const ACCIDENTAL_W = 1.3;

const MIN_SP = 5;
const MAX_SP = 18;
export const DEFAULT_SP = 8.5;

// --- printing ----------------------------------------------------------------

/**
 * Staff spaces across a printed page. Engraved piano music runs about 180mm of staff to a
 * 1.75mm space, so ~103; the screen is denser than that because it can scroll.
 */
const PRINT_SPACES_ACROSS = 103;
const TITLE_BLOCK = 8; // staff spaces reserved for the title and caption on page one
const FOOTER_BLOCK = 3; // ... and at the foot of every page for the page number
const PRINT_PAD = 4.5; // air above and below a printed system: tighter than the scrolling view
const PRINT_INK = '#17150f'; // not pure black: printers overdo it, and the app's ink is warm
/** Ballet is the app's hand, lovely for a title and unreadable at caption size. */
const PRINT_TEXT = '"Iowan Old Style", Palatino, Georgia, serif';

export interface PrintSpec {
  /** The whole page, in CSS pixels. */
  width: number;
  height: number;
  /** Blank edge on all four sides. */
  margin: number;
  /** Device pixels per CSS pixel, so the page is not printed at screen resolution. */
  scale: number;
  title: string;
}


interface Column {
  start: number;
  /** Width in staff spaces. */
  w: number;
  /** x in pixels, filled in during layout. */
  x: number;
}

interface MeasureBox {
  measure: EngravedMeasure;
  columns: Column[];
  /** Natural width in staff spaces, before justification. */
  ideal: number;
  x: number;
  w: number;
}

interface System {
  boxes: MeasureBox[];
  /** y of the treble staff's top line. */
  top: number;
  startBeat: number;
  endBeat: number;
  left: number;
  right: number;
}

/** Spacing for a column: more time, more room, but sub-linearly, as engravers space it. */
function columnWidth(beats: number): number {
  return 1.5 + 3.4 * Math.sqrt(Math.max(0.0625, beats));
}

export class SheetView {
  /** Vertical scroll in pixels. */
  scroll = 0;
  sp = DEFAULT_SP;
  private score: Score | null = null;
  private systems: System[] = [];
  private laidOutFor = { w: 0, sp: 0, measures: -1 };
  private contentH = 0;
  private fontAsked = false;
  /** Set while printing: the layout is done for a page's content box, not the canvas. */
  private pageSize: { w: number; h: number } | null = null;
  /** Air above and below each system. Print sets its own, tighter than the scrolling view. */
  private padSpaces = SYSTEM_PAD;

  constructor(
    private store: Store,
    private layout: Layout,
    private playheadBeat: () => number,
    private repaint: () => void,
  ) {}

  /**
   * Ask for the music font. Canvas text does not pull a web font in by itself — only DOM text
   * does — so without this the first paint would be a page of empty boxes.
   */
  private requestFont(): void {
    if (this.fontAsked) return;
    this.fontAsked = true;
    const fonts = document.fonts;
    if (!fonts) return;
    void fonts
      .load(`${4 * DEFAULT_SP}px ${MUSIC_FONT}`)
      .then(() => {
        this.laidOutFor.measures = -1;
        this.repaint();
      })
      .catch(() => {});
  }

  /** The box the score is laid out into: the canvas, or a page while printing. */
  private get viewW(): number {
    return this.pageSize?.w ?? this.layout.width;
  }

  private get viewH(): number {
    return this.pageSize?.h ?? this.layout.height;
  }

  /** The notes changed: the score has to be built again. */
  invalidate(): void {
    this.score = null;
    this.laidOutFor.measures = -1;
  }

  fontsLoaded(): void {
    this.laidOutFor.measures = -1;
  }

  zoomBy(factor: number): void {
    const next = Math.max(MIN_SP, Math.min(MAX_SP, this.sp * factor));
    if (next === this.sp) return;
    this.sp = next;
    this.laidOutFor.measures = -1;
  }

  get totalHeight(): number {
    return this.contentH;
  }

  scrollBy(dy: number): void {
    this.scroll = Math.max(0, Math.min(Math.max(0, this.contentH - this.viewH), this.scroll + dy));
  }

  /** Quantisation grid: follows the app's grid where that makes sense for notation. */
  get unit(): number {
    const d = this.store.grid.division;
    return Math.max(0.125, Math.min(0.5, d));
  }

  private ensureScore(): Score {
    if (!this.score) this.score = engrave(this.store.notes, { unit: this.unit });
    return this.score;
  }

  // ------------------------------------------------------------------ layout

  /** Pack the measures into systems that fit the canvas width. */
  private ensureLayout(): void {
    const score = this.ensureScore();
    const w = this.viewW;
    if (this.laidOutFor.w === w && this.laidOutFor.sp === this.sp && this.laidOutFor.measures === score.measures.length) {
      return;
    }
    this.laidOutFor = { w, sp: this.sp, measures: score.measures.length };
    const SP = this.sp;

    const boxes: MeasureBox[] = score.measures.map((m) => {
      // One column per moment either staff attacks, so the two staves line up vertically.
      const starts = new Set<number>();
      for (const s of m.staves) for (const e of s.events) starts.add(Math.round(e.start * 1e6) / 1e6);
      const sorted = [...starts].sort((a, b) => a - b);
      const measureEnd = m.start + BEATS_PER_BAR;
      const columns: Column[] = sorted.map((start, i) => {
        const next = i + 1 < sorted.length ? sorted[i + 1] : measureEnd;
        let w = columnWidth(next - start);
        // An accidental needs room before the notehead.
        const needsRoom = m.staves.some((s) =>
          s.events.some((e) => Math.abs(e.start - start) < 1e-6 && e.notes.some((n) => n.accidental)),
        );
        if (needsRoom) w += ACCIDENTAL_W;
        return { start, w, x: 0 };
      });
      const ideal = columns.reduce((a, c) => a + c.w, 0) + MEASURE_PAD;
      return { measure: m, columns, ideal, x: 0, w: 0 };
    });

    const keyW = Math.abs(score.fifths) * SIG_W;
    const headW = (INDENT + CLEF_W + keyW) * SP;
    const timeW = TIME_W * SP;
    const right = w - SP; // a little paper at the right edge

    this.systems = [];
    let i = 0;
    let top = this.padSpaces * SP;
    while (i < boxes.length) {
      const first = this.systems.length === 0;
      const left = headW + (first ? timeW : 0);
      const avail = right - left;
      const row: MeasureBox[] = [];
      let used = 0;
      while (i < boxes.length) {
        const bw = boxes[i].ideal * SP;
        if (row.length && used + bw > avail) break;
        row.push(boxes[i]);
        used += bw;
        i++;
      }
      // Justify to the full width; a lone short measure is not stretched past reason.
      const last = i >= boxes.length;
      const scale = used > 0 ? Math.min(last ? 1.25 : 4, avail / used) : 1;
      let x = left;
      for (const b of row) {
        b.x = x;
        b.w = b.ideal * SP * scale;
        let cx = x;
        for (const c of b.columns) {
          c.x = cx;
          cx += c.w * SP * scale;
        }
        x += b.w;
      }
      this.systems.push({
        boxes: row,
        top,
        startBeat: row[0].measure.start,
        endBeat: row.at(-1)!.measure.start + BEATS_PER_BAR,
        left,
        right: x,
      });
      top += (SYSTEM_H + this.padSpaces * 2) * SP;
    }
    this.contentH = top;
    this.scroll = Math.max(0, Math.min(Math.max(0, this.contentH - this.viewH), this.scroll));
  }

  /** Keep the system the playhead is in on screen. */
  follow(): void {
    const beat = this.playheadBeat();
    const sys = this.systems.find((s) => beat >= s.startBeat && beat < s.endBeat);
    if (!sys) return;
    const h = this.viewH;
    const topY = sys.top - SYSTEM_PAD * this.sp;
    const botY = sys.top + (SYSTEM_H + SYSTEM_PAD) * this.sp;
    if (topY < this.scroll) this.scroll = topY;
    else if (botY > this.scroll + h) this.scroll = botY - h;
  }

  /** Canvas point → beat, for click-to-seek. Returns null off the staves. */
  beatAt(x: number, y: number): number | null {
    const docY = y + this.scroll;
    const sys = this.systems.find(
      (s) => docY >= s.top - SYSTEM_PAD * this.sp && docY <= s.top + (SYSTEM_H + SYSTEM_PAD) * this.sp,
    );
    if (!sys) return null;
    if (x <= sys.left) return sys.startBeat;
    for (const b of sys.boxes) {
      if (x > b.x + b.w) continue;
      for (let i = b.columns.length - 1; i >= 0; i--) if (x >= b.columns[i].x) return b.columns[i].start;
      return b.measure.start;
    }
    return sys.endBeat - 1e-6;
  }

  // ------------------------------------------------------------------ drawing

  draw(g: CanvasRenderingContext2D): void {
    this.requestFont();
    g.fillStyle = C.rowWhite;
    g.fillRect(0, 0, this.viewW, this.viewH);
    this.ensureLayout();
    const score = this.score!;
    const SP = this.sp;

    g.save();
    g.translate(0, -this.scroll);
    const viewTop = this.scroll;
    const viewBottom = this.scroll + this.viewH;

    for (const sys of this.systems) {
      if (sys.top + (SYSTEM_H + SYSTEM_PAD) * SP < viewTop) continue;
      if (sys.top - SYSTEM_PAD * SP > viewBottom) break;
      this.drawSystem(g, sys, score, sys === this.systems[0]);
    }
    this.drawPlayhead(g);
    g.restore();

    this.drawCaption(g);
  }

  private staffTop(sys: System, which: 0 | 1): number {
    return which === 0 ? sys.top : sys.top + (STAFF_H + STAVES_GAP) * this.sp;
  }

  /** y of a staff offset (half-spaces above the staff's bottom line). */
  private yOf(sys: System, which: 0 | 1, offset: number): number {
    return this.staffTop(sys, which) + STAFF_H * this.sp - (offset * this.sp) / 2;
  }

  private music(g: CanvasRenderingContext2D): void {
    g.font = `${4 * this.sp}px ${MUSIC_FONT}`;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
  }

  private drawSystem(g: CanvasRenderingContext2D, sys: System, score: Score, first: boolean): void {
    const SP = this.sp;
    g.strokeStyle = C.noteInk;
    g.fillStyle = C.noteInk;
    g.lineWidth = LINE_W * SP;

    // Staff lines.
    for (const which of [0, 1] as const) {
      const top = this.staffTop(sys, which);
      for (let l = 0; l < STAFF_LINES; l++) {
        const y = Math.round(top + l * SP) + 0.5 * (g.lineWidth % 2);
        g.beginPath();
        g.moveTo(sys.left - (CLEF_W + Math.abs(score.fifths) * SIG_W + (first ? TIME_W : 0)) * SP, y);
        g.lineTo(sys.right, y);
        g.stroke();
      }
    }

    // Brace and the vertical line joining the staves.
    const headLeft = sys.left - (CLEF_W + Math.abs(score.fifths) * SIG_W + (first ? TIME_W : 0)) * SP;
    g.beginPath();
    g.moveTo(headLeft, this.staffTop(sys, 0));
    g.lineTo(headLeft, this.staffTop(sys, 1) + STAFF_H * SP);
    g.stroke();
    this.drawBrace(g, headLeft - 0.4 * SP, this.staffTop(sys, 0), this.staffTop(sys, 1) + STAFF_H * SP);

    // Clefs, key signature, time signature.
    let x = headLeft;
    this.music(g);
    g.fillText(GLYPH.gClef, x, this.yOf(sys, 0, 2)); // G clef marks the G4 line
    g.fillText(GLYPH.fClef, x, this.yOf(sys, 1, 6)); // F clef marks the F3 line
    x += CLEF_W * SP;
    for (const which of [0, 1] as const) {
      let kx = x;
      for (const a of signatureLayout(score.fifths, which === 0 ? 'treble' : 'bass')) {
        g.fillText(a.sharp ? GLYPH.sharp : GLYPH.flat, kx, this.yOf(sys, which, a.offset));
        kx += SIG_W * SP;
      }
    }
    x += Math.abs(score.fifths) * SIG_W * SP;
    if (first) {
      for (const which of [0, 1] as const) {
        g.fillText(GLYPH.digits[BEATS_PER_BAR], x, this.yOf(sys, which, 6));
        g.fillText(GLYPH.digits[4], x, this.yOf(sys, which, 2));
      }
    }

    // Bar lines and the music itself.
    for (const box of sys.boxes) {
      for (const which of [0, 1] as const) {
        const staff = box.measure.staves[which];
        this.drawStaffMeasure(g, sys, which, staff.events, box);
      }
    }
    for (const box of sys.boxes) {
      const bx = Math.round(box.x + box.w);
      const isLast = box.measure.index === this.score!.measures.length - 1;
      this.drawBarline(g, sys, bx, isLast);
    }
    // Opening bar line of the system.
    this.drawBarline(g, sys, Math.round(sys.boxes[0].x), false);
  }

  private drawBarline(g: CanvasRenderingContext2D, sys: System, x: number, final: boolean): void {
    const SP = this.sp;
    const y0 = this.staffTop(sys, 0);
    const y1 = this.staffTop(sys, 1) + STAFF_H * SP;
    g.fillStyle = C.noteInk;
    if (!final) {
      g.fillRect(x - (LINE_W * SP) / 2, y0, Math.max(1, LINE_W * SP), y1 - y0);
      return;
    }
    // Final bar line: thin then thick.
    g.fillRect(x - 1.1 * SP, y0, Math.max(1, LINE_W * SP), y1 - y0);
    g.fillRect(x - 0.6 * SP, y0, Math.max(2, 0.5 * SP), y1 - y0);
  }

  private drawStaffMeasure(
    g: CanvasRenderingContext2D,
    sys: System,
    which: 0 | 1,
    events: EngravedEvent[],
    box: MeasureBox,
  ): void {
    const SP = this.sp;
    const colX = (start: number) => {
      const c = box.columns.find((c) => Math.abs(c.start - start) < 1e-6);
      return c ? c.x : box.x;
    };
    this.music(g);
    const headW = g.measureText(GLYPH.noteheadBlack).width;
    const clef = which === 0 ? 'treble' : 'bass';

    // Every note under one beam shares a stem direction, decided by the group as a whole —
    // otherwise a pair straddling the middle line would try to point both ways at once.
    const beamDir = new Map<number, boolean>();
    {
      const sums = new Map<number, { total: number; count: number }>();
      for (const e of events) {
        if (e.beam < 0 || e.rest) continue;
        const acc = sums.get(e.beam) ?? { total: 0, count: 0 };
        for (const n of e.notes) {
          acc.total += staffOffset(n.diatonic, clef);
          acc.count++;
        }
        sums.set(e.beam, acc);
      }
      for (const [id, acc] of sums) beamDir.set(id, acc.count === 0 || acc.total / acc.count < 4.5);
    }

    // Beams need every member's stem, so collect positions as we draw the heads.
    const beams = new Map<number, { x: number; baseY: number; headY: number; tipY: number; up: boolean; base: number }[]>();

    for (const e of events) {
      const x = colX(e.start) + (e.notes.some((n) => n.accidental) ? ACCIDENTAL_W * SP : 0);
      if (e.rest) {
        this.drawRest(g, sys, which, e, colX(e.start) + headW * 0.3);
        continue;
      }
      const offsets = e.notes.map((n) => staffOffset(n.diatonic, clef));
      const mid = offsets.reduce((a, b) => a + b, 0) / offsets.length;
      const up = e.beam >= 0 ? (beamDir.get(e.beam) ?? mid < 4.5) : mid < 4.5;
      const glyph = e.base >= 4 ? GLYPH.noteheadWhole : e.base >= 2 ? GLYPH.noteheadHalf : GLYPH.noteheadBlack;
      const w = g.measureText(glyph).width;

      // Noteheads, ledger lines, accidentals, dots.
      g.fillStyle = C.noteInk;
      for (let i = 0; i < e.notes.length; i++) {
        const n = e.notes[i];
        const off = offsets[i];
        const y = this.yOf(sys, which, off);
        // A second a step away from its neighbour is shifted to the other side of the stem.
        const crowded = offsets.some((o, j) => j !== i && Math.abs(o - off) === 1);
        const shift = crowded && (up ? off > offsets[i === 0 ? 1 : 0] : off < offsets[i === 0 ? 1 : 0]) ? w : 0;
        this.music(g);
        g.fillText(glyph, x + shift, y);
        this.drawLedgers(g, sys, which, off, x + shift, w);
        if (n.accidental) {
          const ag = n.accidental === 'sharp' ? GLYPH.sharp : n.accidental === 'flat' ? GLYPH.flat : GLYPH.natural;
          g.fillText(ag, x - ACCIDENTAL_W * SP, y);
        }
        if (e.dots) {
          // Dots sit in a space, so a note on a line pushes its dot up.
          const dy = off % 2 === 0 ? -SP / 2 : 0;
          for (let d = 0; d < e.dots; d++) g.fillText(GLYPH.dot, x + w + (0.25 + d * 0.45) * SP, y + dy);
        }
        if (n.tiedTo) this.drawTie(g, x + w, y, up);
      }

      // Stem and flag. A beamed note's stem is drawn later, once the beam's angle is known.
      if (e.base < 4) {
        const loOff = Math.min(...offsets);
        const hiOff = Math.max(...offsets);
        const stemX = up ? x + w - (STEM_W * SP) / 2 : x + (STEM_W * SP) / 2;
        // The stem runs from the notehead at its near end to 3.5 spaces past the far one.
        const baseY = this.yOf(sys, which, up ? loOff : hiOff);
        const headY = this.yOf(sys, which, up ? hiOff : loOff);
        const tipY = headY + (up ? -1 : 1) * STEM_LEN * SP;
        if (e.beam >= 0) {
          const list = beams.get(e.beam) ?? [];
          list.push({ x: stemX, baseY, headY, tipY, up, base: e.base });
          beams.set(e.beam, list);
        } else {
          g.fillStyle = C.noteInk;
          g.fillRect(stemX - (STEM_W * SP) / 2, Math.min(baseY, tipY), Math.max(1, STEM_W * SP), Math.abs(tipY - baseY));
          if (e.base <= 0.5) {
            const flag =
              e.base <= 0.125
                ? up
                  ? GLYPH.flag32ndUp
                  : GLYPH.flag32ndDown
                : e.base <= 0.25
                  ? up
                    ? GLYPH.flag16thUp
                    : GLYPH.flag16thDown
                  : up
                    ? GLYPH.flag8thUp
                    : GLYPH.flag8thDown;
            this.music(g);
            g.fillText(flag, stemX - (STEM_W * SP) / 2, tipY);
          }
        }
      }
    }

    // Beams. The bar is slanted to follow the run of pitches, then pushed away from the staff
    // until the shortest stem is still a respectable length.
    for (const members of beams.values()) {
      if (members.length < 2) continue;
      const up = members[0].up;
      const first = members[0];
      const last = members[members.length - 1];
      const span = Math.max(1, last.x - first.x);
      const maxRise = 1.2 * SP; // engravers cap the slant however far the pitches travel
      let slope = (last.tipY - first.tipY) / span;
      slope = Math.max(-maxRise / span, Math.min(maxRise / span, slope));
      let intercept = first.tipY;
      const lineY = (x: number) => intercept + slope * (x - first.x);
      // Shift the whole bar so every stem clears its notehead by at least MIN_STEM.
      let shift = 0;
      for (const m of members) {
        const want = m.headY + (up ? -1 : 1) * MIN_STEM * SP;
        const delta = want - lineY(m.x);
        shift = up ? Math.min(shift, delta) : Math.max(shift, delta);
      }
      intercept += shift;

      g.fillStyle = C.noteInk;
      for (const m of members) {
        const y = lineY(m.x);
        g.fillRect(m.x - (STEM_W * SP) / 2, Math.min(m.baseY, y), Math.max(1, STEM_W * SP), Math.abs(y - m.baseY));
      }
      const bar = (x0: number, x1: number, level: number) => {
        const off = (up ? 1 : -1) * level * (BEAM_H + BEAM_GAP) * SP;
        const top = (x: number) => lineY(x) + off - (up ? 0 : BEAM_H * SP);
        g.beginPath();
        g.moveTo(x0, top(x0));
        g.lineTo(x1, top(x1));
        g.lineTo(x1, top(x1) + BEAM_H * SP);
        g.lineTo(x0, top(x0) + BEAM_H * SP);
        g.closePath();
        g.fill();
      };
      const levels = (m: { base: number }) => (m.base <= 0.125 ? 3 : m.base <= 0.25 ? 2 : 1);
      const half = (STEM_W * SP) / 2;
      bar(first.x - half, last.x + half, 0);
      for (let l = 1; l < Math.max(...members.map(levels)); l++) {
        let i = 0;
        while (i < members.length) {
          if (levels(members[i]) <= l) {
            i++;
            continue;
          }
          let j = i;
          while (j + 1 < members.length && levels(members[j + 1]) > l) j++;
          // A lone short note gets a stub pointing back towards its group.
          if (j > i) bar(members[i].x - half, members[j].x + half, l);
          else bar(members[i].x - half, members[i].x + 1.1 * SP, l);
          i = j + 1;
        }
      }
    }
  }

  /**
   * The brace joining the two staves. Bravura draws it at one em, so it is measured and then
   * stretched to the system's height — vertically by a lot, horizontally only a little, or a tall
   * system would get an absurdly fat brace.
   */
  private drawBrace(g: CanvasRenderingContext2D, right: number, yTop: number, yBottom: number): void {
    const SP = this.sp;
    this.music(g);
    const m = g.measureText(GLYPH.brace);
    const natural = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
    if (!(natural > 0) || !(m.width > 0)) return; // no glyph: the staff bracket alone will do
    const sx = (1.3 * SP) / m.width;
    const sy = (yBottom - yTop) / natural;
    g.fillStyle = C.noteInk;
    g.save();
    g.translate(right - 1.3 * SP, yTop);
    g.scale(sx, sy);
    g.fillText(GLYPH.brace, 0, m.actualBoundingBoxAscent);
    g.restore();
  }

  private drawLedgers(
    g: CanvasRenderingContext2D,
    sys: System,
    which: 0 | 1,
    offset: number,
    x: number,
    w: number,
  ): void {
    const SP = this.sp;
    g.fillStyle = C.noteInk;
    const bar = (off: number) =>
      g.fillRect(x - LEDGER_EXT * SP, this.yOf(sys, which, off) - (LINE_W * SP) / 2, w + 2 * LEDGER_EXT * SP, Math.max(1, LINE_W * SP));
    for (let off = 10; off <= offset; off += 2) bar(off);
    for (let off = -2; off >= offset; off -= 2) bar(off);
  }

  private drawRest(g: CanvasRenderingContext2D, sys: System, which: 0 | 1, e: EngravedEvent, x: number): void {
    const SP = this.sp;
    this.music(g);
    g.fillStyle = C.noteInk;
    let glyph: string = GLYPH.restQuarter;
    let offset = 4;
    if (e.base >= 4) {
      glyph = GLYPH.restWhole;
      offset = 6; // hangs from the second line down
    } else if (e.base >= 2) {
      glyph = GLYPH.restHalf;
      offset = 4; // sits on the middle line
    } else if (e.base <= 0.125) glyph = GLYPH.rest32nd;
    else if (e.base <= 0.25) glyph = GLYPH.rest16th;
    else if (e.base <= 0.5) glyph = GLYPH.rest8th;
    g.fillText(glyph, x, this.yOf(sys, which, offset));
    if (e.dots) {
      const w = g.measureText(glyph).width;
      for (let d = 0; d < e.dots; d++) {
        g.fillText(GLYPH.dot, x + w + (0.3 + d * 0.45) * SP, this.yOf(sys, which, 5));
      }
    }
  }

  private drawTie(g: CanvasRenderingContext2D, x: number, y: number, up: boolean): void {
    const SP = this.sp;
    const len = 1.6 * SP;
    const bend = (up ? 1 : -1) * 0.75 * SP; // the arc bows away from the stem
    g.strokeStyle = C.noteInk;
    g.lineWidth = Math.max(1, 0.1 * SP);
    g.beginPath();
    g.moveTo(x + 0.15 * SP, y + (up ? 0.3 : -0.3) * SP);
    g.quadraticCurveTo(x + len / 2, y + bend, x + len, y + (up ? 0.3 : -0.3) * SP);
    g.stroke();
  }

  private drawPlayhead(g: CanvasRenderingContext2D): void {
    const beat = this.playheadBeat();
    const sys = this.systems.find((s) => beat >= s.startBeat && beat < s.endBeat);
    if (!sys) return;
    const SP = this.sp;
    // Between the two columns the beat falls in, so the line tracks the music, not clock time.
    let x = sys.left;
    for (const box of sys.boxes) {
      if (beat < box.measure.start || beat >= box.measure.start + BEATS_PER_BAR) continue;
      const cols = box.columns;
      for (let i = 0; i < cols.length; i++) {
        const next = i + 1 < cols.length ? cols[i + 1].start : box.measure.start + BEATS_PER_BAR;
        if (beat >= cols[i].start && beat < next) {
          const nx = i + 1 < cols.length ? cols[i + 1].x : box.x + box.w;
          const t = (beat - cols[i].start) / Math.max(1e-6, next - cols[i].start);
          x = cols[i].x + (nx - cols[i].x) * t;
          break;
        }
      }
    }
    g.fillStyle = C.playhead;
    g.fillRect(
      x - 1,
      this.staffTop(sys, 0) - SYSTEM_PAD * SP * 0.4,
      2,
      SYSTEM_H * SP + SYSTEM_PAD * SP * 0.8,
    );
  }

  /** What the notation is, and where it had to round: shown on screen and printed under the title. */
  caption(): string {
    const score = this.ensureScore();
    const parts = [`${this.store.bpm.toFixed(2).replace(/\.00$/, '')} BPM · 4/4`, keyName(score.fifths)];
    if (score.approximated) parts.push(`quantised to 1/${Math.round(4 / this.unit)}`);
    return parts.join('   ·   ');
  }

  // ------------------------------------------------------------------ printing

  /**
   * Engrave the score onto pages. The systems are laid out for a page's content box instead of
   * the canvas, and cut between systems so none is split across a page break. The live layout
   * is put back before this returns, so the view on screen is untouched.
   */
  renderPages(spec: PrintSpec): HTMLCanvasElement[] {
    const saved = {
      sp: this.sp,
      scroll: this.scroll,
      systems: this.systems,
      contentH: this.contentH,
      laidOutFor: this.laidOutFor,
      pageSize: this.pageSize,
      padSpaces: this.padSpaces,
      ink: C.noteInk,
    };
    try {
      C.noteInk = PRINT_INK;
      const contentW = spec.width - spec.margin * 2;
      const contentH = spec.height - spec.margin * 2;
      this.sp = contentW / PRINT_SPACES_ACROSS;
      this.pageSize = { w: contentW, h: contentH };
      this.padSpaces = PRINT_PAD;
      this.scroll = 0;
      this.laidOutFor = { w: 0, sp: 0, measures: -1 };
      this.ensureLayout();

      const SP = this.sp;
      const stride = (SYSTEM_H + PRINT_PAD * 2) * SP;
      const body = (first: boolean) => contentH - FOOTER_BLOCK * SP - (first ? TITLE_BLOCK * SP : 0);
      const fits = (h: number) => Math.max(1, Math.floor(h / stride));
      const perFirst = fits(body(true));
      const perRest = fits(body(false));
      const pages = paginate(this.systems.length, perFirst, perRest);
      const caption = this.caption();
      return pages.map(([a, b], i) => {
        // A full page spreads its systems to fill the plate, as engraved music does; the last
        // page, which is usually short, keeps its natural spacing instead of drifting apart.
        const full = b - a === (i === 0 ? perFirst : perRest) && i < pages.length - 1;
        const slack = full && b - a > 1 ? (body(i === 0) - (b - a) * stride) / (b - a - 1) : 0;
        return this.drawPage(spec, caption, a, b, i, pages.length, stride + Math.max(0, slack));
      });
    } finally {
      C.noteInk = saved.ink;
      this.sp = saved.sp;
      this.scroll = saved.scroll;
      this.systems = saved.systems;
      this.contentH = saved.contentH;
      this.laidOutFor = saved.laidOutFor;
      this.pageSize = saved.pageSize;
      this.padSpaces = saved.padSpaces;
    }
  }

  /** One printed page: its share of the systems, plus the title block and page number. */
  private drawPage(
    spec: PrintSpec,
    caption: string,
    from: number,
    to: number,
    index: number,
    total: number,
    rowStride: number,
  ): HTMLCanvasElement {
    const SP = this.sp;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(spec.width * spec.scale);
    canvas.height = Math.round(spec.height * spec.scale);
    const g = canvas.getContext('2d')!;
    g.scale(spec.scale, spec.scale);
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, spec.width, spec.height);
    g.fillStyle = PRINT_INK;
    g.textBaseline = 'alphabetic';

    let bodyTop = spec.margin;
    if (index === 0) {
      g.textAlign = 'center';
      g.font = `${3.4 * SP}px ${SERIF}`;
      g.fillText(spec.title, spec.width / 2, spec.margin + 3.4 * SP);
      g.font = `${1.45 * SP}px ${PRINT_TEXT}`;
      g.fillText(caption, spec.width / 2, spec.margin + 6 * SP);
      bodyTop += TITLE_BLOCK * SP;
    }

    // Each system is placed on its own row, so a full page spreads to fill the plate.
    for (let i = from; i < to; i++) {
      g.save();
      g.translate(spec.margin, bodyTop + (i - from) * rowStride - (this.systems[i].top - this.padSpaces * SP));
      this.drawSystem(g, this.systems[i], this.score!, i === 0);
      g.restore();
    }

    if (total > 1) {
      g.fillStyle = PRINT_INK;
      g.textAlign = 'center';
      g.font = `${1.3 * SP}px ${PRINT_TEXT}`;
      g.fillText(`${index + 1} / ${total}`, spec.width / 2, spec.height - spec.margin * 0.4);
    }
    return canvas;
  }

  /** A line of plain text at the bottom: what the notation is, and where it had to round. */
  private drawCaption(g: CanvasRenderingContext2D): void {
    g.font = `12px ${SERIF}`;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillStyle = C.hint;
    g.fillText(this.caption(), 10, this.viewH - 8);
  }
}

const MAJOR_KEYS: Record<number, string> = {
  [-7]: 'C♭ major',
  [-6]: 'G♭ major',
  [-5]: 'D♭ major',
  [-4]: 'A♭ major',
  [-3]: 'E♭ major',
  [-2]: 'B♭ major',
  [-1]: 'F major',
  0: 'C major',
  1: 'G major',
  2: 'D major',
  3: 'A major',
  4: 'E major',
  5: 'B major',
  6: 'F♯ major',
  7: 'C♯ major',
};

export function keyName(fifths: number): string {
  return MAJOR_KEYS[fifths] ?? 'C major';
}

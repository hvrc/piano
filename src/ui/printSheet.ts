// Printing the sheet music. The score is re-engraved at page size (not scaled up from the
// screen, which would give you the screen's line breaks and the screen's resolution), each page
// drawn onto its own canvas, and the lot handed to the browser's print dialog — where "Save as
// PDF" is how you get a PDF. The pages exist only while the dialog is open.
import { DEFAULT_SP, MUSIC_FONT, type SheetView } from '../render/sheet';

export type PaperSize = 'a4' | 'letter';

const MM = 96 / 25.4; // CSS pixels per millimetre
const PAPERS: Record<PaperSize, { w: number; h: number; css: string; label: string }> = {
  a4: { w: 210 * MM, h: 297 * MM, css: 'A4', label: 'A4' },
  letter: { w: 8.5 * 96, h: 11 * 96, css: 'Letter', label: 'US Letter' },
};
export const PAPER_SIZES: PaperSize[] = ['a4', 'letter'];
export const PAPER_LABELS: Record<PaperSize, string> = { a4: PAPERS.a4.label, letter: PAPERS.letter.label };

const MARGIN = 15 * MM; // what a music publisher leaves round the plate
const SCALE = 3; // device pixels per CSS pixel: ~288 dpi, past what a printer resolves

/** Letter where it is the norm, A4 everywhere else. */
export function defaultPaper(): PaperSize {
  const tag = (navigator.languages?.[0] ?? navigator.language ?? '').toLowerCase();
  return /-(us|ca|mx|ph|cl|co|cr|gt|ni|pa|pr|sv|ve|do)\b/.test(tag) ? 'letter' : 'a4';
}

/** Canvas text does not pull a web font in by itself, so ask for both faces before drawing. */
async function fontsReady(): Promise<void> {
  const fonts = document.fonts;
  if (!fonts) return;
  await Promise.all([
    fonts.load(`${4 * DEFAULT_SP}px ${MUSIC_FONT}`),
    fonts.load('40px Ballet'),
  ]).catch(() => undefined);
}

export async function printSheet(view: SheetView, title: string, paper: PaperSize): Promise<void> {
  await fontsReady();
  document.getElementById('print-root')?.remove();

  const page = PAPERS[paper] ?? PAPERS.a4;
  const pages = view.renderPages({
    width: page.w,
    height: page.h,
    margin: MARGIN,
    scale: SCALE,
    title: title.trim() || 'Untitled',
  });

  const root = document.createElement('div');
  root.id = 'print-root';
  for (const canvas of pages) {
    const sheet = document.createElement('div');
    sheet.className = 'print-page';
    sheet.append(canvas);
    root.append(sheet);
  }
  // The paper size has to be declared to the printer too, or the browser scales our page
  // to fit its own default and spills a blank sheet after every one.
  const style = document.createElement('style');
  style.textContent = `@media print { @page { size: ${page.css} portrait; margin: 0; } }`;
  document.head.append(style);
  document.body.append(root);

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    window.removeEventListener('afterprint', cleanup);
    root.remove();
    style.remove();
  };
  window.addEventListener('afterprint', cleanup);
  // Let the browser lay the canvases out before the dialog takes over the main thread.
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  try {
    window.print();
  } finally {
    // afterprint is the real signal; this only catches a browser that never sends one.
    setTimeout(cleanup, 60_000);
  }
}

// Left side of the top bar: sidebar toggle, track name, save, MIDI open/download.
import type { Session } from '../library/session';

import { $ } from './dom';

export function mountFileBar(
  session: Session,
  opts: { onToggleSidebar: () => void; sheetUnit: () => number; onPrint: () => void },
): { openFilePicker: () => void } {
  const name = $<HTMLInputElement>('track-name');
  // Fields clip their text, which would cut Ballet's swashes; when not editing, an unclipped
  // label in front shows the name instead.
  const label = $<HTMLSpanElement>('track-name-label');
  const dirty = $<HTMLSpanElement>('dirty');
  const save = $<HTMLButtonElement>('btn-save');
  const open = $<HTMLButtonElement>('btn-open');
  const download = $<HTMLButtonElement>('btn-download');
  const xml = $<HTMLButtonElement>('btn-xml');
  const print = $<HTMLButtonElement>('btn-print');
  const sidebar = $<HTMLButtonElement>('btn-sidebar');
  const fileInput = $<HTMLInputElement>('file-input');

  let before = '';
  name.addEventListener('focus', () => (before = name.value));
  name.addEventListener('input', () => session.setName(name.value));
  const syncLabel = () => {
    label.textContent = session.name || 'Untitled';
    label.classList.toggle('placeholder', !session.name);
  };
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') name.blur();
    if (e.key === 'Escape') {
      name.value = before;
      session.setName(before);
      name.blur();
    }
  });

  save.addEventListener('click', () => void session.save());
  download.addEventListener('click', () => session.download());
  xml.addEventListener('click', () => session.downloadMusicXml(opts.sheetUnit()));
  print.addEventListener('click', opts.onPrint);
  sidebar.addEventListener('click', opts.onToggleSidebar);
  const openFilePicker = () => fileInput.click();
  open.addEventListener('click', openFilePicker);
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void session.importFile(file);
  });

  // Drop a .mid anywhere on the window to open it.
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    const file = [...(e.dataTransfer?.files ?? [])].find((f) => /\.midi?$/i.test(f.name));
    if (!file) return;
    e.preventDefault();
    void session.importFile(file);
  });

  const sync = () => {
    if (document.activeElement !== name) name.value = session.name;
    syncLabel();
    dirty.classList.toggle('show', session.dirty);
    save.classList.toggle('attention', session.dirty);
    save.title = session.trackId ? 'Save (⌘S) · ⇧⌘S saves a copy' : 'Save as a new track (⌘S)';
  };
  session.subscribe(sync);
  sync();
  return { openFilePicker };
}

// Wires the modules together and runs the frame loop.
import './styles.css';
import { getAudioContext } from './audio/context';
import { createMasterBus } from './audio/output';
import { Piano } from './audio/piano';
import { Editor } from './editing/editor';
import { installShortcuts } from './editing/shortcuts';
import { ComputerKeyboard } from './input/computerKeyboard';
import { Session } from './library/session';
import { notesEnd } from './model/note';
import { PlayheadFollow } from './playback/follow';
import { Transport } from './playback/transport';
import { Layout } from './render/layout';
import { createOverlay } from './render/overlay';
import { Renderer } from './render/renderer';
import { SheetView } from './render/sheet';
import { Store } from './state/store';
import { BEATS_PER_BAR } from './timeline/grid';
import { Viewport } from './timeline/viewport';
import { $ } from './ui/dom';
import { mountFileBar } from './ui/fileBar';
import { defaultPaper, printSheet } from './ui/printSheet';
import { mountSidebar } from './ui/sidebar';
import { mountThemeToggle } from './ui/themeToggle';
import { mountTools } from './ui/tools';
import { mountTransportBar } from './ui/transportBar';
import { storageGet, storageSet } from './util/storage';
import { scheduleClick } from './audio/click';
import { LiveInput } from './input/liveInput';
import { MidiInput } from './input/midiInput';
import { Recorder } from './playback/recorder';
import { prefs } from './state/prefs';
import { mountColors } from './ui/colors';
import { mountSettings } from './ui/settings';
import { openTranscribeDialog } from './ui/transcribeDialog';

const MIN_BARS = 32;
const TAIL_BARS = 16; // empty room to keep composing past the last note
const DEFAULT_CENTRE_PITCH = 66; // middle C (C3) a little below centre

const canvas = $<HTMLCanvasElement>('roll-canvas');

// --- core -------------------------------------------------------------------

const store = new Store();
const vp = new Viewport();
const layout = new Layout();
const overlay = createOverlay();

const ctx = getAudioContext();
const bus = createMasterBus(ctx);
const piano = new Piano(ctx, bus);
const syncSustain = () => piano.setSustain(prefs.value.sustain, ctx.currentTime);
prefs.subscribe(syncSustain);
syncSustain();
const transport = new Transport(store, piano);
transport.metronome = {
  enabled: () => prefs.value.metronome,
  click: (when, accent) => scheduleClick(ctx, bus, when, accent),
};
const follow = new PlayheadFollow(store, vp);

let dirty = true;
const invalidate = () => (dirty = true);

const sheet = new SheetView(store, layout, () => transport.currentBeat(), invalidate);
const renderer = new Renderer(canvas, store, vp, layout, overlay, () => transport.currentBeat(), sheet);
const editor = new Editor(canvas, store, vp, layout, overlay, piano, transport, invalidate, sheet);
// Live playing (computer keyboard, MIDI keyboard) → sound, lit keys, and the recorder.
const live = new LiveInput(piano, (held) => {
  overlay.heldKeys = held;
  invalidate();
});
const keyboard = new ComputerKeyboard(store, live);
const recorder = new Recorder(store, transport);
live.listen(recorder);

// Repaint (and re-check what's under the mouse) whenever the view or the data changes.
vp.onChange = () => {
  editor.refreshHover();
  invalidate();
};
store.subscribe((kind) => {
  // The playhead moving doesn't change what's under a still mouse.
  if (kind !== 'position' && kind !== 'playing') editor.refreshHover();
  // Sheet view's engraving depends on the notes and on the quantisation grid.
  if (kind === 'notes' || kind === 'grid') sheet.invalidate();
  invalidate();
});
transport.onJump = (beat) => {
  if (prefs.value.follow) follow.reveal(beat);
};
// Switching Follow back on jumps to the playhead, as in Live.
let following = prefs.value.follow;
prefs.subscribe(() => {
  if (prefs.value.follow && !following) follow.reveal();
  following = prefs.value.follow;
});

/** After opening a track: back to the start, centred on its notes. */
function showDocument(): void {
  sheet.invalidate();
  sheet.scroll = 0;
  const pitches = store.notes.map((n) => n.pitch).sort((a, b) => a - b);
  vp.scrollToStart();
  vp.centerOnPitch(pitches.length ? pitches[Math.floor(pitches.length / 2)] : DEFAULT_CENTRE_PITCH);
  follow.reveal();
}

const session = new Session(store, transport, showDocument);

// --- UI -----------------------------------------------------------------------

const theme = mountThemeToggle(() => {
  renderer.retheme();
  invalidate();
});
const settings = mountSettings(theme, () => void midi.connect());
const midi = new MidiInput(live, (text, connected) => settings.setMidiStatus(text, connected));
prefs.subscribe(invalidate);

/** Transcribed audio (seconds) → notes (beats) at the current tempo, opened as a new roll. */
function openTranscription(notes: { pitch: number; startSec: number; durationSec: number; velocity: number }[], name: string): void {
  const beatsPerSec = store.bpm / 60;
  void session.importNotes(
    notes.map((n) => ({
      pitch: n.pitch,
      start: n.startSec * beatsPerSec,
      duration: Math.max(1 / 64, n.durationSec * beatsPerSec),
      velocity: n.velocity,
    })),
    name,
  );
}

function toggleSidebar(): void {
  const hidden = document.body.classList.toggle('sidebar-hidden');
  storageSet('piano:sidebar', hidden ? 'hidden' : 'shown');
}
if (storageGet('piano:sidebar') === 'hidden') document.body.classList.add('sidebar-hidden');

const bar = mountTransportBar(store, transport, {
  onKeys: () => keyboard.toggle(),
  onRecord: () => recorder.toggle(),
  onTranscribe: () => openTranscribeDialog(openTranscription),
});
const printScore = (): void => {
  void printSheet(sheet, session.name, prefs.value.paper ?? defaultPaper());
};

const fileBar = mountFileBar(session, { onToggleSidebar: toggleSidebar, sheetUnit: () => sheet.unit, onPrint: printScore });
mountSidebar(session);
const tools = mountTools(store);
const closeColors = mountColors(store);
installShortcuts({
  previewSelection: () => editor.previewSelection(),
  store,
  transport,
  vp,
  toggleHelp: settings.toggle,
  closePopovers: () => {
    tools.close();
    closeColors();
  },
  keyboard,
  actions: {
    record: () => recorder.toggle(),
    metronome: () => prefs.set({ metronome: !prefs.value.metronome }),
    sustain: () => prefs.set({ sustain: !prefs.value.sustain }),
    follow: () => prefs.set({ follow: !prefs.value.follow }),
    quantize: () => tools.quantize(),
    quantizeSettings: () => tools.openQuantize(),
    falling: () => store.setView(store.view === 'falling' ? 'roll' : 'falling'),
    sheet: () => store.setView(store.view === 'sheet' ? 'roll' : 'sheet'),
    print: printScore,
  },
  file: { save: (asCopy) => void session.save(asCopy), open: fileBar.openFilePicker },
});

// Reloading or closing with unsaved work asks first.
window.addEventListener('beforeunload', (e) => {
  if (session.dirty) e.preventDefault();
});

bar.setStatus('loading');
piano.load(`${import.meta.env.BASE_URL}samples/salamander/`).then((s) => bar.setStatus(s));
void session.init();
void midi.autoConnect();

// --- layout & frame loop -----------------------------------------------------

new ResizeObserver(() => {
  renderer.resize();
  invalidate();
}).observe(canvas.parentElement!);
renderer.resize();
vp.centerOnPitch(DEFAULT_CENTRE_PITCH);
// Canvas text uses the web fonts; redraw once they arrive.
void document.fonts?.ready.then(() => {
  renderer.fontsLoaded();
  invalidate();
});

// Scrollable length: past the last note (and the playhead) with room to keep composing.
let lastNoteEnd = 0;
store.subscribe((kind) => {
  if (kind === 'notes') lastNoteEnd = notesEnd(store.notes);
});

function frame(): void {
  if (store.playing) {
    const beat = transport.currentBeat();
    store.setPosition(beat);
    if (store.view === 'roll') follow.tick(beat);
    if (store.view === 'sheet' && prefs.value.follow) sheet.follow();
    if (store.recording) recorder.tick(beat);
  }
  const beats = Math.max(MIN_BARS * BEATS_PER_BAR, lastNoteEnd, store.position) + TAIL_BARS * BEATS_PER_BAR;
  vp.contentBeats = Math.ceil(beats / BEATS_PER_BAR) * BEATS_PER_BAR;
  editor.autoscroll();
  if (dirty) {
    renderer.render();
    dirty = false;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

if (import.meta.env.DEV) {
  Object.assign(window, { __piano: { store, vp, transport, piano, overlay, session, keyboard, layout, live, midi, recorder, sheet, printScore } });
}

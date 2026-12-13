// The short sound for a mention that comes in while the page is hidden. It is two soft notes
// made with Web Audio, so the page carries no audio file. A browser starts an audio context
// only after the viewer has done something on the page, so turning the setting on plays the
// sound once, which also makes it work later; a refusal is not an error, the sound is just
// not heard.

let context: AudioContext | undefined;
let last = Number.NEGATIVE_INFINITY;

/** The gap that must pass before the next sound, so a burst of mentions is one chime. */
const MIN_GAP_MS = 2000;

/** Plays the two notes; `force` skips the wait, as the settings menu's preview does. */
export function playChime(force = false): void {
  if (!force) {
    const now = performance.now();
    if (now - last < MIN_GAP_MS) return;
    last = now;
  }
  try {
    context ??= new AudioContext();
    void context.resume();
    const start = context.currentTime;
    for (const [hertz, delay] of [
      [660, 0],
      [880, 0.14],
    ]) {
      const note = context.createOscillator();
      const volume = context.createGain();
      note.frequency.value = hertz;
      // A quick rise and a fall, so there is no click.
      volume.gain.setValueAtTime(0.0001, start + delay);
      volume.gain.exponentialRampToValueAtTime(0.15, start + delay + 0.02);
      volume.gain.exponentialRampToValueAtTime(0.0001, start + delay + 0.3);
      note.connect(volume).connect(context.destination);
      note.start(start + delay);
      note.stop(start + delay + 0.32);
    }
  } catch {
    // No audio here, or the browser said no.
  }
}

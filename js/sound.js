// ---------------------------------------------------------------------------
// One short chime for a notification that arrives while the page is open.
//
// It is generated in the browser rather than shipped as a file: no download, no
// request on page load, nothing to keep in sync. Browsers refuse to start audio
// before the person has interacted with the page, so the sound is created on the
// first tap or keypress and every attempt before that returns quietly: no throw,
// no console noise, nothing on screen.
// ---------------------------------------------------------------------------
let ctx = null;
let enabled = true;
let armed = false;

function ensureContext() {
  if (ctx) return ctx;
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  } catch { ctx = null; }
  return ctx;
}

// Called once at boot. The listeners are passive and one-shot: the first real
// interaction anywhere in the page is enough to allow sound afterwards.
export function initSound() {
  if (armed) return;
  armed = true;
  const wake = () => {
    const c = ensureContext();
    if (c && c.state === "suspended") { try { c.resume().catch(() => {}); } catch {} }
    window.removeEventListener("pointerdown", wake, true);
    window.removeEventListener("keydown", wake, true);
    window.removeEventListener("touchstart", wake, true);
  };
  window.addEventListener("pointerdown", wake, true);
  window.addEventListener("keydown", wake, true);
  window.addEventListener("touchstart", wake, true);
}

export function setSoundEnabled(on) { enabled = Boolean(on); }

// Two soft notes, about a fifth apart, 0.3s in total. Deliberately quiet: this
// is a notification, not an alarm.
export function playChime() {
  if (!enabled) return;
  const c = ensureContext();
  if (!c) return;
  try {
    if (c.state === "suspended") { c.resume().catch(() => {}); }
    if (c.state !== "running") return;   // no gesture yet: stay silent
    const now = c.currentTime;
    const master = c.createGain();
    master.gain.value = 0.09;
    master.connect(c.destination);
    [[880, 0], [1174.66, 0.13]].forEach(([freq, delay]) => {
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = now + delay;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(1, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
      osc.connect(gain); gain.connect(master);
      osc.start(start); osc.stop(start + 0.18);
    });
  } catch { /* never let a sound break anything */ }
}

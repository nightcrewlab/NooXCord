/*
 * Short sound effects from bundled audio files (voice channel cues, message notification).
 * Decoded once and played on the shared playback AudioContext; where the file cannot be fetched
 * (some file:// setups) a plain <audio> element plays it instead.
 */
import join from "../assets/sounds/join.mp3";
import leave from "../assets/sounds/leave.mp3";
import message from "../assets/sounds/message.mp3";
import mute from "../assets/sounds/mute.mp3";
import stream from "../assets/sounds/stream.mp3";
import unmute from "../assets/sounds/unmute.mp3";
import { audioContext } from "./level";

export type Sfx = "join" | "leave" | "mute" | "unmute" | "stream" | "message";

const URLS: Record<Sfx, string> = { join, leave, mute, unmute, stream, message };
const VOLUME = 0.5;

const buffers = new Map<Sfx, Promise<AudioBuffer | null>>();
const elements = new Map<Sfx, HTMLAudioElement>();

function load(name: Sfx): Promise<AudioBuffer | null> {
  let p = buffers.get(name);
  if (!p) {
    p = fetch(URLS[name])
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((data) => audioContext().decodeAudioData(data))
      .catch(() => null);
    buffers.set(name, p);
  }
  return p;
}

function playElement(name: Sfx): void {
  let el = elements.get(name);
  if (!el) {
    el = new Audio(URLS[name]);
    el.preload = "auto";
    elements.set(name, el);
  }
  el.volume = VOLUME;
  el.currentTime = 0;
  void el.play().catch(() => { /* blocked or unavailable */ });
}

export function playSfx(name: Sfx): void {
  const asked = performance.now();
  void load(name).then((buf) => {
    if (performance.now() - asked > 1500) return; // loaded too late to still mean anything
    try {
      if (!buf) return playElement(name);
      const c = audioContext();
      const src = c.createBufferSource();
      const gain = c.createGain();
      src.buffer = buf;
      gain.gain.value = VOLUME;
      src.connect(gain).connect(c.destination);
      src.onended = () => gain.disconnect();
      src.start();
    } catch { /* audio unavailable */ }
  });
}

/** Fetch + decode ahead of time so the first cue is not late. */
export function preloadSfx(names: Sfx[]): void {
  for (const n of names) void load(n);
}

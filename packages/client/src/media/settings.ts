import { create } from "zustand";
import type { StreamPreset } from "@nooxcord/shared";
import type { NoiseMode } from "./denoise";

/**
 * When the host's TURN relay is used. auto: a direct connection is tried first, the relay only for a
 * person it does not reach · always: only the relay (hides my IP address) · off: I never use it.
 */
export const TURN_MODES = ["auto", "always", "off"] as const;
export type TurnMode = (typeof TURN_MODES)[number];

export type StreamCodec = "auto" | "h265" | "av1" | "vp9" | "h264";

/** Per-device voice preferences, kept in localStorage. */
export interface VoiceSettings {
  inputDeviceId: string; // "" = system default
  outputDeviceId: string;
  cameraDeviceId: string; // "" = default / front camera
  mode: "vad" | "ptt";
  /** KeyboardEvent.code for push-to-talk. */
  pttKey: string;
  /** Shortcut that toggles the microphone while in voice ("Ctrl+Shift+KeyM", "F9", "Mouse4"); null = none. */
  muteKey: string | null;
  /** Voice activity threshold in dBFS; null = automatic (follows the noise floor). */
  vadThreshold: number | null;
  echoCancellation: boolean;
  /** Kept for old saves; noiseMode decides. */
  noiseSuppression: boolean;
  /** Microphone noise suppression: browser built-in, RNNoise or GTCRN (media/denoise.ts). */
  noiseMode: NoiseMode;
  autoGainControl: boolean;
  /** Per-user playback volume 0–MAX_USER_VOLUME (1 = 100 %; above that is a boost); "stream:<id>" keys 0–1. */
  volumes: Record<string, number>;
  streamPreset: StreamPreset;
  contentHint: "motion" | "detail";
  streamAudio: boolean;
  /** Screen stream codec (automatic = H.265 with a hardware encoder, else H.264). */
  streamCodec: StreamCodec;
  /** Stream video bitrate limit per viewer in bit/s; null = the quality preset's own. */
  streamBitrate: number | null;
  /** Use of the host's TURN relay (no effect while the host has none). */
  turnMode: TurnMode;
  /** Theater view (watching a stream): the participant strip under it is collapsed. */
  stripHidden: boolean;
  overlay: boolean;
  /** Tones when people join / leave my voice channel or mute / deafen. */
  voiceSounds: boolean;
}

/** How far one person can be turned up (300 %). */
export const MAX_USER_VOLUME = 3;

const KEY = "nx.voice";
const defaults: VoiceSettings = {
  inputDeviceId: "",
  outputDeviceId: "",
  cameraDeviceId: "",
  mode: "vad",
  pttKey: "KeyV",
  muteKey: null,
  vadThreshold: null,
  echoCancellation: true,
  noiseSuppression: true,
  noiseMode: "rnnoise",
  autoGainControl: true,
  volumes: {},
  streamPreset: "standard",
  contentHint: "motion",
  streamAudio: true,
  streamCodec: "auto",
  streamBitrate: null,
  turnMode: "auto",
  stripHidden: false,
  overlay: true,
  voiceSounds: true,
};

function load(): VoiceSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaults;
    const { relayOnly, ...saved } = JSON.parse(raw) as Partial<VoiceSettings> & { relayOnly?: boolean };
    // Saves from before turnMode: "hide my IP address" was its own switch.
    if (!saved.turnMode && relayOnly) saved.turnMode = "always";
    // Saves from before noiseMode: a switched-off suppressor stays off.
    if (!saved.noiseMode && saved.noiseSuppression === false) saved.noiseMode = "off";
    return { ...defaults, ...saved };
  } catch {
    return defaults;
  }
}

export const useVoiceSettings = create<VoiceSettings & { set(p: Partial<VoiceSettings>): void }>()((set, get) => ({
  ...load(),
  set(p) {
    set(p);
    const { set: _omit, ...rest } = get();
    void _omit;
    try { localStorage.setItem(KEY, JSON.stringify(rest)); } catch { /* storage blocked */ }
  },
}));

export const voiceSettings = (): VoiceSettings => useVoiceSettings.getState();

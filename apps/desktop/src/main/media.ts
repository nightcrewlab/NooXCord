import os from "node:os";
import { BrowserWindow, MessageChannelMain, app, desktopCapturer, ipcMain, screen, session, type MessagePortMain, type WebContents } from "electron";
import { logInfo } from "./services";
import { s } from "./strings";

/*
 * Desktop media helpers for the renderer:
 *  - screen/window picker (desktopCapturer) + setDisplayMediaRequestHandler
 *  - system audio WITHOUT NooXCord's own sound (native WASAPI process loopback, exclude our tree)
 *  - global push-to-talk (key polling in the main process, works while a game has focus)
 */

export interface NativeModule {
  loopbackStart(excludePid: number): { sampleRate: number; channels: number };
  loopbackReadInto(out: Float32Array): number;
  loopbackStop(): void;
  keyDown(vk: number): boolean;
  exclusiveFullscreen?(): boolean;
  inputMove?(x: number, y: number): boolean;
  inputButton?(button: number, down: boolean): boolean;
  inputWheel?(dx: number, dy: number): boolean;
  inputKey?(vk: number, down: boolean): boolean;
  inputGuardStart?(): void;
  inputGuardStop?(): void;
  physicalIdleMs?(): number;
  windowRect?(hwnd: number): { x: number; y: number; width: number; height: number } | null;
  foregroundWindow?(): number;
}

export let native: NativeModule | null = null;
let nativeError: string | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m = require("@nooxcord/native") as { native: NativeModule | null; loadError: unknown };
  native = m.native;
  if (!native) nativeError = String(m.loadError);
} catch (e) {
  nativeError = String(e);
}

/** Exclusive-fullscreen check for the overlay hint (false when the native module is missing). */
export const exclusiveFullscreen = (): boolean => {
  try { return !!native?.exclusiveFullscreen?.(); } catch { return false; }
};

let pendingSource: string | null = null;
/** What the current screen share captures (remote control maps input onto it). */
export type ShareTarget = { kind: "screen"; displayId: string } | { kind: "window"; hwnd: number };
let shareTarget: ShareTarget | null = null;
export const currentShareTarget = (): ShareTarget | null => shareTarget;
let audio: { port: MessagePortMain; timer: NodeJS.Timeout; owner: WebContents } | null = null;
let ptt: { vk: number; down: boolean; timer: NodeJS.Timeout; owner: WebContents } | null = null;
let hotkeys: { keys: { id: string; vks: number[]; down: boolean }[]; timer: NodeJS.Timeout; owner: WebContents } | null = null;

const MOD_VK: Record<string, number> = { Ctrl: 0x11, Shift: 0x10, Alt: 0x12 };
/** "Ctrl+Shift+KeyM" / "F9" / "Mouse4" -> virtual-key codes that must all be held. */
export function vksFromCombo(combo: string): number[] | null {
  const parts = combo.split("+");
  const key = vkFromCode(parts.pop() ?? "");
  if (key === null) return null;
  const mods = parts.map((p) => MOD_VK[p]);
  if (mods.some((m) => m === undefined)) return null;
  return [...(mods as number[]), key];
}

/** Windows 10 2004 (build 19041) added process loopback. */
const loopbackOs = (): boolean => {
  if (process.platform !== "win32") return false;
  const build = Number(os.release().split(".")[2] ?? 0);
  return build >= 19041;
};

/** KeyboardEvent.code -> Windows virtual-key code. */
export function vkFromCode(code: string): number | null {
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1]!.charCodeAt(0);
  m = /^Digit([0-9])$/.exec(code);
  if (m) return 0x30 + Number(m[1]);
  m = /^F([0-9]{1,2})$/.exec(code);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 24) return 0x6f + Number(m[1]);
  m = /^Numpad([0-9])$/.exec(code);
  if (m) return 0x60 + Number(m[1]);
  const table: Record<string, number> = {
    Space: 0x20, Tab: 0x09, CapsLock: 0x14, Backquote: 0xc0, Minus: 0xbd, Equal: 0xbb, BracketLeft: 0xdb, BracketRight: 0xdd,
    Backslash: 0xdc, Semicolon: 0xba, Quote: 0xde, Comma: 0xbc, Period: 0xbe, Slash: 0xbf, IntlBackslash: 0xe2,
    ShiftLeft: 0xa0, ShiftRight: 0xa1, ControlLeft: 0xa2, ControlRight: 0xa3, AltLeft: 0xa4, AltRight: 0xa5,
    Insert: 0x2d, Delete: 0x2e, Home: 0x24, End: 0x23, PageUp: 0x21, PageDown: 0x22,
    ArrowUp: 0x26, ArrowDown: 0x28, ArrowLeft: 0x25, ArrowRight: 0x27, Pause: 0x13, ScrollLock: 0x91,
    NumpadAdd: 0x6b, NumpadSubtract: 0x6d, NumpadMultiply: 0x6a, NumpadDivide: 0x6f, NumpadDecimal: 0x6e,
    Escape: 0x1b, Enter: 0x0d, NumpadEnter: 0x0d, Backspace: 0x08, ContextMenu: 0x5d, NumLock: 0x90, PrintScreen: 0x2c,
    MetaLeft: 0x5b, MetaRight: 0x5c,
    // mouse middle / side buttons are common PTT and mute choices
    Mouse3: 0x04, Mouse4: 0x05, Mouse5: 0x06,
  };
  return table[code] ?? null;
}

function stopAudio() {
  if (!audio) return;
  clearInterval(audio.timer);
  audio.port.close();
  audio = null;
  try { native?.loopbackStop(); } catch { /* ignore */ }
}

function stopHotkeys() {
  if (!hotkeys) return;
  clearInterval(hotkeys.timer);
  hotkeys = null;
}

function stopPtt() {
  if (!ptt) return;
  clearInterval(ptt.timer);
  ptt = null;
}

export function registerMediaIpc(getMain: () => BrowserWindow | null): void {
  // getDisplayMedia() in the renderer resolves to the source picked in our own UI.
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    const id = pendingSource;
    pendingSource = null;
    if (!id) return callback({});
    const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 0, height: 0 } });
    const src = sources.find((s) => s.id === id);
    if (src) {
      const hwnd = /^window:(\d+):/.exec(src.id)?.[1];
      shareTarget = src.id.startsWith("screen:") ? { kind: "screen", displayId: src.display_id } : hwnd ? { kind: "window", hwnd: Number(hwnd) } : null;
    }
    callback(src ? { video: src } : {});
  });

  ipcMain.handle("media:getSources", async () => {
    const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: true });
    const displays = screen.getAllDisplays();
    const primary = screen.getPrimaryDisplay().id;
    const ownTitles = new Set(BrowserWindow.getAllWindows().map((w) => w.getTitle()));
    return sources
      .filter((s) => s.id.startsWith("screen:") || !ownTitles.has(s.name)) // never offer our own windows
      .map((s) => {
        const d = s.display_id ? displays.find((x) => String(x.id) === s.display_id) : undefined;
        return {
          id: s.id,
          name: s.name,
          kind: s.id.startsWith("screen:") ? "screen" : "window",
          thumbnail: s.thumbnail.toDataURL(),
          appIcon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
          width: d ? Math.round(d.size.width * d.scaleFactor) : null,
          height: d ? Math.round(d.size.height * d.scaleFactor) : null,
          refreshRate: d?.displayFrequency ? Math.round(d.displayFrequency) : null,
          primary: d?.id === primary,
        };
      });
  });

  ipcMain.handle("media:selectSource", (_e, id: unknown) => {
    pendingSource = typeof id === "string" ? id : null;
  });

  ipcMain.handle("media:systemAudioSupported", () => !!native && loopbackOs());

  ipcMain.handle("media:startSystemAudio", (e) => {
    stopAudio();
    if (!native || !loopbackOs()) return { ok: false, sampleRate: 0, channels: 0, error: nativeError ?? s("main.err.win2004") };
    let info: { sampleRate: number; channels: number };
    try {
      // Exclude the whole NooXCord process tree: renderers, audio service, host — nobody hears themselves.
      info = native.loopbackStart(process.pid);
    } catch (err) {
      return { ok: false, sampleRate: 0, channels: 0, error: (err as Error).message };
    }
    const { port1, port2 } = new MessageChannelMain();
    const owner = e.sender;
    // One array the native side fills (it buffers 1 s at most); what goes to the renderer is a copy on
    // the JS heap. An array made by the native side leaked in full, see loopback_read_into in lib.rs.
    const scratch = new Float32Array(info.sampleRate * info.channels);
    const timer = setInterval(() => {
      if (owner.isDestroyed()) return stopAudio();
      const n = native!.loopbackReadInto(scratch);
      if (n) port1.postMessage(scratch.slice(0, n));
    }, 10);
    audio = { port: port1, timer, owner };
    port1.start();
    owner.postMessage("media:sysaudio-port", null, [port2]);
    return { ok: true, ...info };
  });

  ipcMain.handle("media:stopSystemAudio", () => stopAudio());

  ipcMain.handle("media:setPttKey", (e, code: unknown) => {
    stopPtt();
    if (typeof code !== "string" || !native) return;
    const vk = vkFromCode(code);
    if (vk === null) return;
    const owner = e.sender;
    const state = { vk, down: false, owner, timer: setInterval(() => {
      if (owner.isDestroyed()) return stopPtt();
      let down = false;
      try { down = native!.keyDown(vk); } catch { /* ignore */ }
      if (down !== state.down) {
        state.down = down;
        owner.send("media:ptt", down);
      }
    }, 15) };
    ptt = state;
  });

  // Global shortcuts (mute toggle) polled like push-to-talk, so they also fire while a game has focus.
  ipcMain.handle("media:setHotkeys", (e, raw: unknown) => {
    stopHotkeys();
    if (!native || !Array.isArray(raw)) return;
    const keys = raw.flatMap((x: unknown) => {
      const h = x as { id?: unknown; combo?: unknown };
      const vks = typeof h.id === "string" && typeof h.combo === "string" ? vksFromCombo(h.combo) : null;
      return vks ? [{ id: h.id as string, vks, down: true }] : []; // down: true = wait for a release first
    });
    if (!keys.length) return;
    const owner = e.sender;
    const state = { keys, owner, timer: setInterval(() => {
      if (owner.isDestroyed()) return stopHotkeys();
      for (const k of state.keys) {
        let down = false;
        try { down = k.vks.every((vk) => native!.keyDown(vk)); } catch { /* ignore */ }
        if (down && !k.down) owner.send("media:hotkey", k.id);
        k.down = down;
      }
    }, 15) };
    hotkeys = state;
  });

  ipcMain.handle("media:setInCall", (_e, active: unknown) => {
    // Keep timers and audio processing at full speed while in a call, even when minimised.
    getMain()?.webContents.setBackgroundThrottling(!active);
    if (active) startCallBoost(getMain);
    else stopCallBoost();
  });

  // Stream health lines from the renderer (capture fps, encoded fps, what limits the encoder).
  ipcMain.on("media:log", (_e, text: unknown) => {
    if (typeof text === "string" && text.length) logInfo(`[renderer] ${text.slice(0, 600)}`);
  });
}

/*
 * While in a call, the processes that capture, encode and play media run above normal priority.
 * With a game in front, Windows favours the foreground app: the screen capture (video capture
 * service), the encoder (GPU process) and the renderer got starved and the stream froze until
 * NooXCord was focused again. Re-applied periodically: the capture service starts with the share
 * and Chromium may restart the GPU process.
 * The network service carries every WebRTC packet and the signalling socket: at normal priority a
 * fully loaded CPU (builds, test runs) delayed it for seconds, so the ping spiked and calls dropped.
 */
const BOOST_SERVICES = /video_capture|audio\.mojom|network\.mojom/i;
const boosted = new Set<number>();
let boostTimer: ReturnType<typeof setInterval> | null = null;

function applyCallBoost(getMain: () => BrowserWindow | null): void {
  const pids = new Set<number>();
  const win = getMain();
  if (win && !win.isDestroyed()) pids.add(win.webContents.getOSProcessId());
  for (const m of app.getAppMetrics()) {
    if (m.type === "GPU" || (m.type === "Utility" && BOOST_SERVICES.test(m.serviceName ?? ""))) pids.add(m.pid);
  }
  for (const pid of pids) {
    if (!pid) continue;
    try {
      os.setPriority(pid, os.constants.priority.PRIORITY_ABOVE_NORMAL);
      boosted.add(pid);
    } catch { /* process gone or not ours */ }
  }
}

function startCallBoost(getMain: () => BrowserWindow | null): void {
  applyCallBoost(getMain);
  if (!boostTimer) boostTimer = setInterval(() => applyCallBoost(getMain), 15_000);
}

function stopCallBoost(): void {
  if (boostTimer) clearInterval(boostTimer);
  boostTimer = null;
  for (const pid of boosted) {
    try { os.setPriority(pid, os.constants.priority.PRIORITY_NORMAL); } catch { /* exited */ }
  }
  boosted.clear();
}

export function shutdownMedia(): void {
  stopAudio();
  stopPtt();
  stopHotkeys();
  stopCallBoost();
}

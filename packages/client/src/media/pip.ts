/*
 * Picture-in-picture state of the page's videos: the standard API (Chrome, Android) and Safari's
 * presentation mode (iPhone, which also moves a playing video into PiP by itself when the app goes
 * to the background).
 */
import { useSyncExternalStore } from "react";

type PipDoc = Document & { pictureInPictureElement?: Element | null };
type PipVideo = HTMLVideoElement & { webkitPresentationMode?: string };

export const inPip = (v: HTMLVideoElement): boolean =>
  (document as PipDoc).pictureInPictureElement === v || (v as PipVideo).webkitPresentationMode === "picture-in-picture";

/** Is any video of the page in picture-in-picture? */
export function pipActive(): boolean {
  if ((document as PipDoc).pictureInPictureElement) return true;
  for (const v of document.querySelectorAll("video")) if (inPip(v)) return true;
  return false;
}

/** Calls back whenever a video enters or leaves picture-in-picture. */
export function onPipChange(cb: () => void): () => void {
  // Safari's event does not bubble: listen in the capture phase.
  const names = ["enterpictureinpicture", "leavepictureinpicture", "webkitpresentationmodechanged"];
  for (const n of names) document.addEventListener(n, cb, true);
  return () => { for (const n of names) document.removeEventListener(n, cb, true); };
}

export const usePipActive = (): boolean => useSyncExternalStore(onPipChange, pipActive, () => false);

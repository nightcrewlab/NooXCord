/*
 * "Back" on a phone: Android's back gesture / button and Safari's edge swipe go back in the browser
 * history, which for a single page app means leaving it. While something can be closed (a dialog, the
 * member list, an open channel) one extra history entry is kept as a trap: going back pops it, the
 * topmost handler runs, and the trap is set again for whatever is still open. With nothing open the
 * trap is taken away, so the next "back" leaves the app as usual.
 *
 * Phones and tablets only: on a desktop browser (and in the desktop app, where a mouse side button can
 * be the mute shortcut) the history is left alone.
 */
import { useEffect, useRef } from "react";

const stack: { run: () => void }[] = [];
let armed = false; // our entry is the current history entry
let undoing = false; // waiting for the popstate of our own history.back()
let scheduled = false;
let listening = false;

const touchDevice = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches && !window.nx;

function sync() {
  scheduled = false;
  if (undoing) return; // runs again from the popstate
  const want = stack.length > 0;
  if (want && !armed) {
    try {
      history.pushState({ nxBack: true }, "");
      armed = true;
    } catch { /* history unavailable */ }
  } else if (!want && armed) {
    armed = false;
    undoing = true;
    history.back();
  }
}

/** After the current batch of effects: closing one thing and opening another is not a round trip. */
function schedule() {
  if (scheduled) return;
  scheduled = true;
  setTimeout(sync, 0);
}

function onPop() {
  if (undoing) {
    undoing = false;
    schedule();
    return;
  }
  if (!armed) return; // somebody else's entry (or a forward swipe onto an old trap)
  armed = false;
  stack[stack.length - 1]?.run();
  schedule();
}

/** Registers something "back" can close; the latest registration goes first. */
export function onBack(run: () => void): () => void {
  if (!touchDevice()) return () => {};
  if (!listening) {
    listening = true;
    window.addEventListener("popstate", onPop);
  }
  const entry = { run };
  stack.push(entry);
  schedule();
  return () => {
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
    schedule();
  };
}

/** `close` runs on "back" while `active`. */
export function useBack(active: boolean, close: () => void): void {
  const fn = useRef(close);
  fn.current = close;
  useEffect(() => {
    if (!active) return;
    return onBack(() => fn.current());
  }, [active]);
}

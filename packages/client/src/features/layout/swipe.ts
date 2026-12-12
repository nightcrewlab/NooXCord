/*
 * Horizontal swipes between the phone layout's panes (CLAUDE.md §9.1). The pane follows the finger;
 * letting go past a third of the way, or with a flick, finishes the move, otherwise it springs back.
 *
 * A swipe may start anywhere on the pane, not only at the screen edge, so it must stay out of the way
 * of everything else a finger does there: vertical scrolling (the direction is decided in the first
 * few pixels), sideways scrollers that still have room in that direction (code blocks, the people
 * strip), sliders, text fields, dialogs and the remote control surface (`data-noswipe`).
 */

export interface SwipeDrag {
  /** Finger offset since the drag began, px (right is positive). */
  move(dx: number): void;
  /** Finger lifted: offset and speed (px/ms, right is positive). */
  end(dx: number, vx: number): void;
  /** The browser took the touch away: put everything back. */
  cancel(): void;
}

const SLOP = 12; // px before the direction is decided
const BLOCKED = "input, textarea, select, [contenteditable], [role=dialog], [role=menu], [data-noswipe]";

/** Would a sideways scroller between the touch and the root take this move itself? */
function scrollsSideways(from: Element, root: Element, dir: 1 | -1): boolean {
  for (let el: Element | null = from; el && el !== root; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth + 1) continue;
    const o = getComputedStyle(el).overflowX;
    if (o !== "auto" && o !== "scroll") continue;
    // finger to the right shows what is further left
    if (dir > 0 ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
  }
  return false;
}

/**
 * Watches `root` for one-finger horizontal swipes. `begin` is asked once the direction is known
 * (1: finger moves right, -1: left) and returns what the swipe drags, or null for nothing.
 */
export function attachSwipe(root: HTMLElement, begin: (dir: 1 | -1) => SwipeDrag | null): () => void {
  let phase: "idle" | "pending" | "drag" = "idle";
  let x0 = 0, y0 = 0, origin = 0;
  let target: Element | null = null;
  let drag: SwipeDrag | null = null;
  let samples: { x: number; t: number }[] = [];

  const stop = (cancel: boolean) => {
    if (phase === "drag" && cancel) drag?.cancel();
    phase = "idle";
    drag = null;
  };

  const start = (e: TouchEvent) => {
    if (e.touches.length !== 1) return stop(true); // a second finger: pinch, not a swipe
    const t = e.touches[0]!;
    target = e.target instanceof Element ? e.target : null;
    if (!target || target.closest(BLOCKED)) return;
    phase = "pending";
    x0 = t.clientX;
    y0 = t.clientY;
  };

  const move = (e: TouchEvent) => {
    if (phase === "idle") return;
    const t = e.touches[0]!;
    if (phase === "pending") {
      const dx = t.clientX - x0, dy = t.clientY - y0;
      if (Math.abs(dy) > SLOP && Math.abs(dy) >= Math.abs(dx)) return stop(false); // scrolling
      if (Math.abs(dx) < SLOP || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      const dir = dx > 0 ? 1 : -1;
      if (scrollsSideways(target!, root, dir)) return stop(false);
      drag = begin(dir);
      if (!drag) return stop(false);
      phase = "drag";
      origin = t.clientX; // start from here: no jump by the slop
      samples = [];
    }
    if (e.cancelable) e.preventDefault(); // ours now: no scrolling underneath
    const now = performance.now();
    samples.push({ x: t.clientX, t: now });
    while (samples.length > 2 && now - samples[0]!.t > 120) samples.shift();
    drag!.move(t.clientX - origin);
  };

  const end = (e: TouchEvent) => {
    if (phase !== "drag") return stop(false);
    const t = e.changedTouches[0]!;
    const first = samples[0], last = samples[samples.length - 1];
    const vx = first && last && last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0;
    drag!.end(t.clientX - origin, vx);
    stop(false);
  };
  const cancel = () => stop(true);

  root.addEventListener("touchstart", start, { passive: true });
  root.addEventListener("touchmove", move, { passive: false });
  root.addEventListener("touchend", end);
  root.addEventListener("touchcancel", cancel);
  return () => {
    stop(true);
    root.removeEventListener("touchstart", start);
    root.removeEventListener("touchmove", move);
    root.removeEventListener("touchend", end);
    root.removeEventListener("touchcancel", cancel);
  };
}

/** Finish the move? `moved`: fraction of the way so far (0-1), `v`: speed towards the goal, px/ms. */
export const swipeCompletes = (moved: number, v: number): boolean => (v > 0.35 && moved > 0.04) || (v > -0.2 && moved > 0.33);

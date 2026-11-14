// The reading motion rows (T-033; P-12, home-03 motion table, DV-01.1, D-066): the reading progress line (rank 7, hidden
// with the still look), the heading scan line with its index tick (rank 5, final state when stepped down) and the check
// ticks draw (rank 5, drawn instantly). `start` attaches its listeners to `signal` and resolves at once. Everything it
// does is undone when `signal` aborts (Pause or reduced motion), and a second call after Play starts clean.
//
// The scan and the tick draw run once per page view: a row that has scanned, and a tick that has been drawn or shown
// drawn, is not run again after Play. Entry is read from the rows' rectangles on scroll, in an animation frame. A row
// already in the viewport when `start` runs has not entered (D-066 item 3): a tick row partly in view stays drawn, and an
// h2 row fully in view does not scan (one partly in view scans when it is fully in view, as the trigger says); with the page
// at the top, `start` changes nothing in the document until the visitor scrolls (the hydration tests' quiet window).
//
// Text may not move independently of the document (A-1 (1), (e)): the scan bar is an empty element that moves by
// transform and opacity only; the index tick swaps the counter's number in place (n, 00, n) with no movement (D-066);
// the tick draw changes only the stroke of an aria-hidden svg.
import { level as currentLevel, onLevel } from "../budget.ts";

// The mockup's values (home-03 bundle).
const SCAN_MS = 1000;
const SCAN_EASING = "ease-in-out";
const SCAN_OVERHANG = 6; // px past each end of the h2
const SCAN_BLEED = 8; // px above and below the h2
const TICK_MS = 500; // the index tick: n, then 00, then n
const DRAW_MS = 550;
const DRAW_EASING = "ease-in-out";
const DRAW_BOTTOM = 0.12; // the bottom 12% of the viewport does not count as entered

const RANK_SCAN_TICKS = 5;
const RANK_PROGRESS = 7;

// Once per page view, across Pause and Play.
const scanned = new WeakSet<Element>();
const drawn = new WeakSet<Element>();

interface Scan {
  bar: HTMLElement;
  sweep: Animation;
  tick: Animation | null;
}

interface Tick {
  li: HTMLElement;
  path: SVGGeometryElement;
  /** The draw: paused at its start (the tick hidden) until the row enters. */
  anim: Animation;
}

/** The viewport rectangle test: the whole box is inside, the bottom `cut` fraction of the viewport excluded. */
function inside(el: Element, cut = 0): boolean {
  const r = el.getBoundingClientRect();
  return r.top >= 0 && r.bottom <= innerHeight * (1 - cut);
}

/** Whether any part of the box is in the viewport. */
function showing(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.top < innerHeight && r.width > 0;
}

export function start(root: HTMLElement, signal: AbortSignal): Promise<void> {
  // No body means a host with no page to move (the loader's unit test stubs `document` without one): nothing to start.
  if (signal.aborted || !document.body) return Promise.resolve();
  const progress = root.querySelector<HTMLElement>("[data-fx~=progress]");
  const rows = [...root.querySelectorAll<HTMLElement>("[data-fx~=scan]")];
  const scans = new Set<Scan>();
  const ticks = new Set<Tick>();
  let progressOn = false;
  let readingOn = false; // the scan, the index tick and the tick draw share rank 5

  // ---- the reading progress line (rank 7) ----------------------------------------------------------------------------

  function writeProgress(): void {
    if (!progress || !progressOn) return;
    const span = Math.max(1, document.documentElement.scrollHeight - innerHeight);
    const scale = Math.min(1, Math.max(0, scrollY / span)).toFixed(4);
    // At the top the stylesheet's scaleX(0) already holds: nothing is written.
    const transform = scale === "0.0000" ? "" : `scaleX(${scale})`;
    if (progress.style.transform !== transform) progress.style.transform = transform;
  }

  function hideProgress(): void {
    if (!progress) return;
    progress.style.transform = "";
    progress.style.display = "none"; // the still look has no progress line
  }

  // ---- the heading scan line and the index tick (rank 5) -------------------------------------------------------------

  /** Steps the index number n -> 00 -> n in place (css-counter-discrete-swap), cancelling its previous tick first. */
  function indexTick(index: HTMLElement): Animation {
    for (const a of index.getAnimations()) a.cancel();
    const rest = getComputedStyle(index).counterReset;
    const zero = "section 0";
    return index.animate([
      { counterReset: rest, offset: 0 },
      { counterReset: rest, offset: 1 / 3 },
      { counterReset: zero, offset: 1 / 3 },
      { counterReset: zero, offset: 2 / 3 },
      { counterReset: rest, offset: 2 / 3 },
      { counterReset: rest, offset: 1 },
    ], { duration: TICK_MS, fill: "none" });
  }

  function scan(row: HTMLElement): void {
    scanned.add(row);
    const h2 = row.querySelector<HTMLElement>("h2");
    if (!h2) return;
    const bar = document.createElement("span");
    bar.setAttribute("aria-hidden", "true");
    bar.dataset.fx = "scan-bar";
    bar.style.cssText = `position:absolute;left:${h2.offsetLeft}px;top:${h2.offsetTop - SCAN_BLEED}px;width:2px;`
      + `height:${h2.offsetHeight + 2 * SCAN_BLEED}px;background:var(--accent);`
      + "box-shadow:0 0 14px 2px color-mix(in srgb, var(--accent) 55%, transparent);pointer-events:none;opacity:0";
    row.append(bar);
    const sweep = bar.animate([
      { transform: `translateX(${-SCAN_OVERHANG}px)`, opacity: 0, offset: 0 },
      { opacity: 1, offset: 0.12 },
      { opacity: 1, offset: 0.88 },
      { transform: `translateX(${h2.offsetWidth + SCAN_OVERHANG}px)`, opacity: 0, offset: 1 },
    ], { duration: SCAN_MS, easing: SCAN_EASING });
    const index = row.querySelector<HTMLElement>(".index");
    const s: Scan = { bar, sweep, tick: index ? indexTick(index) : null };
    scans.add(s);
    sweep.finished.then(() => endScan(s), () => {});
  }

  /** The final state: the bar gone, the number back on its own value. */
  function endScan(s: Scan): void {
    s.sweep.cancel();
    s.tick?.cancel();
    s.bar.remove();
    scans.delete(s);
  }

  // ---- the check ticks draw (rank 5; svg-stroke-draw-waapi) ----------------------------------------------------------

  function armTicks(): void {
    for (const li of root.querySelectorAll<HTMLElement>("[data-fx~=ticks] > li")) {
      const path = li.querySelector<SVGGeometryElement>("svg path");
      if (!path || drawn.has(path)) continue;
      // A row already in view has not entered: it stays drawn, with no animation (D-066: no flash of a hidden tick).
      if (showing(li)) {
        drawn.add(path);
        continue;
      }
      // The stroke's length in user units (the reference's fallback to pathLength="1"), so no attribute is written.
      const length = String(path.getTotalLength());
      const anim = path.animate([
        { strokeDasharray: length, strokeDashoffset: length },
        { strokeDasharray: length, strokeDashoffset: "0" },
      ], { duration: DRAW_MS, easing: DRAW_EASING, fill: "both" });
      anim.pause(); // at its start the backwards fill hides the stroke
      const t: Tick = { li, path, anim };
      ticks.add(t);
      anim.finished.then(() => settle(t), () => {});
    }
  }

  /** Drawn, with nothing left behind: cancel() returns the stylesheet's tick (never pause(), which holds it hidden). */
  function settle(t: Tick): void {
    t.anim.cancel();
    drawn.add(t.path);
    ticks.delete(t);
  }

  // ---- entry, on scroll ----------------------------------------------------------------------------------------------

  function frame(): void {
    writeProgress();
    if (!readingOn) return;
    for (const row of rows) if (!scanned.has(row) && inside(row)) scan(row);
    for (const t of ticks) if (t.anim.playState === "paused" && inside(t.li, DRAW_BOTTOM)) t.anim.play();
  }

  let queued = 0;
  function queue(): void {
    if (!queued) queued = requestAnimationFrame(() => { queued = 0; frame(); });
  }

  // ---- the rows' ranks -----------------------------------------------------------------------------------------------

  function setLevel(level: number): void {
    const reading = level < RANK_SCAN_TICKS;
    const line = level < RANK_PROGRESS;
    if (reading && !readingOn) armTicks();
    if (!reading && readingOn) {
      for (const s of [...scans]) endScan(s);
      for (const t of [...ticks]) settle(t);
    }
    readingOn = reading;
    if (!line) hideProgress();
    progressOn = line;
    queue();
  }

  for (const row of rows) if (inside(row)) scanned.add(row); // fully in view: it can no longer fully enter

  addEventListener("scroll", queue, { signal, passive: true });
  const resized = new ResizeObserver(queue);
  resized.observe(document.body);

  const stopLevel = onLevel(setLevel);
  setLevel(currentLevel());

  signal.addEventListener("abort", () => {
    stopLevel();
    resized.disconnect();
    cancelAnimationFrame(queued);
    queued = 0;
    progressOn = false;
    readingOn = false;
    for (const s of [...scans]) endScan(s);
    for (const t of [...ticks]) settle(t);
    if (progress) {
      progress.style.transform = "";
      progress.style.display = "";
    }
  }, { once: true });
  return Promise.resolve();
}

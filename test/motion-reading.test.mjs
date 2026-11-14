// T-033: the reading motion rows (P-12, home-03 motion table, DV-01.1, D-066, A-1 (e)) in three browsers.
// One clause per row: the reading progress line (rank 7, hidden with the still look), the heading scan line + index tick
// (rank 5, final state when stepped down) and the check ticks draw (rank 5, drawn instantly). Each asserts present, paused,
// reduced motion and rank, with every run pinned through sessionStorage `motion-level-pin` (a pinned run never steps, so the
// rank clauses check both sides of the rank: the pin below it shows the row, the pin at it does not). Paused and reduced
// motion start with the effect running and then switch, because a page that starts paused or reduced passes with an empty
// effect. Also here: the index tick's painted 00 (D-066), the tick draw's hidden-before-entry state, a live step, and the
// A-1 (e) layout check (test/layout-check.mjs) while each h2 row scans.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { chromium, firefox, webkit } from "playwright";
import { mockGithub } from "../tests/acceptance/github-mock.cjs";
import { BASE, buildAndServe, root, stopAll, tier3Site } from "./helpers.mjs";
import { assertLayout } from "./layout-check.mjs";

before(async () => { await buildAndServe(); });
after(async () => { await stopAll(); });

const ENGINES = { chromium, firefox, webkit };
const launch = (engine) => ENGINES[engine].launch({ headless: true, executablePath: engine === "chromium" ? process.env.CHROMIUM_PATH || undefined : undefined });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Opens a page of the built site with the level pinned and the GitHub API routed to the fixtures. */
async function open(browser, path, { pin = 0, reduced = false, paused = false, base = BASE, init = "", height = 800 } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height }, reducedMotion: reduced ? "reduce" : "no-preference" });
  await context.addInitScript((level) => sessionStorage.setItem("motion-level-pin", String(level)), pin);
  // A visit paused on an earlier page (D-023): tier 1 does not start until Play.
  if (paused) await context.addInitScript(() => sessionStorage.setItem("motion-paused", "1"));
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  await mockGithub(page);
  await page.goto(base + path);
  await page.waitForFunction(() => window.__hydrated === true);
  if (reduced) await page.waitForFunction(() => document.documentElement.dataset.tier === "0");
  else if (paused) await page.waitForFunction(() => document.documentElement.dataset.motion === "paused");
  else await page.waitForFunction(() => Number(document.documentElement.dataset.tier) >= 1);
  return { context, page };
}

// The running animations on the elements these rows move (the pause icon's morph and other rows' motion are not theirs).
// AT-16 holds the whole-document count.
const running = (page) => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.target?.matches?.("[data-fx~=progress], [data-fx=scan-bar], .index, [data-fx~=ticks] path")).length);
const press = async (page) => { await page.focus(".pause"); await page.keyboard.press("Enter"); };
const pause = async (page) => { await press(page); await page.waitForFunction(() => document.documentElement.dataset.motion === "paused"); };
const play = async (page) => {
  await press(page);
  await page.waitForFunction(() => !document.documentElement.dataset.motion && Number(document.documentElement.dataset.tier) >= 1);
};
/** Scrolls so the bottom of the `n`th element matching `selector` sits at `at` (a fraction of the viewport height). */
const bottomAt = (page, selector, n, at) => page.evaluate(([s, n, at]) => {
  const r = document.querySelectorAll(s)[n].getBoundingClientRect();
  scrollTo({ top: scrollY + r.bottom - innerHeight * at, behavior: "instant" });
}, [selector, n, at]);
/** Slows the rows' running animations ten times, so a Pause or a media switch lands while they still run. */
const slow = (page) => page.evaluate(() => {
  for (const a of document.getAnimations()) if (a.playState === "running" && a.effect?.target?.matches?.("[data-fx=scan-bar], .index, [data-fx~=ticks] path")) a.playbackRate = 0.1;
});
/** Records every DOM change inside the rows' hooks after parsing ends, as the hydration tests' counter does (an init script). */
const QUIET = `window.__readingMutations = []; let armed = false;
const obs = new MutationObserver((ms) => { if (!armed) return; for (const m of ms) { const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
  if (el?.closest("[data-fx~=progress], [data-fx~=scan], [data-fx~=ticks]")) window.__readingMutations.push(m.type + ":" + el.tagName + (m.attributeName ? "@" + m.attributeName : "")); } });
obs.observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
document.addEventListener("readystatechange", () => { if (document.readyState === "interactive") { obs.takeRecords(); armed = true; } });`;
/** Counts every scan bar ever added to the page (an init script). */
const COUNT_BARS = `window.__bars = 0; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.dataset?.fx === "scan-bar") window.__bars++; }).observe(document, { childList: true, subtree: true });`;

// Each row: where it lives, how to trigger it, how to tell it is running (`act`, runs in the page) and how to tell it is in
// its still state (`rest`, runs in the page), and `poke`, which would restart it if it were still listening.
const rows = [
  {
    name: "reading progress line", rank: 7, path: "/",
    async hover(page) { await page.evaluate(() => scrollTo({ top: (document.documentElement.scrollHeight - innerHeight) * 0.4, behavior: "instant" })); },
    act: () => {
      const p = document.querySelector("[data-fx~=progress]");
      const m = /^matrix\(([^)]*)\)$/.exec(getComputedStyle(p).transform);
      const ratio = scrollY / (document.documentElement.scrollHeight - innerHeight);
      return getComputedStyle(p).display !== "none" && !!m && Number(m[1].split(",")[0]) > 0.05 && Math.abs(Number(m[1].split(",")[0]) - ratio) < 0.01;
    },
    // The still look has no progress line: hidden, and nothing written to it.
    rest: () => { const p = document.querySelector("[data-fx~=progress]"); return getComputedStyle(p).display === "none" && p.style.transform === ""; },
    async poke(page) { await page.evaluate(() => scrollTo({ top: scrollY + 300, behavior: "instant" })); },
  },
  {
    name: "heading scan line and index tick", rank: 5, path: "/",
    async hover(page) { await bottomAt(page, "[data-fx~=scan]", 0, 0.9); }, // the Work row, fully in view
    act: () => [...document.querySelectorAll("[data-fx=scan-bar]")].some((b) => b.getAnimations().some((a) => a.playState === "running"))
      && [...document.querySelectorAll(".index")].some((i) => i.getAnimations().some((a) => a.playState === "running")),
    // The final state: no bar, and every index number on its own value with no animation.
    rest: () => !document.querySelector("[data-fx=scan-bar]") && [...document.querySelectorAll(".index")].every((i) => i.getAnimations().length === 0 && i.style.counterReset === ""),
    async poke(page) { await bottomAt(page, "[data-fx~=scan]", 1, 0.9); }, // the Skills row
    // After Play: the Skills row was in view when tier 1 restarted, so it has not entered (D-066 item 3); the next row
    // enters from below the viewport. The module may start a little after the tier attribute is set, so the progress line
    // moving near the top (no row in view) shows it listens before the row is brought in.
    async enter(page) {
      await page.evaluate(() => scrollTo({ top: 50, behavior: "instant" }));
      await page.waitForFunction(() => document.querySelector("[data-fx~=progress]").style.transform !== "", undefined, { timeout: 3000 });
      await bottomAt(page, "[data-fx~=scan]", 2, 0.9);
    },
  },
  {
    name: "check ticks draw", rank: 5, path: "/",
    async hover(page) { await bottomAt(page, "[data-fx~=ticks]", 0, 0.8); }, // every row above the bottom 12%
    act: () => [...document.querySelectorAll("[data-fx~=ticks] path")].some((p) => p.getAnimations().some((a) => a.playState === "running")),
    // Drawn, with nothing left behind (svg-stroke-draw-waapi: cancel() leaves dasharray none and no animation).
    rest: () => [...document.querySelectorAll("[data-fx~=ticks] path")].every((p) => p.getAnimations().length === 0 && getComputedStyle(p).strokeDasharray === "none"),
    async poke(page) { await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" })); await sleep(100); await bottomAt(page, "[data-fx~=ticks]", 0, 0.8); },
    // The draw runs once per page view: after Play the drawn ticks stay drawn (the tick in the row's paused clause).
    again: true,
  },
];

for (const engine of Object.keys(ENGINES)) {
  describe(engine, () => {
    let browser;
    before(async () => { browser = await launch(engine); });
    after(async () => { await browser?.close(); });

    /** Runs `fn(page)` on a fresh page and always closes its context. */
    const withPage = async (path, options, fn) => {
      const { context, page } = await open(browser, path, options);
      try { await fn(page); } finally { await context.close(); }
    };

    for (const row of rows) {
      const on = row.rank - 1;

      test(`${row.name}: present at level ${on}`, () => withPage(row.path, { pin: on }, async (page) => {
        await row.hover(page);
        await page.waitForFunction(row.act);
      }));

      test(`${row.name}: rank ${row.rank}`, () => withPage(row.path, { pin: row.rank, init: COUNT_BARS }, async (page) => {
        assert.equal(await page.evaluate(row.rest), true, `${row.name} is not in its still state at level ${row.rank}`);
        await row.hover(page);
        await row.poke(page);
        await sleep(700);
        assert.equal(await page.evaluate(row.act), false, `${row.name} still runs at level ${row.rank}`);
        assert.equal(await page.evaluate(row.rest), true, `${row.name} left marks at level ${row.rank}`);
        assert.equal(await page.evaluate(() => window.__bars), 0, "no scan bar was ever added");
        assert.equal(await running(page), 0, `no animation of these rows runs at level ${row.rank}`);
      }));

      test(`${row.name}: paused`, () => withPage(row.path, { pin: on }, async (page) => {
        await row.hover(page);
        await page.waitForFunction(row.act);
        await slow(page);
        await pause(page);
        assert.equal(await page.evaluate(row.rest), true, `${row.name} is not undone at once by Pause`);
        assert.equal(await running(page), 0, "no animation runs after Pause");
        await row.poke(page);
        await sleep(400);
        assert.equal(await page.evaluate(row.rest), true, `${row.name} runs again while paused`);
        assert.equal(await running(page), 0, "no animation runs while paused and the page scrolls");
        await play(page);
        if (row.again) {
          await row.poke(page);
          await sleep(700);
          assert.equal(await page.evaluate(row.rest), true, `${row.name}: a drawn tick is hidden or drawn again after Play`);
          return;
        }
        await (row.enter ?? row.poke)(page);
        await page.waitForFunction(row.act);
      }));

      test(`${row.name}: reduced motion`, async () => {
        await withPage(row.path, { pin: on }, async (page) => {
          await row.hover(page);
          await page.waitForFunction(row.act);
          await slow(page);
          await page.emulateMedia({ reducedMotion: "reduce" });
          await page.waitForFunction(() => document.documentElement.dataset.tier === "0");
          assert.equal(await page.evaluate(row.rest), true, `${row.name} is not undone by a live reduced motion change`);
          assert.equal(await running(page), 0, "no animation runs after the switch to reduced motion");
          await row.poke(page);
          await sleep(400);
          assert.equal(await page.evaluate(row.rest), true, `${row.name} runs again under reduced motion`);
        });
        await withPage(row.path, { pin: on, reduced: true, init: COUNT_BARS }, async (page) => {
          await row.hover(page);
          await row.poke(page);
          await sleep(400);
          assert.equal(await page.evaluate(row.act), false, `${row.name} runs on a page loaded with reduced motion`);
          assert.equal(await page.evaluate(row.rest), true, `${row.name} left marks on a reduced motion page`);
          assert.equal(await page.evaluate(() => window.__bars), 0, "no scan bar was ever added");
        });
      });
    }

    // ---- row details ------------------------------------------------------------------------------------------------

    test("reading progress line: scaleX follows the scroll from 0 to 1", () => withPage("/", { pin: 0 }, async (page) => {
      const scale = () => page.evaluate(() => {
        const m = /^matrix\(([^)]*)\)$/.exec(getComputedStyle(document.querySelector("[data-fx~=progress]")).transform);
        return m ? Number(m[1].split(",")[0]) : null;
      });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      assert.equal(await scale(), 0, "at the top the line is empty");
      for (const at of [0.25, 0.5, 1]) {
        await page.evaluate((at) => scrollTo({ top: (document.documentElement.scrollHeight - innerHeight) * at, behavior: "instant" }), at);
        await page.waitForFunction((at) => {
          const m = /^matrix\(([^)]*)\)$/.exec(getComputedStyle(document.querySelector("[data-fx~=progress]")).transform);
          return !!m && Math.abs(Number(m[1].split(",")[0]) - at) < 0.01;
        }, at, { timeout: 3000 });
      }
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("[data-fx~=progress]")).getPropertyValue("transform-origin").startsWith("0px")), true, "it grows from the left");
    }));

    test("heading scan line: a 1.0 s ease-in-out sweep across the h2, once, when the row is fully in view", () => withPage("/", { pin: 0 }, async (page) => {
      await bottomAt(page, "[data-fx~=scan]", 0, 1.02); // the row's bottom 2% of the viewport below the edge: not fully in view
      await sleep(300);
      assert.equal(await page.evaluate(() => document.querySelectorAll("[data-fx=scan-bar]").length), 0, "no scan before the row is fully in view");
      await bottomAt(page, "[data-fx~=scan]", 0, 0.9);
      await page.waitForFunction(() => !!document.querySelector("[data-fx=scan-bar]"), undefined, { timeout: 3000 });
      const bar = await page.evaluate(() => {
        const b = document.querySelector("[data-fx=scan-bar]");
        const row = b.parentElement;
        const h2 = row.querySelector("h2").getBoundingClientRect();
        const r = b.getBoundingClientRect();
        const a = b.getAnimations()[0];
        const t = a.effect.getTiming();
        const kf = a.effect.getKeyframes();
        return {
          inRow: row.matches("[data-fx~=scan]"), hidden: b.getAttribute("aria-hidden"), text: b.textContent,
          w: r.width, h: r.height, h2h: h2.height, top: r.top - h2.top,
          duration: t.duration, easing: t.easing, opacities: kf.map((k) => Number(k.opacity)).filter((o) => !Number.isNaN(o)),
          props: [...new Set(kf.flatMap((k) => Object.keys(k)))].filter((k) => !["offset", "easing", "composite", "computedOffset"].includes(k)).sort(),
          end: Number(/translateX\((-?[\d.]+)px\)/.exec(kf.at(-1).transform)[1]), h2w: h2.width,
        };
      });
      assert.equal(bar.inRow, true);
      assert.equal(bar.hidden, "true");
      assert.equal(bar.text, "", "the bar carries no text");
      assert.ok(Math.abs(bar.w - 2) < 0.01, `width ${bar.w}`);
      assert.ok(Math.abs(bar.h - (bar.h2h + 16)) < 0.6 && Math.abs(bar.top + 8) < 0.6, `the bar spans the h2 with 8 px over each edge: ${JSON.stringify(bar)}`);
      assert.equal(bar.duration, 1000);
      assert.equal(bar.easing, "ease-in-out");
      assert.deepEqual(bar.props, ["opacity", "transform"], "transform and opacity only");
      assert.deepEqual(bar.opacities, [0, 1, 1, 0]);
      assert.ok(Math.abs(bar.end - (bar.h2w + 6)) < 0.6, `the sweep ends 6 px past the h2: ${bar.end} for ${bar.h2w}`);
      await page.waitForFunction(() => !document.querySelector("[data-fx=scan-bar]"), undefined, { timeout: 3000 });
      // Once per page view: away and back does not scan the row again.
      await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
      await sleep(200);
      await bottomAt(page, "[data-fx~=scan]", 0, 0.9);
      await sleep(400);
      assert.equal(await page.evaluate(() => document.querySelectorAll("[data-fx=scan-bar]").length), 0, "the row scans once");
    }));

    test("heading index tick: an in-place swap n -> 00 -> n in 0.5 s with the box width unchanged (D-066)", () => withPage("/", { pin: 0 }, async (page) => {
      // The field's canvas, also one inserted later, is hidden so that only the index draws inside the clip.
      await page.addStyleTag({ content: "canvas { visibility: hidden !important; }" });
      await bottomAt(page, "[data-fx~=scan]", 0, 0.9);
      await page.waitForFunction(() => document.querySelector(".index").getAnimations().length === 1, undefined, { timeout: 3000 });
      const box = await page.evaluate(() => {
        const idx = document.querySelector(".index");
        const tick = idx.getAnimations()[0];
        tick.pause();
        for (const b of document.querySelectorAll("[data-fx=scan-bar]")) {
          for (const a of b.getAnimations()) a.pause();
          b.style.visibility = "hidden";
        }
        window.__tick = tick;
        const r = idx.getBoundingClientRect();
        return { x: Math.floor(r.left) - 2, y: Math.floor(r.top) - 2, width: Math.ceil(r.width) + 4, height: Math.ceil(r.height) + 4, duration: tick.effect.getTiming().duration };
      });
      assert.equal(box.duration, 500);
      const clip = { x: box.x, y: box.y, width: box.width, height: box.height };
      const measure = () => page.evaluate(() => { const i = document.querySelector(".index"); return { w: i.getBoundingClientRect().width, h2: i.nextElementSibling.getBoundingClientRect().left }; });
      const at = async (ms) => {
        await page.evaluate((ms) => { window.__tick.currentTime = ms; }, ms);
        return { shot: await page.screenshot({ clip }), ...(await measure()) };
      };
      await at(0); // a warm-up screenshot (Firefox's first one can differ from later ones)
      const early = await at(100);
      const mid = await at(250);
      const late = await at(450);
      await page.evaluate(() => { window.__tick.play(); return window.__tick.finished.then(() => true); });
      assert.equal(await page.evaluate(() => document.querySelector(".index").getAnimations().length), 0, "the tick ends with no animation");
      const after = { shot: await page.screenshot({ clip }), ...(await measure()) };
      // The controls: the number the stylesheet draws, and 00 drawn by an inline counter-reset.
      await page.evaluate(() => { document.querySelector(".index").style.counterReset = "section 0"; });
      const zero = await page.screenshot({ clip });
      await page.evaluate(() => { document.querySelector(".index").style.removeProperty("counter-reset"); });
      const natural = await page.screenshot({ clip });
      assert.equal(zero.equals(natural), false, "the controls differ, so the comparison can tell 00 from the number");
      assert.equal(mid.shot.equals(zero), true, "00 is painted mid-swap");
      assert.equal(early.shot.equals(natural), true, "the number is painted before the swap");
      assert.equal(late.shot.equals(natural), true, "the number is back in the last third");
      assert.equal(after.shot.equals(natural), true, "the number is restored after the tick");
      for (const s of [early, mid, late, after]) {
        assert.equal(s.w, early.w, `the index box keeps its width (${s.w} against ${early.w})`);
        assert.equal(s.h2, early.h2, "the h2 does not move");
      }
    }));

    test("check ticks draw: hidden until the row enters above the bottom 12%, then a 0.55 s ease-in-out stroke draw", () => withPage("/", { pin: 0 }, async (page) => {
      const state = () => page.evaluate(() => [...document.querySelectorAll("[data-fx~=ticks] path")].map((p) => {
        const a = p.getAnimations()[0];
        return { offset: getComputedStyle(p).strokeDashoffset, dash: getComputedStyle(p).strokeDasharray, play: a?.playState ?? null, length: p.getTotalLength(), pathLength: p.getAttribute("pathLength") };
      }));
      // Out of view at start: armed, hidden by the animation's backwards fill (one dash and one gap of the whole stroke,
      // offset by the whole stroke), with no attribute written (the reference's getTotalLength() fallback).
      for (const s of await state()) {
        assert.equal(s.play, "paused", "a tick out of view at start is armed");
        assert.equal(s.pathLength, null, "no pathLength attribute is written");
        assert.ok(Math.abs(parseFloat(s.offset) - s.length) < 0.01 && Math.abs(parseFloat(s.dash) - s.length) < 0.01, `a tick out of view at start is hidden: ${JSON.stringify(s)}`);
      }
      // In view, but inside the bottom 12%: not entered yet.
      await bottomAt(page, "[data-fx~=ticks] > li", 0, 0.95);
      await sleep(300);
      assert.equal((await state())[0].play, "paused", "a row in the bottom 12% has not entered");
      await bottomAt(page, "[data-fx~=ticks] > li", 0, 0.85);
      await page.waitForFunction(() => document.querySelector("[data-fx~=ticks] path").getAnimations()[0]?.playState === "running", undefined, { timeout: 3000 });
      const timing = await page.evaluate(() => {
        const a = document.querySelector("[data-fx~=ticks] path").getAnimations()[0];
        const t = a.effect.getTiming();
        a.pause();
        a.currentTime = 137.5; // not the midpoint, so ease-in-out and linear differ (svg-stroke-draw-waapi)
        const quarter = getComputedStyle(a.effect.target).strokeDashoffset;
        a.play();
        return { duration: t.duration, easing: t.easing, quarter, length: a.effect.target.getTotalLength() };
      });
      assert.equal(timing.duration, 550);
      assert.equal(timing.easing, "ease-in-out");
      // ease-in-out at a quarter of 550 ms leaves 0.870838 of the stroke hidden.
      assert.ok(Math.abs(parseFloat(timing.quarter) - 0.870838 * timing.length) < 0.01, `offset ${timing.quarter} at 137.5 ms of ${timing.length}`);
      await page.waitForFunction(() => { const p = document.querySelector("[data-fx~=ticks] path"); return p.getAnimations().length === 0 && getComputedStyle(p).strokeDasharray === "none"; }, undefined, { timeout: 3000 });
      // The rows still below the line stay hidden.
      assert.equal((await state()).at(-1).play, "paused", "the last row has not entered");
      await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
      await bottomAt(page, "[data-fx~=ticks]", 0, 0.8);
      await page.waitForFunction(rows[2].rest, undefined, { timeout: 3000 });
    }));

    test("check ticks draw: rows already in view when tier 1 starts stay drawn, with no animation (D-066)", () => withPage("/", { pin: 0, paused: true }, async (page) => {
      // The page loads paused, so tier 1 starts at Play, with the list scrolled into view first.
      await page.evaluate(() => document.querySelector("[data-fx~=ticks]").scrollIntoView({ block: "center", behavior: "instant" }));
      await page.evaluate(() => document.querySelector(".pause").focus({ preventScroll: true }));
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => !document.documentElement.dataset.motion && Number(document.documentElement.dataset.tier) >= 1);
      await sleep(300);
      const inView = await page.evaluate(() => [...document.querySelectorAll("[data-fx~=ticks] > li")].every((li) => li.getBoundingClientRect().bottom <= innerHeight));
      assert.equal(inView, true, "the viewport shows every row at load");
      const ticks = () => page.evaluate(() => JSON.stringify([...document.querySelectorAll("[data-fx~=ticks] path")].map((p) => [p.getAnimations().map((a) => a.playState).join(), getComputedStyle(p).strokeDasharray])));
      assert.equal(await page.evaluate(rows[2].rest), true, `a row in view at start is drawn and never hidden: ${await ticks()}`);
      // Scrolling away and back does not draw them either: they have not entered.
      await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
      await sleep(100);
      await bottomAt(page, "[data-fx~=ticks]", 0, 0.8);
      await sleep(300);
      assert.equal(await page.evaluate(rows[2].rest), true, `a row in view at start never draws: ${await ticks()}`);
    }));

    test("heading scan line: a row partly in view when tier 1 starts scans once it is fully in view", () => withPage("/", { pin: 0, paused: true }, async (page) => {
      // The page loads paused, so tier 1 starts at Play, with the Skills row's top showing at the bottom of the viewport.
      await page.evaluate(() => {
        const r = document.querySelectorAll("[data-fx~=scan]")[1].getBoundingClientRect();
        scrollTo({ top: scrollY + r.top - innerHeight + 10, behavior: "instant" });
      });
      await page.evaluate(() => document.querySelector(".pause").focus({ preventScroll: true }));
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => !document.documentElement.dataset.motion && Number(document.documentElement.dataset.tier) >= 1);
      const r = await page.evaluate(() => { const b = document.querySelectorAll("[data-fx~=scan]")[1].getBoundingClientRect(); return { top: b.top, bottom: b.bottom, vh: innerHeight }; });
      assert.ok(r.top < r.vh && r.bottom > r.vh, `the row is partly in view at Play: ${JSON.stringify(r)}`);
      await bottomAt(page, "[data-fx~=scan]", 1, 0.9);
      await page.waitForFunction(() => document.querySelector("[data-fx=scan-bar]")?.parentElement === document.querySelectorAll("[data-fx~=scan]")[1], undefined, { timeout: 3000 });
    }));

    // ---- a quiet start: nothing written to the document until the visitor scrolls ----------------------------------------

    // The hydration tests (hydration.test.mjs, report.test.mjs) allow no DOM change in the 300 ms after hydration, and
    // tier 1 starts these rows inside that window. Their viewport (1280 x 720) shows the report's first h2 row at load,
    // which has not entered (D-066 item 3), so it does not scan.
    for (const path of ["/", "/projects/certway/", "/report/"]) {
      test(`a quiet start on ${path}: no change to the rows' elements, no scan bar and no animation before a scroll`, () => withPage(path, { pin: 0, height: 720, init: QUIET }, async (page) => {
        await sleep(500);
        const seen = await page.evaluate(() => ({
          mutations: window.__readingMutations,
          animations: document.getAnimations().filter((a) => a.playState === "running" && a.effect?.target?.matches?.("[data-fx~=progress], [data-fx=scan-bar], .index, [data-fx~=ticks] path")).length,
          inView: [...document.querySelectorAll("[data-fx~=scan]")].some((r) => r.getBoundingClientRect().bottom <= innerHeight),
        }));
        assert.deepEqual(seen.mutations, [], `${path}: the reading rows changed the document at start`);
        assert.equal(seen.animations, 0, `${path}: a reading row runs at start`);
        if (path === "/report/") assert.equal(seen.inView, true, "the report's first h2 row is in view at load");
      }));
    }

    // ---- a live step: the rank rules apply while the page runs (A-3, DV-01.1), not just at load -------------------------

    test("a live step to rank 5 draws the ticks and ends the scan, and rank 7 hides the progress line", async (t) => {
      const probe = await browser.newPage();
      const gl = await probe.evaluate(() => ({ gl: !!document.createElement("canvas").getContext("webgl2"), offscreen: typeof OffscreenCanvas !== "undefined" && new OffscreenCanvas(1, 1).getContext("webgl2") !== null }));
      await probe.close();
      // A live step needs tier 3, which needs WebGL2 (the same skips as test/browser.test.mjs).
      if (engine === "firefox" && !gl.gl) return t.skip("no WebGL2 context: firefox");
      if (engine === "webkit" && !gl.offscreen) return t.skip("no OffscreenCanvas WebGL2: webkit");
      const site = await tier3Site(browser);
      const { context, page } = await open(browser, "/", { pin: "trace:20fps", base: site.base, init: site.init });
      try {
        await page.waitForFunction(() => document.documentElement.dataset.field === "on", undefined, { timeout: 20000 });
        const level = () => page.evaluate(() => { try { return JSON.parse(sessionStorage.getItem("motion-level")).level; } catch { return 0; } });
        const reach = (n) => page.waitForFunction((n) => { try { return JSON.parse(sessionStorage.getItem("motion-level")).level >= n; } catch { return false; } }, n, { timeout: 40000 });
        // Each row is seen running (or armed) first, then the level is read: it only rises, so a level still below the rank
        // means the row ran at a level that allows it.
        const armed = () => page.evaluate(() => [...document.querySelectorAll("[data-fx~=ticks] path")].every((p) => p.getAnimations()[0]?.playState === "paused"));
        assert.equal(await armed(), true, "the ticks are hidden before they enter");
        await rows[1].hover(page);
        await page.waitForFunction(rows[1].act, undefined, { timeout: 3000 });
        await slow(page);
        await page.waitForFunction(rows[0].act, undefined, { timeout: 3000 });
        assert.ok(await level() < 5, "the page ran too slowly: the scan was seen late");
        await reach(5);
        await page.waitForFunction(rows[1].rest, undefined, { timeout: 3000 });
        await page.waitForFunction(rows[2].rest, undefined, { timeout: 3000 }); // drawn without entering
        await page.waitForFunction(rows[0].act, undefined, { timeout: 3000 }); // the line stays until rank 7
        await reach(7);
        await page.waitForFunction(() => getComputedStyle(document.querySelector("[data-fx~=progress]")).display === "none", undefined, { timeout: 3000 });
      } finally { await context.close(); }
    });

    // ---- the A-1 (e) layout check while each h2 row scans (D-053 item 4) ----------------------------------------------

    for (const path of ["/", "/projects/certway/", "/report/"]) {
      // A viewport 400 px high holds no h2 row at load on these pages, so each row's scan starts while the test scrolls.
      test(`layout check: each h2 row of ${path} during its scan, with the progress line moving`, () => withPage(path, { pin: 0, height: 400 }, async (page) => {
        const count = await page.evaluate(() => document.querySelectorAll("[data-fx~=scan]").length);
        assert.ok(count > 0, "the page has scan rows");
        const scale = () => page.evaluate(() => getComputedStyle(document.querySelector("[data-fx~=progress]")).transform);
        for (let n = 0; n < count; n++) {
          const sweep = (n) => page.evaluate((n) => {
            const row = document.querySelectorAll("[data-fx~=scan]")[n];
            const a = row.querySelector(":scope > [data-fx=scan-bar]")?.getAnimations()[0];
            return a && a.playState === "running" ? a.currentTime : null;
          }, n);
          const before = await scale();
          // A row already scanning (it was in view when tier 1 started) is scrolled a little, staying fully in view; any
          // other row is scrolled until it is fully in view near the bottom, so the rows after it are not.
          if (await sweep(n) !== null) await page.evaluate(() => scrollTo({ top: scrollY + 40, behavior: "instant" }));
          else await bottomAt(page, "[data-fx~=scan]", n, 0.95);
          await page.waitForFunction((n) => !!document.querySelectorAll("[data-fx~=scan]")[n].querySelector(":scope > [data-fx=scan-bar]"), n, { timeout: 3000 });
          await page.waitForFunction((before) => getComputedStyle(document.querySelector("[data-fx~=progress]")).transform !== before, before, { timeout: 3000 });
          const from = await sweep(n);
          const out = await assertLayout(page, `${engine} ${path} row ${n} during its scan`);
          const to = await sweep(n);
          assert.ok(from !== null && to !== null && to >= from, `the check ran during row ${n}'s scan (${from} ms to ${to} ms)`);
          assert.ok(out.zones > 0, "the page has text zones, so the check is not vacuous");
          assert.notEqual(await scale(), "matrix(0, 0, 0, 1, 0, 0)", "the progress line is drawn");
        }
      }));
    }
  });
}

describe("wiring (source)", () => {
  test("the reading module starts its rows from the data-fx hooks progress, scan and ticks", () => {
    const src = readFileSync(`${root}/src/motion/effects/reading.ts`, "utf8");
    assert.match(src, /export function start\(root: HTMLElement, signal: AbortSignal\): Promise<void>/);
    for (const hook of ["progress", "scan", "ticks"]) assert.match(src, new RegExp(`\\[data-fx~=${hook}\\]`), `${hook} is started from its data-fx hook`);
  });
});

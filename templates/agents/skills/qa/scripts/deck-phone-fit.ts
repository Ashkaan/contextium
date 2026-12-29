#!/usr/bin/env -S node --experimental-strip-types
// deck-phone-fit.ts — does a slide deck read on a phone, and does it look the
// same as before everywhere else?
//
// The one measuring program for the rule every slide deck is held to
// (`.agents/skills/qa/references/review-rubric.md` § Presentation decks), and the
// walk `/qa` step-3.8-deck takes through each deck it finds. Every subcommand
// walks the deck the way a reader does: it loads the URL, then presses the
// deck's own forward key (ArrowRight) from slide 1, and is told how many slides
// to expect, so a deck that stalls, repeats a slide or shows none fails rather
// than passing; so does a deck whose slide count is not `--slides`, and a page
// whose web font failed to load (a capture or a measure of the fallback face is
// not the deck). The shown slide is the one `--slide` element that is visible at
// full opacity; its number is read from the `--number` element inside it (or,
// when the deck keeps its counter outside the slide, the visible one on the page).
//
//   fit      per slide and shape, once its finite animations and transitions
//            have ended and none has started for half a second (up to 15 s
//            past --settle): (a) every visible text, outside
//            `aria-hidden` subtrees, is at least the floor (14 px, or
//            `--floor <px>`: 18 for a presentation size); (b) every text box can
//            sit wholly inside the slide's unobscured view (its scroll box minus
//            the slide number's box) at some scroll position, none runs past the
//            slide's left or right edge, none is cut by an inner
//            `overflow: hidden` box — except inside an `--exempt-moving` frame
//            while an animation in it is running — and none runs out of the
//            box drawn around it (an ancestor with a background, judged on
//            every side, or a border, judged on the sides it draws), as a chip
//            too narrow for its label does without clipping; with
//            `--content-edge`, none runs past the slide's content box (its box
//            inset by its own padding), as a heading spilling into the
//            projector slide's margin does; (c) the slide number is on
//            screen at the top scroll and, at the top and the bottom scroll,
//            either sits on an opaque background or has no text under it;
//            (d) the slide arrives scrolled to its top; with `--contrast`,
//            (e) every such text meets 4.5:1 against what it is painted on, or
//            3:1 when drawn at least 24 px or 18.66 px at weight 700 (the QA
//            rubric's Body text contrast and Large text rows, WCAG 2.2 SC
//            1.4.3): its colour, every ancestor's opacity and background
//            colour and gradient composited onto the white canvas, the worst
//            gradient stop kept; a glyph filled by its own gradient
//            (`background-clip: text`, transparent fill) is measured in each
//            stop against the ground beneath it; a ground drawn by an image
//            is reported `contrast unmeasured`, a failure. `--number none`
//            skips (c) and the number check, for a shape where the deck hides
//            its counter by design.
//   capture  one PNG per slide per shape, every animation frozen at a fixed
//            point first (finite ones finished, endless ones paused at time 0,
//            SVG timelines at 0), each shot retaken until two in a row are
//            identical (a slide that never holds still fails), so two
//            captures of one build are identical.
//   words    per slide and shape, the visible words in document order: text
//            outside `aria-hidden` subtrees and anything not drawn, with
//            `::before`/`::after` content strings, whitespace collapsed, as
//            `<WxH> slide <n>: <words>`; two builds' outputs diff to the
//            wording change between them.
//   compare  two capture folders, exact pixels (`compare -metric AE`, no fuzz);
//            any image in one folder only, or no images at all, is a failure.
//   decks    which pages of a `/qa` capture are decks: reads the
//            `manifest.json` `screenshot.ts` wrote (each still row's
//            `slides`, the `.slide` count when it was shot) and prints
//            `PW=<playwright dir>`, then one `DECK=<url> SLIDES=<n>
//            SLUG=<qaShotSlug(route)>` line per route with 2 or more slides
//            (the largest count across its rows). It loads no page.
//
// Usage:
//   node --experimental-strip-types .agents/skills/qa/scripts/deck-phone-fit.ts \
//     fit <playwright dir> <url> --slides <N> --number <selector> \
//       [--exempt-moving <selector>] [--reduced-motion] [--floor 14] [--content-edge]
//       [--contrast] [--slide .slide] [--settle 2000] [<sign-in>] <WxH>...
//     (`--number none`: the deck shows no counter at these shapes;
//      `--number auto`: the first of `#counter` and `.slide footer` on the
//      deck as each shape loads it, printed as `number: <selector> at <WxH>`,
//      exit 2 when neither is)
//   … words <playwright dir> <url> --slides <N> [--slide .slide] [--settle 2000] [<sign-in>] <WxH>...
//   … capture <playwright dir> <url> --slides <N> [--prefix <text>] <outdir> [--slide .slide]
//       [--settle 2000] [<sign-in>] <WxH>...
//     (each shot is `<prefix><WxH>-<NNN>.png`, the slide number padded to three digits;
//      the prefix holds no / or \ and no ..)
//   A phone shape (short side at most 480, long side at most 950: 390x844,
//   844x390) is walked with a touchscreen browser, as /qa shoots a phone width;
//   every other shape with a mouse.
//   … compare <old dir> <new dir> <diff dir>
//   … decks <manifest.json> --base <url> [--app <dir>]
//
// <sign-in> is `screenshot.ts`'s: `--auth-op-item <id> [--auth-id-field F]
// [--auth-secret-field F] [--auth-act-as <email>]` (a Cloudflare Access
// service token from 1Password) or `--auth-jwt-file <path>` (the local token
// `serve.ts` mints). The headers go only to the deck's own origin
// (`qaSignAccess`), never to a font or script host it loads from. A live
// deck sits behind Access, and without them the walk loads the login page,
// which fails on its slide count.
//
// `<playwright dir>` is any directory `playwright` resolves from (a project
// holding it in node_modules, or that node_modules itself).
//
// A deck whose files were cut off by a change to this machine's network is
// walked again at that shape from its first slide, up to three times, and
// nothing of the discarded walk is kept (packages/network-cut). Cut on every
// try, the shape is one failure, `<WxH>: this machine's network changed …`.
//
// Prints `<WxH> slide <n>: <what>` per failure, then a summary line:
// `<N> slides, <S> shapes, <F> failures` (fit), `<N> slides, <S> shapes, <I>
// images` (capture), `<N> slides, <S> shapes` after the word lines (words),
// `<P> pairs, <D> differing` (compare). A contrast failure reads
// `<WxH> slide <n>: text "<…>" is <r>:1, under <bar>:1`.
//
// Exit: 0 clean · 1 a failure · 2 usage, an unreadable manifest, a sign-in
//       that did not resolve, or `--number auto` finding neither counter

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  type QaSignablePage,
  QA_TOUCH_MAX_WIDTH,
  qaAccessHeaders,
  qaBrowsers,
  qaPlaywrightNodeModules,
  qaReadJwtFile,
  qaResolveCfAccess,
  qaRouteUrl,
  qaShotSlug,
  qaSignAccess,
} from "./lib.ts";
import {
  type CutWatch,
  cutOnEveryTry,
  retakeWhenCut,
  retakingAfterCut,
} from "../../../packages/network-cut/network-cut.ts";

const DEFAULT_FLOOR_PX = 14;
const STILL_TRIES = 6;
/** The longest fit waits, past --settle, for a slide's finite animations to end. */
const SETTLE_CAP_MS = 15_000;
/** How long a slide must start no new animation before fit measures it. */
const QUIET_MS = 500;
const USAGE =
  "usage: deck-phone-fit.ts fit <playwright dir> <url> --slides <N> --number <selector> [--exempt-moving <selector>] [--reduced-motion] [--floor <px>] [--content-edge] [--contrast] <WxH>...\n" +
  "       deck-phone-fit.ts words <playwright dir> <url> --slides <N> <WxH>...\n" +
  "       deck-phone-fit.ts capture <playwright dir> <url> --slides <N> [--prefix <text>] <outdir> <WxH>...\n" +
  "       deck-phone-fit.ts compare <old dir> <new dir> <diff dir>\n" +
  "       deck-phone-fit.ts decks <manifest.json> --base <url> [--app <dir>]\n" +
  "  fit, words and capture also take the sign-in flags --auth-op-item <id> [--auth-id-field F]\n" +
  "  [--auth-secret-field F] [--auth-act-as <email>] or --auth-jwt-file <path>";

function usage(why: string): never {
  console.error(`deck-phone-fit: ${why}\n${USAGE}`);
  process.exit(2);
}

/** A stop that is the caller's to fix (exit 2), raised from inside the walk. */
class CallerError extends Error {}

/** `--number auto`: the counters the live decks use, in the order tried. */
const AUTO_COUNTERS = ["#counter", ".slide footer"];

interface Shape {
  label: string;
  width: number;
  height: number;
}

/**
 * A phone, upright or sideways: its short side at most QA_TOUCH_MAX_WIDTH and
 * its long side at most 950, the deck phone layer's sideways bound
 * (review-rubric.md § Presentation decks). 390×844 and 844×390 are phones;
 * 820×1180 (a tablet beside the rail, a mouse in /qa too) and 1650×405 (a
 * short desktop window) are not.
 */
function isPhoneShape(s: Shape): boolean {
  return Math.min(s.width, s.height) <= QA_TOUCH_MAX_WIDTH && Math.max(s.width, s.height) <= 950;
}

function shapeOf(s: string): Shape {
  const m = /^(\d+)x(\d+)$/.exec(s);
  if (!m) usage(`not a WxH shape: ${s}`);
  return { label: s, width: Number(m[1]), height: Number(m[2]) };
}

interface WalkOptions {
  pwDir: string;
  url: string;
  slides: number;
  slideSel: string;
  numberSel: string | undefined;
  settleMs: number;
  /** Access headers for the deck's own origin (qaAccessHeaders), or none. */
  access: Record<string, string> | undefined;
  reducedMotion: boolean;
  shapes: Shape[];
}

// Minimal structural types for the Playwright surface this program uses, so
// it type-checks without Playwright installed beside it.
interface Page extends QaSignablePage {
  on(event: "requestfailed", f: (r: { failure(): { errorText: string } | null }) => void): unknown;
  goto(url: string, o?: { waitUntil?: string }): Promise<unknown>;
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  waitForTimeout(ms: number): Promise<void>;
  keyboard: { press(key: string): Promise<void> };
  screenshot(o?: { path?: string }): Promise<Buffer>;
}

/** What one slide gave: its failures, and for `words` and `capture` its line or its shot. */
interface AtSlide<T> {
  failures?: string[];
  made?: T;
}

/** One walk of one shape's deck, thrown away whole when a network change cut it. */
interface Walked<T> {
  failures: string[];
  made: T[];
  /** The counter `--number auto` found on this shape's page. */
  counter?: string;
}

/**
 * Walk every shape's deck slide by slide, calling `atSlide` once the slide has
 * settled, with the slide-number selector in force at that shape. Returns the
 * failures the walk itself found (stall, repeat, no slide, wrong or missing
 * number) plus whatever `atSlide` returns. `keep` gets what a shape's slides
 * gave once its walk is the kept one, so a walk done again leaves nothing twice.
 */
async function walk<T>(
  o: WalkOptions,
  atSlide: (page: Page, shape: Shape, n: number, numberSel: string | undefined) => Promise<AtSlide<T>>,
  keep: (made: T[]) => void = () => {},
): Promise<string[]> {
  const { chromium } = createRequire(`${o.pwDir.replace(/\/$/, "")}/`)("playwright");
  // Paint every frame completely, on the CPU, before it is shown: without
  // these two captures of one build differ by a few anti-aliased pixels
  // (2-22 images of one deck, different ones each run). Text keeps its
  // LCD smoothing, which is how this Chromium draws it for a reader, and the
  // capture that turned it off hid a real change at the slide counter.
  const paint = [
    "--disable-gpu",
    "--run-all-compositor-stages-before-draw",
    "--disable-checker-imaging",
    "--disable-partial-raster",
    "--disable-threaded-animation",
    "--disable-threaded-scrolling",
    "--force-color-profile=srgb",
  ];
  // A phone shape is walked with a touchscreen browser, as screenshot.ts shoots
  // a phone width: a deck that styles its controls under (pointer: coarse)
  // shows the phone's controls there and the mouse's on a desktop window.
  // qaBrowsers keys its two browsers by width alone, so it gets the shape's
  // verdict as a width on the right side of QA_TOUCH_MAX_WIDTH.
  const browsers = qaBrowsers((extra: string[]) => chromium.launch({ args: [...paint, ...extra] }));
  const failures: string[] = [];
  // --number auto is resolved on every shape's own page: a deck may count in
  // #counter on a touchscreen and in a slide footer with a mouse.
  const auto = o.numberSel === "auto";
  const walkShape = async (shape: Shape, watch: CutWatch): Promise<Walked<T>> => {
    const walked: Walked<T> = { failures: [], made: [] };
    let numberSel = o.numberSel;
    const touch = isPhoneShape(shape);
    const browser = await browsers.forWidth(touch ? QA_TOUCH_MAX_WIDTH : QA_TOUCH_MAX_WIDTH + 1);
    const ctx = await browser.newContext({
      viewport: { width: shape.width, height: shape.height },
      deviceScaleFactor: 1,
      hasTouch: touch,
      reducedMotion: o.reducedMotion ? "reduce" : "no-preference",
    });
    try {
      const page: Page = await ctx.newPage();
      watch.page(page);
      await qaSignAccess(page, o.url, o.access);
      await page.goto(o.url, { waitUntil: "load" });
      await page.evaluate(() => document.fonts.ready.then(() => undefined), undefined);
      if (auto) {
        // A page with no slide at all (a login page in front of the deck) is
        // left to the walk, which names the slide count; asking for a counter
        // selector there would send the caller to the wrong fix.
        const found = await page.evaluate(
          ({ sels, slideSel }) =>
            document.querySelector(slideSel) === null
              ? "no-slides"
              : (sels.find((sel) => document.querySelector(sel) !== null) ?? null),
          { sels: AUTO_COUNTERS, slideSel: o.slideSel },
        );
        if (found === "no-slides") {
          // nothing to resolve; the walk below fails on the slide count
          numberSel = undefined;
        } else if (found === null) {
          throw new CallerError(`fit needs --number <selector>: neither ${AUTO_COUNTERS.join(" nor ")} is on ${o.url}`);
        } else {
          numberSel = found;
          walked.counter = found;
        }
      }
      const seen: number[] = [];
      for (let n = 1; n <= o.slides; n++) {
        if (n > 1) await page.keyboard.press("ArrowRight");
        await page.waitForTimeout(o.settleMs);
        // A slide whose text fades in for longer than the settle was measured
        // mid-fade: on a deck with slow animations the default settle read dozens
        // of lines at about 1.3:1 where a 6 s settle read none. Such a deck
        // starts each line's fade on its own
        // timer, 300 ms after the last, so a line not yet started has nothing
        // to wait on. So the measure waits, up to SETTLE_CAP_MS, until every
        // finite animation and transition has ended and none has started for
        // QUIET_MS; an endless one (a marquee) is left running for
        // --exempt-moving.
        await page.evaluate(
          async ({ cap, quiet }) => {
            const until = Date.now() + cap;
            const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
            const running = () =>
              document.getAnimations().filter((a) => {
                const end = a.effect?.getComputedTiming().endTime;
                return a.playState === "running" && typeof end === "number" && Number.isFinite(end);
              });
            while (Date.now() < until) {
              const now = running();
              if (now.length > 0) {
                await Promise.race([
                  Promise.all(
                    now.map((a) =>
                      a.finished.then(
                        () => undefined,
                        () => undefined,
                      ),
                    ),
                  ),
                  sleep(until - Date.now()),
                ]);
                continue;
              }
              await sleep(Math.min(quiet, until - Date.now()));
              if (running().length === 0) return;
            }
          },
          { cap: SETTLE_CAP_MS, quiet: QUIET_MS },
        );
        const shown = await page.evaluate(
          ({ slideSel, numberSel }) => {
            const all = [...document.querySelectorAll<HTMLElement>(slideSel)];
            for (const s of all) s.removeAttribute("data-dpf-current");
            // The opacity an element is drawn at: its own times that of everything around it.
            const opacityOf = (el: Element) => {
              let o = 1;
              for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
              return o;
            };
            // checkVisibility, for a slide hidden by the element around it.
            const on = all.filter((s) => s.checkVisibility({ visibilityProperty: true }) && opacityOf(s) > 0.99);
            if (on.length !== 1)
              return { index: -1, count: on.length, total: all.length, number: null as string | null };
            on[0].setAttribute("data-dpf-current", "");
            let num: Element | null = null;
            if (numberSel) {
              num =
                on[0].querySelector(numberSel) ??
                [...document.querySelectorAll(numberSel)].find((e) =>
                  e.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
                ) ??
                null;
            }
            // Read from the text that shows, as fit measures it. A counter with none is
            // read whole: fit reports it as not visible.
            let digits = "";
            if (num) {
              const tw = document.createTreeWalker(num, NodeFilter.SHOW_TEXT);
              for (let t = tw.nextNode(); t; t = tw.nextNode()) {
                const el = t.parentElement;
                // The text's own boxes, as fit reads them: a display:contents parent has none.
                const range = document.createRange();
                range.selectNodeContents(t);
                const drawn = [...range.getClientRects()].some((r) => r.width > 0 && r.height > 0);
                if (el && drawn && getComputedStyle(el).visibility === "visible" && opacityOf(el) >= 0.05)
                  digits += t.nodeValue;
              }
              if (!/\S/.test(digits)) digits = num.textContent ?? "";
            }
            return {
              index: all.indexOf(on[0]),
              count: 1,
              total: all.length,
              number: num ? digits : null,
            };
          },
          { slideSel: o.slideSel, numberSel },
        );
        const at = `${shape.label} slide ${n}`;
        if (shown.total > 0 && shown.total !== o.slides) {
          walked.failures.push(`${at}: the deck has ${shown.total} slides, not the ${o.slides} --slides names`);
          break;
        }
        const broken = await page.evaluate(
          () =>
            document.fonts.ready.then(() =>
              [...document.fonts].filter((f) => f.status === "error").map((f) => `${f.family} ${f.weight} ${f.style}`),
            ),
          undefined,
        );
        if (broken.length) {
          walked.failures.push(`${at}: a web font failed to load (${broken.join(", ")})`);
          break;
        }
        if (shown.index < 0) {
          walked.failures.push(
            `${at}: ${
              shown.total === 0
                ? `no slide is shown (the page has 0 ${o.slideSel} elements, not the ${o.slides} --slides names)`
                : shown.count === 0
                  ? "no slide is shown"
                  : `${shown.count} slides are shown at once`
            }`,
          );
          break;
        }
        if (shown.index === seen.at(-1)) {
          walked.failures.push(
            `${at}: the forward key did not change the slide (a stall, a repeat, or fewer than ${o.slides} slides)`,
          );
          break;
        }
        if (seen.includes(shown.index)) {
          walked.failures.push(`${at}: the forward key went back to slide ${seen.indexOf(shown.index) + 1}`);
          break;
        }
        seen.push(shown.index);
        if (numberSel) {
          if (shown.number === null) walked.failures.push(`${at}: no slide number element (${numberSel})`);
          else {
            const read = /\d+/.exec(shown.number);
            if (!read || Number(read[0]) !== n)
              walked.failures.push(`${at}: the slide number reads "${shown.number.trim()}", not ${n}`);
          }
        }
        const slide = await atSlide(page, shape, n, numberSel);
        for (const f of slide.failures ?? []) walked.failures.push(`${at}: ${f}`);
        if (slide.made !== undefined) walked.made.push(slide.made);
      }
      return walked;
    } finally {
      await ctx.close();
    }
  };
  try {
    for (const shape of o.shapes) {
      const r = await retakeWhenCut((watch) => walkShape(shape, watch), {
        onRetake: (cut, waitMs) => console.error(`deck-phone-fit: ${shape.label} — ${retakingAfterCut(cut, waitMs)}`),
      });
      if (!r.whole) {
        failures.push(`${shape.label}: ${cutOnEveryTry(r)}, so the deck was not checked`);
        continue;
      }
      if (r.value.counter) console.log(`number: ${r.value.counter} at ${shape.label}`);
      failures.push(...r.value.failures);
      keep(r.value.made);
    }
  } finally {
    await browsers.close();
  }
  return failures;
}

/**
 * The in-page measurement of one shown slide (marked `data-dpf-current`):
 * checks (a)–(d) of the header. Runs in the browser, so it is self-contained.
 */
function measureSlide({
  numberSel,
  exemptSel,
  floor,
  contentEdge,
  contrast,
}: {
  numberSel: string;
  exemptSel: string;
  floor: number;
  contentEdge: boolean;
  contrast: boolean;
}): string[] {
  const out: string[] = [];
  const slide = document.querySelector<HTMLElement>("[data-dpf-current]");
  if (!slide) return ["no shown slide to measure"];
  const tol = 1;
  type R = { top: number; bottom: number; left: number; right: number };
  const rectOf = (r: DOMRect | R): R => ({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
  const meet = (a: R, b: R): R => ({
    top: Math.max(a.top, b.top),
    bottom: Math.min(a.bottom, b.bottom),
    left: Math.max(a.left, b.left),
    right: Math.min(a.right, b.right),
  });
  const overlaps = (a: R, b: R) =>
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > tol &&
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > tol;
  const win: R = { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
  const snip = (t: string) => {
    const s = t.replace(/\s+/g, " ").trim();
    return s.length > 40 ? `${s.slice(0, 39)}…` : s;
  };
  const scrolls = (el: Element) => /(auto|scroll)/.test(getComputedStyle(el).overflowY);
  // A scroller's frame as drawn on screen, and `k`, the drawn px of one of its own: clientTop, clientHeight and
  // scrollTop are its own px, which a transform on it or around it scales.
  const frameOf = (el: Element): R & { k: number } => {
    const r = el.getBoundingClientRect();
    const k = (el instanceof HTMLElement && el.offsetHeight > 0 ? r.height / el.offsetHeight : 1) || 1;
    const top = r.top + el.clientTop * k;
    return { top, bottom: top + el.clientHeight * k, left: r.left, right: r.right, k };
  };
  // A computed colour arrives as rgb(), oklch(), color(): a 1px canvas reads
  // the alpha of any of them.
  const cv = document.createElement("canvas");
  cv.width = cv.height = 1;
  const g = cv.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  const alpha = (color: string) => {
    g.clearRect(0, 0, 1, 1);
    g.fillStyle = "rgba(0, 0, 0, 0)";
    g.fillStyle = color;
    g.fillRect(0, 0, 1, 1);
    return g.getImageData(0, 0, 1, 1).data[3] / 255;
  };
  const faded = (el: Element) => {
    for (let e: Element | null = el; e; e = e.parentElement) if (Number(getComputedStyle(e).opacity) < 1) return true;
    return false;
  };
  const clips = (v: string) => v === "hidden" || v === "clip";

  // The slide's scroll container: the slide itself when it scrolls, else the
  // nearest ancestor that does, else the page.
  let sc: Element = document.scrollingElement ?? document.documentElement;
  for (let e: Element | null = slide; e; e = e.parentElement) {
    if (scrolls(e)) {
      sc = e;
      break;
    }
  }
  const page = sc === document.scrollingElement || sc === document.documentElement;
  const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
  // (d) arrives at its top
  if (sc.scrollTop > 0.5) out.push(`shown scrolled to ${Math.round(sc.scrollTop)}px, not its top`);
  sc.scrollTop = 0;

  const number: HTMLElement | null =
    (numberSel &&
      (slide.querySelector<HTMLElement>(numberSel) ??
        [...document.querySelectorAll<HTMLElement>(numberSel)].find((e) =>
          e.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
        ))) ||
    null;

  // What is drawn, the one rule this program reads by (slideWords keeps a
  // twin, since each runs in the page on its own): an element is shown when
  // nothing from it up has display:none or near-zero opacity; its text is
  // drawn when it is also visible; a ::before/::after by its own display,
  // visibility and opacity (visibility inherits, and a child or a
  // pseudo-element may set it back to visible inside a hidden host).
  const shown = (el: Element) => {
    for (let e: Element | null = el; e && e !== document.documentElement; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === "none" || Number(cs.opacity) < 0.05) return false;
    }
    return true;
  };
  const opacityOk = (el: Element) => shown(el) && getComputedStyle(el).visibility === "visible";
  const moving = (frame: Element) => frame.getAnimations({ subtree: true }).some((a) => a.playState === "running");

  interface Item {
    node: Text;
    el: Element;
    hidden: boolean;
    exempt: boolean;
    inNumber: boolean;
  }
  const items: Item[] = [];
  const tw = document.createTreeWalker(slide, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    const node = n as Text;
    const el = node.parentElement;
    if (!el || !/\S/.test(node.data) || el.closest("script, style, template, title")) continue;
    if (!opacityOk(el)) continue;
    const frame = exemptSel ? el.closest(exemptSel) : null;
    items.push({
      node,
      el,
      hidden: Boolean(el.closest('[aria-hidden="true"]')),
      exempt: Boolean(frame && moving(frame)),
      inNumber: Boolean(number?.contains(el)),
    });
  }
  if (number && !slide.contains(number)) {
    const tw2 = document.createTreeWalker(number, NodeFilter.SHOW_TEXT);
    for (let n = tw2.nextNode(); n; n = tw2.nextNode()) {
      const node = n as Text;
      if (node.parentElement && /\S/.test(node.data) && opacityOk(node.parentElement))
        items.push({ node, el: node.parentElement, hidden: false, exempt: false, inNumber: true });
    }
  }
  const boxOf = (node: Text): R | null => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const rs = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (rs.length === 0) return null;
    return rs.reduce<R>(
      (u, r) => ({
        top: Math.min(u.top, r.top),
        bottom: Math.max(u.bottom, r.bottom),
        left: Math.min(u.left, r.left),
        right: Math.max(u.right, r.right),
      }),
      rectOf(rs[0]),
    );
  };
  // The rendered size. SVG text is scaled by its screen transform. Anything
  // HTML is measured rather than modelled: an invisible 100px-tall, zero-wide
  // probe placed in the element is drawn through every transform that really
  // applies to it (transform, scale, rotate, an SVG viewBox around a
  // <foreignObject>), and the length it is drawn at is the scale.
  const pxOf = (el: Element) => {
    let px = Number.parseFloat(getComputedStyle(el).fontSize);
    if (el instanceof SVGGraphicsElement) {
      const m = el.getScreenCTM();
      if (m) px *= Math.hypot(m.c, m.d);
      return px;
    }
    const probe = document.createElement("span");
    probe.style.cssText =
      "position:absolute;left:0;top:0;display:block;width:0;height:100px;margin:0;padding:0;border:0;visibility:hidden;transform:none;scale:none;rotate:none;translate:none";
    el.appendChild(probe);
    const r = probe.getBoundingClientRect();
    probe.remove();
    px *= Math.hypot(r.width, r.height) / 100;
    return px;
  };
  const named = (a: Element) =>
    `<${a.tagName.toLowerCase()}${a.getAttribute("class") ? `.${(a.getAttribute("class") ?? "").trim().split(/\s+/)[0]}` : ""}>`;
  // The visible part of a box: cut by every clipping or scrolling ancestor.
  const visiblePart = (box: R, el: Element): R => {
    let v = box;
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (clips(cs.overflowX) || clips(cs.overflowY) || scrolls(a)) v = meet(v, rectOf(a.getBoundingClientRect()));
    }
    return meet(v, win);
  };

  // (a) the floor, once per element
  const small = new Set<Element>();
  for (const it of items) {
    if (it.hidden || small.has(it.el)) continue;
    const px = pxOf(it.el);
    if (px < floor - 0.01) {
      small.add(it.el);
      out.push(
        `${it.inNumber ? "the slide number" : `text "${snip(it.node.data)}"`} is ${px.toFixed(1)}px, under ${floor}px`,
      );
    }
  }

  // The slide's scroll view; a box is unobscured when it lies inside it and
  // off the slide number's box.
  const view = (): R => {
    if (page) return win;
    return meet(frameOf(sc), win);
  };
  const unobscured = (b: R) => {
    const v = view();
    return (
      b.top >= v.top - tol &&
      b.bottom <= v.bottom + tol &&
      !(number && overlaps(b, rectOf(number.getBoundingClientRect())))
    );
  };

  // (b) every text box reachable, inside the slide's sides, and not cut
  const sr = meet(rectOf(slide.getBoundingClientRect()), win);
  // The content box: the slide's box inset by its own border and padding,
  // drawn at the slide's scale (a slide scaled to half draws its padding half).
  const scs = getComputedStyle(slide);
  const sb = slide.getBoundingClientRect();
  const sx = slide.offsetWidth > 0 ? sb.width / slide.offsetWidth : 1;
  const content = {
    left: sb.left + sx * (Number.parseFloat(scs.borderLeftWidth) + Number.parseFloat(scs.paddingLeft)),
    right: sb.right - sx * (Number.parseFloat(scs.borderRightWidth) + Number.parseFloat(scs.paddingRight)),
  };
  const pastContent = (box: R) =>
    box.left < content.left - tol ? "left" : box.right > content.right + tol ? "right" : "";
  for (const it of items) {
    if (it.inNumber) continue;
    const label = `text "${snip(it.node.data)}"`;
    let box = boxOf(it.node);
    if (!box) continue;
    // A moving frame is exempt from being cut while it moves, never from the
    // slide's margin: a quote that runs into it is wrong at every instant.
    if (it.exempt) {
      const side = contentEdge ? pastContent(box) : "";
      if (side) out.push(`${label} runs past the slide's ${side} content edge`);
      continue;
    }
    const moved: [Element, number][] = [];
    let cut = "";
    // innermost outward: a nested scroller brings the box into its own view
    for (let a: Element | null = it.el; a && a !== sc && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (scrolls(a) && a.scrollHeight > a.clientHeight + 0.5) {
        const { top, bottom, k } = frameOf(a);
        if (box.bottom - box.top > bottom - top + tol) {
          cut = `is taller than its scrolling frame ${named(a)}`;
          break;
        }
        const delta = box.top < top ? box.top - top : box.bottom > bottom ? box.bottom - bottom : 0;
        if (delta !== 0) {
          moved.push([a, a.scrollTop]);
          a.scrollTop += delta / k;
          box = boxOf(it.node) ?? box;
        }
      } else if (clips(cs.overflowX) || clips(cs.overflowY)) {
        const r = rectOf(a.getBoundingClientRect());
        const xCut = clips(cs.overflowX) && (box.left < r.left - tol || box.right > r.right + tol);
        const yCut = clips(cs.overflowY) && (box.top < r.top - tol || box.bottom > r.bottom + tol);
        if (xCut || yCut) {
          cut = `is cut by an overflow:hidden ${named(a)}`;
          break;
        }
      }
    }
    // Out of any box drawn around it, up to the slide: a highlight inside a
    // card is one box, the card another, and the label must sit inside both.
    // A scroller's lines leave its box by design, so past one only the part
    // of the line the scroller shows is judged by the boxes around it.
    if (!cut) {
      let seen = box;
      for (let a: Element | null = it.el; a && a !== slide && a !== sc; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (scrolls(a) || /(auto|scroll)/.test(cs.overflowX)) {
          seen = meet(seen, rectOf(a.getBoundingClientRect()));
          continue;
        }
        // A background draws all four sides; a border alone draws only its
        // own, so a rail ruled down its left is judged at its left only (a
        // tight line's font box rising past its undrawn top is not a spill).
        const filled = alpha(cs.backgroundColor) > 0 || cs.backgroundImage !== "none";
        const drawn = (side: "Top" | "Right" | "Bottom" | "Left") =>
          filled || (Number.parseFloat(cs[`border${side}Width`]) > 0 && cs[`border${side}Style`] !== "none");
        if (!(["Top", "Right", "Bottom", "Left"] as const).some(drawn)) continue;
        const r = rectOf(a.getBoundingClientRect());
        if (
          seen.right - seen.left > 0 &&
          seen.bottom - seen.top > 0 &&
          ((drawn("Left") && seen.left < r.left - tol) ||
            (drawn("Right") && seen.right > r.right + tol) ||
            (drawn("Top") && seen.top < r.top - tol) ||
            (drawn("Bottom") && seen.bottom > r.bottom + tol))
        ) {
          cut = `runs out of the box drawn around it ${named(a)}`;
          break;
        }
      }
    }
    if (!cut && (box.left < sr.left - tol || box.right > sr.right + tol))
      cut = `runs past the slide's ${box.left < sr.left - tol ? "left" : "right"} edge`;
    if (!cut && contentEdge && pastContent(box)) cut = `runs past the slide's ${pastContent(box)} content edge`;
    if (!cut) {
      const v0 = view();
      const k = page ? 1 : frameOf(sc).k;
      const h = box.bottom - box.top;
      const clamp = (s: number) => Math.min(maxScroll, Math.max(0, s));
      // Scroll positions that put the box against the view's bottom, its top,
      // and the top of the slide number when that sits in the lower half.
      const tries = [Math.ceil((box.bottom - v0.bottom) / k), Math.floor((box.top - v0.top) / k), 0, maxScroll];
      if (number) {
        const nb = number.getBoundingClientRect();
        if (nb.top > (v0.top + v0.bottom) / 2) tries.push(Math.ceil((box.bottom - nb.top) / k));
        else tries.push(Math.floor((box.top - nb.bottom) / k));
      }
      let fits = false;
      for (const s of tries.map(clamp)) {
        sc.scrollTop = s;
        const b = boxOf(it.node);
        if (b && unobscured(b)) {
          fits = true;
          break;
        }
      }
      sc.scrollTop = 0;
      if (!fits)
        cut = `can't be brought wholly into view (${Math.round(h)}px tall, ${Math.round(v0.bottom - v0.top)}px of view)`;
    }
    for (const [a, s] of moved.reverse()) a.scrollTop = s;
    if (cut) out.push(`${label} ${cut}`);
  }

  // (c) the slide number: on screen, and never printed over text
  if (number && !number.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    out.push("the slide number is not visible");
  else if (number) {
    // Every line of the number must be wholly inside each box that clips it,
    // its own included: a counter squeezed to nothing by overflow:hidden is
    // "visible" to checkVisibility and still unreadable.
    const own = items.filter((it) => it.inNumber);
    const whole =
      own.length > 0 &&
      own.every((it) => {
        const b = boxOf(it.node);
        if (!b) return false;
        let v = meet(b, win);
        for (let a: Element | null = it.el; a && a !== document.documentElement; a = a.parentElement) {
          const cs = getComputedStyle(a);
          if (clips(cs.overflowX) || clips(cs.overflowY) || scrolls(a)) v = meet(v, rectOf(a.getBoundingClientRect()));
        }
        return v.bottom - v.top >= b.bottom - b.top - tol && v.right - v.left >= b.right - b.left - tol;
      });
    if (!whole) out.push("the slide number is cut off or has no visible text");
    const nb = rectOf(number.getBoundingClientRect());
    if (nb.top < -tol || nb.left < -tol || nb.bottom > innerHeight + tol || nb.right > innerWidth + tol)
      out.push("the slide number is off screen at the top scroll");
    // opaque: a solid background on the number or a box around it, that box
    // not faded (its digits may be: the box still covers what is under it);
    // a faded solid box gives way to an unfaded one behind it
    let opaque = false;
    for (let e: Element | null = number; e && e !== slide && e !== document.body; e = e.parentElement) {
      if (alpha(getComputedStyle(e).backgroundColor) >= 1 && !faded(e)) {
        opaque = true;
        break;
      }
    }
    if (!opaque) {
      for (const [where, s] of [
        ["top", 0],
        ["bottom", maxScroll],
      ] as const) {
        sc.scrollTop = s;
        const n2 = rectOf(number.getBoundingClientRect());
        const under = items.find((it) => {
          if (it.inNumber) return false;
          const b = boxOf(it.node);
          return b !== null && overlaps(visiblePart(b, it.el), n2);
        });
        if (under) out.push(`text "${snip(under.node.data)}" sits under the slide number at the ${where} scroll`);
      }
      sc.scrollTop = 0;
    }
  }
  // (e) contrast, once per element, with --contrast; generated text
  // (a ::before or ::after content string) is measured in its own styles
  if (contrast) {
    const verdict = (what: string, px: number, weight: number, r: number | string) => {
      const bar = px >= 24 - 0.01 || (px >= 18.66 - 0.01 && weight >= 700) ? 3 : 4.5;
      if (typeof r === "string") out.push(`${what} contrast unmeasured (${r})`);
      else if (r < bar - 1e-9) out.push(`${what} is ${(Math.floor(r * 100) / 100).toFixed(2)}:1, under ${bar}:1`);
    };
    const measured = new Set<Element>();
    for (const it of items) {
      if (it.hidden || measured.has(it.el)) continue;
      measured.add(it.el);
      const what = it.inNumber ? "the slide number" : `text "${snip(it.node.data)}"`;
      verdict(what, pxOf(it.el), Number(getComputedStyle(it.el).fontWeight), contrastOf(it.el));
    }
    const hosts = [slide, ...slide.querySelectorAll("*")];
    if (number && !slide.contains(number)) hosts.push(number, ...number.querySelectorAll("*"));
    for (const el of hosts) {
      if (el.closest('[aria-hidden="true"]') || !shown(el)) continue;
      for (const which of ["::before", "::after"] as const) {
        const text = generated(el, which);
        if (!text) continue;
        const ps = getComputedStyle(el, which);
        // its own transform scales it apart from its host, which this does not model
        if (ps.transform !== "none" || (ps.scale && ps.scale !== "none")) {
          out.push(`text ${which} "${snip(text)}" contrast unmeasured (a generated label with its own transform)`);
          continue;
        }
        const scale = pxOf(el) / Number.parseFloat(getComputedStyle(el).fontSize);
        verdict(
          `text ${which} "${snip(text)}"`,
          Number.parseFloat(ps.fontSize) * scale,
          Number(ps.fontWeight),
          contrastOf(el, which),
        );
      }
    }
  }
  return out;

  // ---- contrast, per WCAG 2.2 SC 1.4.3 (relative luminance, sRGB) ----
  // A colour is premultiplied [r, g, b, a] in 0..1.
  type C = [number, number, number, number];
  function parseColor(s: string): C | null {
    // rgb() and color(srgb …), the forms a computed colour usually takes, are
    // read exactly; anything else (oklch(), a keyword) through a 1px canvas,
    // whose 8-bit alpha would put a 4.26:1 pair at 4.24:1.
    const num = String.raw`(-?[\d.]+(?:e-?\d+)?)`;
    const rgb = new RegExp(String.raw`^rgba?\(${num},\s*${num},\s*${num}(?:,\s*${num})?\)$`).exec(s);
    if (rgb) {
      const a = rgb[4] === undefined ? 1 : Number(rgb[4]);
      return [(Number(rgb[1]) / 255) * a, (Number(rgb[2]) / 255) * a, (Number(rgb[3]) / 255) * a, a];
    }
    const srgb = new RegExp(String.raw`^color\(srgb ${num} ${num} ${num}(?: / ${num})?\)$`).exec(s);
    if (srgb) {
      const a = srgb[4] === undefined ? 1 : Number(srgb[4]);
      const ch = (v: string) => Math.min(1, Math.max(0, Number(v))) * a;
      return [ch(srgb[1]), ch(srgb[2]), ch(srgb[3]), a];
    }
    if (!CSS.supports("color", s)) return null;
    g.clearRect(0, 0, 1, 1);
    g.fillStyle = "rgba(0, 0, 0, 0)";
    g.fillStyle = s;
    g.fillRect(0, 0, 1, 1);
    const [r, gg, b, a] = g.getImageData(0, 0, 1, 1).data;
    const al = a / 255;
    return [(r / 255) * al, (gg / 255) * al, (b / 255) * al, al];
  }
  function over(top: C, under: C): C {
    const k = 1 - top[3];
    return [top[0] + under[0] * k, top[1] + under[1] * k, top[2] + under[2] * k, top[3] + under[3] * k];
  }
  function fade(c: C, o: number): C {
    return [c[0] * o, c[1] * o, c[2] * o, c[3] * o];
  }
  function luminance(c: C): number {
    // c is composited over opaque white at the bottom, so a == 1
    const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  }
  // Split a CSS value at its top-level commas.
  function topLevel(v: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < v.length; i++) {
      if (v[i] === "(") depth++;
      else if (v[i] === ")") depth--;
      else if (v[i] === "," && depth === 0) {
        parts.push(v.slice(start, i).trim());
        start = i + 1;
      }
    }
    parts.push(v.slice(start).trim());
    return parts;
  }
  // A drawn ::before/::after's text, or "" when it has none or is not drawn
  // (its host is judged by shown()).
  function generated(el: Element, which: "::before" | "::after"): string {
    const ps = getComputedStyle(el, which);
    if (ps.display === "none" || ps.visibility !== "visible" || Number(ps.opacity) < 0.05) return "";
    const t = [...ps.content.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, "$1")).join("");
    return /\S/.test(t) ? t : "";
  }
  // A background-image's layers, top first as CSS lists them, each as the
  // colours its gradient can put under the text. A gradient is a colour
  // function along its line (css-images-3 § 3.5): every stop gets a position
  // first — percentages, lengths over the line's length, angles over a turn,
  // the first unplaced stop at 0, the last at 1, a stop before an earlier one
  // moved up to it, the unplaced ones between spread evenly — and only then is
  // the function sampled: across the visible line [0, 1], at each stop, and
  // on both sides of every hard edge, so it never blends where two stops meet
  // and never misses a ramp passing through the text's own colour. A repeating
  // gradient takes the colours of one period, or, when its stops span no
  // distance, the average colour CSS paints it as. `box` is the painted box
  // (its size turns lengths into fractions). null means nothing drawn; a
  // string says why it cannot be measured.
  function imageLayers(img: string, box: { w: number; h: number; fontPx: number }): C[][] | null | string {
    if (img === "none" || img === "") return null;
    // Declared here: the functions below the early return are hoisted, a const
    // beside them is not.
    const GRID = 64;
    const rootPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const layers: C[][] = [];
    for (const layer of topLevel(img)) {
      if (layer === "none") continue;
      const m = /^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/s.exec(layer);
      if (!m) return `a background image (${layer.slice(0, 24)}…) under it`;
      const repeating = Boolean(m[1]);
      const kind = m[2];
      const all = topLevel(m[3]);
      // The optional first argument (direction, shape, size, centre, colour
      // space) never begins with a colour, and a colour stop always does (the
      // computed value puts the colour first): `rgb(0, 0, 0) 0%` and
      // `white calc(50% + 1px)` open the stops, `to right`, `90deg`,
      // `circle at 0px 0px` and `from 90deg` are heads. Whatever follows the
      // colour is the stop loop's to read or report.
      const isStop = (arg: string) => parseColor(firstWord(arg)) !== null;
      const head = all.length > 0 && !isStop(all[0]) ? all[0].trim().replace(/\s+/g, " ") : "";
      const args = head ? all.slice(1) : all;
      // colours mix in sRGB here; a gradient declared to mix in another space
      // (`in hsl longer hue`) passes through other colours, so it is reported
      if (/(^| )in (?!srgb( |$))/.test(head)) return `a gradient mixed in another colour space (${head.slice(0, 32)})`;
      // The line's length in px, for lengths: a linear gradient's from its
      // angle (0deg points up, clockwise; a corner keyword is perpendicular to
      // the other diagonal), a radial one's ray to the farthest corner.
      let lineLen = Math.hypot(box.w / 2, box.h / 2);
      // A radial gradient is measured only centred and reaching the farthest
      // corner (its default): any other centre or size moves where each stop
      // falls, which this does not model, so it is reported instead.
      // An ellipse's ray differs by direction, so a length stop on one in a
      // box that is not square cannot be placed either.
      if (kind === "radial") {
        const r = radialHead(head);
        if (r === null) return `a radial gradient shaped or placed off its default (${head.slice(0, 32)})`;
        if (!r.circle && Math.abs(box.w - box.h) > 0.5) lineLen = Number.NaN;
      }
      if (kind === "linear") {
        let theta = Math.PI; // to bottom
        const ang = /^(-?[\d.]+)(deg|turn|rad|grad)\b/.exec(head);
        if (ang) {
          const n = Number(ang[1]);
          theta =
            ang[2] === "deg"
              ? (n * Math.PI) / 180
              : ang[2] === "turn"
                ? n * 2 * Math.PI
                : ang[2] === "grad"
                  ? (n * Math.PI) / 200
                  : n;
          lineLen = Math.abs(box.w * Math.sin(theta)) + Math.abs(box.h * Math.cos(theta));
        } else if (/^to\s/.test(head)) {
          const corner = /\b(left|right)\b/.test(head) && /\b(top|bottom)\b/.test(head);
          lineLen = corner
            ? (2 * box.w * box.h) / Math.hypot(box.w, box.h)
            : /\b(left|right)\b/.test(head)
              ? box.w
              : box.h;
        } else lineLen = box.h;
      }
      type Stop = { c: C; at: number | null };
      const stops: Stop[] = [];
      for (const arg of args) {
        // a position the computed value keeps as a function (calc(50% + 1px))
        if (/\b(calc|min|max|clamp)\(/.test(arg)) return `a gradient stop at ${arg.slice(0, 40)} it cannot place`;
        const { text: t, positions } = splitPositions(arg);
        const at: number[] = [];
        let unplaceable = "";
        for (const { n, unit } of positions) {
          let frac: number | null = null;
          if (unit === "%") frac = n / 100;
          else if (unit === "" && n === 0) frac = 0;
          else if (kind === "conic" && unit === "deg") frac = n / 360;
          else if (kind === "conic" && unit === "turn") frac = n;
          else if (kind === "conic" && unit === "rad") frac = n / (2 * Math.PI);
          else if (kind === "conic" && unit === "grad") frac = n / 400;
          else if (kind !== "conic" && lineLen > 0) {
            const px =
              unit === "px"
                ? n
                : unit === "em"
                  ? n * box.fontPx
                  : unit === "rem"
                    ? n * rootPx
                    : unit === "vw"
                      ? (n * innerWidth) / 100
                      : unit === "vh"
                        ? (n * innerHeight) / 100
                        : Number.NaN;
            if (Number.isFinite(px)) frac = px / lineLen;
          }
          if (frac === null) unplaceable = `${n}${unit}`;
          else at.push(frac);
        }
        // a bare position between two stops is a hint: where they blend, not a colour
        if (t === "" && positions.length === 1) continue;
        const c = parseColor(t);
        if (!c) return `a gradient stop it cannot read (${arg.slice(0, 40)})`;
        if (unplaceable) return `a gradient stop at ${unplaceable} it cannot place`;
        if (at.length === 0) stops.push({ c, at: null });
        for (const a of at) stops.push({ c, at: a });
      }
      if (stops.length === 0) continue;
      // css-images-3 § 3.5.3, color stop fixup
      if (stops[0].at === null) stops[0].at = 0;
      if (stops[stops.length - 1].at === null) stops[stops.length - 1].at = 1;
      let high = Number.NEGATIVE_INFINITY;
      for (const st of stops) {
        if (st.at !== null) {
          st.at = Math.max(st.at, high);
          high = st.at;
        }
      }
      for (let i = 0; i < stops.length; i++) {
        if (stops[i].at !== null) continue;
        let j = i;
        while (stops[j].at === null) j++;
        const [from, to] = [stops[i - 1].at as number, stops[j].at as number];
        for (let k = i; k < j; k++) stops[k].at = from + ((to - from) * (k - i + 1)) / (j - i + 1);
        i = j;
      }
      const placed = stops as { c: C; at: number }[];
      const mix = (a: C, b: C, t: number): C => [0, 1, 2, 3].map((j) => a[j] + (b[j] - a[j]) * t) as C;
      // The colour at x along the line; at a hard edge, the later stop's.
      const colourAt = (x: number): C => {
        if (x <= placed[0].at) return placed[0].c;
        for (let i = 1; i < placed.length; i++) {
          const [a, b] = [placed[i - 1], placed[i]];
          if (x < b.at) return b.at - a.at > 0 ? mix(a.c, b.c, (x - a.at) / (b.at - a.at)) : b.c;
        }
        return placed[placed.length - 1].c;
      };
      const first = placed[0].at;
      const span = placed[placed.length - 1].at - first;
      if (repeating && span <= 1e-9) {
        // css-images-3 § 3.6: the average colour of the same stops with the
        // first and last a distance apart and the rest equally spaced between
        const ends = placed.map((st, i) => ({ c: st.c, at: placed.length > 1 ? i / (placed.length - 1) : 0 }));
        let avg: C = [0, 0, 0, 0];
        for (let i = 1; i < ends.length; i++) {
          const w = ends[i].at - ends[i - 1].at;
          avg = avg.map((v, j) => v + ((ends[i - 1].c[j] + ends[i].c[j]) / 2) * w) as C;
        }
        layers.push([avg]);
        continue;
      }
      // where to look: the visible line, or one period of a repeating one
      const [lo, hi] = repeating ? [first, first + span] : [0, 1];
      const xs: number[] = [];
      for (let k = 0; k <= GRID; k++) xs.push(lo + ((hi - lo) * k) / GRID);
      for (const st of placed) if (st.at >= lo && st.at <= hi) xs.push(st.at - 1e-7, st.at, st.at + 1e-7);
      // inside every stop interval as well, however narrow: a ramp that falls
      // between two grid points would otherwise go unseen
      for (let i = 1; i < placed.length; i++) {
        const [a, b] = [placed[i - 1].at, placed[i].at];
        if (b - a > 0) for (let k = 1; k < 16; k++) xs.push(a + ((b - a) * k) / 16);
      }
      const seen = new Map<string, C>();
      for (const x of xs)
        if (x >= lo && x <= hi) {
          const c = colourAt(x);
          seen.set(c.map((v) => v.toFixed(4)).join(","), c);
        }
      layers.push([...seen.values()]);
    }
    return layers.length ? layers : null;
  }
  // The first word of `arg` at bracket depth 0: `rgb(0, 0, 0)` of
  // `rgb(0, 0, 0) 10%`, `to` of `to right`.
  function firstWord(arg: string): string {
    const t = arg.trim();
    let depth = 0;
    for (let i = 0; i < t.length; i++) {
      if (t[i] === "(") depth++;
      else if (t[i] === ")") depth--;
      else if (depth === 0 && /\s/.test(t[i])) return t.slice(0, i);
    }
    return t;
  }
  // A stop's colour and its positions (at most two, in order): `#fff 10% 20%`
  // is `#fff` at 10% and 20%; a bare `30%` is all position (a hint).
  function splitPositions(arg: string): { text: string; positions: { n: number; unit: string }[] } {
    let text = arg.trim();
    const positions: { n: number; unit: string }[] = [];
    for (let k = 0; k < 2; k++) {
      const p = /(^|\s+)(-?[\d.]+)(%|px|rem|em|vw|vh|deg|turn|rad|grad)?$/.exec(text);
      if (!p) break;
      positions.unshift({ n: Number(p[2]), unit: p[3] ?? "" });
      text = text.slice(0, p.index);
    }
    return { text: text.trim(), positions };
  }
  // A radial gradient's head when it is the default geometry — any shape,
  // reaching the farthest corner, centred — else null: another size or centre
  // moves where each stop falls, which this does not model.
  function radialHead(head: string): { circle: boolean } | null {
    const words = head === "" ? [] : head.split(" ");
    const at = words.indexOf("at");
    const shape = at < 0 ? words : words.slice(0, at);
    const centre = at < 0 ? [] : words.slice(at + 1);
    if (!shape.every((w) => w === "circle" || w === "ellipse" || w === "farthest-corner")) return null;
    if (at >= 0 && (centre.length < 1 || centre.length > 2 || !centre.every((w) => w === "center" || w === "50%")))
      return null;
    return { circle: shape.includes("circle") };
  }
  // Composites the text's colour over everything painted beneath it — each
  // ancestor's background colour, then its gradient layers bottom to top,
  // every ancestor's opacity fading its whole group — onto the white canvas,
  // and returns the worst ratio over every sampled gradient colour, or why it
  // cannot be measured. With `which`, the text is that pseudo-element's, in
  // its own colour, over its own background inside `el`.
  function contrastOf(el: Element, which?: "::before" | "::after"): number | string {
    const styles: CSSStyleDeclaration[] = [];
    const boxes: { w: number; h: number; fontPx: number }[] = [];
    // The box a gradient is painted in, before any transform: CSS places its
    // stops in the element's own pixels, which scale() then shrinks with it.
    const boxOfEl = (e: Element, cs: CSSStyleDeclaration) => {
      if (e instanceof HTMLElement)
        return { w: e.offsetWidth, h: e.offsetHeight, fontPx: Number.parseFloat(cs.fontSize) };
      const r = e.getBoundingClientRect();
      return { w: r.width, h: r.height, fontPx: Number.parseFloat(cs.fontSize) };
    };
    for (let e: Element | null = el; e; e = e.parentElement) {
      const es = getComputedStyle(e);
      styles.unshift(es);
      boxes.unshift(boxOfEl(e, es));
    }
    if (which) {
      // a pseudo-element has no box of its own to read; its host's stands in
      const ps = getComputedStyle(el, which);
      styles.push(ps);
      boxes.push({ ...boxOfEl(el, ps) });
    }
    const cs = styles[styles.length - 1];
    // the glyph's own gradient: background-clip:text with a transparent fill
    let clipper = -1;
    for (let i = styles.length - 1; i >= 0; i--) {
      if (/text/.test(`${styles[i].backgroundClip} ${styles[i].getPropertyValue("-webkit-background-clip")}`)) {
        clipper = i;
        break;
      }
    }
    const isSvg = !which && el instanceof SVGElement;
    const fillStr = isSvg ? cs.fill : cs.getPropertyValue("-webkit-text-fill-color") || cs.color;
    let fill = parseColor(fillStr);
    if (!fill) return `an unreadable text colour (${fillStr})`;
    if (isSvg) fill = fade(fill, Number(cs.fillOpacity) || 0);
    type L = { color: C; images: C[][]; opacity: number };
    const layers: L[] = [];
    let texts: C[] = [fill];
    if (!(clipper >= 0 && fill[3] === 0)) clipper = -1;
    for (const [i, es] of styles.entries()) {
      const st = imageLayers(es.backgroundImage, boxes[i]);
      if (typeof st === "string") return st;
      const color = parseColor(es.backgroundColor) ?? [0, 0, 0, 0];
      if (i === clipper) {
        // Counted before they are built: five gradients are a billion combinations.
        if ((st ?? []).reduce((n, l) => n * l.length, 1) > 50000) return "too many gradient grounds";
        // painted only inside the glyphs: it is the text's colour
        texts = combos(st ?? []).map((imgs) => imgs.reduceRight<C>((c, top) => over(top, c), color));
        if (texts.length === 0) texts = [color];
        layers.push({ color: [0, 0, 0, 0], images: [], opacity: Number(es.opacity) });
      } else layers.push({ color, images: st ?? [], opacity: Number(es.opacity) });
    }
    const slots = layers.flatMap((l, i) => l.images.map((samples, j) => ({ i, j, n: samples.length })));
    const options = slots.reduce((n, s) => n * s.n, texts.length);
    if (options > 50000) return "too many gradient grounds";
    const paint = (i: number, pick: number[][], text: C | null): C => {
      if (i === layers.length) return text ?? [0, 0, 0, 0];
      const l = layers[i];
      let c: C = l.color;
      for (let j = l.images.length - 1; j >= 0; j--) c = over(l.images[j][pick[i][j]], c);
      c = over(paint(i + 1, pick, text), c);
      return fade(c, l.opacity);
    };
    const white: C = [1, 1, 1, 1];
    let worst = Number.POSITIVE_INFINITY;
    const pick = layers.map((l) => l.images.map(() => 0));
    const step = (k: number) => {
      if (k === slots.length) {
        const ground = luminance(over(paint(0, pick, null), white));
        for (const t of texts) {
          const ink = luminance(over(paint(0, pick, t), white));
          worst = Math.min(worst, (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05));
        }
        return;
      }
      for (let v = 0; v < slots[k].n; v++) {
        pick[slots[k].i][slots[k].j] = v;
        step(k + 1);
      }
    };
    step(0);
    return worst;
  }
  // Every choice of one colour per layer, top layer first.
  function combos(layers: C[][]): C[][] {
    return layers.reduce<C[][]>((acc, l) => acc.flatMap((a) => l.map((c) => [...a, c])), [[]]).filter((x) => x.length);
  }
}

/**
 * The visible words of the shown slide (marked `data-dpf-current`), in
 * document order: text nodes and `::before`/`::after` content strings, outside
 * `aria-hidden` subtrees and anything not drawn, whitespace collapsed.
 */
function slideWords(): string {
  const slide = document.querySelector<HTMLElement>("[data-dpf-current]");
  if (!slide) return "(no shown slide)";
  const parts: string[] = [];
  // The twin of measureSlide's rule: an element that is display:none or near
  // transparent hides everything in it; a hidden one hides only its own text,
  // since a child or a pseudo-element may be visible inside it.
  const shown = (el: Element) => {
    const cs = getComputedStyle(el);
    return cs.display !== "none" && Number(cs.opacity) >= 0.05;
  };
  const pseudo = (el: Element, which: "::before" | "::after") => {
    const ps = getComputedStyle(el, which);
    if (ps.display === "none" || ps.visibility !== "visible" || Number(ps.opacity) < 0.05) return;
    const c = ps.content;
    if (!c || c === "none" || c === "normal") return;
    const block = isBlock(ps.display);
    if (block) parts.push(" ");
    for (const m of c.matchAll(/"((?:[^"\\]|\\.)*)"/g)) parts.push(m[1].replace(/\\(.)/g, "$1"));
    if (block) parts.push(" ");
  };
  // display:contents draws no box of its own: its content runs on inline
  const isBlock = (display: string) => !display.startsWith("inline") && display !== "contents";
  // Inline runs join as they read; a block (anything not inline), and a
  // generated label laid out as one, is set off by a space, so wrapping a word
  // in a <span> changes nothing printed.
  const visit = (el: Element) => {
    if (el.getAttribute("aria-hidden") === "true" || !shown(el) || el.matches("script, style, template, title")) return;
    const visible = getComputedStyle(el).visibility === "visible";
    const block = el.tagName === "BR" || isBlock(getComputedStyle(el).display);
    if (block) parts.push(" ");
    pseudo(el, "::before");
    for (const n of el.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) {
        if (visible) parts.push((n as Text).data);
      } else if (n.nodeType === Node.ELEMENT_NODE) visit(n as Element);
    }
    pseudo(el, "::after");
    if (block) parts.push(" ");
  };
  visit(slide);
  return parts.join("").replace(/\s+/g, " ").trim();
}

/** Freeze every animation at a fixed point so a capture is repeatable. */
async function freeze(): Promise<void> {
  for (const a of document.getAnimations()) {
    const end = a.effect?.getComputedTiming().endTime;
    if (typeof end === "number" && Number.isFinite(end)) a.finish();
    else {
      a.pause();
      a.currentTime = 0;
    }
  }
  for (const svg of document.querySelectorAll("svg")) {
    svg.pauseAnimations();
    svg.setCurrentTime(0);
  }
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
}

/** The folder <d> names, as the system reads it: `join` would drop a `link/..`
 *  that a read or a write follows, and so name another folder. */
const folderOf = (d: string): string => (existsSync(d) ? realpathSync.native(d) : d);

function compareDirs(oldArg: string, newArg: string, diffArg: string): number {
  const [oldDir, newDir] = [folderOf(oldArg), folderOf(newArg)];
  const pngs = (d: string) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".png")) : []);
  const a = pngs(oldDir);
  const b = pngs(newDir);
  // Each diff is written, and an empty one removed, under its image's own name: in an input's folder, over that image.
  if ([oldDir, newDir].some((d) => existsSync(d) && d === folderOf(diffArg)))
    throw new CallerError(`the diff folder ${diffArg} is one of the two folders compared; give it a folder of its own`);
  mkdirSync(diffArg, { recursive: true });
  const diffDir = folderOf(diffArg);
  let differing = 0;
  for (const f of a.filter((x) => !b.includes(x)).sort()) {
    console.log(`${f}: in ${oldArg} only`);
    differing++;
  }
  for (const f of b.filter((x) => !a.includes(x)).sort()) {
    console.log(`${f}: in ${newArg} only`);
    differing++;
  }
  const pairs = a.filter((x) => b.includes(x)).sort();
  const size = (p: string) =>
    spawnSync("magick", ["identify", "-format", "%wx%h", p], { encoding: "utf8" }).stdout.trim();
  for (const f of pairs) {
    const diff = join(diffDir, f);
    const [sa, sb] = [size(join(oldDir, f)), size(join(newDir, f))];
    if (sa !== sb || sa === "") {
      console.log(`${f}: sizes differ (${sa || "unreadable"} against ${sb || "unreadable"})`);
      differing++;
      continue;
    }
    // Written beside its name and moved over it, so a link already there is replaced, never followed.
    const fresh = join(mkdtempSync(join(diffDir, ".compare-")), f);
    // In sRGB: against a gray image a colored one otherwise reads as identical.
    const r = spawnSync("compare", ["-colorspace", "sRGB", "-metric", "AE", join(oldDir, f), join(newDir, f), fresh], {
      encoding: "utf8",
    });
    if (existsSync(fresh)) renameSync(fresh, diff);
    rmSync(dirname(fresh), { recursive: true, force: true });
    const ae = /^\s*([\d.e+]+)/.exec(r.stderr ?? "");
    if (r.status === 2 || !ae) {
      console.log(`${f}: not comparable (${(r.stderr ?? "").trim().split("\n")[0]})`);
      differing++;
      continue;
    }
    const count = Number(ae[1]);
    if (count === 0) {
      rmSync(diff, { force: true });
      continue;
    }
    const bb = spawnSync(
      "magick",
      [
        join(oldDir, f),
        join(newDir, f),
        "-compose",
        "Difference",
        "-composite",
        "-colorspace",
        "gray",
        "-threshold",
        "0",
        "-format",
        "%@",
        "info:",
      ],
      { encoding: "utf8" },
    );
    console.log(`${f}: ${count} pixels differ, box ${bb.stdout.trim() || "unknown"}`);
    differing++;
  }
  if (pairs.length === 0) console.log("no images to compare");
  console.log(`${pairs.length} pairs, ${differing} differing`);
  return pairs.length === 0 || differing > 0 ? 1 : 0;
}

/** A still row of `screenshot.ts`'s manifest, as far as `decks` reads it. */
interface ManifestRow {
  route?: unknown;
  slides?: unknown;
}

/**
 * `decks`: the routes of a capture whose still rows counted 2 or more `.slide`
 * elements, each with the largest count its rows carry. A row with no
 * `slides` (one written before the field existed) counts 0, and one slide is a
 * page that happens to use the class, not a deck.
 */
function decks(rest: string[]): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: { base: { type: "string" }, app: { type: "string", default: "" } },
    });
  } catch (e) {
    usage((e as Error).message);
  }
  const [file] = parsed.positionals;
  const base = parsed.values.base;
  if (!file) usage("decks needs <manifest.json>");
  if (typeof base !== "string" || base === "") usage("decks needs --base <url>");
  let rows: unknown;
  try {
    rows = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`deck-phone-fit: cannot read the manifest ${file}: ${(e as Error).message}`);
    return 2;
  }
  if (!Array.isArray(rows)) {
    console.error(`deck-phone-fit: the manifest ${file} is not a list of rows`);
    return 2;
  }
  const most = new Map<string, number>();
  for (const r of rows as ManifestRow[]) {
    if (r === null || typeof r !== "object" || typeof r.route !== "string") continue;
    const n = typeof r.slides === "number" && Number.isInteger(r.slides) ? r.slides : 0;
    most.set(r.route, Math.max(most.get(r.route) ?? 0, n));
  }
  const found = [...most].filter(([, n]) => n >= 2);
  const pw = qaPlaywrightNodeModules(String(parsed.values.app ?? ""));
  if (found.length > 0 && pw === undefined) {
    console.error("deck-phone-fit: no Playwright with an installed chromium to walk the decks with");
    return 2;
  }
  console.log(`PW=${pw ?? ""}`);
  for (const [route, n] of found) {
    console.log(`DECK=${qaRouteUrl(base, route)} SLIDES=${n} SLUG=${qaShotSlug(route)}`);
  }
  return 0;
}

/**
 * The Access headers the sign-in flags name, resolved once for the whole walk,
 * or undefined with none. A flag that names a token which does not resolve is
 * a stop (exit 2), never an anonymous walk of the login page.
 */
async function signIn(v: Record<string, string | boolean | undefined>): Promise<Record<string, string> | undefined> {
  const str = (k: string): string => (typeof v[k] === "string" ? (v[k] as string) : "");
  const item = str("auth-op-item");
  const pair =
    item !== ""
      ? await qaResolveCfAccess(item, str("auth-id-field") || "client_id", str("auth-secret-field") || "client_secret")
      : undefined;
  if (item !== "" && pair === undefined)
    throw new CallerError(`--auth-op-item set but service token unresolved from 1Password item ${item}`);
  const jwt = qaReadJwtFile(str("auth-jwt-file"));
  if (jwt === undefined) throw new CallerError(`--auth-jwt-file ${str("auth-jwt-file")} is missing or empty`);
  return qaAccessHeaders(pair, str("auth-act-as"), jwt);
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "compare") {
    if (rest.length !== 3) usage("compare takes <old dir> <new dir> <diff dir>");
    return compareDirs(rest[0], rest[1], rest[2]);
  }
  if (cmd === "decks") return decks(rest);
  if (cmd !== "fit" && cmd !== "capture" && cmd !== "words") usage(`unknown subcommand: ${cmd ?? "(none)"}`);
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        slides: { type: "string" },
        number: { type: "string" },
        "exempt-moving": { type: "string" },
        "reduced-motion": { type: "boolean" },
        floor: { type: "string" },
        "content-edge": { type: "boolean" },
        contrast: { type: "boolean" },
        slide: { type: "string", default: ".slide" },
        settle: { type: "string", default: "2000" },
        prefix: { type: "string", default: "" },
        "auth-op-item": { type: "string" },
        "auth-id-field": { type: "string" },
        "auth-secret-field": { type: "string" },
        "auth-act-as": { type: "string" },
        "auth-jwt-file": { type: "string" },
      },
    });
  } catch (e) {
    usage((e as Error).message);
  }
  const v = parsed.values as Record<string, string | boolean | undefined>;
  const pos = parsed.positionals;
  const slides = Number(v.slides);
  if (!Number.isInteger(slides) || slides < 1) usage("--slides <N> is required, N ≥ 1");
  let floor = DEFAULT_FLOOR_PX;
  if (v.floor !== undefined) {
    floor = typeof v.floor === "string" && v.floor.trim() !== "" ? Number(v.floor) : Number.NaN;
    if (!Number.isFinite(floor) || floor <= 0) usage(`--floor <px> takes a positive number, not "${String(v.floor)}"`);
  }
  const [pwDir, url] = pos;
  if (!pwDir || !url) usage("missing <playwright dir> or <url>");
  let outdir = "";
  let shapeArgs = pos.slice(2);
  if (cmd === "capture") {
    outdir = shapeArgs[0] ?? "";
    shapeArgs = shapeArgs.slice(1);
    if (!outdir) usage("capture needs <outdir>");
    // The prefix starts a file name inside <outdir>; a path in it would write
    // the shots somewhere else, over another pass's files.
    if (/[/\\]|\.\./.test(String(v.prefix)))
      usage(`--prefix "${String(v.prefix)}" is a file-name prefix: no / or \\ and no ..`);
  } else if (cmd === "fit" && typeof v.number !== "string") usage("fit needs --number <selector> (or none)");
  if (shapeArgs.length === 0) usage("give at least one WxH shape");
  const o: WalkOptions = {
    pwDir,
    url,
    slides,
    slideSel: String(v.slide),
    numberSel: typeof v.number === "string" && v.number !== "none" ? v.number : undefined,
    settleMs: Number(v.settle),
    access: await signIn(v),
    reducedMotion: v["reduced-motion"] === true,
    shapes: shapeArgs.map(shapeOf),
  };

  if (cmd === "fit") {
    const failures = await walk(o, async (page, _shape, _n, numberSel) => ({
      failures: await page.evaluate(measureSlide, {
        numberSel: numberSel ?? "",
        exemptSel: typeof v["exempt-moving"] === "string" ? v["exempt-moving"] : "",
        floor,
        contentEdge: v["content-edge"] === true,
        contrast: v.contrast === true,
      }),
    }));
    for (const f of failures) console.log(f);
    console.log(`${slides} slides, ${o.shapes.length} shapes, ${failures.length} failures`);
    return failures.length === 0 ? 0 : 1;
  }

  if (cmd === "words") {
    const lines: string[] = [];
    const failures = await walk(
      o,
      async (page, shape, n) => ({
        made: `${shape.label} slide ${n}: ${await page.evaluate(slideWords, undefined)}`,
      }),
      (made) => lines.push(...made),
    );
    for (const l of lines) console.log(l);
    for (const f of failures) console.log(f);
    console.log(`${slides} slides, ${o.shapes.length} shapes${failures.length ? `, ${failures.length} failures` : ""}`);
    return failures.length === 0 ? 0 : 1;
  }

  mkdirSync(outdir, { recursive: true });
  let written = 0;
  const failures = await walk<{ file: string; shot: Buffer }>(
    o,
    async (page, shape, n) => {
      await page.evaluate(freeze, undefined);
      const file = join(outdir, `${String(v.prefix)}${shape.label}-${String(n).padStart(3, "0")}.png`);
      // Retaken until two shots in a row are identical: an image can still be
      // decoding when the first is taken (a corner logo did, on one deck).
      // A slide that never holds still is a failure, never a tolerance.
      let shot = await page.screenshot();
      for (let i = 1; i < STILL_TRIES; i++) {
        await page.waitForTimeout(100);
        const again = await page.screenshot();
        if (again.equals(shot)) {
          return { made: { file, shot } };
        }
        shot = again;
      }
      return { failures: [`did not hold still across ${STILL_TRIES} screenshots`] };
    },
    (made) => {
      for (const { file, shot } of made) writeFileSync(file, shot);
      written += made.length;
    },
  );
  for (const f of failures) console.log(f);
  const want = slides * o.shapes.length;
  if (written !== want) console.log(`wrote ${written} images, expected ${want}`);
  console.log(`${slides} slides, ${o.shapes.length} shapes, ${written} images`);
  return failures.length === 0 && written === want ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`deck-phone-fit: ${e instanceof CallerError ? e.message : ((e as Error).stack ?? e)}`);
    process.exit(2);
  },
);

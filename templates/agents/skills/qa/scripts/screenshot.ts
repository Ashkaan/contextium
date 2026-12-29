#!/usr/bin/env -S node --experimental-strip-types
// screenshot.ts — capture each page at each viewport with determinism on, and
// emit an evidence manifest (page × viewport → path · bytes · http-status).
// Uses the Playwright Node API (NOT the bare CLI) so we can settle animations,
// capture MOTION, and mask dynamic regions — things the bare
// `npx playwright screenshot` CLI cannot express. CLI/Node Playwright only —
// never a Playwright MCP server.
//
// peers:
//   .agents/skills/qa/scripts/serve.ts
//   .agents/skills/qa/scripts/lib.ts
//   .agents/skills/qa/scripts/ensure-playwright.ts
//   .agents/skills/qa/scripts/tests/lib.test.ts
//   .agents/skills/qa/scripts/tests/screenshot.test.ts
//   .agents/skills/qa/scripts/screenshot-tall.test.ts
//   .agents/skills/qa/scripts/screenshot-growing.test.ts
//   .agents/skills/qa/scripts/screenshot-network-cut.test.ts
//
// Usage:
//   screenshot.ts --url <base> --repo-slug <slug> --run-id <id>
//                 --pages "<route ...>" --viewports "W,W,W" [--masks "sel,sel"]
//                 [--app <target-dir>]   the app's own Playwright is tried first
//                 [--auth-op-item <id> --auth-id-field F --auth-secret-field F]
//                 [--auth-act-as <email>]   # X-Portal-Act-As, beside the token
//                 [--auth-jwt-file <path>]  # local Access token (serve.ts QA_AUTH_JWT_FILE)
//                 [--expect-status "<route>=<code> ..."]  # a page that answers 4xx/5xx by design
// Output: PNGs + manifest.json under /tmp/qa-shots/<slug>/<run-id>/, and a
//         manifest table on stdout (route · width · path · bytes · status).
//         Plus motion/ — an animation manifest and a frame burst per route.
//         Every shot is named <qaShotSlug(route)>-<width>.png (lib.ts); a page
//         taller than 3,000px is shot as <qaShotSlug(route)>-<width>-part<n>.png,
//         one manifest row each, so a reviewer can read it (PART_MAX).
//         Each still row carries `slides`, the page's `.slide` count: 2 or
//         more is a slide deck, whose still shows its first slide only.
//         A still whose parts may not reach the page's foot gets a
//         `height: <route> @<width>` line on stderr and a `heightNote` on each
//         of its rows (HEIGHT); the shot is kept and the exit is unchanged.
//         A still that ends part way down a list that keeps loading, or that was
//         taken while rows may still have been arriving, gets a
//         `list: <route> @<width>` line on stderr and a `listNote` on each of
//         its rows (LATE ROWS); the exit is unchanged.
//         A route at one width whose files were cut off by a change to this
//         machine's network is captured again, up to three times, and only the
//         kept capture leaves files, rows and lines. When every try was cut, the
//         last is kept with a `network: <route> @<width>` line on stderr and a
//         `networkNote` on its still rows and its motion row (NETWORK CHANGES);
//         the exit is unchanged.
// Exit:   0 ok; 1 a page that stopped answering, or that the browser could not
//         shoot; 2 usage; 6 identical shots across routes; 7 Playwright
//         unavailable (stderr carries `qa: skipped — Playwright unavailable
//         (<reason>)` — a skip, never a pass), and separately an off-origin
//         redirect; 8 a capture came back blank (see the BLANK GATE at the
//         bottom); 9 a route answered 4xx/5xx or not at all (the STATUS GATE).
//
// ── Why this captures the MOTION site, not the reduced-motion one ─────────────
// `reducedMotion: "reduce"` looks like a determinism setting and is not one: it
// makes the browser report `prefers-reduced-motion: reduce`, so any app with an
// honest reduce-motion block serves its ACCESSIBILITY FALLBACK to the camera —
// a rendering most users never see, and no reviewer could tell, because a still
// of a suppressed animation looks exactly like a still of an absent one. Motion
// is design. Default is normal motion; `--reduced-motion` shoots the fallback ON
// PURPOSE, as its own axis, which is what that emulation is actually for.
//
// `animations: "disabled"` on the screenshot call STAYS, and is a different
// thing despite the name. Playwright fast-forwards finite animations to
// completion for the shot, so the still lands on the settled end state rather
// than a half-faded frame. Turning it off would not reveal motion; it would just
// make every still catch a random point mid-entrance and poison the geometry
// review with findings about washed-out text. Stills settle; motion is captured
// separately, below.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Browser, CDPSession, Page, Request, Response } from "playwright";
import {
  qaAccessHeaders,
  qaSignAccess,
  qaBrowsers,
  qaContextOptions,
  qaErr,
  qaExpectedStatuses,
  qaRouteUrl,
  qaReadJwtFile,
  qaPlaywrightNodeModules,
  qaEnvCfAccess,
  qaResolveCfAccess,
  qaResolvePages,
  qaShotSlug,
} from "./lib.ts";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";
import {
  type CutWatch,
  cutOnEveryTry,
  retakeWhenCut,
  retakingAfterCut,
} from "../../../packages/network-cut/network-cut.ts";

/** Tallest single shot. The reviewer's image reader shrinks a picture to about
 *  2,000px on its long side, so a taller shot reaches it too small to read its
 *  text or its sight code. 3,000px reads
 *  at about 1.5x; it is also far under ImageMagick's 32,000px policy cap, the
 *  reason the split first existed. */
const PART_MAX = 3_000;
/** How long the shot waits for every image to load and decode (see REVEAL); QA_IMAGE_WAIT_MS overrides, for the test. */
const IMAGE_WAIT_MS = Number(process.env.QA_IMAGE_WAIT_MS) || 10_000;

// ── FONTS ─────────────────────────────────────────────────────────────────────
// Phone shots drawn in the machine's fallback font, with nothing in the run
// saying so, lead the reviewer to judge line breaks the page never has. Two
// things go wrong. A font
// first used by text the reveal brings in was still loading when the still's
// height was measured, so the page was cut into parts at the fallback's height;
// Playwright waits for fonts inside each screenshot call, which is after that
// measurement. And a font file or font stylesheet that failed left no trace.
//
// So each capture phase (the motion burst, the settled still) first waits for
// the fonts the page has started using, at most FONT_WAIT_MS, and every font
// that failed, timed out or could not be checked becomes a note on that
// phase's evidence: in the manifests (`fontNotes`) and as one `font:` line
// per route, width and phase in the run summary. The screenshot calls that
// follow skip Playwright's own font wait (DRIVER_FONT_WAIT_OFF), which has no
// deadline of its own: a stalled font request held each call for its full 30s
// timeout and then failed the run.

/** Longest wait for pending fonts, per capture phase; QA_FONT_WAIT_MS overrides, for the test. */
const FONT_WAIT_MS = Number(process.env.QA_FONT_WAIT_MS) || 5_000;
/** Read by playwright-core at each screenshot call (coreBundle.js `_preparePageForScreenshot`). */
const DRIVER_FONT_WAIT_OFF = "PW_TEST_SCREENSHOT_NO_FONTS_READY";

interface FontNote {
  phase: "motion" | "still";
  kind: "timeout" | "face-error" | "stylesheet-error" | "unverified";
  reason: string;
  /** The font family of a face that failed or timed out. */
  family?: string;
  /** The origin a failed stylesheet came from; never its path or query. */
  origin?: string;
}
interface FontState {
  timedOut: boolean;
  /** `began`: on the read after capture, a face that was idle at the phase's waited read and is in use now. */
  faces: { family: string; status: string; began?: boolean }[];
}
interface SheetFailure {
  origin: string;
  reason: string;
  /** The URL that failed, kept in memory only: a later direct load of it recovers the sheet. */
  url?: string;
}

/**
 * The page's font faces, after waiting up to `waitMs` for the ones it has
 * started using; `waitMs` 0 reads them without waiting. Null when the browser
 * could not answer, including a page that did not answer by the deadline.
 */
async function readFonts(page: Page, waitMs: number): Promise<FontState | null> {
  const inPage = page.evaluate(async (ms: number) => {
    const set = document.fonts;
    if (!set) return null;
    // Layout first: the browser starts loading a face when text laid out in it
    // needs it, and text the reveal just added has not been laid out yet.
    void document.documentElement.getBoundingClientRect();
    let timedOut = false;
    if (ms > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      timedOut = await Promise.race([
        set.ready.then(
          () => false,
          () => false,
        ),
        new Promise<boolean>((r) => {
          timer = setTimeout(() => r(true), ms);
        }),
      ]);
      clearTimeout(timer);
    }
    // Once the wait is over, the waited read remembers each face's status and
    // starts listening for the browser's own load events; the read after
    // capture then knows which loads the capture started: a face idle at the
    // wait and in use now, or one the browser finished loading since (a face
    // added afterwards from a URL). A face registered already loaded from
    // bytes fires no load, so it is not mistaken for one.
    //
    // A face present at the wait keeps its own status, even if another face
    // had matching descriptors. For new objects only, a settled descriptor
    // accounts for Chromium rebuilding a stylesheet's faces during a shot.
    // Those copies announce loads even when the rendered text stays the same,
    // as measured on a live page.
    interface Since {
      settled: Set<string>;
      byFace: WeakMap<FontFace, string>;
      loaded: WeakSet<FontFace>;
      stop: () => void;
    }
    const describe = (f: FontFace): string =>
      [f.family, f.weight, f.style, f.stretch, f.unicodeRange, f.featureSettings].join("|");
    const store = window as unknown as { __qaFontsSinceWait?: Since };
    if (ms > 0) {
      store.__qaFontsSinceWait?.stop();
      const loaded = new WeakSet<FontFace>();
      const onLoad = (e: Event) => {
        for (const face of (e as FontFaceSetLoadEvent).fontfaces) loaded.add(face);
      };
      set.addEventListener("loadingdone", onLoad);
      set.addEventListener("loadingerror", onLoad);
      const faces = [...set];
      store.__qaFontsSinceWait = {
        settled: new Set(faces.filter((f) => f.status === "loaded" || f.status === "error").map(describe)),
        byFace: new WeakMap(faces.map((f) => [f, f.status])),
        loaded,
        stop: () => {
          set.removeEventListener("loadingdone", onLoad);
          set.removeEventListener("loadingerror", onLoad);
        },
      };
    }
    const since = store.__qaFontsSinceWait;
    return {
      timedOut,
      faces: [...set].map((f) => ({
        family: f.family.replace(/^["']|["']$/g, ""),
        status: f.status,
        began: (() => {
          if (ms !== 0 || since === undefined) return false;
          const previous = since.byFace.get(f);
          if (previous !== undefined) return previous === "unloaded" && f.status !== "unloaded";
          return since.loaded.has(f) && !since.settled.has(describe(f));
        })(),
      })),
    };
  }, waitMs);
  // A page that stops answering (a detached frame, a hung renderer) must not
  // hold the run: give up on it a little after its own deadline.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const backstop = new Promise<null>((r) => {
    timer = setTimeout(() => r(null), waitMs + 2_000);
  });
  try {
    const state = await Promise.race([inPage.catch(() => null), backstop]);
    return state && Array.isArray(state.faces) ? state : null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Stylesheet requests that failed in the navigation attempt that committed,
 * and are still failed: a later successful load of the same sheet clears its
 * failure. URLs stay in memory for matching; only origins leave. Also the
 * committed attempt's main-document response, which answers for the page when
 * a request held open (a stalled font) keeps the navigation from going idle.
 */
function trackStylesheets(page: Page): {
  goto: Page["goto"];
  failures: () => SheetFailure[];
  document: () => Response | undefined;
} {
  let attempt = 0;
  const startedIn = new WeakMap<Request, number>();
  const failed = new Map<string, SheetFailure>();
  let docRequest: Request | undefined;
  let doc: Response | undefined;
  let docFinished = false;
  const isDocument = (req: Request): boolean => {
    try {
      return req.isNavigationRequest() && req.frame() === page.mainFrame();
    } catch {
      return false;
    }
  };
  // A sheet is one request through its redirects: a later load that reaches a
  // different mirror still recovers the sheet the page asked for.
  const sheetKey = (req: Request): string => {
    let first = req;
    try {
      for (let r = req.redirectedFrom(); r; r = r.redirectedFrom()) first = r;
    } catch {
      // a request that cannot say where it came from is its own sheet
    }
    return first.url();
  };
  // Chromium refuses a stylesheet that answered 4xx/5xx and then reports the
  // request as aborted; the status is the better reason, so it stays.
  const answeredError = new WeakSet<Request>();
  const answeredOk = new WeakSet<Request>();
  const ours = (req: Request): boolean => {
    try {
      return req.resourceType() === "stylesheet" && req.frame() === page.mainFrame();
    } catch {
      return false; // a service-worker request has no frame, and no part in this document
    }
  };
  const origin = (url: string): string => {
    try {
      return new URL(url).origin;
    } catch {
      return "unknown origin";
    }
  };
  page.on("request", (req) => {
    const mainDocument = isDocument(req);
    if (!mainDocument && !ours(req)) return;
    startedIn.set(req, attempt);
    // The browser issues a new document request when it follows a redirect.
    // Until that request answers, the earlier response cannot stand for it.
    if (mainDocument) {
      docRequest = req;
      doc = undefined;
      docFinished = false;
    }
  });
  page.on("response", (res) => {
    const req = res.request();
    if (startedIn.get(req) !== attempt) return;
    if (isDocument(req)) {
      if (req === docRequest) doc = res;
      return;
    }
    if (!ours(req)) return;
    const status = res.status();
    if (status >= 300 && status < 400) return; // a redirect's own answer is neither failure nor recovery
    if (status >= 400) {
      answeredError.add(req);
      failed.set(sheetKey(req), { origin: origin(req.url()), reason: `HTTP ${status}`, url: req.url() });
    } else answeredOk.add(req);
  });
  page.on("requestfinished", (req) => {
    if (startedIn.get(req) !== attempt) return;
    if (isDocument(req) && doc?.request() === req) docFinished = true;
    // A sheet recovers only once its whole body has arrived, not on its headers.
    if (ours(req) && answeredOk.has(req)) {
      failed.delete(sheetKey(req));
      for (const [k, v] of failed) if (v.url === req.url()) failed.delete(k);
    }
  });
  page.on("requestfailed", (req) => {
    if (!ours(req) || startedIn.get(req) !== attempt || answeredError.has(req)) return;
    failed.set(sheetKey(req), {
      origin: origin(req.url()),
      reason: req.failure()?.errorText || "request failed",
      url: req.url(),
    });
  });
  return {
    // Each call is a fresh attempt: an abandoned one's late events must not
    // describe the page shot.
    goto: (url, options) => {
      attempt++;
      failed.clear();
      docRequest = undefined;
      doc = undefined;
      docFinished = false;
      return page.goto(url, options);
    },
    failures: () => [...failed.values()],
    // Only a document that arrived whole answers for the page.
    document: () => (docFinished ? doc : undefined),
  };
}

/** The notes for one phase: `before` is the bounded wait, `afterCapture` an unwaited read once its shots are taken. */
function fontNotes(
  phase: FontNote["phase"],
  before: FontState | null,
  afterCapture: FontState | null,
  sheets: SheetFailure[],
): FontNote[] {
  const notes: FontNote[] = [];
  if (before === null) {
    notes.push({ phase, kind: "unverified", reason: "font state could not be read before capture" });
  } else if (before.timedOut) {
    const pending = [...new Set(before.faces.filter((f) => f.status === "loading").map((f) => f.family))];
    if (pending.length === 0)
      notes.push({ phase, kind: "timeout", reason: `fonts still loading after ${FONT_WAIT_MS}ms` });
    for (const family of pending)
      notes.push({ phase, kind: "timeout", reason: `still loading after ${FONT_WAIT_MS}ms`, family });
  }
  const failedFaces = new Set(
    [...(before?.faces ?? []), ...(afterCapture?.faces ?? [])].filter((f) => f.status === "error").map((f) => f.family),
  );
  for (const family of failedFaces)
    notes.push({ phase, kind: "face-error", reason: "failed to load or parse", family });
  if (before !== null && afterCapture === null) {
    notes.push({ phase, kind: "unverified", reason: "font state could not be read after capture" });
  } else if (afterCapture !== null && !before?.timedOut) {
    // A load that began after the wait above (the rewind or a screenshot call
    // brought a face into use): still loading now, or idle at the wait and in
    // use now. Early shots of the phase may show the fallback.
    const started = new Set(
      afterCapture.faces
        .filter((f) => f.status === "loading" || f.began === true)
        .map((f) => f.family)
        .filter((family) => !failedFaces.has(family)),
    );
    for (const family of started)
      notes.push({ phase, kind: "unverified", reason: "began loading during capture", family });
  }
  for (const s of sheets) notes.push({ phase, kind: "stylesheet-error", reason: s.reason, origin: s.origin });
  const seen = new Set<string>();
  return notes.filter((n) => {
    const key = JSON.stringify(n);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** One summary line's text for a phase's notes. */
function describeFontNotes(notes: FontNote[]): string {
  return notes
    .map((n) => `${n.kind}${n.family ? ` ${n.family}` : ""}${n.origin ? ` ${n.origin}` : ""}: ${n.reason}`)
    .join("; ");
}

// ── HEIGHT ────────────────────────────────────────────────────────────────────
// A long review page at 1440 was shot in four parts, and the last part ended
// at a heading with the row under it missing, while a live browser showed the
// row. Chromium
// lays a page out again when it is asked to capture below the viewport (the
// `captureBeyondViewport` Playwright sets on a full-page shot taller than the
// window), and there every line that mixed the body font with a `monospace`
// fallback came back 1px taller: the page grew 101px after it was measured,
// so the parts were cut 101px short of its foot. Nothing said so.
//
// So the still is measured after a throwaway shot of its first part has made
// that layout, and its parts are cut from the height the capture sees. The
// page's layout size is read again after each part, without running its
// script (a read left unanswered ends that).
// A height that changed during or after capture, a part whose PNG came back
// shorter than its rows, or parts that add up to less than the page becomes a
// `height:` line on stderr and a `heightNote` on each of the still's manifest
// rows. The shot is kept, as a font note's is.

/** Longest wait for the page to report its height. */
const HEIGHT_READ_MS = 2_000;

/**
 * The page's height; null when it cannot be read, "timeout" when no answer came
 * in time. With a DevTools session it is the browser's own layout size
 * (`Page.getLayoutMetrics`), which runs none of the page's script, so a read
 * between parts can never start the page's own code holding the renderer, and
 * with it the next part; it matched `scrollHeight` on that page at every
 * width. Without one it is `scrollHeight`.
 */
async function readHeight(page: Page, cdp?: CDPSession): Promise<number | null | "timeout"> {
  const inPage = cdp
    ? cdp.send("Page.getLayoutMetrics").then((m) => m.cssContentSize.height)
    : page.evaluate(() => document.documentElement.scrollHeight);
  // A page that stops answering (a hung renderer) must not hold the run.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const backstop = new Promise<"timeout">((r) => {
    timer = setTimeout(() => r("timeout"), HEIGHT_READ_MS);
  });
  try {
    const answer = await Promise.race([inPage.catch(() => null), backstop]);
    if (answer === "timeout") return answer;
    const h = Number(answer);
    return Number.isFinite(h) && h > 0 ? h : null;
  } finally {
    clearTimeout(timer);
  }
}

// ── LATE ROWS ─────────────────────────────────────────────────────────────────
// Some lists add rows when a visitor reaches their end. The walk down the page
// used to leave as soon as it passed the page's current end, so the last rows
// were not there yet, or there and not drawn: one long list came out with about
// 2,700px of blank rows, and as 13 parts once and 23 the next time.
//
// So at the foot the walk waits until nothing more arrives, and scrolls on if
// the page grew. A list with no practical end stops at the same place every
// time: GROWTH_MAX below the height the page opened at, because every row of such a
// list can take 87 pictures.
//
// Each scroll, read and wait is a call of its own, raced against this script's
// clock, so a page that stops answering cannot outlast WALK_MAX_MS. Heights
// come from the browser's layout metrics, never the page's `scrollHeight`,
// whose first read belongs to the measurement (readHeight).

/** How far past its opening height a page is photographed. */
const GROWTH_MAX = 3 * PART_MAX;
/** The foot is quiet once this long, and FOOT_FRAMES drawn frames, pass with no growth and no request open or just finished. */
const FOOT_QUIET_MS = 500;
/** Frames as well as time: a busy machine draws late, and counting frames stretches the wait with it. */
const FOOT_FRAMES = 3;
/** Longest wait at the foot for one request; QA_FOOT_WAIT_MS overrides, for the test. */
const FOOT_WAIT_MS = Number(process.env.QA_FOOT_WAIT_MS) || 10_000;
/** Longest walk; QA_WALK_MAX_MS overrides, for the test. */
const WALK_MAX_MS = Number(process.env.QA_WALK_MAX_MS) || 60_000;

interface Walk {
  /** The page's height before it was scrolled; null when it could not be read, and then no limit applies. */
  opening: number | null;
  /** Which time limit ended the walk, if one did. */
  ranOut?: "request" | "clock";
}

/**
 * Runs in the page: draw what the browser is skipping. It does not draw a
 * `content-visibility: auto` element outside the viewport, and the shot is
 * taken with the window at the top of a 1,600px-tall viewport
 * (qaContextOptions), so such content lower down comes out blank, and until it
 * is drawn its height is only the page's estimate.
 * `hidden` content, which a visitor never sees, is left alone, and no box's
 * overflow changes, so a list that scrolls in its own box shows only the rows
 * in its window, as a visitor sees it.
 */
function drawSkipped(): void {
  for (const el of document.querySelectorAll<HTMLElement>("*")) {
    if (getComputedStyle(el).contentVisibility === "auto") {
      el.style.setProperty("content-visibility", "visible", "important");
    }
  }
  // Lay it out now, so the height read that follows is of the drawn page.
  void document.documentElement.getBoundingClientRect();
}

/**
 * Runs in the page: load every image, lazy ones too, and wait up to `waitMs`
 * for them to load and decode; how many are still loading then. It looks
 * again every 50ms and waits on no single image, because the scroll, or rows
 * arriving meanwhile, can insert images (an observer filling a slot): those
 * start loading at the next look, whatever else is still loading or decoding.
 */
async function settleImages(waitMs: number): Promise<number> {
  const end = Date.now() + waitMs;
  const seen = new Set<HTMLImageElement>();
  let decoding = 0;
  for (;;) {
    let loading = 0;
    for (const i of document.images) {
      if (i.loading === "lazy") i.loading = "eager";
      if (!i.complete) loading++;
      else if (i.naturalWidth > 0 && !seen.has(i)) {
        seen.add(i);
        decoding++;
        void i
          .decode()
          .catch(() => {})
          .then(() => {
            decoding--;
          });
      }
    }
    const left = end - Date.now();
    if (left <= 0 || loading + decoding === 0) return loading;
    await new Promise((r) => setTimeout(r, Math.min(50, left)));
  }
}

/** Longest wait for a page to answer once its walk is over: as long as Playwright gives a screenshot, so a page that misses it cannot be shot; QA_ANSWER_MS overrides, for the test. */
const ANSWER_MS = Number(process.env.QA_ANSWER_MS) || 30_000;
/** The page did not answer in ANSWER_MS: its capture fails rather than holding the run. */
class NoAnswer extends Error {}
/** `work`, a call into the page that may itself take up to `ms`; rejects with `what` when the page never answers. */
async function answered<T>(work: Promise<T>, what: string, ms = 0): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NoAnswer(what)), ms + ANSWER_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Scroll the whole page, waiting at its foot for rows it adds late (LATE ROWS). Never throws: a page that refuses is shot as it stands. */
async function walkPage(page: Page, layout: CDPSession | undefined): Promise<Walk> {
  const walk: Walk = { opening: null };
  const deadline = Date.now() + WALK_MAX_MS;
  const outOfTime = new Error("the walk ran out of time");
  const requestOutOfTime = new Error("a request at the foot ran out of time");
  /** Requests a list may be waiting on, each with when it was first open at the foot (0 before that). */
  const open = new Map<Request, number>();
  let atFoot = false;
  /** When the longest-open request at the foot runs out of time; never while the walk is still scrolling. */
  const requestDeadline = (): number =>
    atFoot
      ? Math.min(...[...open.values()].filter((since) => since > 0).map((since) => since + FOOT_WAIT_MS), Infinity)
      : Number.POSITIVE_INFINITY;
  const inTime = async <T>(work: Promise<T>): Promise<T> => {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"late">((r) => {
        // Looked at again every 100ms: a request can start, or finish, while the page is not answering.
        const next = Math.min(deadline, requestDeadline(), Date.now() + 100);
        timer = setTimeout(() => r("late"), Math.max(0, next - Date.now()));
      });
      try {
        const first = await Promise.race([work.then((value) => ({ value })), late]);
        if (first !== "late") return first.value;
      } finally {
        clearTimeout(timer);
      }
      if (Date.now() >= deadline) throw outOfTime;
      if (Date.now() >= requestDeadline()) throw requestOutOfTime;
    }
  };
  const heightNow = async (cdp: CDPSession): Promise<number> => {
    for (;;) {
      const h = await inTime(readHeight(page, cdp));
      if (typeof h === "number") return Math.round(h);
      if (h === null) throw new Error("the page's height cannot be read");
      // no answer yet: ask again until the walk's own deadline
    }
  };

  let lastFinished = 0;
  const started = (req: Request): void => {
    if (["fetch", "xhr"].includes(req.resourceType())) open.set(req, atFoot ? Date.now() : 0);
  };
  const finished = (req: Request): void => {
    if (open.delete(req)) lastFinished = Date.now();
  };
  page.on("request", started);
  page.on("requestfinished", finished);
  page.on("requestfailed", finished);
  /** One step of the scroll. Each is its own call, so a walk that ends leaves no scroll running behind the shot. */
  const scrollTo = (y: number): Promise<void> =>
    inTime(
      page.evaluate(async (top: number) => {
        window.scrollTo({ top, behavior: "instant" });
        await new Promise((r) => setTimeout(r, 60));
      }, y),
    );
  try {
    // "instant", because a site that sets `scroll-behavior: smooth` turns a
    // plain scrollTo into an animation: the shot then caught its sticky
    // header still on the way back up, drawn over the page title.
    const stride = await inTime(
      page.evaluate(() => {
        for (const i of document.images) if (i.loading === "lazy") i.loading = "eager";
        return Math.max(200, Math.floor(window.innerHeight * 0.8));
      }),
    );
    await inTime(page.evaluate(drawSkipped));
    const opened = layout ? await inTime(readHeight(page, layout)) : null;
    if (!layout || typeof opened !== "number") {
      // No opening height, so no limit: once down to the end the page has now.
      const end = await inTime(page.evaluate(() => document.body.scrollHeight));
      for (let y = 0; y < end; y += stride) await scrollTo(y);
      return walk;
    }
    walk.opening = Math.round(opened);
    const limit = walk.opening + GROWTH_MAX;
    let height = walk.opening;
    let y = 0;
    for (;;) {
      if (y < Math.min(height, limit)) {
        await scrollTo(y);
        // Never past the end just seen: rows added there are scrolled through too.
        y = Math.min(y + stride, height);
        height = await heightNow(layout);
        continue;
      }
      // Rows added since the last draw count at their real height, not an estimate.
      await inTime(page.evaluate(drawSkipped));
      height = await heightNow(layout);
      if (y < Math.min(height, limit)) continue;
      if (height > limit) return walk;
      let quietSince = Date.now();
      let frames = 0;
      atFoot = true;
      for (const [req, since] of open) if (since === 0) open.set(req, Date.now());
      for (;;) {
        await inTime(
          page.evaluate(async () => {
            await new Promise((r) => setTimeout(r, 30));
            await new Promise((r) => requestAnimationFrame(r));
          }),
        );
        frames++;
        const seen = await heightNow(layout);
        if (seen > height) {
          y = Math.min(y, height);
          height = seen;
          atFoot = false;
          break;
        }
        height = seen;
        if (open.size > 0 || lastFinished > quietSince) {
          quietSince = Date.now();
          frames = 0;
        } else if (frames >= FOOT_FRAMES && Date.now() - quietSince >= FOOT_QUIET_MS) return walk;
      }
    }
  } catch (e) {
    if (e === outOfTime) return { ...walk, ranOut: "clock" };
    return e === requestOutOfTime ? { ...walk, ranOut: "request" } : walk;
  } finally {
    page.off("request", started);
    page.off("requestfinished", finished);
    page.off("requestfailed", finished);
  }
}

/** The still's list note, or "" when it shows the page to its foot and the walk ended on its own. `shown` is the height its parts cover, as captured; 0 when neither the page nor its picture could be measured. */
function listNote(walk: Walk, cut: boolean, shown: number): string {
  const reasons: string[] = [];
  if (cut) reasons.push("cut: the page goes on below the last part, and more rows exist there");
  if (walk.ranOut === "request")
    reasons.push(`still loading: a request at the page's foot had not answered after ${FOOT_WAIT_MS}ms`);
  if (walk.ranOut === "clock") reasons.push(`still loading: the page had not settled ${WALK_MAX_MS}ms into the scroll`);
  if (reasons.length === 0) return "";
  const px = (h: number | null) => (h ? `${h}px` : "an unread height");
  return `${reasons.join("; ")} (opened at ${px(walk.opening)}, shown to ${px(shown)})`;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A PNG's height from its IHDR header; null when the bytes are not a PNG or name no height. */
function pngHeight(bytes: Buffer): number | null {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  const h = bytes.readUInt32BE(20);
  return h > 0 ? h : null;
}

/**
 * The still's height note, or "" when its parts reach the page's foot.
 * `cutAt` is the height the parts were cut from (0 when unmeasured), `seen`
 * the page's heights read after the parts (a failed read adds none), and each
 * part the rows asked for beside the PNG's own height (null when unreadable).
 * On a still that stops part way down a list (`cutShort`, LATE ROWS) only a
 * page now shorter than the cut counts: rows below it are not in the picture.
 */
function heightNote(
  cutAt: number,
  seen: number[],
  parts: { asked: number; png: number | null }[],
  cutShort: boolean,
): string {
  const reasons: string[] = [];
  const changed = [...new Set(seen.filter((h) => (cutShort ? h < cutAt : h !== cutAt)))];
  if (cutAt > 0 && changed.length > 0)
    reasons.push(
      `the parts were cut from ${cutAt}px and the page measured ${changed.map((h) => `${h}px`).join(", ")} during or after capture`,
    );
  parts.forEach((p, i) => {
    if (p.png !== null && p.png < p.asked) reasons.push(`part ${i + 1} is ${p.png}px of its ${p.asked}px`);
  });
  const total = parts.reduce((n, p) => n + (p.png ?? p.asked), 0);
  if (cutAt > 0 && parts.every((p) => p.png !== null) && total < cutAt)
    reasons.push(`the parts total ${total}px of the page's ${cutAt}px`);
  return reasons.join("; ");
}

/** Run `fn` with Playwright's own screenshot font wait off, restoring the previous setting after. */
async function withoutDriverFontWait<T>(fn: () => Promise<T>): Promise<T> {
  const previous = process.env[DRIVER_FONT_WAIT_OFF];
  process.env[DRIVER_FONT_WAIT_OFF] = "1";
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env[DRIVER_FONT_WAIT_OFF];
    else process.env[DRIVER_FONT_WAIT_OFF] = previous;
  }
}

async function main(): Promise<void> {
  const SHOTS_ROOT = process.env.QA_SHOTS_ROOT || "/tmp/qa-shots";
  let URL_ = "";
  let SLUG = "";
  let RUN_ID = "";
  let PAGES = "";
  let VIEWPORTS = "1440,820,390";
  let MASKS = "";
  let APP = "";
  let AUTH_OP_ITEM = "";
  let AUTH_ID_FIELD = "client_id";
  let AUTH_SECRET_FIELD = "client_secret";
  let AUTH_ACT_AS = "";
  let AUTH_JWT_FILE = "";
  // Motion capture is ON by default and has to stay that way to be worth anything:
  // an opt-in motion check is a motion check nobody runs.
  let REDUCED_MOTION = "no-preference";
  let EXPECT_STATUS = "";
  let CAPTURE_MOTION = true;

  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; ) {
    const flag = argv[i] ?? "";
    const val = argv[i + 1] ?? "";
    let step = 2;
    switch (flag) {
      case "--url":
        URL_ = val;
        break;
      case "--repo-slug":
        SLUG = val;
        break;
      case "--run-id":
        RUN_ID = val;
        break;
      case "--pages":
        PAGES = val;
        break;
      case "--viewports":
        VIEWPORTS = val;
        break;
      case "--masks":
        MASKS = val;
        break;
      case "--app":
        APP = val;
        break;
      case "--reduced-motion":
        REDUCED_MOTION = "reduce";
        step = 1;
        break;
      case "--no-motion":
        CAPTURE_MOTION = false;
        step = 1;
        break;
      case "--auth-op-item":
        AUTH_OP_ITEM = val;
        break;
      case "--auth-id-field":
        AUTH_ID_FIELD = val || "client_id";
        break;
      case "--auth-secret-field":
        AUTH_SECRET_FIELD = val || "client_secret";
        break;
      case "--auth-act-as":
        AUTH_ACT_AS = val;
        break;
      case "--auth-jwt-file":
        AUTH_JWT_FILE = val;
        break;
      case "--expect-status":
        if (i + 1 >= argv.length) {
          qaErr('screenshot: --expect-status needs a value: "<route>=<code> ..."');
          exit(2);
        }
        EXPECT_STATUS = val;
        break;
      default:
        qaErr(`screenshot: unknown flag: ${flag}`);
        exit(2);
    }
    i += step;
  }

  // CF-Access service-token headers for a gated --live portal. The 1Password item
  // REF arrives on argv; the token VALUES are resolved here and kept in this
  // process (never the environment, argv or stdout) so they don't leak into
  // process listings or a child. With no item named, QA_CF_ACCESS_ID /
  // QA_CF_ACCESS_SECRET in the environment are the pair (no 1Password at all).
  const ACCESS =
    AUTH_OP_ITEM !== "" ? await qaResolveCfAccess(AUTH_OP_ITEM, AUTH_ID_FIELD, AUTH_SECRET_FIELD) : qaEnvCfAccess();
  if (AUTH_OP_ITEM !== "" && ACCESS === undefined) {
    qaErr(`screenshot: --auth-op-item set but service token unresolved from 1Password item ${AUTH_OP_ITEM}`);
    exit(2);
  }
  const JWT = qaReadJwtFile(AUTH_JWT_FILE);
  if (JWT === undefined) {
    qaErr(`screenshot: --auth-jwt-file ${AUTH_JWT_FILE} is missing or empty`);
    exit(2);
  }
  let EXPECTED: Map<string, number>;
  try {
    EXPECTED = qaExpectedStatuses(EXPECT_STATUS);
  } catch (err) {
    qaErr(`screenshot: ${(err as Error).message}`);
    exit(2);
  }

  if (URL_ === "" || SLUG === "" || RUN_ID === "") {
    qaErr("usage: screenshot.ts --url U --repo-slug S --run-id R --pages '...'");
    exit(2);
  }
  PAGES = qaResolvePages(PAGES, "");

  const OUT_DIR = `${SHOTS_ROOT}/${SLUG}/${RUN_ID}`;
  mkdirSync(OUT_DIR, { recursive: true });

  // ── resolve a node_modules dir whose playwright has a CACHED chromium ─
  // Many playwright copies exist (npx cache, vendored repos) at different
  // versions, each pinned to a different chromium revision; only the revisions
  // under ~/.cache/ms-playwright are actually installed. Pick the first candidate
  // whose pinned revision has a real browser binary on disk (no guessing —
  // don't assume a version maps to an installed browser). None → install one on
  // first use (ensure-playwright.ts); impossible → a skip, said plainly.
  const NODE_PATH_DIR = qaPlaywrightNodeModules(APP);
  if (NODE_PATH_DIR === undefined) {
    qaErr("qa: skipped — Playwright unavailable (see the line above); no screenshots were taken");
    exit(7);
  }

  // Resolve `playwright` from the dir whose node_modules holds it, so the copy
  // with the installed browser is the one loaded.
  const require = createRequire(`${dirname(NODE_PATH_DIR)}/`);
  const { chromium }: typeof import("playwright") = require("playwright");

  // Deterministic multi-viewport capture → manifest.json + table.
  const base = URL_;
  const outDir = OUT_DIR;
  // A route given twice is shot once, for the same reason as a width (below).
  const pages = [...new Set(PAGES.split(/\s+/).filter(Boolean))];
  // A width given twice is shot once: a second capture would overwrite the
  // first one's PNG while both kept manifest rows and notes.
  const widths = [
    ...new Set(
      VIEWPORTS.split(",")
        .map((w) => Number.parseInt(w.trim(), 10))
        .filter(Boolean),
    ),
  ];
  const masks = (MASKS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  // CF-Access service-token headers (the pair resolved above) — sent on every
  // request to the site (qaSignAccess, never to a CDN it loads from) so a
  // gated portal returns 200 instead of a login redirect.
  // X-Portal-Act-As makes the probe the person the portal pairs it with
  // (PROBE_ACTS_AS); it means nothing without the token, so it only rides with it.
  const accessHeaders = qaAccessHeaders(ACCESS, AUTH_ACT_AS, JWT);

  // Chromium's shared-memory files go in a TMPDIR of the browser's own, removed
  // on exit: one is left behind whenever a process ends between making and
  // unlinking it (see interaction-check.browser.ts).
  const browserTmp = mkdtempSync(join(tmpdir(), "screenshot-browser-"));
  process.on("exit", () => rmSync(browserTmp, { recursive: true, force: true }));
  // Phone widths get a touchscreen browser of their own (QA_TOUCH_BROWSER_ARGS).
  const browsers = qaBrowsers(
    (args): Promise<Browser> => chromium.launch({ env: { ...process.env, TMPDIR: browserTmp }, args }),
  );

  // INK: the fraction of sampled pixels that are NOT the image's most common
  // colour. A page that captured as blank white scores ~0; a real page scores
  // well above the floor. Decoding happens in a throwaway blank context so a
  // site's own Content-Security-Policy cannot block the data URL.
  async function inkFraction(file: string): Promise<number | null> {
    // Decoding needs no pointer: the mouse browser.
    const ctx = await (await browsers.forWidth(Number.POSITIVE_INFINITY)).newContext();
    const p = await ctx.newPage();
    try {
      const b64 = readFileSync(file).toString("base64");
      return await p.evaluate(async (data: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext("2d");
        if (!g) return null;
        g.drawImage(img, 0, 0);
        const px = g.getImageData(0, 0, c.width, c.height).data;
        // Every 4th pixel, colour quantised to 5 bits per channel: anti-aliasing
        // and gradients must not each read as their own distinct colour, or a
        // blank page with a faint wash would score as busy.
        const counts = new Map<number, number>();
        let total = 0;
        for (let i = 0; i < px.length; i += 16) {
          const k = (((px[i] ?? 0) >> 3) << 10) | (((px[i + 1] ?? 0) >> 3) << 5) | ((px[i + 2] ?? 0) >> 3);
          counts.set(k, (counts.get(k) || 0) + 1);
          total++;
        }
        let modal = 0;
        for (const v of counts.values()) if (v > modal) modal = v;
        return total ? 1 - modal / total : 0;
      }, b64);
    } catch {
      return null;
    } finally {
      await ctx.close();
    }
  }

  interface Shot {
    route: string;
    width: number;
    path: string;
    bytes: number;
    status: number;
    sha: string;
    ink: number | null;
    landedOrigin: string;
    /** Page rows this shot covers, the whole page or one part of it: its PNG's height, or the rows asked for when the file is not a readable PNG. */
    rows: number;
    /** `.slide` elements on the page when it was shot; 2 or more is a slide deck. */
    slides: number;
    /** Present only when a font failed, timed out or could not be checked (FONTS). */
    fontNotes?: FontNote[];
    /** Present only when the still's parts may not reach the page's foot (HEIGHT); the same on every part. */
    heightNote?: string;
    /** Present only when the still stops part way down a list, or was taken while rows may still have been loading (LATE ROWS); the same on every part. */
    listNote?: string;
    /** Present only when every try at this route and width was cut off by a network change (NETWORK CHANGES); the same on every part. */
    networkNote?: string;
  }
  interface Anim {
    name: string;
    target: string;
    durationMs: number | null;
    delayMs: number | null;
    playState: string;
  }
  type Motion =
    | {
        route: string;
        width: number;
        animations: Anim[];
        frames: string[];
        distinctFrames: number;
        error?: undefined;
        fontNotes?: FontNote[];
        networkNote?: string;
      }
    | {
        route: string;
        width: number;
        error: string;
        animations?: undefined;
        distinctFrames?: undefined;
        fontNotes?: FontNote[];
        networkNote?: string;
      };

  /**
   * NETWORK CHANGES. A container starting or stopping on this machine makes
   * Chrome fail every request it has open, and a page that lost its scripts or
   * styles is then shot as broken: a sound page came out as "This page could not
   * be displayed" and was graded P0, while it drew on every later load. So one route at one width, motion
   * and still together, is one piece of work (retakeWhenCut), and everything a
   * try leaves behind goes here first: only the kept try's reaches the run.
   */
  interface Capture {
    shots: Shot[];
    motion?: Motion;
    /** The document arrived through a redirect, HTTP or the page's own script: an --expect-status route must answer itself. */
    redirected: boolean;
    /** Every image this try wrote or tried to write. */
    files: string[];
    errLines: string[];
    /** FONTS: one summary line per capture phase with notes. */
    fontLines: string[];
  }
  const noCapture = (): Capture => ({ shots: [], redirected: false, files: [], errLines: [], fontLines: [] });
  const fontLine = (route: string, width: number, phase: string, notes: FontNote[]): string[] =>
    notes.length > 0 ? [`font: ${route} @${width} ${phase} — typography may differ: ${describeFontNotes(notes)}`] : [];

  /** One try at one route and width, in a browser context of its own, recorded in `kept`. */
  async function captureOnce(route: string, width: number, watch: CutWatch, kept: Capture): Promise<void> {
    const ctx = await (await browsers.forWidth(width)).newContext({
      ...qaContextOptions(width),
      deviceScaleFactor: 1,
      reducedMotion: REDUCED_MOTION === "reduce" ? "reduce" : "no-preference",
    });
    try {
      const page = await ctx.newPage();
      watch.page(page);
      // Watching stylesheets starts before the first navigation (FONTS).
      const sheets = trackStylesheets(page);
      await qaSignAccess(page, base, accessHeaders);
      const url = qaRouteUrl(base, route);
      let status = 0;
      let landedOrigin = "";
      try {
        const resp = await sheets.goto(url, { waitUntil: "networkidle", timeout: 30000 });
        status = resp ? resp.status() : 0;
        if (resp?.request?.()?.redirectedFrom?.()) kept.redirected = true;
        // T5: an auth wall answers 200 from a DIFFERENT origin. Route-count
        // guards miss it on single-page sites; the landed origin never does.
        try {
          landedOrigin = new URL(page.url()).origin;
        } catch {
          // no origin to compare
        }
      } catch (e) {
        watch.error(e);
        // A page that answered but never went network-idle — a font request
        // held open is the usual cause — is shot as it stands, so its fonts can
        // be checked and noted (FONTS). Any other failure has no page to shoot.
        const doc = sheets.document();
        if (e instanceof Error && e.name === "TimeoutError" && doc) {
          status = doc.status();
          // A document reached through a redirect is not the page an --expect-status route names, here as after goto.
          if (doc.request?.()?.redirectedFrom?.()) kept.redirected = true;
          try {
            landedOrigin = new URL(page.url()).origin;
          } catch {
            // no origin to compare
          }
          kept.errLines.push(
            `screenshot: ${route} @${width} — answered ${status} but never went network-idle; shot as it stands`,
          );
        } else status = -1;
      }
      // MOTION, captured before the settled still — the entrance is already
      // running by the time `networkidle` resolves, so anything sampled later has
      // missed it. Two records, because they fail differently: the manifest says
      // what the app DECLARED (an animation that was never wired shows up as an
      // empty list), and the burst says what actually MOVED (an animation that is
      // declared but instantly complete shows up as identical frames).
      if (CAPTURE_MOTION) {
        const mdir = `${outDir}/motion`;
        mkdirSync(mdir, { recursive: true });
        let fontsBefore: FontState | null = null;
        let notes: FontNote[] = [];
        const withNotes = () => (notes.length > 0 ? { fontNotes: notes } : {});
        try {
          const anims = await page.evaluate(() =>
            document.getAnimations().map((a) => {
              const t: ComputedEffectTiming = a.effect?.getComputedTiming ? a.effect.getComputedTiming() : {};
              const el = a.effect && "target" in a.effect ? (a.effect as KeyframeEffect).target : null;
              // On an SVG element `className` is an SVGAnimatedString, not a
              // string, so String() on it yields "[object SVGAnimatedString]" and
              // the ensō mark reported its target as "[object". getAttribute is
              // the one accessor that answers the same for HTML and SVG.
              const cls = el ? el.getAttribute("class") || el.tagName.toLowerCase() : "?";
              return {
                name: String(("animationName" in a && a.animationName) || a.constructor?.name || "?"),
                target: String(cls).split(" ")[0] ?? "",
                durationMs: typeof t.duration === "number" ? t.duration : null,
                delayMs: typeof t.delay === "number" ? t.delay : null,
                playState: a.playState,
              };
            }),
          );
          // REWIND before bursting. `page.goto` resolves on networkidle, which is
          // long after a 520ms entrance has finished — the first attempt at this
          // sampled four identical settled frames and reported "no motion" for a
          // page that animates fine. Seeking every animation back to 0 and
          // replaying makes the burst independent of how slow the load was, which
          // is also what makes it comparable between runs. Fonts settle first
          // (FONTS), so the replay is not drawn in a fallback that then swaps.
          fontsBefore = await readFonts(page, FONT_WAIT_MS);
          await page.evaluate(() => {
            for (const a of document.getAnimations()) {
              try {
                a.currentTime = 0;
                a.play();
              } catch {
                // an animation that refuses a seek is left where it is
              }
            }
          });
          // A frame burst across the entrance band. Named by elapsed ms so the
          // reviewer can say "at 120ms the run was half drawn" rather than "it
          // looks animated". Full-viewport shots with animations ALLOWED — this is
          // the one capture that must not be fast-forwarded.
          const burst: string[] = [];
          await withoutDriverFontWait(async () => {
            for (const at of [0, 120, 260, 520]) {
              const f = `${mdir}/${qaShotSlug(route)}-${width}-t${String(at).padStart(4, "0")}.png`;
              kept.files.push(f);
              await page.screenshot({ path: f, animations: "allow", caret: "hide" });
              burst.push(f);
              await page.waitForTimeout(at === 0 ? 120 : 140);
            }
          });
          notes = fontNotes("motion", fontsBefore, await readFonts(page, 0), sheets.failures());
          const distinct = new Set(
            burst.map((f) => {
              try {
                return createHash("sha256").update(readFileSync(f)).digest("hex");
              } catch {
                return f;
              }
            }),
          ).size;
          kept.motion = { route, width, animations: anims, frames: burst, distinctFrames: distinct, ...withNotes() };
        } catch (e) {
          // A burst that failed part way still says what its fonts were doing.
          if (notes.length === 0) notes = fontNotes("motion", fontsBefore, await readFonts(page, 0), sheets.failures());
          kept.motion = {
            route,
            width,
            error: String(e instanceof Error && e.message ? e.message : e),
            ...withNotes(),
          };
        }
        kept.fontLines.push(...fontLine(route, width, "motion", notes));
      }

      // REVEAL before the settled still. A fullPage shot does NOT scroll, so a
      // site that fades sections in on scroll (an IntersectionObserver plus a
      // rule like [data-animate] { opacity: 0 }) captures as blank — the DOM is
      // complete, the pixels are white, and the capture exits 0, and a reviewer
      // then grades thousands of pixels of white.
      // Two passes, because either alone leaves a gap: scrolling fires the
      // observers a well-behaved site listens to, and forcing the end state
      // covers the ones whose trigger never fires under an automated scroll.
      //
      // Then IMAGES. A `loading="lazy"` image past the browser's own look-ahead
      // is fetched only when scrolled near, and the walk moves on in 60ms, so a
      // shot taken after it caught the empty box: a home page's row of photos
      // came out pure white in every shot while a live browser showed them
      // (screenshot-lazy.test.ts). Every lazy image is
      // switched to eager, which starts its fetch, and the shot waits for all
      // of them to load and decode, up to IMAGE_WAIT_MS; one still missing then
      // is named on stderr rather than shot silently as white.
      //
      // Then LATE ROWS and SKIPPED CONTENT. The walk waits at the page's foot
      // for rows the page adds late (walkPage), and content the browser is
      // skipping is drawn before the walk, at its foot, after it, and again
      // just before the page is measured, because rows can arrive while
      // images and fonts load (drawSkipped). Without it a visual reviewer has
      // to reject a blank lower list as a capture artifact, and in a slowed
      // browser the last batch of a long list is still skipped in most
      // captures: 51 of 231 rows, or 60 of 180.
      let layout: CDPSession | undefined;
      try {
        layout = await page.context().newCDPSession(page);
      } catch {
        // no layout reads: the page is scrolled once, and the parts are shot as measured, with no height-change note
      }
      const walk = await walkPage(page, layout);
      const stopped = `${route} @${width} — the page stopped answering, so it cannot be shot`;
      let pendingImages = 0;
      let imageWait = IMAGE_WAIT_MS;
      const loadImages = async (): Promise<void> => {
        const began = Date.now();
        pendingImages = await answered(page.evaluate(settleImages, imageWait), stopped, imageWait);
        imageWait = Math.max(0, imageWait - (Date.now() - began));
      };
      try {
        await answered(page.evaluate(drawSkipped), stopped);
        await answered(
          page.evaluate(async () => {
            window.scrollTo({ top: 0, behavior: "instant" });
            const s = document.createElement("style");
            s.textContent =
              "[data-animate],[data-aos],[data-reveal],.reveal,.fade-in,.animate-on-scroll" +
              "{opacity:1 !important;transform:none !important;visibility:visible !important}";
            document.head.appendChild(s);
            await new Promise((r) => setTimeout(r, 120));
          }),
          stopped,
        );
        await loadImages();
      } catch (e) {
        if (e instanceof NoAnswer) throw e;
        // a page that refuses the reveal is shot as it stands
      }

      // Fonts the reveal brought into use settle before the page is measured:
      // a height taken in the fallback cuts the parts in the wrong place (FONTS).
      const stillFontsBefore = await readFonts(page, FONT_WAIT_MS);

      // The capture's own layout first, then the height it sees (HEIGHT): the
      // first part's shot, taken the way the parts are and kept nowhere. Not a
      // one-pixel shot: the capture after one of those left a block on the
      // first part's lower edge undrawn.
      try {
        await withoutDriverFontWait(() =>
          page.screenshot({
            fullPage: true,
            animations: "disabled",
            caret: "hide",
            clip: { x: 0, y: 0, width, height: PART_MAX },
          }),
        );
      } catch {
        // a page that refuses it is measured as it stands
      }
      // Rows can have arrived since the image wait: what is left of it goes to
      // their images, and then they are drawn.
      try {
        await loadImages();
        await answered(page.evaluate(drawSkipped), stopped);
      } catch (e) {
        if (e instanceof NoAnswer) throw e;
        // as above
      }
      if (pendingImages > 0) {
        kept.errLines.push(
          `screenshot: ${route} @${width} — ${pendingImages} image(s) still loading after ${IMAGE_WAIT_MS}ms; they may show empty`,
        );
      }
      // A page taller than PART_MAX is shot as clipped parts, top to bottom.
      // A part the reviewer can read at about 1.5x (PART_MAX). The blank and
      // identical-shot gates below judge a route's parts together, since one
      // part of a real page can be plain background.
      // An unmeasurable page is shot whole, as before.
      const measured = await readHeight(page);
      const pageHeight = typeof measured === "number" ? measured : 0;
      // A list that keeps loading is cut at the walk's limit, whatever ended the walk (LATE ROWS).
      const limit = walk.opening === null ? Number.POSITIVE_INFINITY : walk.opening + GROWTH_MAX;
      const cutShort = pageHeight > limit;
      const height = cutShort ? limit : pageHeight;
      const parts = height > PART_MAX ? Math.ceil(height / PART_MAX) : 1;
      // A deck shows one slide at a time, so the still is its first slide only:
      // the count says which pages are decks, for a walk of every slide.
      let slides = 0;
      try {
        slides =
          Number(
            await answered(
              page.evaluate(() => document.querySelectorAll(".slide").length),
              stopped,
            ),
          ) || 0;
      } catch (e) {
        if (e instanceof NoAnswer) throw e;
        // an uncountable page reads as no deck
      }
      const stillShots: Shot[] = [];
      const partHeights: { asked: number; png: number | null }[] = [];
      /** The page's height after each part; a read that fails is skipped, and one left unanswered ends the reading (HEIGHT). */
      const seen: number[] = [];
      let reading = layout !== undefined && height > 0;
      for (let part = 0; part < parts; part++) {
        const file =
          parts === 1
            ? `${outDir}/${qaShotSlug(route)}-${width}.png`
            : `${outDir}/${qaShotSlug(route)}-${width}-part${part + 1}.png`;
        const top = part * PART_MAX;
        kept.files.push(file);
        try {
          await withoutDriverFontWait(() =>
            page.screenshot({
              path: file,
              fullPage: true,
              animations: "disabled",
              caret: "hide",
              mask: masks.map((sel) => page.locator(sel)),
              ...(parts === 1 ? {} : { clip: { x: 0, y: top, width, height: Math.min(PART_MAX, height - top) } }),
            }),
          );
        } catch (e) {
          // A list that emptied itself has no rows left for this part or any
          // later one, and Playwright refuses a clip outside the page: the
          // parts taken so far stand, with a height note.
          const now = part > 0 && layout ? await readHeight(page, layout) : null;
          if (typeof now !== "number" || now > top) throw e;
          seen.push(now);
          break;
        }
        let bytes = 0;
        try {
          bytes = statSync(file).size;
        } catch {
          // no file, no bytes
        }
        const ink = await inkFraction(file);
        // T5: hash the pixels, not just the size — identical shots across distinct
        // routes mean an auth wall or dead client routing, and the manifest would
        // otherwise report a clean 200 for every row.
        let sha = "";
        let png: number | null = null;
        try {
          const shotBytes = readFileSync(file);
          sha = createHash("sha256").update(shotBytes).digest("hex").slice(0, 16);
          png = pngHeight(shotBytes);
        } catch {
          // unhashable reads as no hash, and its rows as the ones asked for
        }
        const asked = parts === 1 ? height : Math.min(PART_MAX, height - top);
        partHeights.push({ asked, png });
        const rows = png ?? asked;
        stillShots.push({ route, width, path: file, bytes, status, sha, ink, landedOrigin, rows, slides });
        if (reading) {
          const now = await readHeight(page, layout);
          if (now === "timeout") reading = false;
          else if (now !== null) seen.push(now);
        }
      }
      // A page can answer its code and then take itself elsewhere, or load again with another code.
      const doc = sheets.document();
      const moved = status > 0 && new URL(page.url()).pathname !== new URL(url).pathname;
      if (moved || (doc !== undefined && doc.status() !== status)) kept.redirected = true;
      // Every part carries the same notes: the wait ran once, for all of them,
      // and the parts are one page (HEIGHT).
      await layout?.detach().catch(() => {});
      const note = heightNote(height, seen, partHeights, cutShort);
      if (note !== "")
        kept.errLines.push(`height: ${route} @${width} — the parts may not reach the page's foot: ${note}`);
      const shown = partHeights.reduce((n, p) => n + (p.png ?? p.asked), 0);
      const rowsNote = listNote(walk, cutShort, shown);
      if (rowsNote !== "") kept.errLines.push(`list: ${route} @${width} — ${rowsNote}`);
      const stillNotes = fontNotes("still", stillFontsBefore, await readFonts(page, 0), sheets.failures());
      for (const shot of stillShots)
        kept.shots.push({
          ...shot,
          ...(stillNotes.length > 0 ? { fontNotes: stillNotes } : {}),
          ...(note !== "" ? { heightNote: note } : {}),
          ...(rowsNote !== "" ? { listNote: rowsNote } : {}),
        });
      kept.fontLines.push(...fontLine(route, width, "still", stillNotes));
    } finally {
      await ctx.close().catch(() => {}); // a browser that is gone says so at the next context
    }
  }

  const manifest: Shot[] = [];
  /** `<route>@<width>` of each kept capture that was redirected. */
  const redirectedShots = new Set<string>();
  const motion: Motion[] = [];
  const fontLines: string[] = [];
  for (const route of pages) {
    for (const width of widths) {
      let kept = noCapture();
      const says = (): void => {
        for (const line of kept.errLines) qaErr(line);
      };
      const taken = await retakeWhenCut(
        (watch) => {
          kept = noCapture();
          return captureOnce(route, width, watch, kept);
        },
        {
          onRetake: (cut, waitMs) => {
            for (const f of kept.files) rmSync(f, { force: true });
            qaErr(`screenshot: ${route} @${width} — ${retakingAfterCut(cut, waitMs)}`);
          },
        },
      ).catch((e: unknown) => {
        says();
        throw e;
      });
      says();
      let networkNote = "";
      if (!taken.whole) {
        networkNote = `${cutOnEveryTry(taken)}; what looks missing or broken may be a capture fault`;
        qaErr(`network: ${route} @${width} — ${networkNote}`);
        if (taken.error !== undefined) throw taken.error;
      }
      const noted = networkNote === "" ? {} : { networkNote };
      manifest.push(...kept.shots.map((shot) => ({ ...shot, ...noted })));
      if (kept.motion) motion.push({ ...kept.motion, ...noted });
      if (kept.redirected) redirectedShots.add(`${route}@${width}`);
      fontLines.push(...kept.fontLines);
    }
  }
  await browsers.close();

  const baseOrigin = (() => {
    try {
      return new URL(base).origin;
    } catch {
      return "";
    }
  })();
  const offOrigin = manifest.filter((m) => m.landedOrigin && baseOrigin && m.landedOrigin !== baseOrigin);

  writeFileSync(`${outDir}/manifest.json`, JSON.stringify(manifest, null, 2));
  if (motion.length) {
    writeFileSync(`${outDir}/motion/manifest.json`, JSON.stringify(motion, null, 2));
    // A route whose frames are all identical either has no motion or has motion
    // that never runs. Both are reportable; neither is visible in a settled still.
    const still = motion.filter((m) => !m.error && (m.distinctFrames ?? 0) <= 1);
    const declared = motion.filter((m) => !m.error && (m.animations || []).length > 0).length;
    process.stdout.write(
      `\nmotion: ${declared}/${motion.length} route×viewport captures declared animations; ` +
        `${motion.length - still.length} showed frame-to-frame change\n`,
    );
    for (const m of still) {
      process.stdout.write(
        `  NO MOTION  ${m.route} @${m.width} — ${(m.animations || []).length} declared, frames identical\n`,
      );
    }
  }
  const kb = (n: number) => `${(n / 1024).toFixed(0)}KB`;
  for (const m of manifest) {
    process.stdout.write(
      `${m.route.padEnd(16)} ${String(m.width).padStart(5)}  ${m.path}  ${kb(m.bytes).padStart(7)}  ${m.status}\n`,
    );
  }
  // FONTS: one line per capture phase with notes; a still's parts share one.
  for (const line of fontLines) process.stdout.write(`${line}\n`);

  // Collide-check per width: >1 distinct route sharing one image is not evidence.
  // A route shot in parts is compared as the whole sequence of its parts.
  const collisions: { width: number; routes: string[] }[] = [];
  for (const width of widths) {
    const seq = new Map<string, string[]>();
    for (const m of manifest.filter((x) => x.width === width)) seq.set(m.route, [...(seq.get(m.route) ?? []), m.sha]);
    const byHash = new Map<string, string[]>();
    for (const [route, shas] of seq) {
      if (shas.some((h) => !h)) continue;
      const key = shas.join("|");
      byHash.set(key, [...(byHash.get(key) ?? []), route]);
    }
    for (const [, routes] of byHash) {
      if (routes.length > 1) collisions.push({ width, routes });
    }
  }
  if (offOrigin.length > 0) {
    process.stderr.write("\nqa: REDIRECTED OFF-ORIGIN — these are not your pages\n");
    const seen = new Set<string>();
    for (const m of offOrigin) {
      const key = `${m.route} -> ${m.landedOrigin}`;
      if (seen.has(key)) continue;
      seen.add(key);
      process.stderr.write(`  ${m.route} landed on ${m.landedOrigin}\n`);
    }
    process.stderr.write(
      `  Expected origin: ${baseOrigin}\n` +
        "  An auth wall answers 200 from its own origin, so status is not evidence.\n" +
        "  Gated site? Name a Cloudflare Access service token in QA_ACCESS_OP_ITEM (or\n" +
        "  set QA_CF_ACCESS_ID / QA_CF_ACCESS_SECRET) and /qa sends it on --live. A\n" +
        "  login page that still lands means the Access app has no service-token\n" +
        "  policy for it. Or use --before, which serves locally with no gate.\n",
    );
    exit(7);
  }
  if (collisions.length > 0) {
    process.stderr.write("\nqa: IDENTICAL SHOTS — evidence is not trustworthy\n");
    for (const c of collisions) {
      process.stderr.write(`  ${c.width}px: ${c.routes.join(", ")} rendered byte-identical\n`);
    }
    process.stderr.write(
      "  Likely: an auth wall (CF Access returns 200 on its login page), a\n" +
        "  client-routing failure, or a catch-all serving one page for every route.\n" +
        "  Check the redirect: curl -sI <url>/<route> | head -3\n" +
        "  Gated site? See the service-token note in SKILL.md, or use --before.\n",
    );
    exit(6);
  }
  // STATUS GATE. A route that answered 4xx/5xx, or never answered, is not the
  // page: an answer like "Service tokens cannot access this page" is a 403 with a
  // full-ink body, so it clears the blank gate and, alone, the identical-shots
  // gate too. A route that IS an error page may answer its own code
  // (/404 with 404, /500 with 500) and nothing else: a 403 there is still a wall.
  // So may a route named with --expect-status, with the code it names: an app's
  // not-found screen at an unknown address answers 404 drawn in its own frame.
  // A named route answers exactly its code, from itself: a 200 shell or a redirect to
  // some other error page is not the page it names. It is looked up as it was navigated,
  // with the leading "/" the navigation adds, and an unnamed /404 or /500 keeps its own code.
  const named = (route: string): number | undefined => EXPECTED.get(route.startsWith("/") ? route : `/${route}`);
  const builtInError = (route: string): number | null => {
    const m = /^\/?(404|500)(\.html)?\/?$/.exec(route);
    return m ? Number(m[1]) : null;
  };
  const statusFails = (m: Shot): boolean => {
    const want = named(m.route);
    if (want !== undefined) return m.status !== want || redirectedShots.has(`${m.route}@${m.width}`);
    return (m.status < 200 || m.status >= 400) && m.status !== builtInError(m.route);
  };
  const failedStatus = manifest.filter(statusFails);
  if (failedStatus.length > 0) {
    process.stderr.write("\nqa: UNSUCCESSFUL RESPONSES — these shots are not the pages\n");
    for (const m of failedStatus) {
      const want = named(m.route);
      const said = m.status === -1 ? "no response" : String(m.status);
      const why =
        want === undefined
          ? ""
          : redirectedShots.has(`${m.route}@${m.width}`)
            ? `, through a redirect (--expect-status names the page itself)`
            : `, expected ${want} (--expect-status)`;
      process.stderr.write(`  ${m.route} @${m.width}: HTTP ${said}${why}\n`);
    }
    process.stderr.write(
      "  A 403 on a gated portal usually means the probe reached it as a MACHINE: pass\n" +
        "  --auth-act-as <the email its wrangler PROBE_ACTS_AS names> (serve.ts --live\n" +
        "  emits it as QA_AUTH_ACT_AS). Asking a person to sign in is not the fix.\n",
    );
    exit(9);
  }
  // BLANK GATE. Placed last so a run that is also off-origin or colliding reports
  // the more specific cause first. `ink === null` means the measurement itself
  // failed and is NOT counted — an unmeasured shot must not read as a blank one.
  // Floor is MEASURED, not chosen. Against local fixtures at 1440 and 390:
  // a pure-white page scores 0.000%; a real one-sentence confirmation page on a
  // 2400px body — the legitimate sparsest case — scores 0.045% and 0.164%; an
  // ordinary text page scores 1.5% and 4.9%. 0.02% sits below every real page
  // and above blank. Erring low is the safe direction: a floor set too low misses
  // a marginal blank, where one set too high blocks a correct run.
  const INK_FLOOR = Number(process.env.QA_INK_FLOOR || "0.0002");
  // A route shot in parts is blank only as a whole page: its parts' ink,
  // weighted by the rows each covers. A part with unmeasured ink leaves the
  // route unjudged here; it is reported as unmeasured below.
  const byPage = new Map<string, Shot[]>();
  for (const m of manifest) byPage.set(`${m.route} ${m.width}`, [...(byPage.get(`${m.route} ${m.width}`) ?? []), m]);
  const blanks: { route: string; width: number; ink: number; path: string }[] = [];
  for (const shots of byPage.values()) {
    if (shots.some((m) => typeof m.ink !== "number")) continue;
    const rows = shots.reduce((n, m) => n + m.rows, 0);
    const ink =
      rows > 0
        ? shots.reduce((n, m) => n + (m.ink as number) * m.rows, 0) / rows
        : shots.reduce((n, m) => n + (m.ink as number), 0) / shots.length;
    if (ink < INK_FLOOR) blanks.push({ route: shots[0].route, width: shots[0].width, ink, path: shots[0].path });
  }
  const unmeasured = manifest.filter((m) => m.ink === null);
  if (unmeasured.length > 0) {
    process.stderr.write(
      `\nqa: ${unmeasured.length} shot(s) could not be measured for blankness — judge those by eye\n`,
    );
  }
  if (blanks.length > 0) {
    process.stderr.write("\nqa: BLANK CAPTURES — these will not be handed to a reviewer\n");
    for (const b of blanks) {
      process.stderr.write(`  ${b.route} @${b.width}  ${(b.ink * 100).toFixed(1)}% non-background  ${b.path}\n`);
    }
    process.stderr.write(
      `  Floor is ${(INK_FLOOR * 100).toFixed(3)}% (QA_INK_FLOOR overrides).\n` +
        "  A reviewer handed a white image critiques the whitespace and reports\n" +
        "  confident findings about nothing — the failure this gate exists to stop.\n" +
        "  Likeliest cause: sections that reveal on scroll under a selector the\n" +
        "  reveal pass does not know. Add it to the forced-visible rule above, or\n" +
        "  raise the settle wait. A genuinely near-empty page (a bare 404, a\n" +
        "  one-line confirmation) is the false positive: re-run with QA_INK_FLOOR=0.\n",
    );
    exit(8);
  }

  process.stdout.write(`qa: shots + manifest → ${OUT_DIR}\n`);
}

await runToExit(main);

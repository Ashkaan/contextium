#!/usr/bin/env -S node --experimental-strip-types
// screenshot-fonts.test.ts — the shot waits for the page's web fonts, and says
// so when a font could not be shown.
//
// Why this exists: a page's phone shots were drawn in DejaVu Sans, the machine's
// fallback, in every still part and motion frame, and the reviewer judged line
// breaks the page never has. Blocking the font files or the font stylesheet reproduced it, and
// neither failure was visible in the run's output. Separately, a font first
// used by text the reveal pass brings in was still loading when the still's
// height was measured, so the page was cut into parts at the fallback's
// height.
//
// screenshot.ts is a program and is spawned. The pages are served locally,
// and the web font is the machine's own DejaVu Sans Mono under another name,
// whose fixed-width glyphs wrap far wider than the serif fallback.
//
// Skips without Playwright, ImageMagick or that font. A test run
// never installs anything: QA_NO_INSTALL=1 keeps the first-use installs off.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/screenshot-fonts.test.ts

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS } from "../../../packages/test-limits/test-limits.ts";
import { qaPlaywrightNodeModules } from "./lib.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const FONT_FILE = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf";

process.env.QA_NO_INSTALL = "1";
const skip =
  qaPlaywrightNodeModules() === undefined
    ? "no Playwright with an installed chromium"
    : spawnSync("sh", ["-c", "command -v magick"]).status !== 0
      ? "no ImageMagick"
      : existsSync(FONT_FILE)
        ? false
        : "no DejaVu Sans Mono font";
/** Every case here needs the browser, so every case skips without one. */
const test = (name: string, fn: () => void | Promise<void>) => nodeTest(name, { skip }, fn);
const FONT = skip ? Buffer.alloc(0) : readFileSync(FONT_FILE);
/** A whole run may take this long before the test calls it hung. */
const RUN_LIMIT_MS = CHILD_LIMIT_MS;

// This suite's browsers keep their shared-memory files in TMPDIR, and Chromium can leave one at exit;
// the suite, the programs it starts and their browsers all write in a folder it removes.
const tmp = mkdtempSync(join(tmpdir(), "qa-fonts-"));
process.env.TMPDIR = tmp;
after(() => rmSync(tmp, { recursive: true, force: true }));

interface Note {
  phase: string;
  kind: string;
  reason: string;
  family?: string;
  origin?: string;
}
interface Row {
  route: string;
  width: number;
  status: number;
  path: string;
  rows: number;
  sha: string;
  fontNotes?: Note[];
}
interface MotionRow {
  route: string;
  width: number;
  error?: string;
  frames?: string[];
  fontNotes?: Note[];
}

function run(args: string[], env: NodeJS.ProcessEnv): Promise<{ rc: number | null; out: string }> {
  return new Promise((res) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", join(SCRIPT_DIR, "screenshot.ts"), ...args], {
      env: { ...process.env, ...env },
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    const timer = setTimeout(() => {
      out += `\n[test] killed after ${RUN_LIMIT_MS}ms`;
      child.kill("SIGKILL");
    }, RUN_LIMIT_MS);
    child.on("close", (rc) => {
      clearTimeout(timer);
      res({ rc, out });
    });
  });
}

async function listen(s: Server): Promise<number> {
  await new Promise<void>((res) => s.listen(0, "127.0.0.1", () => res()));
  const a = s.address();
  return typeof a === "object" && a !== null ? a.port : 0;
}

function face(src: string): string {
  return `@font-face{font-family:QAFix;src:${src}}`;
}
function page(head: string, body: string): string {
  return (
    `<!doctype html><title>t</title><meta name="viewport" content="width=device-width">` +
    `<style>body{margin:0;background:#fff;font:20px/28px serif}.w{font:32px/40px QAFix,serif;word-break:break-all}` +
    `${head}</style><body>${body}</body>`
  );
}

/** A font answer by name: `ok` now, `late` after `lateMs`, `stall` never, `404`, or `junk` bytes. */
function serveFont(name: string, r: import("node:http").ServerResponse, lateMs: number): void {
  const send = () => {
    r.writeHead(200, { "content-type": "font/ttf" });
    r.end(FONT);
  };
  if (name.startsWith("ok")) send();
  else if (name.startsWith("late")) setTimeout(send, lateMs);
  else if (name.startsWith("stall")) return;
  else if (name.startsWith("junk")) {
    r.writeHead(200, { "content-type": "font/ttf" });
    r.end("this is not a font file at all");
  } else {
    r.writeHead(404);
    r.end();
  }
}

// ── a font first used by text the reveal pass brings in ──────────────────────
// The text is added when the reveal's forced-visible <style> lands in <head>.
// Its 260 letters wrap to 13 lines in the web font and 7 in the fallback, so a
// height measured before the font arrives cuts the page in the wrong place.
const LATE_PAGE = page(
  `${face(`url(/font/late.ttf) format("truetype")`)}.box{width:40px;height:40px;background:#f00}`,
  `<p style="padding:20px">reveal fixture</p><div style="height:2400px"></div><div id="slot"></div>` +
    `<div class="box"></div><div style="height:100px"></div>` +
    `<script>new MutationObserver((_, o) => {` +
    ` if (![...document.head.querySelectorAll("style")].some((s) => s.textContent.includes("[data-animate]"))) return;` +
    ` o.disconnect(); const d = document.createElement("div"); d.className = "w";` +
    ` d.textContent = "i".repeat(260); document.getElementById("slot").appendChild(d);` +
    `}).observe(document.head, { childList: true });</script>`,
);

let lateMs = 0;
let latePort = 0;
let lateServer: Server;
before(async () => {
  if (skip) return;
  lateServer = createServer((q, r) => {
    if (q.url?.startsWith("/font/")) return serveFont(q.url.slice(6), r, lateMs);
    r.writeHead(200, { "content-type": "text/html" });
    r.end(LATE_PAGE);
  });
  latePort = await listen(lateServer);
});
after(() => lateServer?.close());

async function lateRun(id: string, delay: number): Promise<{ rc: number | null; out: string; rows: Row[] }> {
  lateMs = delay;
  const shots = join(tmp, "shots");
  const r = await run(
    [
      "--url",
      `http://127.0.0.1:${latePort}`,
      "--repo-slug",
      "t",
      "--run-id",
      id,
      "--pages",
      "/",
      "--viewports",
      "390",
      "--no-motion",
    ],
    { QA_SHOTS_ROOT: shots },
  );
  const file = join(shots, "t", id, "manifest.json");
  const rows = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Row[]) : [];
  return { ...r, rows };
}

test("a font first used during the reveal, arriving 700ms late, is measured and drawn like one there at once", async () => {
  const control = await lateRun("late-control", 0);
  assert.equal(control.rc, 0, control.out);
  const late = await lateRun("late-700", 700);
  assert.equal(late.rc, 0, late.out);
  const sum = (rows: Row[]) => rows.reduce((n, m) => n + m.rows, 0);
  assert.ok(sum(control.rows) > 3000, `the control page is ${sum(control.rows)} rows; the fixture must span two parts`);
  assert.deepEqual(
    late.rows.map((m) => m.rows),
    control.rows.map((m) => m.rows),
    "the late font's parts cover different page rows from the control's: the height was measured before it loaded",
  );
  assert.deepEqual(
    late.rows.map((m) => m.sha),
    control.rows.map((m) => m.sha),
    "the late font's parts differ in pixels from the control's",
  );
  for (const m of late.rows) assert.equal(m.fontNotes, undefined, `a font that loaded in time was noted: ${late.out}`);
  assert.doesNotMatch(late.out, /^font: /m, late.out);
});

// ── fonts that fail, stall, or are not used ──────────────────────────────────
// One run, motion on, at the phone width. Two stalled faces: one in the first
// markup, whose request held open keeps the page from ever going network-idle,
// and one first used when the motion capture reads the page's animations, after
// the page has gone idle.
const ROUTES: Record<string, string> = {
  "/stall": page(
    face(`url(/font/stall-first.ttf) format("truetype")`),
    `<p class="w">stalled from the first paint</p>`,
  ),
  "/stall-late": page(
    face(`url(/font/stall.ttf) format("truetype")`),
    `<p>stalled face page</p><script>{ const g = document.getAnimations.bind(document); let done = false;` +
      ` document.getAnimations = () => { if (!done) { done = true; const p = document.createElement("p");` +
      ` p.className = "w"; p.textContent = "stalled face text"; document.body.appendChild(p); } return g(); }; }</script>`,
  ),
  // The rewind (the second read of the page's animations) brings a fast face into use: its frames may start in the fallback.
  "/rewind-font": page(
    face(`url(/font/ok-rewind.ttf) format("truetype")`),
    `<p>rewind brings a face into use</p><script>{ const g = document.getAnimations.bind(document); let n = 0;` +
      ` document.getAnimations = () => { if (++n === 2) { const p = document.createElement("p");` +
      ` p.className = "w"; p.textContent = "used from the rewind on"; document.body.appendChild(p); } return g(); }; }</script>`,
  ),
  // The rewind adds a new face from a URL and uses it: it was not in the set at the wait at all.
  "/rewind-new-face": page(
    "",
    `<p>rewind adds a face</p><script>{ const g = document.getAnimations.bind(document); let n = 0;` +
      ` document.getAnimations = () => { if (++n === 2) { document.fonts.add(new FontFace("Late", "url(/font/ok-new.ttf)"));` +
      ` const p = document.createElement("p"); p.style.font = "32px Late, serif";` +
      ` p.textContent = "a face added by the rewind"; document.body.appendChild(p); } return g(); }; }</script>`,
  ),
  // The rewind swaps two faces with identical descriptors but different sources.
  "/rewind-swap-face": page(
    "",
    `<p style="font:32px Swap, serif">the face changes during the burst</p><script>{` +
      ` const idle = new FontFace("Swap", "url(/font/late-swap.ttf)");` +
      ` const loaded = new FontFace("Swap", "url(/font/ok-swap.ttf)");` +
      ` document.fonts.add(idle); document.fonts.add(loaded); void loaded.load();` +
      ` const g = document.getAnimations.bind(document); let n = 0;` +
      ` document.getAnimations = () => { if (++n === 2) document.fonts.delete(loaded); return g(); }; }</script>`,
  ),
  // The rewind registers a face from bytes, already loaded and never used: not a load the capture began,
  // even though an idle declared face has the very same description.
  "/registered": page(
    `@font-face{font-family:Extra;src:url(/font/ok-idle.ttf) format("truetype")}`,
    `<p>a face registered from bytes</p><script>{ let buf; fetch("/font/ok-bytes.ttf").then((r) => r.arrayBuffer()).then((b) => { buf = b; });` +
      ` const g = document.getAnimations.bind(document); let n = 0;` +
      ` document.getAnimations = () => { if (++n === 2 && buf) document.fonts.add(new FontFace("Extra", buf)); return g(); }; }</script>`,
  ),
  // Chromium renders this 300 choices page even with a Location header.
  "/choices": page(face(`url(/font/stall-choices.ttf) format("truetype")`), `<p class="w">pick one</p>`),
  "/http-fail": page(face(`url(/font/404.ttf) format("truetype")`), `<p class="w">font answers 404</p>`),
  "/junk": page(face(`url(/font/junk.ttf) format("truetype")`), `<p class="w">font bytes do not parse</p>`),
  "/css-fail": page("", `<p class="w">stylesheet answers 404</p>`).replace(
    "<style>",
    `<link rel="stylesheet" href="/css/fonts.css?token=do-not-print"><style>`,
  ),
  "/unused": page(face(`url(/font/ok-unused.ttf) format("truetype")`), `<p>declared face, never used</p>`),
  "/alt": page(
    face(`url(/font/404-first.ttf) format("truetype"), url(/font/ok-second.ttf) format("truetype")`),
    `<p class="w">second source loads</p>`,
  ),
  "/system": `<!doctype html><title>t</title><body style="font:20px sans-serif"><p>system fonts only</p></body>`,
  "/healthy": page(face(`url(/font/ok.ttf) format("truetype")`), `<p class="w">web font loads at once</p>`),
};
const NOTED = [
  "/stall",
  "/choices",
  "/stall-late",
  "/http-fail",
  "/junk",
  "/css-fail",
  "/rewind-font",
  "/rewind-new-face",
  "/rewind-swap-face",
];
const MOTION_ONLY = ["/rewind-font", "/rewind-new-face", "/rewind-swap-face"];

let notes = { rc: null as number | null, out: "", rows: [] as Row[], motion: [] as MotionRow[], port: 0 };
before(async () => {
  if (skip) return;
  const s = createServer((q, r) => {
    const url = q.url ?? "/";
    if (url.startsWith("/font/")) return serveFont(url.slice(6), r, 225);
    if (url.startsWith("/css/")) {
      r.writeHead(404);
      r.end();
      return;
    }
    const html = ROUTES[url];
    if (url === "/choices") r.setHeader("location", "/healthy");
    r.writeHead(html ? (url === "/choices" ? 300 : 200) : 404, { "content-type": "text/html" });
    r.end(html ?? "no such page");
  });
  const port = await listen(s);
  const shots = join(tmp, "shots");
  try {
    const r = await run(
      [
        "--url",
        `http://127.0.0.1:${port}`,
        "--repo-slug",
        "t",
        "--run-id",
        "notes",
        "--pages",
        Object.keys(ROUTES).join(" "),
        "--viewports",
        "390",
      ],
      { QA_SHOTS_ROOT: shots, QA_FONT_WAIT_MS: "1500" },
    );
    const dir = join(shots, "t", "notes");
    const read = <T>(f: string): T[] => (existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as T[]) : []);
    notes = {
      ...r,
      rows: read<Row>(join(dir, "manifest.json")),
      motion: read<MotionRow>(join(dir, "motion", "manifest.json")),
      port,
    };
  } finally {
    s.closeAllConnections();
    s.close();
  }
});

const still = (route: string) => notes.rows.find((m) => m.route === route);
const motionOf = (route: string) => notes.motion.find((m) => m.route === route);
const kinds = (ns: Note[] | undefined) => (ns ?? []).map((n) => `${n.phase} ${n.kind} ${n.family ?? n.origin ?? ""}`);

test("every page is shot and the run exits 0 whatever its fonts did", () => {
  assert.equal(notes.rc, 0, notes.out);
  for (const route of Object.keys(ROUTES)) {
    const m = still(route);
    assert.ok(m && existsSync(m.path), `no still for ${route}: ${notes.out}`);
    assert.equal(motionOf(route)?.error, undefined, `${route}'s motion capture failed: ${notes.out}`);
    assert.equal(motionOf(route)?.frames?.length, 4, `${route} has no motion frames`);
  }
});

test("a font that never arrives is a timeout in both phases, not a hung shot", () => {
  for (const route of ["/stall", "/stall-late"]) {
    assert.deepEqual(kinds(motionOf(route)?.fontNotes), ["motion timeout QAFix"], route);
    assert.deepEqual(kinds(still(route)?.fontNotes), ["still timeout QAFix"], route);
  }
});

test("a page held from going network-idle by a stalled font keeps its own status, and says so", () => {
  assert.equal(still("/stall")?.status, 200, notes.out);
  assert.equal(still("/choices")?.status, 300, notes.out);
  assert.deepEqual(kinds(still("/choices")?.fontNotes), ["still timeout QAFix"]);
  assert.match(notes.out, /screenshot: \/stall @390 — answered 200 but never went network-idle; shot as it stands/);
});

test("a font that answers 404, or whose bytes do not parse, is a failed face in both phases", () => {
  for (const route of ["/http-fail", "/junk"]) {
    assert.deepEqual(kinds(motionOf(route)?.fontNotes), ["motion face-error QAFix"], route);
    assert.deepEqual(kinds(still(route)?.fontNotes), ["still face-error QAFix"], route);
  }
});

test("a stylesheet that fails is noted by its origin and reason, with no path or query", () => {
  const origin = `http://127.0.0.1:${notes.port}`;
  assert.deepEqual(kinds(motionOf("/css-fail")?.fontNotes), [`motion stylesheet-error ${origin}`]);
  assert.deepEqual(kinds(still("/css-fail")?.fontNotes), [`still stylesheet-error ${origin}`]);
  assert.match(still("/css-fail")?.fontNotes?.[0]?.reason ?? "", /HTTP 404/);
  assert.doesNotMatch(notes.out, /do-not-print|fonts\.css/);
  assert.doesNotMatch(JSON.stringify(notes.rows), /do-not-print|fonts\.css/);
});

test("a face the rewind brings into use, declared or newly added, is unverified on the motion only", () => {
  assert.deepEqual(kinds(motionOf("/rewind-font")?.fontNotes), ["motion unverified QAFix"]);
  assert.equal(still("/rewind-font")?.fontNotes, undefined);
  assert.deepEqual(kinds(motionOf("/rewind-new-face")?.fontNotes), ["motion unverified Late"]);
  assert.equal(still("/rewind-new-face")?.fontNotes, undefined);
});

test("the rewind can start loading an idle face even if another face with the same descriptors was loaded", () => {
  assert.deepEqual(kinds(motionOf("/rewind-swap-face")?.fontNotes), ["motion unverified Swap"]);
  assert.equal(still("/rewind-swap-face")?.fontNotes, undefined);
});

test("an unused face, a recovered second source, a face registered from bytes, system fonts and a healthy font carry no note", () => {
  for (const route of ["/unused", "/alt", "/registered", "/system", "/healthy"]) {
    assert.equal(still(route)?.fontNotes, undefined, `${route}: ${JSON.stringify(still(route)?.fontNotes)}`);
    assert.equal(motionOf(route)?.fontNotes, undefined, `${route}: ${JSON.stringify(motionOf(route)?.fontNotes)}`);
  }
});

test("the run prints one font line per noted route, width and phase", () => {
  const lines = notes.out.split("\n").filter((l) => l.startsWith("font: "));
  const expected = NOTED.flatMap((r) =>
    MOTION_ONLY.includes(r) ? [`font: ${r} @390 motion`] : [`font: ${r} @390 motion`, `font: ${r} @390 still`],
  );
  assert.deepEqual(lines.map((l) => l.split(" — ")[0]).sort(), expected.sort(), notes.out);
  for (const l of lines) assert.match(l, /typography may differ/, l);
});

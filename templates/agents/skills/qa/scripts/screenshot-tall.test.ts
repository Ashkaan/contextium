#!/usr/bin/env -S node --experimental-strip-types
// screenshot-tall.test.ts — a tall page's parts reach its foot, and a run
// whose parts may not reach it says so.
//
// Why this exists: a long review page was shot at 1440 in four parts, and the last
// part ended at a heading with its row missing, while a live browser showed the
// row. The cause: Chromium's capture of anything below the viewport
// (`captureBeyondViewport`, which Playwright asks for on a full-page shot)
// lays the page out again, and every line that mixes the body font with a
// `monospace` fallback came back 1px taller. The page grew 101px after
// screenshot.ts had measured it, so the parts were cut 101px short of its foot.
//
// screenshot.ts is a program and is spawned. Each fixture page is served
// locally at 1440:
//   /mono      the cause: 200 rows of 12px/16px text holding a ui-monospace
//              span, a "Reviewed" heading, then a 60px magenta foot row
//   /plain     a tall page with no rail: blue blocks across each part boundary
//   /rail      a tall page in an app shell (a sticky 100dvh side rail)
//   /exact     exactly 3,000px: one shot      /over   3,001px: two parts
//   /huge      30,000px: ten parts
//   /throws    documentElement.scrollHeight throws from its first read
//   /grow /shrink   the page changes by 400px right after it is measured
//   /stable    a 5,000px page that does not change
//   /flaky     the height read throws after the first
//   /counted   a 5,000px page whose scrollHeight getter tells the server each
//              time it runs: the reads after the parts use the browser's layout
//              metrics, which run none of the page's script, so the one read
//              that measures the page is the only one
//
// Skips without Playwright or ImageMagick. A test run
// never installs anything: QA_NO_INSTALL=1 keeps the first-use installs off.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/screenshot-tall.test.ts

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import { qaPlaywrightNodeModules } from "./lib.ts";
import { CHILD_LIMIT_MS } from "../../../packages/test-limits/test-limits.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

process.env.QA_NO_INSTALL = "1";
const skip =
  qaPlaywrightNodeModules() === undefined
    ? "no Playwright with an installed chromium"
    : spawnSync("sh", ["-c", "command -v magick"]).status !== 0
      ? "no ImageMagick"
      : false;
/** Every case here needs the browser, so every case skips without one. */
const test = (name: string, fn: () => void | Promise<void>) => nodeTest(name, { skip }, fn);
const WIDTH = 1440;
const PART_MAX = 3_000;
const FOOT = 60;
const MAGENTA = /^FF00FF/i;
const BLUE = /^0000FF/i;

/** A dark bar whose width differs per page, so no two routes shoot alike and none is blank. */
const bar = (n: number) => `<div style="height:40px;width:${100 + n * 37}px;background:#202020"></div>`;
const foot = `<div style="height:${FOOT}px;position:relative"><i style="position:absolute;left:300px;top:0;width:900px;height:${FOOT}px;background:#ff00ff"></i></div>`;
const head = (style = "") =>
  `<!doctype html><title>t</title><meta name="viewport" content="width=device-width">` +
  `<style>body{margin:0;background:#fff;font-family:system-ui,sans-serif}${style}</style><body>`;
/** A page of `height` px: a bar, filler, then the magenta foot row ending at the page's last pixel. */
const plainPage = (n: number, height: number, extra = "") =>
  `${head()}${extra}${bar(n)}<div style="height:${height - 40 - FOOT}px;position:relative">${boundaries(height)}</div>${foot}`;
/** Blue 40px blocks straddling each part boundary, 20px above it and 20px below. */
function boundaries(height: number): string {
  let s = "";
  for (let y = PART_MAX; y < height - FOOT; y += PART_MAX)
    s += `<i style="position:absolute;left:40px;top:${y - 20 - 40}px;width:40px;height:40px;background:#0000ff"></i>`;
  return s;
}
/** A getter on documentElement.scrollHeight that answers the real height, and on its first read runs `first`, on later reads `later`. */
const heightHook = (first: string, later: string) =>
  `<script>(()=>{const real=Object.getOwnPropertyDescriptor(Element.prototype,"scrollHeight").get;let n=0;` +
  `Object.defineProperty(document.documentElement,"scrollHeight",{configurable:true,get(){n++;` +
  `if(n===1){${first}}else{${later}}return real.call(this);}});})();</script>`;
/** Asks the server for GETTER_RAN and waits for its answer, so no run of the getter goes unrecorded. */
const GETTER_RAN = "/getter-ran";
const TELL = `const x=new XMLHttpRequest();x.open("GET","${GETTER_RAN}",false);x.send();`;
const grower = (px: number) =>
  `queueMicrotask(()=>{const d=document.createElement("div");d.style.height="${px}px";document.body.insertBefore(d,document.body.firstChild);});`;

const MONO_ROWS = 200;
const PAGES: Record<string, string> = {
  "/mono":
    head(
      ".row{border-bottom:1px solid #ddd;padding:8px 16px}p.meta{font-size:12px;line-height:16px;margin:0}" +
        ".mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}",
    ) +
    bar(1) +
    Array.from(
      { length: MONO_ROWS },
      (_, i) =>
        `<div class="row"><b>Ticket ${i}</b><p class="meta"><span class="mono">CASE-${String(i).padStart(12, "0")}</span> · Person</p></div>`,
    ).join("") +
    `<h2 style="margin:24px 16px 8px">Reviewed 1</h2>${foot}`,
  "/plain": plainPage(2, 10_526),
  "/rail":
    head(
      ".shell{min-height:100dvh;display:grid;grid-template-columns:288px 1fr}" +
        ".nav{position:sticky;top:0;height:100dvh;background:#1d2b4f}",
    ) +
    `<div class="shell"><nav class="nav"></nav><main>${bar(3)}<div style="height:${10_526 - 40 - FOOT}px"></div>${foot}</main></div>`,
  "/exact": plainPage(4, 3_000),
  "/over": plainPage(5, 3_001),
  "/huge": plainPage(6, 30_000),
  "/throws": plainPage(7, 5_000, heightHook('throw new Error("no height");', 'throw new Error("no height");')),
  "/grow": plainPage(8, 5_000, heightHook(grower(400), "")),
  "/shrink": plainPage(
    9,
    5_000,
    `<div id="gone" style="height:400px"></div>${heightHook('queueMicrotask(()=>document.getElementById("gone").remove());', "")}`,
  ),
  "/stable": plainPage(10, 5_000),
  "/flaky": plainPage(11, 5_000, heightHook("", 'throw new Error("no height");')),
  "/counted": plainPage(12, 5_000, heightHook(TELL, TELL)),
};

// This suite's browsers keep their shared-memory files in TMPDIR, and Chromium can leave one at exit;
// the suite, the programs it starts and their browsers all write in a folder it removes.
const tmp = mkdtempSync(join(tmpdir(), "qa-tall-"));
process.env.TMPDIR = tmp;
after(() => rmSync(tmp, { recursive: true, force: true }));

function run(args: string[], env: NodeJS.ProcessEnv): Promise<{ rc: number | null; out: string; err: string }> {
  return new Promise((res) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", join(SCRIPT_DIR, "screenshot.ts"), ...args], {
      env: { ...process.env, ...env },
      timeout: CHILD_LIMIT_MS,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.on("close", (rc) => res({ rc, out, err }));
  });
}

type Row = { route: string; path: string; rows: number; heightNote?: string };
let main = { rc: null as number | null, out: "", err: "" };
let manifest: Row[] = [];
let getterRuns = 0;

/** One run over every page, shared by every case. */
before(async () => {
  if (skip) return;
  const s = createServer((q, r) => {
    if (q.url === GETTER_RAN) {
      getterRuns++;
      return void r.end();
    }
    const page = PAGES[(q.url ?? "/").split("?")[0] ?? "/"];
    r.writeHead(page ? 200 : 404, { "content-type": "text/html" });
    r.end(page ?? "not found");
  });
  await new Promise<void>((res) => s.listen(0, "127.0.0.1", () => res()));
  const a = s.address();
  const url = `http://127.0.0.1:${typeof a === "object" && a !== null ? a.port : 0}`;
  const shots = join(tmp, "shots");
  const args = (id: string, pages: string) => [
    "--url",
    url,
    "--repo-slug",
    "t",
    "--run-id",
    id,
    "--pages",
    pages,
    "--viewports",
    String(WIDTH),
    "--no-motion",
  ];
  try {
    main = await run(args("tall", Object.keys(PAGES).join(" ")), { QA_SHOTS_ROOT: shots });
    manifest = JSON.parse(readFileSync(join(shots, "t", "tall", "manifest.json"), "utf8")) as Row[];
  } finally {
    s.close();
  }
});

const rowsOf = (route: string) => manifest.filter((m) => m.route === route);
const pngHeight = (f: string) => Number(execFileSync("magick", ["identify", "-format", "%h", f], { encoding: "utf8" }));
const pixel = (f: string, x: number, y: number) =>
  execFileSync("magick", [f, "-format", `%[hex:p{${x},${y}}]`, "info:"], { encoding: "utf8" });
const heightLines = (text: string) => text.split("\n").filter((l) => l.startsWith("height: "));

test("the run exits 0", () => assert.equal(main.rc, 0, main.err));

/** The magenta foot row is in the last part's last rows: the parts reach the page's foot. */
function assertFoot(route: string): void {
  const rows = rowsOf(route);
  const last = rows.at(-1);
  assert.ok(last, `no shot of ${route}`);
  const h = pngHeight(last.path);
  const p = pixel(last.path, 700, h - 10);
  assert.match(
    p,
    MAGENTA,
    `${route}: the last part (${rows.length} of ${rows.length}, ${h}px) ends in #${p}, not the magenta foot row: the last row is missing from the shot`,
  );
  // The band is the foot row whole and ends on the last row: the parts stop exactly at the page's foot.
  assert.match(pixel(last.path, 700, h - 1), MAGENTA, `${route}: the last part's last row is not the foot`);
  assert.match(pixel(last.path, 700, h - FOOT), MAGENTA, `${route}: the foot row is cut short`);
  assert.doesNotMatch(pixel(last.path, 700, h - FOOT - 1), MAGENTA, `${route}: the foot band is taller than its row`);
}

test("the cause: a page of mixed-font lines that grows when captured shows its last row in its last part", () =>
  assertFoot("/mono"));
test("a plain tall page shows its foot in its last part", () => assertFoot("/plain"));
test("a tall page in a sticky 100dvh shell shows its foot in its last part", () => assertFoot("/rail"));

test("each part's rows are its PNG's real height, and they sum to the page's height", () => {
  for (const [route, height] of [
    ["/plain", 10_526],
    ["/rail", 10_526],
    ["/huge", 30_000],
    ["/stable", 5_000],
    ["/mono", null],
  ] as const) {
    const rows = rowsOf(route);
    for (const m of rows)
      assert.equal(m.rows, pngHeight(m.path), `${m.path}: rows ${m.rows}, PNG ${pngHeight(m.path)}px`);
    // /mono's height is whatever the capture's layout makes it; assertFoot pins that its parts end at its foot.
    if (height === null) continue;
    assert.equal(
      rows.reduce((n, m) => n + m.rows, 0),
      height,
      `${route}: parts sum to ${rows.map((m) => m.rows).join("+")}`,
    );
  }
});

test("a block across each part boundary shows its top half in one part and its bottom half in the next", () => {
  const rows = rowsOf("/plain");
  assert.equal(rows.length, 4, JSON.stringify(rows.map((m) => m.rows)));
  for (let k = 0; k + 1 < rows.length; k++) {
    const above = rows[k]?.path ?? "";
    const below = rows[k + 1]?.path ?? "";
    assert.match(pixel(above, 60, PART_MAX - 10), BLUE, `part ${k + 1} lacks the block's top half`);
    assert.doesNotMatch(pixel(above, 60, PART_MAX - 30), BLUE, `part ${k + 1} has the block too high`);
    assert.match(pixel(below, 60, 10), BLUE, `part ${k + 2} lacks the block's bottom half`);
    assert.doesNotMatch(pixel(below, 60, 30), BLUE, `part ${k + 2} has the block too low`);
  }
});

test("a page exactly 3,000px tall is one shot with no -part suffix", () => {
  const rows = rowsOf("/exact");
  assert.equal(rows.length, 1);
  assert.match(rows[0]?.path ?? "", /-1440\.png$/);
  assert.equal(rows[0]?.rows, 3_000);
});

test("a page 3,001px tall is two parts, the last 1px tall", () => {
  const rows = rowsOf("/over");
  assert.deepEqual(
    rows.map((m) => m.rows),
    [3_000, 1],
  );
  assert.match(rows[1]?.path ?? "", /-1440-part2\.png$/);
  assert.equal(pngHeight(rows[1]?.path ?? ""), 1);
});

test("a 30,000px page is ten parts with its foot in the tenth", () => {
  assert.equal(rowsOf("/huge").length, 10);
  assertFoot("/huge");
});

test("a page whose height cannot be read is shot whole, with no height note", () => {
  const rows = rowsOf("/throws");
  assert.equal(rows.length, 1);
  assert.match(rows[0]?.path ?? "", /-1440\.png$/);
  assert.equal(rows[0]?.heightNote, undefined);
  assert.deepEqual(
    heightLines(main.err).filter((l) => l.includes("/throws")),
    [],
  );
});

test("a page that grows 400px after it is measured: one height line naming both heights, a note on every part", () => {
  const lines = heightLines(main.err).filter((l) => l.startsWith("height: /grow @1440"));
  assert.equal(lines.length, 1, main.err);
  assert.match(lines[0] ?? "", /5000px/);
  assert.match(lines[0] ?? "", /5400px/);
  const rows = rowsOf("/grow");
  assert.ok(rows.length >= 2);
  for (const m of rows) assert.match(m.heightNote ?? "", /5000px.*5400px/, m.path);
});

test("a page that shrinks 400px after it is measured: one height line naming both heights, a note on every part", () => {
  const lines = heightLines(main.err).filter((l) => l.startsWith("height: /shrink @1440"));
  assert.equal(lines.length, 1, main.err);
  assert.match(lines[0] ?? "", /5400px/);
  assert.match(lines[0] ?? "", /5000px/);
  for (const m of rowsOf("/shrink")) assert.match(m.heightNote ?? "", /5400px.*5000px/, m.path);
});

test("a page whose height does not change: no height line and no note", () => {
  assert.deepEqual(
    heightLines(main.err).filter((l) => l.includes("/stable") || l.includes("/plain") || l.includes("/huge")),
    [],
  );
  for (const route of ["/stable", "/plain", "/rail", "/huge", "/exact", "/over", "/mono"])
    for (const m of rowsOf(route)) assert.equal(m.heightNote, undefined, `${m.path}: ${m.heightNote}`);
});

test("a height read that throws after measurement: no height line and no note", () => {
  assert.deepEqual(
    heightLines(main.err).filter((l) => l.includes("/flaky")),
    [],
  );
  for (const m of rowsOf("/flaky")) assert.equal(m.heightNote, undefined, m.path);
});

test("the reads after the parts run none of the page's script: its getter ran once, for the measurement", () => {
  const rows = rowsOf("/counted");
  assert.equal(rows.length, 2, JSON.stringify(rows));
  for (const m of rows) assert.equal(m.heightNote, undefined, m.heightNote);
  assert.equal(getterRuns, 1);
});

#!/usr/bin/env -S node --experimental-strip-types
// screenshot-growing.test.ts — a list that adds rows as it is scrolled is shot
// with every row drawn, and one with no end stops at the same place every time.
//
// Why this exists: a list page adds rows each time its end comes into view, and a
// walk that scrolls the page before its shot can leave before they arrive. A reviewer was then handed about 2,700px of blank rows, and the same page
// came back as 13 parts once and 23 the next time.
//
// screenshot.ts is a program and is spawned. Each case serves one page locally
// and shoots it at 390. A list page is a 100px header, 40 rows of 100px, and a
// 20px marker whose coming into view adds the next batch; each row is
// `content-visibility: auto` with a 60px estimate and holds a green block, so
// a row that is missing or not drawn has no green at its middle.
//
// Skips without Playwright or ImageMagick. A test run
// never installs anything: QA_NO_INSTALL=1 keeps the first-use installs off.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/screenshot-growing.test.ts

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS } from "../../../packages/test-limits/test-limits.ts";
import { qaPlaywrightNodeModules } from "./lib.ts";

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
const HEADER = 100;
const ROW = 100;
const MARKER = 20;
const FIRST = 40;
/** How far past its opening height a page is shot (GROWTH_MAX in screenshot.ts). */
const GROWTH = 9_000;
const listHeight = (rows: number) => HEADER + rows * ROW + MARKER;
const OPENING = listHeight(FIRST);

// This suite's browsers keep their shared-memory files in TMPDIR, and Chromium can leave one at exit;
// the suite, the programs it starts and their browsers all write in a folder it removes.
const tmp = mkdtempSync(join(tmpdir(), "qa-growing-"));
process.env.TMPDIR = tmp;
after(() => rmSync(tmp, { recursive: true, force: true }));
const SHOTS = join(tmp, "shots");

const png = (size: string, colour: string) =>
  skip ? Buffer.alloc(0) : execFileSync("magick", ["-size", size, `xc:${colour}`, "png:-"]);
const PICTURES: Record<string, { bytes: Buffer; late: number }> = {
  "/late.png": { bytes: png("20x20", "#ff0000"), late: 3000 },
  "/row.png": { bytes: png("200x60", "#00ff00"), late: 4000 },
};

/** A list page. `script` sees add(n), which appends n rows, and atEnd(fn), which runs fn each time the marker comes into view. */
const listPage = (script: string, style = "") =>
  `<!doctype html><title>t</title><meta name="viewport" content="width=device-width"><style>body{margin:0;background:#fff}` +
  `header{height:${HEADER}px;position:relative;overflow:hidden}header b{display:block;width:200px;height:40px;background:#202020}` +
  `header img{position:absolute;right:0;top:0}.row{content-visibility:auto;contain-intrinsic-size:0 60px}` +
  `.row div{height:${ROW}px;position:relative}.row i{position:absolute;left:40px;top:20px;width:200px;height:60px;background:#00ff00}` +
  `#end{height:${MARKER}px}${style}</style><body><header><b></b></header><div id="list"></div><div id="end"></div><script>` +
  `const list=document.getElementById("list"),end=document.getElementById("end");` +
  `const add=(n)=>{for(let k=0;k<n;k++){const r=document.createElement("div");r.className="row";r.innerHTML="<div><i></i></div>";list.append(r);}};` +
  `const atEnd=(fn)=>new IntersectionObserver((es)=>{if(es.some((e)=>e.isIntersecting))fn();}).observe(end);` +
  `add(${FIRST});${script}</script></body>`;
/** Batches of these sizes, each added `late` ms after the marker is reached; the last repeats without end when `endless`. */
const batches = (sizes: number[], endless = false) =>
  `const sizes=${JSON.stringify(sizes)};let at=0,busy=false;atEnd(()=>{if(busy)return;` +
  `const n=${endless ? "sizes[at%sizes.length]" : "sizes[at]"};if(!n)return;at++;busy=true;setTimeout(()=>{busy=false;add(n);},400);});`;
const ENDLESS = batches([30, 100, 60], true);
/** Each row added after the page opened shows a picture that takes 4s. */
const rowPictures = (lazy: boolean) =>
  `new MutationObserver((ms)=>{for(const m of ms)for(const n of m.addedNodes){const i=new Image(200,60);` +
  `${lazy ? 'i.loading="lazy";' : ""}i.src="/row.png";const b=n.querySelector("i");b.style.background="none";b.append(i);}}).observe(list,{childList:true});`;

const PAGES: Record<string, string> = {
  "/late": listPage(batches([30, 50])),
  "/network": listPage(
    `const sizes=[30,50];let busy=false;atEnd(async()=>{if(busy||sizes.length===0)return;busy=true;` +
      `await(await fetch("/slow")).text();setTimeout(()=>{busy=false;add(sizes.shift());},300);});`,
  ),
  "/endless": listPage(ENDLESS),
  // No end, 200 rows a time with no delay: one batch passes the limit. A row's picture is asked for only once
  // the row has been scrolled into view, and takes 4s. It opens with 43 rows, so its marker is first seen on
  // the walk's last step, which would otherwise carry on past the first of the new rows.
  "/endless-pictures": listPage(
    `const io=new IntersectionObserver((es)=>{for(const e of es)if(e.isIntersecting){io.unobserve(e.target);` +
      `const i=new Image(200,60);i.src="/row.png";e.target.querySelector("i").append(i);}});` +
      `new MutationObserver((ms)=>{for(const m of ms)for(const n of m.addedNodes)io.observe(n);}).observe(list,{childList:true});` +
      `for(const r of list.children)io.observe(r);add(3);atEnd(()=>add(200));`,
    `.row i{background:none}.row img{display:block}`,
  ),
  "/never": listPage(`let asked=false;atEnd(()=>{if(!asked){asked=true;fetch("/held");}});`),
  // As /never, and the page draws no frame, so the wait at the foot never comes back by itself.
  "/never-frame": listPage(
    `let asked=false;atEnd(()=>{if(!asked){asked=true;fetch("/held");window.requestAnimationFrame=()=>0;}});`,
  ),
  // The same, but the request starts while the wait at the foot is already stuck on a frame.
  "/never-frame-late": listPage(
    `let asked=false;atEnd(()=>{if(!asked){asked=true;window.requestAnimationFrame=()=>0;setTimeout(()=>fetch("/held"),800);}});`,
  ),
  "/tall": `<!doctype html><title>t</title><body style="margin:0;background:#fff"><div style="height:15000px;background:linear-gradient(#202020,#e0e0e0)"></div></body>`,
  "/sections":
    `<!doctype html><title>t</title><style>body{margin:0;background:#fff}section{content-visibility:auto;contain-intrinsic-size:0 10px}` +
    `header{height:4000px;background:#202020}div{height:1000px;position:relative}i{position:absolute;left:40px;top:20px;width:200px;height:960px;background:#00ff00}</style><body><header></header>${"<section><div><i></i></div></section>".repeat(20)}</body>`,
  "/creeping": listPage(
    `let on=false;atEnd(()=>{if(on)return;on=true;setInterval(()=>{const d=document.createElement("div");d.style.height="10px";list.append(d);},100);});`,
  ),
  // The first main-world read of scrollHeight is the capture measuring the page; from then on the page asks the server whether the first part is on disk.
  "/empties": listPage(
    `${ENDLESS}const real=Object.getOwnPropertyDescriptor(Element.prototype,"scrollHeight").get;let read=false;` +
      `Object.defineProperty(document.documentElement,"scrollHeight",{configurable:true,get(){if(!read){read=true;` +
      `const ask=async()=>{if((await(await fetch("/part1")).text())==="yes")list.replaceChildren();else setTimeout(ask,20);};ask();}return real.call(this);}});`,
  ),
  "/hangs": listPage(
    `let busy=false;atEnd(()=>{if(busy)return;busy=true;const t=Date.now();while(Date.now()-t<6000){}setTimeout(()=>{busy=false;add(30);},0);});`,
  ),
  "/hangs-for-good": listPage(`atEnd(()=>{for(;;);});`),
  "/image-wait": listPage(lateWithImage(10)),
  "/image-wait-long": listPage(lateWithImage(120)),
  // As /image-wait, and each of the late rows shows a picture that takes 4s.
  "/image-wait-pictures": listPage(`${lateWithImage(10)}${rowPictures(false)}`, `.row img{display:block}`),
  // Rows with lazy pictures arrive while an image is decoded for the second time, the capture's last wait. That
  // decoding takes 7s of the 10s, so the pictures' own 4s fit only if they load meanwhile.
  "/image-decode": listPage(
    `const i=new Image(20,20);i.src="/late.png";document.querySelector("header").append(i);let n=0;` +
      `HTMLImageElement.prototype.decode=()=>{if(++n===2)setTimeout(()=>add(10),20);return new Promise((r)=>setTimeout(r,n===2?7000:500));};` +
      rowPictures(true),
    `.row img{display:block}`,
  ),
  // And lazy ones, behind an image that never arrives.
  "/image-held": listPage(`${lateWithImage(10, "/held")}${rowPictures(true)}`, `.row img{display:block}`),
};
/** At the foot, once: an image the server holds for 3s, and `n` rows from a timer 2s later. */
function lateWithImage(n: number, src = "/late.png"): string {
  return `let once=false;atEnd(()=>{if(once)return;once=true;const i=new Image(20,20);i.src="${src}";document.querySelector("header").append(i);setTimeout(()=>add(${n}),2000);});`;
}

let base = "";
const server = createServer((q, r) => {
  const path = (q.url ?? "/").split("?")[0] ?? "/";
  if (path === "/held") return; // never answered
  if (path === "/slow") return void setTimeout(() => r.end("ok"), 1200);
  if (path === "/part1") {
    const dir = join(SHOTS, "t", "empties");
    return void r.end(existsSync(dir) && readdirSync(dir).some((f) => f.endsWith("-part1.png")) ? "yes" : "no");
  }
  const picture = PICTURES[path];
  if (picture)
    return void setTimeout(() => {
      r.writeHead(200, { "content-type": "image/png" });
      r.end(picture.bytes);
    }, picture.late);
  const page = PAGES[path];
  r.writeHead(page ? 200 : 404, { "content-type": "text/html" });
  r.end(page ?? "not found");
});
before(async () => {
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res()));
  const a = server.address();
  base = `http://127.0.0.1:${typeof a === "object" && a !== null ? a.port : 0}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

interface Row {
  path: string;
  rows: number;
  heightNote?: string;
  listNote?: string;
}
interface Shot {
  rc: number | null;
  err: string;
  parts: Row[];
  /** The rows the parts cover together. */
  total: number;
  lists: string[];
  heights: string[];
}
async function capture(
  id: string,
  route: string,
  env: NodeJS.ProcessEnv = {},
  motion = false,
): Promise<{ rc: number | null; err: string }> {
  const args = ["--url", base, "--repo-slug", "t", "--run-id", id, "--pages", route, "--viewports", "390"];
  return new Promise((res) => {
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", join(SCRIPT_DIR, "screenshot.ts"), ...args, ...(motion ? [] : ["--no-motion"])],
      { env: { ...process.env, QA_SHOTS_ROOT: SHOTS, ...env }, timeout: CHILD_LIMIT_MS },
    );
    let text = "";
    child.stdout.resume();
    child.stderr.on("data", (d) => {
      text += d;
    });
    child.on("close", (code) => res({ rc: code, err: text }));
  });
}
async function shoot(id: string, route: string, env: NodeJS.ProcessEnv = {}, motion = false): Promise<Shot> {
  const { rc, err } = await capture(id, route, env, motion);
  assert.equal(rc, 0, err);
  const parts = JSON.parse(readFileSync(join(SHOTS, "t", id, "manifest.json"), "utf8")) as Row[];
  const lines = (word: string) => err.split("\n").filter((l) => l.startsWith(`${word}: `));
  return {
    rc,
    err,
    parts,
    total: parts.reduce((n, p) => n + p.rows, 0),
    lists: lines("list"),
    heights: lines("height"),
  };
}

/** The colour at x=100 of every pixel row of the still, its parts joined top to bottom. */
function column(parts: Row[]): string[] {
  return parts.flatMap((p) => {
    const rgb = execFileSync("magick", [p.path, "-crop", `1x${p.rows}+100+0`, "+repage", "-depth", "8", "rgb:-"], {
      maxBuffer: 1 << 24,
    });
    return Array.from({ length: rgb.length / 3 }, (_, i) => rgb.subarray(i * 3, i * 3 + 3).toString("hex"));
  });
}
/** Every one of the list's first `n` rows shows its green block at its middle. */
function assertRowsDrawn(shot: Shot, n: number): void {
  const px = column(shot.parts);
  const blank = Array.from({ length: n }, (_, i) => i).filter((i) => px[HEADER + i * ROW + ROW / 2] !== "00ff00");
  assert.deepEqual(blank, [], `${blank.length} of ${n} rows are not drawn; the parts total ${shot.total}px`);
}
const notes = (shot: Shot) => [...new Set(shot.parts.map((p) => p.listNote))];
/** One `list:` line, and the same text on every part. */
function assertNoted(shot: Shot, route: string, says: RegExp, not?: RegExp): void {
  assert.equal(shot.lists.length, 1, shot.err);
  const text = (shot.lists[0] ?? "").replace(`list: ${route} @390 — `, "");
  assert.deepEqual(notes(shot), [text]);
  assert.match(text, says);
  if (not) assert.doesNotMatch(text, not);
}
function assertWhole(shot: Shot, height: number): void {
  assert.equal(shot.total, height, shot.err);
  assert.deepEqual(shot.lists, []);
  assert.deepEqual(notes(shot), [undefined]);
  assert.deepEqual(shot.heights, []);
}

test("(a) rows added 400ms after the list's end is reached are all drawn, to the end of the page", async () => {
  const shot = await shoot("late", "/late");
  assertRowsDrawn(shot, 120);
  assertWhole(shot, listHeight(120));
});

test("(b) rows drawn 300ms after a 1.2s answer are all drawn, to the end of the page", async () => {
  const shot = await shoot("network", "/network");
  assertRowsDrawn(shot, 120);
  assertWhole(shot, listHeight(120));
});

test("(c) a list with no end stops 9,000px below the opening height, the same in two runs, and says it was cut", async () => {
  const one = await shoot("endless1", "/endless");
  const two = await shoot("endless2", "/endless");
  assert.deepEqual(
    one.parts.map((p) => p.rows),
    [3000, 3000, 3000, 3000, OPENING + GROWTH - 12_000],
  );
  assert.deepEqual(
    two.parts.map((p) => p.rows),
    one.parts.map((p) => p.rows),
  );
  for (const shot of [one, two]) {
    assertRowsDrawn(shot, Math.floor((OPENING + GROWTH - HEADER) / ROW));
    assertNoted(
      shot,
      "/endless",
      new RegExp(`^cut: .*opened at ${OPENING}px, shown to ${OPENING + GROWTH}px`),
      /still loading/,
    );
    assert.deepEqual(shot.heights, []);
  }
});

test("(c) pictures a row asks for once scrolled into view are waited for, down to the cut", async () => {
  const shot = await shoot("pictures", "/endless-pictures");
  assert.equal(shot.total, listHeight(43) + GROWTH);
  assertRowsDrawn(shot, Math.floor((listHeight(43) + GROWTH - HEADER) / ROW));
});

test("(d) a request that never answers is waited for once, and the note says rows may still have been loading", async () => {
  const shot = await shoot("never", "/never", { QA_FOOT_WAIT_MS: "1500" });
  assert.equal(shot.total, OPENING);
  assertRowsDrawn(shot, FIRST);
  assertNoted(shot, "/never", /^still loading: .*1500ms/, /cut/);
});

test("(d) a request that never answers ends the wait on time even when the page draws no frame", async () => {
  const shot = await shoot("never-frame", "/never-frame", { QA_FOOT_WAIT_MS: "1000", QA_WALK_MAX_MS: "8000" });
  assertNoted(shot, "/never-frame", /^still loading: a request .*1000ms/, /cut|8000ms/);
});

test("(d) a request that starts while the page is already not drawing ends the wait on time too", async () => {
  const shot = await shoot("never-frame-late", "/never-frame-late", {
    QA_FOOT_WAIT_MS: "1000",
    QA_WALK_MAX_MS: "8000",
  });
  assertNoted(shot, "/never-frame-late", /^still loading: a request .*1000ms/, /cut|8000ms/);
});

test("(e) a 15,000px page that adds nothing is shot whole, with no note", async () => {
  assertWhole(await shoot("tall", "/tall"), 15_000);
});

test("(f) sections the browser estimated at 10px each are drawn before the opening height is read: shot whole", async () => {
  const shot = await shoot("sections", "/sections");
  assertWhole(shot, 24_000);
  const px = column(shot.parts);
  for (let i = 0; i < 20; i++) assert.equal(px[4000 + i * 1000 + 500], "00ff00", `section ${i + 1} is not drawn`);
});

test("(g) a page that keeps growing a little at a time is shot when the walk's time is up, and says so", async () => {
  const shot = await shoot("creeping", "/creeping", { QA_WALK_MAX_MS: "3000" });
  assertNoted(shot, "/creeping", /^still loading: .*3000ms/, /cut/);
});

test("(h) a cut list that empties itself after the first part is shot keeps that part, with a height line", async () => {
  const shot = await shoot("empties", "/empties");
  assert.equal(shot.heights.length, 1, shot.err);
  assert.match(shot.heights[0] ?? "", new RegExp(`cut from ${OPENING + GROWTH}px and the page measured 1600px`));
  for (const p of shot.parts) assert.ok(p.heightNote, p.path);
  // The note gives what was captured, not what was planned.
  assertNoted(shot, "/empties", new RegExp(`shown to ${shot.total}px`));
});

test("(i) a page that stops answering at its foot cannot hold the walk: no further step, and the note says so", async () => {
  const shot = await shoot("hangs", "/hangs", { QA_WALK_MAX_MS: "2000" });
  // A walk that went on once the page answered would have reached the marker again.
  assert.ok(shot.total <= listHeight(FIRST + 30), `the walk went on: ${shot.total}px`);
  assertNoted(shot, "/hangs", /^still loading: .*2000ms/, /cut/);
});

test("(i) a page that never answers again fails the run, naming the page, instead of holding it", async () => {
  const { rc, err } = await capture("hangs-for-good", "/hangs-for-good", { QA_WALK_MAX_MS: "2000" });
  assert.equal(rc, 1, err);
  assert.match(err, /\/hangs-for-good @390 — the page stopped answering/);
});

test("(j) rows that arrive while an image loads, after the walk, are drawn and in the parts", async () => {
  const shot = await shoot("image", "/image-wait");
  assertRowsDrawn(shot, FIRST + 10);
  assertWhole(shot, listHeight(FIRST + 10));
});

test("(j) pictures in rows that arrive during the image wait are waited for too", async () => {
  const shot = await shoot("image-pictures", "/image-wait-pictures");
  assertRowsDrawn(shot, FIRST + 10);
  assertWhole(shot, listHeight(FIRST + 10));
});

test("(j) a picture that never arrives does not hold up the lazy pictures of rows that arrive after it", async () => {
  const shot = await shoot("image-held", "/image-held");
  assertRowsDrawn(shot, FIRST + 10);
  assert.match(shot.err, /\/image-held @390 — 1 image\(s\) still loading after 10000ms/);
});

test("(j) lazy pictures in rows that arrive while an image is being decoded are waited for too", async () => {
  const shot = await shoot("image-decode", "/image-decode");
  assertRowsDrawn(shot, FIRST + 10);
  assertWhole(shot, listHeight(FIRST + 10));
});

test("(k) rows that arrive after the walk and pass the limit are cut there, with the note", async () => {
  const shot = await shoot("image-long", "/image-wait-long");
  assert.equal(shot.total, OPENING + GROWTH, shot.err);
  assertRowsDrawn(shot, Math.floor((OPENING + GROWTH - HEADER) / ROW));
  assertNoted(shot, "/image-wait-long", /^cut: /, /still loading/);
});

test("(l) with the motion burst on, late rows are all drawn too", async () => {
  const shot = await shoot("late-motion", "/late", {}, true);
  assertRowsDrawn(shot, 120);
  assertWhole(shot, listHeight(120));
});

#!/usr/bin/env -S node --experimental-strip-types
// screenshot-network-cut.test.ts — a page whose files were cut off while it
// loaded is captured again, and a capture that never came out whole says so.
//
// Why this exists: a container starting or stopping on a Docker host makes
// Chrome fail every request it has open. `/qa` shot a page as "This page could
// not be displayed" that way, and the review graded a working page P0.
//
// screenshot.ts is a program and is spawned, against a local server in real
// Chromium. The page below draws a red box saying "This page could not be
// displayed" when any of its files is missing, and a green one when all came.
// No test changes this machine's network: the server sends part of a file and
// closes the connection, which Chrome reports as ERR_CONTENT_LENGTH_MISMATCH,
// and NETWORK_CUT_TEST_ERROR counts that as the network change. A page's own
// address is dropped before any answer (ERR_EMPTY_RESPONSE), since one that
// answered in part has already become the page.
//
// Skips without Playwright, ImageMagick or the DejaVu Sans Mono font. A test run
// never installs anything: QA_NO_INSTALL=1 keeps the first-use installs off.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/screenshot-network-cut.test.ts

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, describe, test } from "node:test";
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
// This suite's browsers keep their shared-memory files in TMPDIR, and Chromium can leave one at exit;
// the suite, the programs it starts and their browsers all write in a folder it removes.
const TMP = mkdtempSync(join(tmpdir(), "qa-cut-"));
process.env.TMPDIR = TMP;
after(() => rmSync(TMP, { recursive: true, force: true }));
const SHOTS = join(TMP, "shots");

const FONT = skip ? Buffer.alloc(0) : readFileSync(FONT_FILE);
const IMAGE = skip ? Buffer.alloc(0) : execFileSync("magick", ["-size", "20x20", "xc:#ffffff", "png:-"]);

const CUT_FILE = "net::ERR_CONTENT_LENGTH_MISMATCH";
const CUT_ADDRESS = "net::ERR_EMPTY_RESPONSE";

/** The page: green once every one of its files has arrived, red until then and for good when one has not. */
const page = (o: { height?: number; foot?: string; extra?: string } = {}): string =>
  `<!doctype html><title>t</title><link rel="stylesheet" href="/s.css">` +
  `<style>body{margin:0;background:#c00000;color:#fff;font:20px sans-serif}` +
  `body.ok{background:#008000}#list div{height:500px}</style><body><p id="say">This page could not be displayed</p>` +
  `<img id="i" src="/i.png" width="20" height="20"><div style="height:${o.height ?? 800}px"></div><div id="list"></div><script src="/a.js"></script><script>` +
  `const wait=(ms)=>new Promise((r)=>setTimeout(r,ms));const i=document.getElementById("i");` +
  `const face=new FontFace("F","url(/f.ttf)");document.fonts.add(face);` +
  `Promise.all([` +
  `face.load().then(()=>true,()=>false),fetch("/data.json").then((r)=>r.json()).then((d)=>d.ok===true,()=>false),` +
  `new Promise((r)=>{if(i.complete)r(i.naturalWidth>0);i.onload=()=>r(true);i.onerror=()=>r(false);}),` +
  `new Promise((r)=>addEventListener("load",()=>r(window.fromScript===true&&getComputedStyle(document.documentElement).getPropertyValue("--sheet")==="1")))` +
  `]).then((all)=>{if(all.every(Boolean)){document.body.className="ok";document.getElementById("say").textContent="The working page";}});` +
  `${o.foot ?? ""}</script>${o.extra ?? ""}</body>`;
const FILES: Record<string, { type: string; body: Buffer }> = {
  "/s.css": { type: "text/css", body: Buffer.from(":root{--sheet:1}/* padding so that a part is a part */") },
  "/a.js": { type: "text/javascript", body: Buffer.from("window.fromScript=true;/* padding */") },
  "/f.ttf": { type: "font/ttf", body: FONT },
  "/i.png": { type: "image/png", body: IMAGE },
  "/data.json": { type: "application/json", body: Buffer.from('{"ok":true,"padding":"abcdefgh"}') },
  "/foot": { type: "text/plain", body: Buffer.from("the foot of the page") },
};

interface Site {
  /** The page's HTML for a load; `n` counts this route's loads from 1. */
  html?: (route: string, n: number) => string;
  /** Whether `path`, asked for during the nth load, is cut off. */
  cut?: (path: string, n: number) => boolean;
  /** Answers instead of everything above when it returns true. */
  answer?: (q: IncomingMessage, r: ServerResponse, path: string, n: number) => boolean;
}
interface Run {
  rc: number | null;
  out: string;
  err: string;
  dir: string;
  rows: {
    route: string;
    width: number;
    path: string;
    status: number;
    networkNote?: string;
    listNote?: string;
  }[];
  motion: { route: string; frames?: string[]; networkNote?: string }[];
  /** How often each route's own address was asked for. */
  loads: Record<string, number>;
  /** stderr's `network:` lines. */
  network: string[];
}

const listen = (s: Server): Promise<number> =>
  new Promise((res) =>
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      res(typeof a === "object" && a !== null ? a.port : 0);
    }),
  );
/** Sends a file's first bytes under its full length, then closes. */
function sendPart(r: ServerResponse, type: string, body: Buffer): void {
  r.writeHead(200, { "content-type": type, "content-length": body.length + 100, "access-control-allow-origin": "*" });
  r.write(body.subarray(0, 3));
  setTimeout(() => r.socket?.destroy(), 30);
}

let runs = 0;
async function shoot(
  site: Site,
  o: { pages?: string; args?: string[]; motion?: boolean; error?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<Run> {
  const id = `r${++runs}`;
  const pages = o.pages ?? "/";
  const routes = pages.split(" ");
  const loads: Record<string, number> = {};
  let n = 0;
  const server = createServer((q, r) => {
    r.setHeader("connection", "close");
    const path = (q.url ?? "/").split("?")[0] ?? "/";
    if (routes.includes(path)) n = loads[path] = (loads[path] ?? 0) + 1;
    if (site.answer?.(q, r, path, n)) return;
    if (site.cut?.(path, n)) {
      const f = FILES[path];
      if (f) sendPart(r, f.type, f.body);
      else r.socket?.destroy();
      return;
    }
    const f = FILES[path];
    if (f) {
      r.writeHead(200, { "content-type": f.type });
      r.end(f.body);
    } else if (routes.includes(path)) {
      r.writeHead(200, { "content-type": "text/html" });
      r.end(site.html?.(path, n) ?? page());
    } else {
      r.writeHead(404);
      r.end("not found");
    }
  });
  const port = await listen(server);
  try {
    const args = ["--url", `http://127.0.0.1:${port}`, "--repo-slug", "t", "--run-id", id, "--pages", pages];
    if (!o.motion) args.push("--no-motion");
    const [rc, out, err] = await new Promise<[number | null, string, string]>((res) => {
      const child = spawn(
        process.execPath,
        [
          "--experimental-strip-types",
          join(SCRIPT_DIR, "screenshot.ts"),
          ...args,
          "--viewports",
          "390",
          ...(o.args ?? []),
        ],
        {
          env: {
            ...process.env,
            QA_SHOTS_ROOT: SHOTS,
            NETWORK_CUT_TEST_ERROR: o.error ?? CUT_FILE,
            NETWORK_CUT_TEST_WAITS_MS: "0,0,0",
            ...o.env,
          },
          timeout: CHILD_LIMIT_MS,
        },
      );
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (code) => res([code, out, err]));
    });
    const dir = join(SHOTS, "t", id);
    const read = (f: string) => (existsSync(join(dir, f)) ? JSON.parse(readFileSync(join(dir, f), "utf8")) : []);
    return {
      rc,
      out,
      err,
      dir,
      rows: read("manifest.json"),
      motion: read("motion/manifest.json"),
      loads,
      network: err.split("\n").filter((l) => l.startsWith("network:")),
    };
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

/** The page's background, read well inside the shot: green is the working page, red the broken one. */
function colour(shot: string): string {
  const hex = execFileSync("magick", [shot, "-format", "%[hex:p{300,400}]", "info:"], { encoding: "utf8" });
  return { "008000": "green", C00000: "red" }[hex.slice(0, 6).toUpperCase()] ?? hex;
}
/** The images on disk are exactly the manifest's. */
function assertOnlyKept(r: Run): void {
  const onDisk = readdirSync(r.dir)
    .filter((f) => f.endsWith(".png"))
    .sort();
  assert.deepEqual(onDisk, r.rows.map((m) => basename(m.path)).sort());
}
/** One still of the working page, taken on load `loads`, with nothing said about the network. */
function assertWorking(r: Run, loads: number, route = "/"): void {
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.loads[route], loads, r.err);
  assert.equal(r.rows.length, 1);
  assert.equal(colour(r.rows[0]?.path ?? ""), "green");
  assert.deepEqual(r.network, []);
  assert.equal("networkNote" in (r.rows[0] ?? {}), false);
  assertOnlyKept(r);
}

describe("screenshot.ts when this machine's network changes", { skip, concurrency: 4 }, () => {
  // (f)
  test("a page with nothing cut is loaded once, and nothing is said", async () => {
    const r = await shoot({});
    assertWorking(r, 1);
    assert.doesNotMatch(r.err, /network/);
  });

  // (a)
  for (const [kind, path] of [
    ["script", "/a.js"],
    ["stylesheet", "/s.css"],
    ["font", "/f.ttf"],
    ["image", "/i.png"],
    ["data request", "/data.json"],
  ] as const) {
    test(`a ${kind} cut on the first load only: the picture is of the working page`, async () => {
      const r = await shoot({ cut: (p, n) => p === path && n === 1 });
      assertWorking(r, 2);
      assert.equal(r.err.split("\n").filter((l) => /network changed/.test(l)).length, 1, `one progress line: ${r.err}`);
    });
  }
  test("the page's own address cut on the first load only: the picture is of the working page", async () => {
    assertWorking(await shoot({ cut: (p, n) => p === "/" && n === 1 }, { error: CUT_ADDRESS }), 2);
  });

  // (b)
  test("a file asked for at the page's foot, and cut there: the page is captured again", async () => {
    const foot =
      `let asked=false;addEventListener("scroll",()=>{if(asked||scrollY<3000)return;asked=true;` +
      `fetch("/foot").then((r)=>r.text()).catch(()=>{document.body.className="";});});`;
    const r = await shoot({ html: () => page({ height: 5000, foot }), cut: (p, n) => p === "/foot" && n === 1 });
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.loads["/"], 2);
    assert.equal(r.rows.length, 2);
    assert.equal(colour(r.rows[0]?.path ?? ""), "green");
    assert.deepEqual(r.network, []);
  });

  // (c)
  test("files cut on every load: four loads, the last picture kept, and marked in the output and both manifests", async () => {
    const r = await shoot({ cut: (p) => p === "/a.js" || p === "/i.png" }, { motion: true });
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.loads["/"], 4);
    assert.equal(r.rows.length, 1);
    assert.equal(colour(r.rows[0]?.path ?? ""), "red");
    assert.equal(r.network.length, 1, r.err);
    const line = /^network: \/ @390 — (.*)$/.exec(r.network[0] ?? "");
    assert.match(line?.[1] ?? "", /\b4 tries\b.*\b2 files\b/);
    assert.equal(r.rows[0]?.networkNote, line?.[1]);
    assert.equal(r.motion.length, 1);
    assert.equal(r.motion[0]?.networkNote, line?.[1]);
    assert.equal(r.motion[0]?.frames?.length, 4);
    assertOnlyKept(r);
  });

  // (d)
  test("a tall first try leaves no part and no line behind", async () => {
    // The first load's list grows past the length a page is shot to, which gives a `list:` line and seven parts.
    const grow =
      `addEventListener("scroll",()=>{const l=document.getElementById("list");` +
      `if(scrollY+innerHeight>document.documentElement.scrollHeight-200)for(let k=0;k<8;k++)l.append(document.createElement("div"));});`;
    const html = (_: string, n: number) => (n === 1 ? page({ height: 9000, foot: grow }) : page({ height: 5000 }));
    const r = await shoot({ html, cut: (p, n) => p === "/a.js" && n === 1 });
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.loads["/"], 2);
    assert.equal(r.rows.length, 2);
    assertOnlyKept(r);
    assert.doesNotMatch(r.err, /^(height|list|network):/m);
    // The same first page, kept because every load of it was cut, does say it stops part way down.
    const kept = await shoot({ html: (route) => html(route, 1), cut: (p) => p === "/a.js" });
    assert.equal(kept.rc, 0, kept.err);
    assert.equal(kept.rows.length, 7);
    assert.equal(kept.err.match(/^list: /gm)?.length, 1, kept.err);
    assert.equal(kept.network.length, 1);
    assert.ok(kept.rows.every((m) => m.networkNote && m.listNote));
  });

  // (e)
  test("a script that answers 404 is the page's own fault: one load, shot as it stands", async () => {
    const answer = (_q: IncomingMessage, r: ServerResponse, path: string) => {
      if (path !== "/a.js") return false;
      r.writeHead(404);
      r.end();
      return true;
    };
    const r = await shoot({ answer });
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.loads["/"], 1);
    assert.equal(colour(r.rows[0]?.path ?? ""), "red");
    assert.doesNotMatch(r.err, /network/);
  });

  // (g)
  test("the page's own address cut on every load: no response, marked, and the next route still captured", async () => {
    const r = await shoot({ cut: (p) => p === "/gone" }, { pages: "/gone /", error: CUT_ADDRESS });
    assert.equal(r.rc, 9, r.err);
    assert.deepEqual(r.loads, { "/gone": 4, "/": 1 });
    assert.equal(r.network.length, 1, r.err);
    assert.match(r.network[0] ?? "", /^network: \/gone @390 — .*\b1 file\b/);
    assert.match(r.err, /\/gone @390: HTTP no response/);
    const working = r.rows.find((m) => m.route === "/");
    assert.equal(colour(working?.path ?? ""), "green");
    assert.equal("networkNote" in (working ?? {}), false);
  });

  // (h)
  test("a redirect on the discarded load does not count against a page that answers from its own address", async () => {
    const answer = (_q: IncomingMessage, r: ServerResponse, path: string, n: number) => {
      if (path === "/gone" && n === 1) {
        r.writeHead(302, { location: "/elsewhere" });
        r.end();
        return true;
      }
      if (path !== "/gone" && path !== "/elsewhere") return false;
      r.writeHead(404, { "content-type": "text/html" });
      r.end(page());
      return true;
    };
    const r = await shoot(
      { answer, cut: (p, n) => p === "/a.js" && n === 1 },
      { pages: "/gone", args: ["--expect-status", "/gone=404"] },
    );
    assertWorking(r, 2, "/gone");
  });

  // (i)
  test("a file from another site cut twice, then whole: three loads and no note", async () => {
    let asked = 0;
    const other = createServer((_q, r) => {
      r.setHeader("connection", "close");
      if (++asked <= 2) return sendPart(r, "text/javascript", Buffer.from("window.other=1;"));
      r.writeHead(200, { "content-type": "text/javascript" });
      r.end("window.other=1;");
    });
    const port = await listen(other);
    try {
      const extra = `<script src="http://localhost:${port}/other.js"></script>`;
      assertWorking(await shoot({ html: () => page({ extra }) }), 3);
      assert.equal(asked, 3);
    } finally {
      other.closeAllConnections();
      other.close();
    }
  });

  // (j)
  test("a page that stops answering on every cut load: the network line first, then exit 1", async () => {
    const foot = `addEventListener("scroll",()=>{if(scrollY>500)for(;;);});`;
    const r = await shoot(
      { html: () => page({ height: 3000, foot }), cut: (p) => p === "/a.js" },
      { env: { QA_WALK_MAX_MS: "3000", QA_ANSWER_MS: "3000" } },
    );
    assert.equal(r.rc, 1, r.err);
    assert.equal(r.loads["/"], 4);
    assert.equal(r.network.length, 1, r.err);
    const stopped = r.err.indexOf("the page stopped answering");
    assert.ok(stopped > r.err.indexOf(r.network[0] ?? "?"), r.err);
  });
});

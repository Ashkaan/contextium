// screenshot.test.ts — pin screenshot.ts's gates offline against a fake
// `playwright` package: usage exits (2), no usable Playwright (7), the happy
// path's PNGs + manifest.json + motion burst (0), identical shots across routes
// (6), an off-origin landing (7), a 4xx/5xx route (9) with /404 allowed its own
// code, a blank capture (8) and QA_INK_FLOOR=0 lifting it, --no-motion, a part
// whose PNG comes back short or whose page changed height (the height note), a page that
// refuses the walk or whose opening height cannot be read, and the CF-Access + act-as headers a stub `op` resolves, or QA_CF_ACCESS_ID /
// QA_CF_ACCESS_SECRET hold. The fake records every
// context and navigation, so what the real browser WOULD have been asked is
// asserted. The script is spawned, never imported.
//
// The fake package is JavaScript because Node will not strip types inside
// node_modules, and CommonJS as the real one is (require() of an ES module
// needs Node 22.12); it is written at run time into the sandbox, never tracked.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/tests/screenshot.test.ts
//
// peers: ../screenshot.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { CHILD_LIMIT_MS } from "../../../../packages/test-limits/test-limits.ts";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { qaShotSlug } from "../lib.ts";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "screenshot.ts");
const TMP = mkdtempSync(join(tmpdir(), "screenshot-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

// ── a Playwright the resolver accepts: browsers.json + INSTALLATION_COMPLETE ──
// lib.ts's resolver also tries the machine's global and npx copies; pointing
// PLAYWRIGHT_BROWSERS_PATH at an empty cache that holds only revision 9999
// makes every real install fail the marker test and only this fake pass it.
const NM = join(TMP, "node_modules");
mkdirSync(join(NM, "playwright-core"), { recursive: true });
mkdirSync(join(NM, "playwright"), { recursive: true });
mkdirSync(join(TMP, "browsers/chromium-9999"), { recursive: true });
writeFileSync(join(NM, "playwright-core/browsers.json"), '{"browsers":[{"name":"chromium","revision":"9999"}]}');
writeFileSync(join(TMP, "browsers/chromium-9999/INSTALLATION_COMPLETE"), "");
writeFileSync(join(NM, "playwright/package.json"), '{"name":"playwright","main":"index.js"}');
writeFileSync(
  join(NM, "playwright/index.js"),
  `const { appendFileSync, writeFileSync, mkdirSync } = require("node:fs");
const { dirname } = require("node:path");
const log = (s) => appendFileSync(process.env.FAKE_LOG, s + "\\n");
const statusMap = JSON.parse(process.env.FAKE_STATUS || "{}");
const landedMap = JSON.parse(process.env.FAKE_LANDED || "{}");
// A real PNG, 1px wide and 2px tall (magick -size 1x2 xc:'#336699' -strip).
const SHORT_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAACAQMAAACjTyRkAAAAA1BMVEUzZpk7I4HSAAAADElEQVQI12NgYGAAAAAEAAEnNCcKAAAAAElFTkSuQmCC";
// A DevTools session as qaSignAccess uses it: a request is paused only when an
// enabled pattern matches it, as Chromium does; each continue is logged with
// the headers it set, "plain" when the request was never paused.
// It also answers Page.getLayoutMetrics with the page's height (Page.heightNow). FAKE_LAYOUT_HANG=1 never answers it
// once the page is measured; FAKE_OPENING ("throw" or "hang") is how it answers before that, during the walk.
class Cdp {
  constructor(page) { this.page = page; this.patterns = []; this.paused = null; this.urls = {}; this.n = 0; }
  on(event, f) { if (event === "Fetch.requestPaused") this.paused = f; }
  async detach() {}
  async send(method, params) {
    if (method === "Page.getLayoutMetrics") {
      log("layout metrics");
      if (process.env.FAKE_OPENING === "throw" && !this.page.measured) throw new Error("no layout metrics");
      if (this.page.measured ? process.env.FAKE_LAYOUT_HANG : process.env.FAKE_OPENING === "hang") {
        // Observe the backstop this read arms and let its callback run on the
        // next timer turn. Other timers keep the ordinary clock.
        const schedule = globalThis.setTimeout;
        globalThis.setTimeout = (callback, delay, ...args) => {
          globalThis.setTimeout = schedule;
          log("layout deadline " + delay);
          return schedule(callback, 0, ...args);
        };
        return new Promise(() => {});
      }
      return { cssContentSize: { x: 0, y: 0, width: 390, height: this.page.heightNow() } };
    }
    if (method === "Fetch.enable") this.patterns = params.patterns;
    if (method === "Fetch.continueRequest") {
      const url = this.urls[params.requestId];
      log(params.headers ? "sent " + url + " " + JSON.stringify(Object.fromEntries(params.headers.map((h) => [h.name, h.value]))) : "as is " + url);
    }
  }
}
async function request(page, url) {
  const cdp = page.cdp;
  if (!cdp || !cdp.paused || !cdp.patterns.some((p) => url.startsWith(p.urlPattern.slice(0, -1)))) return log("plain " + url);
  const requestId = "r" + cdp.n++;
  cdp.urls[requestId] = url;
  cdp.paused({ requestId, request: { url, headers: {} } });
  await new Promise((r) => setImmediate(r));
}
// Stylesheet traffic as Playwright reports it, by FAKE_SHEETS scenario. One
// Request object per request, as Playwright keeps it across that request's events.
const FRAME = { name: "main" };
class Req {
  constructor(url, error, from, nav) { this.u = url; this.error = error; this.from = from || null; this.nav = !!nav; }
  url() { return this.u; }
  redirectedFrom() { return this.from; }
  isNavigationRequest() { return this.nav; }
  resourceType() { return "stylesheet"; }
  frame() { return FRAME; }
  failure() { return this.error ? { errorText: this.error } : null; }
}
const res = (req, status) => ({ request: () => req, status: () => status, url: () => req.url() });
const SHEET = "https://fonts.example/css2?family=Q&token=do-not-print";
let gotoCount = 0;
/** The first try's page and the sheet it was still loading: a retake is a page of its own, so they are kept here. */
let abandoned = null;
class Page {
  constructor(ctx) { this.route = "/"; this.current = ""; this.ctx = ctx; this.listeners = {}; }
  context() { return this.ctx; }
  mainFrame() { return FRAME; }
  on(event, f) { (this.listeners[event] ||= []).push(f); }
  off(event, f) { this.listeners[event] = (this.listeners[event] || []).filter((x) => x !== f); }
  emit(event, x) { for (const f of this.listeners[event] || []) f(x); }
  sheets() {
    const scenario = process.env.FAKE_SHEETS || "";
    if (scenario === "retry" && gotoCount === 1) {
      // The first attempt's sheet is abandoned with the navigation; its failure arrives during the second.
      abandoned = { page: this, sheet: new Req(SHEET, "net::ERR_ABORTED") };
      this.emit("request", abandoned.sheet);
      // A sheet that failed outright before the network changed, which the committed attempt never asks for.
      const early = new Req("https://fonts.example/early.css");
      this.emit("request", early);
      this.emit("response", res(early, 404));
      throw new Error("page.goto: net::ERR_NETWORK_CHANGED at " + this.route);
    }
    if (scenario === "retry") {
      abandoned.page.emit("requestfailed", abandoned.sheet);
      const ok = new Req("https://fonts.example/other.css");
      this.emit("request", ok);
      this.emit("response", res(ok, 200));
        this.emit("requestfinished", ok);
    }
    if (scenario === "recover") {
      const first = new Req(SHEET, "net::ERR_ABORTED");
      this.emit("request", first);
      this.emit("response", res(first, 503));
      this.emit("requestfailed", first);
      const again = new Req(SHEET);
      this.emit("request", again);
      this.emit("response", res(again, 200));
      this.emit("requestfinished", again);
    }
    if (scenario === "redirect") {
      // The sheet redirects to a mirror that answers 503, then the same sheet redirects to one that answers 200.
      const a = new Req("https://fonts.example/fonts.css");
      this.emit("request", a);
      this.emit("response", res(a, 302));
      const m1 = new Req("https://mirror-1.example/fonts.css", null, a);
      this.emit("request", m1);
      this.emit("response", res(m1, 503));
      const b = new Req("https://fonts.example/fonts.css");
      this.emit("request", b);
      this.emit("response", res(b, 302));
      const m2 = new Req("https://mirror-2.example/fonts.css", null, b);
      this.emit("request", m2);
      this.emit("response", res(m2, 200));
      this.emit("requestfinished", m2);
    }
    if (scenario === "redirect-direct") {
      // The sheet redirects to a mirror that answers 503; the page then loads that mirror URL directly, and it answers 200.
      const a = new Req("https://fonts.example/fonts.css");
      this.emit("request", a);
      this.emit("response", res(a, 302));
      const m1 = new Req("https://mirror-1.example/fonts.css", null, a);
      this.emit("request", m1);
      this.emit("response", res(m1, 503));
      const direct = new Req("https://mirror-1.example/fonts.css");
      this.emit("request", direct);
      this.emit("response", res(direct, 200));
      this.emit("requestfinished", direct);
    }
    if (scenario === "direct-stall") {
      // The mirror answers 503; a direct retry of it sends 200 headers and then stalls before its CSS.
      const m1 = new Req("https://mirror-1.example/fonts.css");
      this.emit("request", m1);
      this.emit("response", res(m1, 503));
      const direct = new Req("https://mirror-1.example/fonts.css");
      this.emit("request", direct);
      this.emit("response", res(direct, 200));
    }
    if (scenario === "doc-redirect") {
      // The route redirects, and the redirect's target never answers; goto times out.
      const start = new Req(this.target, null, null, true);
      this.emit("request", start);
      this.emit("response", res(start, 302));
      this.emit("requestfinished", start);
      const target = new Req(this.target + "target", null, start, true);
      this.emit("request", target);
      const e = new Error("page.goto: Timeout 30000ms exceeded.");
      e.name = "TimeoutError";
      throw e;
    }
    if (scenario === "doc-redirect-404") {
      // The route redirects to a same-origin 404 whose document arrives whole; a held request keeps it from going idle.
      const start = new Req(this.target, null, null, true);
      this.emit("request", start);
      this.emit("response", res(start, 302));
      this.emit("requestfinished", start);
      const target = new Req(this.target + "-gone", null, start, true);
      this.emit("request", target);
      this.emit("response", res(target, 404));
      this.emit("requestfinished", target);
      const e = new Error("page.goto: Timeout 30000ms exceeded.");
      e.name = "TimeoutError";
      throw e;
    }
    if (scenario === "doc-whole" || scenario === "doc-half") {
      // The document answers 200; a request held open keeps the page from going idle, so goto times out.
      // doc-whole: the document's body arrived in full; doc-half: it stalled part way.
      const doc = new Req(this.target, null, null, true);
      this.emit("request", doc);
      this.emit("response", res(doc, 200));
      if (scenario === "doc-whole") this.emit("requestfinished", doc);
      const e = new Error("page.goto: Timeout 30000ms exceeded.");
      e.name = "TimeoutError";
      throw e;
    }
    if (scenario === "fail" || scenario === "recover-late") {
      const req = new Req(SHEET, "net::ERR_CONNECTION_REFUSED");
      this.emit("request", req);
      this.emit("requestfailed", req);
    }
  }
  async goto(url) {
    this.gotoIndex = ++gotoCount;
    this.route = new URL(url).pathname;
    this.current = landedMap[this.route] ? landedMap[this.route] + this.route : url;
    log(\`goto \${url}\`);
    this.target = url;
    this.sheets();
    await request(this, url);
    await request(this, "https://cdn.example/f.woff2");
    if (process.env.FAKE_THROW && this.route === process.env.FAKE_THROW) throw new Error("boom");
    const status = statusMap[this.route] ?? 200;
    const redirected = (process.env.FAKE_REDIRECTED || "").split(" ").includes(this.route);
    return { status: () => status, request: () => ({ redirectedFrom: () => (redirected ? { url: () => url } : null) }) };
  }
  url() { return this.current; }
  // getAnimations / rewind pass no argument; inkFraction passes the base64 image.
  async evaluate(fn, arg) {
    // The font check passes its wait (0 for the read after capture) and answers the
    // page's faces; FAKE_FONTS is that answer as JSON, or "throw" for a browser that cannot.
    if (String(fn).includes("document.fonts")) {
      log(\`fonts wait=\${arg}\`);
      if (process.env.FAKE_FONTS === "throw") throw new Error("Execution context was destroyed");
      // FAKE_FONTS_AFTER answers the unwaited read after capture; FAKE_FONTS_FROM_GOTO
      // applies FAKE_FONTS only to the page loaded by that navigation and later ones.
      if (arg === 0 && process.env.FAKE_FONTS_AFTER) return JSON.parse(process.env.FAKE_FONTS_AFTER);
      const from = Number(process.env.FAKE_FONTS_FROM_GOTO || "0");
      if (this.gotoIndex < from) return { timedOut: false, faces: [] };
      return JSON.parse(process.env.FAKE_FONTS || '{"timedOut":false,"faces":[]}');
    }
    // The walk down the page: its stride, the skipped content it draws, each scroll, each frame at the
    // foot, and the current end of a page with no opening height. FAKE_WALK=throw refuses the first scroll;
    // FAKE_WALK=slow takes 60ms for each, as the page does.
    if (String(fn).includes("window.innerHeight")) return 1280;
    if (String(fn).includes("contentVisibility")) return log("draw skipped");
    if (String(fn).includes("requestAnimationFrame")) return void (await new Promise((r) => setTimeout(r, 30)));
    if (String(fn).includes("document.body.scrollHeight")) {
      log("read the current end");
      return this.heightNow();
    }
    if (String(fn).includes("window.scrollTo({ top,")) {
      log("scroll " + arg);
      if (process.env.FAKE_WALK === "throw") throw new Error("Execution context was destroyed");
      if (process.env.FAKE_WALK === "slow") await new Promise((r) => setTimeout(r, 60));
      return;
    }
    // The image wait passes its timeout and answers how many images are still loading.
    if (String(fn).includes('"lazy"')) return Number(process.env.FAKE_PENDING ?? "0");
    // The selectors the reveal forces visible are logged, read out of the function's own text.
    if (String(fn).includes("[data-animate]")) {
      log(\`reveal \${(String(fn).match(/"(\\[data-animate\\][^"]*)"/) || [])[1] || ""}\`);
      log("driver font wait at reveal: " + (process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY ? "off" : "on"));
      if (process.env.FAKE_SHEETS === "recover-late") {
        const again = new Req(SHEET);
        this.emit("request", again);
        this.emit("response", res(again, 200));
        this.emit("requestfinished", again);
      }
      return;
    }
    if (arg !== undefined) {
      // FAKE_INK_MATCH: a shot whose bytes hold this text has ink 0.3; the rest FAKE_INK.
      const match = process.env.FAKE_INK_MATCH;
      if (match && Buffer.from(String(arg), "base64").toString().includes(match)) return 0.3;
      return Number(process.env.FAKE_INK ?? "0.3");
    }
    // The deck count: FAKE_SLIDES maps a route to how many .slide elements it holds.
    if (String(fn).includes('querySelectorAll(".slide")')) {
      log("count slides");
      return JSON.parse(process.env.FAKE_SLIDES || "{}")[this.route] ?? 0;
    }
    // The first read measures the page; FAKE_HEIGHT_AFTER answers every later one ("throw" for a page that cannot).
    // FAKE_HEIGHT_BY_SHOT answers by how many shots were saved so far: "7000,7400,7000" is 7000 before any, then 7400, then 7000;
    // "throw" there is a read that fails.
    if (String(fn).includes("documentElement.scrollHeight")) {
      log("measure height");
      this.measured = true;
      return this.heightNow();
    }
    if (String(fn).includes("a.currentTime = 0")) log("rewind");
    return [];
  }
  // The page's height, by script or by layout metrics alike. The walk's reads come before the
  // measurement: they answer the height the page is measured at, and are not counted.
  heightNow() {
    if (!this.measured) return Number((process.env.FAKE_HEIGHT_BY_SHOT || process.env.FAKE_HEIGHT || "1600").split(",")[0]);
    this.heightReads = (this.heightReads || 0) + 1;
    const byShot = process.env.FAKE_HEIGHT_BY_SHOT;
    if (byShot) {
      const list = byShot.split(",");
      const at = list[Math.min(this.saved || 0, list.length - 1)];
      if (at === "throw") throw new Error("Execution context was destroyed");
      return Number(at);
    }
    const later = process.env.FAKE_HEIGHT_AFTER;
    if (this.heightReads > 1 && later === "throw") throw new Error("Execution context was destroyed");
    if (this.heightReads > 1 && later) return Number(later);
    return Number(process.env.FAKE_HEIGHT ?? "1600");
  }
  async screenshot(opts) {
    const flags = \`fullPage=\${!!opts.fullPage} animations=\${opts.animations}\${opts.clip ? " clip=" + JSON.stringify(opts.clip) : ""} driverFontWait=\` + (process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY ? "off" : "on");
    // A shot with no path is only returned, as Playwright does.
    if (!opts.path) {
      log(\`unsaved shot \${flags}\`);
      return Buffer.from("");
    }
    this.saved = (this.saved || 0) + 1;
    // FAKE_MOVES maps a route to where its page takes itself while it is shot, a document that answers 200;
    // a place starting "#" is an address changed in place.
    const moves = JSON.parse(process.env.FAKE_MOVES || "{}")[this.route];
    if (moves) {
      this.current = new URL(moves, this.target).toString();
      if (!moves.startsWith("#")) {
        const doc = new Req(this.current, null, null, true);
        this.emit("request", doc);
        this.emit("response", res(doc, 200));
        this.emit("requestfinished", doc);
      }
    }
    mkdirSync(dirname(opts.path), { recursive: true });
    // FAKE_SHORT_PART: a shot whose path holds this text is a real 1x2 PNG, shorter than any clip.
    if (process.env.FAKE_SHORT_PART && opts.path.includes(process.env.FAKE_SHORT_PART)) {
      writeFileSync(opts.path, Buffer.from(SHORT_PNG, "base64"));
      log(\`shot \${opts.path} short \${flags}\`);
      return;
    }
    // FAKE_ZERO_PART: a shot whose path holds this text is a PNG's first 24 bytes, its IHDR naming height 0.
    if (process.env.FAKE_ZERO_PART && opts.path.includes(process.env.FAKE_ZERO_PART)) {
      writeFileSync(opts.path, Buffer.from(SHORT_PNG, "base64").subarray(0, 24).fill(0, 20, 24));
      log(\`shot \${opts.path} zero \${flags}\`);
      return;
    }
    // FAKE_SAME_EXCEPT: every shot is the same bytes except those whose path holds this text.
    const except = process.env.FAKE_SAME_EXCEPT;
    const same = process.env.FAKE_SAME || (except && !opts.path.includes(except));
    const body = same ? "same-bytes" : \`shot \${this.route} \${opts.path}\`;
    writeFileSync(opts.path, body);
    log(\`shot \${opts.path} fullPage=\${!!opts.fullPage} animations=\${opts.animations} masks=\${(opts.mask || []).join(",")}\${opts.clip ? " clip=" + JSON.stringify(opts.clip) : ""} driverFontWait=\` + (process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY ? "off" : "on"));
  }
  async waitForTimeout() {}
  locator(sel) { return sel; }
}
class Ctx {
  constructor(o) { log(\`context \${JSON.stringify(o)}\`); }
  async addCookies(c) { log("cookies " + JSON.stringify(c)); }
  async newCDPSession(page) { const c = new Cdp(page); if (!page.cdp) page.cdp = c; return c; }
  async newPage() { return new Page(this); }
  async close() {}
}
exports.chromium = {
  async launch(o) { log("launch " + JSON.stringify((o && o.args) || [])); return { async newContext(o) { return new Ctx(o); }, async close() { log("close"); } }; },
};
`,
);

// ── stubs: npm (root -g → the fake node_modules), op (1Password) ──
const BIN = join(TMP, "bin");
mkdirSync(BIN);
writeFileSync(
  join(BIN, "npm"),
  `#!/bin/sh
[ "$*" = "root -g" ] || exit 1
[ -n "\${STUB_NO_PW:-}" ] || printf '%s\\n' "$FAKE_NM"
`,
);
writeFileSync(
  join(BIN, "op"),
  `#!/bin/sh
[ "\${STUB_OP:-}" = "ok" ] || exit 1
case "$*" in
  *"item list"*) echo '[{"id":"item1","title":"probe","vault":{"id":"v1"}}]' ;;
  *"--fields client_id"*) echo "ID-1" ;;
  *"--fields client_secret"*) echo "SECRET-1" ;;
  *) exit 1 ;;
esac
`,
);
chmodSync(join(BIN, "npm"), 0o755);
chmodSync(join(BIN, "op"), 0o755);
const HOME = join(TMP, "home");
mkdirSync(HOME);
const FAKE_LOG = join(TMP, "fake.log");

/**
 * process.env without the host's 1Password settings and service-token pair,
 * so `op` is only ever the stub on PATH and no QA_CF_ACCESS_* leaks in.
 */
function hermeticEnv(): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env };
  for (const k of [
    "OP_CONNECT_HOST",
    "OP_CONNECT_TOKEN",
    "OP_SERVICE_ACCOUNT_TOKEN",
    "QA_CF_ACCESS_ID",
    "QA_CF_ACCESS_SECRET",
    "QA_PLAYWRIGHT_DIR",
  ])
    delete e[k];
  return e;
}
const SHOTS = join(TMP, "shots");
const BASE = ["--url", "http://localhost:8813", "--repo-slug", "app-1", "--run-id", "r1"];
const OUT = join(SHOTS, "app-1/r1");

function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], {
    encoding: "utf8",
    timeout: env.FAKE_LAYOUT_HANG || env.FAKE_OPENING ? CHILD_LIMIT_MS : undefined,
    env: {
      ...hermeticEnv(),
      PATH: `${BIN}:${process.env.PATH}`,
      HOME,
      FAKE_NM: NM,
      FAKE_LOG,
      PLAYWRIGHT_BROWSERS_PATH: join(TMP, "browsers"),
      QA_SHOTS_ROOT: SHOTS,
      ...env,
    },
  });
  return { rc: r.status, out: `${r.stdout}${r.stderr}` };
}
const log = () => (existsSync(FAKE_LOG) ? readFileSync(FAKE_LOG, "utf8") : "");
function reset(): void {
  writeFileSync(FAKE_LOG, "");
  rmSync(SHOTS, { recursive: true, force: true });
}
interface Row {
  route: string;
  width: number;
  status: number;
  ink: number;
  sha: string;
  bytes: number;
  landedOrigin: string;
  slides?: number;
  fontNotes?: Note[];
}
interface Note {
  phase: string;
  kind: string;
  reason: string;
  family?: string;
  origin?: string;
}
const manifest = (): Row[] => JSON.parse(readFileSync(join(OUT, "manifest.json"), "utf8"));
const motionManifest = (): { route: string; fontNotes?: Note[] }[] =>
  JSON.parse(readFileSync(join(OUT, "motion/manifest.json"), "utf8"));

// ── usage ──
test("no args → 2", () => {
  const r = run([]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /usage: screenshot\.ts/);
});
test("missing --run-id → 2", () => {
  const r = run(["--url", "http://x", "--repo-slug", "s"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /usage:/);
});
test("unknown flag → 2", () => {
  const r = run([...BASE, "--bogus"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /unknown flag: --bogus/);
});
test("auth unresolved → 2", () => {
  const r = run([...BASE, "--auth-op-item", "item1"], { STUB_OP: "fail" });
  assert.equal(r.rc, 2);
  assert.match(r.out, /service token unresolved from 1Password item item1/);
});
test("usage exits create no run dir", () => assert.equal(existsSync(SHOTS), false));

// ── no Playwright, and installing one forbidden → 7, said plainly ──
// (Playwright installs on first use; QA_NO_INSTALL=1 keeps this test offline.)
test("no playwright → 7", () => {
  reset();
  const r = run(BASE, { STUB_NO_PW: "1", QA_NO_INSTALL: "1" });
  assert.equal(r.rc, 7);
  assert.match(r.out, /qa: skipped — Playwright unavailable \(see the line above\); no screenshots were taken/);
});
test("no browser launched", () => assert.equal(log(), ""));

// ── happy path ──
// Every shot is named qaShotSlug(route): the route slug plus a fingerprint of the raw route.
const I = qaShotSlug("/");
const A = qaShotSlug("/about");
let happy = { rc: 0 as number | null, out: "" };
test("happy path → 0, names the run dir", () => {
  reset();
  happy = run([...BASE, "--pages", "/ /about", "--viewports", "1440,390", "--masks", ".clock,.ad"]);
  assert.equal(happy.rc, 0, happy.out);
  assert.ok(happy.out.includes(`qa: shots + manifest → ${OUT}`), happy.out);
});
for (const f of [`${I}-1440.png`, `${I}-390.png`, `${A}-1440.png`, `${A}-390.png`]) {
  test(`wrote ${f}`, () => assert.ok(existsSync(join(OUT, f))));
}
test("manifest.json written", () => assert.ok(existsSync(join(OUT, "manifest.json"))));
test("manifest has 4 rows (2 routes × 2 widths)", () => assert.equal(manifest().length, 4));
test("manifest row: route · width · status · sha · ink · bytes · origin", () =>
  assert.ok(
    manifest().some(
      (m) =>
        m.route === "/about" &&
        m.width === 390 &&
        m.status === 200 &&
        m.ink === 0.3 &&
        m.sha.length === 16 &&
        m.bytes > 0 &&
        m.landedOrigin === "http://localhost:8813",
    ),
  ));
test("stdout table row for /about @390", () =>
  assert.match(happy.out, new RegExp(`/about.*390.*${join(OUT, `${A}-390.png`).replace(/[.]/g, "\\.")}.*200`)));
test("route joined onto base", () => assert.match(log(), /^goto http:\/\/localhost:8813\/about$/m));
test("context: width, scale 1, motion NOT reduced, touch only at the phone width", () => {
  assert.ok(
    log().includes(
      '"viewport":{"width":390,"height":1600},"hasTouch":true,"deviceScaleFactor":1,"reducedMotion":"no-preference"',
    ),
    log(),
  );
  assert.ok(log().includes('"viewport":{"width":1440,"height":1600},"hasTouch":false,"deviceScaleFactor":1'), log());
});
test("one mouse browser and one touchscreen browser, each closed", () => {
  const launches = log()
    .split("\n")
    .filter((l) => l.startsWith("launch "));
  assert.deepEqual(launches.sort(), [
    'launch ["--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1"]',
    "launch []",
  ]);
  assert.equal(
    log()
      .split("\n")
      .filter((l) => l === "close").length,
    2,
  );
});
test("settled still: fullPage, animations disabled, masks applied", () =>
  assert.ok(log().includes(`shot ${OUT}/${I}-1440.png fullPage=true animations=disabled masks=.clock,.ad`), log()));
test("motion: manifest + 4-frame burst per route × width", () => {
  assert.ok(existsSync(join(OUT, "motion/manifest.json")));
  assert.equal(readdirSync(join(OUT, "motion")).filter((f) => f.endsWith(".png")).length, 16);
});
test("burst frames allow animations", () =>
  assert.ok(log().includes(`shot ${OUT}/motion/${I}-1440-t0000.png fullPage=false animations=allow`), log()));
test("motion summary line", () =>
  assert.ok(
    happy.out.includes("motion: 0/4 route×viewport captures declared animations; 4 showed frame-to-frame change"),
    happy.out,
  ));
test("no auth → no headers", () => {
  assert.equal(log().includes("extraHTTPHeaders"), false);
  assert.doesNotMatch(log(), /^sent /m);
});
test("reveal pass forces [data-reveal] visible, as a common scroll-reveal library uses", () => {
  const line = log()
    .split("\n")
    .find((l) => l.startsWith("reveal "));
  assert.ok(line?.split(" ")[1]?.split(",").includes("[data-reveal]"), line ?? log());
});

// --no-motion, --reduced-motion, default pages + viewports
test("--no-motion → no motion dir", () => {
  reset();
  const r = run([...BASE, "--no-motion", "--reduced-motion"]);
  assert.equal(r.rc, 0, r.out);
  assert.equal(existsSync(join(OUT, "motion")), false);
});
test("defaults: / at 1440,820,390", () => {
  const m = manifest();
  assert.equal(m.map((x) => x.width).join(","), "1440,820,390");
  assert.equal(m[0]?.route, "/");
});
test("--reduced-motion → reduce", () => assert.ok(log().includes('"reducedMotion":"reduce"')));

// ── a page taller than a reviewer can read at once is shot in parts ──
// The reviewer's image reader shrinks a picture to about 2,000px on its long
// side, so a 20,775px phone page reached it at a tenth of its size, its text
// and its sight code unreadable (six of
// fifteen codes lost). Before that the cap was ImageMagick's 32,000px
// policy, which a 3,000px part is far under. Each part keeps its own row.
test("a 7,000px page is three clipped parts, each with its own row", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], { FAKE_HEIGHT: "7000" });
  assert.equal(r.rc, 0, r.out);
  const rows = manifest().filter((m) => m.route === "/long");
  assert.deepEqual(
    rows.map((m) => (m as Row & { path: string }).path.split("/").at(-1)),
    [1, 2, 3].map((n) => `${qaShotSlug("/long")}-390-part${n}.png`),
  );
  assert.ok(log().includes('clip={"x":0,"y":0,"width":390,"height":3000}'), log());
  assert.ok(log().includes('clip={"x":0,"y":6000,"width":390,"height":1000}'), log());
});
// ── two routes that slug alike each keep their own shots ──
// `/` and `/index` both slug to `index`, so with a name built from the slug
// alone the later capture overwrote the earlier one and the sighted record
// refused the run. Every shot carries qaShotSlug(route).
const fileOf = (p: string): string => p.split("/").at(-1) ?? "";
const fourPairs = ["/|1440", "/|390", "/index|1440", "/index|390"];
test("/ and /index: four stills, four distinct paths, each its own route's capture", () => {
  reset();
  const r = run([...BASE, "--pages", "/ /index", "--viewports", "1440,390"]);
  assert.equal(r.rc, 0, r.out);
  const rows = manifest() as (Row & { path: string })[];
  assert.deepEqual(rows.map((m) => `${m.route}|${m.width}`).sort(), [...fourPairs].sort());
  assert.equal(new Set(rows.map((m) => m.path)).size, 4, JSON.stringify(rows.map((m) => m.path)));
  for (const m of rows) {
    assert.equal(fileOf(m.path), `${qaShotSlug(m.route)}-${m.width}.png`, m.path);
    assert.match(m.sha, /^[0-9a-f]{16}$/);
    assert.ok(readFileSync(m.path, "utf8").startsWith(`shot ${m.route} `), `${m.path} holds another route's capture`);
  }
});
test("/ and /index: two distinct four-frame bursts per width, each its own route's", () => {
  // Its own capture, so the case runs alone (--test-name-pattern) as well as in order.
  reset();
  const r = run([...BASE, "--pages", "/ /index", "--viewports", "1440,390"]);
  assert.equal(r.rc, 0, r.out);
  const rows = JSON.parse(readFileSync(join(OUT, "motion/manifest.json"), "utf8")) as {
    route: string;
    width: number;
    frames: string[];
  }[];
  assert.deepEqual(rows.map((m) => `${m.route}|${m.width}`).sort(), [...fourPairs].sort());
  const frames = rows.flatMap((m) => m.frames);
  assert.equal(new Set(frames).size, 16, JSON.stringify(frames));
  for (const m of rows) {
    assert.deepEqual(
      m.frames.map(fileOf),
      ["0000", "0120", "0260", "0520"].map((t) => `${qaShotSlug(m.route)}-${m.width}-t${t}.png`),
    );
    for (const f of m.frames)
      assert.ok(readFileSync(f, "utf8").startsWith(`shot ${m.route} `), `${f} holds another route's frame`);
  }
});
test("/a/b and /a_b as 7,000px pages: six distinct parts, three per route", () => {
  reset();
  const r = run([...BASE, "--pages", "/a/b /a_b", "--viewports", "390", "--no-motion"], { FAKE_HEIGHT: "7000" });
  assert.equal(r.rc, 0, r.out);
  const rows = manifest() as (Row & { path: string })[];
  assert.equal(rows.length, 6);
  assert.equal(new Set(rows.map((m) => m.path)).size, 6, JSON.stringify(rows.map((m) => m.path)));
  for (const route of ["/a/b", "/a_b"]) {
    const mine = rows.filter((m) => m.route === route);
    assert.deepEqual(
      mine.map((m) => fileOf(m.path)),
      [1, 2, 3].map((n) => `${qaShotSlug(route)}-390-part${n}.png`),
    );
    for (const m of mine)
      assert.ok(readFileSync(m.path, "utf8").startsWith(`shot ${route} `), `${m.path} holds another route's part`);
  }
});
// An empty or whitespace-only page list shoots the root, tabs and newlines
// included: a tab-only list used to split to zero routes and shoot nothing.
for (const [name, pages] of [
  ["empty", ""],
  ["spaces", "   "],
  ["tab and newline", "\t\n"],
]) {
  test(`--pages ${name} → / is shot as ${qaShotSlug("/")}-390.png`, () => {
    reset();
    const r = run([...BASE, "--pages", pages, "--viewports", "390", "--no-motion"]);
    assert.equal(r.rc, 0, r.out);
    const rows = manifest() as (Row & { path: string })[];
    assert.deepEqual(
      rows.map((m) => `${m.route}|${fileOf(m.path)}`),
      [`/|${qaShotSlug("/")}-390.png`],
    );
  });
}
test("a page under the cap is one shot with no clip", () => {
  reset();
  const r = run([...BASE, "--pages", "/short", "--viewports", "390", "--no-motion"], { FAKE_HEIGHT: "3000" });
  assert.equal(r.rc, 0, r.out);
  assert.equal(manifest().length, 1);
  const saved = log()
    .split("\n")
    .filter((l) => l.startsWith("shot "));
  assert.equal(saved.length, 1, log());
  assert.equal(saved[0]?.includes("clip="), false, log());
});

// ── a part whose PNG is shorter than its rows is named ──
// A part's rows are what its PNG holds, read from the file's header; a file
// that is not a readable PNG (the fake's text captures) keeps its clip height.
type Part = Row & { path: string; rows: number; heightNote?: string };
const heightLines = (out: string) => out.split("\n").filter((l) => l.startsWith("height: "));
test("a part whose PNG comes back short: its rows are the PNG's, one height line, a note on every part", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT: "7000",
    FAKE_SHORT_PART: "-part2",
  });
  assert.equal(r.rc, 0, r.out);
  const rows = manifest() as Part[];
  assert.deepEqual(
    rows.map((m) => m.rows),
    [3000, 2, 1000],
  );
  const lines = heightLines(r.out);
  assert.equal(lines.length, 1, r.out);
  assert.match(lines[0] ?? "", /^height: \/long @390 /);
  assert.match(lines[0] ?? "", /2px/);
  assert.match(lines[0] ?? "", /3000px/);
  for (const m of rows) assert.match(m.heightNote ?? "", /part 2 is 2px of its 3000px/, m.path);
});
test("a short part is still named when the page's height cannot be read after capture", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT: "7000",
    FAKE_HEIGHT_AFTER: "throw",
    FAKE_SHORT_PART: "-part3",
  });
  assert.equal(r.rc, 0, r.out);
  const rows = manifest() as Part[];
  assert.deepEqual(
    rows.map((m) => m.rows),
    [3000, 3000, 2],
  );
  assert.equal(heightLines(r.out).length, 1, r.out);
  for (const m of rows) assert.match(m.heightNote ?? "", /part 3 is 2px of its 1000px/, m.path);
});
test("a height that changes during capture and changes back before the last part is still named", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT_BY_SHOT: "7000,7400,7400,7000",
  });
  assert.equal(r.rc, 0, r.out);
  const lines = heightLines(r.out);
  assert.equal(lines.length, 1, r.out);
  for (const m of manifest() as Part[]) assert.match(m.heightNote ?? "", /7000px.*7400px/, m.path);
});
test("a height read that fails once does not stop the later ones: a change after it is still named", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT_BY_SHOT: "7000,throw,throw,7400",
  });
  assert.equal(r.rc, 0, r.out);
  assert.equal(heightLines(r.out).length, 1, r.out);
  for (const m of manifest() as Part[]) assert.match(m.heightNote ?? "", /7000px.*7400px/, m.path);
});
test("the reads after each part run none of the page's script, and one left unanswered ends them", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT: "7000",
    FAKE_LAYOUT_HANG: "1",
  });
  assert.equal(r.rc, 0, r.out);
  assert.deepEqual(heightLines(r.out), []);
  const lines = log().split("\n");
  assert.deepEqual(
    lines.filter((line) => line.startsWith("layout deadline ")),
    ["layout deadline 2000"],
    log(),
  );
  assert.equal(lines.filter((l) => l === "measure height").length, 1, log());
  const afterMeasuring = lines.slice(lines.indexOf("measure height"));
  assert.equal(afterMeasuring.filter((l) => l === "layout metrics").length, 1, log());
  assert.equal(manifest().length, 3);
});

// ── the walk down the page before the still (LATE ROWS) ──
const listLines = (out: string) => out.split("\n").filter((l) => l.startsWith("list: "));
test("a page that refuses the walk is still revealed and shot whole, with no list line", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT: "7000",
    FAKE_WALK: "throw",
  });
  assert.equal(r.rc, 0, r.out);
  assert.deepEqual(listLines(r.out), []);
  assert.equal(
    log()
      .split("\n")
      .filter((l) => /^scroll \d/.test(l)).length,
    1,
    log(),
  );
  assert.match(log(), /^reveal \[data-animate\]/m);
  assert.deepEqual(
    (manifest() as Part[]).map((m) => m.rows),
    [3000, 3000, 1000],
  );
});
for (const how of ["throw", "hang"])
  test(`a page whose opening height cannot be read (${how}) has no limit: scrolled once, shot whole, no list line`, () => {
    reset();
    const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
      FAKE_HEIGHT: "51408",
      FAKE_OPENING: how,
    });
    assert.equal(r.rc, 0, r.out);
    assert.deepEqual(listLines(r.out), []);
    const lines = log().split("\n");
    assert.equal(lines.filter((l) => l === "read the current end").length, 1, log());
    assert.equal(lines.filter((l) => /^scroll \d/.test(l)).length, Math.ceil(51408 / 1280), log());
    assert.equal(manifest().length, 18);
    assert.equal((manifest() as Part[]).at(-1)?.rows, 408);
  });
test("a scroll with no limit to stop at still ends on the walk's time, with no scroll left running behind the shot", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT: "51408",
    FAKE_OPENING: "throw",
    FAKE_WALK: "slow",
    QA_WALK_MAX_MS: "600",
  });
  assert.equal(r.rc, 0, r.out);
  assert.match(
    listLines(r.out).join("\n"),
    /^list: \/long @390 — still loading: .*600ms.*opened at an unread height, shown to 51408px/,
  );
  const lines = log().split("\n");
  const scrolls = lines.filter((l) => /^scroll \d/.test(l)).length;
  assert.ok(scrolls >= 1 && scrolls < Math.ceil(51408 / 1280), log());
  const revealed = lines.findIndex((l) => l.startsWith("reveal "));
  assert.equal(lines.slice(revealed).filter((l) => /^scroll \d/.test(l)).length, 0, log());
});
test("a PNG whose header names height 0 is unreadable: its rows are the clip's, and no note", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT: "7000",
    FAKE_ZERO_PART: "-part2",
  });
  assert.equal(r.rc, 0, r.out);
  assert.deepEqual(
    (manifest() as Part[]).map((m) => m.rows),
    [3000, 3000, 1000],
  );
  assert.deepEqual(heightLines(r.out), []);
});
test("a height that cannot be read after capture, with whole parts, adds no note", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT: "7000",
    FAKE_HEIGHT_AFTER: "throw",
  });
  assert.equal(r.rc, 0, r.out);
  assert.deepEqual(heightLines(r.out), []);
  for (const m of manifest() as Part[]) assert.equal(m.heightNote, undefined, m.path);
});
test("a height that changed during capture is named on stderr, beside the shot that was kept", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT: "7000",
    FAKE_HEIGHT_AFTER: "7400",
  });
  assert.equal(r.rc, 0, r.out);
  assert.equal(heightLines(r.out).length, 1, r.out);
  assert.equal(manifest().length, 3);
  for (const m of manifest() as Part[]) assert.match(m.heightNote ?? "", /7000px.*7400px/, m.path);
});

// ── a page in parts is judged whole by the blank and identical-shot gates ──
// One 3,000px part of a real page can be plain background, and two pages of a
// site can share a footer part byte for byte; neither is a blank or a wall.
test("two routes sharing every part but one are not identical shots", () => {
  reset();
  const r = run([...BASE, "--pages", "/ /about", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT: "7000",
    FAKE_SAME_EXCEPT: "-part1",
  });
  assert.equal(r.rc, 0, r.out);
});
test("a page with ink in one part of three is not blank", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT: "7000",
    FAKE_INK: "0",
    FAKE_INK_MATCH: "-part1",
  });
  assert.equal(r.rc, 0, r.out);
});
test("a page blank in every part is one blank capture", () => {
  reset();
  const r = run([...BASE, "--pages", "/long", "--viewports", "390", "--no-motion"], {
    FAKE_HEIGHT: "7000",
    FAKE_INK: "0",
  });
  assert.equal(r.rc, 8, r.out);
  assert.equal(r.out.split("\n").filter((l) => l.includes("non-background")).length, 1, r.out);
});

// ── gate: identical shots across routes → 6 ──
test("identical shots → 6", () => {
  reset();
  const r = run([...BASE, "--pages", "/ /about", "--viewports", "1440", "--no-motion"], { FAKE_SAME: "1" });
  assert.equal(r.rc, 6);
  assert.ok(r.out.includes("IDENTICAL SHOTS"));
  assert.ok(r.out.includes("1440px: /, /about rendered byte-identical"), r.out);
});
test("one route, identical across widths is not a collision", () =>
  assert.equal(
    run([...BASE, "--pages", "/", "--viewports", "1440,390", "--no-motion"], {
      FAKE_SAME: "1",
    }).rc,
    0,
  ));

// ── gate: off-origin landing → 7 (wins over collisions) ──
test("off-origin → 7, reported before the collision", () => {
  reset();
  const r = run([...BASE, "--pages", "/ /login", "--viewports", "1440", "--no-motion"], {
    FAKE_LANDED: '{"/login":"https://auth.example.com"}',
    FAKE_SAME: "1",
  });
  assert.equal(r.rc, 7);
  assert.ok(r.out.includes("REDIRECTED OFF-ORIGIN"));
  assert.ok(r.out.includes("/login landed on https://auth.example.com"));
  assert.ok(r.out.includes("Expected origin: http://localhost:8813"));
});

// ── gate: unsuccessful response → 9; /404 may answer 404; no response is -1 ──
test("403 → 9 with the act-as hint; /404 answering 404 is allowed", () => {
  reset();
  const r = run([...BASE, "--pages", "/ /admin /404", "--viewports", "1440", "--no-motion"], {
    FAKE_STATUS: '{"/admin":403,"/404":404}',
  });
  assert.equal(r.rc, 9);
  assert.ok(r.out.includes("UNSUCCESSFUL RESPONSES"));
  assert.ok(r.out.includes("/admin @1440: HTTP 403"));
  assert.equal(r.out.includes("/404 @1440"), false);
  assert.ok(r.out.includes("--auth-act-as"));
});
// An app's not-found screen at an unknown address answers 404, drawn in its own frame.
test("--expect-status lets a named route answer its one code, and no other", () => {
  reset();
  const ok = run(
    [
      ...BASE,
      "--pages",
      "/ /no-such-page",
      "--viewports",
      "1440",
      "--no-motion",
      "--expect-status",
      "/no-such-page=404",
    ],
    {
      FAKE_STATUS: '{"/no-such-page":404}',
    },
  );
  assert.equal(ok.rc, 0, ok.out);
  reset();
  const wall = run(
    [
      ...BASE,
      "--pages",
      "/ /no-such-page /other",
      "--viewports",
      "1440",
      "--no-motion",
      "--expect-status",
      "/no-such-page=404",
    ],
    {
      FAKE_STATUS: '{"/no-such-page":403,"/other":404}',
    },
  );
  assert.equal(wall.rc, 9);
  assert.ok(wall.out.includes("/no-such-page @1440: HTTP 403"), wall.out);
  assert.ok(wall.out.includes("/other @1440: HTTP 404"), wall.out);
  // A named route answers exactly its code: a 200 shell is not the not-found page.
  reset();
  const shell = run([
    ...BASE,
    "--pages",
    "/no-such-page",
    "--viewports",
    "1440",
    "--no-motion",
    "--expect-status",
    "/no-such-page=404",
  ]);
  assert.equal(shell.rc, 9);
  assert.ok(shell.out.includes("/no-such-page @1440: HTTP 200, expected 404 (--expect-status)"), shell.out);
  // Nor is another error page a redirect reached.
  reset();
  const moved = run(
    [
      ...BASE,
      "--pages",
      "/sales/reviews",
      "--viewports",
      "1440",
      "--no-motion",
      "--expect-status",
      "/sales/reviews=404",
    ],
    {
      FAKE_STATUS: '{"/sales/reviews":404}',
      FAKE_REDIRECTED: "/sales/reviews",
    },
  );
  assert.equal(moved.rc, 9);
  assert.ok(moved.out.includes("through a redirect"), moved.out);
  // An explicit code wins over /404's built-in one, and a page named without its slash is the same page.
  reset();
  const gone = run(
    [
      ...BASE,
      "--pages",
      "/404 no-such-page",
      "--viewports",
      "1440",
      "--no-motion",
      "--expect-status",
      "/404=410 /no-such-page=404",
    ],
    {
      FAKE_STATUS: '{"/404":410,"/no-such-page":404}',
    },
  );
  assert.equal(gone.rc, 0, gone.out);
  // The same redirect when the page never goes network-idle: its document is recovered, its redirect kept (round 2).
  reset();
  const idle = run(
    [
      ...BASE,
      "--pages",
      "/sales/reviews",
      "--viewports",
      "1440",
      "--no-motion",
      "--expect-status",
      "/sales/reviews=404",
    ],
    {
      FAKE_SHEETS: "doc-redirect-404",
    },
  );
  assert.equal(idle.rc, 9, idle.out);
  assert.ok(idle.out.includes("/sales/reviews @1440: HTTP 404, through a redirect"), idle.out);
  // Nor is a page that answered the code and then went elsewhere, or loaded again with another one, by its own script.
  for (const [to, rc] of [
    ["/home", 9],
    ["/no-such-page", 9],
    ["#top", 0],
  ] as const) {
    reset();
    const went = run(
      [
        ...BASE,
        "--pages",
        "/no-such-page",
        "--viewports",
        "1440",
        "--no-motion",
        "--expect-status",
        "/no-such-page=404",
      ],
      { FAKE_STATUS: '{"/no-such-page":404}', FAKE_MOVES: JSON.stringify({ "/no-such-page": to }) },
    );
    assert.equal(went.rc, rc, `${to}: ${went.out}`);
    if (rc === 9) assert.ok(went.out.includes("/no-such-page @1440: HTTP 404, through a redirect"), went.out);
  }
  const bare = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion", "--expect-status"]);
  assert.equal(bare.rc, 2);
  assert.ok(bare.out.includes("--expect-status needs a value"), bare.out);
  const bad = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion", "--expect-status", "/x=200"]);
  assert.equal(bad.rc, 2);
  assert.ok(bad.out.includes("--expect-status: /x=200 is not <route>=<4xx or 5xx code>"), bad.out);
});
test("an image still loading after the wait is named on stderr, and the run still exits 0", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion"], { FAKE_PENDING: "2" });
  assert.equal(r.rc, 0, r.out);
  assert.ok(r.out.includes("screenshot: / @1440 — 2 image(s) still loading after 10000ms"), r.out);
  const quiet = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion"]);
  assert.equal(quiet.out.includes("still loading"), false, quiet.out);
});
test("navigation error → status -1 → 9", () => {
  const r = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion"], { FAKE_THROW: "/" });
  assert.equal(r.rc, 9);
  assert.ok(r.out.includes("/ @1440: HTTP no response"), r.out);
});

// ── gate: blank capture → 8; QA_INK_FLOOR=0 lifts it ──
test("ink 0 → 8 at the 0.02% floor", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion"], { FAKE_INK: "0" });
  assert.equal(r.rc, 8);
  assert.ok(r.out.includes("BLANK CAPTURES"));
  assert.ok(r.out.includes("/ @1440  0.0% non-background"));
  assert.ok(r.out.includes("Floor is 0.020%"));
});
test("QA_INK_FLOOR=0 accepts the blank", () =>
  assert.equal(
    run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion"], {
      FAKE_INK: "0",
      QA_INK_FLOOR: "0",
    }).rc,
    0,
  ));

// ── auth: token pair from op + act-as, sent as headers, absent from argv ──
test("auth run → 0", () => {
  reset();
  const r = run(
    [
      ...BASE,
      "--pages",
      "/",
      "--viewports",
      "1440",
      "--no-motion",
      "--auth-op-item",
      "item1",
      "--auth-act-as",
      "probe@example.com",
    ],
    { STUB_OP: "ok" },
  );
  assert.equal(r.rc, 0, r.out);
});
test("CF-Access pair + act-as sent to the site's own origin", () =>
  assert.ok(
    log().includes(
      'sent http://localhost:8813/ {"CF-Access-Client-Id":"ID-1","CF-Access-Client-Secret":"SECRET-1","X-Portal-Act-As":"probe@example.com"}',
    ),
    log(),
  ));
test("and never to another origin the page loads from, nor as a context-wide header", () => {
  assert.match(log(), /^plain https:\/\/cdn\.example\/f\.woff2$/m);
  assert.doesNotMatch(log(), /^sent https:\/\/cdn\.example/m);
  assert.equal(log().includes("extraHTTPHeaders"), false);
});
test("act-as without a token is not sent", () => {
  reset();
  run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion", "--auth-act-as", "probe@example.com"]);
  assert.equal(log().includes("X-Portal-Act-As"), false);
});

// ── no item named: the pair from QA_CF_ACCESS_ID / QA_CF_ACCESS_SECRET ──
test("the environment's service-token pair becomes the headers", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion"], {
    QA_CF_ACCESS_ID: "ENV-ID",
    QA_CF_ACCESS_SECRET: "ENV-SECRET",
  });
  assert.equal(r.rc, 0, r.out);
  assert.ok(log().includes('"CF-Access-Client-Id":"ENV-ID","CF-Access-Client-Secret":"ENV-SECRET"}'), log());
});
test("half a pair in the environment sends nothing", () => {
  reset();
  run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion"], { QA_CF_ACCESS_ID: "ENV-ID" });
  assert.equal(log().includes("CF-Access-Client-Id"), false, log());
});
test("the token pair never reaches stdout or stderr", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion", "--auth-op-item", "item1"], {
    STUB_OP: "ok",
  });
  assert.equal(r.rc, 0, r.out);
  assert.equal(r.out.includes("SECRET-1"), false, r.out);
});

// ── fonts: each phase waits, then the shots skip Playwright's own wait ──
test("fonts are checked before the rewind and before the still is measured, and shots skip the driver's wait", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440"]);
  assert.equal(r.rc, 0, r.out);
  const lines = log().split("\n");
  const at = (s: string) => lines.findIndex((l) => l.startsWith(s));
  assert.ok(at("fonts wait=5000") >= 0 && at("fonts wait=5000") < at("rewind"), log());
  const stillCheck = lines.findIndex((l, i) => i > at("reveal ") && l === "fonts wait=5000");
  assert.ok(stillCheck > at("reveal ") && stillCheck < at("measure height"), log());
  for (const l of lines.filter((x) => x.startsWith("shot "))) assert.match(l, /driverFontWait=off$/, l);
  assert.ok(
    log().includes("driver font wait at reveal: on"),
    "the driver's wait was not restored after the motion burst",
  );
  assert.equal(manifest()[0]?.fontNotes, undefined);
  assert.equal(r.out.includes("font: "), false, r.out);
});
test("a browser that cannot report its fonts leaves the shots, noted as unverified in both phases", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "390"], {
    FAKE_FONTS: "throw",
  });
  assert.equal(r.rc, 0, r.out);
  assert.equal(manifest()[0]?.fontNotes?.[0]?.kind, "unverified");
  assert.equal(motionManifest()[0]?.fontNotes?.[0]?.kind, "unverified");
  assert.match(r.out, /^font: \/ @390 still — typography may differ: unverified: font state could not be read/m);
});
test("a font note cannot rescue an invalid route: the status gate still exits 9", () => {
  reset();
  const r = run([...BASE, "--pages", "/admin", "--viewports", "1440", "--no-motion"], {
    FAKE_STATUS: '{"/admin":403}',
    FAKE_FONTS: '{"timedOut":true,"faces":[{"family":"Switzer","status":"loading"}]}',
  });
  assert.equal(r.rc, 9, r.out);
  assert.deepEqual(manifest()[0]?.fontNotes, [
    {
      phase: "still",
      kind: "timeout",
      reason: "still loading after 5000ms",
      family: "Switzer",
    },
  ]);
});

// ── stylesheets: only the committed navigation, and only while still failed ──
test("an abandoned attempt's stylesheet, failing late during the retry, leaves no note", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440"], {
    FAKE_SHEETS: "retry",
    NETWORK_CUT_TEST_WAITS_MS: "0,0,0",
  });
  assert.equal(r.rc, 0, r.out);
  assert.match(r.out, /this machine's network changed and cut 1 file; trying again in 0s/);
  assert.doesNotMatch(r.out, /^network:/m);
  assert.equal(manifest().length, 1);
  assert.equal(manifest()[0]?.fontNotes, undefined, JSON.stringify(manifest()[0]));
  assert.equal(motionManifest()[0]?.fontNotes, undefined);
});
test("a stylesheet that answers 503 and then loads leaves no note", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440"], {
    FAKE_SHEETS: "recover",
  });
  assert.equal(r.rc, 0, r.out);
  assert.equal(manifest()[0]?.fontNotes, undefined, JSON.stringify(manifest()[0]));
  assert.equal(motionManifest()[0]?.fontNotes, undefined);
});
test("a stylesheet that fails with no face registered is noted in both phases by origin, never by URL", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "390"], {
    FAKE_SHEETS: "fail",
  });
  assert.equal(r.rc, 0, r.out);
  const expected = {
    kind: "stylesheet-error",
    reason: "net::ERR_CONNECTION_REFUSED",
    origin: "https://fonts.example",
  };
  assert.deepEqual(manifest()[0]?.fontNotes, [{ phase: "still", ...expected }]);
  assert.deepEqual(motionManifest()[0]?.fontNotes, [{ phase: "motion", ...expected }]);
  assert.match(r.out, /^font: \/ @390 motion — typography may differ: stylesheet-error https:\/\/fonts\.example/m);
  const written = r.out + readFileSync(join(OUT, "manifest.json"), "utf8");
  assert.equal(/do-not-print|css2/.test(written), false, written);
});
test("a stylesheet that recovers after the motion burst is noted on the motion only", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "390"], {
    FAKE_SHEETS: "recover-late",
  });
  assert.equal(r.rc, 0, r.out);
  assert.equal(motionManifest()[0]?.fontNotes?.[0]?.kind, "stylesheet-error");
  assert.equal(manifest()[0]?.fontNotes, undefined, JSON.stringify(manifest()[0]));
});

test("a face idle before the burst and loaded by its end is noted as unverified in that phase", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "390"], {
    FAKE_FONTS: '{"timedOut":false,"faces":[{"family":"Switzer","status":"unloaded"}]}',
    FAKE_FONTS_AFTER: '{"timedOut":false,"faces":[{"family":"Switzer","status":"loaded","began":true}]}',
  });
  assert.equal(r.rc, 0, r.out);
  const expected = {
    kind: "unverified",
    reason: "began loading during capture",
    family: "Switzer",
  };
  assert.deepEqual(motionManifest()[0]?.fontNotes, [{ phase: "motion", ...expected }]);
  assert.deepEqual(manifest()[0]?.fontNotes, [{ phase: "still", ...expected }]);
});
test("a sheet that redirects to a failing mirror, then to a working one, leaves no note", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440"], {
    FAKE_SHEETS: "redirect",
  });
  assert.equal(r.rc, 0, r.out);
  assert.equal(manifest()[0]?.fontNotes, undefined, JSON.stringify(manifest()[0]));
  assert.equal(motionManifest()[0]?.fontNotes, undefined);
});
test("a width given twice is captured once, so no note can describe an overwritten PNG", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "390,390", "--no-motion"], {
    FAKE_FONTS: '{"timedOut":false,"faces":[{"family":"Switzer","status":"error"}]}',
    FAKE_FONTS_FROM_GOTO: "2",
  });
  assert.equal(r.rc, 0, r.out);
  assert.equal(manifest().length, 1);
  assert.equal(
    log()
      .split("\n")
      .filter((l) => l.startsWith("goto ")).length,
    1,
    log(),
  );
  assert.equal(r.out.includes("font: "), false, r.out);
});
test("a face already in use at the wait, or registered loaded during capture, is not a load the capture began", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "390"], {
    FAKE_FONTS_AFTER: '{"timedOut":false,"faces":[{"family":"Switzer","status":"loaded","began":false}]}',
  });
  assert.equal(r.rc, 0, r.out);
  assert.equal(manifest()[0]?.fontNotes, undefined, JSON.stringify(manifest()[0]));
  assert.equal(motionManifest()[0]?.fontNotes, undefined);
});
test("a failed mirror URL loaded directly and successfully later leaves no note", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440"], {
    FAKE_SHEETS: "redirect-direct",
  });
  assert.equal(r.rc, 0, r.out);
  assert.equal(manifest()[0]?.fontNotes, undefined, JSON.stringify(manifest()[0]));
});
test("a page whose document arrived whole but never went idle is shot with its own status", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion"], { FAKE_SHEETS: "doc-whole" });
  assert.equal(r.rc, 0, r.out);
  assert.equal(manifest()[0]?.status, 200);
  assert.match(r.out, /answered 200 but never went network-idle; shot as it stands/);
});
test("a page whose document stalled part way is still no response, exit 9", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion"], { FAKE_SHEETS: "doc-half" });
  assert.equal(r.rc, 9, r.out);
  assert.ok(r.out.includes("/ @1440: HTTP no response"), r.out);
});

test("a failed sheet whose direct retry sends headers and stalls is still noted", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion"], { FAKE_SHEETS: "direct-stall" });
  assert.equal(r.rc, 0, r.out);
  assert.equal(manifest()[0]?.fontNotes?.[0]?.kind, "stylesheet-error", JSON.stringify(manifest()[0]));
});
test("a route whose redirect target never answers is no response, exit 9", () => {
  reset();
  const r = run([...BASE, "--pages", "/", "--viewports", "1440", "--no-motion"], { FAKE_SHEETS: "doc-redirect" });
  assert.equal(r.rc, 9, r.out);
  assert.ok(r.out.includes("/ @1440: HTTP no response"), r.out);
});
test("a route given twice is captured once", () => {
  reset();
  const r = run([...BASE, "--pages", "/ /", "--viewports", "390", "--no-motion"]);
  assert.equal(r.rc, 0, r.out);
  assert.equal(manifest().length, 1);
  assert.equal(
    log()
      .split("\n")
      .filter((l) => l.startsWith("goto ")).length,
    1,
    log(),
  );
});

// ── the deck count: which pages are slide decks ──
test("every still row counts the page's .slide elements: 2 on a deck, 0 elsewhere", () => {
  reset();
  const r = run([...BASE, "--pages", "/ /about", "--viewports", "1440,390"], {
    FAKE_SLIDES: '{"/":2}',
  });
  assert.equal(r.rc, 0, r.out);
  const rows = manifest();
  assert.equal(rows.length, 4);
  for (const m of rows) assert.equal(m.slides, m.route === "/" ? 2 : 0, JSON.stringify(m));
});

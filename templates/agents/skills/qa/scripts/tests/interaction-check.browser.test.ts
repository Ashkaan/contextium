// interaction-check.browser.test.ts — interaction-check.browser.ts against the
// committed fixture site (fixtures/interaction-site/) served on a free local
// port: it must flag a click that changes nothing, a click that only disables
// its button, and a page that renders nothing while its data loads, and pass
// the ones that answer at once. It must hold every write: no POST and no
// WebSocket reaches the server. The module is spawned the way
// interaction-check.ts runs it (its own process, QA_PW_PARENT naming the
// Playwright to load), never imported.
//
// Needs a Playwright with an installed chromium (the same one screenshot.ts
// uses); without it every case reports SKIP rather than a pass. A test never
// downloads a browser: QA_NO_INSTALL=1 keeps the first-use install off.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/tests/interaction-check.browser.test.ts
//
// peers:
//   .agents/skills/qa/scripts/interaction-check.browser.ts
//   .agents/skills/qa/scripts/interaction-check.ts
//   .agents/skills/qa/scripts/tests/interaction-check.test.ts

import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { qaPlaywrightNodeModules } from "../lib.ts";
import { CHILD_LIMIT_MS, waitUntil } from "../../../../packages/test-limits/test-limits.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE = join(HERE, "..", "interaction-check.browser.ts");
const SITE = join(HERE, "fixtures", "interaction-site");

// This suite's browsers keep their shared-memory files in TMPDIR, and Chromium can leave one at exit;
// the suite, the programs it starts and their browsers all write in a folder it removes.
const TMP = mkdtempSync(join(tmpdir(), "ic-browser-"));
process.env.TMPDIR = TMP;

process.env.QA_NO_INSTALL = "1";
const NODE_MODULES = qaPlaywrightNodeModules();
const SKIP = NODE_MODULES === undefined ? "no Playwright with an installed chromium" : false;
if (SKIP) process.stdout.write("interaction-check.browser.test.ts: SKIP — no Playwright with an installed chromium\n");

let PORT = 0;
let server: ChildProcess | undefined;
const SERVER_LOG = join(TMP, "server.log");

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      const p = typeof a === "object" && a !== null ? a.port : 0;
      s.close(() => res(p));
    });
  });
}

before(async () => {
  if (SKIP) return;
  PORT = await freePort();
  // http.server logs every request it receives to stderr, a POST included (it
  // answers 501). The pages POST on every click, so an unheld write shows there.
  const log = openSync(SERVER_LOG, "w");
  server = spawn("python3", ["-m", "http.server", String(PORT), "--bind", "127.0.0.1"], {
    cwd: SITE,
    stdio: ["ignore", "ignore", log],
  });
  closeSync(log);
  await waitUntil(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${PORT}/good/`)).ok;
    } catch {
      return false; // not up yet
    }
  }, "the fixture server");
});
after(() => {
  server?.kill();
  rmSync(TMP, { recursive: true, force: true });
});

/**
 * Run the module over <pages> against <base> → exit code and combined output.
 * `stdin` is the auth options object interaction-check.ts writes there; the
 * module reads stdin to its end, so it is always closed. `checks` is the
 * module's third argv (`cut-off` runs that check alone); absent, all run.
 */
function check(
  pages: string,
  base = `http://127.0.0.1:${PORT}`,
  stdin = "",
  checks?: string,
): Promise<{ rc: number | null; out: string }> {
  return new Promise((res) => {
    const argv = ["--experimental-strip-types", MODULE, base, pages, ...(checks === undefined ? [] : [checks])];
    const child = spawn(process.execPath, argv, {
      env: { ...process.env, QA_PW_PARENT: dirname(NODE_MODULES ?? "") },
      // A run that never exits is a failure to report, not a suite that hangs:
      // a held form navigation used to wedge the run for good.
      timeout: CHILD_LIMIT_MS,
    });
    // EPIPE from a child that exits without reading is reported by its exit code.
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    child.on("close", (rc) => res({ rc, out }));
  });
}
const serverLog = () => readFileSync(SERVER_LOG, "utf8");

/** Runs a program of the check on its own, stdin closed → exit code, stdout and stderr apart. */
function launch(argv: string[], env: NodeJS.ProcessEnv): Promise<{ rc: number | null; out: string; err: string }> {
  return new Promise((res) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", ...argv], {
      env: { ...process.env, QA_PW_PARENT: dirname(NODE_MODULES ?? ""), ...env },
      timeout: CHILD_LIMIT_MS,
    });
    child.stdin.on("error", () => {});
    child.stdin.end();
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (rc) => res({ rc, out, err }));
  });
}

/** interaction-check.ts's argv for `pages`, stamping a new one-file repo's tree. */
function stamping(): (base: string, pages: string) => string[] {
  const repo = mkdtempSync(join(TMP, "repo-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  git("init", "-q");
  writeFileSync(join(repo, "a.txt"), "a");
  git("add", ".");
  git("commit", "-qm", "a");
  return (base, pages) => [join(HERE, "..", "interaction-check.ts"), "--url", base, "--pages", pages, "--repo", repo];
}

describe("interaction-check.browser.ts", { skip: SKIP, concurrency: 4 }, () => {
  // Answers at the click: the label changes before any server reply.
  test("a click that answers at once passes: exit 0 and the summary line", async () => {
    const r = await check("/good/");
    assert.equal(r.rc, 0, r.out);
    assert.match(
      r.out,
      /^interaction: 1 route\(s\), pressed 1 of 1 button\(s\) \(cap 25 per route\), 0 finding\(s\), 0 skipped$/m,
    );
  });
  // Sends the request and changes nothing until the server answers.
  test("a click that changes nothing until the server answers is a finding naming the route", async () => {
    const r = await check("/silent/");
    assert.equal(r.rc, 9, r.out);
    assert.match(r.out, /INTERACTION \/silent\/ no-feedback "Save" changed nothing on screen within 150 ms/);
  });
  // Greys the button out and nothing else — not feedback: a visitor reads it as broken.
  test("a click that only disables its button is a finding", async () =>
    assert.equal((await check("/disables/")).rc, 9));
  // Renders nothing at all until its data arrives.
  test("a page that renders nothing while its data loads is a finding naming the route", async () => {
    const r = await check("/blank/");
    assert.equal(r.rc, 9, r.out);
    assert.match(r.out, /INTERACTION \/blank\/ blank-while-loading/);
  });
  // Shows a loading state while the same data is on its way.
  test("a page that shows a loading state passes", async () => assert.equal((await check("/loading/")).rc, 0));

  test("a press that the page remembers (localStorage) does not change the page the next press loads", async () => {
    const r = await check("/remembers/");
    assert.equal(r.rc, 0, r.out);
    assert.match(r.out, /pressed 3 of 3 button\(s\)/);
  });

  test("a button inside a closed <details> is not counted: a visitor cannot see it", async () => {
    const r = await check("/collapsed/");
    assert.equal(r.rc, 0, r.out);
    assert.match(r.out, /pressed 1 of 1 button\(s\)/);
  });
  // A delete behind a confirm: the dialog IS the feedback (reviewer false positive).
  test("a confirm dialog counts as feedback", async () => assert.equal((await check("/confirm/")).rc, 0));
  // A theme toggle changes <html>, not <body> (reviewer false positive).
  test("a theme toggle on <html> counts as feedback", async () => assert.equal((await check("/theme/")).rc, 0));
  // Sets an attribute on hover and saves silently: the hover is not feedback.
  test("an attribute the hover set is not feedback", async () => assert.equal((await check("/hoverattr/")).rc, 9));
  // Only fades the button: a class change alone is not feedback.
  test("a button that only fades is not feedback", async () => assert.equal((await check("/greys/")).rc, 9));
  test("gives a moving button time to become actionable before timing its feedback", async () => {
    const r = await check("/slow-actionability/");
    assert.equal(r.rc, 0, r.out);
    assert.match(r.out, /pressed 1 of 1 button/);
  });

  test("a hover transition alone does not count as feedback from a click", async () => {
    const r = await check("/slow-actionability/inert.html");
    assert.equal(r.rc, 9, r.out);
    assert.match(r.out, /INTERACTION \/slow-actionability\/inert\.html no-feedback "Save"/);
    assert.match(r.out, /pressed 1 of 1 button\(s\)/);
  });
  test("a press style that ends with the press does not count as feedback from a click", async () => {
    const r = await check("/slow-actionability/active.html");
    assert.equal(r.rc, 9, r.out);
    assert.match(r.out, /INTERACTION \/slow-actionability\/active\.html no-feedback "Save"/);
    assert.match(r.out, /pressed 1 of 1 button\(s\)/);
  });
  // A fixed overlay covers the only button, so it can never be pressed.
  test("a button no click can reach is an unpressed finding, not a silent pass", async () => {
    const r = await check("/overlay/");
    assert.equal(r.rc, 9, r.out);
    assert.match(r.out, /INTERACTION \/overlay\/ unpressed/);
  });
  // An open modal dialog marks the page behind it aria-hidden and covers it (the
  // fixture is Radix's shape: role="dialog" with no aria-modal): a
  // button there is out of every visitor's reach by design, not a defect — one
  // app's drawer opened from a link reported 17 such buttons as unpressed. Listed with the reason; the dialog's
  // own button is still pressed.
  test("a button behind an open modal dialog is listed, not failed; the dialog's are pressed", async (t) => {
    const r = await check("/modal/");
    await t.test("exit 0", () => assert.equal(r.rc, 0, r.out));
    await t.test("lists the hidden button", () =>
      assert.ok(
        r.out.includes(
          'SKIPPED /modal/ "Behind" hidden from every visitor (aria-hidden or inert), as behind an open dialog',
        ),
        r.out,
      ),
    );
    await t.test("presses the dialog's", () => assert.match(r.out, /pressed 1 of 1 button/));
  });
  // aria-hidden alone hides a button from a screen reader, not from a mouse:
  // with no modal open it is pressed and judged like any other.
  test("an aria-hidden button with no modal open is still pressed and judged", async () => {
    const r = await check("/ariahidden/");
    assert.equal(r.rc, 9, r.out);
    assert.match(r.out, /INTERACTION \/ariahidden\/ no-feedback "Save"/);
  });
  // A non-modal <dialog> opened with show(), or a dialog styled invisible,
  // hides nothing: an aria-hidden button beside them is still judged.
  test("a non-modal or invisible dialog does not exempt an aria-hidden button", async () => {
    const r = await check("/notmodal/");
    assert.equal(r.rc, 9, r.out);
    assert.match(r.out, /INTERACTION \/notmodal\/ no-feedback "Save"/);
  });
  // The embedded-widget shape: a heading, and a large iframe that has not loaded.
  // 192.0.2.1 is TEST-NET-1, reserved and unroutable, so the frame never arrives.
  test("a large iframe still loading is blank while loading", async () => {
    const r = await check("/iframe/");
    assert.equal(r.rc, 9, r.out);
    assert.match(r.out, /INTERACTION \/iframe\/ blank-while-loading an iframe/);
  });
  // A control whose response is off screen, declared as such.
  test("an opted-out control is listed with its reason, not failed", async () => {
    const r = await check("/optout/");
    assert.equal(r.rc, 0, r.out);
    assert.ok(r.out.includes('SKIPPED /optout/ "Copy" copies to the clipboard'), r.out);
  });
  test("a route that does not load fails the run: exit 1", async () => {
    const r = await check("/", "http://127.0.0.1:1");
    assert.equal(r.rc, 1, r.out);
    assert.match(r.out, /INTERACTION \/ unloadable/);
  });
  // Writes over a WebSocket, which page.route cannot see.
  test("a WebSocket write never connects", async () => {
    await check("/socket/");
    assert.equal(serverLog().includes('"GET /ws'), false, "the socket reached the server");
  });
  // A dev server's hot-reload socket carries no app data, and Next's dev
  // client never starts the page without it: it passes, while the
  // app's own socket on the same page is still held.
  test("a dev server's hot-reload socket connects; the app's own socket does not", async () => {
    const r = await check("/devreload/");
    assert.equal(r.rc, 0, r.out);
    assert.equal(serverLog().includes('"GET /ws-app'), false, "the app socket reached the server");
  });
  // `next dev` draws its own tools button into the page; it is the dev
  // server's, not the app's, and a production build has none.
  test("the Next dev server's tools button is listed, not failed; the page's own is pressed", async (t) => {
    const r = await check("/devtools/");
    await t.test("exit 0", () => assert.equal(r.rc, 0, r.out));
    await t.test("lists the dev tools button", () =>
      assert.match(r.out, /SKIPPED \/devtools\/ "Open Next\.js Dev Tools" the dev server's own tools/),
    );
    await t.test("presses the page's", () => assert.match(r.out, /pressed 1 of 1 button/));
  });
  // A page that moves to another origin a moment after it loads (a script
  // redirect to a sign-in page) is unloadable too — checked after it settles.
  test("a late redirect off-origin is unloadable, and says where it went", async () => {
    const r = await check("/late/");
    assert.equal(r.rc, 1, r.out);
    assert.match(r.out, /off-origin/);
  });
  // A route that answers 404 is unloadable (exit 1), never a clean page: its
  // text would otherwise pass every check.
  // An app whose buttons render a second after load, once the network is quiet:
  // counted too early, none is pressed.
  test("buttons that render after the network is quiet are still counted and pressed", async () => {
    const r = await check("/lateui/");
    assert.equal(r.rc, 0, r.out);
    assert.match(r.out, /pressed 2 of 2 button/);
  });
  // A segmented filter whose selected option is already pressed: pressing it
  // again correctly changes nothing, and its aria state says so. The other
  // option works.
  test("the option already selected is listed, not failed; the others are pressed", async (t) => {
    const r = await check("/selected/");
    await t.test("exit 0", () => assert.equal(r.rc, 0, r.out));
    await t.test("lists the pressed option", () =>
      assert.ok(r.out.includes('SKIPPED /selected/ "All" already the selected option'), r.out),
    );
    await t.test("lists the selected tab", () =>
      assert.ok(r.out.includes('SKIPPED /selected/ "Only tab" already the selected option'), r.out),
    );
    // A radio already checked (a drawer's touch-kind picker, say).
    await t.test("lists the checked radio", () =>
      assert.ok(r.out.includes('SKIPPED /selected/ "Call" already the selected option'), r.out),
    );
  });
  // An editor that saves on its way out, whose unload-time saves would reach
  // production between the check's presses and rewrite a real record. A press
  // dirties it; leaving must send nothing.
  test("a page that saves on its way out sends nothing between presses", async () => {
    const r = await check("/unloadsave/");
    assert.equal(r.rc, 0, r.out);
    const sent = serverLog().match(/"POST \/api\/unload-[a-z]+/g) ?? [];
    assert.deepEqual(sent, [], `an unload-time save reached the server: ${sent.join(" ")}`);
  });
  // A form that POSTs as a page navigation, labelling itself at the click (an
  // unsubscribe button is the common case). The check holds that POST, and it
  // used to hang for good afterwards.
  test("a form that POSTs as a navigation finishes, and its button was pressed", async (t) => {
    const r = await check("/formpost/");
    await t.test("exits 0 (a held form navigation does not hang the run)", () => assert.equal(r.rc, 0, r.out));
    await t.test("the button was pressed", () => assert.match(r.out, /pressed 1 of 1/));
  });
  test("a 404 route is unloadable, not clean, and names the status", async () => {
    const r = await check("/no-such-page.html");
    assert.equal(r.rc, 1, r.out);
    assert.match(r.out, /HTTP 404/);
  });
  // An app's not-found screen answers 404 at any unknown address, drawn in its own frame.
  test("a route that answers 404 by design (expect) is checked, not unloadable; another code still is", async () => {
    const base = `http://127.0.0.1:${PORT}`;
    const ok = await check("/no-such-page.html", base, JSON.stringify({ expect: { "/no-such-page.html": 404 } }));
    assert.equal(ok.rc, 0, ok.out);
    assert.doesNotMatch(ok.out, /unloadable/);
    const other = await check("/no-such-page.html", base, JSON.stringify({ expect: { "/no-such-page.html": 500 } }));
    assert.equal(other.rc, 1, other.out);
    assert.match(other.out, /INTERACTION \/no-such-page\.html unloadable HTTP 404/);
  });
  // A base with a path and a route without its slash name the same page as screenshot.ts reads it.
  test("an expected 404 under a base with a path, the route given without its slash, is checked", async () => {
    const r = await check(
      "no-such-page.html",
      `http://127.0.0.1:${PORT}/sub/`,
      JSON.stringify({ expect: { "/no-such-page.html": 404 } }),
    );
    assert.equal(r.rc, 0, r.out);
    assert.doesNotMatch(r.out, /unloadable/);
  });
  // A named route answers exactly its code, from itself.
  test("a route named 404 that answers 200, or reaches its 404 through a redirect, is unloadable", async () => {
    const { createServer } = await import("node:http");
    const server = createServer((req, res) => {
      if (req.url === "/moved") return void res.writeHead(302, { location: "/gone" }).end();
      // /qa/gone2 is the not-found page under a base with a path; /gone2 at the root answers 200. A route
      // read into a base's query (/qa/?preview=1/gone3) answers 404, the page itself (/qa/gone3) 200.
      if (req.url === "/qa/?preview=1/gone3")
        return void res.writeHead(404, { "content-type": "text/html" }).end("<main><p>x</p></main>");
      res
        .writeHead(req.url === "/gone" || req.url === "/qa/gone2" ? 404 : 200, { "content-type": "text/html" })
        .end("<main><p>page</p></main>");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    const address = server.address();
    const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    try {
      const shell = await check("/shell", base, JSON.stringify({ expect: { "/shell": 404 } }));
      assert.equal(shell.rc, 1, shell.out);
      assert.match(shell.out, /HTTP 200 from .*\/shell, expected 404 \(--expect-status\)/);
      const moved = await check("/moved", base, JSON.stringify({ expect: { "/moved": 404 } }));
      assert.equal(moved.rc, 1, moved.out);
      assert.match(moved.out, /through a redirect/);
      // Round 3: a base with a path loads the route under it, as screenshot.ts does, so /gone2 means /qa/gone2 in both.
      const under = await check("/gone2", `${base}/qa/`, JSON.stringify({ expect: { "/gone2": 404 } }));
      assert.equal(under.rc, 0, under.out);
      // Round 3: the allowance is the named route's alone; another route reaching the same URL gets none.
      const alias = await check("/gone /nested/../gone", base, JSON.stringify({ expect: { "/gone": 404 } }));
      assert.equal(alias.rc, 1, alias.out);
      assert.match(alias.out, /INTERACTION \/nested\/\.\.\/gone unloadable HTTP 404/);
      assert.doesNotMatch(alias.out, /INTERACTION \/gone unloadable/);
      // Final review: a base's query never absorbs the route; the page itself is what the allowance is held to.
      const query = await check("/gone3", `${base}/qa/?preview=1`, JSON.stringify({ expect: { "/gone3": 404 } }));
      assert.equal(query.rc, 1, query.out);
      assert.match(query.out, /HTTP 200 from .*\/qa\/gone3, expected 404/);
      // Final review: a scheme-relative route is the page it names, as the wrapper's guard reads it, not one under the base.
      const elsewhere = await check(`//127.0.0.1:${PORT}/no-such-page.html`, base);
      assert.equal(elsewhere.rc, 1, elsewhere.out);
      assert.match(elsewhere.out, /unloadable HTTP 404/);
    } finally {
      server.close();
    }
  });
  test("a page named 404 that then goes elsewhere on its own is unloadable, and says where it went", async () => {
    const gone = (script: string) => `<main><p>Not here</p></main><script>setTimeout(()=>{${script}},200)</script>`;
    let flips = 0;
    const server = createHttpServer((req, res) => {
      const say = (status: number, body: string) =>
        void res.writeHead(status, { "content-type": "text/html" }).end(body);
      if (req.url === "/gone") return say(404, gone('location.replace("/home")'));
      if (req.url === "/gone-too") return say(404, gone('location.replace("/other-gone")'));
      if (req.url === "/routed") return say(404, gone('history.replaceState({},"","/home")'));
      if (req.url === "/flip") return ++flips % 2 ? say(404, gone("location.reload()")) : say(200, "<p>Home</p>");
      if (req.url === "/kept") return say(404, gone('history.replaceState({},"","/kept?seen=1#top")'));
      return say(req.url === "/home" ? 200 : 404, "<main><p>Home</p></main>");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    const at = server.address();
    const base = `http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}`;
    const left = ["/gone", "/gone-too", "/routed", "/flip"];
    try {
      const expect = Object.fromEntries([...left, "/kept"].map((route) => [route, 404]));
      const r = await check([...left, "/kept"].join(" "), base, JSON.stringify({ expect }));
      assert.equal(r.rc, 1, r.out);
      for (const [route, went] of [
        ["/gone", "/home"],
        ["/gone-too", "/other-gone"],
        ["/routed", "/home"],
        ["/flip", "/flip"],
      ])
        assert.ok(
          r.out.includes(`INTERACTION ${route} unloadable the page went on to ${base}${went} after answering 404`),
          r.out,
        );
      assert.doesNotMatch(r.out, /INTERACTION \/kept/);
    } finally {
      server.close();
    }
  });
  // ── cut-off: at 390×844 every item in a clipping box is scrolled into view the
  // way a visitor could, and what still cannot be seen is reported, one line per
  // box. A capped list can hide half its rows on a phone this way, and no
  // screenshot shows it. ──
  const cutOffLines = (out: string) => out.split("\n").filter((l) => / cut-off /.test(l));
  const ROW8 = (route: string) =>
    `INTERACTION ${route} cut-off div.box shows 7, hides 13 below its edge (first hidden "Row 8")`;
  // A 290-px overflow:hidden box of twenty 40-px rows: row 8's centre is at 300 px.
  test("a box that hides rows no scroll can reach is one cut-off line naming it", async () => {
    const r = await check("/cutoff/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [ROW8("/cutoff/")]);
  });
  test("two such boxes are two lines, one per box", async () => {
    const r = await check("/cutofftwo/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      ROW8("/cutofftwo/"),
      'INTERACTION /cutofftwo/ cut-off div.box2 shows 7, hides 13 below its edge (first hidden "Item 8")',
    ]);
  });
  // Behind an open dialog (Radix hides the page and locks its scroll) nothing is a
  // visitor's to scroll, so only the dialog's own boxes count — as the covered
  // check reads only the dialog (a modal drawer once reported the whole board
  // behind it as cut off).
  test("behind an open dialog only the dialog's boxes are scanned", async () => {
    const r = await check("/cutoffmodal/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [ROW8("/cutoffmodal/")]);
  });
  // Rows added after load: the scan waits for the page to settle.
  test("rows that arrive after load are still scanned", async () => {
    const r = await check("/cutofflate/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [ROW8("/cutofflate/")]);
  });
  // Visibility is geometric, not what a tap would hit.
  test("rows with pointer-events: none are judged by where they are", async () => {
    const r = await check("/cutoffpointer/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [ROW8("/cutoffpointer/")]);
  });
  // One 800-px row whose centre (400 px) lies past the 290-px edge.
  test("a single row taller than its box, centred past the edge, is hidden", async () => {
    const r = await check("/cutofftall/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      'INTERACTION /cutofftall/ cut-off div.box shows 0, hides 1 below its edge (first hidden "Tall row")',
    ]);
  });
  // A fixed element inside the box is not clipped by it, so it is not one of its items.
  test("a fixed element inside a box is not counted against it", async () => {
    const r = await check("/cutofffixed/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [ROW8("/cutofffixed/")]);
  });
  // body { overflow: hidden }: the page itself cannot be scrolled by a finger.
  test("a page whose body forbids scrolling hides everything below the screen", async () => {
    const r = await check("/cutoffpage/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      'INTERACTION /cutoffpage/ cut-off body shows 21, hides 29 below its edge (first hidden "Row 22")',
    ]);
  });
  // body { overflow-x: hidden; height: 100% } hands its overflow to the screen,
  // which scrolls: the body's own short box is not a clip, so the box 1000 px
  // down is judged exactly as at the top.
  test("a body that only hides sideways overflow does not clip what the page scrolls to", async () => {
    const r = await check("/cutoffbodyx/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [ROW8("/cutoffbodyx/")]);
  });
  // html { overflow: auto } keeps the screen's scroll on <html>; the body is
  // then an ordinary box, 100vh tall and hidden, and is scanned like one.
  test("a body that clips while <html> holds the scroll is scanned as a box", async () => {
    const r = await check("/cutoffbodybox/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      'INTERACTION /cutoffbodybox/ cut-off body shows 21, hides 29 below its edge (first hidden "Row 22")',
    ]);
  });
  // A transform makes the box the fixed element's containing block, so the box
  // clips it — and so does an individual translate, rotate or scale.
  // content-visibility: auto applies layout containment, which holds fixed children too.
  for (const route of ["/cutofffixedtransform/", "/cutofffixedtranslate/", "/cutofffixedcv/"]) {
    test(`a fixed element inside a transformed box is clipped by it and counted (${route})`, async () => {
      const r = await check(route);
      assert.equal(r.rc, 9, r.out);
      assert.deepEqual(cutOffLines(r.out), [
        `INTERACTION ${route} cut-off div.box shows 7, hides 14 below its edge (first hidden "Row 8")`,
      ]);
    });
  }
  // A slide waiting off to the left, as a carousel's do: only the vertical is
  // judged, so its five rows count as shown and the line is the rows' alone.
  test("a carousel slide off to the side is not counted as cut off", async () => {
    const r = await check("/cutoffcarousel/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      'INTERACTION /cutoffcarousel/ cut-off div.box shows 12, hides 13 below its edge (first hidden "Row 8")',
    ]);
  });
  // An 800-px scroller shifted 100 px up under a 290-px clip: rows 3–20 are seen
  // only by scrolling them into the visible band (no alignment to the scroller
  // shows them), and rows 1–2 sit above the clip with the scroller at its top.
  test("rows reachable only between a scroller's alignments are found; rows above the clip are not", async () => {
    const r = await check("/cutoffshifted/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      'INTERACTION /cutoffshifted/ cut-off div.box shows 18, hides 2 below its edge (first hidden "Row 1")',
    ]);
  });
  // A clipping box scaled to half size on screen: its edge is measured where it
  // is drawn, so rows 8–10 (their centres past 145 px) are hidden.
  test("a clipping box scaled by a transform is measured on screen", async () => {
    const r = await check("/cutoffscaled/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      'INTERACTION /cutoffscaled/ cut-off div.box shows 7, hides 3 below its edge (first hidden "Row 8")',
    ]);
  });
  // An accordion folded shut inside an overflowing box hides its answers on
  // purpose: they are not judged, and the box's line is its rows' alone.
  test("rows inside a closed panel within a box are not counted against it", async () => {
    const r = await check("/cutoffaccordion/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [ROW8("/cutoffaccordion/")]);
  });
  // The shifted scroller drawn at 20%: the correction scroll is converted into the
  // scroller's own pixels, so the same 18 rows are reached as at full size.
  test("a scaled, shifted scroller reaches the same rows as at full size", async () => {
    const r = await check("/cutoffscaledshift/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      'INTERACTION /cutoffscaledshift/ cut-off div.box shows 18, hides 2 below its edge (first hidden "Row 1")',
    ]);
  });
  // overflow: clip with overflow-clip-margin: 60px paints 60 px past the edge:
  // nine rows show (Chromium's own hit test agrees), not seven.
  test("overflow-clip-margin widens a clip box's edge", async () => {
    const r = await check("/cutoffclipmargin/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      'INTERACTION /cutoffclipmargin/ cut-off div.box shows 9, hides 11 below its edge (first hidden "Row 10")',
    ]);
  });
  // A transformed <html> holds its fixed children, so with the page unable to
  // scroll one placed below the screen is cut off.
  test("a fixed element held by a transformed <html> below an unscrollable screen is hidden", async () => {
    const r = await check("/cutoffhtmlfixed/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      'INTERACTION /cutoffhtmlfixed/ cut-off html shows 0, hides 1 below its edge (first hidden "Fixed below")',
    ]);
  });
  // overflow-clip-margin: content-box clips at the content edge, inside the
  // 40-px padding: five rows paint (Chromium's own hit test agrees), not six.
  test("overflow-clip-margin's content-box keyword moves the edge inside the padding", async () => {
    const r = await check("/cutoffclipcontent/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      'INTERACTION /cutoffclipcontent/ cut-off div.box shows 5, hides 15 below its edge (first hidden "Row 6")',
    ]);
  });
  // An embedded frame that saves on its way out sends nothing either: the hold
  // is armed in every frame, not only the top one.
  test("checks=cut-off sends no write from an embedded frame on the way out", async () => {
    const r = await check("/framesave/", undefined, "", "cut-off");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [ROW8("/framesave/")]);
    assert.match(serverLog(), /"GET \/framesave\/child\.html/, "the frame never loaded");
    const sent = serverLog().match(/"POST \/api\/frame-save-[a-z]+/g) ?? [];
    assert.deepEqual(sent, [], `a frame's write reached the server: ${sent.join(" ")}`);
  });
  // Overflow is cut at the padding edge: a row under the box's 40-px bottom
  // border is not seen, though it lies inside the box's outer edge.
  test("a row under a clipping box's border is hidden", async () => {
    const r = await check("/cutoffborder/");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [
      'INTERACTION /cutoffborder/ cut-off div.box shows 6, hides 14 below its edge (first hidden "Row 7")',
    ]);
  });
  // The read-only run may point at a deployed site: a page that saves on load
  // and on its way out sends nothing.
  test("checks=cut-off sends no write, on load or on the way out", async () => {
    const r = await check("/cutoffsave/", undefined, "", "cut-off");
    assert.equal(r.rc, 9, r.out);
    const sent = serverLog().match(/"POST \/api\/cutoff-save-[a-z]+/g) ?? [];
    assert.deepEqual(sent, [], `a write reached the server: ${sent.join(" ")}`);
  });
  // Every check's page holds writes from before it navigates, not only from the
  // press on: the full run once loaded the button-finding page and each press's
  // page with no route in place, so a page that saves on load sent its save
  // (Contextium v9.2.0 review). A fetch and a beacon, both sent at load.
  test("the full run sends no write a page makes on load, in any check", async () => {
    const r = await check("/loadsave/");
    assert.equal(r.rc, 0, r.out);
    assert.match(r.out, /pressed 1 of 1/);
    const sent = serverLog().match(/"POST \/api\/loadsave-[a-z]+/g) ?? [];
    assert.deepEqual(sent, [], `a load-time write reached the server: ${sent.join(" ")}`);
  });
  test("the full run on a page that saves on load and on its way out sends nothing", async () => {
    const r = await check("/cutoffsave/");
    assert.equal(r.rc, 9, r.out);
    const sent = serverLog().match(/"POST \/api\/cutoff-save-[a-z]+/g) ?? [];
    assert.deepEqual(sent, [], `a write reached the server: ${sent.join(" ")}`);
  });
  for (const [route, why] of [
    // An 800-px scroller inside a 290-px clip: centred, a row lands past the
    // edge, but scrolled to the scroller's top it shows.
    ["/cutoffdeep/", "a row centred past the edge shows when scrolled to the top of its scroller"],
    ["/cutoffscrolls/", "the box scrolls, so every row can be reached"],
    // body { contain: layout } keeps its overflow from passing to the screen, which scrolls.
    ["/cutoffbodycontain/", "a contained body's overflow does not pass to the screen"],
    // html { overflow-x: clip } keeps the screen's overflow on <html>, which scrolls:
    // body { overflow: hidden } there is an ordinary element and forbids nothing.
    ["/cutoffhtmlclip/", "html clips sideways, so the body hides nothing and the page scrolls"],
    // A deck's waiting slide: nothing in it can be seen, so nothing in it is cut off.
    ["/cutoffinvisible/", "the box sits inside an element with opacity 0"],
    ["/cutoffnested/", "an inner scroller inside the clipping box reaches every row"],
    ["/cutoffcollapsed/", "a closed panel is under 40 px"],
    ["/cutoffsmall/", "a 39-px box is under 40 px"],
    ["/cutoffclamp/", "a clamped paragraph is the box and holds no item"],
    ["/cutoffone/", "one row whose centre is inside the box"],
    ["/cutoffsmooth/", "smooth scrolling is overridden, so nothing is judged mid-scroll"],
    ["/cutoffpointerscrolls/", "pointer-events: none rows in a box that scrolls"],
  ]) {
    test(`no cut-off when ${why} (${route})`, async () => {
      const r = await check(route);
      assert.deepEqual(cutOffLines(r.out), [], r.out);
      assert.equal(r.rc, 0, r.out);
    });
  }
  // The read-only mode: this check alone, nothing pressed.
  test("checks=cut-off presses nothing: a silent button is no finding, pressed 0 of 0", async () => {
    const r = await check("/silent/", undefined, "", "cut-off");
    assert.equal(r.rc, 0, r.out);
    assert.match(r.out, /pressed 0 of 0 button\(s\)/);
  });
  test("checks=cut-off still reports a cut-off box", async () => {
    const r = await check("/cutoff/", undefined, "", "cut-off");
    assert.equal(r.rc, 9, r.out);
    assert.deepEqual(cutOffLines(r.out), [ROW8("/cutoff/")]);
    assert.match(r.out, /pressed 0 of 0 button\(s\)/);
  });
  test("cut-off waits for a sideways board to resize after scrolling", async () => {
    const reachable = await check("/cutoffboard/", undefined, "", "cut-off");
    assert.equal(reachable.rc, 0, reachable.out);
    const clipped = await check("/cutoffboard/?fixed=1", undefined, "", "cut-off");
    assert.equal(clipped.rc, 9, clipped.out);
    assert.match(clipped.out, /Tall lane detail/);
  });
  test("checks=cut-off on a route that does not load is unloadable: exit 1", async () => {
    const r = await check("/no-such-page.html", undefined, "", "cut-off");
    assert.equal(r.rc, 1, r.out);
    assert.match(r.out, /INTERACTION \/no-such-page\.html unloadable HTTP 404/);
  });
  test("an unknown checks value → 2, naming cut-off", async () => {
    const r = await check("/good/", undefined, "", "bogus");
    assert.equal(r.rc, 2, r.out);
    assert.match(r.out, /cut-off/);
  });
  // Two links stacked with no room between: under a touch pointer the lower one's
  // enlarged hit area lies over the upper one's text.
  test("a control under a neighbour's enlarged hit area on a touchscreen is a covered finding", async () => {
    const r = await check("/covered/");
    assert.equal(r.rc, 9, r.out);
    assert.match(
      r.out,
      /INTERACTION \/covered\/ covered "Project title" is under "EXAMPLE-001"'s hit area at 390 px with a touch pointer/,
    );
  });

  test("the same links with room between their hit areas pass", async () =>
    assert.equal((await check("/spaced/")).rc, 0));

  // A dialog laid out but hidden is not open: the page is still read whole.
  test("a hidden dialog does not narrow the covered check to itself", async () => {
    const r = await check("/coveredhidden/");
    assert.equal(r.rc, 9, r.out);
    assert.match(r.out, /INTERACTION \/coveredhidden\/ covered "Project title" is under "EXAMPLE-001"'s hit area/);
  });

  // A field in a hidden panel keeps a laid-out box no visitor can see or tap: it is not
  // covered by the button over it (a settings panel's collapsed Edit details).
  test("a control nobody can see is not read as covered", async () =>
    assert.equal((await check("/coveredclosed/")).rc, 0));

  test("several routes in one run: findings sorted, one summary", async () => {
    const r = await check("/silent/ /good/ /blank/");
    assert.equal(r.rc, 9, r.out);
    const lines = r.out.split("\n").filter((l) => l.startsWith("INTERACTION "));
    assert.deepEqual(lines, [...lines].sort());
    assert.match(r.out, /^interaction: 3 route\(s\), /m);
  });
});

// ── the Access headers go to the site under test and to no other origin ──
// A site's own pages load fonts and styles from a CDN (api.fontshare.com, say). Sent there, the Access headers turn a font's
// CORS request into a preflight the CDN refuses, and the page is judged in a
// fallback font: a live capture read a 670px phone fit
// where the real page measured 640.
describe("the Access headers reach only the site under test", { skip: SKIP }, () => {
  let site: Server | undefined;
  let cdn: Server | undefined;
  const siteSeen: IncomingHttpHeaders[] = [];
  const cdnSeen: IncomingHttpHeaders[] = [];
  const cdnPaths: string[] = [];
  const sitePaths: string[] = [];
  let sitePort = 0;
  let cdnPort = 0;
  const portOf = (srv: Server): number => {
    const a = srv.address();
    return typeof a === "object" && a !== null ? a.port : 0;
  };
  before(async () => {
    cdn = createHttpServer((q, r) => {
      cdnSeen.push(q.headers);
      cdnPaths.push(q.url ?? "");
      const css = q.url?.endsWith(".css");
      r.writeHead(200, { "content-type": css ? "text/css" : "image/svg+xml" });
      r.end(css ? "h1{color:#111}" : "<svg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/>");
    });
    await new Promise<void>((res) => cdn?.listen(0, "127.0.0.1", () => res()));
    cdnPort = portOf(cdn);
    site = createHttpServer((q, r) => {
      siteSeen.push(q.headers);
      sitePaths.push(q.url ?? "");
      // A same-origin URL that redirects to the other origin: the redirect is
      // followed, and the headers must not ride along.
      if (q.url === "/go.css") {
        r.writeHead(302, { location: `http://localhost:${cdnPort}/r.css` });
        r.end();
        return;
      }
      // A redirect within the site, as a signed-in site makes: the hop after it
      // must still carry the headers, or the site answers 401.
      if (!q.headers["cf-access-client-id"]) {
        r.writeHead(401);
        r.end();
        return;
      }
      if (q.url === "/start") {
        r.writeHead(302, { location: "/" });
        r.end();
        return;
      }
      // A chain that starts on the site and leaves it: the hop on the site is
      // signed (it 401s otherwise), the hop off it is not.
      if (q.url === "/mix.css") {
        r.writeHead(302, { location: "/mid.css" });
        r.end();
        return;
      }
      if (q.url === "/mid.css") {
        r.writeHead(302, { location: `http://localhost:${cdnPort}/z.css` });
        r.end();
        return;
      }
      if (q.url === "/here.css") {
        r.writeHead(302, { location: "/there.css" });
        r.end();
        return;
      }
      if (q.url === "/there.css") {
        r.writeHead(200, { "content-type": "text/css" });
        r.end("h1{margin:0}");
        return;
      }
      r.writeHead(200, { "content-type": "text/html" });
      r.end(
        `<!doctype html><link rel="stylesheet" href="http://localhost:${cdnPort}/s.css"><link rel="stylesheet" href="/go.css"><link rel="stylesheet" href="/here.css"><link rel="stylesheet" href="/mix.css"><h1>Hi</h1>` +
          `<img src="http://localhost:${cdnPort}/i.svg" alt=""><button onclick="this.textContent='Saving…'">Save</button>`,
      );
    });
    await new Promise<void>((res) => site?.listen(0, "127.0.0.1", () => res()));
    sitePort = portOf(site);
  });
  after(() => {
    site?.close();
    cdn?.close();
  });
  test("every request to the site carries them, through its own redirects and a press; none to the other origin does, through a redirect either", async () => {
    const r = await check(
      "/start",
      `http://127.0.0.1:${sitePort}`,
      JSON.stringify({ access: { id: "ID-7", secret: "SECRET-7" }, actAs: "a@example.com", jwt: "J.7" }),
    );
    assert.equal(r.rc, 0, r.out);
    assert.ok(siteSeen.length >= 2, `site saw ${siteSeen.length} request(s)`);
    for (const h of siteSeen) {
      assert.equal(h["cf-access-client-id"], "ID-7");
      assert.equal(h["x-portal-act-as"], "a@example.com");
      assert.equal(h["cf-access-jwt-assertion"], "J.7");
    }
    assert.ok(cdnSeen.length >= 2, `the other origin saw ${cdnSeen.length} request(s)`);
    assert.ok(cdnPaths.includes("/r.css"), `the redirect was followed: ${cdnPaths.join(", ")}`);
    assert.ok(sitePaths.includes("/there.css"), `the site's own redirect was followed: ${sitePaths.join(", ")}`);
    assert.ok(sitePaths.includes("/mid.css"), `a chain leaving the site was walked on it: ${sitePaths.join(", ")}`);
    assert.ok(cdnPaths.includes("/z.css"), `and reached its off-site hop: ${cdnPaths.join(", ")}`);
    for (const h of cdnSeen) {
      assert.equal(h["cf-access-client-id"], undefined);
      assert.equal(h["cf-access-client-secret"], undefined);
      assert.equal(h["x-portal-act-as"], undefined);
      assert.equal(h["cf-access-jwt-assertion"], undefined);
    }
  });
});

// ── the auth options on stdin become request headers ──
describe("CF-Access + act-as from stdin", { skip: SKIP }, () => {
  let http: Server | undefined;
  let seen: IncomingHttpHeaders[] = [];
  let port = 0;
  before(async () => {
    http = createHttpServer((q, r) => {
      seen.push(q.headers);
      r.writeHead(200, { "content-type": "text/html" });
      r.end("<!doctype html><h1>Hi</h1><button onclick=\"this.textContent='Saving…'\">Save</button>");
    });
    await new Promise<void>((res) => http?.listen(0, "127.0.0.1", () => res()));
    const a = http.address();
    port = typeof a === "object" && a !== null ? a.port : 0;
  });
  after(() => http?.close());
  test("the pair and the act-as person on stdin are sent on every request", async () => {
    seen = [];
    const r = await check(
      "/",
      `http://127.0.0.1:${port}`,
      JSON.stringify({ access: { id: "ID-9", secret: "SECRET-9" }, actAs: "someone@example.com" }),
    );
    assert.equal(r.rc, 0, r.out);
    assert.ok(seen.length > 0);
    for (const h of seen) {
      assert.equal(h["cf-access-client-id"], "ID-9");
      assert.equal(h["cf-access-client-secret"], "SECRET-9");
      assert.equal(h["x-portal-act-as"], "someone@example.com");
    }
  });
  test("a local Access token on stdin is sent as Cf-Access-Jwt-Assertion on every request", async () => {
    seen = [];
    const r = await check(
      "/",
      `http://127.0.0.1:${port}`,
      JSON.stringify({ access: null, actAs: "", jwt: "LOCAL.JWT.9" }),
    );
    assert.equal(r.rc, 0, r.out);
    assert.ok(seen.length > 0);
    for (const h of seen) {
      assert.equal(h["cf-access-jwt-assertion"], "LOCAL.JWT.9");
      assert.equal(h["cf-access-client-id"], undefined);
    }
  });
  test("no stdin options → no auth headers", async () => {
    seen = [];
    const r = await check("/", `http://127.0.0.1:${port}`);
    assert.equal(r.rc, 0, r.out);
    assert.ok(seen.length > 0 && seen.every((h) => h["cf-access-client-id"] === undefined));
  });
});

// The button-finding page is closed with its hold armed even when its load
// fails: an HTTP error there jumped to the cleanup, which closed the page
// unarmed, and a page that saves on its way out sent that save (Contextium
// v9.2.0 review). This server answers the first two loads of / (the blank and
// cut-off checks) and fails every later one — first the button-finding load —
// with an error page that saves on pagehide.
describe("an error page met while finding buttons", { skip: SKIP }, () => {
  let http: Server | undefined;
  let port = 0;
  let loads = 0;
  const posts: string[] = [];
  const page = (h1: string) =>
    `<!doctype html><h1>${h1}</h1><button>Save</button><script>addEventListener('pagehide',()=>{fetch('/api/err-save',{method:'POST',keepalive:true,body:'x'});navigator.sendBeacon('/api/err-beacon','x')})</script>`;
  before(async () => {
    http = createHttpServer((q, r) => {
      if (q.method !== "GET") {
        posts.push(`${q.method} ${q.url}`);
        r.writeHead(204);
        r.end();
        return;
      }
      if (q.url !== "/") {
        r.writeHead(404);
        r.end();
        return;
      }
      loads++;
      r.writeHead(loads <= 2 ? 200 : 500, { "content-type": "text/html" });
      r.end(page(loads <= 2 ? "Editor" : "Server error"));
    });
    await new Promise<void>((res) => http?.listen(0, "127.0.0.1", () => res()));
    const a = http.address();
    port = typeof a === "object" && a !== null ? a.port : 0;
  });
  after(() => http?.close());
  test("is unloadable, and its save on the way out never reaches the server", async () => {
    const r = await check("/", `http://127.0.0.1:${port}`);
    assert.equal(r.rc, 1, r.out);
    assert.match(r.out, /INTERACTION \/ unloadable HTTP 500/);
    // Blank, cut-off, button-finding (the first 500), then the covered check.
    assert.equal(loads, 4, `the button-finding load was the first that failed (${loads} loads)`);
    // A beacon is delivered after the page goes; give it time to land.
    await new Promise((res) => setTimeout(res, 1_000));
    assert.deepEqual(posts, [], `a write reached the server: ${posts.join(" ")}`);
  });
});

// A container starting or stopping on this machine makes Chrome fail every
// request it has open, and a page that lost its script has dead buttons.
// The server here cuts a file by sending part of it and
// closing the connection, which NETWORK_CUT_TEST_ERROR counts as that failure.
// Uncut, a route is loaded six times: blank, cut-off, the button list, each of
// its two presses, covered.
describe("when this machine's network changes", { skip: SKIP, concurrency: 3 }, () => {
  const CUT_FILE = "net::ERR_CONTENT_LENGTH_MISMATCH";
  const CUT_ADDRESS = "net::ERR_EMPTY_RESPONSE";
  /** One button that answers its click and saves, one that never answers (a real finding), one opted out. */
  const html = (route: string) =>
    `<!doctype html><title>t</title><h1>Editor</h1><button id="save">Save</button><button id="dead">Dead</button>` +
    `<button data-qa-feedback="opens a print dialog">Print</button><script src="/app.js?route=${route}"></script>`;
  const APP =
    `document.getElementById("save").onclick=(e)=>{e.target.textContent="Saving";fetch("/api/cut-save",{method:"POST",body:"x"});};` +
    `document.body.append("ready");`;
  interface Run {
    rc: number | null;
    out: string;
    err: string;
    loads: Record<string, number>;
    writes: string[];
  }
  /** Runs `argv(base)` against a site whose files are cut when `cut` says so of the route's nth load. */
  async function run(
    cut: (what: "script" | "address", route: string, n: number) => boolean,
    argv: (base: string) => string[],
    error = CUT_FILE,
    env: NodeJS.ProcessEnv = {},
  ): Promise<Run> {
    const loads: Record<string, number> = {};
    const writes: string[] = [];
    const site = createHttpServer((q, r) => {
      r.setHeader("connection", "close");
      const u = new URL(q.url ?? "/", "http://x");
      if (q.method !== "GET") {
        writes.push(`${q.method} ${q.url}`);
        r.end();
      } else if (u.pathname === "/app.js") {
        const route = u.searchParams.get("route") ?? "";
        const gone = cut("script", route, loads[route] ?? 0);
        r.writeHead(200, { "content-type": "text/javascript", "content-length": APP.length });
        if (!gone) return void r.end(APP);
        r.write(APP.slice(0, 3));
        setTimeout(() => r.socket?.destroy(), 30);
      } else if (u.pathname === "/favicon.ico") {
        r.writeHead(404);
        r.end();
      } else {
        const n = (loads[u.pathname] = (loads[u.pathname] ?? 0) + 1);
        if (cut("address", u.pathname, n)) return void r.socket?.destroy();
        r.writeHead(200, { "content-type": "text/html" });
        r.end(html(u.pathname));
      }
    });
    await new Promise<void>((res) => site.listen(0, "127.0.0.1", () => res()));
    const a = site.address();
    const base = `http://127.0.0.1:${typeof a === "object" && a !== null ? a.port : 0}`;
    try {
      const r = await launch(argv(base), {
        NETWORK_CUT_TEST_ERROR: error,
        NETWORK_CUT_TEST_WAITS_MS: "0,0,0",
        ...env,
      });
      return { ...r, loads, writes };
    } finally {
      site.closeAllConnections();
      site.close();
    }
  }
  const module = (pages: string) => (base: string) => [MODULE, base, pages];
  const UNCUT =
    `INTERACTION / no-feedback "Dead" changed nothing on screen within 150 ms of the click\n` +
    `SKIPPED / "Print" opens a print dialog\n` +
    `interaction: 1 route(s), pressed 2 of 2 button(s) (cap 25 per route), 1 finding(s), 1 skipped\n`;

  test("nothing cut: six loads, one real finding", async () => {
    const r = await run(() => false, module("/"));
    assert.deepEqual([r.rc, r.out, r.err, r.loads], [9, UNCUT, "", { "/": 6 }]);
    assert.deepEqual(r.writes, []);
  });
  for (const [load, n] of [
    ["blank check's", 1],
    ["button list's", 3],
    ["first press's", 4],
  ] as const) {
    test(`a script cut once, on the ${load} load: that load alone is done again, and the report is the uncut one`, async () => {
      const r = await run((what, _route, at) => what === "script" && at === n, module("/"));
      assert.deepEqual([r.rc, r.out, r.loads], [9, UNCUT, { "/": 7 }], r.err);
      assert.equal(r.err.match(/this machine's network changed and cut 1 file; trying again/g)?.length, 1, r.err);
      assert.deepEqual(r.writes, []);
    });
  }
  test("the page's own address cut once: loaded again, and the report is the uncut one", async () => {
    const r = await run((what, _route, at) => what === "address" && at === 1, module("/"), CUT_ADDRESS);
    assert.deepEqual([r.rc, r.out, r.loads], [9, UNCUT, { "/": 7 }], r.err);
  });
  for (const [what, error] of [
    ["script", CUT_FILE],
    ["address", CUT_ADDRESS],
  ] as const) {
    test(`the page's ${what} cut on every load: exit 1 and one line naming the network change`, async () => {
      const r = await run((w) => w === what, module("/"), error);
      assert.equal(r.rc, 1, r.err);
      assert.match(
        r.out,
        /^INTERACTION \/ unloadable this machine's network changed during all 4 tries [^\n]*\ninteraction: 1 route\(s\), pressed 0 of 0 button\(s\) \(cap 25 per route\), 1 finding\(s\), 0 skipped\n$/,
      );
      assert.deepEqual(r.loads, { "/": 4 });
      assert.deepEqual(r.writes, []);
    });
  }
  test("one press cut on every load: its route stops there, and the route beside it is checked as usual", async () => {
    const r = await run((what, route, n) => what === "script" && route === "/bad" && n >= 4, module("/bad /good"));
    assert.equal(r.rc, 1, r.err);
    const bad = r.out.split("\n").filter((l) => l.startsWith("INTERACTION /bad"));
    assert.equal(bad.length, 1, r.out);
    assert.match(bad[0] ?? "", /unloadable this machine's network changed/);
    assert.match(r.out, /^INTERACTION \/good no-feedback "Dead"/m);
    // Three whole loads and the press's four tries; no second press and no covered check.
    assert.deepEqual(r.loads, { "/bad": 7, "/good": 6 });
    assert.match(r.out, /pressed 2 of 4 button\(s\)/);
    assert.deepEqual(r.writes, []);
  });
  test("through interaction-check.ts, a page cut on every load leaves no stamp", async () => {
    const wrapper = stamping();
    const done = join(TMP, "done");
    const r = await run(
      (what) => what === "script",
      (base) => wrapper(base, "/"),
      CUT_FILE,
      { QA_DONE_DIR: done },
    );
    assert.equal(r.rc, 1, r.err);
    assert.match(r.out, /unloadable this machine's network changed/);
    assert.equal(existsSync(done), false, "no stamp was written");
  });
});

// A page still loading holds as still as a finished one: on a busy machine a
// loading screen was read as a page with no buttons, and passed. The pages here show a grey block marked aria-busy until
// something late draws their buttons. A page with two buttons is loaded six
// times: blank, cut-off, the button list, each press, covered. One with nothing
// to press is listed twice, so five times.
describe("while a page is still loading", { skip: SKIP, concurrency: 8 }, () => {
  /** What the server does with one file: answers after `ms`, never answers, drops the connection, or cuts the file short. */
  type Answer = { ms?: number; status?: number; type?: string; body?: string } | "never" | "drop" | "cut";
  interface Site {
    /** The nth load's HTML; "never" leaves the page's own address unanswered. */
    html: (n: number, route: string) => string | "never";
    /** How long the nth load's HTML takes to answer; at once when absent. */
    htmlMs?: (n: number, route: string) => number;
    /** Each file by its name in `file()`. */
    files?: Record<string, (n: number) => Answer>;
  }
  interface Seen {
    rc: number | null;
    out: string;
    err: string;
    loads: Record<string, number>;
    /** Each file asked for, with when it was answered or given up on. */
    asked: { name: string; n: number; at: number; ended: number }[];
    /** When each load's HTML was asked for, then when the program ended. */
    times: number[];
  }
  /** A limit for the pages that never finish: long enough that a sound load on a busy machine is inside it. */
  const LIMIT = { QA_LOADING_MS: "15000" };
  const JS = "text/javascript";
  const file = (name: string, n: number) => `/f/${name}?n=${n}`;
  const TWO =
    `<h1>Team</h1><button onclick="this.textContent='Saving'">A</button>` +
    `<button onclick="this.textContent='Saving'">B</button>`;
  const DRAW = `document.getElementById("m").innerHTML=${JSON.stringify(TWO)};`;
  const PRINT = `<button data-qa-feedback="opens a print dialog">Print</button>`;
  /** The loading screen, then whatever draws the page. */
  const shell = (rest: string) =>
    `<!doctype html><title>t</title><main id="m"><div aria-busy="true" style="height:40px;width:200px;background:#ccc">` +
    `</div></main>${rest}`;
  const importing = (name: string, n: number) => `<script>import("${file(name, n)}")</script>`;
  const js =
    (ms = 0): (() => Answer) =>
    () => ({ ms, type: JS, body: DRAW });

  async function run(
    site: Site,
    argv: (base: string) => string[] = (base) => [MODULE, base, "/"],
    env: NodeJS.ProcessEnv = {},
  ): Promise<Seen> {
    const loads: Record<string, number> = {};
    const asked: Seen["asked"] = [];
    const times: number[] = [];
    const server = createHttpServer((q, r) => {
      r.setHeader("connection", "close");
      const u = new URL(q.url ?? "/", "http://x");
      const name = u.pathname.startsWith("/f/") ? u.pathname.slice(3) : undefined;
      if (name === undefined) {
        if (u.pathname === "/favicon.ico") return void r.writeHead(404).end();
        const n = (loads[u.pathname] = (loads[u.pathname] ?? 0) + 1);
        times.push(Date.now());
        const html = site.html(n, u.pathname);
        if (html !== "never")
          setTimeout(
            () => r.writeHead(200, { "content-type": "text/html" }).end(html),
            site.htmlMs?.(n, u.pathname) ?? 0,
          );
        return;
      }
      const n = Number(u.searchParams.get("n"));
      const entry = { name, n, at: Date.now(), ended: 0 };
      asked.push(entry);
      r.on("close", () => (entry.ended = Date.now()));
      const a = site.files?.[name]?.(n) ?? { status: 404 };
      if (a === "never") return;
      if (a === "drop") return void r.socket?.destroy();
      if (a === "cut") {
        r.writeHead(200, { "content-type": JS, "content-length": 100 }).write("//");
        setTimeout(() => r.socket?.destroy(), 30);
        return;
      }
      setTimeout(
        () => r.writeHead(a.status ?? 200, { "content-type": a.type ?? "application/json" }).end(a.body ?? "{}"),
        a.ms ?? 0,
      );
    });
    await new Promise<void>((res) => server.listen(0, "127.0.0.1", () => res()));
    const at = server.address();
    try {
      const r = await launch(argv(`http://127.0.0.1:${typeof at === "object" && at !== null ? at.port : 0}`), env);
      times.push(Date.now());
      return { ...r, loads, asked, times };
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
  const summary = (pressed: number, of: number, findings = 0, skipped = 0, routes = 1) =>
    `interaction: ${routes} route(s), pressed ${pressed} of ${of} button(s) (cap 25 per route), ${findings} finding(s), ${skipped} skipped\n`;
  const SKIPPED = `SKIPPED / "Print" opens a print dialog\n`;
  /** The one line of a route that never finished, naming `why`. */
  const stuckLine = (route: string, why: string) =>
    new RegExp(`^INTERACTION ${route} unloadable the page was still loading after 15 s, [^\\n]*${why}[^\\n]*$`, "m");
  const unloadable = (out: string) => out.split("\n").filter((l) => l.includes(" unloadable "));

  for (const [what, rest] of [
    ["script fetched by import()", (n: number) => importing("app", n)],
    ["blocking script", (n: number) => `<script src="${file("app", n)}"></script>`],
    ["data request", (n: number) => `<script>fetch("${file("data", n)}").then(()=>{${DRAW}})</script>`],
    [
      "XHR",
      (n: number) =>
        `<script>const x=new XMLHttpRequest();x.onload=()=>{${DRAW}};x.open("GET","${file("data", n)}");x.send()</script>`,
    ],
  ] as const) {
    test(`a late ${what}, by 4 s: its two buttons are pressed`, async () => {
      const r = await run({ html: (n) => shell(rest(n)), files: { app: js(4_000), data: () => ({ ms: 4_000 }) } });
      assert.deepEqual([r.rc, r.out, r.loads], [0, summary(2, 2), { "/": 6 }], r.err);
    });
  }
  test("a blocking script 32 s late on one load is waited for, past the 30 s the check once gave it", async () => {
    const r = await run({
      html: (n) => shell(`<script src="${file("app", n)}"></script>`),
      files: { app: (n) => js(n === 1 ? 32_000 : 0)() },
    });
    assert.deepEqual([r.rc, r.out], [0, summary(2, 2)], r.err);
  });
  test("a stylesheet 4 s late that shows the buttons: both are pressed", async () => {
    // Added by a script: Chrome stops reading the HTML at a stylesheet written into it, which would hide the wait.
    const late = (n: number) =>
      `<script>document.body.append(Object.assign(document.createElement("link"),{rel:"stylesheet",href:"${file("css", n)}"}))</script>`;
    const r = await run({
      html: (n) =>
        `<!doctype html><title>t</title><style>#box{display:none}</style><p>Loading</p><div id="box">${TWO}</div>${late(n)}`,
      files: { css: () => ({ ms: 4_000, type: "text/css", body: "#box{display:block!important}" }) },
    });
    assert.deepEqual([r.rc, r.out], [0, summary(2, 2)], r.err);
  });

  const stuckBesideSound: Site = {
    html: (n, route) => (route === "/stuck" ? shell(importing("never", n)) : TWO),
    files: { never: () => "never" },
  };
  test("a script never answered: one line naming it, exit 1, and the route beside it is checked as usual", async () => {
    const r = await run(stuckBesideSound, (base) => [MODULE, base, "/stuck /sound"], LIMIT);
    assert.equal(r.rc, 1, r.err);
    assert.match(r.out, stuckLine("/stuck", "waiting for http://127\\.0\\.0\\.1:\\d+/f/never\\?n=2"));
    assert.equal(r.out.split("\n").filter((l) => l.startsWith("INTERACTION")).length, 1, r.out);
    assert.ok(r.out.endsWith(summary(2, 2, 1, 0, 2)), r.out);
    assert.deepEqual(r.loads, { "/stuck": 2, "/sound": 6 });
  });
  test("through interaction-check.ts it leaves no stamp, and a clean run on that same tree leaves one", async () => {
    const wrapper = stamping();
    const done = join(TMP, "done-loading");
    const env = { ...LIMIT, QA_DONE_DIR: done };
    const stuck = await run(stuckBesideSound, (base) => wrapper(base, "/stuck /sound"), env);
    assert.equal(stuck.rc, 1, stuck.err);
    assert.equal(existsSync(done), false, "no stamp was written");
    const clean = await run(stuckBesideSound, (base) => wrapper(base, "/sound"), env);
    assert.equal(clean.rc, 0, clean.out + clean.err);
    assert.equal(readdirSync(done).filter((f) => f.startsWith("interaction-")).length, 1);
  });
  for (const [what, html, why] of [
    ["blocking script", (n: number) => shell(`<script src="${file("never", n)}"></script>`), "/f/never\\?n=1"],
    ["own address", () => "never" as const, "waiting for http://127\\.0\\.0\\.1:\\d+/"],
  ] as const) {
    test(`a page whose ${what} is never answered gets the same line, not Playwright's timeout`, async () => {
      const r = await run({ html, files: { never: () => "never" } }, undefined, LIMIT);
      assert.equal(r.rc, 1, r.err);
      assert.match(r.out, stuckLine("/", why));
      assert.doesNotMatch(r.out, /page\.goto/);
      assert.deepEqual(r.loads, { "/": 1 });
    });
  }
  for (const [load, at, drawn, pressed, of, skipped] of [
    ["first list", 3, true, 0, 0, 0],
    ["second list", 4, false, 0, 0, 0],
    ["first press", 4, true, 0, 2, 1],
    ["covered check", 6, true, 2, 2, 1],
  ] as const) {
    test(`a script never answered on the ${load}'s load alone: one line, no unpressed, and the route stops`, async () => {
      const r = await run(
        {
          html: (n) => shell(PRINT + importing("app", n)),
          files: { app: (n) => (n === at ? "never" : { type: JS, body: drawn ? DRAW : "" }) },
        },
        undefined,
        LIMIT,
      );
      assert.equal(r.rc, 1, r.err);
      assert.match(r.out, stuckLine("/", `/f/app\\?n=${at}`));
      assert.equal(unloadable(r.out).length, 1, r.out);
      assert.ok(r.out.endsWith((skipped ? SKIPPED : "") + summary(pressed, of, 1, skipped)), r.out);
      assert.equal(r.out.split("SKIPPED").length - 1, skipped, r.out);
      assert.deepEqual(r.loads, { "/": at });
    });
  }
  test("--checks cut-off alone fails the same way", async () => {
    const r = await run(
      { html: (n) => shell(importing("never", n)), files: { never: () => "never" } },
      (base) => [MODULE, base, "/", "cut-off"],
      LIMIT,
    );
    assert.equal(r.rc, 1, r.err);
    assert.match(r.out, stuckLine("/", "/f/never\\?n=1"));
    assert.deepEqual(r.loads, { "/": 1 });
  });
  for (const at of [1, 2]) {
    test(`a page that stops answering the browser on load ${at} fails at the limit and never hangs the run`, async () => {
      const r = await run(
        { html: (n) => TWO + (n === at ? `<script>setTimeout(()=>{for(;;);},300)</script>` : "") },
        undefined,
        LIMIT,
      );
      assert.equal(r.rc, 1, r.err);
      assert.match(r.out, stuckLine("/", "http://127\\.0\\.0\\.1:\\d+/"));
      assert.deepEqual(r.loads, { "/": at });
    });
  }

  for (const [what, html, why] of [
    [
      "never draws another frame stops the cut-off scan of a sideways board",
      () =>
        readFileSync(join(SITE, "cutoffboard", "index.html"), "utf8").replace(
          "<title>",
          "<script>const held=[];window.requestAnimationFrame=(draw)=>held.push(draw)</script><title>",
        ),
      "the cut-off check",
    ],
    [
      "stops answering just after a press ends that press",
      () => `<h1>Team</h1><button onclick="setTimeout(()=>{for(;;);},20)">Save</button>`,
      'the press of "Save"',
    ],
  ] as const) {
    test(`a page that ${what} at the limit: one line, exit 1, and the route beside it is checked as usual`, async () => {
      const r = await run(
        { html: (_n, route) => (route === "/stuck" ? html() : TWO) },
        (base) => [MODULE, base, "/stuck /sound"],
        LIMIT,
      );
      assert.equal(r.rc, 1, r.out + r.err);
      const line = `INTERACTION /stuck unloadable the page had not answered ${why} 15 s after its load began, so it was not checked`;
      assert.deepEqual(unloadable(r.out), [line], r.out);
      assert.equal(r.loads["/sound"], 6, "the route beside it is checked whole");
    });
  }

  for (const [what, beside, pressed] of [
    ["alone", "", 1],
    ["beside a working one", `<button onclick="this.textContent='Saving'">A</button>`, 2],
  ] as const) {
    test(`a placeholder button ${what}, replaced ten times a second for 3 s: the dead Save drawn after it is found at the first look`, async () => {
      const r = await run({
        html: () =>
          `<h1>Team</h1>${beside}<main id="m"></main><script>const m=document.getElementById("m");let n=0;` +
          `const t=setInterval(()=>{m.innerHTML=++n<30?"<button disabled>"+["Load","Wait"][n%2]+"</button>":"<button>Save</button>";` +
          `if(n===30)clearInterval(t)},100)</script>`,
      });
      assert.equal(r.rc, 9, r.out + r.err);
      assert.match(r.out, /^INTERACTION \/ no-feedback "Save" changed nothing on screen/m);
      assert.ok(r.out.endsWith(summary(pressed, pressed, 1)), r.out);
      assert.deepEqual(r.loads, { "/": 4 + pressed });
    });
  }
  test("a button whose label never stops changing is text: judged, not failed at the limit", async () => {
    const r = await run(
      {
        html: () =>
          `<h1>Code</h1><button id="b" onclick="document.body.append('Sent')">Resend in 59</button>` +
          `<script>let n=0;setInterval(()=>{b.textContent="Resend in "+(10+n++%50)},100)</script>`,
      },
      undefined,
      LIMIT,
    );
    assert.deepEqual([r.rc, r.loads], [0, { "/": 5 }], r.out + r.err);
  });

  test("buttons drawn 3 s late with nothing loading, on the first list's load only: both are pressed", async () => {
    const r = await run({ html: (n) => shell(`<script>setTimeout(()=>{${DRAW}},${n === 3 ? 3_000 : 0})</script>`) });
    assert.deepEqual([r.rc, r.out], [0, summary(2, 2)], r.err);
  });
  test("a dead button drawn 1.5 s late with nothing loading, on every load: it is pressed and reported", async () => {
    const dead = `document.getElementById("m").innerHTML="<h1>Team</h1><button>Save</button>";`;
    const r = await run({ html: () => shell(`<script>setTimeout(()=>{${dead}},1500)</script>`) });
    assert.equal(r.rc, 9, r.out + r.err);
    assert.match(r.out, /^INTERACTION \/ no-feedback "Save" changed nothing on screen/m);
    assert.ok(r.out.endsWith(summary(1, 1, 1)), r.out);
    assert.deepEqual(r.loads, { "/": 6 });
  });
  test("a button drawn 1.5 s late on every load, under a link at a phone's width: the covered check sees it", async () => {
    const late =
      `<meta name="viewport" content="width=device-width"><style>#over{display:none}@media(max-width:400px){#over{display:block;position:fixed;inset:0;background:#fff}}</style>` +
      `<button onclick="this.textContent='Saving'">Save</button><a id="over" href="#more">More</a>`;
    const r = await run({
      html: () =>
        shell(`<script>setTimeout(()=>{document.getElementById("m").innerHTML=${JSON.stringify(late)}},1500)</script>`),
    });
    assert.equal(r.rc, 9, r.out + r.err);
    assert.match(r.out, /^INTERACTION \/ covered "Save" is under "More"'s hit area at 390 px/m);
    assert.ok(r.out.endsWith(summary(1, 1, 1)), r.out);
  });
  test("a page whose one button is opted out is listed twice and reported once", async () => {
    const r = await run({ html: () => `<h1>Report</h1>${PRINT}` });
    assert.deepEqual([r.rc, r.out, r.loads], [0, SKIPPED + summary(0, 0, 0, 1), { "/": 5 }], r.err);
  });
  test("a page with no buttons passes, one load more than before", async () => {
    const r = await run({ html: () => "<h1>Report</h1><p>Nothing to press.</p>" });
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(0, 0), { "/": 5 }], r.err);
  });
  test("an image and a frame's own data that never answer are not waited for", async () => {
    const r = await run({
      html: (n) =>
        `<h1>Book</h1><button onclick="this.textContent='Saving'">A</button><img alt="" src="${file("img", n)}">` +
        `<iframe src="${file("frame", n)}"></iframe>`,
      files: {
        img: () => "never",
        frame: (n) => ({ type: "text/html", body: `<p>Times</p><script>fetch("${file("times", n)}")</script>` }),
        times: () => "never",
      },
    });
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(1, 1), { "/": 5 }], r.err);
    // The press's load: both were still open when its page closed, after the wait for stillness.
    for (const name of ["img", "times"]) {
      const a = r.asked.find((x) => x.name === name && x.n === 4);
      assert.ok(a !== undefined && a.ended - a.at >= 1_000, `${name} stayed open: ${JSON.stringify(a)}`);
    }
  });
  test("text that never stops: judged 8 s after the last file, however late that file was", async () => {
    const r = await run({
      html: (n) => shell(`<p id="t"></p><script>setInterval(()=>{t.append("x")},100)</script>${importing("app", n)}`),
      files: { app: (n) => js(n === 3 ? 12_000 : 0)() },
    });
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(2, 2), { "/": 6 }], r.err);
    // Each load after the blank check's ends when the next begins. The browser hears of an answer just after it is sent.
    for (const a of r.asked.filter((x) => x.n > 1)) {
      const judged = (r.times[a.n] ?? 0) - a.ended;
      assert.ok(judged >= 7_900, `load ${a.n} was judged ${judged} ms after its last file`);
    }
  });
  test("a script answered 404 and one whose connection drops have finished", async () => {
    const r = await run({
      html: (n) =>
        `<button onclick="this.textContent='Saving'">A</button><script src="${file("gone", n)}"></script>` +
        `<script src="${file("dropped", n)}"></script>`,
      files: { gone: () => ({ status: 404 }), dropped: () => "drop" },
    });
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(1, 1), { "/": 5 }], r.err);
  });
  test("a script that asks for another half a second after it arrives: the second is waited for too", async () => {
    const r = await run({
      html: (n) => shell(importing("first", n)),
      files: {
        first: (n) => ({ type: JS, body: `setTimeout(()=>import("${file("app", n)}"),500)` }),
        app: js(3_000),
      },
    });
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(2, 2), { "/": 6 }], r.err);
  });
  test("a page that sends itself elsewhere with a request still open: the page it lands on is judged at once", async () => {
    // The browser never says how the old page's request ended.
    const away = (n: number) =>
      `<script>fetch("${file("never", n)}");import("${file("never", n)}");setTimeout(()=>location.replace("/there"),300)</script>`;
    const r = await run(
      { html: (n, route) => (route === "/there" ? TWO : shell(away(n))), files: { never: () => "never" } },
      undefined,
      LIMIT,
    );
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(2, 2), { "/": 6, "/there": 6 }], r.err);
  });
  test("a page that only changes its address while its data loads is still waited for", async () => {
    const r = await run({
      html: (n) =>
        shell(
          `<script>fetch("${file("data", n)}").then(()=>{${DRAW}});setTimeout(()=>history.pushState({},"","/#here"),300)</script>`,
        ),
      files: { data: () => ({ ms: 3_000 }) },
    });
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(2, 2), { "/": 6 }], r.err);
  });
  test("a page that asks for a file on its way out: only the page it lands on is waited for", async () => {
    // The keepalive request starts after the move to /there does, and still belongs to the page being left.
    const away = (n: number) =>
      `<script>location.replace("/there");setTimeout(()=>fetch("${file("never", n)}",{keepalive:true}),200)</script>`;
    const r = await run(
      {
        html: (n, route) => (route === "/there" ? TWO : shell(away(n))),
        htmlMs: (_n, route) => (route === "/there" ? 800 : 0),
        files: { never: () => "never" },
      },
      undefined,
      LIMIT,
    );
    assert.deepEqual([r.rc, r.out], [0, summary(2, 2)], r.err);
    assert.ok(r.asked.length > 0, "the old page asked for its file");
  });
  test("a page that changes its address while a move it never makes is pending is still waited for", async () => {
    const r = await run({
      html: (n) =>
        shell(
          `<script>fetch("${file("data", n)}").then(()=>{${DRAW}});setTimeout(()=>{location.href="${file("nowhere", n)}"},100);` +
            `setTimeout(()=>history.replaceState({},"","/#here"),400)</script>`,
        ),
      files: { data: () => ({ ms: 4_000 }), nowhere: () => ({ ms: 1_000, status: 204 }) },
    });
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(2, 2), { "/": 6 }], r.err);
  });
  test("a request that comes and goes inside one look starts the wait again", async () => {
    // The look that would have been the last still one reads the page, then a whole request passes before it answers.
    // Chrome reports the request's end only after the look, so the look finds it open.
    const during = (n: number) =>
      `<script>const real=document.querySelectorAll.bind(document);let looks=0;document.querySelectorAll=(s)=>{const seen=real(s);` +
      `if(++looks===7){const x=new XMLHttpRequest();x.open("GET","${file("data", n)}",false);x.send();for(const t=Date.now();Date.now()-t<200;);setTimeout(()=>{${DRAW}},600)}` +
      `return seen}</script>`;
    const r = await run({
      html: (n) => shell(n === 3 ? during(n) : `<script>${DRAW}</script>`),
      files: { data: () => ({}) },
    });
    // Six loads: the first list, load 3, found both, with no second look.
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(2, 2), { "/": 6 }], r.err);
    assert.equal(r.asked.length, 1);
  });
  test("a page whose HTML comes just before the limit is not judged after it", async () => {
    const r = await run({ html: () => TWO, htmlMs: () => 14_500 }, undefined, LIMIT);
    assert.equal(r.rc, 1, r.err);
    assert.match(r.out, stuckLine("/", "http://127\\.0\\.0\\.1:\\d+/"));
    assert.deepEqual(r.loads, { "/": 1 });
  });
  test("a page that polls every 3 s is judged between two polls", async () => {
    const r = await run({
      html: (n) => `${TWO}<script>setInterval(()=>fetch("${file("poll", n)}"),3000)</script>`,
      files: { poll: () => ({}) },
    });
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(2, 2), { "/": 6 }], r.err);
  });
  test("a page that polls without a pause fails, naming the address it keeps asking", async () => {
    const r = await run(
      {
        html: (n) => `${TWO}<script>const ask=()=>fetch("${file("poll", n)}").then(ask);ask()</script>`,
        files: { poll: () => ({ ms: 100 }) },
      },
      undefined,
      LIMIT,
    );
    assert.equal(r.rc, 1, r.err);
    assert.match(r.out, stuckLine("/", "/f/poll\\?n=2"));
  });
  test("a request that comes and goes between two looks starts the wait again", async () => {
    const late = (n: number) =>
      `<script>setTimeout(()=>fetch("${file("data", n)}").then(()=>setTimeout(()=>{${DRAW}},600)),1100)</script>`;
    const r = await run({ html: (n) => shell(late(n)), files: { data: () => ({ ms: 10 }) } });
    // Six loads: the first list found both, with no second look.
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(2, 2), { "/": 6 }], r.err);
  });
  test("buttons that never stop changing fail at the limit, with a line that says so", async () => {
    const r = await run(
      {
        html: () =>
          `<main id="m">${TWO}</main><script>setInterval(()=>m.append(document.createElement("button")),100)</script>`,
      },
      undefined,
      LIMIT,
    );
    assert.equal(r.rc, 1, r.err);
    assert.match(r.out, stuckLine("/", "its buttons kept changing"));
    assert.ok(r.out.endsWith(summary(0, 0, 1)), r.out);
  });
  test("the network cut on the second look: that look alone is done again", async () => {
    const r = await run(
      {
        html: (n) =>
          `<h1>Report</h1><button data-qa-feedback="opens a print dialog">Print ${n}</button><script src="${file("app", n)}"></script>`,
        files: { app: (n) => (n === 4 ? "cut" : { type: JS, body: "" }) },
      },
      undefined,
      { NETWORK_CUT_TEST_ERROR: "net::ERR_CONTENT_LENGTH_MISMATCH", NETWORK_CUT_TEST_WAITS_MS: "0,0,0" },
    );
    const line = `SKIPPED / "Print 5" opens a print dialog\n`;
    assert.deepEqual([r.rc, r.out, r.loads], [0, line + summary(0, 0, 0, 1), { "/": 6 }], r.err);
  });
  test("a page that finishes at once never waits to the limit: its whole run ends inside one", async () => {
    const started = Date.now();
    const r = await run({ html: (n) => shell(`<script src="${file("app", n)}"></script>`), files: { app: js() } });
    const took = Date.now() - started;
    assert.deepEqual([r.rc, r.out, r.loads], [0, summary(2, 2), { "/": 6 }], r.err);
    assert.ok(took < 90_000, `six loads took ${took} ms`);
  });
});

// Read after every case above ran: the pages POST on every click.
describe("no write the check holds ever reaches the server", { skip: SKIP }, () => {
  test("no POST reached the server", () =>
    assert.equal(serverLog().includes('"POST '), false, `a held POST reached the server:\n${serverLog()}`));
  test("the log is being read (the page GETs are in it)", () => assert.match(serverLog(), /"GET \/good\//));
});

#!/usr/bin/env -S node --experimental-strip-types
// interaction-check.test.ts — interaction-check.ts, the wrapper: its usage
// exits, the missing-Playwright exit, the CF-Access + act-as headers it hands
// the browser, the browser module's verdict passed through as its own exit, and
// the stamp a clean run with --repo writes — the one mark-qa-done.ts --tree
// refuses a served app without. What the browser module judges on each page is
// interaction-check.browser.test.ts's. The wrapper is spawned, never imported.
//
// The browser cases need a Playwright with an installed chromium (the same one
// screenshot.ts uses); without it they report SKIP rather than a pass. A test
// never downloads a browser: QA_NO_INSTALL=1 keeps the first-use install off.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/tests/interaction-check.test.ts
//
// peers:
//   .agents/skills/qa/scripts/interaction-check.ts
//   .agents/skills/qa/scripts/interaction-check.browser.ts
//   .agents/skills/qa/scripts/mark-qa-done.ts

import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { qaPlaywrightNodeModules, qaSightStampPath } from "../lib.ts";
import { waitUntil } from "../../../../packages/test-limits/test-limits.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT_DIR = join(HERE, "..");
const SCRIPT = join(SCRIPT_DIR, "interaction-check.ts");
const MARK = join(SCRIPT_DIR, "mark-qa-done.ts");
const CODE_REVIEW = join(SCRIPT_DIR, "../../review/code-review.ts");
const SITE = join(HERE, "fixtures", "interaction-site");

// This suite's browsers keep their shared-memory files in TMPDIR, and Chromium can leave one at exit;
// the suite, the programs it starts and their browsers all write in a folder it removes.
const TMP = mkdtempSync(join(tmpdir(), "ic-test-"));
process.env.TMPDIR = TMP;

process.env.QA_NO_INSTALL = "1";
const SKIP = qaPlaywrightNodeModules() === undefined ? "no Playwright with an installed chromium" : false;
if (SKIP) process.stdout.write("interaction-check.test.ts: SKIP — no Playwright with an installed chromium\n");

const BIN = join(TMP, "bin");
mkdirSync(BIN);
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
chmodSync(join(BIN, "op"), 0o755);

function run(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  cwd?: string,
): Promise<{ rc: number | null; out: string }> {
  return new Promise((res) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", script, ...args], {
      env: { ...hermeticEnv(), PATH: `${BIN}:${process.env.PATH}`, ...env },
      cwd,
    });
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

after(() => rmSync(TMP, { recursive: true, force: true }));

/**
 * process.env without the host's 1Password settings and service-token pair,
 * installs forbidden. HOME stays real here because the browser cases need the
 * host's Playwright; the `--auth-op-item item1` cases go through the stub `op`.
 */
function hermeticEnv(): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, QA_NO_INSTALL: "1" };
  for (const k of ["OP_CONNECT_HOST", "OP_CONNECT_TOKEN", "OP_SERVICE_ACCOUNT_TOKEN", "QA_CF_ACCESS_ID", "QA_CF_ACCESS_SECRET"])
    delete e[k];
  // Snapshot checks belong to this fixture, independently of the calling review.
  e.CODE_REVIEW_LOOP_ID = `qa-interaction-test-${process.pid}`;
  return e;
}

// ── usage and refusals: no browser needed ──
test("no --url → 2 with usage", async () => {
  const r = await run(SCRIPT, ["--pages", "/"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /usage: interaction-check\.ts/);
});
test("blank --pages → 2", async () =>
  assert.equal((await run(SCRIPT, ["--url", "http://127.0.0.1:1", "--pages", "  "])).rc, 2));
// A tab- or newline-only list is blank too: it used to pass, split to zero
// routes, exit 0 and stamp the tree with no button pressed.
test("tab-and-newline-only --pages → 2 with usage", async () => {
  const r = await run(SCRIPT, ["--url", "http://127.0.0.1:1", "--pages", "\t\n"]);
  assert.equal(r.rc, 2, r.out);
  assert.match(r.out, /usage: interaction-check\.ts/);
});
test("unknown flag → 2", async () => {
  const r = await run(SCRIPT, ["--url", "http://127.0.0.1:1", "--pages", "/", "--bogus", "1"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /interaction-check: unknown flag: --bogus/);
});
test("a malformed --expect-status → 2, naming the entry", async () => {
  const r = await run(SCRIPT, ["--url", "http://127.0.0.1:1", "--pages", "/", "--expect-status", "/x=301"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /interaction-check: --expect-status: \/x=301 is not <route>=<4xx or 5xx code>/);
});
test("a bare --expect-status at the end → 2, never an empty allowance", async () => {
  const r = await run(SCRIPT, ["--url", "http://127.0.0.1:1", "--pages", "/", "--expect-status"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /interaction-check: --expect-status needs a value/);
});
test("--auth-op-item unresolved → 2", async () => {
  const r = await run(SCRIPT, ["--url", "http://127.0.0.1:1", "--pages", "/", "--auth-op-item", "item1"], {
    STUB_OP: "fail",
  });
  assert.equal(r.rc, 2);
  assert.match(r.out, /service token unresolved from 1Password item item1/);
});
// Pressing buttons on a deployed site can change real records, so a host off
// this machine is refused before any credential or browser work.
test("a deployed host → 2, naming the host and serve.ts --before/--after", async () => {
  const r = await run(SCRIPT, ["--url", "https://app.example.com", "--pages", "/"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /interaction-check: app\.example\.com is not this machine/);
  assert.match(r.out, /serve\.ts --before\/--after/);
});
test("a LAN address is not this machine either → 2", async () => {
  const r = await run(SCRIPT, ["--url", "http://192.168.1.57:4321", "--pages", "/"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /192\.168\.1\.57 is not this machine/);
});
test("a --pages route that is an absolute URL off this machine → 2", async () => {
  // new URL(route, base) lets an absolute route replace the base entirely.
  for (const pages of ["/ https://app.example.com/reviews", "//app.example.com/"]) {
    const r = await run(SCRIPT, ["--url", "http://127.0.0.1:1", "--pages", pages]);
    assert.equal(r.rc, 2, pages);
    assert.match(r.out, /app\.example\.com is not this machine/);
  }
});
test("an --url that is not a URL → 2", async () => {
  const r = await run(SCRIPT, ["--url", "not a url", "--pages", "/"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /--url not a url is not a URL/);
});
for (const url of ["http://localhost:1/", "http://[::1]:9/", "http://127.0.0.1:1"]) {
  test(`${url} passes the host check (stops later, at Playwright)`, async () => {
    const empty = join(TMP, "empty-loop");
    mkdirSync(join(empty, "home"), { recursive: true });
    const r = await run(SCRIPT, ["--url", url, "--pages", "/"], {
      PATH: BIN,
      HOME: join(empty, "home"),
      PLAYWRIGHT_BROWSERS_PATH: empty,
    });
    assert.equal(r.rc, 7, r.out);
    assert.doesNotMatch(r.out, /is not this machine/);
  });
}
test("--checks with anything but cut-off → 2, naming cut-off", async () => {
  const r = await run(SCRIPT, ["--url", "http://127.0.0.1:1", "--pages", "/", "--checks", "nonsense"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /interaction-check: --checks nonsense is not a check — the one is cut-off/);
});
// The cut-off check presses nothing, so it may read a deployed site; the full
// run on the same URL is still refused (the case above, app.example.com).
test("--checks cut-off on a deployed host passes the host check (stops later, at Playwright)", async () => {
  const empty = join(TMP, "empty-live");
  mkdirSync(join(empty, "home"), { recursive: true });
  const r = await run(SCRIPT, ["--url", "https://example.com", "--pages", "/", "--checks", "cut-off"], {
    PATH: BIN,
    HOME: join(empty, "home"),
    PLAYWRIGHT_BROWSERS_PATH: empty,
  });
  assert.equal(r.rc, 7, r.out);
  assert.doesNotMatch(r.out, /is not this machine/);
});
test("the full run on that same deployed host is still refused → 2", async () => {
  const r = await run(SCRIPT, ["--url", "https://example.com", "--pages", "/"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /example\.com is not this machine/);
});
test("no Playwright, and installing one forbidden → 7, said plainly", async () => {
  const empty = join(TMP, "empty");
  mkdirSync(join(empty, "home"), { recursive: true });
  const r = await run(SCRIPT, ["--url", "http://127.0.0.1:1", "--pages", "/"], {
    PATH: BIN,
    HOME: join(empty, "home"),
    PLAYWRIGHT_BROWSERS_PATH: empty,
  });
  assert.equal(r.rc, 7);
  assert.match(r.out, /qa: skipped — Playwright unavailable \(see the line above\); no interaction check ran/);
});

// ── through a real browser ──
describe("interaction-check.ts with a browser", { skip: SKIP }, () => {
  let PORT = 0;
  let server: ChildProcess | undefined;
  const base = () => `http://127.0.0.1:${PORT}`;
  before(async () => {
    PORT = await freePort();
    const log = openSync(join(TMP, "server.log"), "w");
    server = spawn("python3", ["-m", "http.server", String(PORT), "--bind", "127.0.0.1"], {
      cwd: SITE,
      stdio: ["ignore", "ignore", log],
    });
    closeSync(log);
    await waitUntil(async () => {
      try {
        return (await fetch(`${base()}/good/`)).ok;
      } catch {
        return false; // not up yet
      }
    }, "the fixture server");
  });
  after(() => server?.kill());

  test("a clean page → 0, the browser's verdict passed through", async () => {
    const r = await run(SCRIPT, ["--url", base(), "--pages", "/good/"]);
    assert.equal(r.rc, 0, r.out);
    assert.match(r.out, /^interaction: 1 route\(s\)/m);
  });
  test("a finding → 9, with the browser's INTERACTION line", async () => {
    const r = await run(SCRIPT, ["--url", base(), "--pages", "/silent/"]);
    assert.equal(r.rc, 9, r.out);
    assert.match(r.out, /INTERACTION \/silent\/ no-feedback/);
  });
  test("a route that does not load → 1", async () =>
    assert.equal((await run(SCRIPT, ["--url", "http://127.0.0.1:1", "--pages", "/"])).rc, 1));
  test("without --repo nothing is stamped", async () => {
    const done = join(TMP, "done-none");
    const r = await run(SCRIPT, ["--url", base(), "--pages", "/good/"], { QA_DONE_DIR: done });
    assert.equal(r.rc, 0, r.out);
    assert.equal(existsSync(done), false);
  });
  test("--checks cut-off passes its verdict through: a cut-off box → 9, nothing pressed", async () => {
    const r = await run(SCRIPT, ["--url", base(), "--pages", "/cutoff/", "--checks", "cut-off"]);
    assert.equal(r.rc, 9, r.out);
    assert.match(r.out, /INTERACTION \/cutoff\/ cut-off div\.box shows 7, hides 13/);
    assert.match(r.out, /pressed 0 of 0/);
  });
  // A cut-off-only run is not the step-3.7 check: it must not mark QA done.
  test("--checks cut-off with --repo on a clean page → 0, and nothing is stamped", async () => {
    const done = join(TMP, "done-cutoff");
    const repo = join(TMP, "cutoff-repo");
    mkdirSync(repo);
    execFileSync("git", ["-C", repo, "init", "-q"]);
    const r = await run(SCRIPT, ["--url", base(), "--pages", "/good/", "--checks", "cut-off", "--repo", repo], {
      QA_DONE_DIR: done,
    });
    assert.equal(r.rc, 0, r.out);
    assert.doesNotMatch(r.out, /stamped/);
    assert.equal(existsSync(done), false);
  });

  // ── mark-qa-done --tree refuses a served app until the check passes on that tree ──
  describe("the stamp mark-qa-done.ts --tree reads", () => {
    const APP = join(TMP, "app");
    const DONE = join(TMP, "done");
    const git = (...a: string[]) => execFileSync("git", ["-C", APP, ...a], { encoding: "utf8" });
    const snapshot = () =>
      execFileSync(process.execPath, ["--experimental-strip-types", CODE_REVIEW, "--snapshot"], {
        cwd: APP,
        encoding: "utf8",
        env: hermeticEnv(),
      }).trim();
    let TREE = "";
    before(() => {
      mkdirSync(APP);
      git("init", "-q");
      git("config", "user.email", "t@t");
      git("config", "user.name", "t");
      copyFileSync(join(SITE, "good/index.html"), join(APP, "index.html"));
      git("add", "-A");
      git("commit", "-qm", "app");
      TREE = snapshot();
    });
    test("refused before the check", async () =>
      assert.equal((await run(MARK, ["--tree", TREE, APP], { QA_DONE_DIR: DONE })).rc, 3));
    test("the check passed and stamped", async () => {
      // An inherited CODEX_REVIEW_REPO naming another repo must not decide the
      // tree: the stamp is keyed on APP's own tree.
      const elsewhere = join(TMP, "elsewhere");
      mkdirSync(elsewhere);
      execFileSync("git", ["-C", elsewhere, "init", "-q"]);
      execFileSync("git", [
        "-C",
        elsewhere,
        "-c",
        "user.email=t@t",
        "-c",
        "user.name=t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "x",
      ]);
      const r = await run(SCRIPT, ["--url", base(), "--pages", "/good/", "--repo", APP], {
        QA_DONE_DIR: DONE,
        CODEX_REVIEW_REPO: elsewhere,
      });
      assert.equal(r.rc, 0, r.out);
      assert.match(r.out, new RegExp(`^interaction: stamped interaction-app-[0-9]+-${TREE}$`, "m"));
    });
    test("marked after the check", async () => {
      // The marker also needs the sighted review,
      // tested in sight-check.test.ts; this case lays its record down.
      const saved = process.env.QA_DONE_DIR;
      process.env.QA_DONE_DIR = DONE;
      try {
        writeFileSync(
          qaSightStampPath(APP, TREE),
          JSON.stringify({ tree: TREE, shots: ["good-1440.png"], manifest: "/runs/x/manifest.json", rows: [] }),
        );
      } finally {
        if (saved === undefined) delete process.env.QA_DONE_DIR;
        else process.env.QA_DONE_DIR = saved;
      }
      assert.equal((await run(MARK, ["--tree", TREE, APP], { QA_DONE_DIR: DONE })).rc, 0);
    });
    test("an edit after the check needs the check again", async () => {
      appendFileSync(join(APP, "index.html"), "change\n");
      const tree2 = snapshot();
      assert.notEqual(tree2, TREE);
      assert.equal((await run(MARK, ["--tree", tree2, APP], { QA_DONE_DIR: DONE })).rc, 3);
    });
  });

  // ── the probe token and the person it acts as reach the page ──
  describe("CF-Access + act-as headers", () => {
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
    test("the token pair from op and X-Portal-Act-As are sent on every request", async () => {
      seen = [];
      const r = await run(
        SCRIPT,
        [
          "--url",
          `http://127.0.0.1:${port}`,
          "--pages",
          "/",
          "--auth-op-item",
          "item1",
          "--auth-act-as",
          "someone@example.com",
        ],
        { STUB_OP: "ok" },
      );
      assert.equal(r.rc, 0, r.out);
      assert.ok(seen.length > 0);
      for (const h of seen) {
        assert.equal(h["cf-access-client-id"], "ID-1");
        assert.equal(h["cf-access-client-secret"], "SECRET-1");
        assert.equal(h["x-portal-act-as"], "someone@example.com");
      }
    });
    test("act-as without a token is not sent", async () => {
      seen = [];
      const r = await run(SCRIPT, [
        "--url",
        `http://127.0.0.1:${port}`,
        "--pages",
        "/",
        "--auth-act-as",
        "someone@example.com",
      ]);
      assert.equal(r.rc, 0, r.out);
      assert.ok(seen.length > 0);
      assert.ok(seen.every((h) => h["x-portal-act-as"] === undefined));
    });
  });
});

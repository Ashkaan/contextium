// await-push-checks.test.ts — the close's wait on a pushed commit's checks,
// run as a program against a fake GitHub behind a stub `gh` on PATH.
//
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/await-push-checks.test.ts
//
// SLOW_MS=<ms> delays every fake GitHub answer that sets no `delayMs` of its
// own, as a busy machine slows each `gh` call (default 0; a whole number from
// 0 to 60000, anything else stops the file at load). The cases whose fakes
// time events by the clock (SLOW_WINDOWS below) pass slowed:
//   SLOW_MS=300 node --test --experimental-strip-types --test-name-pattern='inside the quiet interval|a mark that comes after the quiet interval|during the empty-commit lookup|drops out of the newest read|the attempt counted must be in the newest read|the quiet interval restarts|a run still in line' .agents/skills/close/scripts/await-push-checks.test.ts
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "await-push-checks.ts");
const REPO = "o/r";
const SHA = "a".repeat(40);
const PARENT = "b".repeat(40);
const TIP = "c".repeat(40);
const SLOW_MS = slowMs(process.env.SLOW_MS);
const FAST = ["--interval", "0.03", "--quiet", "0.25", "--first-seen-timeout", "0.4", "--finish-timeout", "2"];
// The cases whose fakes time events by the clock pass these after FAST
// (the script keeps a flag's last value). They are sized for SLOW_MS=300: a
// quiet window of about six 300 ms reads; an event that has to land inside
// it comes a third of the way in, one that has to land after it comes half a
// second past it. Accepted limit: a single read slower than the quiet window
// can still close it before the event is read.
const SLOW_QUIET_MS = 2000;
const IN_WINDOW_MS = SLOW_QUIET_MS / 3;
const PAST_WINDOW_MS = SLOW_QUIET_MS + 500;
const SLOW_WINDOWS = ["--quiet", String(SLOW_QUIET_MS / 1000), "--first-seen-timeout", "1", "--finish-timeout", "12"];
/** The drop-out cases end at the finish window; theirs is past the quiet
 *  window, so a verdict drawn on the old read would come before it. */
const DROP_WINDOWS = [...SLOW_WINDOWS, "--finish-timeout", "4"];

/** SLOW_MS as a delay: unset or empty is 0; a whole number 0..60000 is itself. */
function slowMs(v: string | undefined): number {
  if (v === undefined || v === "") return 0;
  if (!/^\d+$/.test(v) || Number(v) > 60000) {
    throw new Error(`SLOW_MS must be a whole number of milliseconds from 0 to 60000, not ${JSON.stringify(v)}`);
  }
  return Number(v);
}

const homes: string[] = [];
const servers: Server[] = [];
after(() => {
  for (const s of servers) s.close();
  for (const h of homes) rmSync(h, { recursive: true, force: true });
});

type Answer = { status?: number; body?: unknown; raw?: string; delayMs?: number };
/** Answers one API path; `n` counts the calls to that path without its query. */
type Handler = (path: string, n: number) => Answer | undefined;

const run = (id: number, name: string, status: string, conclusion: string | null = null, app = "github-actions") => ({
  id,
  name,
  status,
  conclusion,
  app: { slug: app },
  html_url: `https://example.test/${name}/${id}`,
});
const runs = (...list: unknown[]): Answer => ({ body: { total_count: list.length, check_runs: list } });
const statuses = (...list: unknown[]): Answer => ({
  body: { state: "pending", total_count: list.length, statuses: list },
});
const noStatuses = statuses();
/** One workflow run, as `actions/runs` lists it. */
const flow = (name: string, status: string, conclusion: string | null = null, event = "push") => ({
  name,
  path: `.github/workflows/${name}.yml`,
  event,
  status,
  conclusion,
});
const flows = (...list: unknown[]): Answer => ({ body: { total_count: list.length, workflow_runs: list } });

/** A fake GitHub. Unhandled paths answer the empty lists (commits, workflow runs) or 404. */
function github(handler: Handler): Promise<string> {
  const counts = new Map<string, number>();
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").searchParams.get("path") ?? "";
    const base = path.split("?")[0] ?? "";
    const n = (counts.get(base) ?? 0) + 1;
    counts.set(base, n);
    let a = handler(path, n);
    if (a === undefined && base.endsWith("/check-runs")) a = runs();
    if (a === undefined && base.endsWith("/status")) a = noStatuses;
    if (a === undefined && base.endsWith("/actions/runs")) a = flows();
    if (a === undefined && /\/commits\/[0-9a-f]{40}$/.test(base)) a = { body: { sha: base.slice(-40), parents: [] } };
    const answer = a ?? { status: 404 };
    setTimeout(() => {
      if (answer.status && answer.status !== 200) {
        res.writeHead(answer.status).end('{"message":"Not Found"}');
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end(answer.raw ?? JSON.stringify(answer.body));
    }, answer.delayMs ?? SLOW_MS);
  });
  servers.push(server);
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/`);
    }),
  );
}

/** `gh api <path>` → GET <url>?path=<path>; a non-2xx is a failed gh, as GitHub's own are. */
function env(url: string): NodeJS.ProcessEnv {
  const home = mkdtempSync(join(tmpdir(), "await-push-checks-"));
  homes.push(home);
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    [
      "#!/bin/sh",
      `code=$(curl -sS -o "$HOME/body.$$" -w '%{http_code}' --get --data-urlencode "path=$2" "${url}")`,
      `[ "$code" = 200 ] || { echo "gh: stub said no (HTTP $code)" >&2; rm -f "$HOME/body.$$"; exit 1; }`,
      `# Real gh wraps JSON in ANSI when FORCE_COLOR or CLICOLOR_FORCE is set.`,
      `if [ -n "$FORCE_COLOR" ] || [ -n "$CLICOLOR_FORCE" ]; then printf '\\033[1;37m'; cat "$HOME/body.$$"; printf '\\033[m'; else cat "$HOME/body.$$"; fi`,
      `rm -f "$HOME/body.$$"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ""}` };
}

async function waiter(handler: Handler, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return runWaiter(handler, {}, args);
}

/** Same as `waiter`, with the color variables this harness sets forced on. */
async function waiterForced(handler: Handler, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return runWaiter(handler, { FORCE_COLOR: "1", CLICOLOR_FORCE: "1" }, args);
}

async function runWaiter(
  handler: Handler,
  extra: NodeJS.ProcessEnv,
  args: string[],
): Promise<{ code: number; out: string; err: string }> {
  const url = await github(handler);
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", SCRIPT, "--repo", REPO, "--sha", SHA, ...FAST, ...args],
      { env: { ...env(url), ...extra } },
    );
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, out, err }));
  });
}

const checkRuns = (sha: string) => (p: string) => p.startsWith(`repos/${REPO}/commits/${sha}/check-runs`);
const runsOf = (sha: string) => (p: string) => p.startsWith(`repos/${REPO}/actions/runs?head_sha=${sha}&`);

/** When a fake first served an answer: that read's number on its path, and the fake's clock. */
type Served = { n: number; at: number };
/** Whether read <n> may carry an event that has to land inside the quiet
 *  window opened by <since>: never before the second read of that path after
 *  it (the first can be the script's immediate re-read, or the other half of
 *  the same poll), nor before <ms> have passed on the fake's clock. */
const landed = (since: Served | undefined, n: number, ms: number): boolean =>
  since !== undefined && n >= since.n + 2 && Date.now() - since.at >= ms;

describe("await-push-checks: what finished", () => {
  it("one check running, then success: exit 0 and one line", async () => {
    const r = await waiter((p, n) =>
      checkRuns(SHA)(p)
        ? runs(run(1, "deploy", n < 3 ? "in_progress" : "completed", n < 3 ? null : "success"))
        : undefined,
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(r.out, "deploy: success (https://example.test/deploy/1)\n");
  });

  it("two checks, one still running: waits for both", async () => {
    const r = await waiter((p, n) =>
      checkRuns(SHA)(p)
        ? runs(
            run(1, "sync", "completed", "success"),
            run(2, "deploy", n < 5 ? "queued" : "completed", n < 5 ? null : "success"),
          )
        : undefined,
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^sync: success/m);
    assert.match(r.out, /^deploy: success/m);
  });

  for (const bad of ["failure", "cancelled", "timed_out"]) {
    it(`a check that ends ${bad}: exit 1 naming it`, async () => {
      const r = await waiter((p) => (checkRuns(SHA)(p) ? runs(run(1, "publish", "completed", bad)) : undefined));
      assert.equal(r.code, 1, r.out + r.err);
      assert.match(r.out, new RegExp(`^publish: ${bad} \\(`, "m"));
      assert.match(r.out, new RegExp(`publish ${bad}\\n$`));
    });
  }

  it("a status `error`: exit 1 naming it", async () => {
    const r = await waiter((p) =>
      p.startsWith(`repos/${REPO}/commits/${SHA}/status`)
        ? statuses({ id: 9, context: "deployer", state: "error", target_url: "https://example.test/mark" })
        : undefined,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deployer error\n$/);
  });

  it("neutral and skipped pass", async () => {
    const r = await waiter((p) =>
      checkRuns(SHA)(p)
        ? runs(run(1, "lint", "completed", "neutral"), run(2, "docs", "completed", "skipped"))
        : undefined,
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^lint: neutral/m);
    assert.match(r.out, /^docs: skipped/m);
  });

  it("a check that appears after the first finished, inside the quiet interval, is waited for", async () => {
    let built: Served | undefined;
    let rebuilt: number | undefined;
    const r = await waiter(
      (p, n) => {
        if (!checkRuns(SHA)(p)) return undefined;
        const first = run(1, "build", "completed", "success");
        built ??= { n, at: Date.now() };
        if (!landed(built, n, IN_WINDOW_MS)) return runs(first);
        rebuilt ??= Date.now();
        const done = Date.now() - rebuilt >= IN_WINDOW_MS;
        return runs(first, run(2, "rebuild", done ? "completed" : "in_progress", done ? "failure" : null));
      },
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^build: success/m);
    assert.match(r.out, /rebuild failure\n$/);
  });

  it("still running at the finish window: exit 1 `still running`, never 0", async () => {
    const r = await waiter(
      (p) => (checkRuns(SHA)(p) ? runs(run(1, "deploy", "in_progress")) : undefined),
      "--finish-timeout",
      "0.5",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deploy still running\n$/);
  });

  it("a status pending at the finish window: exit 1, never 0", async () => {
    const r = await waiter(
      (p) =>
        p.startsWith(`repos/${REPO}/commits/${SHA}/status`)
          ? statuses({ id: 3, context: "deployer", state: "pending", target_url: null })
          : undefined,
      "--finish-timeout",
      "0.5",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deployer still running\n$/);
  });

  it("a failed check re-run on the same commit and passing: the newest attempt decides", async () => {
    const r = await waiter((p) =>
      checkRuns(SHA)(p)
        ? runs(run(7, "deploy", "completed", "failure"), run(9, "deploy", "completed", "success"))
        : undefined,
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^deploy: success \(https:\/\/example.test\/deploy\/9\)$/m);
  });

  it("two checks with the same name from different apps are kept apart", async () => {
    const r = await waiter((p) =>
      checkRuns(SHA)(p)
        ? runs(run(1, "build", "completed", "success", "app-a"), run(2, "build", "completed", "failure", "app-b"))
        : undefined,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^build \[app-a\]: success/m);
    assert.match(r.out, /build \[app-b\] failure\n$/);
  });

  it("31 checks over two pages: every one read", async () => {
    const all = Array.from({ length: 31 }, (_, i) => run(i + 1, `job-${i + 1}`, "completed", "success"));
    const r = await waiter((p) => {
      if (!checkRuns(SHA)(p)) return undefined;
      const page = p.includes("page=2") ? all.slice(30) : all.slice(0, 30);
      return { body: { total_count: 31, check_runs: page } };
    });
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(r.out.trim().split("\n").length, 31);
    assert.match(r.out, /^job-31: success/m);
  });

  it("a second page that fails to read is a failed read, never a pass", async () => {
    const all = Array.from({ length: 31 }, (_, i) => run(i + 1, `job-${i + 1}`, "completed", "success"));
    const r = await waiter(
      (p) => {
        if (!checkRuns(SHA)(p)) return undefined;
        if (p.includes("page=2")) return { status: 502 };
        return { body: { total_count: 31, check_runs: all.slice(0, 30) } };
      },
      "--finish-timeout",
      "0.5",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^cannot read checks for a{40}: .*check-runs/m);
  });
});

describe("await-push-checks: what could not be read", () => {
  it("gh failing every call: exit 1 `cannot read checks`, never 0 or 3", async () => {
    const r = await waiter(() => ({ status: 500 }));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^cannot read checks for a{40}: /m);
  });

  it("FORCE_COLOR on the parent does not make gh's JSON unreadable", async () => {
    const r = await waiterForced((p) =>
      checkRuns(SHA)(p) ? runs(run(1, "deploy", "completed", "success")) : undefined,
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^deploy: success/m);
  });

  it("malformed JSON on the check runs: exit 1, never 3", async () => {
    const r = await waiter((p) => (checkRuns(SHA)(p) ? { raw: "{not json" } : undefined));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /cannot read checks.*not JSON/);
  });

  it("a check run missing its field: exit 1, never 3", async () => {
    const r = await waiter((p) =>
      checkRuns(SHA)(p)
        ? { body: { total_count: 1, check_runs: [{ id: 1, name: "x", status: "completed" }] } }
        : undefined,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /cannot read checks.*malformed check_runs entry/);
  });

  it("the status endpoint malformed while check runs read empty: exit 1, never 3", async () => {
    const r = await waiter((p) =>
      p.startsWith(`repos/${REPO}/commits/${SHA}/status`) ? { body: { total_count: 0 } } : undefined,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /cannot read checks.*status: malformed answer/);
  });

  it("the status endpoint failing while check runs read empty: exit 1, never 3", async () => {
    const r = await waiter((p) => (p.startsWith(`repos/${REPO}/commits/${SHA}/status`) ? { status: 500 } : undefined));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^cannot read checks for /m);
  });

  it("usage: no --repo is exit 2", async () => {
    const url = await github(() => undefined);
    const r = await new Promise<number>((resolve) => {
      const child = spawn(process.execPath, ["--experimental-strip-types", SCRIPT, "--sha", SHA], { env: env(url) });
      child.on("close", (code) => resolve(code ?? -1));
    });
    assert.equal(r, 2);
  });
});

describe("await-push-checks: an empty commit", () => {
  const withParent =
    (h: Handler): Handler =>
    (p, n) =>
      p === `repos/${REPO}/commits/${SHA}` ? { body: { sha: SHA, parents: [{ sha: PARENT }] } } : h(p, n);

  it("nothing reported here or before: exit 3 `no deploy reported`", async () => {
    const r = await waiter(withParent(() => undefined));
    assert.equal(r.code, 3, r.out + r.err);
    assert.equal(r.out, `no deploy reported for ${REPO}\n`);
  });

  it("the previous commit had a Pages check: exit 1 `expected a deploy`", async () => {
    const r = await waiter(
      withParent((p) =>
        checkRuns(PARENT)(p)
          ? runs(run(5, "Cloudflare Pages", "completed", "success", "cloudflare-workers-and-pages"))
          : undefined,
      ),
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^expected a deploy for o\/r and none started \(bbbbbbb reported Cloudflare Pages\)$/m);
  });

  // GitHub can start no run for a push while the later pushes that hold it
  // deploy; their checks decide.
  const laterTrunk =
    (tipRuns: () => Answer | undefined): Handler =>
    (p) => {
      if (checkRuns(PARENT)(p))
        return runs(run(5, "Cloudflare Pages", "completed", "success", "cloudflare-workers-and-pages"));
      if (p === `repos/${REPO}`) return { body: { default_branch: "main" } };
      if (p === `repos/${REPO}/commits/main`) return { body: { sha: TIP } };
      if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) return { body: { status: "ahead" } };
      if (p === `repos/${REPO}/commits/${TIP}`) return { body: { sha: TIP, parents: [{ sha: SHA }] } };
      if (checkRuns(TIP)(p)) return tipRuns();
      return undefined;
    };

  it("no run started here, but a later trunk commit holding it deployed: its checks decide", async () => {
    const r = await waiter(
      withParent(
        laterTrunk(() => runs(run(7, "Cloudflare Pages", "completed", "success", "cloudflare-workers-and-pages"))),
      ),
      "--finish-timeout",
      "3",
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(
      r.out,
      /^aaaaaaa superseded by ccccccc, whose checks decide \(expected a deploy for o\/r and none started \(bbbbbbb reported Cloudflare Pages\)\)$/m,
    );
    assert.match(r.out, /^Cloudflare Pages: success/m);
  });

  it("a later trunk commit that reported nothing either does not excuse it", async () => {
    const r = await waiter(withParent(laterTrunk(() => undefined)));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^expected a deploy for o\/r and none started \(bbbbbbb reported Cloudflare Pages\)$/m);
  });

  /** <tipRuns> as in laterTrunk; this commit's own Pages run, ending <outcome>,
   *  appears once the waiter has asked how the tip compares to it. */
  const ownRunDuringTipLookup = (outcome: string, tipRuns: () => Answer | undefined): Handler => {
    let compared = false;
    const trunk = laterTrunk(tipRuns);
    return withParent((p, n) => {
      if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) compared = true;
      if (compared && checkRuns(SHA)(p))
        return runs(run(8, "Cloudflare Pages", "completed", outcome, "cloudflare-workers-and-pages"));
      return trunk(p, n);
    });
  };

  it("a failed run of its own that appears during the tip lookup is not passed by the tip", async () => {
    const r = await waiter(
      ownRunDuringTipLookup("failure", () =>
        runs(run(7, "Cloudflare Pages", "completed", "success", "cloudflare-workers-and-pages")),
      ),
      "--finish-timeout",
      "3",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /Cloudflare Pages failure\n$/);
  });

  it("a failed run of its own read once after the tip lookup is kept when a later read is empty", async () => {
    let compared = false;
    let afterLookup = 0;
    const trunk = laterTrunk(() =>
      runs(run(7, "Cloudflare Pages", "completed", "success", "cloudflare-workers-and-pages")),
    );
    const r = await waiter(
      withParent((p, n) => {
        if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) compared = true;
        if (compared && checkRuns(SHA)(p) && ++afterLookup === 1)
          return runs(run(8, "Cloudflare Pages", "completed", "failure", "cloudflare-workers-and-pages"));
        return trunk(p, n);
      }),
      "--finish-timeout",
      "3",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /Cloudflare Pages failure\n$/);
  });

  it("a read of its own that fails after the tip lookup is not passed by the tip", async () => {
    let compared = false;
    const trunk = laterTrunk(() =>
      runs(run(7, "Cloudflare Pages", "completed", "success", "cloudflare-workers-and-pages")),
    );
    const r = await waiter(
      withParent((p, n) => {
        if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) compared = true;
        if (compared && checkRuns(SHA)(p)) return { status: 502 };
        return trunk(p, n);
      }),
      "--finish-timeout",
      "1",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /^cannot read checks for a{40}: /m);
  });

  it("a read that fails after the tip lookup drops the tip it found: a newer tip decides", async () => {
    const NEWER = "d".repeat(40);
    let compared = false;
    let moved = false;
    const pages = (outcome: string) =>
      runs(
        run(outcome === "success" ? 7 : 9, "Cloudflare Pages", "completed", outcome, "cloudflare-workers-and-pages"),
      );
    const r = await waiter(
      withParent((p, n) => {
        if (p === `repos/${REPO}/commits/main`) return { body: { sha: moved ? NEWER : TIP } };
        if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) compared = true;
        if (p === `repos/${REPO}/compare/${SHA}...${NEWER}`) return { body: { status: "ahead" } };
        if (p === `repos/${REPO}/commits/${NEWER}`) return { body: { sha: NEWER, parents: [{ sha: TIP }] } };
        if (checkRuns(NEWER)(p)) return pages("failure");
        if (compared && !moved && checkRuns(SHA)(p)) {
          moved = true;
          return { status: 502 };
        }
        return laterTrunk(() => pages("success"))(p, n);
      }),
      "--finish-timeout",
      "3",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded by ccccccc/);
    assert.match(r.out, /Cloudflare Pages failure\n$/);
  });

  it("a run of its own that appears during the tip lookup is read before the empty verdict", async () => {
    const r = await waiter(
      ownRunDuringTipLookup("success", () => undefined),
      "--finish-timeout",
      "3",
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^Cloudflare Pages: success/m);
  });

  it("a lint-only parent does not hide the grandparent's Pages run from an empty commit", async () => {
    const GRAND = "e".repeat(40);
    const r = await waiter((p) => {
      if (p === `repos/${REPO}/commits/${SHA}`) return { body: { sha: SHA, parents: [{ sha: PARENT }] } };
      if (p === `repos/${REPO}/commits/${PARENT}`) return { body: { sha: PARENT, parents: [{ sha: GRAND }] } };
      if (checkRuns(PARENT)(p)) return runs(run(2, "lint", "completed", "success"));
      if (checkRuns(GRAND)(p))
        return runs(run(5, "Cloudflare Pages", "completed", "success", "cloudflare-workers-and-pages"));
      return undefined;
    });
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^expected a deploy for o\/r and none started \(an earlier push reported Cloudflare Pages\)$/m);
  });

  const actionsAncestor = (workflow: string, changed: string[] = []): Handler =>
    withParent((p) => {
      if (p === `repos/${REPO}/compare/${PARENT}...${SHA}`)
        return { body: { files: changed.map((filename) => ({ filename })) } };
      if (checkRuns(PARENT)(p)) return runs(run(5, "deploy", "completed", "success"));
      if (p.startsWith(`repos/${REPO}/actions/runs?head_sha=${PARENT}`)) {
        return flows(flow("x", "completed", "success"));
      }
      if (p === `repos/${REPO}/contents/.github/workflows/x.yml?ref=${SHA}`) {
        return { body: { content: Buffer.from(workflow).toString("base64") } };
      }
      return undefined;
    });

  it("the previous commit ran a workflow that runs on every push: exit 1", async () => {
    const r = await waiter(actionsAncestor("on:\n  push:\n    branches: [main]\n"));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /expected a deploy for o\/r and none started \(bbbbbbb ran \.github\/workflows\/x\.yml/);
  });

  // A workflow whose push trigger was removed starts on no push, so the
  // previous push's run expects nothing of this one (Contextium v9.2.0 review:
  // a deploy changed to workflow_dispatch only was read as "every push").
  for (const [label, workflow] of [
    ["a block-map `on:` with no push key", "on:\n  workflow_dispatch:\njobs:\n  build: {}\n"],
    ["a scalar `on:` naming another event", "on: workflow_dispatch\n"],
    ["a flow-list `on:` without push", "on: [pull_request, workflow_dispatch]\n"],
    ["a block-list `on:` without push", "on:\n  - pull_request\n  - workflow_dispatch\n"],
    [
      "a push key below another event only",
      "on:\n  workflow_run:\n    workflows: [x]\njobs:\n  push:\n    runs-on: x\n",
    ],
  ] as const) {
    it(`the previous push's workflow no longer triggers on push (${label}): exit 3`, async () => {
      const r = await waiter(actionsAncestor(workflow, ["src/app.ts"]));
      assert.equal(r.code, 3, r.out + r.err);
      assert.equal(r.out, `no deploy reported for ${REPO}\n`);
    });
  }

  for (const [label, workflow] of [
    ["a scalar `on: push`", "on: push\n"],
    ["a flow list naming push", 'on: [pull_request, "push"]\n'],
    ["a block list naming push", "on:\n  - pull_request\n  - push # deploys\n"],
    ["an empty-map push", "on:\n  push: {}\n"],
    ["a quoted `on` key", '"on":\n  push:\n'],
  ] as const) {
    it(`an unfiltered push trigger (${label}) still expects a run: exit 1`, async () => {
      const r = await waiter(actionsAncestor(workflow, ["src/app.ts"]));
      assert.equal(r.code, 1, r.out + r.err);
      assert.match(r.out, /ran \.github\/workflows\/x\.yml, which runs on every push/);
    });
  }

  it("a workflow with no readable `on:` expects a run: exit 1", async () => {
    const r = await waiter(actionsAncestor("jobs:\n  build: {}\n", ["src/app.ts"]));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /whose triggers this cannot read/);
  });

  // GitHub reads workflow YAML with anchors, aliases and tags; this reader
  // parses none of them, so an `on:` holding one is unknown, never "absent"
  // (Contextium v9.2.0 review: `on: &events [push]` was read as no push).
  for (const [label, workflow] of [
    ["an anchored flow list", "on: &events [push]\n"],
    ["an alias", "x: &events [push]\non: *events\n"],
    ["a tagged flow list", "on: !!seq [push]\n"],
    ["a merge key", "base: &base\n  push:\non:\n  <<: *base\n"],
    ["an anchored block-list item", "on:\n  - &p push\n"],
  ] as const) {
    it(`an \`on:\` holding ${label} expects a run: exit 1`, async () => {
      const r = await waiter(actionsAncestor(workflow, ["src/app.ts"]));
      assert.equal(r.code, 1, r.out + r.err);
      assert.match(r.out, /whose triggers this cannot read/);
    });
  }

  const ignoreDocs = 'on:\n  push:\n    branches: [main]\n    paths-ignore: ["docs/**", README.md]\n';
  const onlySrc = "on:\n  push:\n    branches: [main]\n    paths:\n      - 'src/**' # the app\njobs:\n  build: {}\n";

  it("a path-ignoring workflow, and this push changed only ignored files: exit 3", async () => {
    const r = await waiter(actionsAncestor(ignoreDocs, ["docs/a/b.md", "README.md"]));
    assert.equal(r.code, 3, r.out + r.err);
    assert.equal(r.out, `no deploy reported for ${REPO}\n`);
  });

  it("a path-ignoring workflow, and this push changed a source file: exit 1 naming it", async () => {
    const r = await waiter(actionsAncestor(ignoreDocs, ["docs/a.md", "src/app.ts"]));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(
      r.out,
      /none started \(bbbbbbb ran \.github\/workflows\/x\.yml, which this push's src\/app\.ts starts\)/,
    );
  });

  it("a block-list `paths:` filter no changed file passes: exit 3", async () => {
    const r = await waiter(actionsAncestor(onlySrc, ["docs/src/a.md"]));
    assert.equal(r.code, 3, r.out + r.err);
  });

  it("a block-list `paths:` filter a changed file passes: exit 1", async () => {
    const r = await waiter(actionsAncestor(onlySrc, ["src/deep/x.ts"]));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /this push's src\/deep\/x\.ts starts/);
  });

  it("a filter this cannot read (a negation) expects a run: exit 1", async () => {
    const r = await waiter(
      actionsAncestor("on:\n  push:\n    paths:\n      - 'src/**'\n      - '!src/docs/**'\n", ["README.md"]),
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /whose path filter this cannot read/);
  });

  it("GitHub's `**/` also matches no folder: `docs/**/*.md` ignores docs/README.md", async () => {
    const r = await waiter(actionsAncestor('on:\n  push:\n    paths-ignore: ["docs/**/*.md"]\n', ["docs/README.md"]));
    assert.equal(r.code, 3, r.out + r.err);
  });

  it("GitHub's `?` is zero or one of the character before: `*.jsx?` matches page.js", async () => {
    const r = await waiter(actionsAncestor("on:\n  push:\n    paths: ['*.jsx?']\n", ["page.js"]));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /this push's page\.js starts/);
  });

  it("a quoted pattern keeps its comma: `'src/a,b/**'` matches src/a,b/app.ts", async () => {
    const r = await waiter(
      actionsAncestor("on:\n  push:\n    paths: ['src/a,b/**', \"lib/**\"]\n", ["src/a,b/app.ts"]),
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /this push's src\/a,b\/app\.ts starts/);
  });

  it("a push that changed no file starts no filtered workflow: exit 3", async () => {
    const r = await waiter(actionsAncestor(ignoreDocs, []));
    assert.equal(r.code, 3, r.out + r.err);
  });

  it("changed files GitHub could not list in full expect a run: exit 1", async () => {
    const many = Array.from({ length: 300 }, (_, i) => `docs/${i}.md`);
    const r = await waiter(actionsAncestor(ignoreDocs, many));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /changed too many files to tell/);
  });
});

describe("await-push-checks: what the last push reported", () => {
  const deployer = (id: number, state: string) => ({
    id,
    context: "deployer",
    state,
    target_url: `https://example.test/mark/${id}`,
  });
  /** The parent carried a build and the deployer's mark; this commit's build
   *  passes, and its own mark comes from `mark(n, ms)` on the n-th status
   *  read, <ms> after the second status read. That read is the first the
   *  waiter makes after it has seen the build, so its quiet window has opened
   *  by then however slow the first read was (0 before it). */
  const marked = (mark: (n: number, ms: number) => unknown[], extra: Handler = () => undefined): Handler => {
    let firstRead: number | undefined;
    let clock: number | undefined;
    return (p, n) => {
      if (p === `repos/${REPO}/commits/${SHA}`) return { body: { sha: SHA, parents: [{ sha: PARENT }] } };
      if (checkRuns(PARENT)(p)) return runs(run(1, "build", "completed", "success"));
      if (p.startsWith(`repos/${REPO}/commits/${PARENT}/status`)) return statuses(deployer(1, "success"));
      if (checkRuns(SHA)(p)) return runs(run(2, "build", "completed", "success"));
      if (p.startsWith(`repos/${REPO}/commits/${SHA}/status`)) {
        firstRead ??= n;
        if (n > firstRead) clock ??= Date.now();
        return statuses(...mark(n, clock === undefined ? 0 : Date.now() - clock));
      }
      return extra(p, n);
    };
  };

  it("a mark that comes after the quiet interval is waited for", async () => {
    const r = await waiter(
      marked((_n, ms) => (ms < PAST_WINDOW_MS ? [] : [deployer(2, "success")])),
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^deployer: success \(https:\/\/example.test\/mark\/2\)$/m);
  });

  it("a mark that never comes: exit 1 `never reported`, never 0", async () => {
    const r = await waiter(
      marked(() => []),
      "--finish-timeout",
      "1",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deployer never reported\n$/);
  });

  it("a missing mark is settled by a later trunk commit that carries one", async () => {
    const r = await waiter(
      marked(
        () => [],
        (p) => {
          if (p === `repos/${REPO}`) return { body: { default_branch: "main" } };
          if (p === `repos/${REPO}/commits/main`) return { body: { sha: TIP } };
          if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) return { body: { status: "ahead" } };
          if (p === `repos/${REPO}/commits/${TIP}`) return { body: { sha: TIP, parents: [{ sha: SHA }] } };
          if (checkRuns(TIP)(p)) return runs(run(3, "build", "completed", "success"));
          if (p.startsWith(`repos/${REPO}/commits/${TIP}/status`)) return statuses(deployer(3, "success"));
          return undefined;
        },
      ),
      "--finish-timeout",
      "3",
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^aaaaaaa superseded by ccccccc, whose checks decide \(deployer not reported\)$/m);
    assert.match(r.out, /^deployer: success \(https:\/\/example.test\/mark\/3\)$/m);
  });
});

describe("await-push-checks: a later commit owes what the abandoned one did", () => {
  it("a later commit with no mark of its own does not settle a missing mark", async () => {
    const deployer = { id: 1, context: "deployer", state: "success", target_url: null };
    const r = await waiter(
      (p) => {
        if (p === `repos/${REPO}/commits/${SHA}`) return { body: { sha: SHA, parents: [{ sha: PARENT }] } };
        if (p === `repos/${REPO}/commits/${TIP}`) return { body: { sha: TIP, parents: [{ sha: SHA }] } };
        if (checkRuns(PARENT)(p) || checkRuns(SHA)(p) || checkRuns(TIP)(p))
          return runs(run(1, "build", "completed", "success"));
        if (p.startsWith(`repos/${REPO}/commits/${PARENT}/status`)) return statuses(deployer);
        if (p === `repos/${REPO}`) return { body: { default_branch: "main" } };
        if (p === `repos/${REPO}/commits/main`) return { body: { sha: TIP } };
        if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) return { body: { status: "ahead" } };
        return undefined;
      },
      "--finish-timeout",
      "1",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^aaaaaaa superseded by ccccccc/m);
    assert.match(r.out, /deployer never reported\n$/);
  });
});

describe("await-push-checks: marks owed from further back", () => {
  const GRAND = "d".repeat(40);
  const mark = { id: 1, context: "deployer", state: "success", target_url: null };
  const build = (c: string | null = "success") => runs(run(1, "build", "completed", c));
  const lineage: Handler = (p) => {
    if (p === `repos/${REPO}/commits/${SHA}`) return { body: { sha: SHA, parents: [{ sha: PARENT }] } };
    if (p === `repos/${REPO}/commits/${PARENT}`) return { body: { sha: PARENT, parents: [{ sha: GRAND }] } };
    if (p === `repos/${REPO}/commits/${TIP}`) return { body: { sha: TIP, parents: [{ sha: SHA }] } };
    if (checkRuns(PARENT)(p) || checkRuns(GRAND)(p) || checkRuns(TIP)(p)) return build();
    if (p.startsWith(`repos/${REPO}/commits/${GRAND}/status`)) return statuses(mark);
    return undefined;
  };

  it("a parent with a build but no mark does not hide the grandparent's mark", async () => {
    const r = await waiter((p, n) => (checkRuns(SHA)(p) ? build() : lineage(p, n)), "--finish-timeout", "1");
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deployer never reported\n$/);
  });

  it("a cancel settled by a later commit carries the mark it was owed", async () => {
    const r = await waiter(
      (p, n) => {
        if (checkRuns(SHA)(p)) return build("cancelled");
        if (p === `repos/${REPO}`) return { body: { default_branch: "main" } };
        if (p === `repos/${REPO}/commits/main`) return { body: { sha: TIP } };
        if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) return { body: { status: "ahead" } };
        return lineage(p, n);
      },
      "--finish-timeout",
      "1",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^aaaaaaa superseded by ccccccc/m);
    assert.match(r.out, /deployer never reported\n$/);
  });
});

describe("await-push-checks: a deploy app's run is owed like a mark", () => {
  // A check run from an app other than Actions (a hosted deploy such as
  // Cloudflare Pages) runs on every push, so a commit whose other checks ran
  // still owes it: a broken deploy trigger must not pass on lint alone.
  const lineage: Handler = (p) => {
    if (p === `repos/${REPO}/commits/${SHA}`) return { body: { sha: SHA, parents: [{ sha: PARENT }] } };
    if (checkRuns(PARENT)(p)) return runs(run(1, "Cloudflare Pages", "completed", "success", "cloudflare-pages"));
    return undefined;
  };
  it("a parent's deploy-app run missing here fails, named", async () => {
    const r = await waiter(
      (p, n) => (checkRuns(SHA)(p) ? runs(run(2, "lint", "completed", "success")) : lineage(p, n)),
      "--finish-timeout",
      "1",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /Cloudflare Pages never reported\n$/);
  });
  it("a lint-only parent does not hide the grandparent's deploy-app run", async () => {
    const GRAND = "e".repeat(40);
    const r = await waiter(
      (p) => {
        if (p === `repos/${REPO}/commits/${SHA}`) return { body: { sha: SHA, parents: [{ sha: PARENT }] } };
        if (p === `repos/${REPO}/commits/${PARENT}`) return { body: { sha: PARENT, parents: [{ sha: GRAND }] } };
        if (checkRuns(SHA)(p) || checkRuns(PARENT)(p)) return runs(run(2, "lint", "completed", "success"));
        if (checkRuns(GRAND)(p)) return runs(run(1, "Cloudflare Pages", "completed", "success", "cloudflare-pages"));
        return undefined;
      },
      "--finish-timeout",
      "1",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /Cloudflare Pages never reported\n$/);
  });
  it("the deploy-app run present here passes", async () => {
    const r = await waiter((p, n) =>
      checkRuns(SHA)(p)
        ? runs(
            run(2, "lint", "completed", "success"),
            run(3, "Cloudflare Pages", "completed", "success", "cloudflare-pages"),
          )
        : lineage(p, n),
    );
    assert.equal(r.code, 0, r.out + r.err);
  });
});

describe("await-push-checks: lookups that take a while", () => {
  it("a later commit that reported nothing does not settle a missing mark", async () => {
    const mark = { id: 1, context: "deployer", state: "success", target_url: null };
    const r = await waiter(
      (p) => {
        if (p === `repos/${REPO}/commits/${SHA}`) return { body: { sha: SHA, parents: [{ sha: PARENT }] } };
        if (checkRuns(PARENT)(p) || checkRuns(SHA)(p)) return runs(run(1, "build", "completed", "success"));
        if (p.startsWith(`repos/${REPO}/commits/${PARENT}/status`)) return statuses(mark);
        if (p === `repos/${REPO}`) return { body: { default_branch: "main" } };
        if (p === `repos/${REPO}/commits/main`) return { body: { sha: TIP } };
        if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) return { body: { status: "ahead" } };
        return undefined;
      },
      "--finish-timeout",
      "1",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /deployer never reported\n$/);
  });

  it("a status that appears during the ancestor walk is read before any verdict", async () => {
    let walked = false;
    const r = await waiter((p) => {
      if (p === `repos/${REPO}/commits/${SHA}`) {
        walked = true;
        return { body: { sha: SHA, parents: [] }, delayMs: 400 };
      }
      if (checkRuns(SHA)(p)) return runs(run(1, "build", "completed", "success"));
      if (walked && p.startsWith(`repos/${REPO}/commits/${SHA}/status`)) {
        return statuses({ id: 5, context: "deployer", state: "failure", target_url: null });
      }
      return undefined;
    });
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deployer failure\n$/);
  });

  it("a check that appears during the empty-commit lookup is read before any verdict", async () => {
    let looked = false;
    const r = await waiter(
      (p) => {
        if (p === `repos/${REPO}/commits/${SHA}`) return { body: { sha: SHA, parents: [{ sha: PARENT }] } };
        if (checkRuns(PARENT)(p)) return runs(run(5, "deploy", "completed", "success"));
        if (p.startsWith(`repos/${REPO}/actions/runs?head_sha=${PARENT}`)) {
          looked = true;
          return flows(flow("x", "completed", "success"));
        }
        if (p === `repos/${REPO}/contents/.github/workflows/x.yml?ref=${SHA}`) {
          return { body: { content: Buffer.from('on:\n  push:\n    paths-ignore: ["docs/**"]\n').toString("base64") } };
        }
        if (p === `repos/${REPO}/compare/${PARENT}...${SHA}`) return { body: { files: [{ filename: "docs/a.md" }] } };
        if (looked && checkRuns(SHA)(p)) return runs(run(6, "deploy", "completed", "failure"));
        return undefined;
      },
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deploy failure\n$/);
  });
});

describe("await-push-checks: what an abandoned commit owed", () => {
  it("a later commit owes the abandoned commit's marks even past its own walk", async () => {
    // SHA → c1 → … → c10, and only c10 is marked: SHA's walk (ten parents)
    // reaches it, the later TIP's (TIP → SHA → c1 … c9) does not.
    const c = (i: number) => `e${"0".repeat(37)}${String(i).padStart(2, "0")}`;
    const parentOf = new Map<string, string>([
      [TIP, SHA],
      [SHA, c(1)],
    ]);
    for (let i = 1; i < 10; i++) parentOf.set(c(i), c(i + 1));
    const r = await waiter(
      (p) => {
        const m = p.match(/^repos\/o\/r\/commits\/([0-9a-f]{40})$/);
        const parent = m ? parentOf.get(m[1] ?? "") : undefined;
        if (m && parent) return { body: { sha: m[1], parents: [{ sha: parent }] } };
        if (/^repos\/o\/r\/commits\/[0-9a-f]{40}\/check-runs/.test(p))
          return runs(run(1, "build", "completed", "success"));
        if (p.startsWith(`repos/${REPO}/commits/${c(10)}/status`)) {
          return statuses({ id: 1, context: "deployer", state: "success", target_url: null });
        }
        if (p === `repos/${REPO}`) return { body: { default_branch: "main" } };
        if (p === `repos/${REPO}/commits/main`) return { body: { sha: TIP } };
        if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) return { body: { status: "ahead" } };
        return undefined;
      },
      "--finish-timeout",
      "3",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^aaaaaaa superseded by ccccccc/m);
    assert.match(r.out, /deployer never reported\n$/);
  });
});

describe("await-push-checks: when a verdict may be drawn", () => {
  it("the attempt counted must be in the newest read: a passing re-run that drops out is not passed", async () => {
    let passing: Served | undefined;
    const r = await waiter(
      (p, n) => {
        if (!checkRuns(SHA)(p)) return undefined;
        passing ??= { n, at: Date.now() };
        return landed(passing, n, IN_WINDOW_MS)
          ? runs(run(7, "deploy", "completed", "failure"))
          : runs(run(7, "deploy", "completed", "failure"), run(9, "deploy", "completed", "success"));
      },
      ...DROP_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deploy no longer reported\n$/);
  });

  it("the quiet interval restarts when a check finishes: a status after a long build is caught", async () => {
    // The build's clock starts at the second check-runs read, the first the
    // waiter makes after it has seen the build running, so a slow first read
    // cannot shorten the time the build runs past its quiet window.
    let firstRead: number | undefined;
    let started: number | undefined;
    let finished: Served | undefined;
    let statusReads = 0;
    const r = await waiter(
      (p, n) => {
        if (checkRuns(SHA)(p)) {
          firstRead ??= n;
          if (n > firstRead) started ??= Date.now();
          if (started === undefined || Date.now() - started < PAST_WINDOW_MS)
            return runs(run(1, "build", "in_progress"));
          finished ??= { n: statusReads, at: Date.now() };
          return runs(run(1, "build", "completed", "success"));
        }
        if (p.startsWith(`repos/${REPO}/commits/${SHA}/status`)) {
          statusReads = n;
          if (landed(finished, n, IN_WINDOW_MS)) {
            return statuses({ id: 4, context: "deployer", state: "failure", target_url: null });
          }
        }
        return undefined;
      },
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deployer failure\n$/);
  });

  it("a passed check that drops out of the newest read is never passed on the old one", async () => {
    let passing: Served | undefined;
    const r = await waiter(
      (p, n) => {
        if (!checkRuns(SHA)(p)) return undefined;
        passing ??= { n, at: Date.now() };
        return landed(passing, n, IN_WINDOW_MS) ? runs() : runs(run(1, "deploy", "completed", "success"));
      },
      ...DROP_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deploy no longer reported\n$/);
  });
});

describe("await-push-checks: a cancelled check", () => {
  const cancelled: Handler = (p) => (checkRuns(SHA)(p) ? runs(run(1, "build", "completed", "cancelled")) : undefined);

  it("is settled by a later trunk commit that contains it and passes", async () => {
    const r = await waiter((p, n) => {
      if (p === `repos/${REPO}`) return { body: { default_branch: "main" } };
      if (p === `repos/${REPO}/commits/main`) return { body: { sha: TIP } };
      if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) return { body: { status: "ahead" } };
      if (checkRuns(TIP)(p)) return runs(run(2, "build", "completed", "success"));
      return cancelled(p, n);
    });
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^aaaaaaa superseded by ccccccc, whose checks decide \(build cancelled\)$/m);
    assert.match(r.out, /^build: success/m);
  });

  it("with no later trunk commit stays a failure", async () => {
    const r = await waiter((p, n) => {
      if (p === `repos/${REPO}`) return { body: { default_branch: "main" } };
      if (p === `repos/${REPO}/commits/main`) return { body: { sha: SHA } };
      return cancelled(p, n);
    });
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /build cancelled\n$/);
  });
});

// A status in state `error` is a marker that could not judge — a deployer's
// "internal error", which it may never re-mark once a newer build is live —
// not a verdict on the commit. A later trunk commit that contains it and passes
// settles it; a `failure` never is. Otherwise a deployer that lost a repo read
// for an hour would leave every close it errored on unable to finish after the
// fix went live.
describe("await-push-checks: a status that errored", () => {
  const mark = (state: string) => statuses({ id: 1, context: "deployer", state, target_url: null });
  const tip: Handler = (p) => {
    if (p === `repos/${REPO}`) return { body: { default_branch: "main" } };
    if (p === `repos/${REPO}/commits/main`) return { body: { sha: TIP } };
    if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) return { body: { status: "ahead" } };
    if (checkRuns(TIP)(p)) return runs(run(2, "build", "completed", "success"));
    if (p.startsWith(`repos/${REPO}/commits/${TIP}/status`))
      return statuses({ id: 2, context: "deployer", state: "success", target_url: null });
    return undefined;
  };
  const commit =
    (state: string): Handler =>
    (p) => {
      if (checkRuns(SHA)(p)) return runs(run(1, "build", "completed", "success"));
      if (p.startsWith(`repos/${REPO}/commits/${SHA}/status`)) return mark(state);
      return undefined;
    };

  it("is settled by a later trunk commit that contains it and passes", async () => {
    const r = await waiter((p, n) => commit("error")(p, n) ?? tip(p, n));
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^aaaaaaa superseded by ccccccc, whose checks decide \(deployer error\)$/m);
    assert.match(r.out, /^deployer: success/m);
  });

  it("a build whose deploy mark is still pending is settled by a later deploy", async () => {
    const r = await waiter((p, n) => commit("pending")(p, n) ?? tip(p, n), "--finish-timeout", "1");
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^aaaaaaa superseded by ccccccc, whose checks decide \(deployer pending\)$/m);
    assert.match(r.out, /^deployer: success/m);
  });

  it("a waiting build still owes its deploy mark on the later commit", async () => {
    const r = await waiter(
      (p, n) => {
        if (p.startsWith(`repos/${REPO}/commits/${TIP}/status`)) return noStatuses;
        return commit("pending")(p, n) ?? tip(p, n);
      },
      "--finish-timeout",
      "1",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^aaaaaaa superseded by ccccccc/m);
    assert.match(r.out, /deployer never reported\n$/);
  });

  it("the later commit owes the mark that errored: a tip with a build and no mark does not pass", async () => {
    const r = await waiter(
      (p, n) => {
        if (p.startsWith(`repos/${REPO}/commits/${TIP}/status`)) return noStatuses;
        return commit("error")(p, n) ?? tip(p, n);
      },
      "--finish-timeout",
      "1",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^aaaaaaa superseded by ccccccc/m);
    assert.match(r.out, /deployer never reported\n$/);
  });

  // A mark that REFUSED this commit is settled the same way: a half-landed
  // contract can refuse every push for an hour until a later push's deploy
  // publishes them all, and the deployer marks only the newest build — so the
  // refused commit could never get a mark of its own and its close could not
  // finish. The later commit must contain it and carry the same mark as a
  // success: the deployer then accepted code that includes this commit.
  it("a mark that refused is settled by a later trunk commit that contains it and passes", async () => {
    const r = await waiter((p, n) => commit("failure")(p, n) ?? tip(p, n));
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, /^aaaaaaa superseded by ccccccc, whose checks decide \(deployer failure\)$/m);
    assert.match(r.out, /^deployer: success/m);
  });

  it("a mark that refused stays a failure when the later commit's mark refused too", async () => {
    const r = await waiter((p, n) => {
      if (p.startsWith(`repos/${REPO}/commits/${TIP}/status`))
        return statuses({ id: 2, context: "deployer", state: "failure", target_url: null });
      return commit("failure")(p, n) ?? tip(p, n);
    });
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^aaaaaaa superseded by ccccccc/m);
    assert.match(r.out, /deployer failure\n$/);
  });

  it("a check run that failed is never settled by a later commit", async () => {
    const r = await waiter((p, n) => {
      if (checkRuns(SHA)(p)) return runs(run(1, "build", "completed", "failure"));
      if (p.startsWith(`repos/${REPO}/commits/${SHA}/status`)) return mark("success");
      return tip(p, n);
    });
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /build failure\n$/);
  });

  it("with no later trunk commit stays a failure", async () => {
    const r = await waiter((p, n) => {
      if (p === `repos/${REPO}`) return { body: { default_branch: "main" } };
      if (p === `repos/${REPO}/commits/main`) return { body: { sha: SHA } };
      return commit("error")(p, n);
    });
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deployer error\n$/);
  });
});

// ── A workflow run still in line ────────────────────────────────────────
// GitHub creates a run's job only when the run ahead of it in its concurrency
// group ends, so a push made seconds after another can have `pending` runs, no
// check run and no status for minutes: not "none started".

describe("await-push-checks: a run still in line", () => {
  const lint = () => run(1, "lint", "completed", "success");
  const deployJob = (outcome: string) => run(2, "deploy", "completed", outcome);
  const waiting = () => flows(flow("deploy", "pending"));
  const IN_LINE = /deploy has not finished \(pending\)\n$/;
  const FOLLOWED = /^aaaaaaa superseded by ccccccc, whose checks decide \(deploy has not finished \(pending\)\)$/m;
  /** The parent's push ran deploy.yml, which runs on every push. */
  const parentDeployed: Handler = (p) => {
    if (p === `repos/${REPO}/commits/${SHA}`) return { body: { sha: SHA, parents: [{ sha: PARENT }] } };
    if (checkRuns(PARENT)(p)) return runs(run(5, "deploy", "completed", "success"));
    if (runsOf(PARENT)(p)) return flows(flow("deploy", "completed", "success"));
    if (p === `repos/${REPO}/contents/.github/workflows/deploy.yml?ref=${SHA}`)
      return { body: { content: Buffer.from("on: push\n").toString("base64") } };
    return undefined;
  };
  /** The trunk moved on to TIP, which holds SHA and reported <checks>. */
  const tipIs =
    (checks: () => Answer, tipFlows: () => Answer): Handler =>
    (p) => {
      if (p === `repos/${REPO}`) return { body: { default_branch: "main" } };
      if (p === `repos/${REPO}/commits/main`) return { body: { sha: TIP } };
      if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) return { body: { status: "ahead" } };
      if (p === `repos/${REPO}/commits/${TIP}`) return { body: { sha: TIP, parents: [{ sha: SHA }] } };
      if (checkRuns(TIP)(p)) return checks();
      if (runsOf(TIP)(p)) return tipFlows();
      return undefined;
    };
  const deployed = () => flows(flow("deploy", "completed", "success"));
  const first =
    (...hs: Handler[]): Handler =>
    (p, n) => {
      for (const h of hs) {
        const a = h(p, n);
        if (a !== undefined) return a;
      }
      return undefined;
    };

  /** A push behind another: three runs held with no job for a second after the
   *  waiter first asks for them, which is already past the first-check limit. */
  const incident = (deployOutcome: string): Handler => {
    let asked: number | undefined;
    const ended = () => asked !== undefined && Date.now() - asked >= 1000;
    return first((p) => {
      if (runsOf(SHA)(p)) {
        asked ??= Date.now();
        return flows(
          ...["deploy", "sync", "rebuild"].map((name) =>
            ended() ? flow(name, "completed", name === "deploy" ? deployOutcome : "success") : flow(name, "pending"),
          ),
        );
      }
      if (checkRuns(SHA)(p) && ended())
        return runs(
          deployJob(deployOutcome),
          run(3, "sync", "completed", "success"),
          run(4, "rebuild", "completed", "success"),
        );
      return undefined;
    }, parentDeployed);
  };

  it("every run in line past the first-check limit, then three jobs that pass: exit 0", async () => {
    const r = await waiter(incident("success"), ...SLOW_WINDOWS);
    assert.equal(r.code, 0, r.out + r.err);
    assert.doesNotMatch(r.out, /none started/);
    for (const name of ["deploy", "sync", "rebuild"]) assert.match(r.out, new RegExp(`^${name}: success`, "m"));
  });

  it("the same, and the deploy's job fails: exit 1 naming it", async () => {
    const r = await waiter(incident("failure"), ...SLOW_WINDOWS);
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deploy failure\n$/);
  });

  it("one workflow passed and the deploy in line past the quiet interval: its failure decides", async () => {
    let asked: number | undefined;
    const ended = () => asked !== undefined && Date.now() - asked >= 500;
    const r = await waiter(
      (p) => {
        if (runsOf(SHA)(p)) {
          asked ??= Date.now();
          return flows(
            flow("dashboard-sync", "completed", "success"),
            ended() ? flow("deploy", "completed", "failure") : flow("deploy", "pending"),
          );
        }
        if (checkRuns(SHA)(p)) {
          const sync = run(1, "dashboard-sync", "completed", "success");
          return ended() ? runs(sync, deployJob("failure")) : runs(sync);
        }
        return undefined;
      },
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^dashboard-sync: success/m);
    assert.match(r.out, /deploy failure\n$/);
  });

  it("the run ends and its job is reported a little later, inside the quiet interval: judged", async () => {
    let flowReads = 0;
    let checkReads = 0;
    let ended: Served | undefined;
    const r = await waiter(
      (p, n) => {
        if (runsOf(SHA)(p)) {
          if (++flowReads < 3) return waiting();
          ended ??= { n: checkReads, at: Date.now() };
          return flows(flow("deploy", "completed", "failure"));
        }
        if (checkRuns(SHA)(p)) {
          checkReads = n;
          return landed(ended, n, IN_WINDOW_MS) ? runs(lint(), deployJob("failure")) : runs(lint());
        }
        return undefined;
      },
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deploy failure\n$/);
  });

  it("a run that ends between the two reads of one pass, never seen unfinished: its job is judged", async () => {
    let ended = false;
    const r = await waiter((p) => {
      if (runsOf(SHA)(p)) {
        ended = true;
        return flows(flow("deploy", "completed", "failure"));
      }
      if (checkRuns(SHA)(p)) return ended ? runs(lint(), deployJob("failure")) : runs(lint());
      return undefined;
    });
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deploy failure\n$/);
  });

  it("the runs are read once per verdict, and never while a check is running", async () => {
    let whileRunning = 0;
    let running = true;
    let flowReads = 0;
    let readsAfter = 0;
    const r = await waiter(
      (p, n) => {
        if (runsOf(SHA)(p)) {
          flowReads++;
          if (running) whileRunning++;
          return flows(flow("lint", "completed", "success"));
        }
        if (checkRuns(SHA)(p)) {
          running = n < 8;
          if (flowReads > 0) readsAfter++;
          return runs(running ? run(1, "lint", "in_progress") : lint());
        }
        return undefined;
      },
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(whileRunning, 0, "runs read while a check was running");
    assert.equal(flowReads, 1, "runs reads");
    assert.equal(readsAfter, 1, "reads of the commit after the runs read");
  });

  it("an empty commit's verdict reads the runs once more after its lookups", async () => {
    let flowReads = 0;
    const r = await waiter((p) => {
      if (runsOf(SHA)(p)) flowReads++;
      return undefined;
    });
    assert.equal(r.code, 3, r.out + r.err);
    assert.equal(r.out, `no deploy reported for ${REPO}\n`);
    assert.equal(flowReads, 2);
  });

  it("still in line at the limit with no later push: exit 1 naming the run", async () => {
    const r = await waiter(first((p) => (runsOf(SHA)(p) ? waiting() : undefined), parentDeployed));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, IN_LINE);
    assert.doesNotMatch(r.out, /none started/);
  });

  // A limit always ends in exit 1, so an exit 0 here came before it.
  it("in line, and the trunk tip's run of the same workflow succeeded: the tip decides", async () => {
    const r = await waiter(
      first(
        (p) => (runsOf(SHA)(p) ? waiting() : undefined),
        tipIs(() => runs(deployJob("success")), deployed),
        parentDeployed,
      ),
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, FOLLOWED);
    assert.match(r.out, /^deploy: success/m);
  });

  it("in line, and that tip has another check that fails: exit 1", async () => {
    const r = await waiter(
      first(
        (p) => (runsOf(SHA)(p) ? waiting() : undefined),
        tipIs(() => runs(deployJob("success"), run(6, "lint", "completed", "failure")), deployed),
        parentDeployed,
      ),
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, FOLLOWED);
    assert.match(r.out, /lint failure\n$/);
  });

  for (const [what, checks, tipFlows] of [
    ["only a passing lint", () => runs(lint()), () => flows(flow("lint", "completed", "success"))],
    ["a deploy run that failed", () => runs(deployJob("failure")), () => flows(flow("deploy", "completed", "failure"))],
    ["a deploy run still going", () => runs(lint()), () => flows(flow("deploy", "in_progress"))],
    [
      "only a scheduled run of the deploy workflow",
      () => runs(deployJob("success")),
      () => flows(flow("deploy", "completed", "success", "schedule")),
    ],
  ] as const) {
    it(`in line, and the tip has ${what}: this commit is still waited for`, async () => {
      const r = await waiter(
        first((p) => (runsOf(SHA)(p) ? waiting() : undefined), tipIs(checks, tipFlows), parentDeployed),
      );
      assert.equal(r.code, 1, r.out + r.err);
      assert.doesNotMatch(r.out, /superseded/);
      assert.match(r.out, IN_LINE);
    });
  }

  it("two workflows in line and the tip succeeded in one: still waited for", async () => {
    const r = await waiter(
      first(
        (p) => (runsOf(SHA)(p) ? flows(flow("sync", "pending"), flow("deploy", "pending")) : undefined),
        tipIs(() => runs(deployJob("success")), deployed),
        parentDeployed,
      ),
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /sync has not finished \(pending\); deploy has not finished \(pending\)\n$/);
  });

  // SHA → c1 … c10, and only c10 is marked: a later commit's ten parents end
  // before it. These answers are never slowed: they are walked, not timed.
  const markedFarBack: Handler = (p) => {
    const c = (i: number) => `e${"0".repeat(37)}${String(i).padStart(2, "0")}`;
    if (p === `repos/${REPO}/commits/${SHA}`) return { body: { sha: SHA, parents: [{ sha: c(1) }] } };
    const m = p.match(/^repos\/o\/r\/commits\/(e0+(\d\d))(\/check-runs|\/status)?/);
    if (!m) return undefined;
    const i = Number(m[2]);
    if (m[3] === "/check-runs") return { ...runs(lint()), delayMs: 0 };
    if (m[3] === "/status") {
      const mark = { id: 1, context: "deployer", state: "success", target_url: null };
      return { ...(i === 10 ? statuses(mark) : noStatuses), delayMs: 0 };
    }
    return { body: { sha: m[1], parents: i < 10 ? [{ sha: c(i + 1) }] : [] }, delayMs: 0 };
  };
  const WALKS = ["--finish-timeout", String(8 + SLOW_MS / 50)];

  for (const [what, own] of [
    ["with no checks", () => runs()],
    ["beside a passed check", () => runs(lint())],
  ] as const) {
    it(`in line ${what}: a mark owed from past the tip's own walk is owed on the tip`, async () => {
      const r = await waiter(
        first(
          (p) => (runsOf(SHA)(p) ? waiting() : checkRuns(SHA)(p) ? own() : undefined),
          markedFarBack,
          tipIs(() => runs(deployJob("success")), deployed),
        ),
        ...WALKS,
      );
      assert.equal(r.code, 1, r.out + r.err);
      assert.match(r.out, FOLLOWED);
      assert.match(r.out, /deployer never reported\n$/);
    });
  }

  it("a tip that is itself in line passes on the mark it inherited", async () => {
    const NEWER = "d".repeat(40);
    let followed = false;
    const r = await waiter(
      first(
        (p) => {
          if (runsOf(SHA)(p)) return waiting();
          if (p === `repos/${REPO}/commits/${TIP}`) followed = true;
          if (followed && p === `repos/${REPO}/commits/main`) return { body: { sha: NEWER } };
          if (p === `repos/${REPO}/compare/${TIP}...${NEWER}`) return { body: { status: "ahead" } };
          if (p === `repos/${REPO}/commits/${NEWER}`) return { body: { sha: NEWER, parents: [{ sha: TIP }] } };
          if (checkRuns(NEWER)(p)) return runs(run(9, "sync", "completed", "success"));
          if (runsOf(NEWER)(p)) return flows(flow("sync", "completed", "success"));
          return undefined;
        },
        markedFarBack,
        tipIs(
          () => runs(deployJob("success")),
          () => flows(flow("deploy", "completed", "success"), flow("sync", "pending")),
        ),
      ),
      ...WALKS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, FOLLOWED);
    assert.match(r.out, /^ccccccc superseded by ddddddd, whose checks decide \(sync has not finished \(pending\)\)$/m);
    assert.match(r.out, /deployer never reported\n$/);
  });

  it("in line beside a failed check: exit 1, and no tip decides", async () => {
    const r = await waiter(
      first(
        (p) => {
          if (runsOf(SHA)(p)) return waiting();
          return checkRuns(SHA)(p) ? runs(run(1, "lint", "completed", "failure")) : undefined;
        },
        tipIs(() => runs(deployJob("success")), deployed),
      ),
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /lint failure/);
  });

  it("in line beside a pending status: exit 1, and no tip decides", async () => {
    const mark = (state: string) => statuses({ id: 1, context: "deployer", state, target_url: null });
    const r = await waiter(
      first(
        (p) => {
          if (runsOf(SHA)(p)) return waiting();
          if (p.startsWith(`repos/${REPO}/commits/${SHA}/status`)) return mark("pending");
          if (p.startsWith(`repos/${REPO}/commits/${TIP}/status`)) return mark("success");
          return undefined;
        },
        tipIs(() => runs(deployJob("success")), deployed),
      ),
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /deployer still running/);
  });

  it("in line beside a passed check that drops out of the newest read: exit 1, and no tip decides", async () => {
    let passing: Served | undefined;
    const r = await waiter(
      first(
        (p, n) => {
          if (runsOf(SHA)(p)) return waiting();
          if (!checkRuns(SHA)(p)) return undefined;
          passing ??= { n, at: Date.now() };
          return landed(passing, n, IN_WINDOW_MS) ? runs() : runs(lint());
        },
        tipIs(() => runs(deployJob("success")), deployed),
      ),
      ...DROP_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /lint no longer reported/);
  });

  // The tip's deploy succeeds only <LATE_MS> after the fake's first request, so
  // a tip given a limit of its own would still be read past LATE_MS + the limit.
  const LATE_MS = 5000;
  const LIMIT_SEC = 8 + SLOW_MS / 50;
  const oneLimit = async (tip: Handler): Promise<{ code: number; out: string; err: string }> => {
    let opened: number | undefined;
    let last = 0;
    const r = await waiter(
      (p, n) => {
        opened ??= Date.now();
        last = Date.now() - opened;
        if (runsOf(SHA)(p)) return waiting();
        if (runsOf(TIP)(p)) return last >= LATE_MS ? deployed() : flows(flow("deploy", "in_progress"));
        return tip(p, n);
      },
      "--finish-timeout",
      String(LIMIT_SEC),
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, FOLLOWED);
    assert.ok(last < LATE_MS + LIMIT_SEC * 1000, `still reading ${last} ms in, past the one limit`);
    return r;
  };

  it("a tip followed for a run in line shares this commit's limit: a mark that never comes", async () => {
    const r = await oneLimit(
      first(
        (p) =>
          p.startsWith(`repos/${REPO}/commits/${PARENT}/status`)
            ? statuses({ id: 1, context: "deployer", state: "success", target_url: null })
            : undefined,
        tipIs(() => runs(deployJob("success")), deployed),
        parentDeployed,
      ),
    );
    assert.match(r.out, /deployer never reported\n$/);
  });

  it("and so does a newer tip followed from that one's cancelled check", async () => {
    const NEWER = "d".repeat(40);
    let moved = false;
    const r = await oneLimit(
      first(
        (p) => {
          if (p === `repos/${REPO}/commits/${TIP}`) moved = true;
          if (moved && p === `repos/${REPO}/commits/main`) return { body: { sha: NEWER } };
          if (p === `repos/${REPO}/compare/${TIP}...${NEWER}`) return { body: { status: "ahead" } };
          if (p === `repos/${REPO}/commits/${NEWER}`) return { body: { sha: NEWER, parents: [{ sha: TIP }] } };
          if (checkRuns(NEWER)(p)) return runs(run(9, "build", "in_progress"));
          return undefined;
        },
        tipIs(() => runs(deployJob("success"), run(8, "build", "completed", "cancelled")), deployed),
        parentDeployed,
      ),
    );
    assert.match(r.out, /^ccccccc superseded by ddddddd, whose checks decide \(build cancelled\)$/m);
    assert.match(r.out, /build still running\n$/);
  });

  it("its own run ends and fails while the tip is looked up: judged here, not passed by the tip", async () => {
    let compared = false;
    const r = await waiter(
      first(
        (p) => {
          if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) compared = true;
          if (runsOf(SHA)(p)) return compared ? flows(flow("deploy", "completed", "failure")) : waiting();
          return checkRuns(SHA)(p) && compared ? runs(deployJob("failure")) : undefined;
        },
        tipIs(() => runs(deployJob("success")), deployed),
        parentDeployed,
      ),
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /deploy failure\n$/);
  });

  it("its job fails while the tip is looked up and its run goes on: judged here, not passed by the tip", async () => {
    let compared = false;
    const r = await waiter(
      first(
        (p) => {
          if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) compared = true;
          if (runsOf(SHA)(p)) return waiting();
          return checkRuns(SHA)(p) && compared ? runs(deployJob("failure")) : undefined;
        },
        tipIs(() => runs(deployJob("success")), deployed),
        parentDeployed,
      ),
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /deploy failure/);
  });

  it("another run queues here while the tip is looked up, and the tip never ran it: still waited for", async () => {
    let compared = false;
    const r = await waiter(
      first(
        (p) => {
          if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) compared = true;
          if (!runsOf(SHA)(p)) return undefined;
          return compared ? flows(flow("deploy", "pending"), flow("nightly", "queued", null, "schedule")) : waiting();
        },
        tipIs(() => runs(deployJob("success")), deployed),
        parentDeployed,
      ),
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.doesNotMatch(r.out, /superseded/);
    assert.match(r.out, /nightly has not finished \(queued\)\n$/);
  });

  it("its run was in line and its job is read only after the limit: exit 1, never a late pass", async () => {
    let held = false;
    const r = await waiter(
      (p) => {
        if (runsOf(SHA)(p)) {
          const a = held ? flows(flow("deploy", "completed", "success")) : waiting();
          held = true;
          return a;
        }
        if (checkRuns(SHA)(p) && held) return { ...runs(deployJob("success")), delayMs: 3000 };
        return undefined;
      },
      "--quiet",
      "0",
      "--finish-timeout",
      "2",
    );
    assert.equal(r.code, 1, r.out + r.err);
  });

  it("a tip that reported a check when it was chosen and nothing since settles nothing: exit 1, never 3", async () => {
    let tipReads = 0;
    const r = await waiter(
      first(
        (p) => {
          if (runsOf(SHA)(p)) return waiting();
          if (p.startsWith(`repos/${REPO}/commits/${PARENT}/status`))
            return statuses({ id: 1, context: "deployer", state: "success", target_url: null });
          return undefined;
        },
        tipIs(() => (++tipReads === 1 ? runs(deployJob("success")) : runs()), deployed),
        parentDeployed,
      ),
      ...SLOW_WINDOWS,
    );
    assert.match(r.out, FOLLOWED);
    assert.equal(r.code, 1, r.out + r.err);
  });

  it("another run that queues while the first one's quiet interval passes is waited for too", async () => {
    let flowReads = 0;
    let ended: number | undefined;
    const r = await waiter(
      (p) => {
        if (checkRuns(SHA)(p)) return runs(lint());
        if (!runsOf(SHA)(p)) return undefined;
        if (++flowReads < 3) return waiting();
        ended ??= Date.now();
        const done = flow("deploy", "completed", "success");
        return Date.now() - ended < IN_WINDOW_MS
          ? flows(done)
          : flows(done, flow("nightly", "queued", null, "schedule"));
      },
      ...SLOW_WINDOWS,
      "--finish-timeout",
      "7",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /nightly has not finished \(queued\)\n$/);
  });

  for (const [what, slow, line] of [
    ["the lookup of the tip", `repos/${REPO}/compare/${SHA}...${TIP}`, /^deploy has not finished \(pending\)\n$/],
    ["the tip's own reads", `repos/${REPO}/commits/${TIP}`, /superseded by ccccccc/],
  ] as const) {
    it(`the limit passes during ${what}: exit 1, never a late pass`, async () => {
      const r = await waiter(
        first(
          (p) => {
            if (runsOf(SHA)(p)) return waiting();
            return p === slow
              ? { body: { status: "ahead", sha: TIP, parents: [{ sha: SHA }] }, delayMs: LATE_MS + 1000 }
              : undefined;
          },
          tipIs(() => runs(deployJob("success")), deployed),
          parentDeployed,
        ),
        "--finish-timeout",
        String(LATE_MS / 1000),
      );
      assert.equal(r.code, 1, r.out + r.err);
      assert.match(r.out, line);
    });
  }

  // ── reads that fail, and edges ──
  const badRuns: [string, Answer][] = [
    ["a failed call", { status: 502 }],
    ["not JSON", { raw: "{not json" }],
    ["no total_count", { body: { workflow_runs: [] } }],
    ["no list", { body: { total_count: 0 } }],
    ["a count below nothing", { body: { total_count: -1, workflow_runs: [] } }],
    [
      "more runs than total_count",
      { body: { total_count: 0, workflow_runs: [flow("deploy", "completed", "success")] } },
    ],
    ...["path", "name", "event", "status"].map((field): [string, Answer] => [
      `a run without its ${field}`,
      flows({ ...flow("deploy", "completed", "success"), [field]: undefined }),
    ]),
    [
      "fewer runs than total_count",
      { body: { total_count: 2, workflow_runs: [flow("deploy", "completed", "success")] } },
    ],
  ];
  for (const [what, answer] of badRuns) {
    it(`the runs answer is ${what}: exit 1 \`cannot read checks\`, never 0`, async () => {
      const r = await waiter(
        (p) => (runsOf(SHA)(p) ? answer : checkRuns(SHA)(p) ? runs(lint()) : undefined),
        "--finish-timeout",
        "1",
      );
      assert.equal(r.code, 1, r.out + r.err);
      assert.match(r.out, /^cannot read checks for a{40}: .*actions\/runs/m);
    });
  }

  it("the runs of an empty commit cannot be read: exit 1, never 3", async () => {
    const r = await waiter((p) => (runsOf(SHA)(p) ? { status: 502 } : undefined));
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /^cannot read checks for a{40}: .*actions\/runs/m);
  });

  for (const [what, own, code] of [
    ["a passed commit", () => runs(lint()), 0],
    ["an empty commit", () => runs(), 3],
  ] as const) {
    it(`one failed runs read of ${what}, then a good one: exit ${code}`, async () => {
      let flowReads = 0;
      const r = await waiter((p) => {
        if (runsOf(SHA)(p)) return ++flowReads === 1 ? { status: 502 } : flows();
        return checkRuns(SHA)(p) ? own() : undefined;
      });
      assert.equal(r.code, code, r.out + r.err);
      // An empty commit asks once more after its lookups.
      assert.equal(flowReads, code === 3 ? 3 : 2, "the failed read was served, then asked again");
      assert.match(r.err, /actions\/runs/);
    });
  }

  it("a runs answer that hangs past the call's own limit, then a good one: exit 0", async () => {
    let flowReads = 0;
    const r = await waiter(
      (p) => {
        if (runsOf(SHA)(p)) return ++flowReads === 1 ? { ...flows(), delayMs: 31_000 } : flows();
        return checkRuns(SHA)(p) ? runs(lint()) : undefined;
      },
      "--finish-timeout",
      "90",
    );
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(flowReads, 2);
    assert.match(r.err, /actions\/runs/);
  });

  for (const [what, isRead, answer, said] of [
    ["commit cannot be read", checkRuns(TIP), { status: 502 }, null],
    ["runs cannot be read", runsOf(TIP), { status: 502 }, /actions\/runs\?head_sha=c{40}/],
    ["runs are malformed", runsOf(TIP), { body: { total_count: 0 } }, /ccccccc.*actions\/runs: malformed answer/],
  ] as const) {
    it(`in line, and the tip's ${what} once: asked again, then the tip decides`, async () => {
      let tipReads = 0;
      const r = await waiter(
        first(
          (p) => {
            if (runsOf(SHA)(p)) return waiting();
            return isRead(p) && ++tipReads === 1 ? answer : undefined;
          },
          tipIs(() => runs(deployJob("success")), deployed),
          parentDeployed,
        ),
        ...SLOW_WINDOWS,
      );
      assert.equal(r.code, 0, r.out + r.err);
      assert.ok(tipReads >= 2, `${tipReads} read(s)`);
      assert.equal(r.out.match(/superseded/g)?.length, 1);
      assert.match(r.out, FOLLOWED);
      if (said !== null) assert.match(r.err, said);
    });
  }

  it("a run in line that is cancelled before it got a job: the empty-commit rule decides", async () => {
    let flowReads = 0;
    const r = await waiter(
      first(
        (p) =>
          runsOf(SHA)(p) ? (++flowReads < 3 ? waiting() : flows(flow("deploy", "completed", "cancelled"))) : undefined,
        parentDeployed,
      ),
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /none started \(bbbbbbb ran \.github\/workflows\/deploy\.yml, which runs on every push\)\n$/);
    assert.ok(flowReads >= 3, "the run was seen in line twice, then ended");
  });

  for (const [what, held, line] of [
    ["a status GitHub adds later", flow("deploy", "frozen"), /deploy has not finished \(frozen\)\n$/],
    ["a scheduled run", flow("nightly", "queued", null, "schedule"), /nightly has not finished \(queued\)\n$/],
  ] as const) {
    it(`${what} is waited for like any other`, async () => {
      const r = await waiter((p) => (runsOf(SHA)(p) ? flows(held) : checkRuns(SHA)(p) ? runs(lint()) : undefined));
      assert.equal(r.code, 1, r.out + r.err);
      assert.match(r.out, line);
    });
  }

  it("a slow lookup after the last look at a run in line does not use up the quiet interval: its late job is judged", async () => {
    let looks = 0;
    let ended: number | undefined;
    const r = await waiter(
      first((p) => {
        if (runsOf(SHA)(p)) {
          if (++looks === 1) return waiting();
          ended ??= Date.now();
          return flows(flow("deploy", "completed", "failure"));
        }
        // The job GitHub reports a moment after its run ends.
        if (checkRuns(SHA)(p))
          return ended !== undefined && Date.now() - ended >= IN_WINDOW_MS
            ? runs(lint(), deployJob("failure"))
            : runs(lint());
        if (p === `repos/${REPO}/commits/main`) return { body: { sha: SHA }, delayMs: PAST_WINDOW_MS };
        return p === `repos/${REPO}` ? { body: { default_branch: "main" } } : undefined;
      }, parentDeployed),
      ...SLOW_WINDOWS,
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /deploy failure\n$/);
  });

  it("a run queued during an empty commit's lookups, with no job yet: never settled by the later commit", async () => {
    let compared = false;
    const r = await waiter(
      first(
        (p) => {
          if (runsOf(SHA)(p)) return compared ? waiting() : flows();
          if (p === `repos/${REPO}/compare/${SHA}...${TIP}`) compared = true;
          return undefined;
        },
        tipIs(
          () => runs(lint()),
          () => flows(flow("lint", "completed", "success")),
        ),
        parentDeployed,
      ),
      "--finish-timeout",
      "4",
    );
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, IN_LINE);
  });
});

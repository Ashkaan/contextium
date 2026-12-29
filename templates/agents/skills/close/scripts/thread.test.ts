// thread.test.ts — every resolution path and every refusal in thread.ts.
//
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/thread.test.ts
//
// Each case builds a throwaway HOME, a fixture `state.sqlite` with the
// columns thread.ts reads, and fake git worktrees to stand in. T3CODE_HOME
// points at the fixture, so nothing here can reach the real database, and the
// ledger lives under the throwaway HOME, so nothing here can reach the real
// cache.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS } from "../../../packages/test-limits/test-limits.ts";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "thread.ts");
const TMP = mkdtempSync(join(tmpdir(), "thread-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

function sh(cmd: string, args: string[], cwd?: string): void {
  const r = spawnSync(cmd, args, { encoding: "utf8", cwd });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr}`);
}

/** Run thread.ts in `cwd` with exactly `env` (plus PATH), stdout and stderr merged as `2>&1` reads them.
 * No harness session variable reaches it: the child env is built from nothing. */
function run(cwd: string, env: Record<string, string>, args: string[] = []): { code: number | null; out: string } {
  // --no-warnings: Node 22.6–22.17 warn that type stripping is experimental,
  // and that line is this process's, not thread.ts's answer.
  const r = spawnSync(process.execPath, ["--no-warnings", "--experimental-strip-types", SCRIPT, ...args], {
    encoding: "utf8",
    cwd,
    env: { PATH: process.env.PATH ?? "", ...env },
    timeout: CHILD_LIMIT_MS,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function expect(name: string, wantCode: number, wantOut: string, got: { code: number | null; out: string }): void {
  assert.equal(got.code, wantCode, `${name}: exit ${got.code}, wanted ${wantCode} — ${got.out}`);
  assert.ok(got.out.includes(wantOut), `${name}: output '${got.out}' lacks '${wantOut}'`);
}

// ── Fixtures ────────────────────────────────────────────────────────────────

const FAKE_HOME = join(TMP, "home");
const T3 = join(TMP, "t3");
mkdirSync(FAKE_HOME, { recursive: true });
mkdirSync(join(T3, "userdata"), { recursive: true });

// Two fake T3 worktrees, both real git repos so `rev-parse --show-toplevel`
// answers. The second exists to prove a row is matched on its OWN path.
const WT_A = join(TMP, "wt-a");
const WT_B = join(TMP, "wt-b");
const NOT_A_THREAD = join(TMP, "plain-repo");
for (const d of [WT_A, WT_B, NOT_A_THREAD]) {
  mkdirSync(d, { recursive: true });
  sh("git", ["-C", d, "init", "-q"]);
}

const TID_A = "aaaaaaaa-1111-2222-3333-444444444444";
const TID_B = "bbbbbbbb-1111-2222-3333-444444444444";

sh(process.execPath, [
  "--experimental-sqlite",
  "--disable-warning=ExperimentalWarning",
  "-e",
  `
const { DatabaseSync } = require("node:sqlite");
const [dbPath, wtA, tidA, wtB, tidB] = process.argv.slice(1);
const db = new DatabaseSync(dbPath);
db.exec(\`create table projection_threads (
  thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
  branch TEXT, worktree_path TEXT, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, deleted_at TEXT)\`);
const ins = db.prepare(\`insert into projection_threads
  (thread_id, project_id, title, branch, worktree_path, created_at, updated_at, deleted_at)
  values (?, ?, ?, ?, ?, ?, ?, ?)\`);
ins.run(tidA, "p", "A", "t3code/some-title", wtA, "2026-09-14T03:15:51.803Z", "x", null);
ins.run(tidB, "p", "B", "t3code/other", wtB, "2026-09-01T17:04:00.000Z", "x", null);
// A thread T3 recorded no branch for: a null column must not shift the rest.
ins.run("cccccccc-1111-2222-3333-444444444444", "p", "C", null, "/wt/no-branch", "2026-09-02T00:00:00.000Z", "x", null);
// A deleted thread whose worktree path is reused: must NOT match.
ins.run("dddddddd-0000-0000-0000-000000000000", "p", "D", "t3code/dead",
  process.argv[6], "2026-08-01T00:00:00.000Z", "x", "2026-08-02T00:00:00.000Z");
`,
  join(T3, "userdata/state.sqlite"),
  WT_A,
  TID_A,
  WT_B,
  TID_B,
  NOT_A_THREAD,
]);

const ENV_OK = { HOME: FAKE_HOME, T3CODE_HOME: T3 };

// ── The database path: the shell stands in the thread's T3 worktree ─────────

test("db hit prints the thread id", () => {
  expect("db hit prints the thread id", 0, TID_A, run(WT_A, ENV_OK));
});

test("review identity refuses a shared worktree unless the caller supplies its thread id", () => {
  const t3 = join(TMP, "shared-identity");
  mkdirSync(join(t3, "userdata"), { recursive: true });
  sh(process.execPath, [
    "--experimental-sqlite",
    "--disable-warning=ExperimentalWarning",
    "-e",
    `
    const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(process.argv[1]);
    db.exec('create table projection_threads(thread_id text,branch text,worktree_path text,created_at text,deleted_at text)');
    const insert=db.prepare('insert into projection_threads values (?,null,?,null,null)');
    insert.run('parent',process.argv[2]); insert.run('thread:child',process.argv[2]); db.close();
  `,
    join(t3, "userdata/state.sqlite"),
    WT_A,
  ]);
  const env = { HOME: FAKE_HOME, T3CODE_HOME: t3 };
  expect("a shared worktree cannot identify the executing task", 2, "ambiguous", run(WT_A, env, ["--require-unique"]));
  const satelliteHome = join(t3, "home");
  const ledger = join(satelliteHome, ".cache/workbench/threads/parent");
  mkdirSync(ledger, { recursive: true });
  writeFileSync(join(ledger, "worktrees"), `${NOT_A_THREAD}\t${TMP}/shared\tt3/parent\n`);
  expect(
    "a satellite cannot hide the shared primary worktree",
    2,
    "ambiguous",
    run(NOT_A_THREAD, { ...env, HOME: satelliteHome }, ["--require-unique"]),
  );
  expect(
    "an explicit child identity stays its own",
    0,
    "thread:child",
    run(WT_A, { ...env, WORKBENCH_THREAD_ID: "thread:child" }, ["--require-unique"]),
  );
  expect("one thread is unambiguous", 0, TID_A, run(WT_A, ENV_OK, ["--require-unique"]));

  // T3 exports each thread's own id as T3CODE_THREAD_ID (Claude and Codex).
  // When T3 records that thread on this worktree, or
  // its ledger claims it, the id answers, so every close script in a shared
  // worktree resolves the thread that is running it.
  for (const tid of ["parent", "thread:child"])
    for (const args of [["--id"], ["--require-unique"], ["--id", "--require-unique"]])
      expect(
        `T3CODE_THREAD_ID=${tid} names the executing thread (${args.join(" ")})`,
        0,
        tid,
        run(WT_A, { ...env, T3CODE_THREAD_ID: tid }, args),
      );
  expect(
    "…and --worktree reads that thread's row",
    0,
    WT_A,
    run(WT_A, { ...env, T3CODE_THREAD_ID: "thread:child" }, ["--worktree"]),
  );
  expect(
    "…and a satellite its ledger claims resolves to it",
    0,
    "parent",
    run(NOT_A_THREAD, { ...env, HOME: satelliteHome, T3CODE_THREAD_ID: "parent" }, ["--require-unique"]),
  );
  expect(
    "an id T3 records on another worktree is not trusted here",
    2,
    "ambiguous",
    run(WT_A, { ...env, T3CODE_THREAD_ID: TID_B }, ["--require-unique"]),
  );
  expect(
    "an id T3 has no row for is not trusted either",
    2,
    "ambiguous",
    run(WT_A, { ...env, T3CODE_THREAD_ID: "eeeeeeee-0000-0000-0000-000000000000" }, ["--require-unique"]),
  );
  expect(
    "WORKBENCH_THREAD_ID still wins over it",
    0,
    "thread:child",
    run(WT_A, { ...env, T3CODE_THREAD_ID: "parent", WORKBENCH_THREAD_ID: "thread:child" }, ["--id"]),
  );
  expect(
    "a lone thread's own worktree still answers when the id names another worktree's thread",
    0,
    TID_A,
    run(WT_A, { ...ENV_OK, T3CODE_THREAD_ID: TID_B }, ["--require-unique"]),
  );
});

// Node 22 prints an ExperimentalWarning to stderr when node:sqlite loads, and
// every caller reads the id as `$(… thread.ts --id 2>&1)`: a warning there
// became part of the id, and a branch named `session/(node:111) Experimental…`
// refused. The id must be the whole output on such a Node. The stand-in `node`
// on PATH — the one thread.ts runs its database child with — warns exactly as
// Node 22 does, unless the run turns the warning off.
test("--id 2>&1 is the id alone on a Node that warns about node:sqlite", () => {
  const WARN_BIN = join(TMP, "warn-bin");
  mkdirSync(WARN_BIN, { recursive: true });
  writeFileSync(
    join(WARN_BIN, "node"),
    `#!/usr/bin/env bash
case " $* " in
  *" --disable-warning=ExperimentalWarning "*) ;;
  *) echo "(node:111) ExperimentalWarning: SQLite is an experimental feature and might change at any time" >&2 ;;
esac
exec "${process.execPath}" "$@"
`,
  );
  chmodSync(join(WARN_BIN, "node"), 0o755);
  const got = run(WT_A, { ...ENV_OK, PATH: `${WARN_BIN}:${process.env.PATH ?? ""}` }, ["--id"]);
  assert.equal(got.out, `${TID_A}\n`, `--id 2>&1 on a warning Node: '${got.out}'`);
});

test("db hit prints T3's own branch name", () => {
  expect("db hit prints T3's own branch name", 0, "t3code/some-title", run(WT_A, ENV_OK, ["--branch"]));
});

test("db hit prints the worktree path", () => {
  expect("db hit prints the worktree path", 0, WT_A, run(WT_A, ENV_OK, ["--worktree"]));
});

test("db hit prints created_at as stored", () => {
  expect("db hit prints created_at as stored", 0, "2026-09-14T03:15:51.803Z", run(WT_A, ENV_OK, ["--started"]));
});

// 03:15 UTC on the 14th is 20:15 on the 13th in Los Angeles — the case the
// journal's "file by session start, not close time" rule turns on.
test("started --local converts to local HHMM", () => {
  const env = { ...ENV_OK, TZ: "America/Los_Angeles" };
  expect("started --local converts to local HHMM", 0, "2015", run(WT_A, env, ["--started", "--local"]));
});

test("started --local-day is the local date", () => {
  const env = { ...ENV_OK, TZ: "America/Los_Angeles" };
  expect("started --local-day is the local date", 0, "2026-09-13", run(WT_A, env, ["--started", "--local-day"]));
});

test("--la is still accepted", () => {
  expect("--la is still accepted", 0, "0315", run(WT_A, { ...ENV_OK, TZ: "UTC" }, ["--started", "--la"]));
});

test("a second thread matches its own row", () => {
  expect("a second thread matches its own row", 0, TID_B, run(WT_B, ENV_OK));
});

// ── The ledger path: the shell stands in a satellite ────────────────────────

const SAT = join(TMP, "satellite");
mkdirSync(SAT, { recursive: true });
sh("git", ["-C", SAT, "init", "-q"]);
const LEDGER_A = join(FAKE_HOME, ".cache/workbench/threads", TID_A);
mkdirSync(LEDGER_A, { recursive: true });
writeFileSync(join(LEDGER_A, "worktrees"), `${SAT}\t${TMP}/shared\tt3/${TID_A}\n`);

test("satellite resolves through the ledger", () => {
  expect("satellite resolves through the ledger", 0, TID_A, run(SAT, ENV_OK));
});

// From the satellite the branch still comes from the db row, not from the
// ledger's `t3/<id>` — they are different branches and only one is T3's.
test("satellite still reports T3's branch", () => {
  expect("satellite still reports T3's branch", 0, "t3code/some-title", run(SAT, ENV_OK, ["--branch"]));
});

// ── Two ledgers claiming one path is corruption, not a coin toss ────────────

test("two ledgers claiming one path is ambiguous", () => {
  const LEDGER_B = join(FAKE_HOME, ".cache/workbench/threads", TID_B);
  mkdirSync(LEDGER_B, { recursive: true });
  writeFileSync(join(LEDGER_B, "worktrees"), `${SAT}\t${TMP}/shared\tt3/${TID_B}\n`);
  try {
    expect("two ledgers claiming one path is ambiguous", 2, "ambiguous", run(SAT, ENV_OK));
  } finally {
    rmSync(LEDGER_B, { recursive: true, force: true });
  }
});

// ── No thread at all ────────────────────────────────────────────────────────

test("a git repo T3 never heard of gets a generated session", () => {
  expect("a git repo T3 never heard of gets a generated session", 0, "session-", run(NOT_A_THREAD, ENV_OK));
});

// The deleted-thread row names that same path. If `deleted_at is null` were
// missing from the query this case would pass an id back instead of refusing.
test("a deleted thread does not match its old path", () => {
  const got = run(NOT_A_THREAD, ENV_OK);
  assert.ok(!got.out.includes("dddddddd"), "deleted thread matched");
});

test("outside any git repo there is no thread", () => {
  expect("outside any git repo there is no thread", 2, "not in a thread", run(TMP, ENV_OK));
});

// ── Outside T3: the harness's session ───────────────────────────────────────

const NO_T3 = { HOME: FAKE_HOME, T3CODE_HOME: `${TMP}/nowhere` };
const out = (cwd: string, args: string[] = [], env: Record<string, string> = {}): string =>
  run(cwd, { ...NO_T3, ...env }, args).out.replace(/\n$/, "");
const real = (p: string): string => realpathSync(p);

test("outside T3: a generated session, remembered, recorded, renewed after its close", () => {
  const gen1 = out(WT_A);
  assert.match(gen1, /^session-\d{8}-\d{6}-[0-9a-f]{6}$/, `no T3 and no session id: an id is generated (${gen1})`);
  assert.equal(out(WT_A), gen1, "…and remembered for the checkout");
  assert.match(out(WT_A, ["--started"]), /^20\d\d-.*T.*Z$/, "…its start is recorded");
  assert.ok(out(WT_A, ["--worktree"]).includes("no worktree recorded"), "…a main checkout is not its own worktree");
  mkdirSync(join(FAKE_HOME, ".cache/workbench/threads", gen1), { recursive: true });
  writeFileSync(join(FAKE_HOME, ".cache/workbench/threads", gen1, "closed"), "");
  assert.notEqual(out(WT_A), gen1, "…and a new one after its close landed");
});

test("outside T3: the harness's own session id wins", () => {
  assert.equal(out(WT_A, [], { CONTEXTIUM_SESSION: "my-session" }), "my-session");
});

test("outside T3: a linked worktree the harness started in is the session's own", () => {
  sh("git", ["-C", WT_A, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "seed"]);
  sh("git", ["-C", WT_A, "worktree", "add", "-q", "-b", "harness/one", join(TMP, "linked")]);
  const env = { CLAUDE_CODE_SESSION_ID: "cc-1" };
  assert.equal(out(join(TMP, "linked"), ["--worktree"], env), real(join(TMP, "linked")));
  assert.equal(out(join(TMP, "linked"), ["--branch"], env), "harness/one", "…and its branch is read from git");
});

// Two id-less sessions, each in a linked worktree of its own: two sessions, not
// one. Sharing a generated id would record the first one's worktree as both
// sessions' own, and the second session's close would land the first one's tree.
test("outside T3: id-less sessions in two worktrees get two ids", () => {
  sh("git", ["-C", WT_A, "worktree", "add", "-q", "-b", "harness/two", join(TMP, "linked2")]);
  sh("git", ["-C", WT_A, "worktree", "add", "-q", "-b", "harness/three", join(TMP, "linked3")]);
  const l2 = out(join(TMP, "linked2"));
  const l3 = out(join(TMP, "linked3"));
  assert.ok(l2 !== "" && l2 !== l3, `shared id-less session: ${l2} and ${l3}`);
  assert.equal(out(join(TMP, "linked3"), ["--worktree"]), real(join(TMP, "linked3")), "…each owning its own worktree");
  assert.equal(out(join(TMP, "linked2")), l2, "…and each remembered");
});

// ── The override ────────────────────────────────────────────────────────────

test("WORKBENCH_THREAD_ID answers --id with no db at all", () => {
  expect(
    "WORKBENCH_THREAD_ID answers --id with no db at all",
    0,
    "forced-id",
    run(TMP, { HOME: FAKE_HOME, T3CODE_HOME: `${TMP}/nowhere`, WORKBENCH_THREAD_ID: "forced-id" }),
  );
});

test("WORKBENCH_THREAD_ID still reads the row for --branch", () => {
  expect(
    "WORKBENCH_THREAD_ID still reads the row for --branch",
    0,
    "t3code/some-title",
    run(TMP, { ...ENV_OK, WORKBENCH_THREAD_ID: TID_A }, ["--branch"]),
  );
});

test("an override naming no row is refused, not guessed", () => {
  expect(
    "an override naming no row is refused, not guessed",
    2,
    "no thread",
    run(TMP, { ...ENV_OK, WORKBENCH_THREAD_ID: "no-such-thread" }, ["--branch"]),
  );
});

// ── A database that answers with an error is not an empty answer ─────────────

// Only exit 4 is "no such row". A query that fails (a schema T3 changed, a
// corrupt file) must refuse: read as "no row", it handed a T3 thread a harness
// session id, and the close then saw none of the thread's satellites.
const T3_BAD = join(TMP, "t3-bad");
mkdirSync(join(T3_BAD, "userdata"), { recursive: true });
sh(process.execPath, [
  "--experimental-sqlite",
  "--disable-warning=ExperimentalWarning",
  "-e",
  `new (require("node:sqlite").DatabaseSync)(process.argv[1]).exec("create table projection_threads (thread_id TEXT)")`,
  join(T3_BAD, "userdata/state.sqlite"),
]);
const ENV_BAD = { HOME: FAKE_HOME, T3CODE_HOME: T3_BAD };

test("a failing query is refused, never read as no row", () => {
  expect("worktree lookup", 2, "cannot query", run(NOT_A_THREAD, { ...ENV_BAD, CONTEXTIUM_SESSION: "harness-1" }));
  expect("satellite lookup", 2, "cannot query", run(SAT, ENV_BAD, ["--branch"]));
  expect("override lookup", 2, "cannot query", run(TMP, { ...ENV_BAD, WORKBENCH_THREAD_ID: TID_A }, ["--branch"]));
});

// ── Usage ───────────────────────────────────────────────────────────────────

// A null branch is an empty column, not a missing one: --branch refuses and
// --worktree still reads the worktree column (the bash `read` collapsed the
// run of tabs, so --branch printed the path and --worktree the timestamp).
test("a null branch leaves the other columns where they are", () => {
  const env = { ...ENV_OK, WORKBENCH_THREAD_ID: "cccccccc-1111-2222-3333-444444444444" };
  expect("--branch refuses", 2, "has no branch recorded", run(NOT_A_THREAD, env, ["--branch"]));
  expect("--worktree reads its own column", 0, "/wt/no-branch", run(NOT_A_THREAD, env, ["--worktree"]));
  expect("--started reads its own column", 0, "2026-09-02T00:00:00.000Z", run(NOT_A_THREAD, env, ["--started"]));
});

test("an unknown flag is refused", () => {
  expect("an unknown flag is refused", 2, "usage:", run(WT_A, ENV_OK, ["--nonsense"]));
});

// ── T3 0.0.46: statev2.sqlite, and a thread that exists only in its v2 tables ──
//
// The v2 file still carries the legacy `projection_threads`, frozen at the cutover.
// A thread started after it is only in `orchestration_v2_projection_threads`, with its
// branch and worktree in payload_json. Reading the legacy table (or the legacy file,
// left beside it here) reported every such thread as "not in a T3 thread".

const T3_V2 = join(TMP, "t3-v2");
const WT_V2 = join(TMP, "wt-v2");
const TID_V2 = "eeeeeeee-1111-2222-3333-444444444444";
mkdirSync(join(T3_V2, "userdata"), { recursive: true });
mkdirSync(WT_V2, { recursive: true });
sh("git", ["-C", WT_V2, "init", "-q"]);
sh(process.execPath, [
  "--disable-warning=ExperimentalWarning",
  "-e",
  `
const { DatabaseSync } = require("node:sqlite");
const [dir, wt, tid] = process.argv.slice(1);
const legacy = new DatabaseSync(dir + "/state.sqlite");
legacy.exec("create table projection_threads (thread_id TEXT, title TEXT, branch TEXT, worktree_path TEXT, created_at TEXT, deleted_at TEXT)");
const v2 = new DatabaseSync(dir + "/statev2.sqlite");
v2.exec("create table projection_threads (thread_id TEXT, title TEXT, branch TEXT, worktree_path TEXT, created_at TEXT, deleted_at TEXT)");
v2.exec("create table orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT)");
const ins = v2.prepare("insert into orchestration_v2_projection_threads values (?, ?, ?, ?, ?)");
ins.run(tid, "V2", "2026-10-03T17:24:19.290Z", null, JSON.stringify({ branch: "t3code/after-cutover", worktreePath: wt }));
ins.run("ffffffff-0000-0000-0000-000000000000", "gone", "2026-10-03T00:00:00.000Z", "2026-10-03T01:00:00.000Z",
  JSON.stringify({ branch: "t3code/gone", worktreePath: dir + "/reused" }));
`,
  join(T3_V2, "userdata"),
  WT_V2,
  TID_V2,
]);
const ENV_V2 = { HOME: FAKE_HOME, T3CODE_HOME: T3_V2 };

test("on statev2.sqlite a post-cutover thread resolves from the v2 table", () => {
  expect("id", 0, TID_V2, run(WT_V2, ENV_V2));
  expect("branch from payload_json", 0, "t3code/after-cutover", run(WT_V2, ENV_V2, ["--branch"]));
  expect("worktree from payload_json", 0, WT_V2, run(WT_V2, ENV_V2, ["--worktree"]));
  expect("started", 0, "2026-10-03T17:24:19.290Z", run(WT_V2, ENV_V2, ["--started"]));
});

test("on statev2.sqlite a deleted v2 thread is still no thread", () => {
  expect(
    "deleted",
    2,
    "no thread",
    run(TMP, { ...ENV_V2, WORKBENCH_THREAD_ID: "ffffffff-0000-0000-0000-000000000000" }, ["--branch"]),
  );
});

// A delegated child runs in its parent's worktree and never closes. With no
// T3CODE_THREAD_ID to say which thread is asking (a harness that does not
// export it), the cwd lookup answers with the one top-level thread there,
// whatever order T3 stored the rows in, so the close's journal, gate, verify
// and land all find the thread that closes.
test("on statev2.sqlite a shared worktree answers its top-level thread, not a delegated child", () => {
  const t3 = join(TMP, "t3-v2-shared");
  const wt = join(TMP, "wt-v2-shared");
  mkdirSync(join(t3, "userdata"), { recursive: true });
  mkdirSync(wt, { recursive: true });
  sh("git", ["-C", wt, "init", "-q"]);
  sh(process.execPath, [
    "--disable-warning=ExperimentalWarning",
    "-e",
    `
const { DatabaseSync } = require("node:sqlite");
const [file, wt] = process.argv.slice(1);
const v2 = new DatabaseSync(file);
v2.exec("create table orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT)");
const ins = v2.prepare("insert into orchestration_v2_projection_threads values (?, ?, '2026-12-12T00:00:00Z', null, ?)");
// Children first, so row order alone would name one of them.
ins.run("11111111-0000-0000-0000-000000000000", "child", JSON.stringify({ worktreePath: wt, branch: "t3code/top", lineage: JSON.stringify({ parentThreadId: "top-level-thread", relationshipToParent: "subagent" }) }));
ins.run("thread:delegated-task:abc", "old child", JSON.stringify({ worktreePath: wt, branch: "t3code/top" }));
ins.run("top-level-thread", "top", JSON.stringify({ worktreePath: wt, branch: "t3code/top", lineage: JSON.stringify({ parentThreadId: null }) }));
`,
    join(t3, "userdata/statev2.sqlite"),
    wt,
  ]);
  const env = { HOME: FAKE_HOME, T3CODE_HOME: t3 };
  expect("--id names the top-level thread", 0, "top-level-thread", run(wt, env, ["--id"]));
  expect("--branch reads its row", 0, "t3code/top", run(wt, env, ["--branch"]));
  expect("review identity still refuses the shared worktree", 2, "ambiguous", run(wt, env, ["--require-unique"]));
  expect(
    "an exported child id still names the child",
    0,
    "11111111-0000-0000-0000-000000000000",
    run(wt, { ...env, T3CODE_THREAD_ID: "11111111-0000-0000-0000-000000000000" }, ["--id"]),
  );
});

// Two top-level threads on one worktree (a probe folder, never a T3 worktree
// of its own) leave the cwd nothing to choose between: with no exported id the
// lookup refuses, so no close script acts as the other thread.
test("on statev2.sqlite two top-level threads on one worktree are refused without an id", () => {
  const t3 = join(TMP, "t3-v2-two-tops");
  const wt = join(TMP, "wt-v2-two-tops");
  mkdirSync(join(t3, "userdata"), { recursive: true });
  mkdirSync(wt, { recursive: true });
  sh("git", ["-C", wt, "init", "-q"]);
  sh(process.execPath, [
    "--disable-warning=ExperimentalWarning",
    "-e",
    `
const { DatabaseSync } = require("node:sqlite");
const [file, wt] = process.argv.slice(1);
const v2 = new DatabaseSync(file);
v2.exec("create table orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT)");
const ins = v2.prepare("insert into orchestration_v2_projection_threads values (?, ?, '2026-12-12T00:00:00Z', null, ?)");
ins.run("thread-a", "A", JSON.stringify({ worktreePath: wt, branch: "t3code/a" }));
ins.run("thread-b", "B", JSON.stringify({ worktreePath: wt, branch: "t3code/b", lineage: JSON.stringify({ parentThreadId: null }) }));
ins.run("child-of-a", "child", JSON.stringify({ worktreePath: wt, branch: "t3code/a", lineage: JSON.stringify({ parentThreadId: "thread-a" }) }));
`,
    join(t3, "userdata/statev2.sqlite"),
    wt,
  ]);
  const env = { HOME: FAKE_HOME, T3CODE_HOME: t3 };
  for (const args of [["--id"], ["--branch"], ["--worktree"]])
    expect(`${args[0]} refuses to pick between them`, 2, "ambiguous", run(wt, env, args));
  expect("an exported id answers", 0, "thread-b", run(wt, { ...env, T3CODE_THREAD_ID: "thread-b" }, ["--id"]));
  expect("an explicit id answers", 0, "thread-a", run(wt, { ...env, WORKBENCH_THREAD_ID: "thread-a" }, ["--id"]));
});

// ── A row handed to a fresh thread on the same worktree ──

test("from an adopted satellite, the successor is unique too: its primary worktree's retired threads do not count", async () => {
  const { newNote, writeNote } = await import("../../implement/scripts/handoff-note.ts");
  const t3 = join(TMP, "t3-handoff-sat");
  mkdirSync(join(t3, "userdata"), { recursive: true });
  const wt = join(TMP, "wt-handoff-sat");
  const sat = join(TMP, "sat-handoff");
  for (const d of [wt, sat]) {
    mkdirSync(d, { recursive: true });
    sh("git", ["-C", d, "init", "-q"]);
  }
  sh(process.execPath, [
    "--disable-warning=ExperimentalWarning",
    "-e",
    `
const { DatabaseSync } = require("node:sqlite");
const [dbPath, wt] = process.argv.slice(1);
const db = new DatabaseSync(dbPath);
db.exec("create table projection_threads (thread_id TEXT, title TEXT, branch TEXT, worktree_path TEXT, created_at TEXT, deleted_at TEXT)");
const ins = db.prepare("insert into projection_threads values (?, ?, ?, ?, ?, ?)");
ins.run("S1", "row", "t3/row", wt, "2026-12-11T01:00:00Z", null);
ins.run("S2", "row", "t3/row", wt, "2026-12-11T02:00:00Z", null);
db.close();
`,
    join(t3, "userdata/state.sqlite"),
    wt,
  ]);
  const home = join(TMP, "home-handoff-sat");
  mkdirSync(join(home, ".cache/workbench/threads/S2"), { recursive: true });
  writeFileSync(join(home, ".cache/workbench/threads/S2/worktrees"), `${sat}\t/shared/x\tt3/S1\n`);
  const note = newNote({ project: "projects/ai/x", row: "R2", worktree: wt, branch: "t3/row", owner: "S2", now: "t" });
  note.lineage = ["S1"];
  writeNote(wt, note);
  expect("satellite, unique", 0, "S2", run(sat, { HOME: home, T3CODE_HOME: t3 }, ["--id", "--require-unique"]));
  // Another live thread T3 recorded through a symlink to that primary worktree is on it too.
  const { symlinkSync } = await import("node:fs");
  const alias = join(TMP, "wt-handoff-sat-link");
  symlinkSync(wt, alias);
  sh(process.execPath, [
    "--disable-warning=ExperimentalWarning",
    "-e",
    `
const { DatabaseSync } = require("node:sqlite");
const [dbPath, alias] = process.argv.slice(1);
new DatabaseSync(dbPath).prepare("insert into projection_threads values (?, ?, ?, ?, ?, ?)").run("S3", "other", "t3/other", alias, "2026-12-11T03:00:00Z", null);
`,
    join(t3, "userdata/state.sqlite"),
    alias,
  ]);
  expect(
    "satellite, its primary shared through a symlink",
    2,
    "belongs to 2 threads",
    run(sat, { HOME: home, T3CODE_HOME: t3 }, ["--id", "--require-unique"]),
  );
});

test("on statev2.sqlite a retired or settled predecessor leaves its successor the answer; any other live top-level thread refuses", () => {
  const t3 = join(TMP, "t3-v2-handoff");
  const wt = join(TMP, "wt-v2-handoff");
  mkdirSync(join(t3, "userdata"), { recursive: true });
  mkdirSync(wt, { recursive: true });
  sh("git", ["-C", wt, "init", "-q"]);
  const seed = (rows: Array<[string, string, Record<string, unknown>]>) =>
    sh(process.execPath, [
      "--disable-warning=ExperimentalWarning",
      "-e",
      `
const { DatabaseSync } = require("node:sqlite");
const [file, wt, json] = process.argv.slice(1);
const v2 = new DatabaseSync(file);
v2.exec("drop table if exists orchestration_v2_projection_threads");
v2.exec("create table orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT)");
const ins = v2.prepare("insert into orchestration_v2_projection_threads values (?, ?, '2026-12-12T00:00:00Z', null, ?)");
for (const [id, title, extra] of JSON.parse(json)) ins.run(id, title, JSON.stringify({ worktreePath: wt, branch: "t3code/row", lineage: JSON.stringify({ parentThreadId: null }), ...extra }));
`,
      join(t3, "userdata/statev2.sqlite"),
      wt,
      JSON.stringify(rows),
    ]);
  const env = { HOME: FAKE_HOME, T3CODE_HOME: t3 };
  // The predecessor first, so row order alone would name it.
  seed([
    ["pred", "demo R2 — x", { settledAt: "2026-12-12T01:00:00Z" }],
    ["succ", "demo R2 — x", {}],
  ]);
  expect("a settled predecessor", 0, "succ", run(wt, env, ["--id"]));
  seed([
    ["pred", "\u21aa retired: demo R2 — x", {}],
    ["succ", "demo R2 — x", {}],
  ]);
  expect("a retired-titled predecessor still running", 0, "succ", run(wt, env, ["--id"]));
  seed([
    ["pred", "demo R2 — x", { settledOverride: "settled" }],
    ["succ", "demo R2 — x", {}],
  ]);
  expect("settled by hand", 0, "succ", run(wt, env, ["--id"]));
  // Reopened by hand: T3 keeps the time it settled and the override wins.
  seed([
    ["pred", "demo R2 — x", { settledAt: "2026-12-12T01:00:00Z", settledOverride: "active" }],
    ["succ", "demo R2 — x", {}],
  ]);
  for (const args of [["--id"], ["--require-unique"]])
    expect(`a reopened thread is live (${args[0]})`, 2, "ambiguous", run(wt, env, args));
  seed([
    ["pred", "demo R2 — x", {}],
    ["succ", "demo R2 — x", {}],
  ]);
  expect("an unmarked, open predecessor is ambiguous", 2, "ambiguous", run(wt, env, ["--id"]));
  seed([
    ["pred", "\u21aa retired: demo R2 — x", { settledAt: "2026-12-12T01:00:00Z" }],
    ["succ", "demo R2 — x", {}],
    ["unrelated", "other R9 — y", {}],
  ]);
  expect("an unrelated live top-level thread is ambiguous", 2, "ambiguous", run(wt, env, ["--id"]));
});

test("on statev2.sqlite a live thread recorded through a symlink to the checkout counts, and review identity reads T3's retirement without the note", async () => {
  const { symlinkSync } = await import("node:fs");
  const t3 = join(TMP, "t3-v2-alias");
  const wt = join(TMP, "wt-v2-alias");
  const alias = join(TMP, "wt-v2-alias-link");
  mkdirSync(join(t3, "userdata"), { recursive: true });
  mkdirSync(wt, { recursive: true });
  sh("git", ["-C", wt, "init", "-q"]);
  symlinkSync(wt, alias);
  const seed = (rows: Array<[string, string, string, Record<string, unknown>]>) =>
    sh(process.execPath, [
      "--disable-warning=ExperimentalWarning",
      "-e",
      `
const { DatabaseSync } = require("node:sqlite");
const [file, json] = process.argv.slice(1);
const v2 = new DatabaseSync(file);
v2.exec("drop table if exists orchestration_v2_projection_threads");
v2.exec("create table orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT)");
const ins = v2.prepare("insert into orchestration_v2_projection_threads values (?, ?, '2026-12-12T00:00:00Z', null, ?)");
for (const [id, title, path, extra] of JSON.parse(json)) ins.run(id, title, JSON.stringify({ worktreePath: path, branch: "t3code/row", lineage: JSON.stringify({ parentThreadId: null }), ...extra }));
`,
      join(t3, "userdata/statev2.sqlite"),
      JSON.stringify(rows),
    ]);
  const env = { HOME: FAKE_HOME, T3CODE_HOME: t3 };
  seed([
    ["pred", "↪ retired: demo R2 — x", wt, {}],
    ["succ", "demo R2 — x", wt, {}],
    ["unrelated", "other R9 — y", alias, {}],
  ]);
  expect("an unrelated live thread under a symlink is ambiguous", 2, "ambiguous", run(wt, env, ["--id"]));
  seed([
    ["pred", "↪ retired: demo R2 — x", wt, {}],
    ["succ", "demo R2 — x", wt, {}],
  ]);
  // An unreadable checkpoint does not matter: T3 records the retirement.
  const gitDir = join(wt, ".git");
  writeFileSync(join(gitDir, "workbench-handoff.json"), "{not json");
  expect("review identity with an unreadable note", 0, "succ", run(wt, env, ["--id", "--require-unique"]));
  // An archived thread is not live, wherever T3 recorded it.
  seed([
    ["only", "demo R2 — x", wt, {}],
    ["old", "older R1 — z", alias, { archivedAt: "2026-12-12T01:00:00Z" }],
  ]);
  expect("an archived thread under a symlink does not count", 0, "only", run(wt, env, ["--id"]));
});

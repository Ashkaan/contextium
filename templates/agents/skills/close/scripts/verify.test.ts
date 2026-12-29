// verify.test.ts — which apps get verified, and what each outcome prints.
//
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/verify.test.ts
//
// The runner is stubbed. `VERIFY_RUNNER` points at a program that does what
// `npm run` does — look the name up in ./package.json's scripts and execute it —
// so the fixtures exercise the real "did this half pass" path without needing
// npm, a node_modules tree, or the toolchain wrapper.
//
// Every fixture is built in a temporary folder by the test itself. The cases
// run in order and share one fixture, as the shell suite did: each builds on
// the tree the one before it left.
//
// HERMETIC. Every child runs with a scratch HOME, a T3CODE_HOME that does not
// exist, no harness session id, and its cwd in the scratch folder (no git
// repo): thread.ts would otherwise resolve the session this suite happens to
// run in, and verify would register and check the worktree the suite was
// started from.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CHILD_LIMIT_MS } from "../../../packages/test-limits/test-limits.ts";

// The user's review override (CLOSE_REVIEW_OVERRIDDEN_BY) is never inherited by
// these runs: a close run with it would otherwise pass every refusal they test.
delete process.env.CLOSE_REVIEW_OVERRIDDEN_BY;
// Nor the UPSTREAM_<REPO>_DIR a close's own verify sets for its worktrees
// before it runs this suite: they would reach every fixture run and its
// printed rerun lines.
for (const k of Object.keys(process.env)) if (/^UPSTREAM_\w+_DIR$/.test(k)) delete process.env[k];

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "verify.ts");
const TMP = mkdtempSync(join(tmpdir(), "verify-test-"));
after(() => {
  spawnSync("chmod", ["-R", "u+rwx", TMP]);
  rmSync(TMP, { recursive: true, force: true });
});

const is = (name: string, got: string, want: string): void => assert.equal(got, want, name);
const has = (name: string, got: string, needle: string): void =>
  assert.ok(got.includes(needle), `${name}: '${got}' lacks '${needle}'`);
const hasnt = (name: string, got: string, needle: string): void =>
  assert.ok(!got.includes(needle), `${name}: '${got}' should not mention '${needle}'`);
const ok = (name: string, cond: boolean): void => assert.ok(cond, name);

function git(...args: string[]): void {
  const r = spawnSync("git", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const FAKE_HOME = join(TMP, "home");
const TID = "eeeeeeee-1111-2222-3333-666666666666";
const LEDGER_DIR = join(FAKE_HOME, ".cache/workbench/threads", TID);
mkdirSync(LEDGER_DIR, { recursive: true });
const LEDGER = join(LEDGER_DIR, "worktrees");

// VERIFY_RUNNER is a command verify.ts splits into words, so the runner lives
// where no space can be: a temp folder named with one split it into two words.
const RUNNER_DIR = mkdtempSync("/tmp/verify-runner-");
after(() => rmSync(RUNNER_DIR, { recursive: true, force: true }));
const RUNNER = join(RUNNER_DIR, "fake-npm.ts");
writeFileSync(
  RUNNER,
  `// Stands in for \`npm run <name>\`: look the script up where npm looks, run it
// where npm runs it, exit with what it exits with.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
const name = process.argv[2] ?? "";
const parsed: { scripts?: Record<string, string> } = JSON.parse(readFileSync("package.json", "utf8"));
const cmd = (parsed.scripts ?? {})[name] ?? "";
if (!cmd) {
  process.stderr.write(\`missing script: \${name}\\n\`);
  process.exit(1);
}
const rest = process.argv.slice(3);
if (rest[0] === "--") rest.shift();
process.exit(spawnSync("sh", ["-c", \`\${cmd} "$@"\`, "sh", ...rest], { stdio: "inherit" }).status ?? 1);
`,
);
const RUNNER_CMD = `${process.execPath} --experimental-strip-types ${RUNNER}`;

type Env = Record<string, string>;
const E: Env = { HOME: FAKE_HOME, WORKBENCH_THREAD_ID: TID, VERIFY_RUNNER: RUNNER_CMD };

// The environment every child starts from: this process's, less anything that
// names the session or harness running the suite.
const BASE: NodeJS.ProcessEnv = { ...process.env, T3CODE_HOME: join(TMP, "no-t3") };
for (const k of [
  "WORKBENCH_THREAD_ID",
  "CLAUDE_PROJECT_DIR",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_SESSION_ID",
  "CONTEXTIUM_SESSION",
  "CONTEXTIUM_HARNESS",
  "VERIFY_SKILLS_TIMEOUT",
  "VERIFY_IMPORTER_CAP",
  "NODE_OPTIONS",
]) {
  delete BASE[k];
}

type Run = { OUT: string; RC: number };

// Every change to reviewed code needs an independent review receipt to close
//, and most cases here test which suites verify
// runs, not review. So before each run, every worktree in the thread's ledger
// gets an approved receipt of its content as it is now, made the way
// validate.ts makes one — audit-dedupe.ts begin, a framed result standing in
// for the vendor, finish — never the waiver. The review case opts out.
const AUDIT_TS = join(dirname(SCRIPT), "../../implement-audit/scripts/audit-dedupe.ts");
function approveLedger(env: Env): void {
  const home = env.HOME ?? "";
  const tid = env.WORKBENCH_THREAD_ID ?? "";
  const ledger = join(home, ".cache/workbench/threads", tid, "worktrees");
  if (!home || !tid || !existsSync(ledger)) return;
  const wts = readFileSync(ledger, "utf8")
    .split("\n")
    .map((l) => l.split("\t")[0] ?? "")
    .filter((wt) => wt !== "" && existsSync(join(wt, ".git")));
  if (wts.length === 0) return;
  const audit = (...args: string[]) =>
    spawnSync(process.execPath, ["--experimental-strip-types", AUDIT_TS, ...args], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, CODE_REVIEW_LOOP_ID: tid, CODE_REVIEW_ROUND_STATE_DIR: join(home, "rounds") },
    });
  if (audit("check", "--owner", tid, ...wts).status === 0) return;
  const gitOut = (wt: string, ...a: string[]): string =>
    (spawnSync("git", ["-C", wt, ...a], { encoding: "utf8" }).stdout ?? "").trim();
  for (const wt of wts) {
    const idx = join(TMP, `approve-index-${Math.random().toString(16).slice(2)}`);
    const ienv = { ...process.env, GIT_INDEX_FILE: idx };
    spawnSync("git", ["-C", wt, "read-tree", "HEAD"], { env: ienv });
    spawnSync("git", ["-C", wt, "add", "-A"], { env: ienv });
    const tree = (spawnSync("git", ["-C", wt, "write-tree"], { env: ienv, encoding: "utf8" }).stdout ?? "").trim();
    rmSync(idx, { force: true });
    const trunk = ["origin/HEAD", "origin/main"].find((r) => gitOut(wt, "rev-parse", "--verify", "-q", r) !== "");
    const base = (trunk && gitOut(wt, "merge-base", trunk, "HEAD")) || "HEAD";
    const b = audit(
      "begin",
      "--repo",
      wt,
      "--tree",
      tree,
      "--mode",
      "range",
      "--bucket",
      "build",
      "--base",
      base,
      "--scope",
      ".",
    );
    if (!(b.stdout ?? "").includes("RECEIPT=review")) continue;
    const res = join(TMP, "approve-result.json");
    writeFileSync(res, JSON.stringify({ vendor: "grok/grok-4", findings: [], coverage: [] }));
    const fin = audit("finish", "--repo", wt, "--rc", "0", "--result", res);
    if (!(fin.stdout ?? "").includes("APPROVED=1")) throw new Error(`approve ${wt}: ${fin.stdout}${fin.stderr}`);
  }
}

/** `$(env … verify 2>&1)`: stdout and stderr together, trailing newlines stripped. */
function runWith(env: Env, cwd: string = TMP, opt: { receipt?: boolean } = {}): Run {
  if (opt.receipt !== false) approveLedger(env);
  const e: NodeJS.ProcessEnv = { ...BASE, ...env };
  const r = spawnSync(process.execPath, ["--no-warnings", "--experimental-strip-types", SCRIPT], {
    encoding: "utf8",
    env: e,
    cwd,
    timeout: CHILD_LIMIT_MS,
  });
  return { OUT: `${r.stdout ?? ""}${r.stderr ?? ""}`.replace(/\n+$/, ""), RC: r.status ?? -1 };
}
const run = (extra: Env = {}): Run => runWith({ ...E, ...extra });

const row = (...cols: string[]): string => `${cols.join("\t")}\n`;

// ── A workbench-shaped worktree with a bare origin ─────────────────────────

const BARE = join(TMP, "origin.git");
const WT = join(TMP, "wt");
git("init", "-q", "--bare", "-b", "main", BARE);
git("init", "-q", "-b", "main", WT);
git("-C", WT, "config", "user.email", "t@example.com");
git("-C", WT, "config", "user.name", "tester");

// app <domain/name> <check-script-or-> <test-script-or->
function app(name: string, check: string, testScript: string): void {
  const dir = join(WT, "apps", name);
  mkdirSync(join(dir, "src"), { recursive: true });
  let scripts = "";
  if (check !== "-") scripts = `"check": "${check}"`;
  if (testScript !== "-") scripts = `${scripts}${scripts ? ", " : ""}"test": "${testScript}"`;
  writeFileSync(join(dir, "package.json"), `{ "name": "${basename(name)}", "scripts": { ${scripts} } }\n`);
  writeFileSync(join(dir, "src/index.ts"), "// code\n");
}

app("health/green", "true", "true");
app("health/red-test", "true", "exit 1");
app("health/red-check", "exit 1", "true");
app("tools/bare", "-", "-");
app("tools/test-only", "-", "true");
app("health/untouched", "true", "true");
// An app whose only changes below are under names git C-quotes without -z.
app("health/quoted", "true", "true");
writeFileSync(join(WT, "apps/health/quoted/src/café.ts"), "// code\n");

// `integrations/` and `packages/` hold shared code the importer pass reads, and
// `.agents/skills/` is here so this worktree answers the prove-check that finds
// the WORKBENCH row for the skills pass below. Empty directories are invisible
// to git, so each carries a file.
for (const d of ["integrations", "packages", ".agents/skills"]) mkdirSync(join(WT, d), { recursive: true });
writeFileSync(join(WT, "integrations/.keep"), "// shared\n");
writeFileSync(join(WT, "packages/.keep"), "// shared\n");
writeFileSync(join(WT, ".agents/skills/.keep"), "# skills\n");

git("-C", WT, "add", "apps", "integrations", "packages", ".agents");
git("-C", WT, "commit", "-q", "-m", "seed");
git("-C", WT, "remote", "add", "origin", BARE);
git("-C", WT, "push", "-q", "-u", "origin", "main");

// A product-repo-shaped worktree: no apps/ at all. The records live in the
// workbench itself, so a row without apps/ can only be a product repo's.
const PRODWT = join(TMP, "prodwt");
mkdirSync(join(PRODWT, "src"), { recursive: true });
git("init", "-q", "-b", "main", PRODWT);
git("-C", PRODWT, "config", "user.email", "t@example.com");
git("-C", PRODWT, "config", "user.name", "tester");
writeFileSync(join(PRODWT, "src/seed.ts"), "x\n");
git("-C", PRODWT, "add", "src");
git("-C", PRODWT, "commit", "-q", "-m", "seed");

writeFileSync(
  LEDGER,
  row(WT, join(TMP, "shared"), `t3/${TID}`) +
    row(PRODWT, join(TMP, "prodshared"), `t3/${TID}`) +
    row(join(TMP, "deleted-worktree"), join(TMP, "x"), `t3/${TID}`),
);

// The shell suite's `$OUT` and `$RC` carried from one block to the next.
let OUT = "";
let RC = 0;
const go = (extra: Env = {}): void => {
  ({ OUT, RC } = run(extra));
};

test("nothing changed yet: every app is at origin/main", () => {
  go();
  is("a thread that changed nothing exits 0", String(RC), "0");
  has("and says there was nothing to verify", OUT, "no app files changed");
});

test("an uncommitted edit brings exactly one app into scope", () => {
  appendFileSync(join(WT, "apps/health/green/src/index.ts"), "// edited\n");
  go();
  is("a green app exits 0", String(RC), "0");
  has("and is reported ok", OUT, "ok health/green");
  hasnt("an app nobody touched is not verified", OUT, "health/untouched");
  hasnt("a worktree with no apps/ contributes nothing", OUT, "prodwt");
});

test("an untracked file counts as a change", () => {
  writeFileSync(join(WT, "apps/tools/test-only/src/new.ts"), "// new\n");
  go();
  has("an untracked file brings its app into scope", OUT, "tools/test-only");
  has("an app missing one half is unverified, not failed", OUT, "unverified tools/test-only — no check script");
  is("…and that does not fail the close", String(RC), "0");
});

// A name git C-quotes without -z ("apps/health/quoted/src/tab\there.ts", with
// the quotes) split to a first field of `"apps`, so its app was never
// verified. Each read is asked on its own: an untracked file, then an
// uncommitted edit of a tracked one.
test("a file named with a tab or an accent still brings its app into scope", () => {
  const tabbed = join(WT, "apps/health/quoted/src/tab\there.ts");
  writeFileSync(tabbed, "// new\n");
  go();
  has("an untracked tab-named file brings its app into scope", OUT, "ok health/quoted");
  rmSync(tabbed);
  appendFileSync(join(WT, "apps/health/quoted/src/café.ts"), "// edited\n");
  go();
  has("an edit to café.ts brings its app into scope", OUT, "ok health/quoted");
  git("-C", WT, "checkout", "-q", "--", "apps/health/quoted/src/café.ts");
});

test("a committed change counts too, via origin/main...HEAD", () => {
  appendFileSync(join(WT, "apps/tools/bare/src/index.ts"), "// committed\n");
  git("-C", WT, "add", "apps/tools/bare/src/index.ts");
  git("-C", WT, "commit", "-q", "-m", "an app with neither script");
  go();
  has("a committed change is in scope", OUT, "tools/bare");
  has("an app with neither script names both", OUT, "unverified tools/bare — no check or test script");
  is("…and still does not fail the close", String(RC), "0");
});

// A workbench may keep its apps flat — `apps/<name>/` with no domain folder. The
// app is the nearest folder under apps/ that holds a package.json, whichever
// depth that is, and its label is that path without `apps/`.
test("an app directly under apps/ (a flat layout) is its own unit", () => {
  mkdirSync(join(WT, "apps/flatapp/src/deep"), { recursive: true });
  writeFileSync(join(WT, "apps/flatapp/package.json"), '{ "name": "flatapp", "scripts": { "check": "true", "test": "true" } }\n');
  writeFileSync(join(WT, "apps/flatapp/src/deep/index.ts"), "// flat\n");
  go();
  has("a flat apps/<name>/ app is found by its package.json", OUT, "ok flatapp");
  hasnt("and a folder inside it is not an app of its own", OUT, "flatapp/src");
  rmSync(join(WT, "apps/flatapp"), { recursive: true, force: true });
});

// land.ts merges the trunk in the worktree and, on a conflict, stops with the
// merge uncommitted; its re-run verifies before committing it. `git diff HEAD`
// then lists every file the trunk brought in, so the close would demand checks
// and a review for other threads' landed work.
test("an uncommitted trunk merge brings in only this thread's changes", () => {
  const other = join(TMP, "other-clone");
  git("clone", "-q", BARE, other);
  git("-C", other, "config", "user.email", "t@example.com");
  git("-C", other, "config", "user.name", "tester");
  appendFileSync(join(other, "apps/health/untouched/src/index.ts"), "// another thread's work\n");
  git("-C", other, "commit", "-q", "-am", "another thread lands");
  git("-C", other, "push", "-q", "origin", "main");
  git("-C", WT, "fetch", "-q", "origin", "main");
  git("-C", WT, "merge", "-q", "--no-commit", "--no-ff", "origin/main");
  try {
    go();
    hasnt("the trunk's own change is not this thread's to verify", OUT, "health/untouched");
    has("this thread's committed change is still in scope", OUT, "tools/bare");
  } finally {
    git("-C", WT, "merge", "--abort");
  }
});

test("a red half halts, names the half, and hands back the exact command", () => {
  appendFileSync(join(WT, "apps/health/red-test/src/index.ts"), "// edited\n");
  go();
  is("a red test exits 1", String(RC), "1");
  has("naming the app and the half", OUT, "FAIL health/red-test test");
  has("with the rerun command", OUT, `rerun: cd ${WT}/apps/health/red-test && ${RUNNER_CMD} test`);
  hasnt("a failing app is not also reported ok", OUT, "ok health/red-test");
  has("the green app is still reported", OUT, "ok health/green");

  appendFileSync(join(WT, "apps/health/red-check/src/index.ts"), "// edited\n");
  go();
  has("a red check is caught too", OUT, "FAIL health/red-check check");
  is("and still exits 1", String(RC), "1");
});

test("the log is where the line says it is", () => {
  const LOGFILE = join(LEDGER_DIR, "verify/health-red-test-test.log");
  ok(`no log at ${LOGFILE}`, existsSync(LOGFILE));
  has("and the line points at it", OUT, `log: ${LOGFILE}`);
});

test("a ledger worktree that no longer exists is skipped, not fatal", () => {
  hasnt("a removed worktree does not crash the verify", OUT, "deleted-worktree");
});

test("no ledger at all", () => {
  const r = runWith({ HOME: join(TMP, "empty-home"), WORKBENCH_THREAD_ID: TID, VERIFY_RUNNER: RUNNER_CMD });
  is("a thread with no ledger exits 0", String(r.RC), "0");
  has("saying it owns no worktrees", r.OUT, "owns no worktrees");
});

test("no thread", () => {
  const env: NodeJS.ProcessEnv = { ...BASE, HOME: FAKE_HOME, T3CODE_HOME: join(TMP, "nowhere") };
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT], { encoding: "utf8", env, cwd: TMP });
  const OUT3 = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  is("no thread exits 2", String(r.status), "2");
  has("and says so rather than verifying nothing silently", OUT3, "not in a thread");
});

// Node 22.x prints a type-stripping ExperimentalWarning on stderr in every
// child, thread.ts included. Merged into the thread id it named a thread with no
// ledger, and verify said "nothing to verify" and exited 0. The preload writes
// that warning in every Node this run starts, as such a Node does.
test("a Node warning on thread.ts's stderr is not part of the thread id", () => {
  const preload = join(TMP, "strip-warns.mjs");
  writeFileSync(
    preload,
    'process.stderr.write("(node:111) ExperimentalWarning: Type Stripping is an experimental feature and might change at any time\\n");\n',
  );
  const spawnIt = (extra: Env) =>
    spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT], {
      encoding: "utf8",
      env: { ...BASE, ...E, ...extra },
      cwd: TMP,
      timeout: CHILD_LIMIT_MS,
    });
  const plain = spawnIt({});
  const warned = spawnIt({ NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` });
  is("the same verdict", String(warned.status), String(plain.status));
  is("the same result lines", warned.stdout, plain.stdout);
});

// Change discovery that FAILED is not discovery that found nothing: a failed
// `git diff HEAD` or `git ls-files` dropped every uncommitted app from scope,
// and the close passed without running their checks.
test("a git read that fails halts rather than shrinking the verify set", () => {
  const bin = join(TMP, "failgit-bin");
  mkdirSync(bin, { recursive: true });
  const realGit = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  for (const [name, match] of [
    ["diff", '*" diff -z HEAD --name-only "*'],
    ["ls-files", '*" ls-files -z --others "*'],
  ] as const) {
    writeFileSync(
      join(bin, "git"),
      `#!/usr/bin/env bash\ncase " $* " in ${match}) echo "fatal: index file corrupt" >&2; exit 128 ;; esac\nexec "${realGit}" "$@"\n`,
      { mode: 0o755 },
    );
    const r = run({ PATH: `${bin}:${process.env.PATH ?? ""}` });
    ok(`a failed ${name} exits non-zero (got ${r.RC}): ${r.OUT}`, r.RC !== 0);
    has(`a failed ${name} is named`, r.OUT, `FAIL verify — could not list the changed files in ${WT}`);
    has("…with git's own reason", r.OUT, "index file corrupt");
  }
});

// Registering the thread's own worktree is what gives a session that never
// asked the resolver a ledger at all. A registration that failed, with no
// ledger behind it, read as "nothing to verify" and exited 0.
// The session's own worktree is what thread.ts records in `<thread>/own` for a
// session outside T3 — the harness-neutral path, and one that needs no
// node:sqlite (flagged on Node 22.6) to stage. Pointed at a folder that is not a
// repo, write-root refuses it.
test("a failed registration of the thread's worktree is a failure", () => {
  const home = join(TMP, "reg-home");
  const notRepo = join(TMP, "reg-not-a-repo");
  mkdirSync(join(home, ".cache/workbench/threads", TID), { recursive: true });
  mkdirSync(notRepo, { recursive: true });
  writeFileSync(join(home, ".cache/workbench/threads", TID, "own"), `${notRepo}\n`);
  const r = runWith({ HOME: home, WORKBENCH_THREAD_ID: TID, VERIFY_RUNNER: RUNNER_CMD });
  is("a failed registration exits 1", String(r.RC), "1");
  has("naming the worktree it could not register", r.OUT, `FAIL verify — could not register ${notRepo}`);
  has("…with write-root's reason", r.OUT, "not a git repo");
  hasnt("and never says there was nothing to verify", r.OUT, "nothing to verify");
});

test("a manifest that cannot be parsed is a failure, not 'unverified'", () => {
  writeFileSync(join(WT, "apps/health/green/package.json"), '{ "name": "green", "scripts": { "check": "true", }\n');
  go();
  is("an unparseable package.json fails the close", String(RC), "1");
  has("naming the manifest", OUT, "could not be parsed");
  hasnt("and does not pass it off as merely unverified", OUT, "unverified health/green");
});

// ── A session confined to shared code verifies the apps that import it ─────
//
// The importer hole: a fix in `integrations/` with two consuming apps would run
// no check at all and report "no app files changed". The importer pass is reached
// ONLY when no app's own files moved, so every assertion above still holds.

const CLEAN = join(TMP, "clean");
const CLEDGER = LEDGER;
const commitPush = (dir: string, msg: string): void => {
  git("-C", dir, "add", "-A");
  git("-C", dir, "commit", "-q", "-m", msg);
  git("-C", dir, "push", "-q", "origin", "main");
};

test("a session confined to shared code verifies the apps that import it", () => {
  git("clone", "-q", BARE, CLEAN);
  git("-C", CLEAN, "config", "user.email", "t@example.com");
  git("-C", CLEAN, "config", "user.name", "tester");
  // Repair the manifest the previous block broke — this fixture is about scope.
  writeFileSync(
    join(CLEAN, "apps/health/green/package.json"),
    '{ "name": "green", "scripts": { "check": "true", "test": "true" } }\n',
  );
  // Two importers of one shared file, one non-importer.
  mkdirSync(join(CLEAN, "integrations/ticketing"), { recursive: true });
  writeFileSync(join(CLEAN, "integrations/ticketing/ticketing.ts"), "export const x = 1;\n");
  const imp = 'import { x } from "../../../../integrations/ticketing/ticketing.ts";\n';
  writeFileSync(join(CLEAN, "apps/health/green/src/uses.ts"), imp);
  writeFileSync(join(CLEAN, "apps/tools/test-only/src/uses.ts"), imp);
  commitPush(CLEAN, "wiring");

  copyFileSync(CLEDGER, join(TMP, "ledger.bak"));
  writeFileSync(CLEDGER, row(CLEAN, join(TMP, "cshared"), `t3/${TID}`));

  // Now change ONLY the shared file.
  appendFileSync(join(CLEAN, "integrations/ticketing/ticketing.ts"), "export const y = 2;\n");

  go();
  is("a shared-only change exits 0 when its importers are green", String(RC), "0");
  has("it says why it widened the scope", OUT, "no app files changed — verifying");
  has("the first importer is verified", OUT, "ok health/green");
  // This fixture app declares no `check`, so being pulled into scope correctly
  // reports the app's own gap rather than a pass.
  has("the second importer is pulled in too", OUT, "unverified tools/test-only — no check script");
  hasnt("an app that imports nothing is left alone", OUT, "health/untouched");
  hasnt("and it no longer claims there was nothing to verify", OUT, "no app files changed in this thread");
});

test("a red importer fails the close", () => {
  writeFileSync(
    join(CLEAN, "apps/health/green/package.json"),
    '{ "name": "green", "scripts": { "check": "exit 1", "test": "true" } }\n',
  );
  commitPush(CLEAN, "red");
  appendFileSync(join(CLEAN, "integrations/ticketing/ticketing.ts"), "export const z = 3;\n");
  go();
  is("a broken importer fails the close", String(RC), "1");
  has("naming the app and half", OUT, "FAIL health/green check");
  writeFileSync(
    join(CLEAN, "apps/health/green/package.json"),
    '{ "name": "green", "scripts": { "check": "true", "test": "true" } }\n',
  );
  commitPush(CLEAN, "fixed");
});

test("past the cap the importers are named, not run", () => {
  appendFileSync(join(CLEAN, "integrations/ticketing/ticketing.ts"), "export const w = 4;\n");
  go({ VERIFY_IMPORTER_CAP: "1" });
  is("past the cap the close still exits 0", String(RC), "0");
  has("the apps are named rather than run", OUT, "past the cap");
  hasnt("and none of them is reported ok", OUT, "ok health/green");
});

// An app importing a package's index.ts, which re-exports the changed p.ts,
// was never verified: the importer pass matched only the changed file's own
// path (Contextium v9.2.0 review). The importers are followed through shared
// code, and an integration importing the package is verified as its unit.
test("a shared-only change verifies importers through a barrel, and an importing integration", () => {
  mkdirSync(join(CLEAN, "packages/p"), { recursive: true });
  writeFileSync(join(CLEAN, "packages/p/p.ts"), "export const p = (a: number): number => a;\n");
  writeFileSync(join(CLEAN, "packages/p/index.ts"), 'export * from "./p.ts";\n');
  writeFileSync(
    join(CLEAN, "apps/health/green/src/barrel.ts"),
    'import { p } from "../../../../packages/p/index.ts";\n',
  );
  mkdirSync(join(CLEAN, "integrations/q"), { recursive: true });
  writeFileSync(join(CLEAN, "integrations/q/q.ts"), 'import { p } from "../../packages/p/p.ts";\np(1);\n');
  writeFileSync(
    join(CLEAN, "integrations/q/package.json"),
    '{ "name": "q", "scripts": { "check": "true", "test": "true" } }\n',
  );
  commitPush(CLEAN, "a package, its barrel, an app and an integration reading it");
  writeFileSync(join(CLEAN, "packages/p/p.ts"), "export const p = (a: number, b: number): number => a + b;\n");
  go();
  is("the barrel's importer passes", String(RC), "0");
  has("the app importing the barrel is verified", OUT, "ok health/green");
  has("the integration importing the package is verified", OUT, "ok integrations/q");
  hasnt("an app that imports nothing is left alone", OUT, "health/untouched");
  commitPush(CLEAN, "the package change");
});

// The Contextium v9.2.1 review: the importer walk read no .astro, .vue or
// .svelte file and skipped every dot folder, so an app whose only import of a
// changed package was in one of those ran no check.
test("an app importing a changed package from an .astro, .vue, .svelte or .storybook file is verified", () => {
  const apps: Record<string, [string, string]> = {
    astro: ["src/pages/index.astro", '---\nimport { p } from "../../../../../packages/p/p.ts";\n---\n<p>{p(1)}</p>\n'],
    vue: ["src/App.vue", '<script setup lang="ts">\nimport { p } from "../../../../packages/p/p";\n</script>\n'],
    svelte: ["src/App.svelte", '<script>\n  import { p } from "../../../../packages/p/p.js";\n</script>\n'],
    story: [".storybook/main.ts", 'import { p } from "../../../../packages/p/p.ts";\n'],
  };
  for (const [name, [file, text]] of Object.entries(apps)) {
    mkdirSync(dirname(join(CLEAN, "apps/web", name, file)), { recursive: true });
    writeFileSync(join(CLEAN, "apps/web", name, file), text);
    writeFileSync(
      join(CLEAN, "apps/web", name, "package.json"),
      `{ "name": "${name}", "scripts": { "check": "true", "test": "true" } }\n`,
    );
  }
  commitPush(CLEAN, "apps reading the package from component and dot-folder files");
  writeFileSync(join(CLEAN, "packages/p/p.ts"), "export const p = (a: number, b = 0): number => a + b;\n");
  go();
  is("the importers pass", String(RC), "0");
  for (const name of Object.keys(apps)) has(`the ${name} app is verified`, OUT, `ok web/${name}`);
  commitPush(CLEAN, "the package change");
});

test("an app edit keeps the narrow scope, cap or no cap", () => {
  appendFileSync(join(CLEAN, "apps/health/green/src/index.ts"), "// touched\n");
  go();
  has("an app edit is verified directly", OUT, "ok health/green");
  hasnt("and the importer pass never runs", OUT, "no app files changed — verifying");
  hasnt("so a co-importer stays out of scope", OUT, "tools/test-only");
});

// ── An integration that owns a suite is verified in pass 1 ────────────────
//
// The integration hole, and it is NOT the importer one above: pass 2 fires only
// when pass 1 verified nothing, so a session that touched an app AND an
// integration would verify the app and skip the integration entirely —
// harmless until an integration owns a suite, then its tests run on no close.

test("an integration that owns a suite is verified in pass 1", () => {
  mkdirSync(join(CLEAN, "integrations/withsuite"), { recursive: true });
  mkdirSync(join(CLEAN, "integrations/nosuite"), { recursive: true });
  writeFileSync(
    join(CLEAN, "integrations/withsuite/package.json"),
    '{ "name": "withsuite", "scripts": { "check": "true", "test": "true" } }\n',
  );
  writeFileSync(join(CLEAN, "integrations/nosuite/package.json"), '{ "name": "nosuite" }\n');
  writeFileSync(join(CLEAN, "integrations/withsuite/lib.ts"), "export const a = 1;\n");
  writeFileSync(join(CLEAN, "integrations/nosuite/lib.ts"), "export const b = 1;\n");
  commitPush(CLEAN, "integrations");

  // An app AND both integrations move, so pass 1 is non-empty and pass 2 is out.
  appendFileSync(join(CLEAN, "apps/health/green/src/index.ts"), "// touched\n");
  appendFileSync(join(CLEAN, "integrations/withsuite/lib.ts"), "export const a2 = 2;\n");
  appendFileSync(join(CLEAN, "integrations/nosuite/lib.ts"), "export const b2 = 2;\n");
  go();
  is("an app plus an integration exits 0 when both are green", String(RC), "0");
  has("the app is still verified directly", OUT, "ok health/green");
  has("and the integration that declares a suite is too", OUT, "ok integrations/withsuite");
  hasnt("an integration with no scripts is silent, not unverified", OUT, "integrations/nosuite");
  hasnt("and pass 2 is still not reached", OUT, "no app files changed — verifying");

  // A red integration half fails the close, exactly like a red app half.
  writeFileSync(
    join(CLEAN, "integrations/withsuite/package.json"),
    '{ "name": "withsuite", "scripts": { "check": "true", "test": "exit 1" } }\n',
  );
  go();
  is("a red integration test fails the close", String(RC), "1");
  has("naming the integration and the half", OUT, "FAIL integrations/withsuite test");
  writeFileSync(
    join(CLEAN, "integrations/withsuite/package.json"),
    '{ "name": "withsuite", "scripts": { "check": "true", "test": "true" } }\n',
  );

  // An integration alone, with no app touched at all: pass 1 still verifies it,
  // and pass 2 also runs because SEEN holds no APP — the importer fallback must
  // not be suppressed by an integration having verified itself.
  commitPush(CLEAN, "green");
  appendFileSync(join(CLEAN, "integrations/withsuite/lib.ts"), "export const a3 = 3;\n");
  go();
  is("an integration-only session exits 0", String(RC), "0");
  has("the integration verifies itself", OUT, "ok integrations/withsuite");

  // A manifest that exists and cannot be parsed is not a manifest with no
  // scripts: it fails, as a broken app manifest does. One that does not exist
  // at all stays silent.
  mkdirSync(join(CLEAN, "integrations/broken"), { recursive: true });
  mkdirSync(join(CLEAN, "integrations/nomanifest"), { recursive: true });
  writeFileSync(
    join(CLEAN, "integrations/broken/package.json"),
    '{ "name": "broken", "scripts": { "test": "true", }\n',
  );
  writeFileSync(join(CLEAN, "integrations/broken/lib.ts"), "export const c = 1;\n");
  writeFileSync(join(CLEAN, "integrations/nomanifest/lib.ts"), "export const d = 1;\n");
  go();
  is("a malformed integration manifest fails the close", String(RC), "1");
  has(
    "naming the manifest",
    OUT,
    `FAIL integrations/broken check — ${CLEAN}/integrations/broken/package.json could not be parsed`,
  );
  hasnt("an integration with no manifest is silent", OUT, "integrations/nomanifest");
  rmSync(join(CLEAN, "integrations/broken"), { recursive: true, force: true });
  rmSync(join(CLEAN, "integrations/nomanifest"), { recursive: true, force: true });

  copyFileSync(join(TMP, "ledger.bak"), CLEDGER);
});

// ── The skills tree ────────────────────────────────────────────────────────
//
// Built last and on its own ledger. The skills live at `.agents/skills/` of
// the WORKBENCH row — the ledger row whose worktree holds .agents/skills/ — so
// the fixtures below sit in the SAME row as the apps,
// not in a repo of their own. Until the code fixture carries a `.agents/skills/` change
// the pass finds no unit and prints nothing, which is what keeps every assertion
// above about apps only.

// A PRISTINE clone for the workbench row. `WT` by now carries every edit the
// app cases above made, two of them deliberately red, and an app FAIL would land
// in the exit code of every skills assertion below.
const WBCLEAN = join(TMP, "wb-clean");
const SK = join(WBCLEAN, ".agents/skills");
const WB_SHARED = join(TMP, "wb-shared");
let WB_CANON = "";
const SKLEDGER = LEDGER;
// What `land.ts` writes, and what verify reads to tell a landed row from a lost
// one. Beside the ledger, under the same thread directory.
const LANDED_FILE = join(dirname(LEDGER), "landed");

/** A bash suite: `#!/usr/bin/env bash` and a body. Bash suites still exist in
 *  other rows' folders and the hooks, and verify still runs them with bash. */
function suite(rel: string, body: string): void {
  mkdirSync(dirname(join(SK, rel)), { recursive: true });
  writeFileSync(join(SK, rel), `#!/usr/bin/env bash\n${body}\n`);
}

// Every case touches ONE path and cleans up after itself, so the unit under test
// is the only one in scope.
function sk(rel: string): void {
  spawnSync("git", ["-C", WBCLEAN, "checkout", "-q", "--", "."], { stdio: "ignore" });
  writeFileSync(join(SK, rel), "// touched\n");
  go();
}

const LOG = (name: string): string => join(LEDGER_DIR, "verify", name);
const SLOW = `30.${String(process.pid).padStart(7, "0")}`;

// ── A shared package that owns a suite is verified the same way ─────────
//
// A `packages/<name>` folder can own a suite (contract tests another repo is
// held to), and without a rule for `packages/` a package's own tests run on
// no close.

test("a package that owns a suite is verified in pass 1, one without is silent", () => {
  writeFileSync(CLEDGER, row(CLEAN, join(TMP, "cshared"), `t3/${TID}`));
  mkdirSync(join(CLEAN, "packages/pkgsuite"), { recursive: true });
  mkdirSync(join(CLEAN, "packages/pkgbare"), { recursive: true });
  writeFileSync(
    join(CLEAN, "packages/pkgsuite/package.json"),
    '{ "name": "pkgsuite", "scripts": { "check": "true", "test": "true" } }\n',
  );
  writeFileSync(join(CLEAN, "packages/pkgsuite/lib.ts"), "export const a = 1;\n");
  writeFileSync(join(CLEAN, "packages/pkgbare/lib.ts"), "export const b = 1;\n");
  commitPush(CLEAN, "packages");

  appendFileSync(join(CLEAN, "apps/health/green/src/index.ts"), "// touched for packages\n");
  appendFileSync(join(CLEAN, "packages/pkgsuite/lib.ts"), "export const a2 = 2;\n");
  appendFileSync(join(CLEAN, "packages/pkgbare/lib.ts"), "export const b2 = 2;\n");
  go();
  is("an app plus two packages exits 0 when green", String(RC), "0");
  has("the package that declares a test is verified", OUT, "ok packages/pkgsuite");
  hasnt("a package with no package.json is silent", OUT, "packages/pkgbare");

  writeFileSync(
    join(CLEAN, "packages/pkgsuite/package.json"),
    '{ "name": "pkgsuite", "scripts": { "check": "true", "test": "exit 1" } }\n',
  );
  go();
  is("a red package test fails the close", String(RC), "1");
  has("naming the package and the half", OUT, "FAIL packages/pkgsuite test");
  writeFileSync(
    join(CLEAN, "packages/pkgsuite/package.json"),
    '{ "name": "pkgsuite", "scripts": { "check": "true", "test": "true" } }\n',
  );
  commitPush(CLEAN, "green packages");
  copyFileSync(join(TMP, "ledger.bak"), CLEDGER);
});

// An app with no package.json printed nothing, ran nothing, and the close
// recorded a pass with none of its tests run. Its `*.test.ts` suites run the
// way a project's do.
test("an app with no package.json runs its node:test suites", () => {
  writeFileSync(CLEDGER, row(CLEAN, join(TMP, "cshared"), `t3/${TID}`));
  const A = join(CLEAN, "apps/tools/nopkg");
  mkdirSync(join(A, "tests"), { recursive: true });
  writeFileSync(join(A, "main.ts"), "export const m = 1;\n");
  writeFileSync(join(A, "tests/main.test.ts"), 'import { test } from "node:test";\ntest("green", () => {});\n');
  go();
  is("an app with no package.json and a green suite exits 0", String(RC), "0");
  has("and is reported ok", OUT, "ok tools/nopkg");

  writeFileSync(
    join(A, "tests/main.test.ts"),
    'import { test } from "node:test";\ntest("red", () => { throw new Error("app suite ran"); });\n',
  );
  go();
  is("a red suite in an app with no package.json fails the close", String(RC), "1");
  has(
    "naming the app and the suite, with the rerun line",
    OUT,
    `FAIL tools/nopkg apps/tools/nopkg/tests/main.test.ts — rerun: cd ${CLEAN} && node --test`,
  );
  hasnt("and a failing app is not also reported ok", OUT, "ok tools/nopkg");

  rmSync(join(A, "tests"), { recursive: true, force: true });
  go();
  is("an app with neither a manifest nor a suite does not fail the close", String(RC), "0");
  has("but is named unverified", OUT, "unverified tools/nopkg — no package.json and no test suites");
  rmSync(A, { recursive: true, force: true });

  // The same class: an integration with no package.json, or one declaring no
  // half, ran none of the suites it carries.
  const I = join(CLEAN, "integrations/barewithsuite");
  mkdirSync(I, { recursive: true });
  writeFileSync(join(I, "lib.ts"), "export const i = 1;\n");
  writeFileSync(
    join(I, "lib.test.ts"),
    'import { test } from "node:test";\ntest("red", () => { throw new Error("x"); });\n',
  );
  go();
  is("a red suite in an integration with no package.json fails the close", String(RC), "1");
  has("naming the integration", OUT, "FAIL integrations/barewithsuite integrations/barewithsuite/lib.test.ts");
  writeFileSync(join(I, "package.json"), '{ "name": "barewithsuite" }\n');
  writeFileSync(join(I, "lib.test.ts"), 'import { test } from "node:test";\ntest("green", () => {});\n');
  go();
  is("a green one declaring no half exits 0", String(RC), "0");
  has("and is reported ok", OUT, "ok integrations/barewithsuite");
  rmSync(I, { recursive: true, force: true });
  copyFileSync(join(TMP, "ledger.bak"), CLEDGER);
});

// A flat app with no package.json whose root holds only folders — src/ and
// tests/ — is still one app, not a domain whose apps are src and tests: read
// as a domain, its suites under tests/ never ran.
test("a flat app with no manifest and only folders runs its own suites", () => {
  writeFileSync(CLEDGER, row(CLEAN, join(TMP, "cshared"), "t3/" + TID));
  const A = join(CLEAN, "apps/myapp");
  mkdirSync(join(A, "src"), { recursive: true });
  mkdirSync(join(A, "tests"), { recursive: true });
  writeFileSync(join(A, "src/index.ts"), "export const m = 1;\n");
  writeFileSync(
    join(A, "tests/main.test.ts"),
    'import { test } from "node:test";\ntest("red", () => { throw new Error("flat suite ran"); });\n',
  );
  go();
  is("its red suite fails the close", String(RC), "1");
  has("naming the app and its suite", OUT, "FAIL myapp apps/myapp/tests/main.test.ts");
  hasnt("and src/ is not taken for an app", OUT, "myapp/src");
  rmSync(A, { recursive: true, force: true });
  copyFileSync(join(TMP, "ledger.bak"), CLEDGER);
});

// A grouped domain may carry a README or a config file of its own. Reading any
// file at the domain level as a flat app made apps/ops/dispatcher/index.ts the
// app "ops", whose suites were not the dispatcher's (Contextium v9.2.0
// review). A domain is flat only when it holds what an app is made of: a code
// file of its own or one of its folders (src/, tests/ …). A config written as
// code (eslint.config.mjs, a dotfile) is configuration too, not an app's code
// (third v9.2.0 review).
test("a grouped domain holding a README and config files keeps its apps apart", () => {
  writeFileSync(CLEDGER, row(CLEAN, join(TMP, "cshared"), `t3/${TID}`));
  const D = join(CLEAN, "apps/ops");
  mkdirSync(join(D, "dispatcher"), { recursive: true });
  writeFileSync(join(D, "README.md"), "# ops\n");
  writeFileSync(join(D, "tsconfig.json"), "{}\n");
  writeFileSync(join(D, "eslint.config.mjs"), "export default [];\n");
  writeFileSync(join(D, "vitest.config.ts"), "export default {};\n");
  writeFileSync(join(D, ".prettierrc.cjs"), "module.exports = {};\n");
  writeFileSync(join(D, "dispatcher/index.ts"), "export const d = 1;\n");
  writeFileSync(
    join(D, "dispatcher/main.test.ts"),
    'import { test } from "node:test";\ntest("red", () => { throw new Error("grouped suite ran"); });\n',
  );
  go();
  is("its red suite fails the close", String(RC), "1");
  has("naming the grouped app and its suite", OUT, "FAIL ops/dispatcher apps/ops/dispatcher/main.test.ts");
  rmSync(D, { recursive: true, force: true });
  copyFileSync(join(TMP, "ledger.bak"), CLEDGER);
});

test("the skills tree: fixture", () => {
  git("clone", "-q", BARE, WBCLEAN);
  git("-C", WBCLEAN, "config", "user.email", "t@example.com");
  git("-C", WBCLEAN, "config", "user.name", "tester");

  // A skills tree: an AGENTS.md at its root, folders that carry suites and one
  // that does not, and a root-level suite for the launcher.
  writeFileSync(join(SK, "AGENTS.md"), "# skills\n");
  // A launcher that actually launches: a stub would report every `*.test.ts`
  // green whatever it contained — the one outcome a suite runner must not have.
  // Minimal on purpose: the real run.ts's flag handling is run.test.ts's
  // subject, and what is under test here is discovery, the workbench-row gate,
  // and the red/green reporting around it.
  writeFileSync(
    join(SK, "run.ts"),
    `import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const checkout = dirname(fileURLToPath(import.meta.url));
const [rel, ...rest] = process.argv.slice(2);
const r = spawnSync(process.execPath, ["--experimental-strip-types", join(checkout, rel ?? ""), ...rest], { stdio: "inherit" });
process.exit(r.status ?? 1);
`,
  );

  // node:test suites — the shape most real skill folders use, with no
  // `*.test.sh` beside them, which this function used to report as `no test
  // suites`.
  mkdirSync(join(SK, "tsgreen/scripts"), { recursive: true });
  mkdirSync(join(SK, "tsred/scripts"), { recursive: true });
  writeFileSync(
    join(SK, "tsgreen/scripts/ok.test.ts"),
    `import { strict as assert } from "node:assert";
import { test } from "node:test";
test("a passing node:test suite", () => {
  const n: number = 1;
  assert.equal(n, 1);
});
`,
  );
  writeFileSync(
    join(SK, "tsred/scripts/bad.test.ts"),
    `import { strict as assert } from "node:assert";
import { test } from "node:test";
test("a failing node:test suite", () => {
  assert.equal(1, 2, "the node:test assertion that failed");
});
`,
  );
  suite("run.test.sh", "exit 0");
  suite("alpha/verify.test.sh", "exit 0");
  suite("alpha/scripts/deep.test.sh", "exit 0");
  suite("beta/verify.test.sh", "exit 0");
  // The shape of .agents/skills/review: a flat folder of suites beside the
  // scripts they test, plus an `evals/` file that is NOT a suite and must not run.
  suite("review/code-review.test.sh", "exit 0");
  suite("review/policy-chain.test.sh", "exit 0");
  mkdirSync(join(SK, "review/evals"), { recursive: true });
  writeFileSync(
    join(SK, "review/evals/caller-contract.eval.ts"),
    'process.stderr.write("the eval ran as a suite\\n");\nprocess.exit(1);\n',
  );
  mkdirSync(join(SK, "gamma"), { recursive: true });
  writeFileSync(join(SK, "gamma/README.md"), "# no suites here\n");
  suite("red/bad.test.sh", 'echo "the assertion that failed" >&2; exit 1');
  // A duration unique to this run, so the check below that the watchdog took the
  // suite's own children with it finds this `sleep` and nothing else — not even
  // the one of another run of this suite going on at the same time.
  suite("slow/slow.test.sh", `sleep ${SLOW}`);
  // Reads the export the pass makes. cwd is the workbench worktree itself now, so
  // a suite could also ask git — this pins that the export still names that tree.
  suite(
    "cpd/cpd.test.sh",
    '[ -z "${CLAUDE_PROJECT_DIR:-}" ] || { echo "CLAUDE_PROJECT_DIR=[${CLAUDE_PROJECT_DIR:-}] leaked into a suite" >&2; exit 1; }',
  );

  // `.agents/checks/` and `.agents/generators/` are one unit each: a green
  // checks folder whose suites recurse, and a generators folder with a red one.
  mkdirSync(join(WBCLEAN, ".agents/checks/sub"), { recursive: true });
  mkdirSync(join(WBCLEAN, ".agents/generators"), { recursive: true });
  writeFileSync(join(WBCLEAN, ".agents/checks/c.ts"), "export const c = 1;\n");
  writeFileSync(
    join(WBCLEAN, ".agents/checks/c.test.ts"),
    'import { test } from "node:test";\ntest("a green check suite", () => {});\n',
  );
  writeFileSync(join(WBCLEAN, ".agents/checks/sub/d.test.sh"), "#!/usr/bin/env bash\nexit 0\n");
  writeFileSync(join(WBCLEAN, ".agents/generators/g.ts"), "export const g = 1;\n");
  writeFileSync(
    join(WBCLEAN, ".agents/generators/bad.test.ts"),
    'import { strict as assert } from "node:assert";\nimport { test } from "node:test";\ntest("a red generator suite", () => assert.equal(1, 2));\n',
  );

  git("-C", WBCLEAN, "add", "--", ".agents");
  git("-C", WBCLEAN, "commit", "-q", "-m", "skills seed");
  git("-C", WBCLEAN, "push", "-q", "origin", "main");

  // The SHARED checkout of the workbench row — the tree a write through the
  // `~/.agents/skills` link lands in when it never reached a worktree.
  git("clone", "-q", BARE, WB_SHARED);
  git("-C", WB_SHARED, "config", "user.email", "t@example.com");
  git("-C", WB_SHARED, "config", "user.name", "tester");
  WB_CANON = realpathSync(WB_SHARED);

  writeFileSync(SKLEDGER, row(WBCLEAN, WB_CANON, `t3/${TID}`));
});

test("a skill folder whose suites pass", () => {
  sk("alpha/scratch.md");
  is("a skill folder whose suites pass exits 0", String(RC), "0");
  has("and is reported ok", OUT, "ok .agents/skills/alpha");
  hasnt("a folder nobody touched is not verified", OUT, ".agents/skills/beta");
  hasnt("and the unit is the folder under .agents/skills/, not .agents/skills/ itself", OUT, ".agents/skills/skills");
  rmSync(join(SK, "alpha/scratch.md"), { force: true });
});

// A change OUTSIDE .agents/skills/ in the same worktree is not a skill unit. The records
// live flat at the root of this repo, so a journal write is the common
// case: it must map to no unit at all rather than to a unit named `journal`.
// ── A rerun carries what already passed ──
// A wide change's run can stop at the harness's time limit with every folder it
// reached green. The next run resumes: a folder that passed in the last run is
// carried, a red one runs again, and a change carries every passed folder it
// does not reach, so the edited folder runs and the other is carried.
test("a rerun carries the folders that already passed which nothing changed since reaches", () => {
  spawnSync("git", ["-C", WBCLEAN, "checkout", "-q", "--", "."], { stdio: "ignore" });
  const count = join(TMP, "carry-count");
  const gate = join(TMP, "carry-gate");
  rmSync(count, { force: true });
  writeFileSync(gate, "closed\n");
  suite("carrya/count.test.sh", `echo run >> "${count}"`);
  suite("carryb/gate.test.sh", `[ ! -e "${gate}" ] || { echo "gate closed" >&2; exit 1; }`);
  const runs = (): number => (existsSync(count) ? readFileSync(count, "utf8").split("\n").filter(Boolean).length : 0);
  go();
  is("the first run fails on the closed gate", String(RC), "1");
  has("and passes the counting folder", OUT, "ok .agents/skills/carrya");
  is("which ran once", String(runs()), "1");
  rmSync(gate, { force: true });
  go();
  is("the rerun passes", String(RC), "0");
  has(
    "the folder that passed is carried, and says so",
    OUT,
    "ok .agents/skills/carrya (passed in the last run; nothing changed since reaches it)",
  );
  is("without running again", String(runs()), "1");
  has("the folder that failed ran again", OUT, "ok .agents/skills/carryb");
  hasnt("and is not marked carried", OUT, "ok .agents/skills/carryb (passed");
  writeFileSync(join(SK, "carrya/note.md"), "a change\n");
  go();
  is("the edited folder runs again", String(runs()), "2");
  hasnt("and is not marked carried", OUT, "ok .agents/skills/carrya (passed");
  has(
    "the folder the edit does not reach is carried",
    OUT,
    "ok .agents/skills/carryb (passed in the last run; nothing changed since reaches it)",
  );
  rmSync(join(SK, "carrya"), { recursive: true, force: true });
  rmSync(join(SK, "carryb"), { recursive: true, force: true });
});

test("a records-only change", () => {
  mkdirSync(join(WBCLEAN, "journal/2026-09-25"), { recursive: true });
  writeFileSync(join(WBCLEAN, "journal/2026-09-25/0100-scratch.md"), "// touched\n");
  go();
  is("a records-only change exits 0", String(RC), "0");
  hasnt("and maps to no skill unit", OUT, ".agents/skills/");
  has("so the apps line is the whole story", OUT, "no app files changed in this thread's worktrees");
  rmSync(join(WBCLEAN, "journal"), { recursive: true, force: true });
});

test("a folder with no suites", () => {
  sk("gamma/scratch.md");
  is("a folder with no suites does not fail the close", String(RC), "0");
  has("and says so rather than passing silently", OUT, "unverified .agents/skills/gamma — no test suites");
  rmSync(join(SK, "gamma/scratch.md"), { force: true });
});

test("node:test suites", () => {
  sk("tsgreen/scratch.md");
  is("a folder whose only suites are *.test.ts exits 0", String(RC), "0");
  has("and is reported ok", OUT, "ok .agents/skills/tsgreen");
  hasnt("and is NOT reported as having no test suites", OUT, "unverified .agents/skills/tsgreen — no test suites");
  rmSync(join(SK, "tsgreen/scratch.md"), { force: true });

  sk("tsred/scratch.md");
  is("a red *.test.ts fails the close", String(RC), "1");
  has("naming the folder and the suite", OUT, "FAIL .agents/skills/tsred .agents/skills/tsred/scripts/bad.test.ts");
  has(
    "and gives a rerun line that names run.ts",
    OUT,
    `rerun: cd ${WBCLEAN} && node --experimental-strip-types .agents/skills/run.ts tsred/scripts/bad.test.ts`,
  );
  rmSync(join(SK, "tsred/scratch.md"), { force: true });
});

// A project's own code is its own unit, or a project's suites run on no
// close. Only a `.ts` change selects it; a project's records move nothing a
// test reads.
test("a project's own code runs its node:test suites", () => {
  spawnSync("git", ["-C", WBCLEAN, "checkout", "-q", "--", "."], { stdio: "ignore" });
  const P = join(WBCLEAN, "projects/ai/2026-01-01_demo");
  mkdirSync(join(P, "scripts"), { recursive: true });
  writeFileSync(join(P, "scripts/x.ts"), "export const x = 1;\n");
  writeFileSync(join(P, "scripts/x.test.ts"), 'import { test } from "node:test";\ntest("green", () => {});\n');
  go();
  is("a project whose suites pass exits 0", String(RC), "0");
  has("and is reported ok", OUT, "ok projects/ai/2026-01-01_demo");

  writeFileSync(
    join(P, "scripts/x.test.ts"),
    'import { test } from "node:test";\ntest("red", () => { throw new Error("project suite ran"); });\n',
  );
  go();
  is("a red project suite fails the close", String(RC), "1");
  has(
    "naming the project and the suite, with the rerun line",
    OUT,
    `FAIL projects/ai/2026-01-01_demo projects/ai/2026-01-01_demo/scripts/x.test.ts — rerun: cd ${WBCLEAN} && node --test`,
  );
  hasnt("and a failing project is not also reported ok", OUT, "ok projects/ai/2026-01-01_demo");

  writeFileSync(join(P, "scripts/x.test.ts"), 'import { test } from "node:test";\ntest("green", () => {});\n');
  git("-C", WBCLEAN, "add", "--", "projects");
  git("-C", WBCLEAN, "commit", "-q", "-m", "demo project");
  git("-C", WBCLEAN, "push", "-q", "origin", "main");
  writeFileSync(join(P, "cases.json"), "[]\n");
  go();
  has("a fixture a suite reads selects the project", OUT, "ok projects/ai/2026-01-01_demo");
  rmSync(join(P, "cases.json"), { force: true });
  writeFileSync(join(P, "README.md"), "# demo\n");
  go();
  hasnt("a project's records alone run nothing", OUT, "projects/ai/2026-01-01_demo");
  rmSync(join(P, "README.md"), { force: true });
  // A spec's tasks.md holds the live checks a project suite can guard.
  mkdirSync(join(P, "specs/001-x"), { recursive: true });
  writeFileSync(join(P, "specs/001-x/tasks.md"), "# tasks\n");
  go();
  has("a spec's tasks.md selects the project", OUT, "ok projects/ai/2026-01-01_demo");
  rmSync(join(P, "specs"), { recursive: true, force: true });

  const Q = join(WBCLEAN, "projects/ai/2026-01-02_nosuite");
  mkdirSync(join(Q, "scripts"), { recursive: true });
  writeFileSync(join(Q, "scripts/y.ts"), "export const y = 1;\n");
  go();
  has(
    "a project with code and no suites is named unverified",
    OUT,
    "unverified projects/ai/2026-01-02_nosuite — no test suites",
  );
  rmSync(Q, { recursive: true, force: true });
});

test("a red bash suite", () => {
  sk("red/scratch.md");
  is("a red suite fails the close", String(RC), "1");
  has("naming the folder and the suite", OUT, "FAIL .agents/skills/red .agents/skills/red/bad.test.sh");
  has("with the rerun command", OUT, `rerun: cd ${WBCLEAN} && bash .agents/skills/red/bad.test.sh`);
  hasnt("and a failing folder is not also reported ok", OUT, "ok .agents/skills/red");
  has("the log is where the line says", OUT, `log: ${LOG("skills-red-bad.test.sh.log")}`);
  const log = existsSync(LOG("skills-red-bad.test.sh.log"))
    ? readFileSync(LOG("skills-red-bad.test.sh.log"), "utf8")
    : "";
  ok("the log does not carry the suite output", log.includes("the assertion that failed"));
  rmSync(join(SK, "red/scratch.md"), { force: true });
});

// A changed file directly under .agents/skills/ is its own unit. Without it the launcher
// every other script depends on would be the one ungated file.
test("a root-level change", () => {
  sk("run.ts");
  has("a root-level change maps to the root unit", OUT, "ok .agents/skills/(root)");
  hasnt("and does not drag in a folder", OUT, ".agents/skills/alpha");
  git("-C", WBCLEAN, "checkout", "-q", "--", ".agents/skills/run.ts");
});

// Suites recurse and filenames repeat, so the WHOLE repo-relative path is
// flattened into the log name — two `verify.test.sh` files must not write one log.
test("logs are named by the whole path", () => {
  spawnSync("git", ["-C", WBCLEAN, "checkout", "-q", "--", "."], { stdio: "ignore" });
  writeFileSync(join(SK, "alpha/scratch.md"), "// touched\n");
  writeFileSync(join(SK, "beta/scratch.md"), "// touched\n");
  go();
  has("two folders each with a verify.test.sh both pass", OUT, "ok .agents/skills/alpha");
  has("…and both are reported", OUT, "ok .agents/skills/beta");
  ok(
    "the two verify.test.sh logs collided",
    existsSync(LOG("skills-alpha-verify.test.sh.log")) && existsSync(LOG("skills-beta-verify.test.sh.log")),
  );
  ok(".agents/skills/alpha/scripts/deep.test.sh never ran", existsSync(LOG("skills-alpha-scripts-deep.test.sh.log")));
  rmSync(join(SK, "alpha/scratch.md"), { force: true });
  rmSync(join(SK, "beta/scratch.md"), { force: true });
});

// A change under .agents/skills/review/ runs every suite in that flat folder and not
// its eval (the close's skills pass is what collects those suites).
test(".agents/skills/review", () => {
  sk("review/code-review.ts");
  is("a change under .agents/skills/review exits 0", String(RC), "0");
  has("and the folder is reported ok", OUT, "ok .agents/skills/review");
  ok(
    "a .agents/skills/review suite never ran",
    existsSync(LOG("skills-review-code-review.test.sh.log")) &&
      existsSync(LOG("skills-review-policy-chain.test.sh.log")),
  );
  ok("the eval ran as a suite", !existsSync(LOG("skills-review-evals-caller-contract.eval.ts.log")));
  rmSync(join(SK, "review/code-review.ts"), { force: true });
});

// The export the debate and author resolvers list as a rung.
test("CLAUDE_PROJECT_DIR", () => {
  sk("cpd/scratch.md");
  has(
    "CLAUDE_PROJECT_DIR is not exported to a suite (session-write-root would skip its T3 branch)",
    OUT,
    "ok .agents/skills/cpd",
  );
  rmSync(join(SK, "cpd/scratch.md"), { force: true });
});

// A hung suite must not hang the close — the one step that must not hang.
// Staged WITHOUT `sk`, which would run the 30-second suite once at the default
// 180s timeout before the assertion below runs it again at 1s — half a minute on
// every run of this file, spent proving nothing.
test("a hung suite", () => {
  spawnSync("git", ["-C", WBCLEAN, "checkout", "-q", "--", "."], { stdio: "ignore" });
  writeFileSync(join(SK, "slow/scratch.md"), "// touched\n");
  go({ VERIFY_SKILLS_TIMEOUT: "1" });
  is("a suite past the timeout fails the close", String(RC), "1");
  has(
    "and is reported as a timeout, not a generic red",
    OUT,
    "FAIL .agents/skills/slow .agents/skills/slow/slow.test.sh — timed out after 1s",
  );
  rmSync(join(SK, "slow/scratch.md"), { force: true });
});

// The bound is this process's own watchdog, not timeout(1) — stock macOS has
// neither timeout nor gtimeout. A `timeout` and `gtimeout` on PATH that exit 0
// at once would turn any verify that still delegated to them into a green
// suite; and the hung suite's own child must be gone once the close moves on.
test("the timeout is a watchdog, not timeout(1), and it takes the suite's children", () => {
  const bin = join(TMP, "lying-timeout-bin");
  mkdirSync(bin, { recursive: true });
  for (const name of ["timeout", "gtimeout"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }
  spawnSync("git", ["-C", WBCLEAN, "checkout", "-q", "--", "."], { stdio: "ignore" });
  writeFileSync(join(SK, "slow/scratch.md"), "// touched\n");
  const start = Date.now();
  try {
    go({ VERIFY_SKILLS_TIMEOUT: "1", PATH: `${bin}:${process.env.PATH ?? ""}` });
  } finally {
    rmSync(join(SK, "slow/scratch.md"), { force: true });
  }
  const took = Date.now() - start;
  is("without a working timeout(1) a hung suite still fails the close", String(RC), "1");
  has("…as a timeout", OUT, "FAIL .agents/skills/slow .agents/skills/slow/slow.test.sh — timed out after 1s");
  ok(`and the suite was stopped, not waited out (took ${took}ms)`, took < 20_000);
  const left = spawnSync("pgrep", ["-f", `sleep ${SLOW}`], { encoding: "utf8" });
  is(`the hung suite's sleep outlived it: ${left.stdout}`, left.stdout.trim(), "");
});

// A suite whose own child IGNORES TERM, and whose leader traps TERM and exits
// at once. The leader's exit must not cancel the KILL the watchdog scheduled for
// the group: a descendant that shrugs off TERM would outlive the close for good.
test("the watchdog's KILL still reaches a group whose leader exited on TERM", () => {
  const pidFile = join(TMP, "stubborn.pid");
  suite(
    "stubborn/s.test.sh",
    `( trap "" TERM; exec sleep 60 ) & echo $! > ${JSON.stringify(pidFile)}; trap "exit 0" TERM; wait`,
  );
  git("-C", WBCLEAN, "add", "--", ".agents/skills/stubborn");
  git("-C", WBCLEAN, "commit", "-q", "-m", "stubborn");
  git("-C", WBCLEAN, "push", "-q", "origin", "main");
  writeFileSync(join(SK, "stubborn/scratch.md"), "// touched\n");
  let pid = 0;
  try {
    go({ VERIFY_SKILLS_TIMEOUT: "1" });
    pid = Number(readFileSync(pidFile, "utf8").trim());
    has("…reported as a timeout", OUT, "FAIL .agents/skills/stubborn .agents/skills/stubborn/s.test.sh — timed out after 1s");
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    is(`the TERM-ignoring child ${pid} outlived the close`, String(alive), "false");
  } finally {
    rmSync(join(SK, "stubborn/scratch.md"), { force: true });
    if (pid > 0) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }
});

// A workbench without the run.ts launcher runs a node:test suite with Node
// directly, and says so in the rerun line.
test("no launcher", () => {
  spawnSync("git", ["-C", WBCLEAN, "checkout", "-q", "--", "."], { stdio: "ignore" });
  rmSync(join(SK, "run.ts"), { force: true });
  writeFileSync(join(SK, "tsgreen/scratch.md"), "// touched\n");
  writeFileSync(join(SK, "tsred/scratch.md"), "// touched\n");
  try {
    go();
  } finally {
    // Restored before any assertion can throw: every case below needs the launcher.
    rmSync(join(SK, "tsgreen/scratch.md"), { force: true });
    rmSync(join(SK, "tsred/scratch.md"), { force: true });
    git("-C", WBCLEAN, "checkout", "-q", "--", ".agents/skills/run.ts");
  }
  has("with no launcher a node:test suite still runs", OUT, "ok .agents/skills/tsgreen");
  has("a red one is still caught", OUT, "FAIL .agents/skills/tsred .agents/skills/tsred/scripts/bad.test.ts");
  has(
    "and its rerun line runs it with node",
    OUT,
    `rerun: cd ${WBCLEAN} && node --experimental-strip-types .agents/skills/tsred/scripts/bad.test.ts`,
  );
  hasnt("and names no launcher that is not there", OUT, "run.ts tsred");
});

// `.agents/checks/` and `.agents/generators/` hold no package.json for pass 1
// to find, so without a unit of their own their suites would run on no close.
test(".agents/checks and .agents/generators", () => {
  spawnSync("git", ["-C", WBCLEAN, "checkout", "-q", "--", "."], { stdio: "ignore" });
  appendFileSync(join(WBCLEAN, ".agents/checks/c.ts"), "// touched\n");
  go();
  is("a green checks folder exits 0", String(RC), "0");
  has("and is one unit", OUT, "ok .agents/checks");
  ok("its nested bash suite ran", existsSync(LOG("checks-sub-d.test.sh.log")));
  ok("and its node:test suite ran", existsSync(LOG("checks-c.test.ts.log")));
  hasnt("a folder nobody touched is not verified", OUT, ".agents/generators");
  hasnt("and a checks-only change touches no skill unit", OUT, "ok .agents/skills/");
  spawnSync("git", ["-C", WBCLEAN, "checkout", "-q", "--", "."], { stdio: "ignore" });

  appendFileSync(join(WBCLEAN, ".agents/generators/g.ts"), "// touched\n");
  go();
  is("a red generator suite fails the close", String(RC), "1");
  has("naming the unit and the suite", OUT, "FAIL .agents/generators .agents/generators/bad.test.ts");
  has(
    "with a rerun line that runs it with node, never through the skills launcher",
    OUT,
    `rerun: cd ${WBCLEAN} && node --experimental-strip-types .agents/generators/bad.test.ts`,
  );
  has("and its log is named by the path", OUT, `log: ${LOG("generators-bad.test.ts.log")}`);
  spawnSync("git", ["-C", WBCLEAN, "checkout", "-q", "--", "."], { stdio: "ignore" });
});

// A deleted folder is the intent of the change; there is nothing to run.
test("a deleted folder", () => {
  git("-C", WBCLEAN, "rm", "-q", "-r", ".agents/skills/beta");
  go();
  is("deleting a folder does not fail the close", String(RC), "0");
  hasnt("and says nothing about it", OUT, ".agents/skills/beta");
  git("-C", WBCLEAN, "checkout", "-q", "HEAD", "--", ".agents/skills/beta");
});

// ── The workbench row's worktree is gone: landed, or lost ──────────────────
//
// `land.ts` removes each worktree after landing it and does NOT prune the
// ledger, so after ANY successful close the rows outlive the directories. Read
// naively, that makes every SECOND close of a thread halt here — `FAIL skills —
// ledger worktree ... is missing` — with nothing wrong. `land.ts` reads the same
// state and treats a landed row as spent; these cases are the agreement. With
// no LIVE workbench row, the gone rows are the only evidence there is.

test("the workbench row's worktree is gone: landed, or lost", () => {
  writeFileSync(SKLEDGER, row(join(TMP, "wb-gone"), WB_CANON, `t3/${TID}`));

  // LOST: no landing recorded for this repo, so the directory went without its
  // work. This is the case the check was written for and it still halts.
  rmSync(LANDED_FILE, { force: true });
  go();
  is("a workbench worktree that vanished unlanded halts", String(RC), "1");
  has("and names the path", OUT, "wb-gone");
  has("and calls it missing", OUT, "is missing");

  // LANDED: `land.ts` put this repo on its trunk and then removed the directory.
  writeFileSync(LANDED_FILE, row(WB_CANON, "deadbeef"));
  go();
  is("a workbench worktree removed by a completed landing does not halt", String(RC), "0");
  has("and says so rather than going silent", OUT, "already landed and was removed");
  hasnt("and is not reported as a failure", OUT, "FAIL skills");

  // ANOTHER repo's landing is not this one's. Keyed on the shared path, so a
  // `landed` file with rows in it cannot excuse an unrelated missing worktree.
  writeFileSync(LANDED_FILE, row(join(TMP, "some-other-repo"), "deadbeef"));
  go();
  is("a landing of a DIFFERENT repo does not excuse this row", String(RC), "1");
  has("and it is still called missing", OUT, "is missing");
  rmSync(LANDED_FILE, { force: true });

  // Put the live workbench row back for the cases below.
  writeFileSync(SKLEDGER, row(WBCLEAN, WB_CANON, `t3/${TID}`));
});

// ── The backstop ───────────────────────────────────────────────────────────
//
// A write that never reached a worktree — through the `~/.agents/skills` link
// into `.agents/skills/` of the shared checkout. When this worktree changed .agents/skills/ it is
// attributable to this session and halts; when it did not, it is somebody else's
// and must not stop an unrelated close.

test("the backstop", () => {
  writeFileSync(join(SK, "alpha/scratch.md"), "// touched\n");
  writeFileSync(join(WB_SHARED, ".agents/skills/stray.md"), "// stray\n");
  go();
  is("a stray file under .agents/skills/ of the shared checkout halts a skills session", String(RC), "1");
  has("naming it", OUT, "stray.md");
  has("and saying why it matters", OUT, "in no ledger");
  rmSync(join(SK, "alpha/scratch.md"), { force: true });

  // The same dirt, with nothing under .agents/skills/ changed in this worktree: another
  // session's work.
  go();
  is("the same dirt does not halt a close that never touched skills", String(RC), "0");
  has("but it is still reported", OUT, "owner unknown");
  hasnt("and it is not called a failure", OUT, "FAIL skills");

  // Dirt OUTSIDE .agents/skills/ in the shared checkout is not this pass's business: the
  // link exposes .agents/skills/ alone, and land.ts reports the rest of that tree.
  rmSync(join(WB_SHARED, ".agents/skills/stray.md"), { force: true });
  writeFileSync(join(WB_SHARED, "apps/stray.md"), "// stray\n");
  writeFileSync(join(SK, "alpha/scratch.md"), "// touched\n");
  go();
  is("shared dirt outside .agents/skills/ does not halt", String(RC), "0");
  hasnt("and is not reported here", OUT, "stray.md");
  rmSync(join(WB_SHARED, "apps/stray.md"), { force: true });
  rmSync(join(SK, "alpha/scratch.md"), { force: true });

  // A path the worktree DOES account for is not stray — it is this session's own
  // work, mid-flight, and halting on it would halt every close.
  writeFileSync(join(SK, "alpha/scratch.md"), "// touched\n");
  copyFileSync(join(SK, "alpha/scratch.md"), join(WB_SHARED, ".agents/skills/alpha/scratch.md"));
  go();
  is("a dirty path this thread's worktree accounts for does not halt", String(RC), "0");
  hasnt("and is not reported as stray", OUT, "does not account for");
  rmSync(join(WB_SHARED, ".agents/skills/alpha/scratch.md"), { force: true });
  rmSync(join(SK, "alpha/scratch.md"), { force: true });

  // The same, at a path git C-quotes. Read without -z, the worktree's own
  // `".agents/skills/alpha/caf\303\251.md"` mapped to no skill unit, so alpha's suites
  // never ran and the shared copy was waved through as another session's.
  writeFileSync(join(SK, "alpha/café.md"), "// touched\n");
  copyFileSync(join(SK, "alpha/café.md"), join(WB_SHARED, ".agents/skills/alpha/café.md"));
  go();
  has("an edit to alpha/café.md verifies alpha", OUT, "ok .agents/skills/alpha");
  is("…and the owned shared copy does not halt", String(RC), "0");
  hasnt("…and is not reported as stray", OUT, "does not account for");
  rmSync(join(WB_SHARED, ".agents/skills/alpha/café.md"), { force: true });
  rmSync(join(SK, "alpha/café.md"), { force: true });

  // A rename both trees made. Under -z porcelain prints the new path and then
  // the old one as a record of its own; read as an `XY path` row, the old one
  // would be a stray that does not exist.
  git("-C", WBCLEAN, "mv", ".agents/skills/gamma/README.md", ".agents/skills/gamma/RENAMED.md");
  git("-C", WB_SHARED, "mv", ".agents/skills/gamma/README.md", ".agents/skills/gamma/RENAMED.md");
  go();
  is("a rename this worktree accounts for does not halt", String(RC), "0");
  hasnt("and neither of its paths is reported as stray", OUT, "does not account for");
  for (const repo of [WBCLEAN, WB_SHARED]) git("-C", repo, "mv", ".agents/skills/gamma/RENAMED.md", ".agents/skills/gamma/README.md");

  // A DIFFERENT edit at a path the worktree also changed is still stray: the
  // worktree's version is what lands, and nothing will ever land the shared one.
  writeFileSync(join(SK, "alpha/scratch.md"), "// worktree version\n");
  writeFileSync(join(WB_SHARED, ".agents/skills/alpha/scratch.md"), "// a DIFFERENT shared edit\n");
  go();
  is("a same-path, different-content shared edit halts", String(RC), "1");
  has("and is named", OUT, "alpha/scratch.md");
  rmSync(join(WB_SHARED, ".agents/skills/alpha/scratch.md"), { force: true });
  rmSync(join(SK, "alpha/scratch.md"), { force: true });
});

// ── No workbench row at all ────────────────────────────────────────────────
//
// Everything in this pass keys off that one row, so swallowing its absence
// closed a skills session having verified nothing and said nothing. A ledger
// holding only a product repo's row — live, but with no apps/ — is the shape.
test("no workbench row at all", () => {
  const NOWB = join(TMP, "no-workbench-home");
  mkdirSync(join(NOWB, ".cache/workbench/threads", TID), { recursive: true });
  writeFileSync(
    join(NOWB, ".cache/workbench/threads", TID, "worktrees"),
    row(PRODWT, join(TMP, "prodshared"), `t3/${TID}`),
  );
  const r = runWith({ HOME: NOWB, WORKBENCH_THREAD_ID: TID, VERIFY_RUNNER: RUNNER_CMD });
  is("a ledger with no workbench row does not halt the close", String(r.RC), "0");
  has("but it says so rather than checking nothing in silence", r.OUT, "no skill folder was checked");
  has("and names the trees it looked for", r.OUT, ".agents/skills/");
});

// ── A folder whose suites cannot be listed ────────────────────────────────
//
// Discovery that FAILED is not discovery that found nothing.
test("a folder whose suites cannot be listed", () => {
  if (process.getuid?.() === 0) {
    ok("an unlistable folder fails the close (skipped: running as root)", true);
    ok("rather than reading as a folder with no suites (skipped: running as root)", true);
    ok("and is not reported as a gap (skipped: running as root)", true);
    return;
  }
  mkdirSync(join(SK, "locked/inner"), { recursive: true });
  writeFileSync(join(SK, "locked/inner/x.test.sh"), "#!/usr/bin/env bash\nexit 0\n");
  writeFileSync(join(SK, "locked/scratch.md"), "// touched\n");
  chmodSync(join(SK, "locked/inner"), 0o000);
  try {
    go();
  } finally {
    chmodSync(join(SK, "locked/inner"), 0o755);
  }
  is("an unlistable folder fails the close", String(RC), "1");
  has("rather than reading as a folder with no suites", OUT, "could not list its test suites");
  hasnt("and is not reported as a gap", OUT, "unverified .agents/skills/locked");
  rmSync(join(SK, "locked"), { recursive: true, force: true });
});

// ── Found by the machine reviewer, round 2 ────────────────────────────────

test("found by the machine reviewer, round 2", () => {
  // A suite that TRAPS the timeout signal and exits 0 has still not finished. Any
  // exit-code scheme can be forged by the suite; the clock cannot. Each of these
  // two folders is PUSHED, not just committed: a commit ahead of origin/main is a
  // change, and an unpushed `own124` would fail every case after it.
  suite("trapper/trap.test.sh", 'trap "exit 0" TERM; sleep 30');
  git("-C", WBCLEAN, "add", "--", ".agents/skills/trapper");
  git("-C", WBCLEAN, "commit", "-q", "-m", "trapper");
  git("-C", WBCLEAN, "push", "-q", "origin", "main");
  writeFileSync(join(SK, "trapper/scratch.md"), "// touched\n");
  go({ VERIFY_SKILLS_TIMEOUT: "1" });
  is("a suite that traps the kill and exits 0 still fails the close", String(RC), "1");
  has(
    "and is still reported as a timeout",
    OUT,
    "FAIL .agents/skills/trapper .agents/skills/trapper/trap.test.sh — timed out after 1s",
  );
  hasnt("and is never reported ok", OUT, "ok .agents/skills/trapper");
  rmSync(join(SK, "trapper/scratch.md"), { force: true });

  // A suite that exits 124 of its OWN accord finished; it is red, not hung.
  suite("own124/x.test.sh", "exit 124");
  git("-C", WBCLEAN, "add", "--", ".agents/skills/own124");
  git("-C", WBCLEAN, "commit", "-q", "-m", "own124");
  git("-C", WBCLEAN, "push", "-q", "origin", "main");
  writeFileSync(join(SK, "own124/scratch.md"), "// touched\n");
  go();
  is("a suite that exits 124 by itself fails the close", String(RC), "1");
  hasnt("but is not called a timeout", OUT, "timed out");
  has("it gets the rerun line instead", OUT, `rerun: cd ${WBCLEAN} && bash .agents/skills/own124/x.test.sh`);
  rmSync(join(SK, "own124/scratch.md"), { force: true });

  // Git records the executable bit, so equal bytes are not the same file. A
  // shared `chmod +x` that nothing will land must not read as accounted for.
  writeFileSync(join(SK, "alpha/scratch.md"), "// touched\n");
  copyFileSync(join(SK, "alpha/scratch.md"), join(WB_SHARED, ".agents/skills/alpha/scratch.md"));
  chmodSync(join(WB_SHARED, ".agents/skills/alpha/scratch.md"), 0o755);
  go();
  is("equal bytes with a different mode still halts", String(RC), "1");
  has("and the file is named", OUT, "alpha/scratch.md");
  rmSync(join(WB_SHARED, ".agents/skills/alpha/scratch.md"), { force: true });
  rmSync(join(SK, "alpha/scratch.md"), { force: true });
});

// ── A gone row beside a LIVE workbench row ─────────────────────────────────
//
// With the workbench row present, a product repo's row whose worktree is gone is
// pass 1's business (skipped there) and not this pass's: the skills were never
// in that worktree, so its loss says nothing about them.
test("a gone row beside a live workbench row", () => {
  writeFileSync(
    SKLEDGER,
    row(WBCLEAN, WB_CANON, `t3/${TID}`) + row(join(TMP, "gone-product-wt"), join(TMP, "gone-shared"), `t3/${TID}`),
  );
  writeFileSync(join(SK, "alpha/scratch.md"), "// touched\n");
  go();
  is("a gone product row beside a live workbench row does not halt", String(RC), "0");
  has("and the skills are still verified", OUT, "ok .agents/skills/alpha");
  hasnt("and the gone row is not mentioned here", OUT, "gone-product-wt");
  rmSync(join(SK, "alpha/scratch.md"), { force: true });
});

// The harnesses reach every skill script through a symlink
// (~/.agents/skills -> <workbench>/.agents/skills), and an entry guard comparing
// the invoked path with the resolved module path skipped main() there, exiting
// 0 having done nothing.
test("invoked through a symlink, the script still runs", () => {
  const dir = mkdtempSync(join(TMP, "symlink-"));
  const link = join(dir, "verify.ts");
  symlinkSync(SCRIPT, link);

  const r = spawnSync(process.execPath, ["--experimental-strip-types", link, ...[]], {
    encoding: "utf8",
    cwd: TMP,
    env: {
      ...BASE,
      HOME: join(dir, "home"),
      T3CODE_HOME: join(dir, "nowhere"),
      WORKBENCH_THREAD_ID: "abababab-1111-2222-3333-444444444444",
    },
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 0, `through a symlink: exit ${r.status}, output '${out}'`);
  assert.match(out, /nothing to verify/);
});

// A PRODUCT repo's worktree (no apps/) runs its own check and test, from its
// root, when anything in it moved: a product repo whose push builds without
// testing is tested here or nowhere.
test("a product repo's worktree runs its own check and test", () => {
  // Earlier cases rewrite the ledger; this one names its own two rows.
  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`) + row(PRODWT, join(TMP, "prodshared"), `t3/${TID}`));
  writeFileSync(join(PRODWT, "src/feature.ts"), "export const f = 1;\n");
  go();
  // A suite under node_modules is a dependency's, never the repo's own.
  mkdirSync(join(PRODWT, "node_modules/dep"), { recursive: true });
  writeFileSync(
    join(PRODWT, "node_modules/dep/dep.test.ts"),
    'import { test } from "node:test";\ntest("red", () => { throw new Error("dep"); });\n',
  );
  go();
  has(
    "a moved product worktree with no package.json and no suites is named unverified",
    OUT,
    "unverified prodshared — no package.json and no test suites",
  );
  hasnt("and a dependency's suite is not run", OUT, "FAIL prodshared");
  rmSync(join(PRODWT, "node_modules"), { recursive: true, force: true });

  writeFileSync(join(PRODWT, "package.json"), '{ "name": "prod", "scripts": { "check": "true", "test": "true" } }\n');
  go();
  has("a green product repo is reported ok, by its repo's name", OUT, "ok prodshared");

  writeFileSync(join(PRODWT, "package.json"), '{ "name": "prod", "scripts": { "check": "true", "test": "exit 1" } }\n');
  go();
  is("a red product test fails the close", String(RC), "1");
  has("naming the repo and the half", OUT, "FAIL prodshared test");
  has("with the rerun command in the product worktree", OUT, `rerun: cd ${PRODWT}/. && ${RUNNER_CMD} test`);

  rmSync(join(PRODWT, "package.json"));
  rmSync(join(PRODWT, "src/feature.ts"));
});

// A product repo's build runs too, when its manifest declares one: a push can
// pass check and test and still fail `vite build` on a server-only module in
// the browser bundle, which leaves the trunk undeployable.
test("a product repo's worktree runs its own build when it declares one", () => {
  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`) + row(PRODWT, join(TMP, "prodshared"), `t3/${TID}`));
  writeFileSync(join(PRODWT, "src/feature.ts"), "export const f = 1;\n");

  writeFileSync(
    join(PRODWT, "package.json"),
    '{ "name": "prod", "scripts": { "check": "true", "test": "true", "build": "exit 1" } }\n',
  );
  go();
  is("a red product build fails the close", String(RC), "1");
  has("naming the repo and the build", OUT, "FAIL prodshared build");
  has("with the rerun command in the product worktree", OUT, `rerun: cd ${PRODWT}/. && ${RUNNER_CMD} build`);

  // A green build, and a manifest with no build at all, are the cases above
  // ("a green product repo is reported ok") and below (the monorepo's root).

  // A manifest that declares a build and no check or test (contextium.ai's
  // shape) runs its own suites, and its build too.
  writeFileSync(join(PRODWT, "package.json"), '{ "name": "prod", "scripts": { "build": "exit 1" } }\n');
  go();
  is("a red build beside no check or test fails the close", String(RC), "1");
  has("…naming the build", OUT, "FAIL prodshared build");
  writeFileSync(join(PRODWT, "package.json"), '{ "name": "prod", "scripts": { "build": "true" } }\n');
  go();
  hasnt("a green build beside no check or test passes", OUT, "FAIL prodshared");
  has("…still naming the missing tests", OUT, "unverified prodshared — no check or test script");

  rmSync(join(PRODWT, "package.json"));
  rmSync(join(PRODWT, "src/feature.ts"));
});

test("a workbench app's build script is not run by the close", () => {
  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`));
  mkdirSync(join(WT, "apps/demo/builder"), { recursive: true });
  writeFileSync(join(WT, "apps/demo/builder/x.ts"), "export const x = 1;\n");
  writeFileSync(
    join(WT, "apps/demo/builder/package.json"),
    '{ "name": "builder", "scripts": { "check": "true", "test": "true", "build": "exit 1" } }\n',
  );
  go();
  has("an app's check and test still run", OUT, "ok demo/builder");
  hasnt("…and its build does not", OUT, "FAIL demo/builder build");
  rmSync(join(WT, "apps/demo/builder"), { recursive: true, force: true });
});

// A linked product worktree's suites run on the packages its own lockfile
// names: .agents/skills/qa/scripts/deps.ts links them first, in pass 1b and in pass 1c,
// and an install that cannot finish fails the close by the repo's name. Run on
// whatever node_modules is nearest, they would test another major. A stub npm
// installs offline (.agents/skills/qa/scripts/tests/fixtures/deps/npm-stub.ts).
test("a linked product worktree's suites run on the packages its own lockfile names", () => {
  const fix = join(dirname(SCRIPT), "../../qa/scripts/tests/fixtures/deps");
  const bin = join(TMP, "deps-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "npm"),
    `#!/bin/sh\nexec '${process.execPath}' --strip-types '${join(fix, "npm-stub.ts")}' "$@"\n`,
  );
  chmodSync(join(bin, "npm"), 0o755);
  const depsEnv = (root: string, extra: Env = {}): Env => ({
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    QA_DEPS_ROOT: join(TMP, root),
    STUB_NPM_LOG: join(TMP, "deps-npm.log"),
    ...extra,
  });
  const main = join(FAKE_HOME, "code", "linkedprod");
  mkdirSync(join(main, "src"), { recursive: true });
  git("init", "-q", "-b", "main", main);
  git("-C", main, "config", "user.email", "t@example.com");
  git("-C", main, "config", "user.name", "tester");
  copyFileSync(join(fix, "a-1.0.0", "package-lock.json"), join(main, "package-lock.json"));
  const linked = "test -L node_modules && test -f node_modules/dep-a/package.json";
  writeFileSync(
    join(main, "package.json"),
    JSON.stringify({
      name: "linkedprod",
      scripts: {
        check: linked,
        test: linked,
        // The repo's own command for its sibling suites needs the root's packages
        // (a root-installed preload, say) as well as the suite's.
        "test:siblings": `${linked} && node --experimental-strip-types --test`,
      },
    }),
  );
  // The sibling-reading suite sits in an app with a lockfile of its own, so the
  // packages it needs are the app's, not the root's.
  mkdirSync(join(main, "apps/web/site"), { recursive: true });
  writeFileSync(
    join(main, "apps/web/site/reads.test.ts"),
    `import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
function siblingFile(repo: string, relPath: string): string {
  return resolve(process.env.UPSTREAM_SHARED_DIR ?? "/nowhere", relPath);
}
test("reads: the copy matches, on the lockfile's packages", () => {
  if (!readFileSync(siblingFile("shared", "packages/z/db.ts"), "utf8").includes("SAME")) throw new Error("drifted");
  if (!existsSync("apps/web/site/node_modules/dep-a/package.json")) throw new Error("no packages linked");
});
`,
  );
  // An app of its own, with its own lockfile, whose suite runs in pass 1 (or
  // pass 2), not pass 1b.
  writeFileSync(join(main, "apps/web/site/index.ts"), "x\n");
  copyFileSync(join(fix, "a-1.0.0", "package-lock.json"), join(main, "apps/web/site/package-lock.json"));
  const appLinked = linked;
  writeFileSync(
    join(main, "apps/web/site/package.json"),
    JSON.stringify({ name: "site", scripts: { check: appLinked, test: appLinked } }),
  );
  git("-C", main, "add", "-A");
  git("-C", main, "commit", "-q", "-m", "seed");
  const wt = join(TMP, "linkedprod-wt");
  git("-C", main, "worktree", "add", "-q", "-b", `t3/${TID}-prod`, wt, "main");
  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`) + row(wt, main, `t3/${TID}-prod`));

  // Pass 1b: the worktree's own files moved.
  mkdirSync(join(wt, "src"), { recursive: true });
  writeFileSync(join(wt, "src/feature.ts"), "export const f = 1;\n");
  go(depsEnv("deps-root-fail", { STUB_NPM_MODE: "fail" }));
  is("an install that fails fails the close", String(RC), "1");
  has("…naming the repo and the install", OUT, "FAIL linkedprod deps — install failed — ");
  has("…with the rerun", OUT, `rerun: node --experimental-strip-types .agents/skills/qa/scripts/deps.ts ${wt}`);
  hasnt("…and its suites do not run on other packages", OUT, "ok linkedprod");
  go(depsEnv("deps-root"));
  has("its check and test run on the linked packages", OUT, "ok linkedprod");
  hasnt("…and pass", OUT, "FAIL linkedprod");
  ok("…through a link into the cache folder", existsSync(join(wt, "node_modules/dep-a/package.json")));

  // Pass 1c: only a file its suite reads moved, in workbench.
  rmSync(join(wt, "src/feature.ts"));
  rmSync(join(wt, "apps/web/site/node_modules"), { force: true });
  rmSync(join(wt, "node_modules"), { force: true });
  mkdirSync(join(WT, "packages/z"), { recursive: true });
  writeFileSync(join(WT, "packages/z/db.ts"), "export const DDL = `SAME`;\n");
  go(depsEnv("deps-root"));
  has(
    "a sibling-reading suite in the held worktree runs on the linked packages",
    OUT,
    "ok linkedprod (apps/web/site/reads.test.ts: reads what this thread changed)",
  );
  rmSync(join(WT, "packages/z"), { recursive: true, force: true });

  // Pass 1: only the product repo's own app moved; its suite runs on the
  // packages the root lockfile names.
  rmSync(join(wt, "apps/web/site/node_modules"));
  writeFileSync(join(wt, "apps/web/site/index.ts"), "y\n");
  go(depsEnv("deps-root"));
  has("a product repo's own app suite runs on the linked packages", OUT, "ok web/site");
  hasnt("…and passes", OUT, "FAIL web/site");
  git("-C", wt, "checkout", "-q", "--", "apps");
  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`));
});

// Without a test:siblings command a sibling-reading suite runs on its own
// packages alone: a root whose install fails does not stop it (implement-audit
// final review).
test("a sibling-reading suite in a product worktree without test:siblings needs only its own packages", () => {
  const fix = join(dirname(SCRIPT), "../../qa/scripts/tests/fixtures/deps");
  const bin = join(TMP, "deps-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "npm"),
    `#!/bin/sh\nexec '${process.execPath}' --strip-types '${join(fix, "npm-stub.ts")}' "$@"\n`,
  );
  chmodSync(join(bin, "npm"), 0o755);
  const env = (extra: Env = {}): Env => ({
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    QA_DEPS_ROOT: join(TMP, "deps-root-nosiblings"),
    STUB_NPM_LOG: join(TMP, "deps-npm.log"),
    ...extra,
  });
  const main = join(FAKE_HOME, "code", "nosiblings");
  mkdirSync(join(main, "apps/web/site"), { recursive: true });
  git("init", "-q", "-b", "main", main);
  git("-C", main, "config", "user.email", "t@example.com");
  git("-C", main, "config", "user.name", "tester");
  // The root's lockfile differs from the app's, so the root needs an install of its own.
  copyFileSync(join(fix, "a-1.0.1", "package-lock.json"), join(main, "package-lock.json"));
  writeFileSync(
    join(main, "package.json"),
    JSON.stringify({ name: "nosiblings", scripts: { check: "true", test: "true" } }),
  );
  copyFileSync(join(fix, "a-1.0.0", "package-lock.json"), join(main, "apps/web/site/package-lock.json"));
  writeFileSync(
    join(main, "apps/web/site/reads.test.ts"),
    `import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
function siblingFile(repo: string, relPath: string): string {
  return resolve(process.env.UPSTREAM_SHARED_DIR ?? "/nowhere", relPath);
}
test("reads: the copy matches, on the app's packages", () => {
  if (!readFileSync(siblingFile("shared", "packages/y2/db.ts"), "utf8").includes("SAME")) throw new Error("drifted");
  if (!existsSync("apps/web/site/node_modules/dep-a/package.json")) throw new Error("no packages linked");
});
`,
  );
  git("-C", main, "add", "-A");
  git("-C", main, "commit", "-q", "-m", "seed");
  const wt = join(TMP, "nosiblings-wt");
  git("-C", main, "worktree", "add", "-q", "-b", `t3/${TID}-nosib`, wt, "main");
  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`) + row(wt, main, `t3/${TID}-nosib`));
  // The app's folder is installed first; then every install fails, so only the root's would.
  const pre = spawnSync(
    process.execPath,
    ["--experimental-strip-types", join(dirname(SCRIPT), "../../qa/scripts/deps.ts"), join(wt, "apps/web/site")],
    {
      encoding: "utf8",
      env: { ...process.env, ...env() },
      timeout: CHILD_LIMIT_MS,
    },
  );
  is(`the app's packages install (${pre.stdout}${pre.stderr})`, String(pre.status), "0");
  mkdirSync(join(WT, "packages/y2"), { recursive: true });
  writeFileSync(join(WT, "packages/y2/db.ts"), "export const DDL = `SAME`;\n");
  go(env({ STUB_NPM_MODE: "fail" }));
  has(
    "the suite runs on its app's packages",
    OUT,
    "ok nosiblings (apps/web/site/reads.test.ts: reads what this thread changed)",
  );
  hasnt("…and the root's failing install does not stop it", OUT, "FAIL nosiblings");
  rmSync(join(WT, "packages/y2"), { recursive: true, force: true });
  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`));
});

// Another repo's test that reads a file this thread changed runs here, though
// that repo is not in the ledger: a copy of a rule held to it only by its own
// repo's tests would otherwise break at that repo's next push.
test("another repo's test that reads a file this thread changed runs, from the shared checkout", () => {
  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`));
  const SITE = join(FAKE_HOME, "code", "site");
  mkdirSync(join(SITE, "src"), { recursive: true });
  git("init", "-q", "-b", "main", SITE);
  git("-C", SITE, "config", "user.email", "t@example.com");
  git("-C", SITE, "config", "user.name", "tester");
  const reader = (file: string, call: string): string =>
    `import { test } from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
function siblingFile(repo: string, relPath: string): string {
  return resolve(process.env.UPSTREAM_SHARED_DIR ?? "/nowhere", relPath);
}
const DDL = ${call};
test("${file}: the copy matches", () => {
  if (!readFileSync(DDL, "utf8").includes("OLD")) throw new Error("the copy drifted");
});
`;
  writeFileSync(join(SITE, "src/copy.test.ts"), reader("copy", 'siblingFile("shared", "packages/x/db.ts")'));
  // A name git would C-quote without -z, and a call broken over lines.
  writeFileSync(join(SITE, "src/café.test.ts"), reader("café", 'siblingFile(\n  "shared",\n  "packages/x/db.ts",\n)'));
  writeFileSync(join(SITE, "src/other.test.ts"), reader("other", 'siblingFile("shared", "packages/y/db.ts")'));
  // A suite that needs the setup its repo's own \`test:siblings\` gives it: a
  // variable, and a preload whose quoted path holds a space.
  writeFileSync(
    join(SITE, "src/test setup.ts"),
    'if (process.env.CONTRACT_MODE === "strict") (globalThis as { siteSetup?: boolean }).siteSetup = true;\n',
  );
  writeFileSync(
    join(SITE, "src/needs-setup.test.ts"),
    reader("needs-setup", 'siblingFile("shared", "packages/x/db.ts")').replace(
      'test("needs-setup: the copy matches", () => {',
      'test("needs-setup: the copy matches", () => {\n  if (!(globalThis as { siteSetup?: boolean }).siteSetup) throw new Error("no preload");',
    ),
  );
  writeFileSync(
    join(SITE, "package.json"),
    '{ "name": "site", "scripts": { "test:siblings": "CONTRACT_MODE=strict node --import \\"./src/test setup.ts\\" --test" } }\n',
  );
  git("-C", SITE, "add", "src", "package.json");
  git("-C", SITE, "commit", "-q", "-m", "seed");
  // A reader checkout whose folder name holds a space.
  const ODD = join(FAKE_HOME, "code", "odd site");
  mkdirSync(join(ODD, "src"), { recursive: true });
  git("init", "-q", "-b", "main", ODD);
  git("-C", ODD, "config", "user.email", "t@example.com");
  git("-C", ODD, "config", "user.name", "tester");
  writeFileSync(join(ODD, "src/odd.test.ts"), reader("odd", 'siblingFile("shared", "packages/x/db.ts")'));
  git("-C", ODD, "add", "src");
  git("-C", ODD, "commit", "-q", "-m", "seed");
  // A folder under ~/code that is not a checkout is passed over.
  mkdirSync(join(FAKE_HOME, "code", "notes"), { recursive: true });
  mkdirSync(join(WT, "packages/x"), { recursive: true });

  writeFileSync(join(WT, "packages/x/db.ts"), "export const DDL = `NEW`;\n");
  go();
  is("a changed file another repo's test reads, and that test fails: the close fails", String(RC), "1");
  has(
    "naming the repo, its suite and the file it reads",
    OUT,
    "FAIL site src/copy.test.ts — it reads shared packages/x/db.ts, which this thread changed",
  );
  has("a suite git would quote, its call broken over lines, runs too", OUT, "FAIL site src/café.test.ts");
  has("with where to update the copy", OUT, `write-root.sh ${SITE}`);
  has("a checkout path holding a space is quoted", OUT, `write-root.sh '${ODD}'`);
  has(
    "a suite run without a declared script says how to give it its repo's setup",
    OUT,
    `a suite that needs odd site's setup to run names it as a "test:siblings" script in its package.json`,
  );
  has(
    "and a rerun that reads the same worktree, with the repo's own preload",
    OUT,
    `rerun: cd ${SITE} && UPSTREAM_SHARED_DIR=${WT} ${RUNNER_CMD} test:siblings -- src/copy.test.ts`,
  );
  hasnt("a suite reading a file nobody changed is not run", OUT, "other.test.ts");

  // A caller's UPSTREAM_<REPO>_DIR naming a checkout without the change is
  // overridden: the suite reads the worktree whose change selected it.
  const STALE = join(TMP, "stale-shared");
  mkdirSync(join(STALE, "packages/x"), { recursive: true });
  writeFileSync(join(STALE, "packages/x/db.ts"), "export const DDL = `OLD`;\n");
  go({ UPSTREAM_SHARED_DIR: STALE, UPSTREAM_OTHER_DIR: "/else where", UPSTREAM_THIRD_DIR: "=node" });
  has("a stale override still reads the changed file", OUT, "FAIL site src/copy.test.ts");
  has(
    "and the rerun carries every upstream the run had",
    OUT,
    `rerun: cd ${SITE} && UPSTREAM_OTHER_DIR='/else where' UPSTREAM_SHARED_DIR=${WT} UPSTREAM_THIRD_DIR='=node' ${RUNNER_CMD}`,
  );

  writeFileSync(join(WT, "packages/x/db.ts"), "export const DDL = `OLD`;\n");
  go();
  has(
    "the copy agreeing, it is ok",
    OUT,
    "ok site (src/café.test.ts, src/copy.test.ts, src/needs-setup.test.ts: reads what this thread changed)",
  );
  hasnt("and nothing fails", OUT, "FAIL site");

  rmSync(join(WT, "packages/x"), { recursive: true, force: true });

  // A rename moves the file a reader still names: the old path counts, and
  // the record digests it, so a different rename to the same bytes is not
  // stamped. A repo of its own, so the earlier cases' history is untouched.
  const UPBARE = join(TMP, "up.git");
  const UPSHARED = join(TMP, "up", "shared");
  const UPWT = join(TMP, "upwt");
  git("init", "-q", "--bare", "-b", "main", UPBARE);
  git("init", "-q", "-b", "main", UPSHARED);
  git("-C", UPSHARED, "config", "user.email", "t@example.com");
  git("-C", UPSHARED, "config", "user.name", "tester");
  mkdirSync(join(UPSHARED, "packages/x"), { recursive: true });
  writeFileSync(join(UPSHARED, "packages/x/db.ts"), "export const DDL = `OLD`;\n");
  writeFileSync(join(UPSHARED, "packages/x/twin.ts"), "export const DDL = `OLD`;\n");
  git("-C", UPSHARED, "add", "-A");
  git("-C", UPSHARED, "commit", "-q", "-m", "seed");
  git("-C", UPSHARED, "remote", "add", "origin", UPBARE);
  git("-C", UPSHARED, "push", "-q", "-u", "origin", "main");
  git("-C", UPSHARED, "worktree", "add", "-q", "-b", "t3/up", UPWT, "main");
  writeFileSync(LEDGER, row(UPWT, UPSHARED, `t3/${TID}`));
  go();
  hasnt("with the file landed and unchanged, the reader does not run", OUT, "site");
  git("-C", UPWT, "mv", "packages/x/db.ts", "packages/x/schema.ts");
  go();
  has("a rename away from the path a reader names runs that reader", OUT, "FAIL site src/copy.test.ts");
  git("-C", UPWT, "mv", "packages/x/schema.ts", "packages/x/db.ts");
  git("-C", UPWT, "mv", "packages/x/twin.ts", "packages/x/moved.ts");
  go();
  is("a rename no reader names passes", String(RC), "0");
  git("-C", UPWT, "mv", "packages/x/moved.ts", "packages/x/twin.ts");
  git("-C", UPWT, "mv", "packages/x/db.ts", "packages/x/moved.ts");
  approveLedger(E);
  const stamped = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, "--stamped"], {
    encoding: "utf8",
    env: { ...process.env, ...E },
  });
  is("renaming a different file to the same bytes is not stamped", String(stamped.status), "1");
  has("naming the old path", `${stamped.stdout}${stamped.stderr}`, "packages/x/db.ts");
  git("-C", UPWT, "mv", "packages/x/moved.ts", "packages/x/db.ts");

  // This thread holds a worktree of the reader, whose manifest declares only
  // `check`, and the shared checkout has since renamed the suite: the suite is
  // found and run in the worktree, an untracked one included.
  const SITEWT = join(TMP, "sitewt");
  git("clone", "-q", SITE, SITEWT);
  writeFileSync(join(SITEWT, "package.json"), '{ "name": "site", "scripts": { "check": "true" } }\n');
  writeFileSync(join(SITEWT, "README.md"), "moved\n");
  git("-C", SITE, "mv", "src/copy.test.ts", "src/contract.test.ts");
  git("-C", SITE, "commit", "-q", "-m", "rename the suite");
  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`) + row(SITEWT, SITE, `t3/${TID}`));
  mkdirSync(join(WT, "packages/x"), { recursive: true });
  writeFileSync(join(WT, "packages/x/db.ts"), "export const DDL = `NEW`;\n");
  go();
  has("a check-only reader worktree still has its suite run", OUT, "FAIL site src/copy.test.ts");
  has("from the worktree", OUT, `rerun: cd ${SITEWT} &&`);
  hasnt("never the shared checkout's renamed suite", OUT, "contract.test.ts");
  renameSync(join(SITEWT, "src/copy.test.ts"), join(SITEWT, "src/moved.test.ts"));
  go();
  has("an untracked suite in the reader's worktree runs", OUT, "FAIL site src/moved.test.ts");
  renameSync(join(SITEWT, "src/moved.test.ts"), join(SITEWT, "src/copy.test.ts"));
  // A reader whose own test command pass 1b ran, a command that may not run
  // the reader or may read another upstream, is still run, pinned.
  writeFileSync(join(SITEWT, "package.json"), '{ "name": "site", "scripts": { "check": "true", "test": "true" } }\n');
  go();
  has("a reader whose repo's own tests ran is still run", OUT, "FAIL site src/copy.test.ts");

  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`));
  rmSync(join(WT, "packages/x"), { recursive: true, force: true });
  go();
  hasnt("with the file unchanged, the other repo's suites do not run", OUT, "site");

  rmSync(join(FAKE_HOME, "code"), { recursive: true, force: true });
  rmSync(SITEWT, { recursive: true, force: true });
  rmSync(UPWT, { recursive: true, force: true });
  rmSync(STALE, { recursive: true, force: true });
});

// A product MONOREPO — one with an apps/ folder of its own — still runs its
// root check and test when a file outside apps/ moved: a changed root config or
// root contract test is verified here or nowhere (Contextium v9.2.0 review).
test("a product repo with apps/ runs its root check and test when a root file moved", () => {
  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`) + row(PRODWT, join(TMP, "prodshared"), `t3/${TID}`));
  mkdirSync(join(PRODWT, "apps/web/site"), { recursive: true });
  writeFileSync(join(PRODWT, "apps/web/site/index.ts"), "x\n");
  git("-C", PRODWT, "add", "apps");
  git("-C", PRODWT, "commit", "-q", "-m", "an app");
  writeFileSync(join(PRODWT, "package.json"), '{ "name": "prod", "scripts": { "check": "true", "test": "exit 1" } }\n');
  writeFileSync(join(PRODWT, "tsconfig.json"), "{}\n");
  go();
  is("a red root test in a product monorepo fails the close", String(RC), "1");
  has("naming the repo and the half", OUT, "FAIL prodshared test");
  rmSync(join(PRODWT, "tsconfig.json"));
  // An app file whose app has no suite of its own is the root's to test: with
  // the root suite committed, only the app file moves.
  git("-C", PRODWT, "add", "package.json");
  git("-C", PRODWT, "commit", "-q", "-m", "root suite");
  writeFileSync(join(PRODWT, "apps/web/site/index.ts"), "y\n");
  go();
  is("a change only in an app with no suite of its own runs the root suite", String(RC), "1");
  has("…naming the repo and the half", OUT, "FAIL prodshared test");
  git("-C", PRODWT, "checkout", "-q", "--", "apps");
  // An app manifest that declares no test is not a suite of its own either.
  writeFileSync(join(PRODWT, "apps/web/site/package.json"), '{ "name": "site", "scripts": { "build": "true" } }\n');
  git("-C", PRODWT, "add", "apps/web/site/package.json");
  git("-C", PRODWT, "commit", "-q", "-m", "an app manifest with no test");
  writeFileSync(join(PRODWT, "apps/web/site/index.ts"), "z\n");
  go();
  is("an app whose manifest declares no test leaves the root suite to run", String(RC), "1");
  has("…naming the repo and the half", OUT, "FAIL prodshared test");
  git("-C", PRODWT, "checkout", "-q", "--", "apps");
  // The app a file belongs to is the one pass 1 picks, its nearest manifest: a
  // build-only tool inside a tested app is not covered by the app's test.
  writeFileSync(join(PRODWT, "apps/web/site/package.json"), '{ "name": "site", "scripts": { "test": "true" } }\n');
  mkdirSync(join(PRODWT, "apps/web/site/tool"), { recursive: true });
  writeFileSync(join(PRODWT, "apps/web/site/tool/package.json"), '{ "name": "tool", "scripts": { "build": "true" } }\n');
  writeFileSync(join(PRODWT, "apps/web/site/tool/index.ts"), "t\n");
  git("-C", PRODWT, "add", "apps");
  git("-C", PRODWT, "commit", "-q", "-m", "a tool inside the app");
  writeFileSync(join(PRODWT, "apps/web/site/tool/index.ts"), "u\n");
  go();
  is("a file under a build-only nested manifest leaves the root suite to run", String(RC), "1");
  has("…naming the repo and the half", OUT, "FAIL prodshared test");
  git("-C", PRODWT, "checkout", "-q", "--", "apps");
  git("-C", PRODWT, "rm", "-q", "-r", "apps/web/site/tool");
  // A check-only manifest beside *.test.ts files: the app pass runs only its
  // check script, so those files are no suite of the app's own and the root
  // suite must still run.
  writeFileSync(join(PRODWT, "apps/web/site/package.json"), '{ "name": "site", "scripts": { "check": "true" } }\n');
  writeFileSync(join(PRODWT, "apps/web/site/a.test.ts"), 'import { test } from "node:test";\ntest("a", () => {});\n');
  git("-C", PRODWT, "add", "apps/web/site");
  git("-C", PRODWT, "commit", "-q", "-m", "a check-only app with test files");
  writeFileSync(join(PRODWT, "apps/web/site/index.ts"), "w\n");
  go();
  is("a check-only app with test files leaves the root suite to run", String(RC), "1");
  has("…naming the repo and the half", OUT, "FAIL prodshared test");
  git("-C", PRODWT, "checkout", "-q", "--", "apps");
  git("-C", PRODWT, "rm", "-q", "apps/web/site/a.test.ts");
  git("-C", PRODWT, "rm", "-q", "apps/web/site/package.json");
  git("-C", PRODWT, "commit", "-q", "-m", "no app manifest");
  git("-C", PRODWT, "rm", "-q", "package.json");
  git("-C", PRODWT, "commit", "-q", "-m", "no root suite");
  rmSync(join(PRODWT, "apps"), { recursive: true, force: true });
  git("-C", PRODWT, "rm", "-q", "-r", "--cached", "apps");
  git("-C", PRODWT, "commit", "-q", "-m", "no app");
});

// A product monorepo whose moved files are all in apps with suites of their
// own still builds its root: the app's tests passing proves nothing about the
// root's bundle. Its own repo, so only the app file moves: the
// root's suite (red here) stays skipped, and the root's manifest is committed
// on the trunk and merged in, never a moved file of this branch.
test("a product repo with apps/ builds its root when only an app with its own suite moved", () => {
  const mono = mkdtempSync(join(TMP, "prodmono-"));
  const shared = join(mono, "prodmono");
  const wt = join(mono, "wt");
  const repo = "prodmono";
  git("init", "-q", "-b", "main", shared);
  git("-C", shared, "config", "user.email", "t@example.com");
  git("-C", shared, "config", "user.name", "tester");
  mkdirSync(join(shared, "apps/web/site"), { recursive: true });
  writeFileSync(join(shared, "apps/web/site/index.ts"), "x\n");
  writeFileSync(
    join(shared, "apps/web/site/package.json"),
    '{ "name": "site", "scripts": { "check": "true", "test": "true" } }\n',
  );
  const root = (scripts: string): void => {
    writeFileSync(join(shared, "package.json"), scripts);
    git("-C", shared, "add", "-A");
    git("-C", shared, "commit", "-q", "-m", "root manifest");
    git("-C", wt, "merge", "-q", "--ff-only", "main");
  };
  writeFileSync(
    join(shared, "package.json"),
    '{ "name": "prod", "scripts": { "check": "true", "test": "exit 1", "build": "exit 1" } }\n',
  );
  git("-C", shared, "add", "-A");
  git("-C", shared, "commit", "-q", "-m", "an app with its own suite, a red root build and test");
  git("-C", shared, "worktree", "add", "-q", "-b", `t3/${TID}-mono`, wt, "main");
  // This repo alone: the shared worktree carries other cases' red units.
  writeFileSync(LEDGER, row(wt, shared, `t3/${TID}-mono`));

  writeFileSync(join(wt, "apps/web/site/index.ts"), "y\n");
  go();
  is("a red root build fails the close though only the app moved", String(RC), "1");
  has("…naming the build", OUT, `FAIL ${repo} build`);
  hasnt("…while the root's own red suite stays skipped", OUT, `FAIL ${repo} test`);

  git("-C", wt, "checkout", "-q", "--", "apps");
  root("{ not json\n");
  writeFileSync(join(wt, "apps/web/site/index.ts"), "z\n");
  go();
  is("an unparseable root manifest fails the close though only the app moved", String(RC), "1");
  has("…naming the build and the manifest", OUT, `FAIL ${repo} build — `);

  git("-C", wt, "checkout", "-q", "--", "apps");
  root('{ "name": "prod", "scripts": { "check": "true", "test": "exit 1", "build": "true" } }\n');
  writeFileSync(join(wt, "apps/web/site/index.ts"), "w\n");
  go();
  is(`a green root build passes the close (${OUT})`, String(RC), "0");
  hasnt("…with no FAIL for the repo", OUT, `FAIL ${repo}`);
  has("…and the root is reported ok", OUT, `ok ${repo}`);

  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`));
  rmSync(mono, { recursive: true, force: true });
});

// One app name in two repos is two apps. With apps/web/site changed in the
// workbench AND in a product repo, keying pass 1 by the name alone ran only the
// workbench's, and the product root then skipped its own suite on the grounds
// that the app's had run — so the product app's red test never ran and its
// content got a passing stamp (Contextium v9.2.0 review).
test("an app name changed in two repos verifies each repo's app", () => {
  writeFileSync(LEDGER, row(WT, join(TMP, "shared"), `t3/${TID}`) + row(PRODWT, join(TMP, "prodshared"), `t3/${TID}`));
  mkdirSync(join(PRODWT, "apps/web/site"), { recursive: true });
  writeFileSync(join(PRODWT, "apps/web/site/package.json"), '{ "name": "site", "scripts": { "test": "exit 1" } }\n');
  writeFileSync(join(PRODWT, "apps/web/site/index.ts"), "x\n");
  git("-C", PRODWT, "add", "apps");
  git("-C", PRODWT, "commit", "-q", "-m", "a red app");
  mkdirSync(join(WT, "apps/web/site"), { recursive: true });
  writeFileSync(join(WT, "apps/web/site/package.json"), '{ "name": "site", "scripts": { "test": "true" } }\n');
  writeFileSync(join(PRODWT, "apps/web/site/index.ts"), "y\n");
  go();
  is("the product repo's red app fails the close", String(RC), "1");
  has("…naming the app and the half", OUT, "FAIL web/site test");
  has(
    "…with the rerun command in the product worktree",
    OUT,
    `rerun: cd ${PRODWT}/apps/web/site && ${RUNNER_CMD} test`,
  );
  has(
    "…logged apart from the workbench app of the same name",
    OUT,
    `log: ${join(LEDGER_DIR, "verify", `${basename(PRODWT)}-${createHash("sha256").update(PRODWT).digest("hex").slice(0, 12)}`, "web-site-test.log")}`,
  );
  rmSync(join(WT, "apps/web"), { recursive: true, force: true });
  git("-C", PRODWT, "checkout", "-q", "--", "apps");
  git("-C", PRODWT, "rm", "-q", "-r", "apps");
  git("-C", PRODWT, "commit", "-q", "-m", "no app");
});

// Logs were kept apart by the worktree's folder name, so two product repos
// whose worktrees share a basename (every T3 worktree of a repo is named for its
// thread) wrote one log and the second FAIL line pointed at the third repo's
// output (Contextium v9.2.0 review). Each worktree's logs sit under its full path.
test("three repos each holding a red web/site keep three logs", () => {
  const repos = [join(TMP, "one", "repo"), join(TMP, "two", "repo")];
  for (const [i, dir] of repos.entries()) {
    mkdirSync(join(dir, "apps/web/site"), { recursive: true });
    git("init", "-q", "-b", "main", dir);
    git("-C", dir, "config", "user.email", "t@example.com");
    git("-C", dir, "config", "user.name", "tester");
    writeFileSync(
      join(dir, "apps/web/site/package.json"),
      `{ "name": "site", "scripts": { "test": "echo product-${i}; exit 1" } }\n`,
    );
    writeFileSync(join(dir, "apps/web/site/index.ts"), "x\n");
    git("-C", dir, "add", "-A");
    git("-C", dir, "commit", "-q", "-m", "a red app");
    writeFileSync(join(dir, "apps/web/site/index.ts"), "y\n");
  }
  mkdirSync(join(WT, "apps/web/site/src"), { recursive: true });
  writeFileSync(
    join(WT, "apps/web/site/package.json"),
    '{ "name": "site", "scripts": { "test": "echo workbench; exit 1" } }\n',
  );
  writeFileSync(join(WT, "apps/web/site/src/index.ts"), "x\n");
  writeFileSync(
    LEDGER,
    row(WT, join(TMP, "shared"), `t3/${TID}`) +
      row(repos[0] as string, join(TMP, "one-shared"), `t3/${TID}`) +
      row(repos[1] as string, join(TMP, "two-shared"), `t3/${TID}`),
  );
  go();
  is("the three red apps fail the close", String(RC), "1");
  const logs = [...OUT.matchAll(/log: (.+web-site-test\.log)/g)].map((m) => m[1] as string);
  is("three FAIL lines name a log each", String(logs.length), "3");
  is("…three different logs", String(new Set(logs).size), "3");
  for (const [log, want] of [
    [logs[0], "workbench"],
    [logs[1], "product-0"],
    [logs[2], "product-1"],
  ] as const)
    has(`${log} holds its own repo's output`, readFileSync(log ?? "", "utf8"), want);
  rmSync(join(WT, "apps/web"), { recursive: true, force: true });
});

// ── The record and --stamped ──────────────────────────────────────────────
//
// land.ts refuses to commit unless the last verify passed on the content every
// worktree holds now. Its own fixture and thread, so the
// shared one above is not disturbed: a workbench-shaped worktree whose ledger
// row names a real shared checkout, for the backstop case.
test("the record and --stamped", () => {
  const R = join(TMP, "stamp");
  const RHOME = join(R, "home");
  const RTID = "abcdabcd-1111-2222-3333-777777777777";
  const RSTATE = join(RHOME, ".cache/workbench/threads", RTID);
  const RECORD = join(RSTATE, "verified");
  const RBARE = join(R, "origin.git");
  const RSHARED = join(R, "shared");
  const RWT = join(R, "wt");
  mkdirSync(RSTATE, { recursive: true });
  git("init", "-q", "--bare", "-b", "main", RBARE);
  git("init", "-q", "-b", "main", RSHARED);
  git("-C", RSHARED, "config", "user.email", "t@example.com");
  git("-C", RSHARED, "config", "user.name", "tester");
  const put = (rel: string, text: string, root = RWT): void => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put("apps/health/rapp/package.json", '{ "name": "rapp", "scripts": { "check": "true", "test": "true" } }\n', RSHARED);
  put("apps/health/rapp/src/index.ts", "// code\n", RSHARED);
  put("apps/health/rimp/package.json", '{ "name": "rimp", "scripts": { "check": "true", "test": "true" } }\n', RSHARED);
  put("apps/health/rimp/src/index.ts", 'import "../../../../integrations/rint/x.ts";\n', RSHARED);
  put("integrations/rint/x.ts", "export const x = 1;\n", RSHARED);
  put("packages/.keep", "\n", RSHARED);
  put(".agents/skills/alpha/README.md", "# alpha\n", RSHARED);
  git("-C", RSHARED, "add", "-A");
  git("-C", RSHARED, "commit", "-q", "-m", "seed");
  git("-C", RSHARED, "remote", "add", "origin", RBARE);
  git("-C", RSHARED, "push", "-q", "-u", "origin", "main");
  git("-C", RSHARED, "worktree", "add", "-q", "-b", "t3code/stamp", RWT, "main");
  writeFileSync(join(RSTATE, "worktrees"), row(RWT, RSHARED, "t3code/stamp"));

  const env: Env = { HOME: RHOME, WORKBENCH_THREAD_ID: RTID, VERIFY_RUNNER: RUNNER_CMD };
  const verify = (): Run => runWith(env);
  const stamp = (): Run => {
    const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, "--stamped"], {
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
    return { OUT: `${r.stdout ?? ""}${r.stderr ?? ""}`.replace(/\n+$/, ""), RC: r.status ?? -1 };
  };

  let s = stamp();
  is("nothing changed at all: --stamped exits 0", String(s.RC), "0");
  ok("…with no record needed", !existsSync(RECORD));

  put("apps/health/rapp/src/index.ts", "// edited\n");
  s = stamp();
  is("a change verify never saw is not stamped", String(s.RC), "1");
  has("…and says verify never ran", s.OUT, `verify: ${RWT}: verify never ran on this worktree`);

  let v = verify();
  is("verify passes", String(v.RC), "0");
  const rec = JSON.parse(readFileSync(RECORD, "utf8"));
  is("the record reads pass", rec.result, "pass");
  is("…with one entry per worktree, keyed by its repo", Object.keys(rec.repos).join(","), RSHARED);
  ok("…holding a digest of the changed path", typeof rec.repos[RSHARED]["apps/health/rapp/src/index.ts"] === "string");
  s = stamp();
  is("--stamped exits 0 right after a pass", String(s.RC), "0");

  put("apps/health/rapp/src/index.ts", "// edited again\n");
  s = stamp();
  is("an edit after the pass is not stamped", String(s.RC), "1");
  has(
    "…and the changed path is named",
    s.OUT,
    `verify: ${RWT}: changed since verify passed: apps/health/rapp/src/index.ts`,
  );

  put("apps/health/rapp/src/other.ts", "// new\n");
  s = stamp();
  has("a new untracked file is named too", s.OUT, "apps/health/rapp/src/other.ts");
  rmSync(join(RWT, "apps/health/rapp/src/other.ts"));

  v = verify();
  is("verify passes again", String(v.RC), "0");
  put("journal/2026-10-23/0900-x.md", "entry\n");
  put("knowledge/notes/x.md", "fact\n");
  put("projects/ai/2026-01-01_p/README.md", "readme\n");
  put("projects/ai/2026-01-01_p/ROADMAP.md", "roadmap\n");
  s = stamp();
  is("the records /close writes after verify do not stale it", String(s.RC), "0");
  put("projects/ai/2026-01-01_p/specs/001-x/spec.md", "spec\n");
  s = stamp();
  is("a spec written after verify does", String(s.RC), "1");
  rmSync(join(RWT, "projects"), { recursive: true, force: true });
  rmSync(join(RWT, "journal"), { recursive: true, force: true });
  rmSync(join(RWT, "knowledge"), { recursive: true, force: true });

  // The importer fallback: only an integration moved, so its importing app ran.
  git("-C", RWT, "checkout", "-q", "--", "apps");
  put("integrations/rint/x.ts", "export const x = 2;\n");
  v = verify();
  has("an integration-only change verifies its importer", v.OUT, "ok health/rimp");
  is("…and passes", String(stamp().RC), "0");
  put("integrations/rint/x.ts", "export const x = 3;\n");
  s = stamp();
  is("an integration edited after its importer passed is refused", String(s.RC), "1");
  has("…naming the integration", s.OUT, "integrations/rint/x.ts");
  git("-C", RWT, "checkout", "-q", "--", "integrations");

  // A unit with no suites is unverified, which is not a failure.
  put(".agents/skills/alpha/notes.md", "notes\n");
  v = verify();
  has("a skill folder with no suites is unverified", v.OUT, "unverified .agents/skills/alpha — no test suites");
  is("…the record still reads pass", JSON.parse(readFileSync(RECORD, "utf8")).result, "pass");

  // Every unit ok, but the shared-checkout backstop failed.
  put(".agents/skills/stray.md", "stray\n", RSHARED);
  v = verify();
  is("the backstop fails the run", String(v.RC), "1");
  is("…so the record reads fail", JSON.parse(readFileSync(RECORD, "utf8")).result, "fail");
  s = stamp();
  is("a failed run is not stamped", String(s.RC), "1");
  has("…and says the last run failed", s.OUT, `verify: ${RWT}: the last run failed`);
  rmSync(join(RSHARED, ".agents/skills/stray.md"));

  // A red test half.
  put("apps/health/rapp/package.json", '{ "name": "rapp", "scripts": { "check": "true", "test": "exit 1" } }\n');
  v = verify();
  is("a red app fails the run", String(v.RC), "1");
  has("…and --stamped says so", stamp().OUT, "the last run failed");
  git("-C", RWT, "checkout", "-q", "--", "apps");

  // A run that halted before its end leaves `incomplete`, never the pass the
  // run before it wrote: here the changed-file listing fails mid-run.
  is("a green run first", String(verify().RC), "0");
  const bin = join(R, "failgit-bin");
  mkdirSync(bin, { recursive: true });
  const realGit = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(
    join(bin, "git"),
    `#!/usr/bin/env bash\ncase " $* " in *" ls-files -z --others "*) echo "fatal: index file corrupt" >&2; exit 128 ;; esac\nexec "${realGit}" "$@"\n`,
    { mode: 0o755 },
  );
  v = runWith({ ...env, PATH: `${bin}:${process.env.PATH ?? ""}` });
  ok(`then a run that halts (got ${v.RC})`, v.RC !== 0);
  is("…leaves the record incomplete", JSON.parse(readFileSync(RECORD, "utf8")).result, "incomplete");
  has("…which is not stamped", stamp().OUT, "the last run did not finish");

  // Back to nothing changed: no stamp is needed whatever the record says.
  rmSync(join(RWT, ".agents/skills/alpha/notes.md"));
  is("a worktree back at the trunk needs no stamp", String(stamp().RC), "0");

  // A COMMITTED change, with origin/main not yet a local ref (origin/HEAD
  // names it; only a fetch creates it): verify fetches it, as land.ts does,
  // rather than seeing only the uncommitted half of the thread's work.
  put("apps/health/rapp/src/committed.ts", "// committed\n");
  git("-C", RWT, "add", "apps");
  git("-C", RWT, "commit", "-q", "-m", "committed early");
  git("-C", RSHARED, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git("-C", RSHARED, "update-ref", "-d", "refs/remotes/origin/main");
  v = verify();
  has("a committed change is verified with the trunk ref absent", v.OUT, "ok health/rapp");
  ok(
    "…and is in the record",
    "apps/health/rapp/src/committed.ts" in JSON.parse(readFileSync(RECORD, "utf8")).repos[RSHARED],
  );
});

// ── The review receipt at verification ──────────────────────────────────────
//
// Reviewed code lands only on an independent review of the content as it is
// now, in every thread: one that never ran /implement needs its standalone
// /implement-audit receipt like a build does. The
// receipt is made the way validate.ts makes it — audit-dedupe.ts begin, the
// reviewer's framed result, finish — with a written result standing in for the
// vendor. This case makes its own receipts, so its runs skip the suite's.
test("the review receipt at verification", () => {
  const R = join(TMP, "receipt");
  const RHOME = join(R, "home");
  const RTID = "cdcdcdcd-1111-2222-3333-888888888888";
  const RSTATE = join(RHOME, ".cache/workbench/threads", RTID);
  const RBARE = join(R, "origin.git");
  const RSHARED = join(R, "shared");
  const RWT = join(R, "wt");
  const AUDIT = join(dirname(SCRIPT), "../../implement-audit/scripts/audit-dedupe.ts");
  mkdirSync(RSTATE, { recursive: true });
  git("init", "-q", "--bare", "-b", "main", RBARE);
  git("init", "-q", "-b", "main", RSHARED);
  git("-C", RSHARED, "config", "user.email", "t@example.com");
  git("-C", RSHARED, "config", "user.name", "tester");
  const put = (rel: string, text: string, root = RWT): void => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put(".agents/skills/demo/x.ts", "export const x = 1;\n", RSHARED);
  put("projects/ai/p/README.md", "# p\n", RSHARED);
  put("apps/.keep", "\n", RSHARED);
  put("integrations/.keep", "\n", RSHARED);
  put("packages/.keep", "\n", RSHARED);
  git("-C", RSHARED, "add", "-A");
  git("-C", RSHARED, "commit", "-q", "-m", "seed");
  git("-C", RSHARED, "remote", "add", "origin", RBARE);
  git("-C", RSHARED, "push", "-q", "-u", "origin", "main");
  git("-C", RSHARED, "worktree", "add", "-q", "-b", "t3code/receipt", RWT, "main");
  writeFileSync(join(RSTATE, "worktrees"), row(RWT, RSHARED, "t3code/receipt"));
  const env: Env = { HOME: RHOME, WORKBENCH_THREAD_ID: RTID, VERIFY_RUNNER: RUNNER_CMD };
  const both = (r: ReturnType<typeof spawnSync>): Run => ({
    OUT: `${r.stdout ?? ""}${r.stderr ?? ""}`.replace(/\n+$/, ""),
    RC: r.status ?? -1,
  });
  const stamp = (): Run =>
    both(
      spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, "--stamped"], {
        encoding: "utf8",
        env: { ...process.env, ...env },
      }),
    );
  const audit = (...args: string[]): Run =>
    both(
      spawnSync(process.execPath, ["--experimental-strip-types", AUDIT, ...args], {
        encoding: "utf8",
        env: { ...process.env, HOME: RHOME, CODE_REVIEW_LOOP_ID: RTID, CODE_REVIEW_ROUND_STATE_DIR: join(R, "rounds") },
      }),
    );
  const REPORT = join(RWT, "projects/ai/p/specs/001-x/report.md");
  const block = JSON.stringify({
    base: "HEAD",
    scope: ".agents/skills/demo",
    entryPoints: [{ id: "E1", path: ".agents/skills/demo/x.ts" }],
    dependencies: [],
    claims: [{ id: "C1", claim: "x is 2", inapplicable: "a constant" }],
  });
  const report = (): void =>
    put(
      "projects/ai/p/specs/001-x/report.md",
      `# r\n<!-- review-coverage:v1 -->\n${block}\n<!-- /review-coverage -->\n`,
    );

  const runV = (e: Env): Run => runWith(e, undefined, { receipt: false });
  put(".agents/skills/demo/x.ts", "export const x = 2;\n");
  let v = runV(env);
  is("an ad-hoc change needs a review", String(v.RC), "1");
  has(
    "…naming the source and the recovery",
    v.OUT,
    `FAIL review: ${RWT}: no review receipt for changed source (.agents/skills/demo/x.ts) — run /implement-audit, or land under the user's "Land without review" waiver`,
  );
  const adhocTree = (() => {
    const idx = join(R, "adhoc-index");
    const ienv = { ...process.env, GIT_INDEX_FILE: idx };
    spawnSync("git", ["-C", RWT, "read-tree", "HEAD"], { env: ienv });
    spawnSync("git", ["-C", RWT, "add", "-A"], { env: ienv });
    const t = (spawnSync("git", ["-C", RWT, "write-tree"], { env: ienv, encoding: "utf8" }).stdout ?? "").trim();
    rmSync(idx, { force: true });
    return t;
  })();
  const adhocBegin = audit(
    "begin",
    "--repo",
    RWT,
    "--tree",
    adhocTree,
    "--mode",
    "range",
    "--bucket",
    "build",
    "--base",
    "HEAD",
    "--scope",
    ".agents/skills/demo",
  );
  has("a standalone review is asked for", adhocBegin.OUT, "RECEIPT=review");
  const adhocResult = join(R, "adhoc-result.json");
  writeFileSync(adhocResult, JSON.stringify({ vendor: "codex/gpt-5", findings: [], coverage: [] }));
  has("…and approves", audit("finish", "--repo", RWT, "--rc", "0", "--result", adhocResult).OUT, "APPROVED=1");
  v = runV(env);
  is("an ad-hoc change passes once a receipt approves its content", String(v.RC), "0");
  has("…naming the receipt", v.OUT, `ok review: ${RWT}: receipt from codex/gpt-5 covers this content`);
  // The report-bound half below starts from a thread with no review state.
  rmSync(join(RSTATE, "review.json"));
  rmSync(join(R, "rounds"), { recursive: true, force: true });

  report();
  v = runV(env);
  is("a report carrying a coverage block, and no receipt, fails", String(v.RC), "1");
  has(
    "…naming the unreviewed source",
    v.OUT,
    `FAIL review: ${RWT}: no review receipt for changed source (.agents/skills/demo/x.ts)`,
  );
  const beforeLanding = runV({
    ...env,
    CLOSE_REVIEW_OVERRIDDEN_BY: `"Fix the bugs and run one final review, then land." — Taylor, 2026-11-26`,
  });
  is("a final review request cannot override a missing receipt", String(beforeLanding.RC), "1");
  has("…the receipt still holds the close", beforeLanding.OUT, "FAIL review:");

  const begin = audit(
    "begin",
    "--repo",
    RWT,
    "--tree",
    "t0",
    "--mode",
    "range",
    "--bucket",
    "build",
    "--base",
    "HEAD",
    "--scope",
    ".agents/skills/demo",
    "--report",
    REPORT,
  );
  is("the attempt is recorded", String(begin.RC), "0");
  has("…and the review is asked for", begin.OUT, "RECEIPT=review");
  v = runV(env);
  is("an attempt with no result is not a review", String(v.RC), "1");
  has("…and says so", v.OUT, "the last review attempt did not complete");
  const result = join(R, "result.json");
  writeFileSync(
    result,
    JSON.stringify({
      vendor: "grok/grok-4",
      findings: ["[nit] tidy"],
      coverage: [
        { id: "E1", status: "checked", evidence: ["x.ts:1"] },
        { id: "C1", status: "checked", evidence: ["read"] },
      ],
    }),
  );
  const fin = audit("finish", "--repo", RWT, "--rc", "0", "--result", result);
  has("a clean framed result approves", fin.OUT, "APPROVED=1");
  v = runV(env);
  is("verify passes on the reviewed content", String(v.RC), "0");
  has("…and names the receipt", v.OUT, `ok review: ${RWT}: receipt from grok/grok-4 covers this content`);
  is("--stamped agrees", String(stamp().RC), "0");

  put("journal/2026-11-03/0900-x.md", "entry\n");
  is("a record written afterwards does not stale the receipt", String(stamp().RC), "0");

  put(".agents/skills/demo/x.ts", "export const x = 3;\n");
  let s = stamp();
  is("a source edit after the review is refused", String(s.RC), "1");
  has("…naming it", s.OUT, `verify: review: ${RWT}: changed since the review: .agents/skills/demo/x.ts`);
  put(".agents/skills/demo/x.ts", "export const x = 2;\n");
  is("restoring the reviewed bytes recovers", String(stamp().RC), "0");

  // Git's merge scratch file comes and goes while a merge runs.
  put(".merge_file_67RGsD", "ours\n");
  is("a scratch file after the pass leaves the stamp passing", String(stamp().RC), "0");
  v = runV(env);
  is("…and verify itself", String(v.RC), "0");
  rmSync(join(RWT, ".merge_file_67RGsD"));
  is("one present at the pass and then gone leaves it passing too", String(stamp().RC), "0");
  put(".merge_file_67RGsD", "ours\n");
  put(".agents/skills/demo/new.ts", "export const n = 1;\n");
  s = stamp();
  is("a real new file beside one is refused", String(s.RC), "1");
  has("…naming it", s.OUT, ".agents/skills/demo/new.ts");
  ok(`…and not the scratch file: ${s.OUT}`, !s.OUT.includes(".merge_file_"));
  rmSync(join(RWT, ".merge_file_67RGsD"));
  rmSync(join(RWT, ".agents/skills/demo/new.ts"));
  is("with both gone the stamp passes", String(stamp().RC), "0");

  rmSync(REPORT);
  s = stamp();
  is("deleting the report does not drop the obligation", String(s.RC), "1");
  has("…it names the missing report", s.OUT, "is missing");
  report();
  const state = join(RSTATE, "review.json");
  const saved = readFileSync(state, "utf8");
  rmSync(state);
  s = stamp();
  is("deleting the receipt state, with the report present, still refuses", String(s.RC), "1");
  has("…as no receipt", s.OUT, "no review receipt for changed source");
  writeFileSync(state, "{not json");
  s = stamp();
  is("unreadable state refuses rather than reading as no review", String(s.RC), "1");
  has("…and says it is unreadable", s.OUT, "could not be read");
  writeFileSync(state, saved);
  is("the restored state passes again", String(stamp().RC), "0");

  const reviewer = JSON.parse(saved).repos[realpathSync(RWT)].receipt.reviewer;
  is("the receipt records the answering reviewer", reviewer, "grok/grok-4");
});

// ── The calling thread reviews and closes under one id ──
//
// A review command runs in the thread that will close the work, never in a
// stand-by child, and in a worktree several T3 threads share the close must
// read the receipt under the id that wrote it. The caller passes its own T3 id
// as both the audit owner (CODE_REVIEW_LOOP_ID) and the executing thread
// (WORKBENCH_THREAD_ID) to the real validate.ts, then the same
// WORKBENCH_THREAD_ID to verify.ts. Another thread sharing the worktree, with a
// ledger naming the same content, neither borrows nor resets that receipt.
test("the calling thread's own id writes the receipt verify and the landing reader read", () => {
  const R = join(TMP, "same-caller");
  const RHOME = join(R, "home");
  const T3HOME = join(R, "t3");
  const CLOSER = "abababab-1111-2222-3333-121212121212";
  const OTHER = "cdcdcdcd-1111-2222-3333-343434343434";
  const RBARE = join(R, "origin.git");
  const RSHARED = join(R, "shared");
  const RWT = join(R, "wt");
  const AUDIT = join(dirname(SCRIPT), "../../implement-audit/scripts/audit-dedupe.ts");
  const THREAD = join(dirname(SCRIPT), "thread.ts");
  const VALIDATE = join(dirname(SCRIPT), "../../implement/scripts/validate.ts");
  git("init", "-q", "--bare", "-b", "main", RBARE);
  git("init", "-q", "-b", "main", RSHARED);
  git("-C", RSHARED, "config", "user.email", "t@example.com");
  git("-C", RSHARED, "config", "user.name", "tester");
  const put = (rel: string, text: string, root = RWT): void => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put(".agents/skills/demo/x.ts", "export const x = 1;\n", RSHARED);
  for (const keep of ["apps/.keep", "integrations/.keep", "packages/.keep"]) put(keep, "\n", RSHARED);
  git("-C", RSHARED, "add", "-A");
  git("-C", RSHARED, "commit", "-q", "-m", "seed");
  git("-C", RSHARED, "remote", "add", "origin", RBARE);
  git("-C", RSHARED, "push", "-q", "-u", "origin", "main");
  git("-C", RSHARED, "worktree", "add", "-q", "-b", "t3code/shared", RWT, "main");
  for (const tid of [CLOSER, OTHER]) {
    const state = join(RHOME, ".cache/workbench/threads", tid);
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "worktrees"), row(RWT, RSHARED, "t3code/shared"));
  }
  // Two T3 threads on the one worktree: cwd alone cannot say which is calling.
  mkdirSync(join(T3HOME, "userdata"), { recursive: true });
  const seed = spawnSync(
    process.execPath,
    [
      "--disable-warning=ExperimentalWarning",
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("create table orchestration_v2_projection_threads(thread_id text, title text, created_at text, deleted_at text, payload_json text)");
for (const id of process.argv.slice(3)) db.prepare("insert into orchestration_v2_projection_threads values (?, 'fixture', '2026-12-11T00:00:00Z', null, ?)").run(id, JSON.stringify({ worktreePath: process.argv[2], branch: "t3code/shared" }));
db.close();`,
      join(T3HOME, "userdata/statev2.sqlite"),
      realpathSync(RWT),
      CLOSER,
      OTHER,
    ],
    { encoding: "utf8" },
  );
  is("the T3 fixture is written", `${seed.status}${seed.stderr}`, "0");

  // A reviewer stand-in that records the identity it was run under, takes the
  // snapshot validate.ts asks for, and answers clean in receipt mode.
  const CALLS = join(R, "reviewer-calls.log");
  const REVIEWER = join(R, "reviewer.ts");
  writeFileSync(
    REVIEWER,
    `import { appendFileSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
const repo = process.env.CODEX_REVIEW_REPO ?? "";
if (process.argv[2] === "--snapshot") {
  const idx = ${JSON.stringify(join(R, "snap-index"))};
  const env = { ...process.env, GIT_INDEX_FILE: idx };
  spawnSync("git", ["-C", repo, "read-tree", "HEAD"], { env });
  spawnSync("git", ["-C", repo, "add", "-A"], { env });
  const tree = spawnSync("git", ["-C", repo, "write-tree"], { env, encoding: "utf8" }).stdout.trim();
  rmSync(idx, { force: true });
  process.stdout.write(tree + "\\n");
  process.exit(0);
}
appendFileSync(${JSON.stringify(CALLS)}, \`owner=\${process.env.CODE_REVIEW_LOOP_ID} executor=\${process.env.WORKBENCH_THREAD_ID}\\n\`);
if (process.env.CODE_REVIEW_RESULT_FILE)
  writeFileSync(process.env.CODE_REVIEW_RESULT_FILE, JSON.stringify({ vendor: "grok/stub", attempt: 1, findings: [], coverage: [] }) + "\\n");
process.stdout.write("NO_FINDINGS\\n");
`,
  );
  const NOOP = join(R, "noop.ts");
  writeFileSync(NOOP, "process.exit(0);\n");
  const base: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: RHOME,
    T3CODE_HOME: T3HOME,
    CLAUDE_CODE_SESSION_ID: "",
    CLAUDE_SESSION_ID: "",
    T3CODE_THREAD_ID: "",
    CODE_REVIEW_LOOP_ID: "",
    WORKBENCH_THREAD_ID: "",
    VERIFY_RUNNER: RUNNER_CMD,
  };
  const both = (r: ReturnType<typeof spawnSync>): Run => ({
    OUT: `${r.stdout ?? ""}${r.stderr ?? ""}`.replace(/\n+$/, ""),
    RC: r.status ?? -1,
  });
  const node = (script: string, args: string[], env: NodeJS.ProcessEnv): Run =>
    both(
      spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], {
        encoding: "utf8",
        env,
        cwd: RWT,
        timeout: CHILD_LIMIT_MS,
      }),
    );
  const as = (tid: string): NodeJS.ProcessEnv => ({ ...base, WORKBENCH_THREAD_ID: tid });

  // The shared worktree names no one thread until the caller says which it is.
  const ambiguous = node(THREAD, ["--id", "--require-unique"], base);
  is("a shared worktree alone names no review identity", String(ambiguous.RC), "2");
  has("…and says to pass the executing thread", ambiguous.OUT, "WORKBENCH_THREAD_ID");
  is("thread.ts --id answers with the caller's own id", node(THREAD, ["--id"], as(CLOSER)).OUT, CLOSER);
  is(
    "…which T3 knows, on this worktree",
    realpathSync(node(THREAD, ["--worktree"], as(CLOSER)).OUT),
    realpathSync(RWT),
  );

  put(".agents/skills/demo/x.ts", "export const x = 2;\n");
  const review = node(
    VALIDATE,
    ["--repo", RWT, "--phase", "review", "--base", "HEAD", "--head", "HEAD", "--scope", ".agents/skills/demo"],
    {
      ...as(CLOSER),
      CODE_REVIEW_LOOP_ID: CLOSER,
      CLAUDE_PROJECT_DIR: RWT,
      VALIDATE_CODE_REVIEW: REVIEWER,
      VALIDATE_AUTOMATED_CHECKS: NOOP,
      VALIDATE_QA_TARGETS: NOOP,
    },
  );
  is(`the caller's review completes in its own process (${review.OUT})`, String(review.RC), "0");
  has("…and approves", review.OUT, "RECEIPT: approved");
  is(
    "the reviewer ran once, under the caller's id as owner and executor",
    readFileSync(CALLS, "utf8"),
    `owner=${CLOSER} executor=${CLOSER}\n`,
  );

  const landing = node(AUDIT, ["check", "--owner", CLOSER, RWT], base);
  is(`the landing reader finds the receipt under the caller's id (${landing.OUT})`, String(landing.RC), "0");
  const v = node(SCRIPT, [], as(CLOSER));
  is(`verify under the same id passes review (${v.OUT})`, String(v.RC), "0");
  has("…naming the receipt", v.OUT, `ok review: ${RWT}: receipt from grok/stub covers this content`);
  is("…and is stamped", String(node(SCRIPT, ["--stamped"], as(CLOSER)).RC), "0");

  const borrowed = node(AUDIT, ["check", "--owner", OTHER, RWT], base);
  is("another thread on the same worktree cannot use the receipt", String(borrowed.RC), "1");
  const otherVerify = node(SCRIPT, [], as(OTHER));
  is("…verify under its id fails review", String(otherVerify.RC), "1");
  has("…for want of its own receipt", otherVerify.OUT, `FAIL review: ${RWT}: no review receipt for changed source`);
  is(
    "…and the caller's receipt is not reset by it",
    String(node(AUDIT, ["check", "--owner", CLOSER, RWT], base).RC),
    "0",
  );

  // The close's own commands pass no override: T3 exports each thread's id,
  // and thread.ts answers with it when T3 records that thread here.
  const t3as = (tid: string): NodeJS.ProcessEnv => ({ ...base, T3CODE_THREAD_ID: tid });
  is("thread.ts finds the caller from T3CODE_THREAD_ID alone", node(THREAD, ["--id"], t3as(OTHER)).OUT, OTHER);
  const plain = node(SCRIPT, [], t3as(CLOSER));
  is(`a bare verify in the caller's shell passes review (${plain.OUT})`, String(plain.RC), "0");
  has("…on the caller's receipt", plain.OUT, `ok review: ${RWT}: receipt from grok/stub covers this content`);
  const plainOther = node(SCRIPT, [], t3as(OTHER));
  is("a bare verify in the other thread's shell fails review", String(plainOther.RC), "1");
  has("…for want of its own receipt", plainOther.OUT, `FAIL review: ${RWT}: no review receipt for changed source`);
});

// ── A row handed to a fresh thread ────────────────
// The row was reviewed under its first thread (the audit owner); the close
// runs in the last thread. verify reads the receipt the audit owner holds.
test("a successor's close finds the receipt its row's original audit owner holds", async () => {
  const { newNote, writeNote } = await import("../../implement/scripts/handoff-note.ts");
  const R = join(TMP, "handed");
  const HOME = join(R, "home");
  const OWNER = "aaaaaaaa-0000-0000-0000-00000000000a";
  const SUCC = "bbbbbbbb-0000-0000-0000-00000000000b";
  const RBARE = join(R, "origin.git");
  const RSHARED = join(R, "shared");
  const RWT = join(R, "wt");
  mkdirSync(R, { recursive: true });
  git("init", "-q", "--bare", "-b", "main", RBARE);
  git("init", "-q", "-b", "main", RSHARED);
  git("-C", RSHARED, "config", "user.email", "t@example.com");
  git("-C", RSHARED, "config", "user.name", "tester");
  for (const [rel, text] of [
    [".agents/skills/demo/x.ts", "export const x = 1;\n"],
    ["apps/.keep", "\n"],
    ["integrations/.keep", "\n"],
    ["packages/.keep", "\n"],
  ] as const) {
    mkdirSync(dirname(join(RSHARED, rel)), { recursive: true });
    writeFileSync(join(RSHARED, rel), text);
  }
  git("-C", RSHARED, "add", "-A");
  git("-C", RSHARED, "commit", "-q", "-m", "seed");
  git("-C", RSHARED, "remote", "add", "origin", RBARE);
  git("-C", RSHARED, "push", "-q", "-u", "origin", "main");
  git("-C", RSHARED, "worktree", "add", "-q", "-b", "t3code/handed", RWT, "main");
  writeFileSync(join(RWT, ".agents/skills/demo/x.ts"), "export const x = 2;\n");
  for (const tid of [OWNER, SUCC]) {
    mkdirSync(join(HOME, ".cache/workbench/threads", tid), { recursive: true });
    writeFileSync(join(HOME, ".cache/workbench/threads", tid, "worktrees"), row(RWT, RSHARED, "t3code/handed"));
  }
  // The audit owner's receipt, made the way the build makes one.
  approveLedger({ HOME, WORKBENCH_THREAD_ID: OWNER });
  const env: Env = { HOME, WORKBENCH_THREAD_ID: SUCC, VERIFY_RUNNER: RUNNER_CMD };
  const before = runWith(env, undefined, { receipt: false });
  is("without the note the successor has no receipt of its own", String(before.RC), "1");
  has("…and says so", before.OUT, `FAIL review: ${RWT}: no review receipt for changed source`);
  const note = newNote({
    project: "projects/ai/p",
    row: "R2",
    worktree: RWT,
    branch: "t3code/handed",
    owner: SUCC,
    now: "t",
  });
  note.auditOwner = OWNER;
  note.lineage = [OWNER];
  writeNote(RWT, note);
  const after = runWith(env, undefined, { receipt: false });
  is("with the note the original owner's receipt covers the successor's close", String(after.RC), "0");
  has("…naming it", after.OUT, `ok review: ${RWT}: receipt from grok/grok-4 covers this content`);
});

// ── The temp-folder check ──
// Every test run verify starts gets a new empty TMPDIR of its own; whatever the
// run leaves in it fails the unit, and the folder is removed either way.
// A test that leaves files behind stops its own landing until it is fixed.
const TC = join(TMP, "tempcheck");
const TC_HOME = join(TC, "home");
const TC_TID = "cccccccc-1111-2222-3333-888888888888";
const TC_STATE = join(TC_HOME, ".cache/workbench/threads", TC_TID);
const TC_RECORD = join(TC_STATE, "verified");
const TC_SHARED = join(TC, "shared");
const TC_WT = join(TC, "wt");
const TC_PRODSHARED = join(TC, "prodshared");
const TC_PROD = join(TC, "prodwt");
// The TMPDIR verify itself is given; every per-run folder is made inside it.
const VT = join(TC, "tmp");
const TC_ENV: Env = { HOME: TC_HOME, WORKBENCH_THREAD_ID: TC_TID, VERIFY_RUNNER: RUNNER_CMD, TMPDIR: VT };
const tcRun = (extra: Env = {}, cwd?: string): Run => runWith({ ...TC_ENV, ...extra }, cwd);
const tcPut = (rel: string, text: string, root = TC_WT): void => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const tcDrop = (rel: string, root = TC_WT): void => rmSync(join(root, rel), { recursive: true, force: true });
/** Each case starts from the seeded tree: a case that failed midway leaves no unit in scope for the next. */
const tcReset = (): void => {
  if (!existsSync(TC_WT)) return;
  spawnSync("chmod", ["-R", "u+rwx", VT]);
  spawnSync("git", ["-C", TC_WT, "clean", "-fdq", "--", "apps", "skills"], { stdio: "ignore" });
  for (const n of perRun()) rmSync(join(VT, n), { recursive: true, force: true });
};
const perRun = (dir = VT): string[] =>
  existsSync(dir) ? readdirSync(dir).filter((n) => /^v-[A-Za-z0-9]{6}$/.test(n)) : [];
/** A node:test suite that makes `names` in its temp folder, removing them in `after` when `clean`. */
const tsMaking = (names: string[], clean: boolean, body = ""): string =>
  `import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
const made = ${JSON.stringify(names)}.map((n) => join(tmpdir(), n));
for (const d of made) mkdirSync(d, { recursive: true });
${clean ? "after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });" : ""}
test("makes folders in its temp folder", () => { ${body} });
`;

test("the temp-folder check: fixture", () => {
  mkdirSync(VT, { recursive: true });
  mkdirSync(TC_STATE, { recursive: true });
  git("init", "-q", "--bare", "-b", "main", join(TC, "origin.git"));
  git("init", "-q", "-b", "main", TC_SHARED);
  git("-C", TC_SHARED, "config", "user.email", "t@example.com");
  git("-C", TC_SHARED, "config", "user.name", "tester");
  for (const d of ["apps/.keep", "integrations/.keep", "packages/.keep"]) tcPut(d, "\n", TC_SHARED);
  // The launcher skill node suites run through, as the skills fixture above has it.
  tcPut(
    ".agents/skills/run.ts",
    `import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const checkout = dirname(fileURLToPath(import.meta.url));
const [rel, ...rest] = process.argv.slice(2);
const r = spawnSync(process.execPath, ["--experimental-strip-types", join(checkout, rel ?? ""), ...rest], { stdio: "inherit" });
process.exit(r.status ?? 1);
`,
    TC_SHARED,
  );
  git("-C", TC_SHARED, "add", "-A");
  git("-C", TC_SHARED, "commit", "-q", "-m", "seed");
  git("-C", TC_SHARED, "remote", "add", "origin", join(TC, "origin.git"));
  git("-C", TC_SHARED, "push", "-q", "-u", "origin", "main");
  git("-C", TC_SHARED, "worktree", "add", "-q", "-b", "t3code/tempcheck", TC_WT, "main");
  writeFileSync(join(TC_STATE, "worktrees"), row(TC_WT, TC_SHARED, "t3code/tempcheck"));
});

test("a passing suite that leaves a folder fails its unit; one that removes it passes", () => {
  tcReset();
  tcPut(".agents/skills/leak/scripts/x.test.ts", tsMaking(["x-abc"], false));
  let r = tcRun();
  is(`a leaking suite fails the close (${r.OUT})`, String(r.RC), "1");
  has(
    "…naming the unit, the suite and what it left",
    r.OUT,
    "FAIL .agents/skills/leak .agents/skills/leak/scripts/x.test.ts — left 1 in its temp folder: x-abc",
  );
  hasnt("…and the unit is not also ok", r.OUT, "ok .agents/skills/leak");
  is("…and no per-run folder is left behind", perRun().join(","), "");

  tcPut(".agents/skills/leak/scripts/x.test.ts", tsMaking(["x-abc"], true));
  r = tcRun();
  is(`the same suite cleaning up passes (${r.OUT})`, String(r.RC), "0");
  has("…as ok", r.OUT, "ok .agents/skills/leak");
  hasnt("…with no leftover line", r.OUT, "in its temp folder");
  is("…and no per-run folder is left behind", perRun().join(","), "");
  tcDrop(".agents/skills/leak");
});

test("a shell suite, an app's test half and a manifest-less app's suite are checked the same way", () => {
  tcReset();
  tcPut(".agents/skills/leaksh/l.test.sh", '#!/usr/bin/env bash\ntouch "$TMPDIR/left.txt"\n');
  tcPut(
    "apps/health/leaky/package.json",
    '{ "name": "leaky", "scripts": { "check": "true", "test": "mkdir \\"$TMPDIR/app-left\\"" } }\n',
  );
  tcPut("apps/health/six/tests/six.test.ts", tsMaking(["a1", "a2", "a3", "a4", "a5", "a6"], false));
  const r = tcRun();
  is(`three leaking units fail the close (${r.OUT})`, String(r.RC), "1");
  has(
    "a shell suite's file",
    r.OUT,
    "FAIL .agents/skills/leaksh .agents/skills/leaksh/l.test.sh — left 1 in its temp folder: left.txt",
  );
  has("an app's test half", r.OUT, "FAIL health/leaky test — left 1 in its temp folder: app-left");
  hasnt("…and not its check half", r.OUT, "FAIL health/leaky check");
  has(
    "six leftovers: the count, five names, then …",
    r.OUT,
    "FAIL health/six apps/health/six/tests/six.test.ts — left 6 in its temp folder: a1, a2, a3, a4, a5, …",
  );
  is("no per-run folder is left behind", perRun().join(","), "");
  tcDrop(".agents/skills/leaksh");
  tcDrop("apps/health/leaky");
  tcDrop("apps/health/six");
});

// npm writes Node's compile cache to TMPDIR and tsx its transform cache; in a
// folder made new for each run neither is ever read again, so both are off.
test("the tool caches that live in TMPDIR are off for every run", () => {
  tcReset();
  tcPut(
    ".agents/skills/caches/c.test.sh",
    '#!/usr/bin/env bash\n[ "$NODE_DISABLE_COMPILE_CACHE" = 1 ] && [ "$TSX_DISABLE_CACHE" = 1 ] || { echo "a cache is on" >&2; exit 1; }\n',
  );
  const r = tcRun();
  is(`both caches are off (${r.OUT})`, String(r.RC), "0");
  has("…ok", r.OUT, "ok .agents/skills/caches");
  tcDrop(".agents/skills/caches");
});

// Chromium's socket lives inside TMPDIR and a socket path holds 107 bytes, so
// the per-run folder is `<TMPDIR>/v-XXXXXX` and nothing longer.
test("the per-run folder is short: <TMPDIR>/v-XXXXXX", () => {
  tcReset();
  tcPut(
    ".agents/skills/shortdir/s.test.sh",
    `#!/usr/bin/env bash\ncase "$TMPDIR" in ${JSON.stringify(VT)}/v-??????) exit 0 ;; *) echo "TMPDIR=$TMPDIR" >&2; exit 1 ;; esac\n`,
  );
  const r = tcRun();
  is(`a suite's TMPDIR is <TMPDIR>/v-XXXXXX (${r.OUT})`, String(r.RC), "0");
  tcDrop(".agents/skills/shortdir");
});

// A limit judged on whole seconds read a half-second run that crossed a second
// boundary as a whole second; eight such runs under a 1 s limit all crossed
// none only by luck (1 in 256).
test("a run well under its limit is never reported as timed out, whatever second it starts in", () => {
  tcReset();
  for (let i = 1; i <= 8; i++)
    tcPut(`.agents/skills/halfsec/h${i}.test.sh`, "#!/usr/bin/env bash\nset -euo pipefail\nsleep 0.5\n");
  const r = tcRun({ VERIFY_SKILLS_TIMEOUT: "1" });
  hasnt(`no half-second suite timed out (${r.OUT})`, r.OUT, "timed out");
  is("…and the unit passes", String(r.RC), "0");
  tcDrop(".agents/skills/halfsec");
});

// A stat that fails for want of permission is no proof the folder went: it is
// listed and removed, and both failures are named.
test("a temp folder verify cannot reach is a failure, never taken as removed", () => {
  tcReset();
  tcPut(
    ".agents/skills/noreach/n.test.sh",
    '#!/usr/bin/env bash\nset -euo pipefail\nmkdir "$TMPDIR/left"\nchmod 000 "$TMPDIR/.."\n',
  );
  const r = tcRun();
  spawnSync("chmod", ["u+rwx", VT]);
  is(`a suite that hid its temp folder fails (${r.OUT})`, String(r.RC), "1");
  has("…naming the listing", r.OUT, "FAIL .agents/skills/noreach .agents/skills/noreach/n.test.sh — could not list its temp folder");
  has("…and the removal", r.OUT, "FAIL .agents/skills/noreach .agents/skills/noreach/n.test.sh — could not remove its temp folder");
  const kept = perRun();
  is("…its one per-run folder stays, as SC-003 allows a removal that failed", String(kept.length), "1");
  has("…and the FAIL line names it", r.OUT, join(VT, kept[0] ?? "none"));
  tcReset();
  tcDrop(".agents/skills/noreach");
});

// The limit is judged on a monotonic clock: a wall clock that steps forward
// mid-run (here 5 s on every read, in verify itself) is no part of a run's time.
test("a wall clock that jumps is no part of a run's time", () => {
  tcReset();
  const jump = join(TC, "clock-jump.mjs");
  writeFileSync(jump, "const real = Date.now.bind(Date);\nlet n = 0;\nDate.now = () => real() + n++ * 5000;\n");
  tcPut(".agents/skills/jumpclock/j.test.sh", "#!/usr/bin/env bash\nset -euo pipefail\nsleep 0.1\n");
  const env = { VERIFY_SKILLS_TIMEOUT: "1", NODE_OPTIONS: `--import ${pathToFileURL(jump).href}` };
  let r = tcRun(env);
  hasnt(`no timeout from a jumping wall clock (${r.OUT})`, r.OUT, "timed out");
  has("…and the unit passes", r.OUT, "ok .agents/skills/jumpclock");
  tcDrop(".agents/skills/jumpclock");
  // …and the wait for a suite's children is on that clock too: a writer due
  // 0.7 s after the suite exits is still caught.
  tcPut(
    ".agents/skills/jumplate/l.test.sh",
    '#!/usr/bin/env bash\nset -euo pipefail\n( sleep 0.7; touch "$TMPDIR/late" ) &\nexit 0\n',
  );
  r = tcRun(env);
  has(
    `a late writer is caught under a jumping wall clock (${r.OUT})`,
    r.OUT,
    "FAIL .agents/skills/jumplate .agents/skills/jumplate/l.test.sh — left 1 in its temp folder: late",
  );
  tcDrop(".agents/skills/jumplate");
});

// A suite that puts a symlink where its folder was has the link removed, and
// the target is never touched.
test("a temp folder a suite replaced with a dangling symlink is removed, not left", () => {
  tcReset();
  tcPut(
    ".agents/skills/linkdir/scripts/l.test.ts",
    `import { rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
test("puts a dangling link where its temp folder was", () => {
  const dir = tmpdir();
  rmSync(dir, { recursive: true, force: true });
  symlinkSync(\`\${dir}.gone-target\`, dir);
});
`,
  );
  const r = tcRun();
  is(`a suite whose folder became a link fails (${r.OUT})`, String(r.RC), "1");
  has(
    "…naming the listing",
    r.OUT,
    "FAIL .agents/skills/linkdir .agents/skills/linkdir/scripts/l.test.ts — could not list its temp folder",
  );
  hasnt("…but not the removal", r.OUT, "could not remove its temp folder");
  is("the link itself is gone", perRun().join(","), "");
  tcDrop(".agents/skills/linkdir");
});

test("a failing or timed-out suite that also leaves files keeps its own line and names the leftover", () => {
  tcReset();
  tcPut(".agents/skills/redleak/scripts/r.test.ts", tsMaking(["red-left"], false, 'throw new Error("red");'));
  let r = tcRun();
  is("a red leaking suite fails", String(r.RC), "1");
  has("…with its rerun line", r.OUT, "FAIL .agents/skills/redleak .agents/skills/redleak/scripts/r.test.ts — rerun:");
  has(
    "…and its leftover",
    r.OUT,
    "FAIL .agents/skills/redleak .agents/skills/redleak/scripts/r.test.ts — left 1 in its temp folder: red-left",
  );
  tcDrop(".agents/skills/redleak");

  tcPut(".agents/skills/hungleak/h.test.sh", '#!/usr/bin/env bash\nmkdir "$TMPDIR/hung-left"\nsleep 30\n');
  r = tcRun({ VERIFY_SKILLS_TIMEOUT: "1" });
  is("a hung leaking suite fails", String(r.RC), "1");
  has("…as a timeout", r.OUT, "FAIL .agents/skills/hungleak .agents/skills/hungleak/h.test.sh — timed out after 1s");
  has(
    "…and its leftover",
    r.OUT,
    "FAIL .agents/skills/hungleak .agents/skills/hungleak/h.test.sh — left 1 in its temp folder: hung-left",
  );
  is("no per-run folder is left behind", perRun().join(","), "");
  tcDrop(".agents/skills/hungleak");

  // A `check` that already exits 1 and also leaves an empty tsx folder: both
  // are named.
  tcPut(
    "apps/health/redcheck/package.json",
    '{ "name": "redcheck", "scripts": { "check": "mkdir \\"$TMPDIR/tsx-1000\\" && exit 1", "test": "true" } }\n',
  );
  r = tcRun();
  is("a red check half that leaves a folder fails", String(r.RC), "1");
  has("…with its rerun line", r.OUT, "FAIL health/redcheck check — rerun:");
  has("…and its leftover", r.OUT, "FAIL health/redcheck check — left 1 in its temp folder: tsx-1000");
  is("no per-run folder is left behind", perRun().join(","), "");
  tcDrop("apps/health/redcheck");
});

test("a temp folder that cannot be made, listed or removed, or a log that cannot be opened, fails without a crash", () => {
  tcReset();
  // verify's own TMPDIR cannot be written: the run never starts.
  const RO = join(TC, "ro-tmp");
  mkdirSync(RO, { recursive: true });
  const marker = join(TC, "mark-ran");
  tcPut(".agents/skills/mark/m.test.sh", `#!/usr/bin/env bash\ntouch ${JSON.stringify(marker)}\n`);
  chmodSync(RO, 0o555);
  let r: Run;
  try {
    r = tcRun({ TMPDIR: RO });
  } finally {
    chmodSync(RO, 0o755);
  }
  is("an unwritable TMPDIR fails the close", String(r.RC), "1");
  has("…naming the unit and why", r.OUT, "FAIL .agents/skills/mark — could not make its temp folder: ");
  ok("…and the suite never ran", !existsSync(marker));
  tcDrop(".agents/skills/mark");

  // A leftover that cannot be removed: verify names the folder and goes on.
  tcPut(
    ".agents/skills/aa-rmfail/x.test.sh",
    '#!/usr/bin/env bash\nmkdir -p "$TMPDIR/ro/x"\ntouch "$TMPDIR/ro/x/f"\nchmod 555 "$TMPDIR/ro/x"\n',
  );
  tcPut(".agents/skills/zz-next/y.test.sh", "#!/usr/bin/env bash\nexit 0\n");
  r = tcRun();
  is("an unremovable leftover fails the close", String(r.RC), "1");
  has(
    "…naming the leftover",
    r.OUT,
    "FAIL .agents/skills/aa-rmfail .agents/skills/aa-rmfail/x.test.sh — left 1 in its temp folder: ro",
  );
  const stuck = perRun();
  is("…one per-run folder remains", String(stuck.length), "1");
  has(
    "…and the FAIL line names it",
    r.OUT,
    `FAIL .agents/skills/aa-rmfail .agents/skills/aa-rmfail/x.test.sh — could not remove its temp folder ${join(VT, stuck[0] ?? "")}: `,
  );
  has("…and the next unit still ran", r.OUT, "ok .agents/skills/zz-next");
  spawnSync("chmod", ["-R", "u+rwx", join(VT, stuck[0] ?? "none")]);
  rmSync(join(VT, stuck[0] ?? "none"), { recursive: true, force: true });
  tcDrop(".agents/skills/aa-rmfail");
  tcDrop(".agents/skills/zz-next");

  // A suite that takes its own temp folder's permissions away.
  tcPut(".agents/skills/nolist/n.test.sh", '#!/usr/bin/env bash\nchmod 000 "$TMPDIR"\n');
  r = tcRun();
  is("an unlistable temp folder fails the close", String(r.RC), "1");
  has("…naming it", r.OUT, `FAIL .agents/skills/nolist .agents/skills/nolist/n.test.sh — could not list its temp folder ${VT}/v-`);
  is("…and the folder is still removed", perRun().join(","), "");
  tcDrop(".agents/skills/nolist");

  // The run itself throws: its log cannot be opened.
  tcPut(".agents/skills/nolog/n.test.sh", "#!/usr/bin/env bash\nexit 0\n");
  const LOGS = join(TC_STATE, "verify");
  mkdirSync(LOGS, { recursive: true });
  chmodSync(LOGS, 0o555);
  try {
    r = tcRun();
  } finally {
    chmodSync(LOGS, 0o755);
  }
  is(`a log that cannot be opened fails the close (${r.OUT})`, String(r.RC), "1");
  has("…naming the run", r.OUT, "FAIL .agents/skills/nolog .agents/skills/nolog/n.test.sh — could not run: ");
  is("…and no per-run folder is left behind", perRun().join(","), "");
  tcDrop(".agents/skills/nolog");
});

test("a background writer within the 5 s wait is caught; a later one is not, and nothing crashes", () => {
  tcReset();
  tcPut(".agents/skills/late1/l.test.sh", '#!/usr/bin/env bash\n( sleep 1; touch "$TMPDIR/late" ) &\nexit 0\n');
  let r = tcRun();
  is("a writer 1 s after the suite exits fails the close", String(r.RC), "1");
  has("…and is named", r.OUT, "FAIL .agents/skills/late1 .agents/skills/late1/l.test.sh — left 1 in its temp folder: late");
  tcDrop(".agents/skills/late1");

  const pidFile = join(TC, "late10.pid");
  tcPut(
    ".agents/skills/late10/l.test.sh",
    `#!/usr/bin/env bash\n( sleep 10; touch "$TMPDIR/late" 2>/dev/null ) &\necho $! > ${JSON.stringify(pidFile)}\nexit 0\n`,
  );
  try {
    r = tcRun();
    is(`a writer 10 s later is not caught, and verify exits as usual (${r.OUT})`, String(r.RC), "0");
    has("…ok", r.OUT, "ok .agents/skills/late10");
    is("…and the folder is removed", perRun().join(","), "");
  } finally {
    try {
      process.kill(Number(readFileSync(pidFile, "utf8").trim()), "SIGKILL");
    } catch {
      // already gone
    }
  }
  tcDrop(".agents/skills/late10");
});

test("a relative TMPDIR still reaches an app half running in its own folder", () => {
  tcReset();
  tcPut(
    "apps/health/rel/package.json",
    '{ "name": "rel", "scripts": { "check": "true", "test": "mkdir \\"$TMPDIR/rel-left\\"" } }\n',
  );
  const r = tcRun({ TMPDIR: "tmp" }, TC);
  is(`a relative TMPDIR: the half's leftover is seen (${r.OUT})`, String(r.RC), "1");
  has("…named", r.OUT, "FAIL health/rel test — left 1 in its temp folder: rel-left");
  is("…and no per-run folder is left behind", perRun().join(","), "");
  tcDrop("apps/health/rel");
});

test("the time limit counts the run alone, not its temp folder or the wait for its group", () => {
  tcReset();
  // A suite just under the limit, leaving a large tree to remove.
  tcPut(
    ".agents/skills/bigleft/b.test.ts",
    `import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
test("leaves a big tree", async () => {
  const d = join(tmpdir(), "big");
  mkdirSync(d);
  for (let i = 0; i < 20000; i++) writeFileSync(join(d, String(i)), "x");
});
`,
  );
  let r = tcRun({ VERIFY_SKILLS_TIMEOUT: "4" });
  has(
    `reported for its leftover (${r.OUT})`,
    r.OUT,
    "FAIL .agents/skills/bigleft .agents/skills/bigleft/b.test.ts — left 1 in its temp folder: big",
  );
  hasnt("…never as timed out", r.OUT, "timed out");
  tcDrop(".agents/skills/bigleft");

  // A suite that finishes under the limit while a child keeps its group alive.
  tcPut(".agents/skills/grouplive/g.test.sh", "#!/usr/bin/env bash\n( sleep 3 ) &\nsleep 1\nexit 0\n");
  r = tcRun({ VERIFY_SKILLS_TIMEOUT: "3" });
  is(`a suite done in 1 s whose child lives 3 s passes (${r.OUT})`, String(r.RC), "0");
  hasnt("…never as timed out", r.OUT, "timed out");
  tcDrop(".agents/skills/grouplive");
});

test("a record from before the check carries nothing and stamps nothing", () => {
  tcReset();
  tcPut(".agents/skills/carry/c.test.sh", "#!/usr/bin/env bash\nexit 0\n");
  let r = tcRun();
  is(`a clean unit passes (${r.OUT})`, String(r.RC), "0");
  const rec = JSON.parse(readFileSync(TC_RECORD, "utf8"));
  ok("the record names the check", typeof rec.tempCheck === "string" && rec.tempCheck !== "");
  r = tcRun();
  has(
    "on the same content it is carried",
    r.OUT,
    "ok .agents/skills/carry (passed in the last run; nothing changed since reaches it)",
  );

  const { tempCheck: _gone, ...old } = JSON.parse(readFileSync(TC_RECORD, "utf8"));
  writeFileSync(TC_RECORD, `${JSON.stringify(old)}\n`);
  r = tcRun();
  has("a record without the check carries nothing: the unit runs again", r.OUT, "ok .agents/skills/carry");
  hasnt("…and is not marked carried", r.OUT, "passed in the last run");

  // A record from an older verify names the temp check alone: it never
  // ran a product repo's build, so it carries nothing and stamps nothing.
  r = tcRun();
  writeFileSync(
    TC_RECORD,
    `${JSON.stringify({ ...JSON.parse(readFileSync(TC_RECORD, "utf8")), tempCheck: "temp-folder-v1" })}\n`,
  );
  r = tcRun();
  hasnt("a record from before the build check is not carried", r.OUT, "passed in the last run");
  writeFileSync(TC_RECORD, `${JSON.stringify({ ...old, result: "pass", tempCheck: "temp-folder-v1" })}\n`);
  const s1 = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, "--stamped"], {
    encoding: "utf8",
    env: { ...process.env, ...TC_ENV },
  });
  is("--stamped refuses a pass recorded before the build check", String(s1.status), "1");

  writeFileSync(TC_RECORD, `${JSON.stringify({ ...old, result: "pass" })}\n`);
  const s = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, "--stamped"], {
    encoding: "utf8",
    env: { ...process.env, ...TC_ENV },
  });
  is("--stamped refuses a pass recorded without the check", String(s.status), "1");
  has(
    "…saying verify changed",
    `${s.stdout}${s.stderr}`,
    `verify: ${TC_WT}: verify has changed since this record — run verify.ts again`,
  );
  tcDrop(".agents/skills/carry");
});

test("a product repo's test half that leaves a file fails its close", () => {
  tcReset();
  git("init", "-q", "-b", "main", TC_PRODSHARED);
  git("-C", TC_PRODSHARED, "config", "user.email", "t@example.com");
  git("-C", TC_PRODSHARED, "config", "user.name", "tester");
  tcPut("src/seed.ts", "x\n", TC_PRODSHARED);
  git("-C", TC_PRODSHARED, "add", "-A");
  git("-C", TC_PRODSHARED, "commit", "-q", "-m", "seed");
  git("-C", TC_PRODSHARED, "worktree", "add", "-q", "-b", "t3code/prod", TC_PROD, "main");
  writeFileSync(
    join(TC_STATE, "worktrees"),
    row(TC_WT, TC_SHARED, "t3code/tempcheck") + row(TC_PROD, TC_PRODSHARED, "t3code/prod"),
  );
  tcPut(
    "package.json",
    '{ "name": "prod", "scripts": { "check": "true", "test": "touch \\"$TMPDIR/prod-left\\"" } }\n',
    TC_PROD,
  );
  const r = tcRun();
  is(`a leaking product test half fails the close (${r.OUT})`, String(r.RC), "1");
  has("…by the repo's name", r.OUT, "FAIL prodshared test — left 1 in its temp folder: prod-left");
  is("…and no per-run folder is left behind", perRun().join(","), "");
  writeFileSync(join(TC_STATE, "worktrees"), row(TC_WT, TC_SHARED, "t3code/tempcheck"));
});

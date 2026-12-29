#!/usr/bin/env -S node --experimental-strip-types
// verify.ts — run the checks of every app this thread touched, before anything
// is recorded.
//
// Verify comes first in the close — before the project update, the journal, the
// landing and the report — so a fix it forces lands before anything records the
// session. A red check found after the journal is written means the entry
// describes a session that did not happen the way it says.
//
// WHICH APPS. The ones whose own files moved in one of this thread's worktrees —
// not the ones that import them. Chasing importers fans out: a single edit can
// pull in ten apps, so the narrow scope is the rule.
//
// AN APP is the nearest folder under `apps/` that holds a package.json, above a
// changed file — `apps/<name>/` or `apps/<domain>/<name>/`, whichever the
// workbench uses — and its label is that path without `apps/`.
//
// THE ONE EXCEPTION: a session that changed NO app files at all. The narrow rule
// is about an edit touching an app AND a shared file, where the app's own checks
// already cover the change. A session confined to `integrations/` or `packages/`
// is a different animal — the narrow rule yields NOTHING, prints "no app files
// changed", and exits 0 having verified precisely nothing, while the apps that
// consume the change go unchecked. So when, and only when, the direct set is
// empty, this falls back to the units that import the changed files — apps,
// integrations and packages, followed through shared code in turn by the
// closure land.ts's merged-tree check also uses (importers.ts). The fan-out
// is still capped — past IMPORTER_CAP the units are NAMED as unverified rather
// than run, because a close that takes ten minutes is its own kind of failure.
//
// WHAT COUNTS AS VERIFIED. An app's own `check` and `test` scripts, run from its
// own directory, because that is where its package.json resolves its toolchain
// from. An app missing one is reported `unverified` rather than `FAIL`: a
// missing script is a gap in the app, not a defect this session introduced, and
// halting the close on it would make every session that brushed that app
// unclosable. A product repo's root also runs its `build` when it declares one,
// never reported missing: a push can pass check and test and still fail its build.
//
// NO MANIFEST TO RUN. A unit with no package.json, or one that declares
// neither half, runs its own `*.test.ts` suites with `node --test` from the
// worktree root, exactly as a project's do, and is `ok` when they pass.
// Printing nothing for it let a close record a pass with none of its tests
// run. With no suites either it is `unverified`, never silent.
//
// WHICH INTEGRATIONS. The ones whose own files moved AND which declare a
// `check` or `test` of their own — verified in pass 1 beside the apps, on the
// same narrow rule. This is not the importer fallback: pass 2 fires only when
// pass 1 verified NOTHING, so a session touching an app AND an integration would
// otherwise verify the app and skip the integration's own suite. An integration
// that declares neither half and carries no `*.test.ts` suite prints nothing at
// all, rather than `unverified`: by convention an integration has no typecheck
// target of its own, so its silence is the norm and not a gap. One that declares
// neither half but carries suites runs them.
//
// AND WHICH PACKAGES. A `packages/<name>` folder is held to the same rule:
// verified when its own files moved and it declares a `test` or `check`,
// silent when it declares neither (most have no package.json). Without it no
// close would run any package's own tests.
//
// AND OTHER REPOS' TESTS THAT READ WHAT MOVED. A
// product repo's test that holds its copy of a rule to a sibling repo's file,
// naming it `siblingFile("<repo>", "<path>")`, runs when this thread changed
// that file, though the product repo itself is not in the ledger — pass 1c
// says why and how.
//
// THE RECORD. Every run ends by writing `<thread state>/verified`: the run's result, and a content digest of
// every path each ledger worktree changes — the same changed-path listing the
// passes below read, so the importer fallback's integration edits are in it —
// leaving out only the records /close writes AFTER verify (`journal/`,
// `knowledge/`, a project's ROADMAP.md and README.md). `land.ts` asks
// `--stamped` before it commits anything and refuses a thread whose code moved
// since verify passed: otherwise nothing proves verify ran at all, and the step
// lives only as a SKILL.md sentence. The digests are
// taken at the START of the run, so a file edited while the suites ran reads
// as changed, and a run that halts before its end leaves `incomplete`, never
// the pass an earlier run wrote. The file, read by `--stamped` (result, repos,
// tempCheck) and by the next run (RESUMING):
//
//   {"result":"pass"|"fail"|"incomplete","repos":{"<shared>":{"<path>":"<digest>"}},
//    "key":"<settings>","passed":["<unit id>"],
//    "heads":{"<shared>":{"head":"<sha>","merge":"<sha, mid-merge only>"}},"tempCheck":"<version>"}
//
// RESUMING. A unit that printed `ok` is added to the record as it passes, and
// the next run carries it rather than running it again: a wide change cut off
// by the harness's time limit would otherwise start again from the first folder.
//
// WHAT A CHANGE SINCE THEN RE-RUNS. Carried only on byte-identical content, a
// one-file fix or a merge of the trunk would start every folder again. So the
// record also holds each worktree's HEAD (and MERGE_HEAD mid-merge), and the
// next run under the same settings — runner, suite time limit, temp-folder
// check — reads what changed since: the paths whose digests differ, the files
// HEAD's movement brought (`--no-renames`, so a rename is both its paths), and
// the incoming files of a merge in progress now or at the last run. Those
// paths reach their own units, by the rules that select units below; the units
// of every code file that imports or names one, followed through importers in
// turn (importers.ts's wide walk, which reads the .agents/ folders and projects/ too); and
// the units of another ledger worktree whose tests read one through
// siblingFile (pass 1c). Every unit that passed and is not reached is carried —
// `ok <unit> (passed in the last run; nothing changed since reaches it)` — and
// written to the record before pass 1, so a run cut off part way keeps it; the
// rest run as selected. A test that reads a file it neither imports nor names
// (a sweep listing a folder) is not re-run by a change to that file alone, the
// same as a first close of that change; the next close of that folder catches
// it. When the reach cannot be computed (a record from
// before this, no stored HEAD for a live worktree, a git read that fails, a
// walk that throws) nothing is carried, and one `verify: carrying nothing —`
// line says why. A red or unverified unit is never carried, and the record
// still says `pass` only for a run that reached its end with nothing red, so
// `--stamped` and the review receipt check are unchanged.
//
// EVERY TEST RUN IN A TEMP FOLDER OF ITS OWN. Each run verify starts —
// a shell or node suite, an app's `check` or `test` half, a product repo's
// halves, a sibling suite — gets a new empty folder as its TMPDIR, made under
// the absolute path of the TMPDIR verify was given. When the run ends (for a
// bounded run, once its process group is empty or 5 s have passed) the folder
// is listed: anything in it fails the unit, `left <n> in its temp folder`, the
// way a red suite does, and the folder is removed whatever the result. A test
// that leaves its scratch behind therefore stops its own landing until it
// removes what it makes; the check is never silenced. Not covered: a path a
// test hard-codes outside TMPDIR, and a writer
// that outlives its run past the wait. The run's own time is spawn to settle;
// the folder and the wait are outside the time limit. A tool's own cache that
// lives in TMPDIR is turned off for these runs (CACHES_OFF): in a folder made
// new for each run no later run could read it, so it is waste, never a leak.
// npm writes Node's compile cache there, and tsx its transform cache inside
// `tsx-<uid>`. The tsx command-line tool also makes that
// folder for its pipe socket and never removes it, cache or no cache; that is
// not turned off, and a test that starts the tsx tool gives it a TMPDIR of its
// own that it removes.
// The record and the resume key carry TEMP_CHECK, so a pass recorded by a
// verify without this check neither carries a unit nor stamps a landing. It is
// live for a product-repo thread (which runs the landed copy) once this lands,
// and for a workbench thread once its worktree holds the merge; a thread that
// never merges the trunk before its verify runs the old one, and its leak is
// caught at the next close of that unit.
//
// Usage:
//   verify.ts              — verify every app, integration, package, product
//                            repo and skill folder this thread touched
//   verify.ts --stamped    — run nothing: exit 0 when the last run passed and no
//                            worktree changed since (or none changed at all),
//                            else 1 with one stderr line per worktree saying why
//   verify.ts --before-review
//                          — the same run without the review receipt check, for
//                            a build before its last closing review round
//                            (BEFORE THE LAST REVIEW below)
//   verify.ts --stamped --before-review
//                          — the stamp without the receipt check: whether that
//                            run's pass covers every ledger worktree as it is
//                            now (content, clean ones too, HEAD and MERGE_HEAD)
//                            and each shared checkout pass 1c searched that
//                            moved and whose tests read what changed, then or
//                            now, with the worktree it runs in held by the
//                            ledger; with no ledger, never
//
// BEFORE THE LAST REVIEW. A build's own checks run its app's tests, not every
// suite of every folder it changed and not the temp-folder check above, so a
// failure could first show here at the close, after every closing review round
// was spent, and the test fix could be reviewed only with the user's approval
// past the ceiling. `--before-review` runs everything
// verify runs and records what passed, exactly as a plain run, but does not
// ask for the review receipt: the review has not finished yet. It prints
//   verify: the review receipt is not checked (--before-review); the close checks it
// in place of the receipt lines. The review driver runs the last closing round
// only when `--stamped --before-review` passes (.agents/skills/review/code-review.ts
// § The close's checks before the last closing round), so a failure found here
// is fixed and reviewed in that round. Its pass never lands anything alone:
// land.ts asks the plain `--stamped`, which checks the receipt itself, and the
// close's own run carries every folder that passed here and nothing since
// reached (RESUMING).
//
// WHICH SKILLS. The same question, asked of the skills tree: every top-level
// folder under `.agents/skills/` whose files moved in this thread's WORKBENCH
// worktree — the ledger row holding the code, the records and the skills
// together — with a `(root)` unit for a changed file directly under
// `.agents/skills/`. Every `*.test.sh` AND every `*.test.ts` beneath such a
// folder runs — the shell suites with bash, the node:test suites through
// `node --experimental-strip-types .agents/skills/run.ts` when the workbench has
// that launcher, else with `node --experimental-strip-types` directly — and a
// red one halts the close exactly as a red app half does. `.agents/checks/` and
// `.agents/generators/` are one unit each, on the same rule: they are the
// workbench's own toolchain, and nothing else runs their suites before a close.
// See pass 3 below for why the unit is the folder rather than the file,
// and for the backstop that catches a write which never reached a worktree.
//
// WHICH PROJECTS. A project that carries suites of its own is a unit when any
// of its files but markdown moved in the workbench worktree — code, or a
// fixture a suite reads — and every `*.test.ts` beneath it runs with
// `node --test`, bounded like a skill suite; otherwise a project's own suites
// run on no close. A project's markdown records (README, ROADMAP, specs) move
// nothing a test reads, so they select nothing. One with code and no suites
// is `unverified`, never silent.
//
// Before the passes, when the last run's record is read (RESUMING):
//   verify: carrying <N> unit(s) that passed; <K> changed file(s) since that run reach <M>
//   verify: carrying nothing — <why>
// and in place of a carried unit's run:
//   ok <unit> (passed in the last run; nothing changed since reaches it)
//
// Output, one line per app (and per integration, package or product repo,
// labelled `integrations/<name>`, `packages/<name>` or the repo's name):
//   ok <app>
//   unverified <app> — no <check|test|check or test> script
//   unverified <app> — no package.json and no test suites
//   unverified <app> — imports <path>, and N importers is past the cap
//   FAIL <app> <half> — rerun: cd <dir> && npm run <half>
//   FAIL <app> <half> — <dir>/package.json could not be parsed   (an app or integration)
//   FAIL <app> <suite> — rerun: cd <worktree> && node --test … <suite>   (no manifest to run)
//   FAIL <app> <suite> — timed out after <N>s
//   FAIL <app> — could not list its node:test suites (find exited <N>)
//
// and, for any run of any unit (.agents/skills/<unit>, projects/<…>, a repo) beside its other lines:
//   FAIL <unit> <suite or half> — left <n> in its temp folder: <up to five names>[, …]
//   FAIL <unit> <suite or half> — could not list its temp folder <path>: <error>
//   FAIL <unit> <suite or half> — could not remove its temp folder <path>: <error>
//   FAIL <unit> <suite or half> — could not run: <error>
//   FAIL <unit> — could not make its temp folder: <error>
//
// and one line per other repo whose test reads a file this thread changed:
//   ok <repo> (<suite>, …: reads what this thread changed)
//   FAIL <repo> <suite> — it reads <repo> <path>, which this thread changed; …
//   FAIL <repo> <suite> — timed out after <N>s
//   FAIL <repo> — could not search its tests for the sibling files they read: <why>
//
// and, halting at once with exit 1:
//   FAIL verify — could not register <worktree>: <write-root's reason>
//   FAIL verify — could not list the changed files in <worktree>: git <args>: <reason>
//   FAIL verify — could not read the importers of the shared code <worktree> changed: <reason>
//
// and one line per skill unit (`<unit>` below is `.agents/skills/<folder>`,
// `.agents/skills/(root)`, `.agents/checks` or `.agents/generators`):
//   ok <unit>
//   unverified <unit> — no test suites
//   unverified skills — no worktree this thread owns holds .agents/skills/, so no
//                       skill folder was checked
//   unverified skills — ledger worktree <path> already landed and was removed
//   unverified skills — N uncommitted file(s) under .agents/skills/ in the shared
//                       checkout, owner unknown
//   FAIL <unit> <suite> — rerun: cd <worktree> && bash <suite>
//   FAIL <unit> <suite> — rerun: cd <worktree> && node --experimental-strip-types .agents/skills/run.ts <path under .agents/skills/>
//   FAIL <unit> <suite> — rerun: cd <worktree> && node --experimental-strip-types <suite>
//                         (a node:test suite with no run.ts launcher, or outside .agents/skills/)
//   FAIL <unit> <suite> — timed out after <N>s
//   FAIL skills — ledger worktree <path> is missing
//   FAIL skills — N uncommitted file(s) under .agents/skills/ in the shared checkout
//                 this thread's worktree does not account for
//
// and one line per project unit:
//   ok projects/<domain>/<slug>
//   unverified projects/<domain>/<slug> — no test suites
//   FAIL projects/<domain>/<slug> <suite> — rerun: cd <worktree> && node --test … <suite>
//   FAIL projects/<domain>/<slug> <suite> — timed out after <N>s
//   FAIL projects/<domain>/<slug> — could not list its node:test suites (find exited <N>)
//
// Env:
//   WORKBENCH_THREAD_ID, T3CODE_HOME — read by thread.ts.
//   VERIFY_RUNNER — the command used to run a script, default `npm run`. The
//                   test suite replaces it; nothing in production does.
//   VERIFY_IMPORTER_CAP — how many importer apps may be RUN in the fallback pass
//                   before they are named unverified instead. Default 8.
//   VERIFY_SKILLS_TIMEOUT — seconds one suite of any unit may take. Default 1080.
//                   Enforced by a watchdog in this process (the suite runs in a
//                   process group of its own, TERMed at the limit and KILLed 5s
//                   later), not by timeout(1), which stock macOS does not have.
//   VERIFY_CODE_ROOT — the folder of shared checkouts pass 1c searches.
//                   Default ~/code.
//
// peers:
//   .agents/skills/close/scripts/verify.test.ts
//   .agents/skills/close/scripts/importers.ts    (who imports what changed; land.ts reads it too)
//   .agents/skills/close/scripts/write-root.sh   (writes the ledger walked here)
//
// Exit: 0 all green (or nothing to verify) · 1 at least one FAIL · 2 no thread,
//       or an unknown or repeated option
//       --stamped: 0 stamped, or nothing changed · 1 not stamped · 2 no thread

import { authorizedToOverrideReview } from "../../review/authorized-by.ts";
import { siblingDirEnv } from "./sibling-env.ts";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";
import { rowAuditOwner } from "../../implement/scripts/handoff-note.ts";
import { DepsError, ensureWorktreeDeps } from "../../qa/scripts/deps.ts";
import { NO_SCRATCH_LS } from "./git-scratch.ts";
import { importerClosure, sharedUnit } from "./importers.ts";
import { isDir, isFile } from "./trunk.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const THREAD = join(SCRIPT_DIR, "thread.ts");
const TRUNK = join(SCRIPT_DIR, "trunk.ts");
const WRITE_ROOT = join(SCRIPT_DIR, "write-root.sh");
// The review receipt's reader, run as a program.
const AUDIT = join(SCRIPT_DIR, "../../implement-audit/scripts/audit-dedupe.ts");
const RUNNER = process.env.VERIFY_RUNNER || "npm run";
// Seconds one suite may take, whatever unit it belongs to. 1080: on a busy
// machine, with several closes verifying at once, the close's own suites take
// over 480 s and every close that touched .agents/skills/close would fail on
// suites that pass. Still a bound that catches a hung suite, at more than twice
// the slowest measured.
const SUITE_TIMEOUT = process.env.VERIFY_SKILLS_TIMEOUT || "1080";
// A test naming the sibling repo file it reads: `siblingFile("<repo>", "<path>")`
// (pass 1c). The repo is a checkout folder's name under ~/code.
const SIBLING_READ = /siblingFile\(\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,?\s*\)/;

let FAILED = 0;

/** Every line this run printed, so a unit's outcome can be read back (carried). */
const SAID: string[] = [];
const say = (line: string): void => {
  SAID.push(line);
  process.stdout.write(`${line}\n`);
};

// ── Resuming ──
// What the last run passed and nothing changed since reaches is carried; see
// RESUMING above.
/** Each live worktree's HEAD, and its MERGE_HEAD mid-merge, by shared checkout. */
type Heads = Record<string, { head: string; merge?: string }>;
type Extra = {
  result?: string;
  key?: string;
  passed?: string[];
  tempCheck?: string;
  heads?: Heads;
  repos?: Record<string, Digests>;
  /** Each shared checkout pass 1c searched, by its path: its HEAD, and whether its tests read what changed. */
  siblings?: Record<string, { head: string; reader: boolean }>;
};
// The temp-folder check's version, in the resume key and the record (see EVERY
// TEST RUN IN A TEMP FOLDER OF ITS OWN): a record without it was written by a
// verify that did not check, and neither carries a unit nor stamps a landing.
// It also names the product-build check: a record from a verify that never ran
// a product repo's build neither carries nor stamps.
// product-deps-v1: a product worktree's suites run on the packages its own
// lockfile names (productDeps below); a pass recorded before that carries nothing.
const TEMP_CHECK = "temp-folder-v1 product-build-v1 product-deps-v1";
let RUN: {
  file: string;
  snap: ReturnType<typeof snapshot>;
  key: string;
  heads: Heads;
  carry: Set<string>;
  /** The carried units this run reached and printed: the others it did not select. */
  visited: Set<string>;
  passed: string[];
  siblings: Record<string, { head: string; reader: boolean }>;
} | null = null;
const persist = (): void => {
  if (RUN) writeRecord(RUN.file, "incomplete", RUN.snap, { key: RUN.key, passed: RUN.passed, heads: RUN.heads });
};
/**
 * Link a product worktree to the packages its own package-lock.json names
 * (.agents/skills/qa/scripts/deps.ts) before its suites run, so they never pass or fail
 * on whatever node_modules is nearest, which may hold another major of a
 * dependency. A main checkout, a repo with no
 * lockfile or with npm workspaces is left as it was. False, with one FAIL line,
 * when the packages cannot be made to match.
 */
// The product worktrees of this run's ledger (every row but the workbench's):
// verifyUnit gives each of their units the lockfile's packages before it runs.
let PRODUCT_TREES = new Set<string>();
function productDeps(dir: string, label: string): boolean {
  try {
    ensureWorktreeDeps(dir);
    return true;
  } catch (e) {
    if (!(e instanceof DepsError)) throw e;
    say(`FAIL ${label} deps — ${e.message}`);
    say(`     rerun: node --experimental-strip-types .agents/skills/qa/scripts/deps.ts ${shellWord(dir)}`);
    FAILED = 1;
    return false;
  }
}
/** A product repo's root as a unit: its folder, since an app can share the repo's name. */
const ROOT_UNIT = ".";
async function carried(wt: string, label: string, run: () => Promise<void>, unit = label): Promise<void> {
  const id = `${resolve(wt)}\0${unit}`;
  // Already in RUN.passed: every carried unit is written there at the start.
  if (RUN?.carry.has(id)) {
    RUN.visited.add(id);
    say(`ok ${label} (passed in the last run; nothing changed since reaches it)`);
    return;
  }
  const mark = SAID.length;
  await run();
  const lines = SAID.slice(mark);
  const passed = lines.some((l) => l === `ok ${label}` || l.startsWith(`ok ${label} `));
  if (RUN && passed && !lines.some((l) => l.startsWith("FAIL"))) {
    RUN.passed.push(id);
    persist();
  }
}
// The settings every run's results depend on, whatever it ran: a record under
// other settings carries nothing. The content is the record's digests and heads.
function runKey(): string {
  return createHash("sha256")
    .update(JSON.stringify({ runner: RUNNER, timeout: SUITE_TIMEOUT, tempCheck: TEMP_CHECK, rootUnit: ROOT_UNIT }))
    .digest("hex");
}

// Each live worktree's HEAD and MERGE_HEAD, and a line for each one git could
// not answer: `rev-parse -q --verify` exits 1 for no merge, and anything else
// is a failed read, never "no merge".
function headsOf(rows: LedgerRow[]): { heads: Heads; errors: string[] } {
  const heads: Heads = {};
  const errors: string[] = [];
  for (const { wt, shared } of rows) {
    if (wt === "" || !isDir(wt)) continue;
    const git = (args: string[]) =>
      spawnSync("git", ["-C", wt, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const why = (r: ReturnType<typeof git>): string =>
      (r.stderr ?? r.error?.message ?? "").trim().split("\n").pop() || `exited ${r.status}`;
    const head = git(["rev-parse", "HEAD"]);
    if (head.status !== 0) errors.push(`could not read HEAD in ${wt}: ${why(head)}`);
    const merge = git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    if (merge.status !== 0 && merge.status !== 1)
      errors.push(`could not tell whether ${wt} is mid-merge: ${why(merge)}`);
    heads[shared || wt] = {
      head: (head.stdout ?? "").trim(),
      ...(merge.status === 0 ? { merge: (merge.stdout ?? "").trim() } : {}),
    };
  }
  return { heads, errors };
}

/** The paths a git command names, NUL-separated, or why it failed. */
function gitPaths(wt: string, args: string[]): { paths: string[] } | { why: string } {
  const r = spawnSync("git", ["-C", wt, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.status !== 0)
    return { why: (r.stderr ?? r.error?.message ?? "").trim().split("\n").pop() || `exited ${r.status}` };
  return { paths: (r.stdout ?? "").split("\0").filter((p) => p !== "") };
}

// The units a path of `wt` belongs to, by the rules the passes select them by:
// appOf, integrationDirsFor, skillUnitOf and projectUnitsFor, and pass 1b's
// root unit for any path of a product repo.
function unitsOfPath(wt: string, p: string, product: boolean): string[] {
  const f = p.split("/");
  const units: string[] = appOf(wt, p);
  if ((f[0] === "integrations" || f[0] === "packages") && f.length >= 2) units.push(`${f[0]}/${f[1]}`);
  const skill = skillUnitOf(p);
  if (skill) units.push(skill.label);
  if (f[0] === "projects" && f.length >= 4 && (!p.endsWith(".md") || SPEC_TASKS.test(p)))
    units.push(`projects/${f[1]}/${f[2]}`);
  if (product) units.push(ROOT_UNIT);
  return units;
}

/** Every git checkout directly under the code folder (VERIFY_CODE_ROOT overrides ~/code). */
function sharedCheckouts(): string[] {
  const root = process.env.VERIFY_CODE_ROOT || `${process.env.HOME ?? homedir()}/code`;
  if (!isDir(root)) return [];
  return readdirSync(root)
    .sort()
    .map((name) => join(root, name))
    .filter((dir) => exists(join(dir, ".git")));
}

/** Every test file under <root> that names a sibling repo's file, and what it names. */
function siblingReads(
  root: string,
  untracked: boolean,
): { reads: { suite: string; repo: string; path: string }[] } | { why: string } {
  // Every test file that mentions the helper at all, NUL-separated; the
  // file's own text decides what it reads, a call broken over lines included.
  const listed = spawnSync(
    "git",
    [
      "-C",
      root,
      "grep",
      ...(untracked ? ["--untracked"] : []),
      "-I",
      "-l",
      "-z",
      "--full-name",
      "-F",
      "siblingFile(",
      "--",
      "*.test.ts",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  // `git grep` exits 1 when nothing matches: the usual answer, not a failure.
  if (listed.status === 1) return { reads: [] };
  if (listed.status !== 0) return { why: (listed.stderr ?? "").trim().split("\n").pop() || `exited ${listed.status}` };
  const reads: { suite: string; repo: string; path: string }[] = [];
  for (const suite of (listed.stdout ?? "").split("\0").filter((l) => l !== "")) {
    const text = readFileSync(join(root, suite), "utf8");
    for (const m of text.matchAll(new RegExp(SIBLING_READ.source, "g"))) {
      reads.push({ suite, repo: m[1] ?? "", path: m[2] ?? "" });
    }
  }
  return { reads };
}

// The unit ids a change since the last record reaches (RESUMING), and how many
// changed paths that is; or why it cannot be told.
function reachSince(
  prev: Extra,
  rows: LedgerRow[],
  snap: ReturnType<typeof snapshot>,
  heads: Heads,
): { reached: Set<string>; changed: number } | { why: string } {
  const live = rows.filter(({ wt }) => wt !== "" && isDir(wt));
  const wb = workbenchWorktree(rows);
  const reached = new Set<string>();
  const deltaOf = new Map<string, Set<string>>();
  let changed = 0;
  // A worktree the last run verified that is gone now: a sibling reader that
  // read it reads another checkout, and its pass says nothing about that one.
  const gone = Object.keys(prev.heads ?? {}).filter((key) => !(key in heads));
  if (gone.length > 0)
    return { why: `the last run's worktree of ${gone.join(", ")} is no longer in this thread's ledger` };
  for (const { wt, shared } of live) {
    const key = shared || wt;
    const was = prev.heads?.[key];
    const now = heads[key];
    if (!was?.head || !now) return { why: `no earlier HEAD for ${wt}` };
    if (!now.head) return { why: `could not read HEAD in ${wt}` };
    const delta = new Set<string>();
    const before = prev.repos?.[key] ?? {};
    const after = snap[key]?.paths ?? {};
    for (const p of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[p] !== after[p]) delta.add(p);
    const diff = (from: string, to: string): string => {
      if (from === to) return "";
      const r = gitPaths(wt, ["diff", "--name-only", "-z", "--no-renames", from, to]);
      if ("why" in r) return `git diff ${from}..${to} in ${wt} failed: ${r.why}`;
      for (const p of r.paths) delta.add(p);
      return "";
    };
    // A merge's incoming files: what MERGE_HEAD brings past its merge base.
    const incoming = (head: string, merge: string): string => {
      const base = out("git", ["-C", wt, "merge-base", head, merge]);
      if (!base.ok) return `git merge-base ${head} ${merge} in ${wt} failed`;
      return diff(base.stdout, merge);
    };
    const why =
      diff(was.head, now.head) ||
      (now.merge ? incoming(now.head, now.merge) : "") ||
      (was.merge ? incoming(was.head, was.merge) : "");
    if (why) return { why };
    changed += delta.size;
    deltaOf.set(basename(key), delta);
    if (delta.size === 0) continue;
    // The launcher every skill suite runs through: a change to it is a change
    // to how every one of them ran, like a different runner.
    if (wt === wb && delta.has(".agents/skills/run.ts"))
      return { why: "the suite launcher .agents/skills/run.ts changed since that run" };
    // Every folder without a lockfile of its own installs from the root's, so a
    // change there can change what any of them ran on.
    const lock = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock"].find((f) => delta.has(f));
    if (lock) return { why: `${lock} changed at the root of ${wt} since that run` };
    let importers: string[];
    try {
      importers = importerClosure(wt, [...delta], undefined, { wide: true });
    } catch (e) {
      return { why: `could not read the importers: ${(e as Error).message}` };
    }
    for (const p of [...delta, ...importers])
      for (const u of unitsOfPath(wt, p, wt !== wb)) reached.add(`${resolve(wt)}\0${u}`);
  }
  // Another ledger worktree's test that reads a changed file through
  // siblingFile (pass 1c): its unit is reached as if the file were its own.
  if (changed === 0) return { reached, changed };
  for (const { wt } of live) {
    const found = siblingReads(wt, true);
    if ("why" in found) return { why: `could not search ${wt} for the sibling files its tests read: ${found.why}` };
    for (const { suite, repo, path } of found.reads) {
      if (!deltaOf.get(repo)?.has(path)) continue;
      for (const u of unitsOfPath(wt, suite, wt !== wb)) reached.add(`${resolve(wt)}\0${u}`);
    }
  }
  return { reached, changed };
}

// The units of the last run's record this run carries, after its one line
// saying how many, or saying why none (RESUMING above).
function carryFrom(
  prev: Extra,
  rows: LedgerRow[],
  snap: ReturnType<typeof snapshot>,
  heads: Heads,
  headErrors: string[],
): string[] {
  const live = new Set(rows.filter(({ wt }) => wt !== "" && isDir(wt)).map(({ wt }) => resolve(wt)));
  const passed = (Array.isArray(prev.passed) ? prev.passed : []).filter((id) => live.has(id.split("\0")[0] ?? ""));
  // Before the key: a record written before the per-folder carry holds a
  // whole-content key. Said whether or not it passed anything; no record at all
  // is silent.
  if (prev.result !== undefined && prev.heads === undefined) {
    say("verify: carrying nothing — the last record predates per-folder carry");
    return [];
  }
  if (passed.length === 0) return [];
  if (prev.key !== runKey() || prev.tempCheck !== TEMP_CHECK) return [];
  let reach: ReturnType<typeof reachSince>;
  if (headErrors.length > 0) {
    say(`verify: carrying nothing — ${headErrors.join("; ")}`);
    return [];
  }
  try {
    reach = reachSince(prev, rows, snap, heads);
  } catch (e) {
    // Anything else that stops the reach (a listed test file unreadable by the
    // time it is read): an unknown reach could hide a reached unit.
    reach = { why: `could not tell what the change reaches: ${errText(e)}` };
  }
  if ("why" in reach) {
    say(`verify: carrying nothing — ${reach.why}`);
    return [];
  }
  const carry = passed.filter((id) => !reach.reached.has(id));
  if (carry.length > 0)
    say(
      `verify: carrying ${carry.length} unit(s) that passed; ${reach.changed} changed file(s) since that run reach ${passed.length - carry.length}`,
    );
  return carry;
}

/** Run a command; stdout back with `$(…)`'s trailing newlines removed, stderr dropped. */
function out(cmd: string, args: string[], cwd?: string): { ok: boolean; stdout: string } {
  const r = spawnSync(cmd, args, { encoding: "utf8", cwd, stdio: ["ignore", "pipe", "ignore"] });
  return { ok: r.status === 0, stdout: (r.stdout ?? "").replace(/\n+$/, "") };
}

/** Non-empty lines, sorted and deduplicated — `sed '/^$/d' | sort -u`. */
function sortUnique(lines: string[]): string[] {
  return [...new Set(lines.filter((l) => l !== ""))].sort();
}

type LedgerRow = { wt: string; shared: string; branch: string };

// `while IFS=$'\t' read -r WT SHARED BRANCH`: tabs are IFS whitespace, so runs
// of them collapse and the ends are trimmed; the last field keeps the rest of
// the line; and a final line with no newline is never read.
function ledgerRows(ledger: string): LedgerRow[] {
  const lines = readFileSync(ledger, "utf8").split("\n");
  lines.pop();
  return lines.map((line) => {
    const f = line.replace(/^\t+|\t+$/g, "").split(/\t+/);
    return { wt: f[0] ?? "", shared: f[1] ?? "", branch: f.slice(2).join("\t") };
  });
}

// Every path this worktree changed, committed or not. Deliberately three
// questions rather than one `git status --porcelain` parse: porcelain's rename
// rows (`R old -> new`) need a real parser, and getting it wrong silently drops
// an app from the verify set. Each read is NUL-separated (`-z`): without it git
// C-quotes a name holding a tab or a non-ASCII byte, and `"apps/x/…` maps to no
// app at all.
//
// A READ THAT FAILED HALTS. Each git read's status is checked: a failed diff or
// untracked listing contributed no lines, dropped every app it would have named,
// and the close printed "no app files changed" and exited 0 having run nothing.
// The trunk lookup and the `origin/<trunk>` probe are questions whose "no" is an
// answer — a repo with no origin has no committed range to diff — so only the
// three reads that list paths are held to it.
//
// ASKED ONCE PER WORKTREE PER RUN. Every pass and the record ask it again, and
// each answer costs a `trunk.ts` start; the tree they ask about is the one the
// record's digests were taken from at the start.
const CHANGED = new Map<string, string[]>();
// The same listing with rename detection off, asked once per worktree: the
// record's digests and pass 1c read it, so a renamed file's old path is
// digested (as absent) and a test naming that old path runs.
const CHANGED_ALL = new Map<string, string[]>();
function changedPathsAll(wt: string): string[] {
  const hit = CHANGED_ALL.get(wt);
  if (hit) return hit;
  const paths = listChangedPaths(wt, true);
  CHANGED_ALL.set(wt, paths);
  return paths;
}
function changedPaths(wt: string): string[] {
  const hit = CHANGED.get(wt);
  if (hit) return hit;
  const paths = listChangedPaths(wt);
  CHANGED.set(wt, paths);
  return paths;
}

function listChangedPaths(wt: string, noRenames = false): string[] {
  const all: string[] = [];
  // Pass 1c asks with rename detection off: a renamed file is then both its
  // old path and its new one, so a test still reading the old path runs.
  const nr = noRenames ? ["--no-renames"] : [];
  const read = (args: string[]): string[] => {
    const r = spawnSync("git", ["-C", wt, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (r.status !== 0) {
      const why = (r.stderr ?? r.error?.message ?? "").trim().split("\n").pop() || `exited ${r.status}`;
      say(`FAIL verify — could not list the changed files in ${wt}: git ${args.join(" ")}: ${why}`);
      exit(1);
    }
    return (r.stdout ?? "").split("\0");
  };
  // The trunk is asked for per repo rather than spelled `main`: a repo whose
  // trunk is `master` would otherwise fall through to the untracked-only
  // branch below and verify NOTHING it had committed.
  const t = out(process.execPath, ["--experimental-strip-types", TRUNK, wt]);
  const vtrunk = t.ok ? t.stdout : "";
  // A trunk `trunk.ts` names from origin/HEAD before `origin/<trunk>` is a
  // local ref hid every COMMITTED change: only a fetch creates the ref, and
  // land.ts fetches before it measures. Fetched here too, once, so verify sees
  // what the landing will push (otherwise the stamp disagrees with land).
  const hasTrunk = (): boolean => out("git", ["-C", wt, "rev-parse", "--verify", "-q", `origin/${vtrunk}`]).ok;
  if (vtrunk !== "" && !hasTrunk()) out("git", ["-C", wt, "fetch", "-q", "origin", vtrunk]);
  if (vtrunk !== "" && hasTrunk()) {
    all.push(...read(["diff", "-z", ...nr, `origin/${vtrunk}...HEAD`, "--name-only"]));
  }
  // A trunk merge land.ts left uncommitted on a conflict: against HEAD, the
  // tree differs by everything the trunk brought in — other threads' landed
  // work — so it is measured against the merged trunk commit instead, which
  // leaves this thread's edits and its conflict resolutions.
  const merging = out("git", ["-C", wt, "rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok;
  all.push(...read(["diff", "-z", ...nr, merging ? "MERGE_HEAD" : "HEAD", "--name-only"]));
  all.push(...read(["ls-files", "-z", "--others", "--exclude-standard", ...NO_SCRATCH_LS]));
  return sortUnique(all);
}

// The app a repo-relative path belongs to: the nearest folder under `apps/`
// holding a package.json, returned without `apps/` — `<name>` in a flat layout,
// `<domain>/<name>` in a grouped one. With no manifest above the path the app
// is still one (it runs its own `*.test.ts` suites, or is `unverified`), told
// by layout: `<name>` when `apps/<name>/` holds what an app is made of — a code
// file of its own (APP_CODE) or one of an app's folders (src/, tests/ —
// APP_PARTS) — else `<domain>/<name>`. A flat app of src/ and tests/ alone holds
// folders only, and read as a domain its suites under tests/ never ran. A
// domain's own README or config file is not app structure: read as one, any
// such file made a grouped domain a flat app, and apps/ops/dispatcher/index.ts
// ran under "ops" (Contextium v9.2.0 review); nor is a config written as code
// (APP_CONFIG: eslint.config.mjs, vitest.config.ts, a dotfile, tsconfig*),
// which did the same (third review). Nothing for a file directly under `apps/`.
const APP_PARTS = new Set(["src", "lib", "test", "tests", "evals", "scripts"]);
const APP_CODE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const APP_CONFIG = /^\.|\.config\.[^.]+$|^tsconfig/;
function appOf(wt: string, rel: string): string[] {
  const f = rel.split("/");
  if (f[0] !== "apps") return [];
  for (let n = f.length - 1; n >= 2; n--) {
    const d = f.slice(0, n).join("/");
    if (isFile(`${wt}/${d}/package.json`)) return [d.slice("apps/".length)];
  }
  if (f.length < 3) return [];
  const top = `${wt}/apps/${f[1]}`;
  let grouped = false;
  if (f.length >= 4) {
    try {
      grouped = !readdirSync(top, { withFileTypes: true }).some(
        (e) =>
          (e.isFile() && APP_CODE.test(e.name) && !APP_CONFIG.test(e.name)) ||
          (e.isDirectory() && APP_PARTS.has(e.name)),
      );
    } catch {
      grouped = true; // a removed domain folder: its app went with it
    }
  }
  return [grouped ? `${f[1]}/${f[2]}` : (f[1] as string)];
}

// `apps/…` and nothing else. A row with no `apps/` — a product repo's —
// contributes no lines and is silently skipped.
function appDirsFor(wt: string): string[] {
  return sortUnique(changedPaths(wt).flatMap((p) => appOf(wt, p)));
}

// `integrations/<name>/…`, for the ones that declare their own check or test.
//
// WHY THIS EXISTS. Pass 1 mapped `apps/` alone, and pass 2's importer fallback
// fires only when pass 1 verified NOTHING — so a session that touched an app AND
// an integration verified the app and nothing else. That is harmless while no
// integration owns a suite, and stops being harmless the day one does: its tests
// would run on no close at all.
//
// NARROW, on purpose, and the same rule pass 1 applies to an app: only folders
// whose OWN files moved, and only the halves they declare. An integration with
// no scripts contributes nothing and is not even reported — it is not a gap in
// the integration, which by convention has no tsc target of its own.
function integrationDirsFor(wt: string): string[] {
  return sortUnique(
    changedPaths(wt).flatMap((p) => {
      const f = p.split("/");
      return (f[0] === "integrations" || f[0] === "packages") && f.length >= 2 ? [`${f[0]}/${f[1]}`] : [];
    }),
  );
}

// Does this app declare the script? Read as JSON rather than grepped: a
// package.json where "test" appears in a dependency name would match a grep and
// then fail to run.
//
// THREE ANSWERS, NOT TWO. 0 declared, 1 absent, 2 the manifest could not be
// read at all. Collapsing 2 into 1 reported a syntactically broken package.json
// as "unverified" and let the close through — a manifest that cannot be parsed
// is a defect this session may well have just introduced, and it is exactly the
// case where running no checks is least safe.
function hasScript(pkg: string, name: string): 0 | 1 | 2 {
  let scripts: unknown;
  try {
    const parsed: unknown = JSON.parse(readFileSync(pkg, "utf8"));
    if (parsed === null || parsed === undefined) return 2;
    const s = typeof parsed === "object" && "scripts" in parsed ? parsed.scripts : undefined;
    scripts = s || {};
  } catch {
    return 2;
  }
  const v = typeof scripts === "object" && scripts !== null && name in scripts ? Reflect.get(scripts, name) : undefined;
  return typeof v === "string" && v ? 0 : 1;
}

// Shared changed files that an app could import: `integrations/…`, `packages/…`.
// The importer pass below asks who reads these.
function sharedPathsFor(wt: string): string[] {
  return changedPaths(wt).filter((p) => {
    const f = p.split("/");
    return (f[0] === "integrations" || f[0] === "packages") && f.length >= 2;
  });
}

// Which units import what changed? importers.ts answers for land.ts's
// merged-tree check too: every code file under apps/, integrations/ and
// packages/ reading a changed shared file, through a barrel or another shared
// module in turn. Each importer's unit is its app (appOf) or its
// `integrations/<name>` / `packages/<name>`. Matched only by the changed file's
// own path, and only in apps/, an app importing a package's index.ts, which
// re-exports the changed p.ts, was never verified (Contextium v9.2.0 review).
function importerUnitsOf(wt: string, changed: string[]): { apps: string[]; shared: string[] } {
  const files = importerClosure(wt, changed);
  return {
    apps: sortUnique(files.flatMap((p) => appOf(wt, p))),
    shared: sortUnique(files.flatMap((p) => sharedUnit(p) ?? [])),
  };
}

/** A run's exit status and its own wall time in seconds, spawn to settle. */
type Ran = { rc: number; secs: number };

/** Run `argv` in `cwd` with stdout and stderr both in `log`; its exit status. */
function runLogged(argv: string[], cwd: string, log: string, env?: NodeJS.ProcessEnv): Ran {
  const fd = openSync(log, "w");
  const start = now();
  try {
    const [cmd, ...args] = argv;
    const r = spawnSync(cmd ?? "", args, { cwd, env, stdio: ["inherit", fd, fd] });
    if (r.error) {
      // What the shell would have said: the command was not there to run.
      spawnSync("bash", ["-c", 'echo "$1: command not found" >&2; exit 127', "verify", cmd ?? ""], {
        stdio: ["ignore", fd, fd],
      });
      return { rc: 127, secs: now() - start };
    }
    return { rc: r.status ?? 1, secs: now() - start };
  } finally {
    closeSync(fd);
  }
}

// ── Every test run in a temp folder of its own ──
// See EVERY TEST RUN IN A TEMP FOLDER OF ITS OWN in the header. `problems` are
// the FAIL lines the folder adds (left, could not list, could not remove),
// which the caller prints after its own line for the run. `null` means the run
// never ran or threw; the lines saying why are already printed and FAILED set.
type TempRun = Ran & { problems: string[] };
// The per-run folder's name, `v-XXXXXX`. Kept short on purpose: Chromium puts
// its ProcessSingleton socket at `<TMPDIR>/org.chromium.Chromium.XXXXXX/
// SingletonSocket`, 45 characters past TMPDIR, and a Unix socket path holds
// 107, so TMPDIR has 62 to spend, the session's own included. A longer name
// here leaves too little for a browser test's own scratch folder inside it, and
// Chromium then crashes with "Socket path too long".
const RUN_PREFIX = "v-";
// The tool caches that live in TMPDIR, off for every run (see the header).
const CACHES_OFF = { NODE_DISABLE_COMPILE_CACHE: "1", TSX_DISABLE_CACHE: "1" } as const;
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
async function inTempFolder(
  label: string,
  what: string,
  base: NodeJS.ProcessEnv,
  start: (env: NodeJS.ProcessEnv) => Ran | Promise<Ran>,
): Promise<TempRun | null> {
  let dir: string;
  try {
    // Absolute, so a relative TMPDIR still names this folder from a child
    // started in another directory (an app half runs in the app's own). And
    // short (RUN_PREFIX), because Chromium's socket lives inside TMPDIR.
    dir = mkdtempSync(join(resolve(tmpdir()), RUN_PREFIX));
  } catch (e) {
    say(`FAIL ${label} — could not make its temp folder: ${errText(e)}`);
    FAILED = 1;
    return null;
  }
  let ran: Ran | null = null;
  let threw = "";
  const problems: string[] = [];
  try {
    ran = await start({ ...base, TMPDIR: dir, ...CACHES_OFF });
  } catch (e) {
    threw = errText(e);
  } finally {
    // Gone only when it is not there: a stat that fails any other way (a
    // suite that took the search permission off a parent) is no proof it went,
    // so it is listed and removed, and either failure is named.
    let gone = false;
    let realDir = false;
    try {
      realDir = lstatSync(dir).isDirectory();
    } catch (e) {
      gone = (e as NodeJS.ErrnoException).code === "ENOENT";
    }
    if (!gone) {
      try {
        const left = readdirSync(dir).sort();
        if (left.length > 0) {
          const names = `${left.slice(0, 5).join(", ")}${left.length > 5 ? ", …" : ""}`;
          problems.push(`FAIL ${label} ${what} — left ${left.length} in its temp folder: ${names}`);
        }
      } catch (e) {
        problems.push(`FAIL ${label} ${what} — could not list its temp folder ${dir}: ${errText(e)}`);
      }
      try {
        // A suite that took its own folder's permissions away: give them back
        // to remove it. A read-only folder inside it is the suite's to fix.
        // Only a real folder: a suite that put a symlink in its place (dangling
        // or not) has the link itself removed, never its target's mode changed.
        if (realDir) chmodSync(dir, 0o700);
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch (e) {
        problems.push(`FAIL ${label} ${what} — could not remove its temp folder ${dir}: ${errText(e)}`);
      }
    }
  }
  if (ran === null) {
    say(`FAIL ${label} ${what} — could not run: ${threw}`);
    for (const line of problems) say(line);
    FAILED = 1;
    return null;
  }
  return { ...ran, problems };
}

/** A suite's env as verify passes it: its own, less the NODE_TEST_CONTEXT a
 *  `node --test` started under another reports to (it then exits 0 whatever). */
function suiteEnv(): NodeJS.ProcessEnv {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  return env;
}

// Verify one unit. `rel` is its repo-relative DIRECTORY (`apps/sales/sync`,
// `integrations/github`); `app` is the LABEL its result lines carry. The two
// are separate on purpose: an app has always printed `ok <domain>/<app>` with no
// `apps/` prefix, and the result lines are what `/close` quotes and what this
// suite asserts on, so generalizing the directory must not rename the unit.
// `verifyApp` below is the `apps/<domain>/<app>` caller's shorthand.
//
// A UNIT WITH NO package.json, OR ONE THAT DECLARES NEITHER HALF, RUNS ITS OWN
// `*.test.ts` SUITES, the way a project's run (runNodeSuites): returning at
// once with no line at all let a close record a pass with none of a unit's
// tests run. Neither a manifest nor a suite is named `unverified`, never
// silence. A path that names no folder is a deleted unit (the deletion is the
// intent) or a file directly under `apps/<domain>/`: nothing to run, nothing
// to say.
// Whether verifyUnit runs a unit's own `*.test.ts` files rather than its
// manifest's halves: with no package.json, or one declaring neither check nor
// test. A manifest that declares a half (or cannot be parsed) is run by its
// scripts instead, and its `*.test.ts` files run only if its test script runs
// them. One predicate, so a caller deciding whether a unit's suite covers a
// change asks the same question verifyUnit answers.
function runsOwnSuites(dir: string): boolean {
  const pkg = `${dir}/package.json`;
  return !isFile(pkg) || (hasScript(pkg, "check") === 1 && hasScript(pkg, "test") === 1);
}

// Whether verifyUnit runs tests for this unit at all: its own `*.test.ts`
// files under runsOwnSuites, else a declared (or unparseable, which fails) test
// script. A check-only manifest runs no test, whatever files sit beside it.
function unitRunsTests(dir: string): boolean {
  if (runsOwnSuites(dir)) {
    const found = findSuites(dir, false, "*.test.ts");
    return found.rc === 0 && found.suites.length > 0;
  }
  return hasScript(`${dir}/package.json`, "test") !== 1;
}

// `optional`: scripts run after the unit's tests when its manifest declares
// them, never reported missing, whichever way the tests run — a declared
// script beside its own suites, or a manifest with no check or test, runs too.
// `optionalOnly`: run those alone, the unit's tests covered elsewhere (a
// product repo's root whose moved files are all apps with suites of their
// own). A product repo's root passes ["build"].
async function verifyUnit(
  logs: string,
  wt: string,
  rel: string,
  app: string,
  note = "",
  optional: string[] = [],
  optionalOnly = false,
): Promise<void> {
  const dir = `${wt}/${rel}`;
  const pkg = `${dir}/package.json`;
  if (!isDir(dir)) return;
  // A product repo's unit (its root in pass 1b, an app of its own in pass 1 or
  // pass 2) runs on the packages the nearest lockfile names.
  if (PRODUCT_TREES.has(wt) && !productDeps(dir, app)) return;
  const manifest = isFile(pkg);
  // An unparseable manifest (2) is kept, so runHalves names it as a FAIL.
  const declared = manifest ? optional.filter((h) => hasScript(pkg, h) !== 1) : [];
  if (optionalOnly) {
    if (declared.length === 0) return;
    if (!(await runHalves(logs, dir, app, pkg, declared))) say(`ok ${app}${note}`);
    return;
  }
  if (runsOwnSuites(dir)) {
    const r = await runNodeSuites(logs, SUITE_TIMEOUT, wt, rel === "." ? wt : dir, app);
    if (await runHalves(logs, dir, app, pkg, declared)) return;
    if (r === "ok") say(`ok ${app}${note}`);
    else if (r === "none" && manifest) say(`unverified ${app} — no check or test script`);
    else if (r === "none") say(`unverified ${app} — no package.json and no test suites`);
    return;
  }
  const missing = ["check", "test"].filter((h) => hasScript(pkg, h) === 1).join(" or ");
  const present = ["check", "test"].filter((h) => hasScript(pkg, h) !== 1);
  if (await runHalves(logs, dir, app, pkg, [...present, ...declared])) return;
  if (missing !== "") say(`unverified ${app} — no ${missing} script`);
  else say(`ok ${app}${note}`);
}

// Runs each named script of the unit's manifest in a temp folder of its own,
// in order, printing a FAIL line for each red one. True when any failed (and
// FAILED is set): the caller prints nothing more for the unit then.
async function runHalves(logs: string, dir: string, app: string, pkg: string, halves: string[]): Promise<boolean> {
  let appFailed = false;
  for (const half of halves) {
    if (hasScript(pkg, half) === 2) {
      say(`FAIL ${app} ${half} — ${pkg} could not be parsed`);
      appFailed = true;
      FAILED = 1;
      continue;
    }
    const log = `${logs}/${app.replace(/\//g, "-")}-${half}.log`;
    // `${RUNNER} ${HALF}` unquoted: the runner is split into words.
    const runner = RUNNER.split(/[ \t\n]+/).filter((w) => w !== "");
    const r = await inTempFolder(app, half, process.env, (env) => runLogged([...runner, half], dir, log, env));
    if (r === null) {
      appFailed = true;
      continue;
    }
    if (r.rc !== 0) {
      say(`FAIL ${app} ${half} — rerun: cd ${dir} && ${RUNNER} ${half}`);
      say(`     log: ${log}`);
    }
    for (const line of r.problems) say(line);
    if (r.rc === 0 && r.problems.length === 0) continue;
    appFailed = true;
    FAILED = 1;
  }
  return appFailed;
}

// The two `apps/<domain>/<app>` call sites keep their short unit name, so the
// result lines are unchanged; pass 1 keys SEEN by worktree and app.
function verifyApp(logs: string, wt: string, app: string, note = ""): Promise<void> {
  return verifyUnit(logs, wt, `apps/${app}`, app, note);
}

// ── Pass 3 helpers: the skills tree ────────────────────────────────────────
//
// A skill is code, and without this pass it is the only code that closes with
// nothing run against it: `appDirsFor` maps `apps/…` and nothing else, so a
// change under the skills tree contributes zero lines and the close says "no
// app files changed" over a rewritten `land.ts`.
//
// THE UNIT IS THE TOP-LEVEL FOLDER UNDER `.agents/skills/`, not the file. A change to a
// skill's SKILL.md or its references would otherwise run nothing at all, and
// those are exactly the changes that break the scripts beneath them. A changed
// path directly under `.agents/skills/` — `.agents/skills/run.ts`, `.agents/skills/AGENTS.md` — is its
// own unit, `(root)`, whose suites are the ones at `.agents/skills/` itself: the
// launcher every other script depends on was otherwise the single ungated file
// in the tree. A changed path outside `.agents/skills/` is no unit at all —
// except under `.agents/checks/` and `.agents/generators/`, each one unit whose
// suites are every one beneath it: those folders hold the checks and generators
// the close itself leans on, they carry no package.json for pass 1 to find, and
// without a unit of their own their suites would run on no close.
//
// WHICH WORKTREE. The WORKBENCH row. The skills live at `.agents/skills/` of the
// same repo as the code, so the row to read is the one whose worktree holds
// `.agents/skills/` — proven by its tree, in `workbenchWorktree` below, rather
// than matched on a SHARED column. A row without it is a product repo's and
// carries no skills.
//
// COST. A suite runs only for a folder that changed, so a session touching one
// skill pays for that skill's suites, each node:test file one Node start. There
// is no folder cap — the per-suite timeout is the only bound, and a hung suite
// hanging the close is the failure that bound exists to prevent.

/** One pass-3 unit: the label its result lines carry, its repo-relative folder,
 *  and whether only the suites directly in that folder are its own. */
type SkillUnit = { label: string; dir: string; root: boolean; skill: boolean };

// The segment after `.agents/skills/` of every changed path under it, plus `(root)` for
// a file directly under `.agents/skills/`; and `.agents/checks` / `.agents/generators`
// for a changed path anywhere beneath those. Paths anywhere else in the repo —
// `apps/`, `journal/`, `knowledge/` — are not units. Never an empty unit name.
function skillUnitOf(p: string): SkillUnit | null {
  const f = p.split("/");
  if (f[0] !== ".agents" || f.length < 3) return null;
  if (f[1] === "skills") {
    if (f.length === 3) return { label: ".agents/skills/(root)", dir: ".agents/skills", root: true, skill: true };
    return f[2] ? { label: `.agents/skills/${f[2]}`, dir: `.agents/skills/${f[2]}`, root: false, skill: true } : null;
  }
  if (f[1] === "checks" || f[1] === "generators")
    return { label: `.agents/${f[1]}`, dir: `.agents/${f[1]}`, root: false, skill: false };
  return null;
}
function skillUnitsFor(wt: string): SkillUnit[] {
  const units = new Map<string, SkillUnit>();
  for (const p of changedPaths(wt)) {
    const u = skillUnitOf(p);
    if (u) units.set(u.label, u);
  }
  return [...units.keys()].sort().map((k) => units.get(k) as SkillUnit);
}

// `<domain>/<slug>` of every project whose files other than markdown moved.
// A spec's tasks.md selects its project too: it holds the live checks a
// release runs, and a project's suite can guard them.
const SPEC_TASKS = /\/specs\/[^/]+\/tasks\.md$/;
function projectUnitsFor(wt: string): string[] {
  return sortUnique(
    changedPaths(wt).flatMap((p) => {
      const f = p.split("/");
      return f[0] === "projects" && f.length >= 4 && (!p.endsWith(".md") || SPEC_TASKS.test(p))
        ? [`${f[1]}/${f[2]}`]
        : [];
    }),
  );
}

// Which of this thread's worktrees is the WORKBENCH row — the one holding the
// skills? Proven by its tree rather than by its ledger position or its SHARED
// column: `.agents/skills/` is the tree this pass reads. Asking write-root.sh
// which checkout is the workbench would need a cwd inside it, and matching the
// SHARED column would need to know that path first.
function workbenchWorktree(rows: LedgerRow[]): string {
  for (const { wt } of rows) {
    if (wt === "") continue;
    if (isDir(`${wt}/.agents/skills`)) return wt;
  }
  return "";
}

function exists(p: string): boolean {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}

function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Two paths holding the same FILE — bytes, type, and the one permission bit git
// records. Bytes alone called a shared `chmod +x` accounted for, so a mode
// change that nothing would ever land was reported as this session's own work.
function sameFile(a: string, b: string): boolean {
  if (!exists(a) || !exists(b)) return false;
  if (isSymlink(a) || isSymlink(b)) {
    if (!(isSymlink(a) && isSymlink(b))) return false;
    return readlinkSync(a) === readlinkSync(b);
  }
  if (isExecutable(a) !== isExecutable(b)) return false;
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
}

/** `find <dir> [-maxdepth 1] -type f -name <pattern> | sort`, and find's status.
 *  `node_modules` and `.git` are pruned: a product repo's root is searched
 *  when it has no manifest, and a dependency's suite is not the repo's own. */
function findSuites(dir: string, root: boolean, pattern: string): { rc: number; suites: string[] } {
  const prune = ["(", "-name", "node_modules", "-o", "-name", ".git", ")", "-prune", "-o"];
  const r = spawnSync(
    "find",
    [dir, ...(root ? ["-maxdepth", "1"] : []), ...prune, "-type", "f", "-name", pattern, "-print"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const suites = (r.stdout ?? "")
    .split("\n")
    .filter((l) => l !== "")
    .sort();
  return { rc: r.status ?? 1, suites };
}

// Fractional: a limit judged on whole seconds read a 110 ms run that crossed a
// second boundary as a whole second. Monotonic as well: a wall clock stepped
// forward mid-run read a 110 ms run as a timeout.
const now = (): number => performance.now() / 1000;

// Signal numbers for a child that died by one, the way a shell reports it (128+n).
const SIGNUM: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

// Run one suite in `cwd` with stdout and stderr both in `log`, bounded by
// `secs`; its exit status. The bound is a watchdog here, not timeout(1):
// timeout(1) signals the group once and exits with the leader, so a child that
// ignores TERM outlived it; stock macOS has neither timeout nor gtimeout; and
// the clock in the caller — not this status — decides "timed out" anyway. The suite runs as the leader of a
// process group of its own, and the watchdog signals the GROUP, as timeout(1)
// does: a suite's own children (the `sleep` a hung suite waits on) die with it
// rather than outliving the close. TERM first; KILL five seconds later for a
// suite that traps TERM and keeps going.
//
// The leader's exit does not end the cleanup. A leader that exits on TERM can
// leave a child that ignores TERM; once TERM has gone out, the promise settles
// only after the group is empty or the KILL has been sent — resolving on the
// leader's exit cancelled the KILL, and that child outlived the close for good.
//
// Settled, it waits once more, whatever ended the run: until the group is empty
// or 5 s have passed, so a child still writing to the run's temp folder has
// finished before verify lists it (EVERY TEST RUN IN A TEMP FOLDER OF ITS OWN).
// The time it returns is spawn to settle, and the caller judges the limit on
// it, so neither that wait nor the temp folder counts against the suite.
function runBounded(argv: string[], cwd: string, log: string, secs: number, env?: NodeJS.ProcessEnv): Promise<Ran> {
  const fd = openSync(log, "w");
  const start = now();
  return new Promise((done) => {
    const [cmd, ...args] = argv;
    let settled = false;
    let dog: ReturnType<typeof setTimeout> | undefined;
    let killer: ReturnType<typeof setTimeout> | undefined;
    let exitRc: number | undefined;
    let killSent = false;
    const settle = (rc: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(dog);
      clearTimeout(killer);
      closeSync(fd);
      const ran = { rc, secs: now() - start };
      // The group wait is on the same monotonic clock as the run's time: a
      // wall clock stepped forward ended it before a child's write was due.
      const until = performance.now() + 5000;
      const drain = (): void => {
        if (signal(0) && performance.now() < until) setTimeout(drain, 100);
        else done(ran);
      };
      drain();
    };
    const child = spawn(cmd ?? "", args, { cwd, env, stdio: ["ignore", fd, fd], detached: true });
    const signal = (sig: NodeJS.Signals | 0): boolean => {
      try {
        if (child.pid === undefined) return false;
        process.kill(-child.pid, sig);
        return true;
      } catch {
        return false; // The group is already gone.
      }
    };
    child.on("error", () => {
      writeSync(fd, `${cmd ?? ""}: command not found\n`);
      settle(127);
    });
    child.on("exit", (code, sig) => {
      exitRc = code ?? (sig ? 128 + (SIGNUM[sig] ?? 0) : 1);
      // TERM sent and the group still has members: the KILL is due, and the
      // run settles when it has gone out.
      if (killer !== undefined && !killSent && signal(0)) return;
      settle(exitRc);
    });
    dog = setTimeout(() => {
      signal("SIGTERM");
      killer = setTimeout(() => {
        killSent = true;
        signal("SIGKILL");
        if (exitRc !== undefined) settle(exitRc);
      }, 5000);
    }, secs * 1000);
  });
}

// Every `*.test.sh` and `*.test.ts` beneath one unit. Prints its own result
// line(s) and sets FAILED on a red suite. Mirrors verifyApp's vocabulary
// exactly — two output formats in one verify is one too many.
//
// NO CLAUDE_PROJECT_DIR IS EXPORTED TO A SUITE. Skill scripts that need the
// repo climb from their own real directory, which lands on this worktree, so
// none needs it — and it is not harmless: `session-write-root.ts` takes the T3
// branch only when CLAUDE_PROJECT_DIR is unset, so with it set a suite asking
// for the session's write root would be handed a Claude-session worktree keyed
// on the harness session — a stale tree — and fail here while passing from a
// shell.
async function verifySkillUnit(logs: string, timeout: string, wt: string, unit: SkillUnit): Promise<void> {
  const { label, root } = unit;
  const dir = `${wt}/${unit.dir}`;
  // A path naming a directory that no longer exists is a DELETED skill folder,
  // and the deletion is the intent. Nothing to run, nothing to say.
  if (!root && !isDir(dir)) return;
  let unitFailed = false;
  let found = false;
  const limit = Number(timeout);

  const sh = findSuites(dir, root, "*.test.sh");
  if (sh.rc !== 0) {
    // Discovery that FAILED is not discovery that found nothing. Swallowing it
    // reported an unreadable folder as `no test suites`, which reads as a gap
    // in the folder rather than as the close having looked and been unable to.
    say(`FAIL ${label} — could not list its test suites (find exited ${sh.rc})`);
    FAILED = 1;
    return;
  }

  // THE CLOCK, not the exit code, says whether a suite finished. Every
  // exit-code scheme can be forged by the suite: `timeout` returns 124 both
  // when it kills a suite and when a suite exits 124 by itself, and a suite
  // that traps TERM and exits cleanly hands back 0 — which would report a hung
  // suite as green, the one outcome this bound exists to prevent. Wall time
  // cannot be forged. A suite that takes the whole budget is called a timeout
  // whatever it returned; a suite that needs all of it is worth looking at
  // either way.
  const runSuite = async (argv: string[], rel: string, rerun: string): Promise<void> => {
    // The WHOLE repo-relative path is flattened, not the filename taken: suites
    // recurse (`.agents/skills/qa/scripts/tests/lib.test.ts`) and two folders can each
    // hold a `verify.test.ts`, which would otherwise write one log over the
    // other. It begins `skills-` (the `.agents/` prefix dropped), so it cannot
    // collide with an app's `<domain>-<app>-<half>.log`.
    const log = `${logs}/${rel.replace(/^\.agents\//, "").replace(/\//g, "-")}.log`;
    const r = await inTempFolder(label, rel, suiteEnv(), (env) => runBounded(argv, wt, log, limit, env));
    if (r === null) {
      unitFailed = true;
      return;
    }
    if (r.secs >= limit) {
      // "It never finished" and "it finished and failed" are different problems.
      say(`FAIL ${label} ${rel} — timed out after ${timeout}s`);
    } else if (r.rc !== 0) {
      say(`FAIL ${label} ${rel} — rerun: cd ${wt} && ${rerun}`);
    }
    if (r.secs >= limit || r.rc !== 0) say(`     log: ${log}`);
    for (const line of r.problems) say(line);
    if (r.secs < limit && r.rc === 0 && r.problems.length === 0) return;
    unitFailed = true;
    FAILED = 1;
  };

  // Bash suites stay bash: the hooks and a workbench's own folders may still
  // carry them, and a `.test.sh` is run the way it always was.
  for (const suite of sh.suites) {
    found = true;
    const rel = suite.startsWith(`${wt}/`) ? suite.slice(wt.length + 1) : suite;
    await runSuite(["bash", rel], rel, `bash ${rel}`);
  }

  // ── node:test suites (`*.test.ts`) ───────────────────────────────────
  //
  // A folder may keep its suites as `*.test.ts` and carry no `*.test.sh` at
  // all; discovering only shell suites would report it `unverified ... no test
  // suites`, which reads as a folder with no tests rather than as a close that
  // could not see the tests it has.
  //
  // They run out of the SAME worktree, through `.agents/skills/run.ts` when the
  // workbench has that launcher and the suite is a skill's (it owns the
  // type-stripping flag some Node versions need, and its argument is the path
  // under `.agents/skills/`), else with this Node and
  // `--experimental-strip-types` directly — the one form every Node from 22.6
  // parses. A skill script that needs repo code climbs `../../..` from its own
  // directory to `<repo>/…`; the script's real path is inside the repo, so the
  // climb lands on the code under test.
  //
  // A node:test file run directly executes its tests and exits non-zero if any
  // failed, so each file reports for itself and needs no `--test` flag.
  const ts = findSuites(dir, root, "*.test.ts");
  if (ts.rc !== 0) {
    say(`FAIL ${label} — could not list its node:test suites (find exited ${ts.rc})`);
    FAILED = 1;
    return;
  }

  const launcher = unit.skill && isFile(`${wt}/.agents/skills/run.ts`);
  for (const suite of ts.suites) {
    found = true;
    const rel = suite.startsWith(`${wt}/`) ? suite.slice(wt.length + 1) : suite;
    if (launcher) {
      const skRel = rel.startsWith(".agents/skills/") ? rel.slice(".agents/skills/".length) : rel;
      await runSuite(
        [process.execPath, "--experimental-strip-types", ".agents/skills/run.ts", skRel],
        rel,
        `node --experimental-strip-types .agents/skills/run.ts ${skRel}`,
      );
    } else {
      await runSuite(
        [process.execPath, "--experimental-strip-types", rel],
        rel,
        `node --experimental-strip-types ${rel}`,
      );
    }
  }

  if (unitFailed) return;
  if (!found) {
    // Most folders carry no suites of either kind, so this is the COMMON case
    // and must not halt — the same reasoning that reports an app with no
    // `check` unverified.
    say(`unverified ${label} — no test suites`);
  } else {
    say(`ok ${label}`);
  }
}

// Every `*.test.ts` beneath `dir`, each run from the worktree root `wt` with
// the flags layer-2.ts gives a test run in place (`--experimental-test-module-mocks`
// so a mock.module() suite does not read as a regression). Same vocabulary and
// clock as verifySkillUnit. Prints each FAIL under `label` and sets FAILED; the
// caller prints the `ok` or `unverified` line, because what a unit with no
// suites is called depends on what kind of unit it is. One runner for every
// unit that has no manifest to run: a project, and an app, integration, package
// or product repo with no package.json or one declaring neither half.
async function runNodeSuites(
  logs: string,
  timeout: string,
  wt: string,
  dir: string,
  label: string,
): Promise<"ok" | "none" | "failed"> {
  const ts = findSuites(dir, false, "*.test.ts");
  if (ts.rc !== 0) {
    say(`FAIL ${label} — could not list its node:test suites (find exited ${ts.rc})`);
    FAILED = 1;
    return "failed";
  }
  if (ts.suites.length === 0) return "none";
  const limit = Number(timeout);
  const flags = [
    "--test",
    "--experimental-strip-types",
    "--experimental-test-module-mocks",
    "--preserve-symlinks",
    "--preserve-symlinks-main",
  ];
  // A `node --test` started under another one reports to it and exits 0
  // whatever its tests did, so the parent's NODE_TEST_CONTEXT is not passed on.
  let unitFailed = false;
  for (const suite of ts.suites) {
    const rel = suite.startsWith(`${wt}/`) ? suite.slice(wt.length + 1) : suite;
    const log = `${logs}/${rel.replace(/\//g, "-")}.log`;
    const r = await inTempFolder(label, rel, suiteEnv(), (env) =>
      runBounded([process.execPath, ...flags, rel], wt, log, limit, env),
    );
    if (r === null) {
      unitFailed = true;
      continue;
    }
    if (r.secs >= limit) {
      say(`FAIL ${label} ${rel} — timed out after ${timeout}s`);
    } else if (r.rc !== 0) {
      say(`FAIL ${label} ${rel} — rerun: cd ${wt} && node ${flags.join(" ")} ${rel}`);
    }
    if (r.secs >= limit || r.rc !== 0) say(`     log: ${log}`);
    for (const line of r.problems) say(line);
    if (r.secs < limit && r.rc === 0 && r.problems.length === 0) continue;
    unitFailed = true;
    FAILED = 1;
  }
  return unitFailed ? "failed" : "ok";
}

// A project with code and no suites is named `unverified`, as a skill folder
// is, so no unit kind's gap is silent.
async function verifyProjectUnit(logs: string, timeout: string, wt: string, unit: string): Promise<void> {
  const dir = `${wt}/projects/${unit}`;
  if (!isDir(dir)) return;
  const r = await runNodeSuites(logs, timeout, wt, dir, `projects/${unit}`);
  if (r === "ok") say(`ok projects/${unit}`);
  else if (r === "none") say(`unverified projects/${unit} — no test suites`);
}

// ── The record ─────────────────────────────────────────────────────────────

// The records /close writes after verify has run: § 2's project README and
// ROADMAP (and land.ts's promotion of a finished row in them), § 3's journal
// entry, and anything under knowledge/. Every other changed path is code or a
// spec, and moving one after verify passed makes the pass stale.
function isAfterVerifyRecord(p: string): boolean {
  return /^(?:journal|knowledge)\//.test(p) || /^projects\/(?:.*\/)?(?:ROADMAP|README)\.md$/.test(p);
}

// One path's content as git would record it: absent, a symlink's target, or
// the exec bit and the bytes. A directory is a nested repo `ls-files` lists
// whole; its own contents are its own repo's business. Exported for the review
// receipt (.agents/skills/implement-audit/scripts/audit-dedupe.ts), which compares the
// content a review covered the same way.
export function digest(p: string): string {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(p);
  } catch {
    return "absent";
  }
  if (st.isSymbolicLink()) return `link:${readlinkSync(p)}`;
  if (!st.isFile()) return "dir";
  return `${st.mode & 0o111 ? "x" : "-"}:${createHash("sha256").update(readFileSync(p)).digest("hex")}`;
}

type Digests = Record<string, string>;

// Every live ledger worktree's changed paths and their digests, keyed by the
// row's shared checkout: a worktree removed and made again for the same repo
// is the same repo, and unchanged content still matches.
/** One word a shell reads back as itself: bare when safe, else single-quoted. */
function shellWord(w: string): string {
  // A leading `=` is zsh's command lookup, so it is quoted too.
  return /^[\w@%+:,./-][\w@%+=:,./-]*$/.test(w) ? w : `'${w.replace(/'/g, "'\\''")}'`;
}

function snapshot(rows: LedgerRow[]): Record<string, { wt: string; paths: Digests }> {
  const out: Record<string, { wt: string; paths: Digests }> = {};
  for (const { wt, shared } of rows) {
    if (wt === "" || !isDir(wt)) continue;
    const paths: Digests = {};
    for (const p of changedPathsAll(wt)) if (!isAfterVerifyRecord(p)) paths[p] = digest(join(wt, p));
    out[shared || wt] = { wt, paths };
  }
  return out;
}

function writeRecord(file: string, result: string, snap: ReturnType<typeof snapshot>, extra: Extra = {}): void {
  const repos: Record<string, Digests> = {};
  for (const [key, { paths }] of Object.entries(snap)) repos[key] = paths;
  const tmp = `${file}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify({ result, repos, ...extra, tempCheck: TEMP_CHECK })}\n`);
  renameSync(tmp, file);
}

// THE REVIEW RECEIPT. Reviewed code lands only on an independent review of the
// content as it is now: the same reader validate.ts's review path writes for,
// asked of every live ledger worktree. Every thread whose worktrees change a
// reviewed path needs one — a small fix typed into a chat as much as an
// /implement build; a thread that changed only records needs none. A missing
// or crashing reader is a failure, never a pass. Returns the lines to print and
// whether it passed.
function reviewReceipts(tid: string, rows: LedgerRow[]): { ok: boolean; lines: string[] } {
  const wts = rows.map((r) => r.wt).filter((wt) => wt !== "" && isDir(wt));
  if (wts.length === 0) return { ok: true, lines: [] };
  if (!isFile(AUDIT)) return { ok: false, lines: [`FAIL review — the receipt reader is missing: ${AUDIT}`] };
  // A row handed to a fresh thread was reviewed under its original audit owner
  // by another thread; the handoff note in its worktree names it.
  const owner = rowAuditOwner(tid, wts);
  const r = spawnSync(process.execPath, ["--experimental-strip-types", AUDIT, "check", "--owner", owner, ...wts], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = [
    ...(r.stdout ?? "")
      .split("\n")
      .filter((l) => l.startsWith("review: "))
      .map((l) => `ok ${l}`),
    ...(r.stderr ?? "")
      .split("\n")
      .filter((l) => l.startsWith("review: "))
      .map((l) => `FAIL ${l}`),
  ];
  if (r.status === 0) return { ok: true, lines };
  // The explicit dated waiver names what review does not cover (also checked by land.ts).
  const overriddenBy = (process.env.CLOSE_REVIEW_OVERRIDDEN_BY ?? "").trim();
  if (r.status === 1 && lines.some((l) => l.startsWith("FAIL ")) && authorizedToOverrideReview(overriddenBy))
    return {
      ok: true,
      lines: [
        ...lines.map((l) => l.replace(/^FAIL /, "overridden ")),
        `ok review overridden for this landing — ${overriddenBy}`,
      ],
    };
  if (r.status === 1 && lines.some((l) => l.startsWith("FAIL "))) return { ok: false, lines };
  const why = (r.stderr ?? r.error?.message ?? "").trim().split("\n").pop() || `exited ${r.status}`;
  return { ok: false, lines: [...lines, `FAIL review — the receipt check could not run: ${why}`] };
}

/** A shared checkout's HEAD, or "" for one git cannot answer (no commit yet), alike at the run and the stamp. */
function checkoutHead(checkout: string): string {
  const h = spawnSync("git", ["-C", checkout, "rev-parse", "-q", "--verify", "HEAD"], { encoding: "utf8" });
  return h.status === 0 ? (h.stdout ?? "").trim() : "";
}

// --stamped: the record against the worktrees as they are now. Runs no suite.
// A worktree with nothing changed needs no stamp — a thread that wrote only
// records, or one whose earlier landing already put its work on the trunk.
function stamped(file: string, rows: LedgerRow[], tid: string, review: boolean): never {
  const now = snapshot(rows);
  const heads = review ? null : headsOf(rows);
  const receipts = review ? reviewReceipts(tid, rows) : { ok: true, lines: [] };
  const unreviewed = receipts.lines.filter((l) => l.startsWith("FAIL ")).map((l) => `verify: ${l.slice(5)}`);
  // Before the last review every live worktree is compared, a clean one too:
  // one whose edits were put back reads clean, yet what passed was the edits.
  const moved = Object.entries(now).filter(([, { paths }]) => !review || Object.keys(paths).length > 0);
  // The worktree under review must be one the ledger holds: a ledger a
  // handoff emptied, or one holding only other worktrees, checked nothing of it.
  const outside: string[] = [];
  if (!review) {
    const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
    const here = top.status === 0 ? (top.stdout ?? "").trim() : "";
    const real = (p: string): string => {
      try {
        return realpathSync(p);
      } catch {
        return resolve(p);
      }
    };
    if (here !== "" && !rows.some(({ wt }) => wt !== "" && real(wt) === real(here)))
      outside.push(`verify: ${here} is not in this thread's ledger — run verify.ts --before-review from it`);
  }
  if (
    moved.every(([, { paths }]) => Object.keys(paths).length === 0) &&
    unreviewed.length === 0 &&
    outside.length === 0 &&
    (review || !isFile(file))
  )
    return exit(0);
  let rec: {
    result?: unknown;
    repos?: Record<string, Digests>;
    tempCheck?: unknown;
    heads?: Heads;
    siblings?: Record<string, { head: string; reader: boolean }>;
  } | null = null;
  if (isFile(file)) {
    try {
      rec = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      rec = null;
    }
  }
  const why: string[] = [...unreviewed, ...outside];
  for (const [key, { wt, paths }] of moved) {
    if (rec === null) {
      why.push(`verify: ${wt}: verify never ran on this worktree`);
      continue;
    }
    if (rec.result !== "pass") {
      why.push(`verify: ${wt}: the last run ${rec.result === "incomplete" ? "did not finish" : "failed"}`);
      continue;
    }
    if (rec.tempCheck !== TEMP_CHECK) {
      why.push(`verify: ${wt}: verify has changed since this record — run verify.ts again`);
      continue;
    }
    const was = rec.repos?.[key];
    if (!was) {
      why.push(`verify: ${wt}: verify never ran on this worktree`);
      continue;
    }
    const differ = sortUnique([...Object.keys(paths), ...Object.keys(was)]).filter((p) => paths[p] !== was[p]);
    if (differ.length > 0) why.push(`verify: ${wt}: changed since verify passed: ${differ.join(", ")}`);
  }
  // Before the last review a commit or a merge of main counts too, in every
  // live worktree the ledger holds, a clean one included: the thread's own
  // files can read the same while the code they run with, or a sibling repo's
  // test that reads them (pass 1c), moved. land.ts's stamp keeps
  // its content rule; its merged-tree check covers a merge.
  // A record that is no pass was said above for the worktrees that moved.
  if (heads !== null && rec !== null && rec.result === "pass") {
    const then = rec.heads ?? {};
    for (const { wt, shared } of rows) {
      const now = heads.heads[shared || wt];
      if (now === undefined) continue; // not a live worktree
      const was = then[shared || wt];
      if (heads.errors.length > 0 || !was)
        why.push(
          `verify: ${wt}: HEAD moved since verify passed, or could not be compared${heads.errors.length > 0 ? `: ${heads.errors.join("; ")}` : ""}`,
        );
      else if (now.head !== was.head || now.merge !== was.merge)
        why.push(
          `verify: ${wt}: HEAD moved since verify passed (${was.head.slice(0, 8)} → ${now.head.slice(0, 8)}${now.merge ? `, merging ${now.merge.slice(0, 8)}` : ""})`,
        );
    }
  }
  if (heads !== null && rec !== null && rec.result === "pass") {
    if (rec.siblings === undefined)
      why.push("verify: the last run kept no shared checkouts — run verify.ts --before-review again");
    // Shared checkouts move all day, so one that moved holds the review only
    // when its tests read what this thread changed, then or now: keeping every
    // move would refuse nearly every run, and keeping only the readers would
    // miss a checkout that gains such a test.
    const changedIn = new Map<string, Set<string>>();
    for (const [key, { paths }] of Object.entries(now)) changedIn.set(basename(key), new Set(Object.keys(paths)));
    // One cloned since that run was searched by nothing.
    const held = new Set(rows.flatMap(({ wt, shared }) => (wt !== "" && isDir(wt) ? [basename(shared || wt)] : [])));
    const known: Record<string, { head: string; reader: boolean } | undefined> = { ...rec.siblings };
    if (rec.siblings !== undefined)
      for (const dir of sharedCheckouts()) if (!(dir in known) && !held.has(basename(dir))) known[dir] = undefined;
    for (const [checkout, was] of Object.entries(known)) {
      const since = was === undefined ? "new" : "moved";
      if (was !== undefined && checkoutHead(checkout) === was.head) continue;
      if (was?.reader) {
        why.push(`verify: ${checkout}: moved since verify passed`);
        continue;
      }
      const found = siblingReads(checkout, false);
      if ("why" in found)
        why.push(
          `verify: ${checkout}: ${since} since verify passed, and its tests could not be searched: ${found.why}`,
        );
      else if (found.reads.some(({ repo, path }) => changedIn.get(repo)?.has(path)))
        why.push(`verify: ${checkout}: ${since} since verify passed, and its tests read what this thread changed`);
    }
  }
  if (why.length === 0) return exit(0);
  process.stderr.write(why.map((l) => `${l}\n`).join(""));
  return exit(1);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const STAMPED = args.includes("--stamped");
  const BEFORE_REVIEW = args.includes("--before-review");
  if (args.length !== new Set(args).size || args.some((a) => a !== "--stamped" && a !== "--before-review")) {
    process.stderr.write("usage: verify.ts [--stamped] [--before-review]\n");
    exit(2);
  }
  const tid = spawnSync(process.execPath, ["--experimental-strip-types", THREAD, "--id"], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  });
  // The id is stdout alone: a Node 22.x writes a type-stripping warning to
  // stderr on every run, and merged in it named a thread with no ledger, so the
  // close verified nothing and exited 0. stderr is read only for the refusal.
  if (tid.status !== 0) {
    const err = (tid.stderr ?? "").split("\n").filter((l) => l !== "");
    const why = err.filter((l) => l.startsWith("thread: ")).pop() ?? err.pop() ?? `thread.ts exited ${tid.status}`;
    process.stderr.write(`verify: ${why.replace(/^thread: /, "")}\n`);
    exit(2);
  }
  const TID = (tid.stdout ?? "").replace(/\n+$/, "");

  const threadDir = `${process.env.HOME ?? homedir()}/.cache/workbench/threads/${TID}`;
  const LEDGER = `${threadDir}/worktrees`;
  const RECORD = `${threadDir}/verified`;

  // A question about the last run, asked of the ledger as it stands: it
  // registers nothing, because land.ts has seeded the ledger by the time it asks.
  if (STAMPED) {
    if (!isFile(LEDGER)) {
      // land.ts seeds the ledger before it asks, so its stamp reads no ledger
      // as nothing changed. Before the last review it means no run here has
      // registered a worktree, so none checked one, whatever it recorded: its
      // first run registers this thread's T3 worktree.
      if (!BEFORE_REVIEW) exit(0);
      process.stderr.write(
        "verify: verify has not run in this thread — run verify.ts --before-review; if it registers no worktree, run write-root.sh . from the thread's worktree first\n",
      );
      exit(1);
    }
    stamped(RECORD, ledgerRows(LEDGER), TID, !BEFORE_REVIEW);
  }

  // What the last run passed, read before this run replaces its record.
  let PREV: Extra = {};
  if (isFile(RECORD)) {
    try {
      PREV = JSON.parse(readFileSync(RECORD, "utf8")) as Extra;
    } catch {
      PREV = {};
    }
  }
  // Whatever an earlier run recorded stops counting now: a run that halts
  // anywhere below leaves `incomplete` behind, never that run's pass.
  mkdirSync(threadDir, { recursive: true });
  writeRecord(RECORD, "incomplete", {}, { heads: {} });

  // REGISTER THE THREAD'S OWN WORKTREE BEFORE READING THE LEDGER. A session that
  // edited only app code has never called the resolver — nothing asked it where
  // to write, because the harness had already put it in the right tree. Its
  // ledger is therefore empty, and a verify that just reads the ledger prints
  // "nothing to verify" and exits 0. The journal step then registers that
  // worktree anyway, and Land commits app changes no check ever ran against — a
  // case fixtures that pre-seed a ledger never see. The resolver is idempotent,
  // so this is free on every later close.
  const t3 = out(process.execPath, ["--experimental-strip-types", THREAD, "--worktree"]);
  const T3_WT = t3.stdout;
  // A registration that failed is a FAIL, never skipped: with no ledger behind it
  // the close would print "nothing to verify" over outstanding app changes.
  // A worktree the ledger already lists is registered: the resolver would
  // change nothing, and it costs a second of every run (land.ts's own suite
  // repeats verify in every landing case).
  const listed =
    isFile(LEDGER) &&
    readFileSync(LEDGER, "utf8")
      .split("\n")
      .some((l) => l.split("\t")[0] === T3_WT);
  if (T3_WT !== "" && isDir(T3_WT) && !listed) {
    const reg = spawnSync("bash", [WRITE_ROOT, T3_WT], { encoding: "utf8", stdio: ["inherit", "ignore", "pipe"] });
    if (reg.status !== 0) {
      const why = (reg.stderr ?? reg.error?.message ?? "").trim().split("\n").pop() || `exited ${reg.status}`;
      say(`FAIL verify — could not register ${T3_WT}: ${why.replace(/^write-root: /, "")}`);
      exit(1);
    }
  }

  // What `land.ts` has already put on a trunk, one `<shared-path>\t<sha>` row per
  // landing. Read here for one question only: is a ledger row whose worktree is
  // gone a LOSS or a completed landing?
  const LANDED = `${threadDir}/landed`;
  const LOGS = `${threadDir}/verify`;

  if (!isFile(LEDGER)) {
    if (PREV.result !== undefined && PREV.heads === undefined)
      say("verify: carrying nothing — the last record predates per-folder carry");
    say("verify: this thread owns no worktrees yet — nothing to verify");
    writeRecord(RECORD, "pass", {}, { heads: {} });
    exit(0);
  }

  mkdirSync(LOGS, { recursive: true });
  const rows = ledgerRows(LEDGER);
  // Every suite below reads its sibling repos at this thread's worktrees of
  // them, not the shared checkouts the change has not reached (sibling-env.ts).
  Object.assign(process.env, siblingDirEnv(rows, process.env));
  const SEEN: string[] = [];
  // The integrations and packages pass 1 verified, so pass 2 runs none twice.
  const SHARED_SEEN = new Set<string>();
  // The first worktree to log a unit's name logs in LOGS; another worktree
  // logging the same name (another repo's apps/web/site) logs under a folder
  // keyed by its full path, so neither overwrites the other. Keyed by the
  // folder's basename, two product worktrees of one name shared a folder and
  // the second FAIL line's log held the third repo's output (Contextium
  // v9.2.0 review).
  const NAMES = new Map<string, string>();
  const logsFor = (wt: string, unit: string): string => {
    const first = NAMES.get(unit);
    if (first === undefined) NAMES.set(unit, wt);
    if (first === undefined || first === wt) return LOGS;
    const id = createHash("sha256").update(resolve(wt)).digest("hex").slice(0, 12);
    const dir = join(LOGS, `${basename(wt)}-${id}`);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  // The content this run verifies, taken before any suite runs.
  const SNAP = snapshot(rows);
  const { heads: HEADS, errors: HEAD_ERRORS } = headsOf(rows);
  // Written to the record before any unit runs: a run cut off part way keeps them.
  const CARRY = carryFrom(PREV, rows, SNAP, HEADS, HEAD_ERRORS);
  RUN = {
    file: RECORD,
    snap: SNAP,
    key: runKey(),
    // A HEAD or MERGE_HEAD git could not answer is no baseline for the next
    // run: it finds no earlier HEAD and carries nothing.
    heads: HEAD_ERRORS.length > 0 ? {} : HEADS,
    carry: new Set(CARRY),
    visited: new Set(),
    passed: [...CARRY],
    siblings: {},
  };
  persist();

  const WORKBENCH_WT = workbenchWorktree(rows);
  PRODUCT_TREES = new Set(rows.map((r) => r.wt).filter((wt) => wt !== "" && wt !== WORKBENCH_WT));

  // ── Pass 1: apps whose own files moved ─────────────────────────────────────

  for (const { wt } of rows) {
    if (wt === "" || !isDir(wt)) continue;

    for (const app of appDirsFor(wt)) {
      // Keyed by worktree AND app: one name in two repos (apps/web/site in the
      // workbench and in a product repo) is two apps. Keyed by the name alone,
      // the second repo's app never ran, and pass 1b then skipped that repo's
      // root on the grounds that its app suite had (Contextium v9.2.0 review).
      const key = `${wt}\0${app}`;
      if (SEEN.includes(key)) continue;
      SEEN.push(key);
      await carried(wt, app, () => verifyApp(logsFor(wt, app), wt, app));
    }

    // The integrations whose own files moved AND which declare a half to run.
    // Kept out of SEEN: SEEN is what pass 2 tests for "did pass 1 verify an APP",
    // and an integration verifying itself must not suppress the importer fallback
    // for the apps that read it.
    // One that exists and cannot be parsed (hasScript's 2) goes to verifyUnit,
    // which fails it — skipping it read a broken package.json as "declares no
    // suite" and let the close through. One with no manifest, or declaring
    // neither half, goes too when it carries `*.test.ts` suites: skipping it ran
    // none of the suites such an integration carries. Silence is
    // kept only for one with nothing at all to run, the convention above.
    for (const integ of integrationDirsFor(wt)) {
      const pkg = `${wt}/${integ}/package.json`;
      const declares = isFile(pkg) && !(hasScript(pkg, "test") === 1 && hasScript(pkg, "check") === 1);
      if (!declares) {
        const found = findSuites(`${wt}/${integ}`, false, "*.test.ts");
        if (!isDir(`${wt}/${integ}`) || (found.rc === 0 && found.suites.length === 0)) continue;
      }
      await carried(wt, integ, () => verifyUnit(logsFor(wt, integ), wt, integ, integ));
      SHARED_SEEN.add(`${wt}\0${integ}`);
    }
  }

  // ── Pass 1b: product repos whose own files moved ───────────────────────────
  //
  // A ledger row that is not the workbench worktree is a product repo's (a
  // site, an app with a repo of its own). When anything in it moved and its
  // root carries a package.json, its own `check` and `test` run from that
  // root, exactly as an app's do, then its `build` when it declares one, and a red half fails the close: a product
  // repo whose push builds without testing is tested here or nowhere.
  // Labelled by the repo's name. Kept out of SEEN, which is about APPS.
  // A root with no package.json runs its own `*.test.ts` suites, or is named
  // `unverified`, as an app is.
  const PRODUCT_SKIP = workbenchWorktree(rows);
  for (const { wt, shared } of rows) {
    if (wt === "" || wt === PRODUCT_SKIP || !isDir(wt)) continue;
    const moved = changedPaths(wt);
    if (moved.length === 0) continue;
    // A product repo with apps/ of its own has those verified as apps; its root
    // suites still run when any moved file is not an app's with a suite of its
    // own — a root config, a contract test, or an app file the root tests
    // (Contextium v9.2.0 review).
    let rootTests = true;
    if (isDir(`${wt}/apps`)) {
      const ownSuite = (p: string): boolean => {
        // The app pass 1 verifies this file under (appOf).
        const [app] = appOf(wt, p);
        if (app === undefined) return false;
        // The app pass's own criteria: a declared (or broken) test script, or
        // the app's *.test.ts files when it declares neither half. A
        // check-only manifest runs no test, so its test files cover nothing.
        return unitRunsTests(`${wt}/apps/${app}`);
      };
      rootTests = moved.some((p) => !ownSuite(p));
    }
    const repo = basename(shared || wt);
    // Its build too, when declared: a push can pass check and test, then fail
    // its build on a server-only module in the browser bundle, and leave the
    // trunk undeployable.
    // Moved files all covered by their apps' own suites still build the root.
    await carried(wt, repo, () => verifyUnit(logsFor(wt, repo), wt, ".", repo, "", ["build"], !rootTests), ROOT_UNIT);
  }

  // ── Pass 1c: other repos' suites that read a file this thread changed ─────
  //
  // A product repo's test that holds its copy of a rule to a sibling repo's
  // file names that file as `siblingFile("<repo>", "<path>")`, a helper of the
  // reading repo's own. Pass 1b runs such a test only when its own
  // repo's files moved, so a change to the file it reads would land unchecked
  // and break the reading repo's next push. So every git checkout
  // directly under ~/code (VERIFY_CODE_ROOT overrides) is asked which of its
  // `*.test.ts` files name a sibling file, and a suite naming one that this
  // thread's worktree of that repo changed runs here: from this thread's
  // worktree of the reading repo when it holds one, else from its shared
  // checkout, with the UPSTREAM_<REPO>_DIR variables above pointing it at the
  // changed files. A suite is searched for and run in the same tree, the
  // untracked suites of a worktree included: with `node --test`, or, when the
  // repo's manifest declares a `test:siblings` script (a preload, a variable
  // its contract tests need), through that script with the suite appended, so
  // the repo's own shell reads its quoting and settings. A reader is run here even when pass 1b
  // ran its repo: that run reads whatever upstream its manifest points at,
  // this one the worktree whose change selected the suite. Never carried: the
  // shared checkout it may run from is not in the content key.
  const changedIn = new Map<string, Set<string>>();
  const worktreeOf = new Map<string, string>();
  for (const { wt, shared } of rows) {
    if (wt === "" || !isDir(wt)) continue;
    const repo = basename(shared || wt);
    worktreeOf.set(repo, wt);
    changedIn.set(repo, new Set(changedPathsAll(wt)));
  }
  for (const checkout of sharedCheckouts()) {
    const reader = basename(checkout);
    const held = worktreeOf.get(reader);
    const root = held ?? checkout;
    // Its HEAD, for the stamp before the last review: these suites are never
    // carried, so a commit there after this run can fail the close's.
    // A search that fails keeps it as no reader; the stamp searches it again.
    if (held === undefined && RUN) RUN.siblings[checkout] = { head: checkoutHead(checkout), reader: false };
    const found = siblingReads(root, held !== undefined);
    if ("why" in found) {
      // Which of its suites are due is unknown, so none can be called passed.
      say(`FAIL ${reader} — could not search its tests for the sibling files they read: ${found.why}`);
      FAILED = 1;
      continue;
    }
    const due: string[] = [];
    const reads = new Map<string, string>();
    // The repos each suite reads a changed file of, pinned to this thread's
    // worktree of each whatever UPSTREAM_<REPO>_DIR the caller set.
    const pins = new Map<string, Record<string, string>>();
    for (const { suite, repo, path } of found.reads) {
      const upstream = worktreeOf.get(repo);
      if (upstream === undefined || !changedIn.get(repo)?.has(path)) continue;
      if (!due.includes(suite)) due.push(suite);
      if (!reads.has(suite)) reads.set(suite, `${repo} ${path}`);
      const pin = pins.get(suite) ?? {};
      pin[`UPSTREAM_${repo.toUpperCase().replace(/\W/g, "_")}_DIR`] = upstream;
      pins.set(suite, pin);
    }
    // The HEAD read before the search stays: a commit that landed during it was
    // not searched, and a later HEAD would hide it from the stamp.
    const noted = held === undefined ? RUN?.siblings[checkout] : undefined;
    if (noted) noted.reader = due.length > 0;
    if (due.length === 0) continue;
    const label = reader;
    // The repo's own command for its contract tests, when it declares one.
    const viaScript = hasScript(join(root, "package.json"), "test:siblings") === 0;
    const flags = [
      "--test",
      "--experimental-strip-types",
      "--experimental-test-module-mocks",
      "--preserve-symlinks",
      "--preserve-symlinks-main",
    ];
    const { NODE_TEST_CONTEXT: _, ...inherited } = process.env;
    let red = false;
    for (const suite of due) {
      const pin = pins.get(suite) ?? {};
      const env = { ...inherited, ...pin };
      const log = `${logsFor(root, label)}/${label}-${suite.replace(/\//g, "-")}.log`;
      const limit = Number(SUITE_TIMEOUT);
      const argv = viaScript
        ? [...RUNNER.split(/[ \t\n]+/).filter((w) => w !== ""), "test:siblings", "--", suite]
        : [process.execPath, ...flags, suite];
      // In this thread's product worktree, the suite runs on the packages the
      // lockfile nearest it names (an app may have its own). The repo's root gets
      // its own too only when its test:siblings command (a preload) runs from there.
      const suiteDir = join(root, dirname(suite));
      const rootToo = viaScript && suiteDir !== join(root, ".");
      if (held !== undefined && !((!rootToo || productDeps(root, label)) && productDeps(suiteDir, label))) {
        red = true;
        continue;
      }
      const r = await inTempFolder(label, suite, env, (runEnv) => runBounded(argv, root, log, limit, runEnv));
      if (r === null) {
        red = true;
        continue;
      }
      const rc = r.rc;
      if (r.secs >= limit) say(`FAIL ${label} ${suite} — timed out after ${SUITE_TIMEOUT}s`);
      else if (rc !== 0) {
        // Every UPSTREAM_<REPO>_DIR the run had, so the rerun reads the same trees.
        const vars = Object.entries(env)
          .filter(([k, v]) => /^UPSTREAM_\w+_DIR$/.test(k) && v)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => `${k}=${shellWord(v ?? "")}`)
          .join(" ");
        say(`FAIL ${label} ${suite} — it reads ${reads.get(suite)}, which this thread changed; update ${label}'s`);
        const cmd = viaScript ? `${RUNNER} test:siblings --` : `node ${flags.map(shellWord).join(" ")}`;
        say(`     copy in a worktree of it (bash .agents/skills/close/scripts/write-root.sh ${shellWord(checkout)})`);
        say(`     rerun: cd ${shellWord(root)} && ${vars} ${cmd} ${shellWord(suite)}`);
        // Its repo's `test` script is not read: a suite that needs a preload
        // or a setting from it fails here, loudly, until the repo names them.
        if (!viaScript)
          say(
            `     a suite that needs ${label}'s setup to run names it as a "test:siblings" script in its package.json`,
          );
      }
      if (r.secs >= limit || rc !== 0) say(`     log: ${log}`);
      for (const line of r.problems) say(line);
      if (r.secs < limit && rc === 0 && r.problems.length === 0) continue;
      red = true;
      FAILED = 1;
    }
    if (!red) say(`ok ${label} (${due.join(", ")}: reads what this thread changed)`);
  }

  // ── Pass 2: nothing moved in any app, but shared code did ──────────────────
  //
  // Only reached when pass 1 verified nothing, so the narrow scope is untouched
  // for every session that edited an app.

  if (SEEN.length === 0) {
    const CAP = process.env.VERIFY_IMPORTER_CAP || "8";
    const candidates: { wt: string; app: string }[] = [];
    const sharedCandidates: { wt: string; unit: string }[] = [];
    for (const { wt } of rows) {
      if (wt === "" || !isDir(wt)) continue;
      const changedShared = sharedPathsFor(wt);
      if (changedShared.length === 0) continue;
      let units: { apps: string[]; shared: string[] };
      try {
        units = importerUnitsOf(wt, changedShared);
      } catch (e) {
        say(`FAIL verify — could not read the importers of the shared code ${wt} changed: ${(e as Error).message}`);
        exit(1);
      }
      for (const app of units.apps) candidates.push({ wt, app });
      for (const unit of units.shared) {
        if (SHARED_SEEN.has(`${wt}\0${unit}`)) continue;
        // The silence rule pass 1 applies: a unit with nothing to run says nothing.
        const pkg = `${wt}/${unit}/package.json`;
        const declares = isFile(pkg) && !(hasScript(pkg, "test") === 1 && hasScript(pkg, "check") === 1);
        if (!declares) {
          const found = findSuites(`${wt}/${unit}`, false, "*.test.ts");
          if (found.rc === 0 && found.suites.length === 0) continue;
        }
        sharedCandidates.push({ wt, unit });
      }
    }

    const COUNT = candidates.length + sharedCandidates.length;
    if (COUNT > 0) {
      say(`verify: no app files changed — verifying ${COUNT} unit(s) that import the shared code this thread touched`);
      for (const { wt, app } of candidates) {
        SEEN.push(`${wt}\0${app}`);
        if (COUNT > Number(CAP)) {
          // Named, not run. Silence would be the real failure here; a close that
          // takes ten minutes is its own kind of failure.
          say(`unverified ${app} — imports shared code, and ${COUNT} importers is past the cap of ${CAP}`);
        } else {
          await carried(wt, app, () =>
            verifyApp(logsFor(wt, app), wt, app, " (imports shared code this thread changed)"),
          );
        }
      }
      for (const { wt, unit } of sharedCandidates) {
        if (COUNT > Number(CAP))
          say(`unverified ${unit} — imports shared code, and ${COUNT} importers is past the cap of ${CAP}`);
        else await carried(wt, unit, () => verifyUnit(logsFor(wt, unit), wt, unit, unit));
      }
    }
  }

  // ── Pass 3: the skills tree ────────────────────────────────────────────────

  const SKILLS_SEEN: string[] = [];
  const SKILLS_TIMEOUT = SUITE_TIMEOUT;
  const WB_WT = workbenchWorktree(rows);

  if (WB_WT === "") {
    // NO LIVE WORKBENCH ROW. SILENCE HERE WAS A FALSE SUCCESS: everything below
    // keys off this one row, so without it a session that edited skills closes
    // having verified none of it and exits 0 saying nothing.
    //
    // A LANDED ROW IS NOT A LOST ONE. `land.ts` removes each worktree after it
    // lands and does NOT prune the ledger — so after any successful close the rows
    // outlive the directories, and a SECOND close of the same thread halted here
    // every time with nothing actually wrong. `land.ts` itself reads the same
    // state and treats those rows as spent; this said they were missing. The two
    // now agree, and on the same evidence: the repo's own row in `landed`. A row
    // that vanished WITHOUT landing took uncommitted or unpushed work with it, and
    // `land.ts` refuses that too (`worktree missing before landing`).
    //
    // The apps pass skips an unreadable row. Here that silence would suppress
    // the only evidence left, in exactly the case that needs noise.
    const landed = isFile(LANDED)
      ? readFileSync(LANDED, "utf8")
          .split("\n")
          .filter((l, i, all) => !(i === all.length - 1 && l === ""))
          .map((l) => l.split("\t")[0] ?? "")
      : [];
    for (const { wt, shared } of rows) {
      if (wt === "") continue;
      if (isDir(wt)) continue;
      if (landed.includes(shared)) {
        say(`unverified skills — ledger worktree ${wt} already landed and was removed`);
        SKILLS_SEEN.push("(landed)");
      } else {
        say(`FAIL skills — ledger worktree ${wt} is missing`);
        SKILLS_SEEN.push("(ledger)");
        FAILED = 1;
      }
    }
    if (SKILLS_SEEN.length === 0) {
      // Every row is live and none is the workbench. Reported in the vocabulary a
      // gap already has — `unverified`, not `FAIL` — because a thread with no
      // workbench row is not a defect this session introduced, and halting every
      // such close would be the same over-reach the backstop's attribution rule
      // exists to avoid.
      say(
        "unverified skills — no worktree this thread owns holds .agents/skills/, so no skill folder was checked",
      );
      SKILLS_SEEN.push("(unresolved)");
    }
  } else {
    // The SHARED column of the workbench row: the checkout the `~/.agents/skills`
    // link points into, read by the backstop below. Split on single tabs, as
    // `awk -F'\t'` does.
    const WB_SHARED =
      readFileSync(LEDGER, "utf8")
        .split("\n")
        .map((l) => l.split("\t"))
        .find((f) => f[0] === WB_WT)?.[1] ?? "";
    const SKILLS_OWNED = new Set(changedPaths(WB_WT));
    let SKILLS_TOUCHED = false;

    for (const unit of skillUnitsFor(WB_WT)) {
      // Only a skills unit is evidence for the backstop's attribution below: the
      // link exposes `.agents/skills/`, and a checks-only session touched none of it.
      if (unit.skill) SKILLS_TOUCHED = true;
      SKILLS_SEEN.push(unit.label);
      await carried(WB_WT, unit.label, () => verifySkillUnit(LOGS, SKILLS_TIMEOUT, WB_WT, unit));
    }

    for (const unit of projectUnitsFor(WB_WT)) {
      await carried(WB_WT, `projects/${unit}`, () => verifyProjectUnit(LOGS, SKILLS_TIMEOUT, WB_WT, unit));
    }

    // ── The backstop ─────────────────────────────────────────────────────────
    //
    // The write guard fails OPEN on any Bash form it cannot parse, and the
    // `~/.agents/skills` link still points into `.agents/skills/` of the landed checkout,
    // so a write through it lands in the SHARED checkout of the workbench row — in
    // no worktree, where no close will ever commit it. Only `.agents/skills/` is asked:
    // that is the tree the link exposes, and the rest of that checkout is
    // land.ts's report (`shared checkout ... not advanced`), not this pass's.
    //
    // ATTRIBUTION decides what happens next, because the shared checkout cannot
    // say who wrote what. If this worktree changed something under `.agents/skills/`, a
    // dirty path there it does not account for is a write that escaped the guard
    // IN A SESSION ALREADY EDITING SKILLS, and it halts. If it changed nothing
    // under `.agents/skills/`, there is no evidence this session touched skills at all —
    // another session's uncommitted work must not stop an unrelated close.
    //
    // NUL-separated, so a quoted name is read as it is on disk: each record is
    // `XY path`, and a rename or copy is followed by one more record, the old
    // path, which is skipped — the new path is the file in the tree.
    const dirty: string[] = [];
    const recs = out("git", ["-C", WB_SHARED, "status", "--porcelain", "-z", "--", ".agents/skills"]).stdout.split("\0");
    for (let i = 0; i < recs.length; i++) {
      const rec = recs[i] ?? "";
      if (rec.length < 4) continue;
      dirty.push(rec.slice(3));
      if (/[RC]/.test(rec.slice(0, 2))) i++;
    }
    const DIRT = sortUnique(dirty);

    if (DIRT.length > 0) {
      if (SKILLS_TOUCHED) {
        const STRAY: string[] = [];
        for (const p of DIRT) {
          // SAME PATH IS NOT THE SAME FILE. Exempting on the path alone let a
          // DIFFERENT edit at that path sit in the shared checkout unmentioned:
          // the worktree's version lands, the shared one is stranded, and the
          // close reports neither. Only identical content is this session's own
          // work showing up twice — and a path the worktree DELETED never matches,
          // which is right, because then nothing will land the shared copy.
          if (SKILLS_OWNED.has(p) && sameFile(`${WB_SHARED}/${p}`, `${WB_WT}/${p}`)) continue;
          STRAY.push(p);
        }
        if (STRAY.length > 0) {
          say(
            `FAIL skills — ${STRAY.length} uncommitted file(s) under .agents/skills/ in the shared checkout this thread's worktree does not account for`,
          );
          // Line by line, not word by word: a path with a space in it would
          // otherwise be listed as two files that do not exist.
          for (const p of STRAY) say(`       ${p}`);
          say(`     they are in no ledger, so nothing will commit them — move them under ${WB_WT}/.agents/skills`);
          SKILLS_SEEN.push("(shared)");
          FAILED = 1;
        }
      } else {
        say(
          `unverified skills — ${DIRT.length} uncommitted file(s) under .agents/skills/ in the shared checkout, owner unknown`,
        );
        for (const p of DIRT) say(`       ${p}`);
        SKILLS_SEEN.push("(shared)");
      }
    }
  }

  // The apps line is about APPS. A session that changed only skills has verified
  // something real, and telling it "no app files changed" as the whole story read
  // as "nothing ran" — which was true before pass 3 existed and is not now.
  if (SEEN.length === 0 && SKILLS_SEEN.length === 0) {
    say("verify: no app files changed in this thread's worktrees");
  } else if (SEEN.length === 0) {
    say("verify: no app files changed in this thread's worktrees — skills units above");
  }

  const receipts = BEFORE_REVIEW ? { ok: true, lines: [] } : reviewReceipts(TID, rows);
  for (const l of receipts.lines) say(l);
  if (BEFORE_REVIEW) say("verify: the review receipt is not checked (--before-review); the close checks it");
  if (!receipts.ok) {
    say("     an independent review must cover this content before it lands — run /implement-audit (its");
    say("     driver reuses what is still covered), or restore the reviewed bytes");
    FAILED = 1;
  }

  // A carried unit this run did not select leaves the record: a run that
  // selects it again runs it. A run cut off
  // before this line keeps every carried unit, which is what it is seeded for.
  const run = RUN;
  const passed = run.passed.filter((id) => !run.carry.has(id) || run.visited.has(id));
  writeRecord(RECORD, FAILED ? "fail" : "pass", SNAP, {
    key: run.key,
    passed,
    heads: run.heads,
    siblings: run.siblings,
  });
  exit(FAILED);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  await runToExit(main);
}

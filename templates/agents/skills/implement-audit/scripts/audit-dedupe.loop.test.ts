// audit-dedupe.loop.test.ts — peer of audit-dedupe.ts: how a review loop ends.
// Run: node --test --experimental-strip-types .agents/skills/implement-audit/scripts/audit-dedupe.loop.test.ts
//
// Pins the build and merge loops past their first review — rounds, the final
// review, closing rounds and `prove` — a landing build's own review and the
// allowance after a landing. Split from audit-dedupe.test.ts so each
// suite stays inside the close's per-suite time limit on a busy host; both
// share tests/audit-dedupe-fixtures.ts.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  landingEpoch,
  mapLine,
  mergeBaseline,
  mergeBlobs,
  otherRepos,
  sortFindings,
  type State,
  trunkImportedLines,
  unreviewedResolution,
} from "./audit-dedupe.ts";
import { newNote, writeNote } from "../../implement/scripts/handoff-note.ts";
import {
  SUT,
  TMP,
  HOME,
  baseEnv,
  type R,
  run,
  git,
  repo,
  snap,
  result,
  fid,
  shownResult,
  owner,
  begin,
  approve,
  piece,
  stateBytes,
  A,
  B,
  C,
  REPORT,
} from "./tests/audit-dedupe-fixtures.ts";
import { CHILD_LIMIT_MS } from "../../../packages/test-limits/test-limits.ts";

// ── A merge's review loop ends like a build's ──
// After a build merges the trunk, the merge's own review can run rounds 1–3 and
// its final review and leave one should-fix in code the merge brought in, its
// fix and test ready. The merge bucket needs the closing rounds and a counter
// `prove` can read, or only the user's approval past the ceiling closes it. These cases drive the real begin, code-review.ts (with a
// stand-in reviewer) and finish; only the counters are set by hand, as the
// prove cases above set them.
const REVIEW_SUT = join(dirname(SUT), "../../review/code-review.ts");
const DEP = ".agents/skills/demo/dep.ts";
const DEP_SRC = `export const dep = 1;\n${"// shared context\n".repeat(10)}export const tail = 1;\n`;
const A_SRC = `export const a = 1;\n${"// a's context\n".repeat(10)}export const end = 1;\n`;
const OWN_A = A_SRC.replace("a = 1", "a = 2");
interface Loop {
  name: string;
  d: string;
  env: NodeJS.ProcessEnv;
  wb: string | null;
}
interface Round {
  rc: number | null;
  err: string;
  finish: R;
  bucket: string;
  items: { items: { id: string }[]; openFindings: string[]; changeFiles: string[]; changedCoverage: string[] };
  result: { findings: string[]; noted: string[]; late: string[]; released?: string[] } | null;
  begin: R;
}
function r147Tools(): { policy: string; vendor: string; resolver: string } {
  const policy = join(TMP, "r147-policy.json");
  const vendor = join(TMP, "r147-vendor.sh");
  const resolver = join(TMP, "r147-resolver.sh");
  if (!existsSync(vendor)) {
    writeFileSync(
      policy,
      JSON.stringify({
        rows: {
          "adversarial-review": { mode: "single", chain: [{ vendor: "codex", model: "codex", tracks: "gpt-{v}-sol" }] },
        },
      }),
    );
    writeFileSync(vendor, '#!/usr/bin/env bash\ncat >/dev/null\ncat "$REVIEW_FRAME"\n');
    chmodSync(vendor, 0o755);
    writeFileSync(resolver, "#!/usr/bin/env bash\necho gpt-6-sol\n");
    chmodSync(resolver, 0o755);
  }
  return { policy, vendor, resolver };
}
/** Files a build loop's fixture writes: in the trunk's base, in the branch's own change, in the companion before the review. */
interface LoopFiles {
  base?: Record<string, string>;
  own?: Record<string, string>;
  companion?: Record<string, string>;
  /** Companion paths declared as dependencies beside a.ts. */
  companionDeps?: string[];
}
const writeAll = (dir: string, files: Record<string, string> = {}): void => {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
};
/** A build on a branch of a trunk, its first review done: dep.ts is a covered dependency it never edits. */
function buildLoop(name: string, findings: string[] = [], withCompanion = false, files: LoopFiles = {}): Loop {
  const d = repo(name);
  const wb = withCompanion ? repo(`${name}-companion`) : null;
  if (wb) writeAll(wb, files.companion);
  const env = {
    ...owner(name),
    POLICY_CHAIN_AUTHOR_VENDORS: "claude",
    CODE_REVIEW_SNAP_STATE_DIR: join(TMP, `snaps-${name}`),
  };
  writeFileSync(join(d, DEP), DEP_SRC);
  writeFileSync(join(d, A), A_SRC);
  writeFileSync(join(d, C), "export const c = 1;\n");
  writeAll(d, files.base);
  git(d, "add", "-A");
  git(d, "commit", "-qm", "fixture");
  const base = git(d, "rev-parse", "HEAD");
  git(d, "update-ref", "refs/remotes/origin/main", base);
  git(d, "checkout", "-qb", "work");
  const report = join(d, REPORT);
  mkdirSync(dirname(report), { recursive: true });
  const deps = [
    { id: "D1", path: DEP, why: "the branch calls it" },
    ...(wb ? [{ id: "D2", repo: wb, path: A, why: "the shared contract" }] : []),
    ...(wb ? (files.companionDeps ?? []).map((path, i) => ({ id: `D${i + 3}`, repo: wb, path, why: "a record" })) : []),
  ];
  writeFileSync(
    report,
    `<!-- review-coverage:v1 -->\n${JSON.stringify({ base: "HEAD", scope: ".agents/skills/demo", entryPoints: [], dependencies: deps, claims: [] })}\n<!-- /review-coverage -->\n`,
  );
  writeFileSync(join(d, A), OWN_A);
  writeFileSync(join(d, C), "export const c = 2;\n");
  writeAll(d, files.own);
  git(d, "add", "-A");
  git(d, "commit", "-qm", "own change");
  const b = begin(env, d, "range", ["--base", base, "--report", report]);
  assert.equal(b.rc, 0, b.err);
  const checked = deps.map(({ id }) => ({ id, status: "checked", evidence: ["read it"] }));
  const f = run(env, "finish", "--repo", d, "--rc", "0", "--result", result(`${name}-first`, findings, checked));
  assert.equal(f.out, findings.length === 0 ? "APPROVED=1" : "APPROVED=0", f.err);
  return { name, d, env, wb };
}
/** Another session lands <text> as <file> on the trunk, and the build merges it in (its tree must be clean). */
function trunkMerge(l: Loop, file: string, text: string): void {
  git(l.d, "checkout", "-q", "main");
  writeFileSync(join(l.d, file), text);
  git(l.d, "commit", "-qam", `upstream ${file}`);
  git(l.d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(l.d, "checkout", "-q", "work");
  git(l.d, "merge", "-q", "--no-edit", "main");
  assert.equal(git(l.d, "status", "--porcelain"), "", "the trunk merge is clean");
}
/** An approved build, then a real trunk merge that moves its covered dep.ts: an integration is open. */
function mergeLoop(name: string, withCompanion = false): Loop {
  const l = buildLoop(name, [], withCompanion);
  trunkMerge(l, DEP, DEP_SRC.replace("tail = 1", "tail = 2"));
  return l;
}
/** One review round as validate.ts runs it: begin, code-review.ts, finish. */
function loopRound(
  l: Loop,
  findings: string[],
  o: {
    extra?: string[];
    open?: string[];
    disproved?: string[];
    /** The builder's evidence (CODE_REVIEW_REBUTTAL_FILE), by finding line. */
    evidence?: Record<string, string>;
    pastCeiling?: string;
    before?: () => void;
  } = {},
): Round {
  const { policy, vendor, resolver } = r147Tools();
  const rs = JSON.parse(stateBytes(l.name)).repos[l.d];
  const last = rs.receipt?.status === "complete" ? rs.receipt : rs.last;
  const b = begin(l.env, l.d, "since", ["--since", last.tree]);
  assert.equal(b.rc, 0, b.err);
  o.before?.();
  const itemsFile = b.out.match(/^ITEMS_FILE=(.*)$/m)?.[1] as string;
  const pathsFile = b.out.match(/^REVIEW_PATHS_FILE=(.*)$/m)?.[1];
  const baselineFile = b.out.match(/^REVIEW_BASELINE_FILE=(.*)$/m)?.[1];
  const since = b.out.match(/^REVIEW_SINCE=(.*)$/m)?.[1] ?? last.tree;
  const bucket = /^REVIEW_BUCKET=merge$/m.test(b.out) ? "merge" : "build";
  const items = JSON.parse(readFileSync(itemsFile, "utf8"));
  const open = new Set(o.open ?? []);
  const frame = join(TMP, `${l.name}-frame-${Math.random()}`);
  const body = {
    findings: findings.length > 0 ? findings.join("\n") : "NO_FINDINGS",
    coverage: items.items.map((i: { id: string }) => ({ id: i.id, status: "checked", evidence: ["read it"] })),
  } as Record<string, unknown>;
  // A round shown no open finding has no verdicts key.
  if (items.openFindings.length > 0)
    body.verdicts = items.openFindings.map((f: string) => ({
      id: fid(f),
      verdict: open.has(f) ? "open" : o.disproved?.includes(f) ? "disproved" : "fixed",
      evidence: "read the repair",
    }));
  const rebuttal = join(TMP, `${l.name}-rebuttal-${Math.random()}`);
  writeFileSync(
    rebuttal,
    Object.entries(o.evidence ?? {})
      .map(([f, why]) => `${fid(f)}: ${why}\n`)
      .join(""),
  );
  writeFileSync(frame, `BEGIN_REVIEW_V1\n${JSON.stringify(body)}\nEND_REVIEW_V1\n`);
  const resultFile = join(TMP, `${l.name}-result-${Math.random()}.json`);
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", REVIEW_SUT, "--since", since, ...(o.extra ?? [])],
    {
      encoding: "utf8",
      env: {
        ...baseEnv,
        ...l.env,
        CODE_REVIEW_BUCKET: bucket,
        CODEX_REVIEW_REPO: l.d,
        POLICY_JSON: policy,
        POLICY_CHAIN_RESOLVER: resolver,
        CODEX_BIN: vendor,
        REVIEW_FRAME: frame,
        CODE_REVIEW_RESULT_FILE: resultFile,
        CODE_REVIEW_COVERAGE_FILE: itemsFile,
        ...(pathsFile ? { CODE_REVIEW_PATHS_FILE: pathsFile } : {}),
        ...(baselineFile ? { CODE_REVIEW_BASELINE_FILE: baselineFile } : {}),
        ...(o.pastCeiling ? { CODE_REVIEW_PAST_CEILING_BY: o.pastCeiling } : {}),
        ...(o.evidence ? { CODE_REVIEW_REBUTTAL_FILE: rebuttal } : {}),
      },
      timeout: CHILD_LIMIT_MS,
    },
  );
  const finish = run(
    l.env,
    "finish",
    "--repo",
    l.d,
    "--rc",
    String(r.status),
    ...(r.status === 0 ? ["--result", resultFile] : []),
  );
  const res = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, "utf8")) : null;
  return { rc: r.status, err: r.stderr, finish, bucket, items, result: res, begin: b };
}
/** Set this loop's spend in <bucket>, as the prove cases above do; a string round count is an unreadable counter. */
function spend(
  l: Loop,
  bucket: "build" | "merge",
  s: { rounds?: number | string; final?: boolean; closing?: number },
): void {
  const dir = join(TMP, `rounds-${l.name}${bucket === "merge" ? "-merge" : ""}`);
  const id = JSON.parse(stateBytes(l.name)).repos[l.d].integration?.id;
  const key = readdirSync(dir).find((n) => (bucket === "merge" ? n.endsWith(`-${id}`) : !n.includes("."))) as string;
  assert.ok(key, `no ${bucket} counter in ${dir}`);
  if (s.rounds !== undefined) writeFileSync(join(dir, key), `${s.rounds}\n`);
  if (s.final === true) writeFileSync(join(dir, `${key}.final`), "2026-11-29T00:00:00Z\n");
  if (s.final === false) rmSync(join(dir, `${key}.final`), { force: true });
  if (s.closing !== undefined) writeFileSync(join(dir, `${key}.closing`), `${s.closing}\n`);
}
const proveIn = (l: Loop, ...tests: string[]): R =>
  run(l.env, "prove", "--repo", l.d, ...tests.flatMap((t) => ["--test", t]));
const lines = (out: string): string[] => out.split("\n");

test("prove can close a one-file fix for one finding as soon as final review finishes", () => {
  const bug = `[must-fix] ${C}:1: c is 2 instead of 3 — witness: import c → 2`;
  const l = buildLoop("prove-early", [bug]);
  const testFix = `${fid(bug)}=grep -q 'c = 3' ${C}`;
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  assert.match(proveIn(l, testFix).err, /next step is review round/, "proof still needs a final review");

  spend(l, "build", { rounds: 3 });
  writeFileSync(join(l.d, C), "export const c = 2; // earlier repair\n");
  const final = loopRound(l, [], { extra: ["--final"], open: [bug] });
  assert.equal(final.rc, 0, final.err);
  assert.match(final.err, /final review past the round-3 ceiling/);
  assert.match(final.finish.out, /^APPROVED=0$/m);
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  const oldA = readFileSync(join(l.d, A), "utf8");
  appendFileSync(join(l.d, A), "// another source edit\n");
  assert.match(proveIn(l, testFix).err, /one changed source file/);
  writeFileSync(join(l.d, A), oldA);
  assert.match(proveIn(l, `${fid(bug)}=true`).err, /does not fail on the reviewed code/);

  const approved = proveIn(l, testFix);
  assert.equal(approved.rc, 0, approved.err);
  assert.match(approved.out, /^APPROVED=1$/m);
  assert.equal(run(l.env, "check", "--owner", l.name, l.d).rc, 0, "close accepts the early receipt");
});

// With the closing rounds spent no review follows a proof, so it waits for the
// close's checks on the fixed content, or a close-time test failure is met
// after the last review. The checks that count are
// the closing thread's: the build a helper reviews for, or the successor a
// handed-off row moved to.
const VERIFY_TS = join(dirname(SUT), "../../close/scripts/verify.ts");
const ledgerOf = (tid: string, wt: string): string => {
  const dir = join(HOME, ".cache/workbench/threads", tid);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "worktrees"), `${wt}\t${wt}\twork\n`);
  return dir;
};
const verifyAs = (tid: string, wt: string): ReturnType<typeof spawnSync> =>
  spawnSync(process.execPath, ["--experimental-strip-types", VERIFY_TS, "--before-review"], {
    encoding: "utf8",
    env: { ...baseEnv, WORKBENCH_THREAD_ID: tid },
    cwd: wt,
    timeout: CHILD_LIMIT_MS,
  });
function spentLoop(name: string): { l: Loop; testFix: string } {
  const bug = `[must-fix] ${C}:1: c is 2 instead of 3 — witness: import c → 2`;
  const l = buildLoop(name, [bug]);
  spend(l, "build", { rounds: 3 });
  writeFileSync(join(l.d, C), "export const c = 2; // earlier repair\n");
  const final = loopRound(l, [], { extra: ["--final"], open: [bug] });
  assert.equal(final.rc, 0, final.err);
  spend(l, "build", { closing: 3 });
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  return { l, testFix: `${fid(bug)}=grep -q 'c = 3' ${C}` };
}

test("prove after the closing rounds approves only content the build's checks passed", () => {
  const { l, testFix } = spentLoop("prove-close-checks");
  // A helper reviews for the build (.agents/skills/review/SKILL.md § Where things are
  // found) and its own checks pass; the build has run none.
  const helper = "ffffffff-1111-2222-3333-131813181319";
  const helperLedger = ledgerOf(helper, l.d);
  const ran = verifyAs(helper, l.d);
  assert.equal(ran.status, 0, `${ran.stdout}${ran.stderr}`);
  const env = { ...l.env, WORKBENCH_THREAD_ID: helper };

  const held = run(env, "prove", "--repo", l.d, "--test", testFix);
  assert.equal(held.rc, 1, held.err);
  assert.match(held.out, /^APPROVED=0$/m);
  assert.match(held.err, /no review follows this proof, and the close's checks have not passed on this content/);
  assert.match(held.err, /verify has not run in this thread/);
  assert.match(
    held.err,
    new RegExp(`WORKBENCH_THREAD_ID=${l.name} node --experimental-strip-types .agents/skills/close/scripts/verify\\.ts --before-review`),
  );

  const buildLedger = ledgerOf(l.name, l.d);
  const v = verifyAs(l.name, l.d);
  assert.equal(v.status, 0, `${v.stdout}${v.stderr}`);
  const approved = run(env, "prove", "--repo", l.d, "--test", testFix);
  assert.equal(approved.rc, 0, approved.err);
  assert.match(approved.out, /^APPROVED=1$/m);
  rmSync(helperLedger, { recursive: true, force: true });
  rmSync(buildLedger, { recursive: true, force: true });
});

test("prove on a handed-off row reads the successor's checks, which hold its ledger", () => {
  const { l, testFix } = spentLoop("prove-close-checks-handoff");
  const successor = "ffffffff-1111-2222-3333-131813181321";
  const note = newNote({
    project: "projects/ai/p",
    row: "R2",
    worktree: l.d,
    branch: "work",
    owner: successor,
    now: "t",
  });
  note.auditOwner = l.name;
  note.lineage = [l.name];
  writeNote(l.d, note);
  const ledger = ledgerOf(successor, l.d);
  const env = { ...l.env, WORKBENCH_THREAD_ID: successor };
  const held = run(env, "prove", "--repo", l.d, "--test", testFix);
  assert.equal(held.rc, 1, held.err);
  assert.match(held.err, new RegExp(`WORKBENCH_THREAD_ID=${successor} node`));
  const v = verifyAs(successor, l.d);
  assert.equal(v.status, 0, `${v.stdout}${v.stderr}`);
  const approved = run(env, "prove", "--repo", l.d, "--test", testFix);
  assert.equal(approved.rc, 0, approved.err);
  rmSync(ledger, { recursive: true, force: true });
});

test("a helper's prove on a handed-off row reads the successor's checks, named by the note", () => {
  const { l, testFix } = spentLoop("prove-close-checks-helper-handoff");
  const successor = "ffffffff-1111-2222-3333-131813181323";
  const note = newNote({
    project: "projects/ai/p",
    row: "R2",
    worktree: l.d,
    branch: "work",
    owner: successor,
    now: "t",
  });
  note.auditOwner = l.name;
  note.lineage = [l.name];
  writeNote(l.d, note);
  const ledger = ledgerOf(successor, l.d);
  const v = verifyAs(successor, l.d);
  assert.equal(v.status, 0, `${v.stdout}${v.stderr}`);
  const helper = { ...l.env, WORKBENCH_THREAD_ID: "ffffffff-1111-2222-3333-131813181324" };
  const approved = run(helper, "prove", "--repo", l.d, "--test", testFix);
  assert.equal(approved.rc, 0, approved.err);
  rmSync(ledger, { recursive: true, force: true });
});

test("prove in a handed-off row's product worktree, which holds no note, reads the successor's checks", () => {
  // The note lives in the row's T3 worktree only; the successor's ledger
  // holds it and the product worktree under review (a handoff moves both).
  const { l, testFix } = spentLoop("prove-close-checks-product");
  const successor = "ffffffff-1111-2222-3333-131813181322";
  const primary = repo("prove-close-checks-primary");
  const note = newNote({
    project: "projects/ai/p",
    row: "R2",
    worktree: primary,
    branch: "main",
    owner: successor,
    now: "t",
  });
  note.auditOwner = l.name;
  note.lineage = [l.name];
  writeNote(primary, note);
  const dir = join(HOME, ".cache/workbench/threads", successor);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "worktrees"), `${primary}\t${primary}\tmain\n${l.d}\t${l.d}\twork\n`);
  const env = { ...l.env, WORKBENCH_THREAD_ID: successor };
  const held = run(env, "prove", "--repo", l.d, "--test", testFix);
  assert.equal(held.rc, 1, held.err);
  assert.match(held.err, new RegExp(`WORKBENCH_THREAD_ID=${successor} node`));
  const v = verifyAs(successor, l.d);
  assert.equal(v.status, 0, `${v.stdout}${v.stderr}`);
  const approved = run(env, "prove", "--repo", l.d, "--test", testFix);
  assert.equal(approved.rc, 0, approved.err);
  rmSync(dir, { recursive: true, force: true });
});

/** A loop past its final review whose one finding is fixed on disk, not yet proved. */
function fixedLoop(name: string): { l: Loop; id: string } {
  const bug = `[must-fix] ${C}:1: c is 2 instead of 3 — witness: import c → 2`;
  const l = buildLoop(name, [bug]);
  spend(l, "build", { final: true });
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  return { l, id: fid(bug) };
}
const BACKUP = "refs/workbench/prove-backup";

test("a test the shell could not run on the reviewed code is no failing test", () => {
  const { l, id } = fixedLoop("prove-no-command");
  for (const code of [126, 127]) {
    const r = proveIn(l, `${id}=grep -q 'c = 3' ${C} || exit ${code}`);
    assert.equal(r.rc, 1, r.out);
    assert.match(r.err, /could not run on the reviewed code \(exit 12[67]\)/);
  }
});

test("an edit made while a proof's test runs is never overwritten", () => {
  const { l, id } = fixedLoop("prove-live-edit");
  const mine = "export const c = 3; // edited meanwhile\n";
  // During the run on the reviewed code: the edit stays and so does the backup,
  // which then holds the fix's only copy.
  const red = proveIn(l, `${id}=grep -q 'c = 3' ${C} || { echo '${mine.trim()}' > ${C}; exit 1; }`);
  assert.equal(red.rc, 1, red.out);
  assert.equal(readFileSync(join(l.d, C), "utf8"), mine);
  assert.match(red.err, new RegExp(`${C}[^\\n]*changed while the proof ran`));
  assert.equal(git(l.d, "show", `${BACKUP}:${C}`), "export const c = 3;");
  git(l.d, "update-ref", "-d", BACKUP);
  // During the run on the fixed code: the test itself may have written over it.
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  const green = proveIn(l, `${id}=echo '${mine.trim()}' > ${C}`);
  assert.equal(green.rc, 1, green.out);
  assert.equal(readFileSync(join(l.d, C), "utf8"), mine);
  assert.match(green.err, new RegExp(`${C}[^\\n]*changed while the proof ran`));
  assert.equal(git(l.d, "show", `${BACKUP}:${C}`), "export const c = 3;");
});

test("prove leaves another writer's backup intact at reservation and cleanup", () => {
  const bug = `[must-fix] ${C}:1: c is 2 instead of 3 — witness: import c → 2`;
  const l = buildLoop("prove-ref-race", [bug]);
  spend(l, "build", { final: true });
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  const ref = "refs/workbench/prove-backup";
  const competing = git(l.d, "rev-parse", "HEAD");
  const bin = join(TMP, "prove-ref-race-bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    `#!/usr/bin/env bash
if [[ "$3" == update-ref ]] && { [[ "$RACE_PHASE" == reserve && "$4" == "$RACE_REF" ]] || [[ "$RACE_PHASE" == cleanup && "$4" == -d && "$5" == "$RACE_REF" ]]; }; then
  "$RACE_GIT" -C "$2" update-ref "$RACE_REF" "$RACE_COMPETING" || exit $?
fi
exec "$RACE_GIT" "$@"
`,
    { mode: 0o755 },
  );
  const realGit = spawnSync("which", ["git"], { encoding: "utf8" }).stdout.trim();
  for (const phase of ["reserve", "cleanup"]) {
    const fought = run(
      {
        ...l.env,
        PATH: `${bin}:${process.env.PATH}`,
        RACE_PHASE: phase,
        RACE_REF: ref,
        RACE_COMPETING: competing,
        RACE_GIT: realGit,
      },
      "prove",
      "--repo",
      l.d,
      "--test",
      `${fid(bug)}=grep -q 'c = 3' ${C}`,
    );
    assert.equal(git(l.d, "rev-parse", "-q", "--verify", ref), competing, `${phase}: the other backup survives`);
    assert.equal(fought.rc, 1, fought.out);
    git(l.d, "update-ref", "-d", ref, competing);
  }
});

test("a merge round's change list holds the branch's own and a moved companion file, not a file only the trunk moved, and its closing round keeps findings there", () => {
  const l = mergeLoop("r147-scope", true);
  const wbKey = `${realpathSync(l.wb as string)}::${A}`;
  writeFileSync(join(l.wb as string, A), "export const a = 5;\n");
  const UP = `[should-fix] ${DEP}:12: the upstream tail is read as 1 — witness: tail 2 → 1`;
  const OWN = `[should-fix] ${C}:1: c is exported twice — witness: import → duplicate export`;
  const REG = `[must-fix] ${wbKey}:1 REGRESSION: a gave 1 before these repairs and now gives 5`;
  const NEW = `[should-fix] ${wbKey}:1: a rare layout is skipped — witness: an empty row → skipped`;
  // An untouched caller's break that the companion change caused, and the companion file by its absolute path.
  const CALLER = `[must-fix] ${B}:1 REGRESSION: b gave 1 before these repairs and now gives 5, caused by ${wbKey}:1`;
  const ABS = `[should-fix] ${join(realpathSync(l.wb as string), A)}:1: a reads 5 past the contract — witness: a → 5`;
  // A cause whose path holds parentheses, as a route group does.
  mkdirSync(join(l.d, ".agents/skills/demo/(g)"), { recursive: true });
  writeFileSync(join(l.d, ".agents/skills/demo/(g)/x.ts"), "export const x = 1;\n");
  const PAREN = `[must-fix] ${B}:2 REGRESSION: b gave 1 before these repairs and now gives 0, caused by .agents/skills/demo/(g)/x.ts:1`;
  mkdirSync(join(l.d, "(g)"), { recursive: true });
  writeFileSync(join(l.d, "(g)/y.ts"), "export const y = 1;\n");
  const LEAD = `[must-fix] ${B}:3 REGRESSION: b gave 1 before these repairs and now gives 0, caused by (g)/y.ts:1`;
  // A cause wrapped in parentheses, a full stop after it.
  const WRAP = `[must-fix] ${B}:4 REGRESSION: b gave 1 before these repairs and now gives 0, caused by (${C}:1).`;
  // A file whose own name opens with a parenthesis.
  writeFileSync(join(l.d, "(draft).ts"), "export const draft = 1;\n");
  const DRAFT = `[must-fix] ${B}:5 REGRESSION: b gave 1 before these repairs and now gives 0, caused by (draft).ts:12`;
  // A wrapped cause inside a parenthesised remark.
  const NEST = `[must-fix] ${B}:6 REGRESSION: b gave 1 before these repairs and now gives 0 (seen after restart, caused by (${C}:1)).`;
  const r = loopRound(l, [UP, OWN, REG, NEW, CALLER, ABS, PAREN, LEAD, WRAP, DRAFT, NEST], {
    before: () => spend(l, "merge", { rounds: 3, final: true }),
  });
  assert.equal(r.bucket, "merge");
  for (const p of [C, wbKey])
    assert.ok(r.items.changeFiles.includes(p), `${p} is missing from the change list: ${r.items.changeFiles}`);
  // A covered file only the trunk moved is other sessions' reviewed work,
  // never this loop's.
  assert.ok(!r.items.changeFiles.includes(DEP), `${DEP} is only the trunk's: ${r.items.changeFiles}`);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.err, /closing round 1 of at most 3/);
  assert.equal(r.result?.noted.length, 1, JSON.stringify(r.result?.noted));
  const upNoted = r.result?.noted[0] ?? "";
  assert.ok(
    upNoted.startsWith(`${UP} — written by `) &&
      upNoted.endsWith(' "upstream .agents/skills/demo/dep.ts" on the trunk'),
    `a finding at a line the trunk's import wrote is noted, naming the commit: ${upNoted}`,
  );
  assert.deepEqual(
    r.result?.findings,
    [REG, CALLER, PAREN, LEAD, DRAFT],
    "the companion regression this round caused, and a caller's break it or a changed file caused, hold the change",
  );
  assert.deepEqual(
    r.result?.late,
    // The companion file named by its absolute path is printed as its key.
    [OWN, NEW, ABS.replace(`${realpathSync(l.wb as string)}/`, `${realpathSync(l.wb as string)}::`), WRAP, NEST],
    "a new bug the repairs did not cause is late, not noted, a wrapped cause in this change included",
  );
});

test("a merge loop's last fix, in code the merge brought in, is proved once its closing rounds are spent", () => {
  // A finding in code only the merge brought in is another row's, and holds nothing.
  const noted = mergeLoop("merge-noted");
  const PLAIN = `[should-fix] ${DEP}:12: the upstream tail is read as 1 — witness: tail 2 → 1`;
  const n1 = loopRound(noted, [PLAIN]);
  assert.equal(n1.bucket, "merge");
  assert.match(n1.finish.out, /^NOTED: .* on the trunk$/m, n1.finish.out);
  assert.match(n1.finish.out, /^APPROVED=1$/m, "a finding in the trunk's own code does not hold the integration");
  // One this build's change causes still holds it, and its fix is proved as before.
  const l = mergeLoop("r147-r218");
  const BUG = `[should-fix] ${DEP}:12: the upstream tail is read as 1 — witness: tail 2 → 1, caused by ${A}:1`;
  const r1 = loopRound(l, [BUG]);
  assert.equal(r1.bucket, "merge");
  assert.equal(r1.rc, 0, r1.err);
  assert.match(r1.err, /round 1 of at most 3/);
  assert.match(r1.finish.out, /^APPROVED=0$/m, "the finding this change causes holds the integration");
  spend(l, "merge", { rounds: 3, final: true, closing: 3 });
  writeFileSync(join(l.d, DEP), `${DEP_SRC.replace("tail = 1", "tail = 2")}export const checked = true;\n`);
  writeFileSync(join(l.d, ".agents/skills/demo/dep.test.ts"), "// reads dep.ts\n");
  const none = proveIn(l, "Fdeadbe=true");
  assert.equal(none.rc, 1);
  assert.match(none.err, new RegExp(`no test names ${fid(BUG)}`), "the merge loop's spend check passes");
  const ok = proveIn(l, `${fid(BUG)}=grep -q "checked = true" ${DEP}`);
  assert.equal(ok.rc, 0, ok.err);
  assert.match(ok.out, /^APPROVED=1$/m);
  assert.ok(lines(ok.out).includes(`UNREVIEWED: ${DEP}`), ok.out);
  assert.doesNotMatch(
    ok.out,
    /^MERGED: \.agents\/skills\/demo\/dep\.ts/m,
    "the fixed upstream file is this loop's code",
  );
  const rs = JSON.parse(stateBytes(l.name)).repos[l.d];
  assert.equal(rs.integration.complete, true, "the proof approves the integration");
  assert.equal(run(l.env, "check", "--owner", l.name, l.d).rc, 0, "the close accepts the proven receipt");
  // A later genuine merge opens an integration of its own, with a fresh allowance.
  git(l.d, "add", "-A");
  git(l.d, "commit", "-qm", "the proven fix");
  trunkMerge(l, DEP, DEP_SRC.replace("tail = 1", "tail = 2").replace("dep = 1", "dep = 3"));
  const next = loopRound(l, []);
  assert.equal(next.bucket, "merge");
  assert.notEqual(JSON.parse(stateBytes(l.name)).repos[l.d].integration.id, rs.integration.id);
  assert.equal(next.rc, 0, next.err);
  assert.match(next.err, /round 1 of at most 3/, "the new integration starts at round one");
});

test("prove calls a file merged only when the trunk changed it since the reviewed merge-base, and rebuilds a file both sides changed", () => {
  const BUG = `[must-fix] ${A}:1: a reads 2 where the contract says otherwise — witness: a → 2`;
  const closed = (name: string): Loop => {
    const l = mergeLoop(name);
    assert.match(loopRound(l, [BUG]).finish.out, /^APPROVED=0$/m);
    spend(l, "merge", { rounds: 3, final: true, closing: 3 });
    return l;
  };
  // (a) A repair back to the trunk's exact bytes is the fix, not merged work.
  const a = closed("r147-trunk-bytes");
  writeFileSync(join(a.d, A), A_SRC);
  const back = proveIn(a, `${fid(BUG)}=grep -q "a = 1" ${A}`);
  assert.equal(back.rc, 0, back.err);
  assert.ok(lines(back.out).includes(`UNREVIEWED: ${A}`), back.out);
  // (b) A file the trunk changed after the review is merged and never put back.
  const b = closed("r147-trunk-later");
  trunkMerge(b, B, "export const b = 7;\n");
  writeFileSync(join(b.d, A), OWN_A.replace("a = 2", "a = 4"));
  const later = proveIn(b, `${fid(BUG)}=grep -q "a = 4" ${A} && grep -q "b = 7" ${B}`);
  assert.equal(later.rc, 0, later.err);
  assert.ok(lines(later.out).includes(`MERGED: ${B} — landed on the trunk by another session`), later.out);
  assert.ok(lines(later.out).includes(`UNREVIEWED: ${A}`), later.out);
  assert.ok(!lines(later.out).includes(`UNREVIEWED: ${B}`), later.out);
  assert.equal(readFileSync(join(b.d, B), "utf8"), "export const b = 7;\n");
  // (e) A file the trunk changed and this loop repaired: the reviewed bytes keep the trunk's change.
  const e = closed("r147-both");
  trunkMerge(e, A, A_SRC.replace("end = 1", "end = 2"));
  writeFileSync(join(e.d, A), OWN_A.replace("a = 2", "a = 4").replace("end = 1", "end = 2"));
  const log = join(TMP, "r147-both.log");
  const both = proveIn(e, `${fid(BUG)}=cat ${A} >> ${log}; grep -q "a = 4" ${A}`);
  assert.equal(both.rc, 0, both.err);
  assert.ok(lines(both.out).includes(`UNREVIEWED: ${A}`), both.out);
  assert.ok(
    readFileSync(log, "utf8").includes(OWN_A.replace("end = 1", "end = 2")),
    "the red run read the reviewed line with the trunk's change applied",
  );
  assert.equal(readFileSync(join(e.d, A), "utf8"), OWN_A.replace("a = 2", "a = 4").replace("end = 1", "end = 2"));
  // (f) The trunk's mode change is kept in the rebuilt reviewed file, so a test that needs only it proves nothing.
  const m = closed("r147-mode");
  git(m.d, "checkout", "-q", "main");
  chmodSync(join(m.d, A), 0o755);
  git(m.d, "commit", "-qam", "upstream makes a.ts executable");
  git(m.d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(m.d, "checkout", "-q", "work");
  git(m.d, "merge", "-q", "--no-edit", "main");
  writeFileSync(join(m.d, A), OWN_A.replace("a = 2", "a = 4"));
  const mode = proveIn(m, `${fid(BUG)}=test -x ${A}`);
  assert.equal(mode.rc, 1, mode.out);
  assert.match(mode.err, /does not fail on the reviewed code/, "the red run kept the trunk's executable bit");
  // (g) A merge the proof absorbed is approved with it: a later local edit opens no integration.
  const g = closed("r147-absorbed");
  trunkMerge(g, DEP, DEP_SRC.replace("tail = 1", "tail = 2").replace("dep = 1", "dep = 5"));
  writeFileSync(join(g.d, A), OWN_A.replace("a = 2", "a = 4"));
  const absorbed = proveIn(g, `${fid(BUG)}=grep -q "a = 4" ${A}`);
  assert.equal(absorbed.rc, 0, absorbed.err);
  assert.ok(lines(absorbed.out).includes(`MERGED: ${DEP} — landed on the trunk by another session`), absorbed.out);
  appendFileSync(join(g.d, A), "// a later local edit\n");
  assert.doesNotMatch(begin(g.env, g.d).out, /^REVIEW_BUCKET=merge$/m, "the absorbed merge buys no new allowance");
  // (h) A retry after a proof killed mid-run restores only what it swapped; later work stays.
  const h = closed("r147-killed");
  writeFileSync(join(h.d, A), OWN_A.replace("a = 2", "a = 4"));
  const killed = proveIn(h, `${fid(BUG)}=if grep -q "a = 2" ${A}; then kill -9 $PPID; fi; grep -q "a = 4" ${A}`);
  assert.notEqual(killed.rc, 0);
  assert.match(readFileSync(join(h.d, A), "utf8"), /a = 2/, "the kill left the reviewed code in place");
  writeFileSync(join(h.d, ".agents/skills/demo/new.ts"), "export const later = 1;\n");
  const retried = proveIn(h, `${fid(BUG)}=grep -q "a = 4" ${A}`);
  assert.match(retried.err, /restored the fixed code an interrupted proof had left out/);
  assert.ok(existsSync(join(h.d, ".agents/skills/demo/new.ts")), "work added after the interruption is kept");
  assert.match(readFileSync(join(h.d, A), "utf8"), /a = 4/, "the fix is back");
  assert.equal(retried.rc, 0, retried.err);
  // (i) A swapped file edited after the interruption keeps the backup: its fixed bytes are the only copy.
  const i = closed("r147-edited-after");
  writeFileSync(join(i.d, A), OWN_A.replace("a = 2", "a = 4"));
  proveIn(i, `${fid(BUG)}=if grep -q "a = 2" ${A}; then kill -9 $PPID; fi; grep -q "a = 4" ${A}`);
  appendFileSync(join(i.d, A), "// written after the interruption\n");
  const kept = proveIn(i, `${fid(BUG)}=grep -q "a = 4" ${A}`);
  assert.equal(kept.rc, 1, kept.out);
  assert.match(kept.err, new RegExp(`${A}.*changed after the interrupted proof`));
  assert.notEqual(git(i.d, "rev-parse", "-q", "--verify", "refs/workbench/prove-backup"), "", "the backup ref is kept");
  assert.match(readFileSync(join(i.d, A), "utf8"), /written after the interruption/, "the later edit is kept");
  // (j) An older backup names no worktree, so it may be another worktree's: it is kept, never restored here.
  const j = closed("r147-legacy");
  writeFileSync(join(j.d, A), OWN_A.replace("a = 2", "a = 4"));
  git(j.d, "update-ref", "refs/workbench/prove-backup", git(j.d, "commit-tree", snap(j.d), "-m", "fixed"));
  writeFileSync(join(j.d, A), OWN_A);
  const legacy = proveIn(j, `${fid(BUG)}=grep -q "a = 4" ${A}`);
  assert.equal(legacy.rc, 1, legacy.out);
  assert.match(legacy.err, /names no worktree/);
  assert.equal(readFileSync(join(j.d, A), "utf8"), OWN_A, "nothing is written from it");
  assert.notEqual(git(j.d, "rev-parse", "-q", "--verify", "refs/workbench/prove-backup"), "", "the backup ref is kept");
  // (l) A file the repair added, recreated after the interruption under an ignore rule, is not overwritten.
  const ig = closed("r147-ignored");
  writeFileSync(join(ig.d, A), OWN_A.replace("a = 2", "a = 4"));
  writeFileSync(join(ig.d, ".agents/skills/demo/helper.ts"), "export const helper = 1;\n");
  proveIn(ig, `${fid(BUG)}=if grep -q "a = 2" ${A}; then kill -9 $PPID; fi; grep -q "a = 4" ${A}`);
  assert.ok(!existsSync(join(ig.d, ".agents/skills/demo/helper.ts")), "the red run had removed the added file");
  writeFileSync(join(ig.d, ".agents/skills/demo/helper.ts"), "export const helper = 2; // written later\n");
  appendFileSync(join(ig.d, ".git/info/exclude"), ".agents/skills/demo/helper.ts\n");
  const ignored = proveIn(ig, `${fid(BUG)}=grep -q "a = 4" ${A}`);
  assert.equal(ignored.rc, 1, ignored.out);
  assert.match(ignored.err, /helper\.ts.*changed after the interrupted proof/);
  assert.match(
    readFileSync(join(ig.d, ".agents/skills/demo/helper.ts"), "utf8"),
    /written later/,
    "the later bytes stay",
  );
  assert.notEqual(
    git(ig.d, "rev-parse", "-q", "--verify", "refs/workbench/prove-backup"),
    "",
    "the backup ref is kept",
  );
  // (m) A reviewed resolution of a staged merge is the reviewed code: a later fix beside it is proved.
  const sm = mergeLoop("r147-staged-reviewed");
  git(sm.d, "checkout", "-q", "main");
  writeFileSync(join(sm.d, A), A_SRC.replace("a = 1", "a = 3"));
  git(sm.d, "commit", "-qam", "upstream a = 3");
  git(sm.d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(sm.d, "checkout", "-q", "work");
  git(sm.d, "merge", "-q", "--no-commit", "--no-ff", "main");
  writeFileSync(join(sm.d, A), A_SRC.replace("a = 1", "a = 12"));
  git(sm.d, "add", A);
  assert.match(loopRound(sm, [BUG]).finish.out, /^APPROVED=0$/m);
  spend(sm, "merge", { rounds: 3, final: true, closing: 3 });
  git(sm.d, "commit", "-qm", "the reviewed merge");
  writeFileSync(join(sm.d, A), A_SRC.replace("a = 1", "a = 12").replace("end = 1", "end = 9"));
  const resolved = proveIn(sm, `${fid(BUG)}=grep -q "end = 9" ${A}`);
  assert.equal(resolved.rc, 0, resolved.err);
  assert.ok(lines(resolved.out).includes(`UNREVIEWED: ${A}`), resolved.out);
  // (k) A trunk merge staged but not committed when the proof approves it is approved with it.
  const k = closed("r147-staged");
  git(k.d, "checkout", "-q", "main");
  writeFileSync(join(k.d, DEP), DEP_SRC.replace("tail = 1", "tail = 2").replace("dep = 1", "dep = 6"));
  git(k.d, "commit", "-qam", "upstream dep");
  git(k.d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(k.d, "checkout", "-q", "work");
  git(k.d, "merge", "-q", "--no-commit", "--no-ff", "main");
  writeFileSync(join(k.d, A), OWN_A.replace("a = 2", "a = 4"));
  const staged = proveIn(k, `${fid(BUG)}=grep -q "a = 4" ${A}`);
  assert.equal(staged.rc, 0, staged.err);
  git(k.d, "commit", "-qam", "the merge, committed after the proof");
  appendFileSync(join(k.d, A), "// a later local edit\n");
  assert.doesNotMatch(begin(k.env, k.d).out, /^REVIEW_BUCKET=merge$/m, "the staged merge buys no new allowance");
  // … and a trunk change that collides with the reviewed line is refused, naming the file.
  const c = closed("r147-collide");
  writeFileSync(join(c.d, A), A_SRC.replace("end = 1", "end = 9"));
  git(c.d, "commit", "-qam", "the repair");
  trunkMerge(c, A, A_SRC.replace("a = 1", "a = 3"));
  const collide = proveIn(c, `${fid(BUG)}=grep -q "end = 9" ${A}`);
  assert.equal(collide.rc, 1);
  assert.match(collide.err, new RegExp(`${A}: .*conflict`));
});

test("a trunk merge a review approved while staged buys no second allowance once it is committed", () => {
  const l = buildLoop("r147-staged-review", [`[must-fix] ${A}:1: a reads 2 — witness: a → 2`]);
  git(l.d, "checkout", "-q", "main");
  writeFileSync(join(l.d, DEP), DEP_SRC.replace("tail = 1", "tail = 2"));
  git(l.d, "commit", "-qam", "upstream dep");
  git(l.d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(l.d, "checkout", "-q", "work");
  git(l.d, "merge", "-q", "--no-commit", "--no-ff", "main");
  writeFileSync(join(l.d, A), OWN_A.replace("a = 2", "a = 4"));
  const r = loopRound(l, []);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.finish.out, /^APPROVED=1$/m, r.finish.err);
  git(l.d, "commit", "-qam", "the merge, committed after the review");
  appendFileSync(join(l.d, A), "// a later local edit\n");
  assert.doesNotMatch(begin(l.env, l.d).out, /^REVIEW_BUCKET=merge$/m, "the reviewed merge buys no new allowance");
});

test("a trunk merge staged while a review read in pieces approves buys no second allowance once committed", () => {
  const d = repo("r147-staged-pieces");
  const env = { ...owner("r147-staged-pieces"), POLICY_CHAIN_AUTHOR_VENDORS: "claude" };
  writeFileSync(join(d, A), A_SRC);
  writeFileSync(join(d, C), "export const c = 1;\n");
  git(d, "add", "-A");
  git(d, "commit", "-qm", "fixture");
  const base = git(d, "rev-parse", "HEAD");
  git(d, "update-ref", "refs/remotes/origin/main", base);
  git(d, "checkout", "-qb", "work");
  writeFileSync(join(d, A), OWN_A);
  writeFileSync(join(d, C), "export const c = 2;\n");
  git(d, "commit", "-qam", "own change");
  git(d, "checkout", "-q", "main");
  writeFileSync(join(d, A), A_SRC.replace("end = 1", "end = 2"));
  git(d, "commit", "-qam", "upstream a.ts");
  git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(d, "checkout", "-q", "work");
  git(d, "merge", "-q", "--no-commit", "--no-ff", "main");
  assert.match(piece(env, d, [A], [], { base }).out, /^APPROVED=0$/m);
  assert.match(piece(env, d, [C], [], { base }).out, /^APPROVED=1$/m);
  git(d, "commit", "-qm", "the merge, committed after the review");
  appendFileSync(join(d, C), "// a later local edit\n");
  assert.doesNotMatch(begin(env, d).out, /^REVIEW_BUCKET=merge$/m, "the reviewed merge buys no new allowance");
});

test("a retry never writes through a symlinked folder, nor over bytes git's line-ending conversion hides", () => {
  const BUG = `[must-fix] ${A}:1: a reads 2 where the contract says otherwise — witness: a → 2`;
  const closed = (name: string): Loop => {
    const l = mergeLoop(name);
    assert.match(loopRound(l, [BUG]).finish.out, /^APPROVED=0$/m);
    spend(l, "merge", { rounds: 3, final: true, closing: 3 });
    return l;
  };
  const kill = `${fid(BUG)}=if grep -q "a = 2" ${A}; then kill -9 $PPID; fi; grep -q "a = 4" ${A}`;
  // The fix deletes c.ts; after the kill, the folder is moved and a symlink put in its place.
  const sl = closed("r147-symlink");
  writeFileSync(join(sl.d, A), OWN_A.replace("a = 2", "a = 4"));
  rmSync(join(sl.d, C));
  proveIn(sl, kill);
  assert.ok(existsSync(join(sl.d, C)), "the red run put the reviewed c.ts back");
  renameSync(join(sl.d, ".agents/skills/demo"), join(sl.d, ".agents/skills/moved"));
  symlinkSync(join(sl.d, ".agents/skills/moved"), join(sl.d, ".agents/skills/demo"));
  const through = proveIn(sl, `${fid(BUG)}=grep -q "a = 4" ${A}`);
  assert.equal(through.rc, 1, through.out);
  assert.ok(existsSync(join(sl.d, ".agents/skills/moved/c.ts")), "nothing is deleted through the symlinked folder");
  assert.notEqual(
    git(sl.d, "rev-parse", "-q", "--verify", "refs/workbench/prove-backup"),
    "",
    "the backup ref is kept",
  );
  // With core.autocrlf=input, a later CRLF rewrite hashes like the reviewed LF bytes; it is still kept.
  const cr = closed("r147-crlf");
  git(cr.d, "config", "core.autocrlf", "input");
  writeFileSync(join(cr.d, A), OWN_A.replace("a = 2", "a = 4"));
  proveIn(cr, kill);
  const crlf = OWN_A.replace(/\n/g, "\r\n");
  writeFileSync(join(cr.d, A), crlf);
  const hidden = proveIn(cr, `${fid(BUG)}=grep -q "a = 4" ${A}`);
  assert.equal(hidden.rc, 1, hidden.out);
  assert.match(hidden.err, /a\.ts.*changed after the interrupted proof/);
  assert.equal(readFileSync(join(cr.d, A), "utf8"), crlf, "the later bytes stay");
});

test("prove proves a fix in a declared companion repo, and one retry undoes a proof interrupted in both repos", () => {
  const l = mergeLoop("r147-companion", true);
  const wb = l.wb as string;
  const wbKey = `${realpathSync(wb)}::${A}`;
  writeFileSync(join(wb, A), "export const a = 5;\n");
  const said = "a reads 5 where the contract says 6 — witness: a → 5";
  const BUG = `[must-fix] ${wbKey}:1: ${said}`;
  // Cited by its absolute path, it is recorded by its key.
  const r1 = loopRound(l, [`[must-fix] ${join(realpathSync(wb), A)}:1: ${said}`]);
  assert.equal(r1.rc, 0, r1.err);
  assert.deepEqual(r1.result?.findings, [BUG], "a finding on a declared companion file reaches the receipt");
  assert.match(r1.finish.out, /^APPROVED=0$/m);
  spend(l, "merge", { rounds: 3, final: true, closing: 3 });
  writeFileSync(join(wb, A), "export const a = 6;\n");
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  writeFileSync(join(l.d, ".agents/skills/demo/a.test.ts"), "// reads the companion's a.ts\n");
  const REF = "refs/workbench/prove-backup";
  const refIn = (dir: string): string => git(dir, "rev-parse", "-q", "--verify", REF);
  // A proof killed after both swaps leaves the reviewed bytes in both repos.
  proveIn(l, `${fid(BUG)}=if grep -q "a = 5" ${join(wb, A)}; then kill -9 $PPID; fi; grep -q "a = 6" ${join(wb, A)}`);
  assert.equal(readFileSync(join(wb, A), "utf8"), "export const a = 5;\n", "the companion was swapped");
  assert.equal(readFileSync(join(l.d, C), "utf8"), "export const c = 2;\n", "the primary repo was swapped");
  // An edit to the primary file after the kill: the companion is still restored, the primary kept for a person.
  writeFileSync(join(l.d, C), "export const c = 7; // written later\n");
  const conflict = proveIn(l, `${fid(BUG)}=grep -q "a = 6" ${join(wb, A)}`);
  assert.equal(conflict.rc, 1, conflict.out);
  assert.match(conflict.err, /skills\/demo\/c\.ts.*changed after the interrupted proof/);
  assert.equal(readFileSync(join(wb, A), "utf8"), "export const a = 6;\n", "the companion's fix is restored anyway");
  assert.equal(refIn(wb), "", "the companion's backup is spent");
  assert.notEqual(refIn(l.d), "", "the primary repo's backup is kept");
  // An unreadable primary file is left for a person too, and still the companion is restored.
  proveIn(l, `${fid(BUG)}=grep -q "a = 6" ${join(wb, A)}`);
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  git(l.d, "update-ref", "-d", REF);
  proveIn(l, `${fid(BUG)}=if grep -q "a = 5" ${join(wb, A)}; then kill -9 $PPID; fi; grep -q "a = 6" ${join(wb, A)}`);
  assert.equal(readFileSync(join(wb, A), "utf8"), "export const a = 5;\n", "the companion was swapped again");
  chmodSync(join(l.d, C), 0o000);
  const unreadable = proveIn(l, `${fid(BUG)}=grep -q "a = 6" ${join(wb, A)}`);
  chmodSync(join(l.d, C), 0o644);
  assert.equal(unreadable.rc, 1, unreadable.out);
  assert.match(unreadable.err, /skills\/demo\/c\.ts.*changed after the interrupted proof/);
  assert.equal(readFileSync(join(wb, A), "utf8"), "export const a = 6;\n", "the companion is restored past it");
  // The person brings the repair back and drops the ref; the next proof runs.
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  git(l.d, "update-ref", "-d", REF);
  const ok = proveIn(l, `${fid(BUG)}=grep -q "a = 6" ${join(wb, A)}`);
  for (const dir of [l.d, wb]) assert.equal(refIn(dir), "", "no backup ref is left");
  assert.equal(ok.rc, 0, ok.err);
  assert.ok(lines(ok.out).includes(`UNREVIEWED: ${wbKey}`), ok.out);
  assert.equal(readFileSync(join(wb, A), "utf8"), "export const a = 6;\n", "the companion's fix is in place");
});

// ── A fix in the test or record file a finding names can be proved ──
// A build fixed a guard in its test file, with a separate regression test, and
// prove refused "no code changed": every test and record path was kept out of
// the fix set, a checker a spec kept as a record included.
const NODE = process.execPath;
const GUARD = "tests/guard.test.ts";
const GUARD_V1 = "// guard v1\n";
const GUARD_FIXED = "// guard fixed\n";
const OUTSIDE = /must live outside every file of the fix set/;
const guardBug = (file = GUARD, tail = ""): string =>
  `[must-fix] ${file}:1: the guard misses the empty case${tail} — witness: "" → passes`;
/** A regression test that fails until <file> holds the word "fixed". */
const readsFixed = (file: string): string =>
  `const { readFileSync } = require("node:fs");\nif (!readFileSync(${JSON.stringify(file)}, "utf8").includes("fixed")) process.exit(1);\n`;
const backupIn = (dir: string): string => git(dir, "rev-parse", "-q", "--verify", "refs/workbench/prove-backup");
/** A build loop whose review left <bugs> open, its closing rounds spent (or, <early>, only its final review done). */
function namedLoop(name: string, bugs: string[], files: LoopFiles, o: { early?: boolean; companion?: boolean } = {}) {
  const l = buildLoop(name, bugs, o.companion ?? false, files);
  spend(l, "build", o.early ? { final: true } : { final: true, closing: 3 });
  return l;
}
const approves = (r: R, ...unreviewed: string[]): void => {
  assert.equal(r.rc, 0, r.err);
  assert.match(r.out, /^APPROVED=1$/m);
  assert.deepEqual(
    lines(r.out).filter((x) => x.startsWith("UNREVIEWED: ")),
    unreviewed.map((q) => `UNREVIEWED: ${q}`),
  );
};

/** A loop whose review left <bug> open on the reviewed GUARD_V1, fixed to GUARD_FIXED, with a separate regression test. */
function guardFixed(name: string, bug: string, o: { early?: boolean } = {}): { l: Loop; cmd: string } {
  const l = namedLoop(name, [bug], { own: { [GUARD]: GUARD_V1 } }, o);
  writeFileSync(join(l.d, GUARD), GUARD_FIXED);
  writeAll(l.d, { "tests/guard-regression.test.ts": readsFixed(GUARD) });
  return { l, cmd: `${fid(bug)}=${NODE} --experimental-strip-types tests/guard-regression.test.ts` };
}

test("prove proves a fix in the test file a finding names, its regression test in another file", () => {
  const { l, cmd } = guardFixed("named-a", guardBug());
  approves(proveIn(l, cmd), GUARD);
  assert.equal(readFileSync(join(l.d, GUARD), "utf8"), GUARD_FIXED, "the fix is back");
  assert.equal(backupIn(l.d), "", "no backup ref is left");
  assert.equal(run(l.env, "check", "--owner", l.name, l.d).rc, 0, "the close accepts the proven receipt");
});

test("a test file named as ./tests/… is the same file", () => {
  const { l, cmd } = guardFixed("named-h", guardBug(`./${GUARD}`));
  approves(proveIn(l, cmd), GUARD);
});

test("a test file named only as the cause of a break in an untouched file", () => {
  const { l, cmd } = guardFixed("named-j", guardBug(B, `, caused by ${GUARD}`));
  approves(proveIn(l, cmd), GUARD);
});

test("early proof counts the named test file as the one changed file", () => {
  const { l, cmd } = guardFixed("named-d", guardBug(), { early: true });
  approves(proveIn(l, cmd), GUARD);
});

test("a named test file that did not move leaves no fix to prove", () => {
  const bug = guardBug();
  const l = namedLoop("named-g", [bug], { own: { [GUARD]: GUARD_V1 } });
  writeAll(l.d, { "tests/guard-regression.test.ts": readsFixed(GUARD) });
  const r = proveIn(l, `${fid(bug)}=${NODE} --experimental-strip-types tests/guard-regression.test.ts`);
  assert.equal(r.rc, 1, r.out);
  assert.match(r.err, /no code changed since the last review, so there is no fix to prove/);
});

test("prove proves a fix in a record a finding names (a spec's saved evidence)", () => {
  const REC = "projects/x/specs/001-y/evidence/check.json";
  const bug = guardBug(REC);
  const l = namedLoop("named-b", [bug], { own: { [REC]: '{"ok": false}\n' } });
  writeFileSync(join(l.d, REC), '{"ok": "fixed"}\n');
  writeAll(l.d, { "tests/check-regression.test.ts": readsFixed(REC) });
  approves(proveIn(l, `${fid(bug)}=${NODE} --experimental-strip-types tests/check-regression.test.ts`), REC);
});

test("a checker kept as a record (a spec's saved script), run from a copy on a fixture", () => {
  const CHECKER = "projects/x/specs/001-y/evidence/check.ts.txt";
  const bug = guardBug(CHECKER);
  const l = namedLoop("named-o", [bug], {
    own: { [CHECKER]: "process.exit(1);\n", "fixtures/bad.html": "<p>a page the old checker misread</p>\n" },
  });
  writeFileSync(
    join(l.d, CHECKER),
    'const { readFileSync } = require("node:fs");\n// fixed\nprocess.exit(readFileSync(process.argv[2] as string, "utf8").includes("<bad>") ? 1 : 0);\n',
  );
  const copy = join(TMP, "named-o-check.ts");
  approves(
    proveIn(l, `${fid(bug)}=cp ${CHECKER} ${copy} && ${NODE} --experimental-strip-types ${copy} fixtures/bad.html`),
    CHECKER,
  );
});

test("a regression test written inside the named file is put back with it, and the refusal says why", () => {
  const bug = guardBug();
  const l = namedLoop("named-c", [bug], { own: { [GUARD]: GUARD_V1 } });
  const inside = `${GUARD_FIXED}if (!"fixed".includes("fix")) process.exit(1);\n`;
  writeFileSync(join(l.d, GUARD), inside);
  const r = proveIn(l, `${fid(bug)}=${NODE} --experimental-strip-types ${GUARD}`);
  assert.equal(r.rc, 1, r.out);
  assert.match(r.err, /does not fail on the reviewed code/);
  assert.match(r.err, OUTSIDE);
  assert.equal(readFileSync(join(l.d, GUARD), "utf8"), inside, "the fix is back");
  assert.equal(backupIn(l.d), "", "no backup ref is left");
});

test("a separate regression that takes the fixed test file as input is not refused for naming it", () => {
  const bug = guardBug();
  const l = namedLoop("named-c2", [bug], { own: { [GUARD]: GUARD_V1 } });
  writeFileSync(join(l.d, GUARD), GUARD_FIXED);
  writeAll(l.d, {
    "tests/guard-meta.ts":
      'const { readFileSync } = require("node:fs");\nif (!readFileSync(process.argv[2] as string, "utf8").includes("fixed")) process.exit(1);\n',
  });
  approves(proveIn(l, `${fid(bug)}=${NODE} --experimental-strip-types tests/guard-meta.ts ${GUARD}`), GUARD);
});

test("a moved test file no finding names stays fixed through the red run, and adds no hint", () => {
  const OTHER = "tests/other.test.ts";
  const bug = `[must-fix] ${C}:1: c is 2 instead of 3 — witness: import c → 2`;
  const l = namedLoop("named-e", [bug], { own: { [OTHER]: "// other v1\n" } });
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  writeFileSync(join(l.d, OTHER), "// other fixed\n");
  const weak = proveIn(l, `${fid(bug)}=true`);
  assert.match(weak.err, /does not fail on the reviewed code/);
  assert.doesNotMatch(weak.err, OUTSIDE, "no named test or record is in the fix set");
  const log = join(TMP, "named-e.log");
  approves(proveIn(l, `${fid(bug)}=cat ${OTHER} >> ${log}; grep -q 'c = 3' ${C}`), C);
  assert.equal(readFileSync(log, "utf8"), "// other fixed\n".repeat(2), "both runs read the fixed test file");
});

test("a moved record no finding names stays fixed beside a named test file", () => {
  const bug = guardBug();
  const REC = "projects/x/specs/001-y/evidence/other.json";
  const l = namedLoop("named-l", [bug], { own: { [GUARD]: GUARD_V1, [REC]: '{"v": 1}\n' } });
  writeFileSync(join(l.d, GUARD), GUARD_FIXED);
  writeFileSync(join(l.d, REC), '{"v": 2}\n');
  writeAll(l.d, { "tests/guard-regression.test.ts": readsFixed(GUARD) });
  const log = join(TMP, "named-l.log");
  approves(
    proveIn(l, `${fid(bug)}=cat ${REC} >> ${log}; ${NODE} --experimental-strip-types tests/guard-regression.test.ts`),
    GUARD,
  );
  assert.equal(readFileSync(log, "utf8"), '{"v": 2}\n'.repeat(2), "both runs read the fixed record");
});

const TA = "tests/a.test.ts";
const TB = "tests/b.test.ts";
const twoFiles = { own: { [TA]: "// a v1\n", [TB]: "// b v1\n" } };

test("a regression inside another finding's named file is put back with it, and refused with the hint", () => {
  const aBug = guardBug(TA);
  const bBug = guardBug(TB);
  const l = namedLoop("named-k", [aBug, bBug], twoFiles);
  writeFileSync(join(l.d, TA), "// a fixed\n");
  writeFileSync(join(l.d, TB), `${readsFixed(TA)}// b fixed\n`);
  writeAll(l.d, { "tests/b-regression.ts": readsFixed(TB) });
  const r = proveIn(
    l,
    `${fid(aBug)}=${NODE} --experimental-strip-types ${TB}`,
    `${fid(bBug)}=${NODE} --experimental-strip-types tests/b-regression.ts`,
  );
  assert.equal(r.rc, 1, r.out);
  assert.match(r.err, new RegExp(`${fid(aBug)}: its test does not fail on the reviewed code`));
  assert.doesNotMatch(r.err, new RegExp(fid(bBug)));
  assert.match(r.err, OUTSIDE);
});

test("two named test files, each with its regression outside both, are proved together", () => {
  const aBug = guardBug(TA);
  const bBug = guardBug(TB);
  const l = namedLoop("named-k2", [aBug, bBug], twoFiles);
  writeFileSync(join(l.d, TA), "// a fixed\n");
  writeFileSync(join(l.d, TB), "// b fixed\n");
  writeAll(l.d, { "tests/a-regression.ts": readsFixed(TA), "tests/b-regression.ts": readsFixed(TB) });
  approves(
    proveIn(
      l,
      `${fid(aBug)}=${NODE} --experimental-strip-types tests/a-regression.ts`,
      `${fid(bBug)}=${NODE} --experimental-strip-types tests/b-regression.ts`,
    ),
    TA,
    TB,
  );
});

test("two findings sharing one suite: a fix that does nothing is not proved by the other one's", () => {
  const aBug = guardBug(TA);
  const bBug = guardBug(TB);
  const l = namedLoop("prove-shared-suite", [aBug, bBug], twoFiles);
  writeFileSync(join(l.d, TA), "// a fixed\n");
  writeFileSync(join(l.d, TB), "// b reworded only\n");
  const suite = `grep -q fixed ${TA}`;
  const r = proveIn(l, `${fid(aBug)}=${suite}`, `${fid(bBug)}=${suite}`);
  assert.equal(r.rc, 1, r.out);
  assert.match(r.err, new RegExp(`${fid(bBug)}: its test does not fail`));
  assert.doesNotMatch(r.err, new RegExp(`${fid(aBug)}[^\\n]*does not fail`));
  assert.equal(readFileSync(join(l.d, TA), "utf8"), "// a fixed\n");
  assert.equal(readFileSync(join(l.d, TB), "utf8"), "// b reworded only\n");
});

test("a test the shell cannot start once its finding's own files are put back proves nothing", () => {
  const aBug = guardBug(TA);
  const bBug = guardBug(TB);
  const l = namedLoop("prove-isolated-127", [aBug, bBug], twoFiles);
  writeFileSync(join(l.d, TA), "// a fixed\n");
  writeFileSync(join(l.d, TB), "// b fixed\n");
  // Everything put back: exit 1. Only a put back: the shell's 127.
  const a = `if grep -q fixed ${TB}; then grep -q fixed ${TA} || exit 127; else exit 1; fi`;
  const r = proveIn(l, `${fid(aBug)}=${a}`, `${fid(bBug)}=grep -q fixed ${TB}`);
  assert.equal(r.rc, 1, r.out);
  assert.match(r.err, new RegExp(`${fid(aBug)}: its test could not run on the reviewed code \\(exit 127\\)`));
  assert.equal(readFileSync(join(l.d, TA), "utf8"), "// a fixed\n");
});

test("a named test file whose reviewed bytes collide with the trunk's change is refused, naming it", () => {
  const G_SRC = `export const g = 1;\n${"// guard's context\n".repeat(10)}export const end = 1;\n`;
  const bug = guardBug();
  const l = namedLoop("named-m", [bug], { base: { [GUARD]: G_SRC }, own: { [GUARD]: G_SRC.replace("g = 1", "g = 2") } });
  writeFileSync(join(l.d, GUARD), G_SRC.replace("end = 1", "end = 9"));
  git(l.d, "commit", "-qam", "the repair");
  trunkMerge(l, GUARD, G_SRC.replace("g = 1", "g = 3"));
  const r = proveIn(l, `${fid(bug)}=grep -q "end = 9" ${GUARD}`);
  assert.equal(r.rc, 1, r.out);
  assert.match(r.err, new RegExp(`${GUARD}: the trunk's change to it conflicts with the reviewed code`));
});

const X = "tests/x.test.ts";
const CREC = "projects/x/specs/001-y/evidence/check.json";
/** A companion loop whose finding names <named(root)>; the companion holds a test file and a declared record. */
function companionLoop(
  name: string,
  named: (root: string) => string,
  declareTest = true,
): { l: Loop; bug: string; root: string } {
  // buildLoop names the companion repo(`<name>-companion`).
  const root = join(realpathSync(TMP), `${name}-companion`);
  const bug = guardBug(named(root));
  const files = {
    companion: { [X]: "// x v1\n", [CREC]: '{"ok": false}\n' },
    companionDeps: declareTest ? [CREC, X] : [CREC],
  };
  const l = namedLoop(name, [bug], files, { companion: true });
  assert.equal(realpathSync(l.wb as string), root);
  return { l, bug, root };
}
/** Writes <text> to the companion's <path> and a primary regression test that fails until it reads "fixed". */
function fixInCompanion(l: Loop, path: string, text: string): string {
  const at = join(l.wb as string, path);
  writeFileSync(at, text);
  writeAll(l.d, { [`tests/${l.name}-regression.ts`]: readsFixed(at) });
  return `${NODE} --experimental-strip-types tests/${l.name}-regression.ts`;
}

test("a companion test file named by its key is proved there", () => {
  const { l, bug, root } = companionLoop("named-f", (r) => `${r}::${X}`);
  approves(proveIn(l, `${fid(bug)}=${fixInCompanion(l, X, "// x fixed\n")}`), `${root}::${X}`);
  assert.equal(readFileSync(join(root, X), "utf8"), "// x fixed\n", "the fix is back");
  assert.equal(backupIn(root), "", "no backup ref is left in the companion");
  writeFileSync(join(root, X), "// x v1\n");
  assert.equal(run(l.env, "check", "--owner", l.name, l.d).rc, 1, "the proved test file is bound to the receipt");
});

test("an undeclared companion test file is not proved, since no receipt would bind its bytes", () => {
  const { l, bug } = companionLoop("named-f3", (r) => `${r}::${X}`, false);
  const r = proveIn(l, `${fid(bug)}=${fixInCompanion(l, X, "// x fixed\n")}`);
  assert.equal(r.rc, 1, r.out);
  assert.match(r.err, /no code changed since the last review, so there is no fix to prove/);
});

test("a companion test file named by its absolute path is the same file", () => {
  const { l, bug, root } = companionLoop("named-i", (r) => join(r, X));
  approves(proveIn(l, `${fid(bug)}=${fixInCompanion(l, X, "// x fixed\n")}`), `${root}::${X}`);
});

test("a declared companion record, covered by presence alone, is found by its bytes and proved", () => {
  const { l, bug, root } = companionLoop("named-f2", (r) => `${r}::${CREC}`);
  approves(proveIn(l, `${fid(bug)}=${fixInCompanion(l, CREC, '{"ok": "fixed"}\n')}`), `${root}::${CREC}`);
});

test("a named companion record whose companion cannot be snapshotted is refused, and nothing is swapped", () => {
  const { l, bug, root } = companionLoop("named-n", (r) => `${r}::${CREC}`);
  const cmd = fixInCompanion(l, CREC, '{"ok": "fixed"}\n');
  const locked = join(root, "locked.txt");
  writeFileSync(locked, "unreadable\n");
  chmodSync(locked, 0o000);
  try {
    const r = proveIn(l, `${fid(bug)}=${cmd}`);
    assert.equal(r.rc, 1, r.out);
    assert.match(r.err, new RegExp(`the declared companion ${root} could not be snapshotted`));
    for (const dir of [l.d, root]) assert.equal(backupIn(dir), "", "no backup ref is left");
    assert.equal(readFileSync(join(root, CREC), "utf8"), '{"ok": "fixed"}\n');
  } finally {
    chmodSync(locked, 0o644);
  }
});

test("code-review.ts and prove name the same next step at every point of a build loop and a merge loop", () => {
  const BUG = `[must-fix] ${C}:1: c is exported twice — witness: import → duplicate export`;
  const STEP = {
    round: "the next step is review round 2 of at most 3",
    final: "the next step is the one final review of the last repairs: --since <tree> --final",
    closing: "the next step is closing round 1 of at most 3",
    prove: "the next step is to prove the last fix: audit-dedupe.ts prove",
  };
  for (const bucket of ["build", "merge"] as const) {
    const name = `r147-steps-${bucket}`;
    const l = bucket === "merge" ? mergeLoop(name) : buildLoop(name, [BUG]);
    if (bucket === "merge") assert.match(loopRound(l, [BUG]).finish.out, /^APPROVED=0$/m);
    const ceiling = bucket === "merge" ? 3 : 2;
    let n = 0;
    const round = (o: Parameters<typeof loopRound>[2] = {}): Round => {
      appendFileSync(join(l.d, C), `// edit ${++n}\n`);
      return loopRound(l, [BUG], { open: [BUG], ...o });
    };
    const both = (step: string, cr: Round, rc: number): void => {
      const pr = proveIn(l, `${fid(BUG)}=true`);
      assert.equal(pr.rc, 1, `${bucket}: ${pr.err}`);
      assert.ok(pr.err.includes(step), `${bucket}: prove should name "${step}": ${pr.err}`);
      assert.equal(cr.rc, rc, `${bucket}: ${cr.err}`);
      if (rc !== 0) assert.ok(cr.err.includes(step), `${bucket}: code-review.ts should name "${step}": ${cr.err}`);
    };
    // A normal round is left: prove names it, and code-review.ts runs it.
    const pr = proveIn(l, `${fid(BUG)}=true`);
    assert.ok(pr.err.includes(STEP.round), `${bucket}: ${pr.err}`);
    const r2 = round();
    assert.equal(r2.rc, 0, r2.err);
    assert.match(r2.err, /round 2 of at most 3/);
    // The ceiling is reached and the final review has not run.
    spend(l, bucket, { rounds: ceiling });
    both(STEP.final, round(), 5);
    const words = `"OK, one more review of the fix." — Robin, 2026-11-29`;
    assert.equal(round({ pastCeiling: words }).rc, 0, "their dated approval still runs its one round");
    // The final review has run and closing rounds are left.
    spend(l, bucket, { rounds: ceiling, final: true, closing: 0 });
    both(STEP.closing, round({ extra: ["--final"] }), 5);
    const c1 = round();
    assert.equal(c1.rc, 0, c1.err);
    assert.match(c1.err, /closing round 1 of at most 3/);
    // Every closing round has run: both name prove, and prove runs the proof.
    spend(l, bucket, { closing: 3 });
    const spentRound = round();
    assert.equal(spentRound.rc, 5);
    assert.match(spentRound.err, /closing rounds are spent/);
    assert.ok(spentRound.err.includes(STEP.prove), `${bucket}: ${spentRound.err}`);
    assert.ok(round({ extra: ["--final"] }).err.includes(STEP.prove), "a repeated --final names prove too");
    const proof = proveIn(l, `${fid(BUG)}=true`);
    assert.doesNotMatch(proof.err, /prove runs after/, `${bucket}: ${proof.err}`);
    assert.match(proof.err, /does not fail on the reviewed code/);
    // The counter cannot be read: both name restoring it, and nothing else.
    spend(l, bucket, { rounds: "garbage" });
    const counter = `the ${bucket} round counter for this audit is unreadable — restore the counter; never reset it`;
    const bad = round();
    both(counter, bad, 5);
    assert.doesNotMatch(bad.err, /authori[sz]/i, "an unreadable counter offers no approval past the ceiling");
  }
});

// ── A landing build's review reads only its own work ──
// A merge review must not be held on findings in code another row has just put
// on the trunk, in files both rows edit, and a build whose rounds are spent
// after landing must not wait for another row's merge to open a review. These cases build a trunk, a branch approved by a
// receipt, and a later trunk merge, and drive the real begin, code-review.ts
// (a stand-in reviewer that records its prompt) and finish.
const F = ".agents/skills/demo/f.ts";
const F_SRC = Array.from({ length: 10 }, (_, i) => `export const l${i + 1} = ${i + 1};\n`).join("");
const G = ".agents/skills/demo/g.bin";
const fLines = (edits: Record<number, string | undefined>, src = F_SRC): string =>
  src
    .split("\n")
    .map((l, i) => edits[i + 1] ?? l)
    .join("\n");
type Shape = "hunks" | "conflict" | "binary" | "deleted" | "none";
interface Landing {
  name: string;
  d: string;
  env: NodeJS.ProcessEnv;
  wb: null;
  base: string;
  prevHead: string;
  prevTree: string;
  trunk: string;
}
/**
 * A trunk, a branch approved by a receipt, and a later trunk merge, in
 * one of four shapes — separate hunks in one shared file; a text conflict on
 * one line; a binary conflict (or a delete/modify one); no shared file. A
 * conflict is resolved and the merge committed; <stage> leaves it staged.
 */
function landing(name: string, shape: Shape, stage = false, firstFindings: string[] = []): Landing {
  const d = repo(name);
  const env = {
    ...owner(name),
    POLICY_CHAIN_AUTHOR_VENDORS: "claude",
    CODE_REVIEW_SNAP_STATE_DIR: join(TMP, `snaps-${name}`),
  };
  writeFileSync(join(d, F), F_SRC);
  writeFileSync(join(d, G), Buffer.from([0, 1, 2, 0, 3]));
  git(d, "add", "-A");
  git(d, "commit", "-qm", "fixture");
  const base = git(d, "rev-parse", "HEAD");
  git(d, "update-ref", "refs/remotes/origin/main", base);
  git(d, "checkout", "-qb", "work");
  writeFileSync(
    join(d, F),
    fLines({ 2: "export const l2 = 20;", ...(shape === "conflict" ? { 5: "export const l5 = 50;" } : {}) }),
  );
  if (shape === "binary") writeFileSync(join(d, G), Buffer.from([0, 9, 9, 0, 3]));
  if (shape === "deleted") rmSync(join(d, B));
  git(d, "add", "-A");
  git(d, "commit", "-qm", "own change");
  const b = begin(env, d, "range", ["--base", base]);
  assert.equal(b.rc, 0, b.err);
  assert.equal(
    run(env, "finish", "--repo", d, "--rc", "0", "--result", result(`${name}-first`, firstFindings)).out,
    firstFindings.length === 0 ? "APPROVED=1" : "APPROVED=0",
  );
  const prevHead = git(d, "rev-parse", "HEAD");
  const prevTree = snap(d);
  git(d, "checkout", "-q", "main");
  if (shape === "none") {
    mkdirSync(join(d, "apps/other"), { recursive: true });
    writeFileSync(join(d, "apps/other/x.ts"), "export const other = 1;\n");
  } else
    writeFileSync(
      join(d, F),
      fLines({ 8: "export const l8 = 80;", ...(shape === "conflict" ? { 5: "export const l5 = 5000;" } : {}) }),
    );
  if (shape === "binary") writeFileSync(join(d, G), Buffer.from([0, 7, 7, 0, 3]));
  if (shape === "deleted") writeFileSync(join(d, B), "export const b = 2;\n");
  git(d, "add", "-A");
  git(d, "commit", "-qm", "trunk change");
  const trunk = git(d, "rev-parse", "HEAD");
  git(d, "update-ref", "refs/remotes/origin/main", trunk);
  git(d, "checkout", "-q", "work");
  spawnSync("git", ["-C", d, "merge", "--no-commit", "--no-ff", "main"], { encoding: "utf8" });
  if (shape === "conflict") {
    writeFileSync(
      join(d, F),
      fLines({ 2: "export const l2 = 20;", 5: "export const l5 = 55;", 8: "export const l8 = 80;" }),
    );
    git(d, "add", F);
  }
  if (shape === "binary") {
    git(d, "checkout", "--theirs", G);
    git(d, "add", G);
  }
  if (shape === "deleted") git(d, "rm", "-q", B);
  if (!stage) git(d, "commit", "-qm", "merge main", "--no-edit");
  return { name, d, env, wb: null, base, prevHead, prevTree, trunk };
}
function r1Tools(): { policy: string; vendor: string; resolver: string } {
  const { policy, resolver } = r147Tools();
  const vendor = join(TMP, "r1-vendor.ts");
  if (!existsSync(vendor)) {
    writeFileSync(
      vendor,
      '#!/usr/bin/env -S node --experimental-strip-types\nimport{readFileSync,writeFileSync}from"node:fs";const p=readFileSync(0);if(process.env.REVIEW_SEEN)writeFileSync(process.env.REVIEW_SEEN,p);process.stdout.write(readFileSync(process.env.REVIEW_FRAME as string));\n',
    );
    chmodSync(vendor, 0o755);
  }
  return { policy, vendor, resolver };
}
interface LandRound {
  begin: R;
  rc: number | null;
  err: string;
  prompt: string;
  finish: R;
  items: { items: { id: string }[]; changeFiles: string[]; changedCoverage: string[]; openFindings: string[] };
  result: { findings: string[]; noted: string[]; released?: string[] } | null;
  baselineFile?: string;
}
/** One review round as validate.ts runs it, the reviewer answering <findings> and checking every item but <unchecked>. */
function landRound(
  l: { name: string; d: string; env: NodeJS.ProcessEnv },
  findings: string[],
  o: { unchecked?: string[]; baselineFile?: string | null; verdicts?: Record<string, string>; shown?: string[] } = {},
): LandRound {
  const { policy, vendor, resolver } = r1Tools();
  const rs = JSON.parse(stateBytes(l.name)).repos[l.d];
  const last = rs.receipt?.status === "complete" ? rs.receipt : rs.last;
  const b = begin(l.env, l.d, "since", ["--since", last.tree]);
  assert.equal(b.rc, 0, b.err);
  const itemsFile = b.out.match(/^ITEMS_FILE=(.*)$/m)?.[1] as string;
  const pathsFile = b.out.match(/^REVIEW_PATHS_FILE=(.*)$/m)?.[1];
  const baselineFile =
    o.baselineFile === null ? undefined : (o.baselineFile ?? b.out.match(/^REVIEW_BASELINE_FILE=(.*)$/m)?.[1]);
  const since = b.out.match(/^REVIEW_SINCE=(.*)$/m)?.[1] ?? last.tree;
  const bucket = /^REVIEW_BUCKET=merge$/m.test(b.out) ? "merge" : "build";
  const items = JSON.parse(readFileSync(itemsFile, "utf8"));
  const skip = new Set(o.unchecked ?? []);
  const body: Record<string, unknown> = {
    findings: findings.length > 0 ? findings.join("\n") : "NO_FINDINGS",
    coverage: items.items.map((i: { id: string }) =>
      skip.has(i.id)
        ? { id: i.id, status: "unchecked", evidence: ["did not read it"] }
        : { id: i.id, status: "checked", evidence: ["read it"] },
    ),
  };
  const shown: string[] = o.shown ?? items.openFindings;
  if (shown.length > 0)
    body.verdicts = shown.map((f: string) => ({
      id: fid(f),
      verdict: o.verdicts?.[f] ?? "open",
      evidence: "read the repair",
    }));
  const frame = join(TMP, `${l.name}-frame-${Math.random()}`);
  writeFileSync(frame, `BEGIN_REVIEW_V1\n${JSON.stringify(body)}\nEND_REVIEW_V1\n`);
  const seen = join(TMP, `${l.name}-seen-${Math.random()}`);
  const resultFile = join(TMP, `${l.name}-result-${Math.random()}.json`);
  const r = spawnSync(process.execPath, ["--experimental-strip-types", REVIEW_SUT, "--since", since], {
    encoding: "utf8",
    env: {
      ...baseEnv,
      ...l.env,
      CODE_REVIEW_BUCKET: bucket,
      CODEX_REVIEW_REPO: l.d,
      POLICY_JSON: policy,
      POLICY_CHAIN_RESOLVER: resolver,
      CODEX_BIN: vendor,
      REVIEW_FRAME: frame,
      REVIEW_SEEN: seen,
      CODE_REVIEW_RESULT_FILE: resultFile,
      CODE_REVIEW_COVERAGE_FILE: itemsFile,
      ...(pathsFile ? { CODE_REVIEW_PATHS_FILE: pathsFile } : {}),
      ...(baselineFile ? { CODE_REVIEW_BASELINE_FILE: baselineFile } : {}),
    },
    timeout: CHILD_LIMIT_MS,
  });
  const finish = run(
    l.env,
    "finish",
    "--repo",
    l.d,
    "--rc",
    String(r.status),
    ...(r.status === 0 ? ["--result", resultFile] : []),
  );
  return {
    begin: b,
    rc: r.status,
    err: r.stderr,
    prompt: existsSync(seen) ? readFileSync(seen, "utf8") : "",
    finish,
    items,
    result: existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, "utf8")) : null,
    baselineFile,
  };
}
const fileAt = (d: string, tree: string, path: string): string => git(d, "show", `${tree}:${path}`);

test("mergeBaseline applies only the trunk's side to the reviewed tree, keeps conflict markers and lists what git cannot merge as text", () => {
  // Separate hunks in one shared file; a local fix after the merge is not in the baseline.
  const h = landing("r1-mb-hunks", "hunks");
  writeFileSync(join(h.d, F), fLines({ 2: "export const l2 = 22;", 8: "export const l8 = 80;" }));
  const incoming = git(h.d, "rev-parse", "HEAD^2");
  const b = mergeBaseline(h.d, h.prevTree, h.prevHead, null, incoming);
  assert.ok(b.tree, JSON.stringify(b));
  const f = fileAt(h.d, b.tree as string, F);
  assert.match(f, /l2 = 20;/, "the reviewed build's line");
  assert.match(f, /l8 = 80;/, "the trunk's hunk");
  assert.doesNotMatch(f, /l2 = 22/, "never the local fix made after the review");
  assert.deepEqual(b.tree === null ? null : b.fallback, []);
  // The local merge commit holds the build's resolutions and fixes: refused as the trunk side.
  const own = mergeBaseline(h.d, h.prevTree, h.prevHead, null, git(h.d, "rev-parse", "HEAD"));
  assert.equal(own.tree, null);
  assert.match(own.tree === null ? own.reason : "", /not the trunk's side/);
  // A receipt from before reviews recorded HEAD, and a commit that does not exist.
  const legacy = mergeBaseline(h.d, h.prevTree, undefined, null, incoming);
  assert.match(legacy.tree === null ? legacy.reason : "", /recorded no HEAD/);
  assert.equal(mergeBaseline(h.d, h.prevTree, h.prevHead, null, "0".repeat(40)).tree, null);
  // An incoming side that is the reviewed staged merge parent imports nothing new.
  assert.equal(mergeBaseline(h.d, h.prevTree, h.prevHead, incoming, incoming).tree, h.prevTree);
  // A text conflict keeps git's markers for that region only.
  const c = landing("r1-mb-conflict", "conflict");
  const cb = mergeBaseline(c.d, c.prevTree, c.prevHead, null, git(c.d, "rev-parse", "HEAD^2"));
  assert.ok(cb.tree, JSON.stringify(cb));
  const cf = fileAt(c.d, cb.tree as string, F);
  assert.match(cf, /^<{7} /m);
  assert.match(cf, /l8 = 80;/);
  assert.deepEqual(cb.tree === null ? null : cb.fallback, []);
  // A binary conflict and a delete/modify one are left for the wider diff.
  const bin = landing("r1-mb-binary", "binary");
  const bb = mergeBaseline(bin.d, bin.prevTree, bin.prevHead, null, git(bin.d, "rev-parse", "HEAD^2"));
  assert.deepEqual(bb.tree === null ? bb.reason : bb.fallback, [G]);
  const del = landing("r1-mb-deleted", "deleted");
  const db = mergeBaseline(del.d, del.prevTree, del.prevHead, null, git(del.d, "rev-parse", "HEAD^2"));
  assert.deepEqual(db.tree === null ? db.reason : db.fallback, [B]);
});

test("mergeBaseline after a reviewed staged merge applies only the trunk commits after it", () => {
  // The build reviewed a staged, conflicted merge of T1 with line 5 resolved to 55.
  const s = landing("r1-mb-staged", "conflict", true);
  const t1 = git(s.d, "rev-parse", "MERGE_HEAD");
  const reviewed = snap(s.d);
  git(s.d, "commit", "-qm", "merge main", "--no-edit");
  // The trunk then moves line 9 only.
  git(s.d, "checkout", "-q", "main");
  writeFileSync(
    join(s.d, F),
    fLines({ 5: "export const l5 = 5000;", 8: "export const l8 = 80;", 9: "export const l9 = 90;" }),
  );
  git(s.d, "commit", "-qam", "later trunk change");
  const t2 = git(s.d, "rev-parse", "HEAD");
  git(s.d, "update-ref", "refs/remotes/origin/main", t2);
  git(s.d, "checkout", "-q", "work");
  const b = mergeBaseline(s.d, reviewed, s.prevHead, t1, t2);
  assert.ok(b.tree, JSON.stringify(b));
  const f = fileAt(s.d, b.tree as string, F);
  assert.doesNotMatch(f, /^<{7} /m, "the resolution already reviewed is not reopened");
  assert.match(f, /l5 = 55;/);
  assert.match(f, /l9 = 90;/, "the later trunk commit is applied");
  // Without the staged parent the old conflict would come back.
  const wrong = mergeBaseline(s.d, reviewed, s.prevHead, null, t2);
  assert.match(wrong.tree === null ? "" : fileAt(s.d, wrong.tree, F), /^<{7} /m);
});

test("sortFindings notes a blocker at a trunk-imported line, naming its commit, and keeps every other one as before", () => {
  const change = new Set([F, A]);
  const trunk = new Map([[F, new Map([[8, 'abc123def456 "trunk change"']])]]);
  const TRUNK_LINE = `[must-fix] ${F}:8: l8 is wrong — witness: 8 → 80`;
  const OWN_LINE = `[must-fix] ${F}:2: l2 is wrong — witness: 2 → 20`;
  const CAUSED = `[must-fix] ${F}:8: l8 breaks now — witness: x, caused by ${A}:1`;
  const ELSEWHERE = `[should-fix] ${F}:8: l8 breaks — caused by .agents/skills/other/z.ts:1`;
  const NO_LINE = `[must-fix] ${F}: something is off`;
  const NIT = `[nit] ${F}:8: spacing`;
  const s1 = sortFindings([TRUNK_LINE, OWN_LINE, CAUSED, ELSEWHERE, NO_LINE, NIT], change, [], trunk);
  assert.deepEqual(s1.noted, [
    `${TRUNK_LINE} — written by abc123def456 "trunk change" on the trunk`,
    `${ELSEWHERE} — written by abc123def456 "trunk change" on the trunk`,
  ]);
  assert.deepEqual(
    s1.kept,
    [OWN_LINE, CAUSED, NO_LINE, NIT],
    "the build's own line, a cause in this change, no line, a nit",
  );
  // A spot written ./ is the same file; no trunk lines at all sorts as before.
  assert.equal(sortFindings([`[must-fix] ./${F}:8: x`], change, [], trunk).noted.length, 1);
  assert.deepEqual(sortFindings([TRUNK_LINE], change, []).kept, [TRUNK_LINE]);
  assert.deepEqual(sortFindings([TRUNK_LINE], change, [], new Map()).kept, [TRUNK_LINE]);
});

test("trunkImportedLines attributes a line the trunk's import wrote through a local insertion above it, and nothing else", () => {
  const h = landing("r1-lines", "hunks");
  // A local insertion above, and a local edit of the build's own line.
  writeFileSync(
    join(h.d, F),
    `export const top = 0;\n${fLines({ 2: "export const l2 = 22;", 8: "export const l8 = 80;" })}`,
  );
  const incoming = git(h.d, "rev-parse", "HEAD^2");
  const b = mergeBaseline(h.d, h.prevTree, h.prevHead, null, incoming);
  assert.ok(b.tree && b.tree !== null);
  const t = {
    repo: h.d,
    prevTree: h.prevTree,
    baselineTree: b.tree as string,
    branchBase: incoming,
    nowTree: snap(h.d),
    incoming,
    base: b.tree === null ? null : b.base,
    fallback: [],
  };
  const spots = [1, 3, 8, 9].map((line) => ({ file: F, line }));
  const got = trunkImportedLines(t, spots).get(F);
  assert.deepEqual([...(got?.keys() ?? [])], [9], "only l8 (now line 9) is the trunk's");
  assert.match(got?.get(9) ?? "", /^[0-9a-f]{12} "trunk change"$/);
  assert.equal(trunkImportedLines({ ...t, fallback: [F] }, spots).size, 0, "a fallback file is never attributed");
  assert.equal(trunkImportedLines({ ...t, base: null }, spots).size, 0, "nothing imported, nothing attributed");
  // mapLine: an added line does not map; one below a hunk shifts by it, either way.
  assert.equal(mapLine(1, [[0, 0, 1, 1]]), null);
  assert.equal(mapLine(9, [[0, 0, 1, 1]]), 8);
  assert.equal(mapLine(8, [[0, 0, 1, 1]], true), 9);
  assert.equal(mapLine(4, [[3, 2, 3, 0]]), 6, "below a deletion");
});

test("the landing review is shown the build's local fix and its conflict resolution, never the trunk's hunks (SC-001)", () => {
  // Separate hunks: the local fix is shown, the trunk's hunk is not.
  const h = landing("r1-sc1-hunks", "hunks");
  writeFileSync(join(h.d, F), fLines({ 2: "export const l2 = 22;", 8: "export const l8 = 80;" }));
  const r = landRound(h, []);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.begin.out, /^REVIEW_BUCKET=merge$/m);
  const entry = JSON.parse(readFileSync(r.baselineFile as string, "utf8"))[h.d];
  assert.equal(
    entry.incoming,
    git(h.d, "rev-parse", "HEAD^2"),
    "the trunk side is the merge's second parent, never the merge",
  );
  assert.equal(entry.prevHead, h.prevHead);
  assert.match(r.prompt, /^\+export const l2 = 22;$/m, "the local fix");
  assert.doesNotMatch(r.prompt, /^[-+].*l8 = 8/m, "the trunk's hunk in the shared file");
  assert.match(r.finish.out, /^APPROVED=1$/m, r.finish.out);
  // A conflict: the resolution against git's markers, and not the trunk's other hunk.
  const c = landing("r1-sc1-conflict", "conflict");
  const rc = landRound(c, []);
  assert.equal(rc.rc, 0, rc.err);
  assert.match(rc.prompt, /^-<{7} /m, "the markers the resolution replaced");
  assert.match(rc.prompt, /^\+export const l5 = 55;$/m, "the resolution");
  assert.doesNotMatch(rc.prompt, /^[-+].*l8 = 8/m, "the trunk's other hunk, beside the conflict, is context only");
  // No shared file: nothing of the trunk's, so the round has converged.
  // No shared file: the merge alone leaves the reviewed content as it was, and
  // a later local edit is reviewed as it would be without the merge.
  const n = landing("r1-sc1-none", "none");
  assert.match(begin(n.env, n.d, "since", ["--since", n.prevTree]).out, /^RECEIPT=reuse$/m);
  writeFileSync(join(n.d, A), "export const a = 5;\n");
  const rn = landRound(n, []);
  assert.equal(rn.rc, 0, rn.err);
  assert.match(rn.prompt, /^\+export const a = 5;$/m);
  assert.doesNotMatch(rn.prompt, /apps\/other/, "nothing the trunk brought in");
});

test("a file git cannot merge as text is reviewed as before, with a NOTE naming it", () => {
  const bin = landing("r1-fallback-binary", "binary");
  const r = landRound(bin, []);
  assert.match(r.begin.out, new RegExp(`^NOTE: ${G} could not be merged as text`, "m"));
  assert.equal(r.rc, 0, r.err);
  assert.match(r.prompt, /g\.bin/, "the binary file's change since the last review is shown");
  const del = landing("r1-fallback-deleted", "deleted");
  const rd = landRound(del, []);
  assert.match(rd.begin.out, new RegExp(`^NOTE: ${B} could not be merged as text`, "m"));
  // A receipt from before reviews recorded HEAD: the whole delta, with a NOTE.
  const legacy = landing("r1-fallback-legacy", "hunks");
  const file = join(HOME, ".cache/workbench/threads", legacy.name, "review.json");
  const st = JSON.parse(readFileSync(file, "utf8"));
  for (const k of ["receipt", "approvedReceipt"]) delete st.repos[legacy.d][k].head;
  writeFileSync(file, JSON.stringify(st));
  const b = begin(legacy.env, legacy.d);
  assert.match(
    b.out,
    /^NOTE: review baseline unavailable — the last review recorded no HEAD; reviewing the whole delta$/m,
  );
  assert.doesNotMatch(b.out, /^REVIEW_BASELINE_FILE=/m);
});

test("a finding at a line the trunk's import wrote is noted with its commit and holds nothing; one on the build's own line holds (SC-002)", () => {
  const h = landing("r1-sc2", "hunks");
  writeFileSync(join(h.d, F), fLines({ 2: "export const l2 = 22;", 8: "export const l8 = 80;" }));
  const TRUNK_LINE = `[must-fix] ${F}:8: l8 is read as 8 — witness: l8 → 8`;
  const r = landRound(h, [TRUNK_LINE]);
  assert.equal(r.rc, 0, r.err);
  const short = git(h.d, "rev-parse", "--short=12", h.trunk);
  assert.ok(
    r.finish.out.split("\n").includes(`NOTED: ${TRUNK_LINE} — written by ${short} "trunk change" on the trunk`),
    r.finish.out,
  );
  assert.match(r.finish.out, /^APPROVED=1$/m, "another row's line holds nothing");
  const h2 = landing("r1-sc2-own", "hunks");
  writeFileSync(join(h2.d, F), fLines({ 2: "export const l2 = 22;", 8: "export const l8 = 80;" }));
  const OWN = `[must-fix] ${F}:2: l2 is read as 2 — witness: l2 → 2`;
  const CAUSED = `[must-fix] ${F}:8: l8 now reads 22 — witness: l8 → 22, caused by ${F}:2`;
  const r2 = landRound(h2, [OWN, CAUSED]);
  assert.deepEqual(r2.result?.findings, [OWN, CAUSED], "the build's own line, and a trunk line it causes to break");
  assert.match(r2.finish.out, /^APPROVED=0$/m);
});

test("code-review.ts rebuilds the baseline it is handed and refuses one that does not match, spending nothing", () => {
  const h = landing("r1-verify", "hunks");
  writeFileSync(join(h.d, F), fLines({ 2: "export const l2 = 22;", 8: "export const l8 = 80;" }));
  const b = begin(h.env, h.d, "since", ["--since", h.prevTree]);
  assert.equal(b.rc, 0, b.err);
  const file = b.out.match(/^REVIEW_BASELINE_FILE=(.*)$/m)?.[1] as string;
  const good = JSON.parse(readFileSync(file, "utf8"));
  const { policy, vendor, resolver } = r1Tools();
  const frame = join(TMP, "r1-verify-frame");
  writeFileSync(frame, "NO_FINDINGS\n");
  const counter = (): string[] => readdirSync(`${h.env.CODE_REVIEW_ROUND_STATE_DIR}-merge`).sort();
  const before = counter().map((n) => readFileSync(join(`${h.env.CODE_REVIEW_ROUND_STATE_DIR}-merge`, n), "utf8"));
  const review = (entries: unknown, path?: string) => {
    const f = path ?? join(TMP, `r1-verify-${Math.random()}.json`);
    if (!path) writeFileSync(f, JSON.stringify(entries));
    return spawnSync(process.execPath, ["--experimental-strip-types", REVIEW_SUT, "--since", h.prevTree], {
      encoding: "utf8",
      env: {
        ...baseEnv,
        ...h.env,
        CODE_REVIEW_BUCKET: "merge",
        CODEX_REVIEW_REPO: h.d,
        POLICY_JSON: policy,
        POLICY_CHAIN_RESOLVER: resolver,
        CODEX_BIN: vendor,
        REVIEW_FRAME: frame,
        CODE_REVIEW_BASELINE_FILE: f,
      },
      timeout: CHILD_LIMIT_MS,
    });
  };
  const e = good[h.d];
  const nowTree = snap(h.d);
  const bad: [string, unknown, RegExp][] = [
    ["another repo", { [join(TMP, "elsewhere")]: e }, /not the repo under review/],
    ["another reviewed tree", { [h.d]: { ...e, prevTree: nowTree } }, /does not start from the last completed review/],
    ["another reviewed HEAD", { [h.d]: { ...e, prevHead: h.base } }, /does not start from the last completed review/],
    ["a staged parent the review had not", { [h.d]: { ...e, prevMergeHead: h.trunk } }, /does not start/],
    [
      "a trunk commit no merge brought in",
      { [h.d]: { ...e, incoming: h.base } },
      /no trunk merge since the last review/,
    ],
    ["the merge commit itself", { [h.d]: { ...e, incoming: git(h.d, "rev-parse", "HEAD") } }, /no trunk merge/],
    ["the current tree as the baseline", { [h.d]: { ...e, tree: nowTree } }, /does not match the baseline rebuilt/],
    ["a fallback it does not have", { [h.d]: { ...e, fallback: [F] } }, /does not match/],
    ["a shape it does not have", { [h.d]: { tree: e.tree } }, /does not hold prevTree/],
  ];
  for (const [why, entries, msg] of bad) {
    const r = review(entries);
    assert.equal(r.status, 2, `${why}: ${r.stderr}`);
    assert.match(r.stderr, msg, why);
  }
  const unreadable = review(null, join(TMP, "r1-verify-missing.json"));
  assert.equal(unreadable.status, 2);
  assert.match(unreadable.stderr, /CODE_REVIEW_BASELINE_FILE could not be read/);
  assert.deepEqual(
    counter().map((n) => readFileSync(join(`${h.env.CODE_REVIEW_ROUND_STATE_DIR}-merge`, n), "utf8")),
    before,
    "a refused baseline spends no round",
  );
  assert.equal(review(good).status, 0, "the keeper's own baseline passes");
});

test("a baseline after a reviewed staged merge is the reviewed tree, and code-review.ts accepts it", () => {
  const s = landing("r1-staged-review", "conflict", true);
  // The staged merge is reviewed (the integration's first round).
  const r1 = landRound(s, []);
  assert.equal(r1.rc, 0, r1.err);
  assert.match(r1.finish.out, /^APPROVED=1$/m, r1.finish.out);
  // It is committed with a local fix after it.
  git(s.d, "commit", "-qm", "merge main", "--no-edit");
  writeFileSync(
    join(s.d, F),
    fLines({ 2: "export const l2 = 21;", 5: "export const l5 = 55;", 8: "export const l8 = 80;" }),
  );
  const r2 = landRound(s, []);
  assert.equal(r2.rc, 0, r2.err);
  assert.match(r2.prompt, /^\+export const l2 = 21;$/m);
  assert.doesNotMatch(r2.prompt, /^-<{7} /m, "the resolution already reviewed is not shown again");
});

test("a covered file only the trunk moved is re-checked, not diffed, and stays required until a round checks it", () => {
  const l = mergeLoop("r1-recheck");
  const r1 = landRound(l, [], { unchecked: ["D1"] });
  assert.equal(r1.rc, 0, r1.err);
  assert.ok(r1.items.changedCoverage.includes(DEP), JSON.stringify(r1.items.changedCoverage));
  assert.ok(
    r1.items.items.some((i) => i.id === "D1"),
    "D1 is asked for",
  );
  assert.doesNotMatch(r1.prompt, /tail = 2/, "the trunk's change to it is not diffed");
  assert.match(r1.finish.out, /^APPROVED=0$/m);
  assert.match(r1.finish.err, new RegExp(`not reviewed: ${DEP}`));
  // Nothing changes: the pending re-check keeps the round from converging.
  const r2 = landRound(l, [], { unchecked: ["D1"] });
  assert.equal(r2.rc, 0, `a pending re-check is asked again, not converged: ${r2.err}`);
  assert.ok(r2.items.changedCoverage.includes(DEP));
  assert.match(r2.finish.out, /^APPROVED=0$/m, "still unchecked, still held");
  const r3 = landRound(l, []);
  assert.equal(r3.rc, 0, r3.err);
  assert.match(r3.finish.out, /^APPROVED=1$/m, `checked at last: ${r3.finish.err}`);
});

test("an open blocker at a line the trunk's import wrote is released as NOTED; one that only shifted onto one, or does not map, stays", () => {
  const h = landing("r1-carried", "hunks");
  writeFileSync(join(h.d, F), fLines({ 2: "export const l2 = 22;", 8: "export const l8 = 80;" }));
  const merged = snap(h.d);
  const ON_TRUNK = `[must-fix] ${F}:8: l8 is wrong — witness: 8 → 80`;
  const SHIFTED = `[must-fix] ${F}:8: l7 is wrong — witness: 7 → 70`;
  const GONE = `[must-fix] ${F}:2: l2 is wrong — witness: 2 → 20`;
  // Blockers carried from earlier rounds: ON_TRUNK reported against the merged
  // tree; SHIFTED against a tree with one more line above, so its number now
  // names the trunk's line though its line is l7; GONE at a line since rewritten.
  const fixed = readFileSync(join(h.d, F), "utf8");
  writeFileSync(join(h.d, F), `export const top = 0;\n${fLines({ 2: "export const l2 = 20;" })}`);
  const taller = snap(h.d);
  writeFileSync(join(h.d, F), fixed);
  const file = join(HOME, ".cache/workbench/threads", h.name, "review.json");
  const st = JSON.parse(readFileSync(file, "utf8"));
  const rec = st.repos[h.d].receipt;
  rec.blocking = [ON_TRUNK, SHIFTED, GONE];
  rec.approved = false;
  rec.reportedAt = { [fid(ON_TRUNK)]: merged, [fid(SHIFTED)]: taller, [fid(GONE)]: h.prevTree };
  writeFileSync(file, JSON.stringify(st));
  // The reviewer gives verdicts on what it was shown: the two still open.
  const r = landRound(h, [], { shown: [SHIFTED, GONE] });
  assert.equal(r.rc, 0, r.err);
  assert.deepEqual(r.result?.released, [ON_TRUNK], r.err);
  assert.ok(
    r.finish.out.split("\n").some((x) => x.startsWith(`NOTED: ${ON_TRUNK} — written by `)),
    r.finish.out,
  );
  const after = JSON.parse(readFileSync(file, "utf8")).repos[h.d].receipt.blocking;
  assert.ok(!after.includes(ON_TRUNK), "a released blocker is not carried");
  assert.ok(after.includes(SHIFTED), "one whose old number only shifted onto a trunk line stays open");
  assert.ok(after.includes(GONE), "one that does not map stays open");
});

// ── A fix after landing gets its own allowance ──
interface Spent {
  name: string;
  d: string;
  env: NodeJS.ProcessEnv;
  base: string;
  head: string;
}
/** An approved, committed build whose build and QA allowances are spent, before any landing. */
function spentBuild(name: string, o: { approve?: boolean; dirty?: boolean } = {}): Spent {
  const d = repo(name);
  const env: NodeJS.ProcessEnv = {
    ...owner(name),
    POLICY_CHAIN_AUTHOR_VENDORS: "claude",
    CODE_REVIEW_SNAP_STATE_DIR: join(TMP, `snaps-${name}`),
  };
  const base = git(d, "rev-parse", "HEAD");
  git(d, "update-ref", "refs/remotes/origin/main", base);
  git(d, "checkout", "-qb", "work");
  writeFileSync(join(d, A), "export const a = 2;\n");
  git(d, "commit", "-qam", "own change");
  if (o.dirty) writeFileSync(join(d, B), "export const b = 9;\n");
  const b = begin(env, d, "range", ["--base", base]);
  assert.equal(b.rc, 0, b.err);
  const f = run(
    env,
    "finish",
    "--repo",
    d,
    "--rc",
    "0",
    "--result",
    result(`${name}-r`, o.approve === false ? [`[must-fix] ${A}:1: x — y — z`] : []),
  );
  assert.equal(f.out, o.approve === false ? "APPROVED=0" : "APPROVED=1", f.err);
  if (o.dirty) git(d, "checkout", "-q", "--", B);
  for (const sfx of ["", "-qa"]) {
    const dir = `${env.CODE_REVIEW_ROUND_STATE_DIR}${sfx}`;
    const key = readdirSync(dir).find((n) => !n.includes(".")) as string;
    assert.ok(key, `no counter in ${dir}`);
    writeFileSync(join(dir, key), "3\n");
    writeFileSync(join(dir, `${key}.full`), "x\n");
    writeFileSync(join(dir, `${key}.final`), "x\n");
    writeFileSync(join(dir, `${key}.closing`), "3\n");
  }
  return { name, d, env, base, head: git(d, "rev-parse", "HEAD") };
}
/** code-review.ts as the build would call it next: a follow-up of a new edit, in <bucket>. */
function nextReview(s: Spent, bucket: "build" | "qa", mode: "since" | "range" = "since") {
  const { policy, vendor, resolver } = r1Tools();
  const frame = join(TMP, `${s.name}-frame`);
  writeFileSync(frame, "NO_FINDINGS\n");
  // The tree the next round builds on: the restart's base after a standalone
  // landing (begin), else the last completed review's.
  const rs = JSON.parse(stateBytes(s.name)).repos[s.d];
  const done = [rs.receipt, rs.last].find((x) => x?.status === "complete");
  const since = rs.receipt?.restartedAfterLanding ? rs.receipt.since : done.tree;
  return spawnSync(
    process.execPath,
    ["--experimental-strip-types", REVIEW_SUT, ...(mode === "since" ? ["--since", since] : [s.base, "HEAD"])],
    {
      encoding: "utf8",
      env: {
        ...baseEnv,
        ...s.env,
        CODE_REVIEW_BUCKET: bucket,
        CODEX_REVIEW_REPO: s.d,
        POLICY_JSON: policy,
        POLICY_CHAIN_RESOLVER: resolver,
        CODEX_BIN: vendor,
        REVIEW_FRAME: frame,
      },
      timeout: CHILD_LIMIT_MS,
    },
  );
}
const landRow = (s: Spent, landed: string): void => {
  const dir = join(HOME, ".cache/workbench/threads", s.name);
  appendFileSync(join(dir, "landed"), `${s.d}\t${landed}\t${s.d}\tmain\t${s.base}\t${Date.now()}\n`);
};

test("a thread whose earlier change landed gets a fresh review allowance for its next change, and only then (SC-003)", () => {
  // Before any landing: spent, in both buckets.
  const s = spentBuild("r1-epoch-row");
  writeFileSync(join(s.d, B), "export const b = 2;\n");
  assert.equal(begin(s.env, s.d, "since", ["--since", snap(s.d)]).rc, 0);
  const pre = nextReview(s, "build");
  assert.equal(pre.status, 5, `rounds spent, not landed: ${pre.stderr}`);
  // A snapshot issued before the landing still resolves after it.
  const snapBefore = spawnSync(process.execPath, ["--experimental-strip-types", REVIEW_SUT, "--snapshot"], {
    encoding: "utf8",
    env: { ...baseEnv, ...s.env, CODEX_REVIEW_REPO: s.d },
  }).stdout.trim();
  // The close's landing row, its commit on origin's trunk.
  git(s.d, "update-ref", "refs/remotes/origin/main", s.head);
  landRow(s, s.head);
  const b = begin(s.env, s.d, "since", ["--since", snap(s.d)]);
  assert.equal(b.rc, 0, b.err);
  assert.match(b.out, /^NOTE: this thread's earlier change landed/m);
  const landedAt = JSON.parse(stateBytes(s.name)).repos[s.d].landedAt;
  assert.equal(landedAt, s.head);
  const full = nextReview(s, "build", "range");
  assert.equal(full.status, 0, `a full review of the next change is round 1, not a repeat: ${full.stderr}`);
  const build = nextReview(s, "build");
  assert.equal(build.status, 0, `its first fix round runs: ${build.stderr}`);
  assert.match(build.stderr, /round 2 of at most 3/, "the first fix round of a fresh counter");
  const qa = nextReview(s, "qa");
  assert.equal(qa.status, 0, `and its first QA round: ${qa.stderr}`);
  const dir = s.env.CODE_REVIEW_ROUND_STATE_DIR as string;
  const epoch = readdirSync(dir).find((n) => n.endsWith(`-landed-${s.head.slice(0, 12)}`)) as string;
  assert.ok(epoch, readdirSync(dir).join(","));
  assert.equal(readFileSync(join(dir, epoch), "utf8"), "1\n", "the epoch counter counts its own rounds");
  assert.ok(existsSync(join(dir, `${epoch}.full`)), "and its own full review");
  const old = readdirSync(dir).find((n) => !n.includes(".") && !n.includes("-landed-")) as string;
  assert.equal(readFileSync(join(dir, old), "utf8"), "3\n", "the spent counter is never edited");
  const ledgerOk = spawnSync(process.execPath, ["--experimental-strip-types", REVIEW_SUT, "--since", snapBefore], {
    encoding: "utf8",
    env: {
      ...baseEnv,
      ...s.env,
      CODEX_REVIEW_REPO: s.d,
      CODE_REVIEW_BUCKET: "qa",
      REVIEW_FRAME: join(TMP, `${s.name}-frame`),
      ...(({ policy, vendor, resolver }) => ({
        POLICY_JSON: policy,
        POLICY_CHAIN_RESOLVER: resolver,
        CODEX_BIN: vendor,
      }))(r1Tools()),
    },
  });
  assert.notEqual(ledgerOk.status, 2, ledgerOk.stderr);
  assert.doesNotMatch(ledgerOk.stderr, /never issued/, "a snapshot from before the landing still resolves");
  // The same landing proven again starts nothing new; a second landing starts another epoch.
  assert.doesNotMatch(begin(s.env, s.d, "since", ["--since", snap(s.d)]).out, /fresh review allowance/);
  git(s.d, "commit", "-qam", "second change");
  const h2 = git(s.d, "rev-parse", "HEAD");
  git(s.d, "update-ref", "refs/remotes/origin/main", h2);
  landRow(s, h2);
  assert.match(begin(s.env, s.d, "since", ["--since", snap(s.d)]).out, /fresh review allowance/);
  assert.equal(JSON.parse(stateBytes(s.name)).repos[s.d].landedAt, h2);
});

test("an approved HEAD on the trunk proves a landing only when the review read no uncommitted edit", () => {
  const s = spentBuild("r1-epoch-head");
  git(s.d, "update-ref", "refs/remotes/origin/main", s.head);
  writeFileSync(join(s.d, B), "export const b = 2;\n");
  const b = begin(s.env, s.d, "since", ["--since", snap(s.d)]);
  assert.match(b.out, /fresh review allowance/, b.out);
  assert.equal(nextReview(s, "build").status, 0);
  // The review read an uncommitted edit: HEAD on the trunk is not the reviewed content.
  const dirty = spentBuild("r1-epoch-dirty", { dirty: true });
  git(dirty.d, "update-ref", "refs/remotes/origin/main", dirty.head);
  writeFileSync(join(dirty.d, B), "export const b = 2;\n");
  assert.doesNotMatch(begin(dirty.env, dirty.d, "since", ["--since", snap(dirty.d)]).out, /fresh review allowance/);
  assert.equal(nextReview(dirty, "build").status, 5);
  // Not on the trunk at all.
  const away = spentBuild("r1-epoch-away");
  writeFileSync(join(away.d, B), "export const b = 2;\n");
  assert.doesNotMatch(begin(away.env, away.d, "since", ["--since", snap(away.d)]).out, /fresh review allowance/);
  assert.equal(nextReview(away, "build").status, 5);
  // A landing row whose commit is not on origin's trunk proves nothing.
  landRow(away, away.head);
  assert.doesNotMatch(begin(away.env, away.d, "since", ["--since", snap(away.d)]).out, /fresh review allowance/);
  assert.equal(nextReview(away, "qa").status, 5);
});

test("a landing under a waiver, with no approved receipt, is proved by the close's landing row alone", () => {
  const s = spentBuild("r1-epoch-waiver", { approve: false });
  git(s.d, "update-ref", "refs/remotes/origin/main", s.head);
  writeFileSync(join(s.d, B), "export const b = 2;\n");
  assert.doesNotMatch(
    begin(s.env, s.d, "since", ["--since", snap(s.d)]).out,
    /fresh review allowance/,
    "no approved HEAD to read",
  );
  landRow(s, s.head);
  assert.match(begin(s.env, s.d, "since", ["--since", snap(s.d)]).out, /fresh review allowance/);
  assert.equal(nextReview(s, "build").status, 0);
});

test("an approved HEAD proves a landing only when every declared companion's recorded HEAD is on its trunk too", () => {
  const l = buildLoop("r1-epoch-companion", [], true);
  const wb = l.wb as string;
  const head = git(l.d, "rev-parse", "HEAD");
  git(l.d, "update-ref", "refs/remotes/origin/main", head);
  writeFileSync(join(l.d, B), "export const b = 2;\n");
  assert.doesNotMatch(
    begin(l.env, l.d, "since", ["--since", snap(l.d)]).out,
    /fresh review allowance/,
    "the companion has not landed",
  );
  git(wb, "update-ref", "refs/remotes/origin/main", git(wb, "rev-parse", "HEAD"));
  assert.match(begin(l.env, l.d, "since", ["--since", snap(l.d)]).out, /fresh review allowance/);
});

// ── Baselines: commits, conflicts and fallbacks ──

test("mergeBaseline takes a trunk commit that descends from a reviewed HEAD on the trunk", () => {
  // The review read an uncommitted edit at HEAD A, which is the trunk's tip;
  // the close commits it and merges trunk T, which descends from A.
  const d = repo("r1-rd1-ancestry");
  writeFileSync(join(d, F), F_SRC);
  git(d, "add", "-A");
  git(d, "commit", "-qm", "fixture");
  const a = git(d, "rev-parse", "HEAD");
  git(d, "update-ref", "refs/remotes/origin/main", a);
  git(d, "checkout", "-qb", "work");
  writeFileSync(join(d, F), fLines({ 2: "export const l2 = 20;" }));
  const prevTree = snap(d);
  git(d, "commit", "-qam", "own change");
  git(d, "checkout", "-q", "main");
  writeFileSync(join(d, F), fLines({ 8: "export const l8 = 80;" }));
  git(d, "commit", "-qam", "trunk change");
  git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(d, "checkout", "-q", "work");
  git(d, "merge", "-q", "--no-edit", "main");
  const b = mergeBaseline(d, prevTree, a, null, git(d, "rev-parse", "HEAD^2"));
  assert.ok(b.tree, JSON.stringify(b));
  const f = fileAt(d, b.tree as string, F);
  assert.match(f, /l2 = 20;/);
  assert.match(f, /l8 = 80;/, "the trunk's hunk is in the baseline, so it never reaches the reviewer");
  // The local merge commit is still refused: it is not on the trunk.
  assert.equal(mergeBaseline(d, prevTree, a, null, git(d, "rev-parse", "HEAD")).tree, null);
});

test("a receipt is not reused when a trunk merge since it was resolved differently from git's own merge", () => {
  const c = landing("r1-rd1-reuse", "conflict");
  // The build resolves the conflict back to the bytes the review approved,
  // dropping the trunk's change: the covered digests match the receipt.
  writeFileSync(join(c.d, F), `${fileAt(c.d, c.prevTree, F)}\n`);
  const b = begin(c.env, c.d, "since", ["--since", c.prevTree]);
  assert.equal(b.rc, 0, b.err);
  assert.doesNotMatch(b.out, /^RECEIPT=reuse$/m, "the resolution was never reviewed");
  const chk = run(c.env, "check", "--owner", c.name, c.d);
  assert.equal(chk.rc, 1, "the close does not accept the old receipt for it");
  assert.match(chk.err, new RegExp(`resolved differently from git's own merge: ${F}`));
  // A merge git made cleanly, nothing changed against it, still reuses.
  const h = landing("r1-rd1-reuse-clean", "none");
  assert.match(begin(h.env, h.d, "since", ["--since", h.prevTree]).out, /^RECEIPT=reuse$/m);
  assert.equal(run(h.env, "check", "--owner", h.name, h.d).rc, 0);
});

test("a landing under a waiver retires an unfinished integration, so the next fix is reviewed on the fresh allowance", () => {
  const l = mergeLoop("r1-rd1-waiver-merge");
  const BUG = `[should-fix] ${C}:1: c is exported twice — witness: import → duplicate export`;
  const r1 = landRound(l, [BUG]);
  assert.match(r1.begin.out, /^REVIEW_BUCKET=merge$/m);
  assert.match(r1.finish.out, /^APPROVED=0$/m);
  spend(l, "merge", { rounds: 3, final: true, closing: 3 });
  // Landed under a waiver: the close's landing row, its commit on origin's trunk.
  git(l.d, "add", "-A");
  git(l.d, "commit", "-qm", "landed under a waiver", "--allow-empty");
  const landed = git(l.d, "rev-parse", "HEAD");
  git(l.d, "update-ref", "refs/remotes/origin/main", landed);
  appendFileSync(
    join(HOME, ".cache/workbench/threads", l.name, "landed"),
    `${l.d}\t${landed}\t${l.d}\tmain\t${landed}\t${Date.now()}\n`,
  );
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  const next = landRound(l, [], { shown: [] });
  assert.match(next.begin.out, /fresh review allowance/, next.begin.out);
  assert.doesNotMatch(next.begin.out, /^REVIEW_BUCKET=merge$/m, "the landed integration is not reopened");
  assert.notEqual(next.rc, 5, next.err);
});

test("a build-bucket follow-up reviews a conflict resolved to the trunk's version", () => {
  // An unapproved build: a trunk merge opens no integration.
  const c = landing("r1-rd1-theirs", "conflict", true, [`[must-fix] ${B}:1: b is wrong — witness: b → 1`]);
  writeFileSync(join(c.d, F), `${fileAt(c.d, c.trunk, F)}\n`);
  git(c.d, "add", F);
  git(c.d, "commit", "-qm", "merge main", "--no-edit");
  writeFileSync(join(c.d, B), "export const b = 2;\n");
  const r = landRound(c, []);
  assert.doesNotMatch(r.begin.out, /^REVIEW_BUCKET=merge$/m);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.prompt, /^\+export const b = 2;$/m, "the fix");
  assert.match(r.prompt, /^-export const l2 = 20;$/m, "the resolution that dropped the build's own line");
  assert.ok(r.items.changeFiles.includes(F), "and its findings are this build's");
});

test("a declared companion file the trunk alone moved is asked again until a round checks it", () => {
  const l = buildLoop("r1-rd1-companion-recheck", [], true);
  const wb = l.wb as string;
  writeFileSync(join(wb, A), "export const a = 7;\n");
  git(wb, "commit", "-qam", "the companion's trunk moves it");
  const r1 = landRound(l, [], { unchecked: ["D2"] });
  assert.equal(r1.rc, 0, r1.err);
  assert.match(r1.finish.out, /^APPROVED=0$/m);
  // No edit since: the re-check is asked again rather than converged, and checked.
  const r2 = landRound(l, []);
  assert.equal(r2.rc, 0, `asked again, not converged: ${r2.err}`);
  assert.match(r2.finish.out, /^APPROVED=1$/m, r2.finish.err);
});

test("a finding at a companion line the trunk's import wrote is noted with its commit, by its absolute path, carried or new", () => {
  const l = buildLoop("r1-rd1-companion-trunk", [], true);
  const wb = l.wb as string;
  // The companion's trunk moves a.ts; the companion branch merges it.
  git(wb, "update-ref", "refs/remotes/origin/main", git(wb, "rev-parse", "HEAD"));
  git(wb, "checkout", "-qb", "work");
  git(wb, "checkout", "-q", "main");
  writeFileSync(join(wb, A), "export const a = 1;\nexport const z = 9;\n");
  git(wb, "commit", "-qam", "companion trunk change");
  git(wb, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(wb, "checkout", "-q", "work");
  git(wb, "merge", "-q", "--no-ff", "--no-edit", "main");
  const abs = join(realpathSync(wb), A);
  const NEW = `[must-fix] ${abs}:2: z is wrong — witness: z → 9`;
  const CARRIED = `[must-fix] ${abs}:2: z is still wrong — witness: z → 9`;
  // An open blocker carried from an earlier round, reported against the companion as it is now.
  const file = join(HOME, ".cache/workbench/threads", l.name, "review.json");
  const st = JSON.parse(readFileSync(file, "utf8"));
  const rec = st.repos[l.d].receipt;
  rec.blocking = [CARRIED];
  rec.approved = false;
  rec.reportedAt = { [fid(CARRIED)]: rec.tree };
  rec.reportedIn = { [fid(CARRIED)]: { [realpathSync(wb)]: snap(wb) } };
  writeFileSync(file, JSON.stringify(st));
  const r = landRound(l, [NEW], { shown: [] });
  assert.equal(r.rc, 0, r.err);
  assert.match(r.begin.out, /^REVIEW_BASELINE_FILE=/m, r.begin.out);
  const noted = r.finish.out.split("\n").filter((x) => x.startsWith("NOTED: "));
  assert.ok(
    noted.some((x) => x.startsWith(`NOTED: ${NEW} — written by `)),
    r.finish.out,
  );
  assert.ok(
    noted.some((x) => x.startsWith(`NOTED: ${CARRIED} — written by `)),
    r.finish.out,
  );
  assert.deepEqual(r.result?.released, [CARRIED]);
});

// ── Baselines: companions ──

/** A companion build whose own change to the companion's a.ts was reviewed, then its trunk moved a.ts too. */
function companionMerge(name: string): { l: Loop; wb: string } {
  const l = buildLoop(name, [], true);
  const wb = l.wb as string;
  git(wb, "update-ref", "refs/remotes/origin/main", git(wb, "rev-parse", "HEAD"));
  git(wb, "checkout", "-qb", "work");
  writeFileSync(join(wb, A), "export const a = 5;\n");
  git(wb, "commit", "-qam", "the build's companion change");
  const own = landRound(l, []);
  assert.match(own.finish.out, /^APPROVED=1$/m, own.finish.err);
  git(wb, "checkout", "-q", "main");
  writeFileSync(join(wb, A), "export const a = 3;\n");
  git(wb, "commit", "-qam", "companion trunk change");
  git(wb, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(wb, "checkout", "-q", "work");
  spawnSync("git", ["-C", wb, "merge", "--no-ff", "--no-edit", "main"], { encoding: "utf8" });
  return { l, wb };
}

test("a companion's merge resolved differently from git's own merge is not reused or accepted at close", () => {
  const { l, wb } = companionMerge("r1-rd2-companion-reuse");
  // Resolved back to the bytes the review approved: every covered digest matches.
  writeFileSync(join(wb, A), "export const a = 5;\n");
  git(wb, "add", A);
  git(wb, "commit", "-qm", "merge main", "--no-edit");
  const b = begin(l.env, l.d, "since", ["--since", JSON.parse(stateBytes(l.name)).repos[l.d].receipt.tree]);
  assert.doesNotMatch(b.out, /^RECEIPT=reuse$/m, "the companion's resolution was never reviewed");
  const chk = run(l.env, "check", "--owner", l.name, l.d);
  assert.equal(chk.rc, 1);
  assert.match(chk.err, new RegExp(`resolved differently from git's own merge: ${realpathSync(wb)}::${A}`));
});

test("a companion conflict resolved to the trunk's side stays in the build's change", () => {
  const { l, wb } = companionMerge("r1-rd2-companion-theirs");
  writeFileSync(join(wb, A), "export const a = 3;\n");
  git(wb, "add", A);
  git(wb, "commit", "-qm", "merge main", "--no-edit");
  const r = landRound(l, []);
  assert.equal(r.rc, 0, r.err);
  assert.ok(
    r.items.changeFiles.includes(`${realpathSync(wb)}::${A}`),
    `the resolution is the build's: ${r.items.changeFiles}`,
  );
});

test("a noted finding is kept once across rounds, with the commit that wrote its line", () => {
  const d = repo("r1-rd2-noted-once");
  const env = owner("r1-rd2-noted-once");
  const base = git(d, "rev-parse", "HEAD");
  git(d, "update-ref", "refs/remotes/origin/main", base);
  writeFileSync(join(d, A), "export const a = 2;\n");
  const PLAIN = `[must-fix] ${F}:8: l8 is wrong — witness: 8 → 80`;
  const WITH = `${PLAIN} — written by abc123def456 "trunk change" on the trunk`;
  begin(env, d, "range", ["--base", base]);
  const f1 = run(
    env,
    "finish",
    "--repo",
    d,
    "--rc",
    "0",
    "--result",
    shownResult("noted-once-1", [], [], null, { noted: [WITH] }),
  );
  assert.equal(f1.out.split("\n").filter((x) => x.startsWith("NOTED: ")).length, 1);
  writeFileSync(join(d, A), "export const a = 3;\n");
  begin(env, d, "since", ["--since", JSON.parse(stateBytes("r1-rd2-noted-once")).repos[d].receipt.tree]);
  const f2 = run(
    env,
    "finish",
    "--repo",
    d,
    "--rc",
    "0",
    "--result",
    shownResult("noted-once-2", [], [], null, { noted: [PLAIN] }),
  );
  assert.deepEqual(
    f2.out.split("\n").filter((x) => x.startsWith("NOTED: ")),
    [`NOTED: ${WITH}`],
    "the same finding without its commit is not a second note",
  );
});

// ── Baselines: resolutions held until checked ──

test("a companion-only conflict resolution is put to the reviewer and held until its item is checked, and a converged round never approves it", () => {
  const { l, wb } = companionMerge("r1-rd3-companion-only");
  writeFileSync(join(wb, A), "export const a = 5;\n");
  git(wb, "add", A);
  git(wb, "commit", "-qm", "merge main", "--no-edit");
  // Converged without a review: nothing approves the unread resolution.
  const last = JSON.parse(stateBytes(l.name)).repos[l.d].receipt.tree;
  assert.equal(begin(l.env, l.d, "since", ["--since", last]).rc, 0);
  const conv = run(l.env, "finish", "--repo", l.d, "--rc", "4");
  assert.match(conv.out, /^APPROVED=0$/m, "a converged round does not approve an unread resolution");
  assert.match(conv.err, /resolved differently from git's own merge/);
  // The reviewer is asked about it, and an unchecked item holds the receipt.
  const key = `${realpathSync(wb)}::${A}`;
  const r1 = landRound(l, [], { unchecked: ["D2"] });
  assert.equal(r1.rc, 0, `the reviewer is asked: ${r1.err}`);
  assert.ok(r1.items.changedCoverage.includes(key), JSON.stringify(r1.items.changedCoverage));
  assert.match(r1.finish.out, /^APPROVED=0$/m);
  assert.match(r1.finish.err, new RegExp(`not reviewed: ${key}`), "held, though its bytes match the review");
  // Another loop: the same resolution, its item checked, approves.
  const other = companionMerge("r1-rd3-companion-only-checked");
  writeFileSync(join(other.wb, A), "export const a = 5;\n");
  git(other.wb, "add", A);
  git(other.wb, "commit", "-qm", "merge main", "--no-edit");
  const ok = landRound(other.l, []);
  assert.equal(ok.rc, 0, ok.err);
  assert.match(ok.finish.out, /^APPROVED=1$/m, ok.finish.err);
});

test("one note per finding even when two trunk commits are named for it", () => {
  const d = repo("r1-rd3-noted-two");
  const env = owner("r1-rd3-noted-two");
  const base = git(d, "rev-parse", "HEAD");
  git(d, "update-ref", "refs/remotes/origin/main", base);
  writeFileSync(join(d, A), "export const a = 2;\n");
  const PLAIN = `[must-fix] ${F}:8: l8 is wrong — witness: 8 → 80`;
  const ONE = `${PLAIN} — written by aaaaaaaaaaaa "first" on the trunk`;
  const TWO = `${PLAIN} — written by bbbbbbbbbbbb "restored" on the trunk`;
  begin(env, d, "range", ["--base", base]);
  run(env, "finish", "--repo", d, "--rc", "0", "--result", shownResult("noted-two-1", [], [], null, { noted: [ONE] }));
  writeFileSync(join(d, A), "export const a = 3;\n");
  begin(env, d, "since", ["--since", JSON.parse(stateBytes("r1-rd3-noted-two")).repos[d].receipt.tree]);
  const f2 = run(
    env,
    "finish",
    "--repo",
    d,
    "--rc",
    "0",
    "--result",
    shownResult("noted-two-2", [], [], null, { noted: [TWO] }),
  );
  assert.deepEqual(
    f2.out.split("\n").filter((x) => x.startsWith("NOTED: ")),
    [`NOTED: ${ONE}`],
    "the finding was routed once, by its first note",
  );
});

// ── Baselines: notes and re-checks ──

test("one note per finding even when a commit subject itself reads like an attribution", () => {
  const d = repo("r1-final-noted-subject");
  const env = owner("r1-final-noted-subject");
  const base = git(d, "rev-parse", "HEAD");
  git(d, "update-ref", "refs/remotes/origin/main", base);
  writeFileSync(join(d, A), "export const a = 2;\n");
  const PLAIN = `[must-fix] ${F}:8: l8 is wrong — witness: 8 → 80`;
  const ONE = `${PLAIN} — written by aaaaaaaaaaaa "Clarify the note — written by the importer" on the trunk`;
  const TWO = `${PLAIN} — written by bbbbbbbbbbbb "restored" on the trunk`;
  begin(env, d, "range", ["--base", base]);
  run(
    env,
    "finish",
    "--repo",
    d,
    "--rc",
    "0",
    "--result",
    shownResult("noted-subject-1", [], [], null, { noted: [ONE] }),
  );
  writeFileSync(join(d, A), "export const a = 3;\n");
  begin(env, d, "since", ["--since", JSON.parse(stateBytes("r1-final-noted-subject")).repos[d].receipt.tree]);
  const f2 = run(
    env,
    "finish",
    "--repo",
    d,
    "--rc",
    "0",
    "--result",
    shownResult("noted-subject-2", [], [], null, { noted: [TWO, PLAIN] }),
  );
  assert.deepEqual(
    f2.out.split("\n").filter((x) => x.startsWith("NOTED: ")),
    [`NOTED: ${ONE}`],
  );
});

test("a companion resolution outside the primary declaration is the companion's own receipt's to review, not the primary's", () => {
  const l = buildLoop("r1-final-undeclared", [], true);
  const wb = l.wb as string;
  git(wb, "update-ref", "refs/remotes/origin/main", git(wb, "rev-parse", "HEAD"));
  git(wb, "checkout", "-qb", "work");
  writeFileSync(join(wb, B), "export const b = 5;\n");
  git(wb, "commit", "-qam", "the companion's own change, outside the primary declaration");
  git(wb, "checkout", "-q", "main");
  writeFileSync(join(wb, B), "export const b = 3;\n");
  git(wb, "commit", "-qam", "companion trunk change");
  git(wb, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(wb, "checkout", "-q", "work");
  spawnSync("git", ["-C", wb, "merge", "--no-ff", "--no-edit", "main"], { encoding: "utf8" });
  writeFileSync(join(wb, B), "export const b = 5;\n");
  git(wb, "add", B);
  git(wb, "commit", "-qm", "merge main", "--no-edit");
  const b = begin(l.env, l.d, "since", ["--since", JSON.parse(stateBytes(l.name)).repos[l.d].receipt.tree]);
  assert.match(
    b.out,
    /^RECEIPT=reuse$/m,
    "nothing the primary declares moved, and its review can ask about nothing else",
  );
  assert.equal(run(l.env, "check", "--owner", l.name, l.d).rc, 0, "the close agrees with the review");
});

test("an unchecked companion file stops holding the receipt once it leaves the change", () => {
  const l = buildLoop("r1-final-left", [], true);
  const wb = l.wb as string;
  writeFileSync(join(wb, A), "export const a = 7;\n");
  git(wb, "commit", "-qam", "the companion moves it");
  const r1 = landRound(l, [], { unchecked: ["D2"] });
  assert.match(r1.finish.out, /^APPROVED=0$/m);
  // The declaration drops it and the file is gone.
  writeFileSync(
    join(l.d, REPORT),
    `<!-- review-coverage:v1 -->\n${JSON.stringify({ base: "HEAD", scope: ".agents/skills/demo", entryPoints: [], dependencies: [{ id: "D1", path: DEP, why: "the branch calls it" }], claims: [] })}\n<!-- /review-coverage -->\n`,
  );
  git(wb, "rm", "-q", A);
  git(wb, "commit", "-qm", "gone");
  const r2 = landRound(l, []);
  assert.equal(r2.rc, 0, r2.err);
  assert.match(r2.finish.out, /^APPROVED=1$/m, r2.finish.err);
});

// ── A finding in the build's other worktree ──
// A must-fix must not be noted as another session's because the file is in the
// build's other repo. Such a finding is an open one of the
// review that found it: only a verdict or a proof closes it.
const TOOLS = "src/tools.ts";
const tool = (v: number): string => `export const tool = ${v};\n`;
/** The thread <name>'s ledger, one row per worktree: worktree, shared checkout, branch. */
function ledger(name: string, rows: [wt: string, shared?: string][]): string {
  const dir = join(HOME, ".cache/workbench/threads", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "worktrees"), rows.map(([wt, shared]) => `${wt}\t${shared ?? wt}\twork\n`).join(""));
  return dir;
}
/** A repo on a branch of its trunk, <files> on the trunk, then <own> uncommitted. */
function branched(name: string, files: Record<string, string>, own: Record<string, string>): string {
  const d = realpathSync(repo(name));
  writeAll(d, files);
  git(d, "add", "-A");
  git(d, "commit", "-qm", "fixture");
  git(d, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(d, "checkout", "-qb", "work");
  writeAll(d, own);
  return d;
}
interface Pair {
  l: Loop;
  /** The build's other worktree, tools.ts changed in it. */
  b: string;
  key: string;
}
/** A build over two repos in one ledger, its first review of A done, leaving <first> open. */
function pair(name: string, first: (key: string) => string[] = () => []): Pair {
  const b = branched(`${name}-other`, { [TOOLS]: tool(1) }, { [TOOLS]: tool(2) });
  const key = `${b}::${TOOLS}`;
  ledger(name, [[join(realpathSync(TMP), name)], [b]]);
  return { l: buildLoop(name, first(key)), b, key };
}
const bugAt = (at: string, line = 1): string =>
  `[must-fix] ${at}:${line}: the call is made twice — witness: a retry → 2`;
const entryOf = (l: Loop) => JSON.parse(stateBytes(l.name)).repos[l.d];
const checkBoth = (p: Pair): R => run(p.l.env, "check", "--owner", p.l.name, p.l.d, p.b);
/** Runs the close's checks for the build's thread, as a proof after the closing rounds needs. */
const closeChecked = (p: Pair): void => {
  const v = verifyAs(p.l.name, p.l.d);
  assert.equal(v.status, 0, `${v.stdout}${v.stderr}`);
};
const has3 = (p: Pair, bug: string, file = TOOLS): string => `${fid(bug)}=grep -q 'tool = 3' ${join(p.b, file)}`;

test("the build's other repos are the other worktrees in its thread's ledger, each with its change", () => {
  const name = "other-ledger";
  const here = branched(name, {}, { [C]: "export const c = 1;\n" });
  const there = branched(`${name}-there`, { [TOOLS]: tool(1) }, { [TOOLS]: tool(2), "new.ts": "export {};\n" });
  const saved = { ...process.env };
  const read = (id = name): ReturnType<typeof otherRepos> => {
    Object.assign(process.env, { HOME, CODE_REVIEW_LOOP_ID: id, WORKBENCH_THREAD_ID: id });
    try {
      return otherRepos(here);
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  };
  const none = { repos: [], unread: [] };
  const only = (r: ReturnType<typeof otherRepos>) => ({ repos: r.repos, unread: r.unread });
  assert.deepEqual(only(read()), none, "no ledger is one repo");
  const dir = ledger(name, [[here, "/code/site.example"]]);
  assert.deepEqual(only(read()), none, "one row is one repo");
  assert.ok(read().names.includes("site.example"), "its own names hold the shared checkout's");
  ledger(name, [[here], [there, "/code/tools.example"], [join(TMP, "other-gone")]]);
  const two = read();
  assert.deepEqual(two.unread, [], "a worktree that is gone is not one of them");
  assert.deepEqual(two.repos, [
    {
      root: there,
      names: [realpathSync(TMP).split("/").pop(), `${name}-there`, "tools.example"],
      files: ["new.ts", TOOLS],
    },
  ]);
  // One whose git fails, and one with a remote and no trunk to measure from.
  const broken = join(TMP, "other-broken");
  mkdirSync(broken, { recursive: true });
  const untracked = repo("other-no-trunk");
  git(untracked, "remote", "add", "origin", "/nowhere");
  ledger(name, [[here], [broken], [untracked], [there]]);
  const bad = read();
  assert.equal(bad.repos.length, 1, "the readable one is still read");
  assert.equal(bad.unread.length, 2, bad.unread.join(" | "));
  assert.match(bad.unread[0] ?? "", /the change in .*other-broken could not be read \(git diff/);
  assert.match(bad.unread[1] ?? "", /the change in .*other-no-trunk could not be read \(no trunk ref/);
  // A folder where the ledger should be.
  rmSync(join(dir, "worktrees"));
  mkdirSync(join(dir, "worktrees"));
  const unread = read();
  assert.deepEqual(unread.repos, []);
  assert.match(unread.unread.join(), /the worktree ledger .*other-ledger\/worktrees could not be read \(EISDIR/);
  // A handed-off row: the note names the successor, whose ledger holds the rows.
  const successor = "ffffffff-1111-2222-3333-131813181400";
  const note = newNote({
    project: "projects/ai/p",
    row: "R2",
    worktree: here,
    branch: "work",
    owner: successor,
    now: "t",
  });
  note.auditOwner = name;
  note.lineage = [name];
  writeNote(here, note);
  ledger(successor, [[here], [there]]);
  assert.deepEqual(
    read().repos.map((r) => r.root),
    [there],
  );
});

test("a finding in the other repo holds the review that found it, and the close, though that repo's own receipt is approved", () => {
  const p = pair("other-a");
  writeFileSync(join(p.l.d, C), "export const c = 3;\n");
  const r = loopRound(p.l, [bugAt(`other-a-other/${TOOLS}`), `[must-fix] ${B}:9: an old corner — witness: x → y`]);
  const BUG = bugAt(p.key);
  assert.deepEqual(r.result?.findings, [BUG], r.err);
  assert.deepEqual(r.result?.noted, [`[must-fix] ${B}:9: an old corner — witness: x → y`]);
  assert.match(r.finish.out, /^APPROVED=0$/m);
  assert.doesNotMatch(r.finish.out, /NOTED: .*tools/);
  assert.equal(approve(p.l.env, p.b).out, "APPROVED=1");
  const c = checkBoth(p);
  assert.equal(c.rc, 1);
  assert.match(c.err, new RegExp(`review: ${p.l.d}: 1 must-fix/should-fix finding`));
  // Cited by its own path alone, it is the same finding.
  const again = loopRound(p.l, [bugAt(TOOLS)], { open: [BUG], evidence: { [BUG]: "none yet" } });
  assert.deepEqual(again.result?.findings, [BUG], again.err);
  assert.equal(entryOf(p.l).receipt.blocking.length, 1, "re-raised in the short form, it is kept once");
});

test("with nothing changed here, a round given the evidence judges it fixed, disproved or open", () => {
  const p = pair("other-b", (key) => [bugAt(key), bugAt(key, 2)]);
  const [one, two] = [bugAt(p.key), bugAt(p.key, 2)];
  writeFileSync(join(p.b, TOOLS), tool(3));
  const stuck = loopRound(p.l, []);
  assert.equal(stuck.rc, 4, stuck.err);
  assert.match(stuck.err, new RegExp(`in another worktree of this build \\(${p.b}\\): ${fid(one)}`));
  assert.match(stuck.finish.out, /^APPROVED=0$/m);
  const evidence = { [one]: "spent once now", [two]: "line 2 is a comment" };
  const open = loopRound(p.l, [], { open: [one], disproved: [two], evidence });
  assert.equal(open.rc, 0, open.err);
  assert.match(open.finish.out, /^APPROVED=0$/m);
  assert.match(open.finish.out, new RegExp(`^DISPROVED: ${fid(two)} `, "m"));
  assert.deepEqual(entryOf(p.l).receipt.blocking, [one]);
  const fixed = loopRound(p.l, [], { evidence });
  assert.match(fixed.finish.out, /^APPROVED=1$/m, fixed.finish.err);
  assert.equal(run(p.l.env, "check", "--owner", p.l.name, p.l.d).rc, 0);
});

test("with the closing rounds spent, prove closes it with a test that fails on that repo's reviewed code", () => {
  const p = pair("other-c", (key) => [bugAt(key)]);
  const BUG = bugAt(p.key);
  spend(p.l, "build", { rounds: 3, final: true, closing: 3 });
  const unmoved = proveIn(p.l, has3(p, BUG));
  assert.match(unmoved.err, /no code changed since the last review/, unmoved.out);
  writeFileSync(join(p.b, TOOLS), tool(3));
  closeChecked(p);
  const weak = proveIn(p.l, `${fid(BUG)}=true`);
  assert.equal(weak.rc, 1);
  assert.match(weak.err, /does not fail on the reviewed code/);
  assert.equal(readFileSync(join(p.b, TOOLS), "utf8"), tool(3), "the fix is back after a refusal");
  // A proof stopped with the reviewed code swapped in is undone by the next.
  proveIn(p.l, `${fid(BUG)}=if grep -q 'tool = 2' ${join(p.b, TOOLS)}; then kill -9 $PPID; fi`);
  assert.equal(readFileSync(join(p.b, TOOLS), "utf8"), tool(2), "the interrupted proof left the reviewed code in");
  assert.equal(approve(p.l.env, p.b).out, "APPROVED=1");
  const theirs = JSON.stringify(JSON.parse(stateBytes(p.l.name)).repos[p.b]);
  const ok = proveIn(p.l, has3(p, BUG));
  approves(ok, p.key);
  assert.match(ok.err, /restored the fixed code an interrupted proof had left out/);
  assert.equal(readFileSync(join(p.b, TOOLS), "utf8"), tool(3), "the fix is back");
  assert.equal(backupIn(p.b), "", "no backup ref is left");
  assert.equal(JSON.stringify(JSON.parse(stateBytes(p.l.name)).repos[p.b]), theirs, "that repo's receipt is untouched");
  const c = checkBoth(p);
  assert.match(c.out, new RegExp(`review: ${p.l.d}: receipt from`));
  assert.match(
    c.err,
    new RegExp(`review: ${p.b}: changed since the review: ${TOOLS}`),
    "its own review still owes the fix",
  );
});

test("a fix in two files of the other repo, and one in a test file the finding names, are proved there", () => {
  const HELP = "src/help.ts";
  const two = pair("other-d");
  writeFileSync(join(two.b, HELP), tool(2));
  writeFileSync(join(two.l.d, C), "export const c = 3;\n");
  // The path fits a changed file here and one there; each candidate is accepted.
  const BUG = bugAt(two.key);
  const r = loopRound(two.l, [bugAt(TOOLS)]);
  assert.deepEqual(r.result?.findings, [BUG], r.err);
  spend(two.l, "build", { rounds: 3, final: true, closing: 3 });
  writeFileSync(join(two.b, TOOLS), tool(3));
  writeFileSync(join(two.b, HELP), tool(3));
  closeChecked(two);
  approves(proveIn(two.l, has3(two, BUG)), `${two.b}::${HELP}`, two.key);
  assert.equal(readFileSync(join(two.b, HELP), "utf8"), tool(3));

  const t = pair("other-d-test", (key) => [bugAt(key.replace(TOOLS, X))]);
  const named = bugAt(`${t.b}::${X}`);
  spend(t.l, "build", { final: true });
  writeAll(t.b, { [X]: tool(3) });
  approves(proveIn(t.l, has3(t, named, X)), `${t.b}::${X}`);
});

test("a path that fits a changed file here and one there is closed by a fix in either, and keeps a record in the round", () => {
  const REC = "projects/p/specs/001-x/evidence/README.md";
  const p = pair("other-d2");
  writeAll(p.b, { "README.md": "# two\n" });
  writeAll(p.l.d, { [REC]: "# two\n", [C]: "export const c = 3;\n" });
  const r = loopRound(p.l, ["[must-fix] README.md:1: says two — witness: read → two"]);
  const BUG = `[must-fix] README.md:1: says two — witness: read → two — the path fits several changed files: caused by ${p.b}::README.md:1, caused by ${REC}:1`;
  assert.deepEqual(r.result?.findings, [BUG], r.err);
  // A changed record is reviewed again only while an open finding names it.
  writeAll(p.l.d, { [REC]: "# still two\n" });
  const next = loopRound(p.l, [], { open: [BUG] });
  assert.equal(next.rc, 0, next.err);
  assert.doesNotMatch(next.err, /not re-reviewed/);
  spend(p.l, "build", { final: true });
  for (const [dir, file, label] of [
    [p.b, "README.md", `${p.b}::README.md`],
    [p.l.d, REC, REC],
  ] as const) {
    const was = readFileSync(join(dir, file), "utf8");
    const state = stateBytes(p.l.name);
    writeFileSync(join(dir, file), "# three\n");
    approves(proveIn(p.l, `${fid(BUG)}=grep -q three ${join(dir, file)}`), label);
    writeFileSync(join(dir, file), was);
    writeFileSync(join(HOME, ".cache/workbench/threads", p.l.name, "review.json"), state);
  }
});

test("a repo whose own change is records only still refuses while the other repo's file is in its change", () => {
  const name = "other-e";
  const d = branched(name, {}, { "knowledge/x.md": "a fact\n" });
  const b = branched(`${name}-other`, { [TOOLS]: tool(1) }, { [TOOLS]: tool(2) });
  ledger(name, [[d], [b]]);
  const env = owner(name);
  const BUG = bugAt(`${b}::${TOOLS}`);
  assert.equal(approve(env, d, [BUG]).out, "APPROVED=0");
  const held = run(env, "check", "--owner", name, d);
  assert.equal(held.rc, 1, held.out);
  assert.match(held.err, new RegExp(`review: ${d}: an open finding is in another worktree of this build: ${fid(BUG)}`));
  writeFileSync(join(b, TOOLS), tool(1));
  assert.equal(
    run(env, "check", "--owner", name, d, b).rc,
    0,
    "put back to the trunk's version, nothing is left to hold",
  );
  // A worktree whose change cannot be read may still hold the file.
  writeFileSync(join(b, TOOLS), tool(2));
  git(b, "remote", "add", "origin", "/nowhere");
  git(b, "update-ref", "-d", "refs/remotes/origin/main");
  assert.equal(run(env, "check", "--owner", name, d).rc, 1);
});

test("one kept open because the other repo could not be read holds a records-only repo and a later full review", () => {
  const name = "other-e2";
  const d = branched(name, {}, { "knowledge/x.md": "a fact\n" });
  const env = owner(name);
  const BUG = `${bugAt(TOOLS)} — kept open: the change in /w/b could not be read (git diff: fatal: not a repo)`;
  assert.equal(approve(env, d, [BUG]).out, "APPROVED=0");
  const held = run(env, "check", "--owner", name, d);
  assert.equal(held.rc, 1, held.out);
  assert.match(held.err, new RegExp(`${fid(BUG)}`));
  // One that names the file in full is no more settled by that repo's change as it is now.
  const b = branched(`${name}-other`, { [TOOLS]: tool(1) }, {});
  const full = BUG.replace(TOOLS, `${b}::${TOOLS}`);
  assert.equal(approve(owner(`${name}-full`), d, [full]).out, "APPROVED=0");
  const c = run(owner(`${name}-full`), "check", "--owner", `${name}-full`, d);
  assert.equal(c.rc, 1, c.out);
  assert.match(c.err, new RegExp(fid(full)));
  assert.equal(approve(env, d).out, "APPROVED=0", "a clean full review did not read that repo");
  assert.deepEqual(JSON.parse(stateBytes(name)).repos[d].receipt.blocking, [BUG]);
});

test("a finding whose change landed under a waiver does not hold the next one", () => {
  const name = "other-e3";
  const d = branched(name, {}, { "knowledge/x.md": "a fact\n" });
  const b = branched(`${name}-other`, { [TOOLS]: tool(1) }, { [TOOLS]: tool(2) });
  const dir = ledger(name, [[d], [b]]);
  const env = owner(name);
  assert.equal(approve(env, d, [bugAt(`${b}::${TOOLS}`)]).out, "APPROVED=0");
  const before = git(d, "rev-parse", "HEAD");
  git(d, "add", "-A");
  git(d, "commit", "-qm", "landed");
  const landed = git(d, "rev-parse", "HEAD");
  git(d, "update-ref", "refs/remotes/origin/main", landed);
  writeFileSync(join(d, "knowledge/x.md"), "another fact\n");
  assert.equal(run(env, "check", "--owner", name, d).rc, 1, "until a landing is proved it stands");
  writeFileSync(join(dir, "landed"), `${d}\t${landed}\t${d}\tmain\t${before}\t${Date.now() + 1000}\n`);
  const c = run(env, "check", "--owner", name, d);
  assert.equal(c.rc, 0, c.err);
});

test("a closing round's new finding in the other repo is LATE", () => {
  const p = pair("other-f");
  writeFileSync(join(p.l.d, C), "export const c = 3;\n");
  const r = loopRound(p.l, [bugAt(TOOLS)], { before: () => spend(p.l, "build", { rounds: 3, final: true }) });
  assert.match(r.err, /closing round 1 of at most 3/);
  assert.deepEqual(r.result?.late, [bugAt(p.key)]);
  assert.match(r.finish.out, /^APPROVED=1$/m);
});

test("a closing round holds a regression a repair in the other repo caused there", () => {
  const OLD_FILE = "src/old.ts";
  const p = pair("other-f2", (key) => [bugAt(key)]);
  const BUG = bugAt(p.key);
  writeAll(p.b, { [OLD_FILE]: tool(2) });
  // A round that leaves it open reads the repo with old.ts in its change.
  loopRound(p.l, [], { open: [BUG], evidence: { [BUG]: "not yet" } });
  spend(p.l, "build", { rounds: 3, final: true });
  writeFileSync(join(p.b, TOOLS), tool(3));
  const broke = (at: string): string => `[must-fix] ${at}:1: REGRESSION: the count is lost — witness: 1 → 0`;
  const r = loopRound(p.l, [broke(TOOLS), broke(OLD_FILE)], { evidence: { [BUG]: "spent once now" } });
  assert.match(r.err, /closing round 1 of at most 3/);
  assert.deepEqual(r.result?.findings, [broke(p.key)], r.err);
  assert.deepEqual(r.result?.late, [broke(`${p.b}::${OLD_FILE}`)], "a file no repair moved there is not the round's");
  assert.match(r.finish.out, /^APPROVED=0$/m);
});

test("a repair that puts the other repo's file back to the trunk's bytes is the closing round's too", () => {
  const p = pair("other-f3", (key) => [bugAt(key)]);
  const BUG = bugAt(p.key);
  spend(p.l, "build", { rounds: 3, final: true });
  // The trunk's own work, merged there meanwhile, is not a repair.
  git(p.b, "stash", "-q");
  git(p.b, "checkout", "-q", "main");
  writeAll(p.b, { "src/landed.ts": tool(1) });
  git(p.b, "add", "-A");
  git(p.b, "commit", "-qm", "upstream");
  git(p.b, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(p.b, "checkout", "-q", "work");
  git(p.b, "merge", "-q", "--no-edit", "main");
  git(p.b, "stash", "drop", "-q");
  const broke = (cause: string): string =>
    `[must-fix] src/caller.ts:5: REGRESSION: the count is lost — witness: 1 → 0, caused by ${cause}`;
  const r = loopRound(p.l, [broke(`${TOOLS}:1`), broke("src/landed.ts:1")], { evidence: { [BUG]: "taken out" } });
  assert.deepEqual(r.result?.findings, [broke(`${p.key}:1`)], r.err);
  assert.deepEqual(r.result?.noted, [broke("src/landed.ts:1")]);
  assert.match(r.finish.out, /^APPROVED=0$/m);
});

test("when the repairs in the other repo cannot be read, a regression that fits no changed file stays open", () => {
  for (const when of ["now", "then"]) {
    const p = pair(`other-f5-${when}`, (key) => [bugAt(key)]);
    const BUG = bugAt(p.key);
    const locked = join(p.b, "locked.txt");
    const lock = (): void => {
      writeFileSync(locked, "unreadable\n");
      chmodSync(locked, 0o000);
    };
    try {
      if (when === "then") {
        lock();
        loopRound(p.l, [], { open: [BUG], evidence: { [BUG]: "not yet" } });
        chmodSync(locked, 0o644);
      } else lock();
      spend(p.l, "build", { rounds: 3, final: true });
      writeFileSync(join(p.b, TOOLS), tool(1));
      // In a caller nobody edited, and in one this build changed before this round.
      const broke = ["src/caller.ts:5", `${C}:1`].map(
        (at) => `[must-fix] ${at}: REGRESSION: the count is lost — witness: 1 → 0, caused by src/tools.ts:1`,
      );
      const r = loopRound(p.l, broke, { evidence: { [BUG]: "taken out" } });
      assert.equal(r.result?.findings.length, 2, r.err);
      for (const f of r.result?.findings ?? [])
        assert.match(f, /— kept open: what changed in .* since the last review could not be read/);
      assert.match(r.finish.out, /^APPROVED=0$/m);
    } finally {
      chmodSync(locked, 0o644);
    }
  }
});

test("a repair in any of the build's worktrees is the closing round's, one no open finding names included", () => {
  const HERE = `[must-fix] ${C}:1: c is wrong — witness: x → y`;
  const p = pair("other-f4", () => [HERE]);
  const third = branched(
    "other-f4-third",
    { "src/help.ts": tool(1) },
    { "src/help.ts": tool(2), "src/still.ts": tool(2) },
  );
  ledger("other-f4", [[p.l.d], [p.b], [third]]);
  loopRound(p.l, [], { open: [HERE], evidence: { [HERE]: "not yet" } });
  spend(p.l, "build", { rounds: 3, final: true });
  writeFileSync(join(p.l.d, C), "export const c = 3;\n");
  writeFileSync(join(third, "src/help.ts"), tool(3));
  const broke = (at: string): string => `[must-fix] ${at}:1: REGRESSION: the count is lost — witness: 1 → 0`;
  const r = loopRound(p.l, [broke("src/help.ts"), broke("src/still.ts")]);
  assert.deepEqual(r.result?.findings, [broke(`${third}::src/help.ts`)], r.err);
  assert.deepEqual(r.result?.late, [broke(`${third}::src/still.ts`)]);
  // Held only for what a finding names: the proof puts nothing back in the repo no finding names.
  const tools = readFileSync(join(p.b, TOOLS), "utf8");
  writeFileSync(join(third, "src/help.ts"), tool(4));
  writeFileSync(join(p.b, TOOLS), tool(9));
  spend(p.l, "build", { closing: 3 });
  closeChecked(p);
  const NEW = broke(`${third}::src/help.ts`);
  const ok = proveIn(
    p.l,
    `${fid(NEW)}=grep -q 'tool = 4' ${join(third, "src/help.ts")} && grep -q 'tool = 9' ${join(p.b, TOOLS)}`,
  );
  approves(ok, `${third}::src/help.ts`);
  assert.notEqual(readFileSync(join(p.b, TOOLS), "utf8"), tools);
});

test("a piece holding one blocks its set, and the pieces' first reading of the other repo is what prove puts back", () => {
  const name = "other-g";
  const HELP = "src/help.ts";
  const b = branched(`${name}-other`, { [TOOLS]: tool(1) }, { [TOOLS]: tool(2), [HELP]: tool(2) });
  const d = branched(name, {}, { [A]: "export const a = 2;\n", [B]: "export const b = 2;\n" });
  ledger(name, [[d], [b]]);
  const env = owner(name);
  const p: Pair = { l: { name, d, env, wb: null }, b, key: `${b}::${TOOLS}` };
  const [one, two] = [bugAt(p.key), bugAt(`${b}::${HELP}`)];
  const first = piece(env, d, [A], [one]);
  assert.match(first.out, /^SLICE_BLOCKED=1$/m);
  const T1 = entryOf(p.l).receipt.otherTrees[b].tree;
  writeFileSync(join(b, TOOLS), tool(3));
  const second = piece(env, d, [B], [two]);
  assert.match(second.out, /^APPROVED=0$/m);
  const set = entryOf(p.l).receipt;
  assert.equal(set.pieces, 2);
  assert.deepEqual([...set.blocking].sort(), [one, two].sort());
  assert.equal(
    set.otherTrees[b].tree,
    T1,
    "the first piece's reading, so the fix between the two is in the compared change",
  );
  writeFileSync(join(b, HELP), tool(3));
  spend(p.l, "build", { rounds: 3, final: true, closing: 3 });
  closeChecked(p);
  approves(proveIn(p.l, has3(p, one), has3(p, two, HELP)), `${b}::${HELP}`, p.key);
});

test("a bug that enters the other repo between two pieces is not proved early; the next follow-up records it", () => {
  const name = "other-g2";
  const HELP = "src/help.ts";
  const b = branched(`${name}-other`, { [TOOLS]: tool(1), [HELP]: tool(3) }, { [TOOLS]: tool(2) });
  const d = branched(name, {}, { [A]: "export const a = 2;\n", [B]: "export const b = 2;\n" });
  ledger(name, [[d], [b]]);
  const p: Pair = {
    l: {
      name,
      d,
      env: {
        ...owner(name),
        POLICY_CHAIN_AUTHOR_VENDORS: "claude",
        CODE_REVIEW_SNAP_STATE_DIR: join(TMP, `snaps-${name}`),
      },
      wb: null,
    },
    b,
    key: `${b}::${TOOLS}`,
  };
  const [one, two] = [bugAt(p.key), bugAt(`${b}::${HELP}`)];
  piece(p.l.env, d, [A], [one]);
  // The second bug is written after the first piece read the repo.
  writeFileSync(join(b, HELP), tool(2));
  piece(p.l.env, d, [B], [two]);
  writeFileSync(join(b, TOOLS), tool(3));
  writeFileSync(join(b, HELP), `${tool(3)}// fixed\n`);
  spend(p.l, "build", { rounds: 3, final: true, closing: 3 });
  closeChecked(p);
  const both = [has3(p, one), has3(p, two, HELP)];
  const early = proveIn(p.l, ...both);
  assert.equal(early.rc, 1);
  assert.match(early.err, new RegExp(`${fid(two)}: its test does not fail on the reviewed code`));
  // A follow-up that leaves both open reads the repo as it is then.
  writeFileSync(join(b, TOOLS), tool(2));
  writeFileSync(join(b, HELP), tool(2));
  spend(p.l, "build", { closing: 0 });
  const next = loopRound(p.l, [], { open: [one, two], evidence: { [one]: "still at it" } });
  assert.equal(next.rc, 0, next.err);
  writeFileSync(join(b, TOOLS), tool(3));
  writeFileSync(join(b, HELP), `${tool(3)}// fixed\n`);
  spend(p.l, "build", { closing: 3 });
  closeChecked(p);
  approves(proveIn(p.l, ...both), `${b}::${HELP}`, p.key);
});

test("a repo that cannot be snapshotted keeps the finding open and says prove cannot be used for it", () => {
  const p = pair("other-h");
  writeFileSync(join(p.l.d, C), "export const c = 3;\n");
  const locked = join(p.b, "locked.txt");
  writeFileSync(locked, "unreadable\n");
  chmodSync(locked, 0o000);
  const BUG = bugAt(p.key);
  try {
    const r = loopRound(p.l, [BUG]);
    assert.match(r.finish.out, /^APPROVED=0$/m);
    assert.match(r.finish.err, new RegExp(`${p.b} could not be snapshotted, so prove cannot be used`));
    assert.deepEqual(entryOf(p.l).receipt.blocking, [BUG]);
  } finally {
    chmodSync(locked, 0o644);
  }
  const judged = loopRound(p.l, [], { evidence: { [BUG]: "spent once now" } });
  assert.match(judged.finish.out, /^APPROVED=1$/m, "an evidence round still closes it");
});

test("a clean full review keeps it for the next evidence round, and a landing ends it", () => {
  const p = pair("other-i", (key) => [bugAt(key), `[must-fix] ${C}:1: c is wrong — witness: x → y`]);
  const BUG = bugAt(p.key);
  const full = (): R => {
    const b = begin(p.l.env, p.l.d, "range", [
      "--base",
      git(p.l.d, "rev-parse", "HEAD~1"),
      "--report",
      join(p.l.d, REPORT),
    ]);
    assert.match(b.out, /RECEIPT=review/, b.err);
    const checked = [{ id: "D1", status: "checked", evidence: ["read it"] }];
    return run(
      p.l.env,
      "finish",
      "--repo",
      p.l.d,
      "--rc",
      "0",
      "--result",
      result(`other-i-${Math.random()}`, [], checked),
    );
  };
  assert.match(full().out, /^APPROVED=0$/m);
  assert.deepEqual(entryOf(p.l).receipt.blocking, [BUG], "this repo's own finding is settled by reading it again");
  const state = stateBytes(p.l.name);
  const judged = loopRound(p.l, [], { evidence: { [BUG]: "spent once now" } });
  assert.match(judged.finish.out, /^APPROVED=1$/m, judged.finish.err);
  // The same open finding, its change landed under a waiver instead.
  const dir = join(HOME, ".cache/workbench/threads", p.l.name);
  writeFileSync(join(dir, "review.json"), state);
  const head = git(p.l.d, "rev-parse", "HEAD");
  const before = git(p.l.d, "rev-parse", "HEAD~1");
  git(p.l.d, "update-ref", "refs/remotes/origin/main", head);
  writeFileSync(join(dir, "landed"), `${p.l.d}\t${head}\t${p.l.d}\tmain\t${before}\t${Date.now() + 1000}\n`);
  writeFileSync(join(p.l.d, C), "export const c = 9;\n");
  assert.match(full().out, /^APPROVED=1$/m);
  assert.deepEqual(entryOf(p.l).receipt.blocking, []);
});

test("this repo's files put back to an approved review's bytes do not close it", () => {
  const p = pair("other-i2");
  const approvedC = readFileSync(join(p.l.d, C), "utf8");
  writeFileSync(join(p.l.d, C), "export const c = 3;\n");
  loopRound(p.l, [bugAt(TOOLS)]);
  const reviewed = run(p.l.env, "check", "--owner", p.l.name, p.l.d);
  assert.equal(reviewed.rc, 1);
  writeFileSync(join(p.l.d, C), approvedC);
  const c = run(p.l.env, "check", "--owner", p.l.name, p.l.d);
  assert.equal(c.rc, 1, c.out);
  assert.match(c.err, /1 must-fix\/should-fix finding\(s\) unresolved/);
  const b = begin(p.l.env, p.l.d, "range", [
    "--base",
    git(p.l.d, "rev-parse", "HEAD~1"),
    "--report",
    join(p.l.d, REPORT),
  ]);
  assert.match(b.out, /RECEIPT=review/, "the earlier approval is not reused");
  assert.doesNotMatch(b.out, /RECEIPT=reuse/);
});

test("a fix that puts a file back to the trunk's bytes is proved, and one a trunk merge brought in is MERGED", () => {
  const p = pair("other-i4", (key) => [bugAt(key)]);
  const BUG = bugAt(p.key);
  spend(p.l, "build", { final: true });
  // Another session lands a file on that repo's trunk, and the build merges it.
  git(p.b, "stash", "-q");
  git(p.b, "checkout", "-q", "main");
  writeAll(p.b, { "src/landed.ts": tool(1) });
  git(p.b, "add", "-A");
  git(p.b, "commit", "-qm", "upstream");
  git(p.b, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(p.b, "checkout", "-q", "work");
  git(p.b, "merge", "-q", "--no-edit", "main");
  git(p.b, "stash", "drop", "-q");
  assert.equal(readFileSync(join(p.b, TOOLS), "utf8"), tool(1), "the file is the trunk's again");
  const r = proveIn(p.l, `${fid(BUG)}=grep -q 'tool = 1' ${join(p.b, TOOLS)}`);
  approves(r, p.key);
  assert.ok(
    lines(r.out).some((x) => x.startsWith(`MERGED: ${p.b}::src/landed.ts `)),
    r.out,
  );
});

test("a follow-up that leaves one open and reports another reads the repo as it is then", () => {
  const HELP = "src/help.ts";
  const p = pair("other-i5", (key) => [bugAt(key)]);
  const [one, two] = [bugAt(p.key), bugAt(`${p.b}::${HELP}`)];
  const T1 = entryOf(p.l).receipt.otherTrees[p.b].tree;
  writeAll(p.b, { [HELP]: tool(2), [TOOLS]: `${tool(2)}// tried\n` });
  const r = loopRound(p.l, [two], { open: [one], evidence: { [one]: "tried" } });
  assert.equal(r.rc, 0, r.err);
  const e = entryOf(p.l).receipt;
  assert.deepEqual([...e.blocking].sort(), [one, two].sort());
  assert.notEqual(e.otherTrees[p.b].tree, T1);
  spend(p.l, "build", { rounds: 3, final: true, closing: 3 });
  writeAll(p.b, { [HELP]: tool(3), [TOOLS]: tool(3) });
  closeChecked(p);
  approves(proveIn(p.l, has3(p, one), has3(p, two, HELP)), `${p.b}::${HELP}`, p.key);
});

test("a new finding in a full review, or in a later piece, is proved against the repo as that review read it", () => {
  const p = pair("other-i6");
  const BUG = bugAt(p.key);
  const back = `${fid(BUG)}=grep -q 'tool = 2' ${join(p.b, TOOLS)}`;
  // The clean first review read tool = 2; the bug came after it.
  writeFileSync(join(p.b, TOOLS), tool(9));
  const b = begin(p.l.env, p.l.d, "range", [
    "--base",
    git(p.l.d, "rev-parse", "HEAD~1"),
    "--report",
    join(p.l.d, REPORT),
  ]);
  const checked = [{ id: "D1", status: "checked", evidence: ["read it"] }];
  const bug = result("other-i6-full", [BUG], checked);
  if (/RECEIPT=reuse/.test(b.out)) {
    writeFileSync(join(p.l.d, C), "export const c = 3;\n");
    begin(p.l.env, p.l.d, "range", ["--base", git(p.l.d, "rev-parse", "HEAD~1"), "--report", join(p.l.d, REPORT)]);
  }
  assert.match(run(p.l.env, "finish", "--repo", p.l.d, "--rc", "0", "--result", bug).out, /^APPROVED=0$/m);
  spend(p.l, "build", { final: true });
  writeFileSync(join(p.b, TOOLS), tool(2));
  approves(proveIn(p.l, back), p.key);

  const name = "other-i6-pieces";
  const other = branched(`${name}-other`, { [TOOLS]: tool(1) }, { [TOOLS]: tool(2) });
  const d = branched(name, {}, { [A]: "export const a = 2;\n", [B]: "export const b = 2;\n" });
  ledger(name, [[d], [other]]);
  const env = {
    ...owner(name),
    POLICY_CHAIN_AUTHOR_VENDORS: "claude",
    CODE_REVIEW_SNAP_STATE_DIR: join(TMP, `snaps-${name}`),
  };
  piece(env, d, [A], []);
  writeFileSync(join(other, TOOLS), tool(9));
  const late = bugAt(`${other}::${TOOLS}`);
  piece(env, d, [B], [late]);
  const l: Loop = { name, d, env, wb: null };
  spend(l, "build", { rounds: 3, final: true });
  writeFileSync(join(other, TOOLS), tool(2));
  approves(proveIn(l, `${fid(late)}=grep -q 'tool = 2' ${join(other, TOOLS)}`), `${other}::${TOOLS}`);
});

test("a landing is told the same with and without a recorded reading of the other repo", () => {
  const s = spentBuild("other-j");
  const b = branched("other-j-other", { [TOOLS]: tool(1) }, { [TOOLS]: tool(2) });
  git(s.d, "update-ref", "refs/remotes/origin/main", s.head);
  const file = join(HOME, ".cache/workbench/threads", s.name, "review.json");
  const plain = JSON.parse(readFileSync(file, "utf8")) as State;
  const withOther = structuredClone(plain);
  for (const st of [plain, withOther]) {
    const rs = st.repos[s.d];
    if (st === withOther && rs?.approvedReceipt) rs.approvedReceipt.otherTrees = { [b]: { tree: snap(b) } };
    assert.equal(landingEpoch(s.name, s.d, rs), s.head);
  }
});

test("an open finding at a trunk-written line whose cause is in the other repo is not released to the trunk", () => {
  const h = landing("other-trunk", "hunks");
  const b = branched("other-trunk-other", { [TOOLS]: tool(1) }, { [TOOLS]: tool(2) });
  ledger(h.name, [[h.d], [b]]);
  const merged = snap(h.d);
  const OURS = `[must-fix] ${F}:8: l8 is called twice — witness: a retry → 2, caused by ${b}::${TOOLS}:1`;
  const THEIRS = `[must-fix] ${F}:8: l8 is wrong — witness: 8 → 80`;
  const file = join(HOME, ".cache/workbench/threads", h.name, "review.json");
  const st = JSON.parse(readFileSync(file, "utf8"));
  const rec = st.repos[h.d].receipt;
  rec.blocking = [OURS, THEIRS];
  rec.approved = false;
  rec.reportedAt = { [fid(OURS)]: merged, [fid(THEIRS)]: merged };
  writeFileSync(file, JSON.stringify(st));
  // A new one, its cause by the other repo's own path, is held for the same reason.
  const r = landRound(h, [`[must-fix] ${F}:8: l8 is late — witness: a → b, caused by ${TOOLS}:1`], { shown: [OURS] });
  assert.equal(r.rc, 0, r.err);
  assert.deepEqual(r.result?.released, [THEIRS], r.err);
  assert.deepEqual(r.result?.findings, [`[must-fix] ${F}:8: l8 is late — witness: a → b, caused by ${b}::${TOOLS}:1`]);
  assert.ok(JSON.parse(readFileSync(file, "utf8")).repos[h.d].receipt.blocking.includes(OURS));
});

test("such a finding is not released when its cause's file has left the other repo's change", () => {
  const h = landing("other-trunk-back", "hunks");
  const b = branched("other-trunk-back-other", { [TOOLS]: tool(1) }, {});
  ledger(h.name, [[h.d], [b]]);
  const OURS = `[must-fix] ${F}:8: l8 is called twice — witness: a retry → 2, caused by ${b}::${TOOLS}:1`;
  const file = join(HOME, ".cache/workbench/threads", h.name, "review.json");
  const st = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(st.repos[h.d].receipt, { blocking: [OURS], approved: false, reportedAt: { [fid(OURS)]: snap(h.d) } });
  writeFileSync(file, JSON.stringify(st));
  const r = landRound(h, [], { shown: [OURS] });
  assert.equal(r.rc, 0, r.err);
  assert.deepEqual(r.result?.released ?? [], [], "only a verdict or a proof closes it");
});

test("a finding stored from a short path is proved by a fix in the file it named, or in either it fits", () => {
  const said = "the count is off — witness: 1 → 2";
  const one = buildLoop("other-short");
  writeFileSync(join(one.d, C), "export const c = 3;\n");
  const r = loopRound(one, [`[must-fix] demo/c.ts:1: ${said}`]);
  const BUG = `[must-fix] ${C}:1: ${said}`;
  assert.deepEqual(r.result?.findings, [BUG], r.err);
  spend(one, "build", { final: true });
  writeFileSync(join(one.d, C), "export const c = 4;\n");
  approves(proveIn(one, `${fid(BUG)}=grep -q 'c = 4' ${join(one.d, C)}`), C);

  const TWIN = ".agents/skills/two/c.ts";
  for (const fixed of [C, TWIN]) {
    const l = buildLoop(`other-short-${fixed === C ? "a" : "b"}`, [], false, {
      own: { [TWIN]: "export const c = 2;\n" },
    });
    writeFileSync(join(l.d, C), "export const c = 3;\n");
    const two = loopRound(l, [`[must-fix] c.ts:1: ${said}`]);
    const held = `[must-fix] c.ts:1: ${said} — the path fits several changed files: caused by ${C}:1, caused by ${TWIN}:1`;
    assert.deepEqual(two.result?.findings, [held], two.err);
    spend(l, "build", { final: true });
    writeFileSync(join(l.d, fixed), "export const c = 4;\n");
    approves(proveIn(l, `${fid(held)}=grep -q 'c = 4' ${join(l.d, fixed)}`), fixed);
  }
});

test("a trunk merge whose resolution cannot be read is refused, never taken as git's own", () => {
  const c = landing("resolution-unreadable", "conflict");
  writeFileSync(join(c.d, F), `${fileAt(c.d, c.prevTree, F)}\n`);
  const locked = join(c.d, "locked.txt");
  writeFileSync(locked, "unreadable\n");
  chmodSync(locked, 0o000);
  const receipt = JSON.parse(stateBytes(c.name)).repos[c.d].receipt;
  try {
    assert.throws(() => unreviewedResolution(c.d, receipt), /could not be snapshotted/);
    const chk = run(c.env, "check", "--owner", c.name, c.d);
    assert.equal(chk.rc, 1, chk.out);
    assert.match(chk.err, /permission denied|could not be snapshotted/i);
  } finally {
    chmodSync(locked, 0o644);
  }
  assert.deepEqual(
    unreviewedResolution(c.d, receipt),
    ["locked.txt", F].sort(),
    "readable again, what differs is told",
  );
});

test("a file both sides changed is merged in a linked worktree too, and a collision is told", () => {
  const d = repo("merge-blobs");
  const linked = join(TMP, "merge-blobs-linked");
  git(d, "worktree", "add", "-q", "--detach", linked);
  const blob = (text: string): string => {
    const f = join(TMP, "merge-blob.txt");
    writeFileSync(f, text);
    return git(d, "hash-object", "-w", f);
  };
  const base = blob(A_SRC);
  const ours = blob(A_SRC.replace("a = 1", "a = 2"));
  const theirs = blob(A_SRC.replace("end = 1", "end = 2"));
  const want = A_SRC.replace("a = 1", "a = 2").replace("end = 1", "end = 2");
  for (const dir of [d, linked]) {
    assert.equal(mergeBlobs(dir, ours, base, theirs)?.toString("utf8"), want, dir);
    assert.equal(mergeBlobs(dir, ours, base, blob(A_SRC.replace("a = 1", "a = 3"))), null, dir);
    assert.equal(mergeBlobs(dir, ours, base, "0".repeat(40)), null, `${dir}: a blob git does not hold`);
  }
});

test("two findings in one file need a test each: one command cannot show both are fixed", () => {
  const first = guardBug(TA);
  const second = `[must-fix] ${TA}:2: the full case is refused — witness: "x" → refused`;
  const l = namedLoop("prove-one-file-two", [first, second], { own: { [TA]: "// a v1\n// kept\n" } });
  writeFileSync(join(l.d, TA), "// a fixed\n// kept\n");
  const suite = `grep -q fixed ${TA}`;
  const r = proveIn(l, `${fid(first)}=${suite}`, `${fid(second)}=${suite}`);
  assert.equal(r.rc, 1, r.out);
  assert.match(r.err, new RegExp(`${fid(first)}, ${fid(second)}|${fid(second)}, ${fid(first)}`));
  assert.match(r.err, /one fix could pass for both/);
  // The same check in other words is still one check.
  const reworded = proveIn(l, `${fid(first)}=${suite}`, `${fid(second)}=grep -q 'fixed' ./${TA}`);
  assert.equal(reworded.rc, 1, reworded.out);
  assert.match(reworded.err, /one fix could pass for both/);
  assert.equal(readFileSync(join(l.d, TA), "utf8"), "// a fixed\n// kept\n", "the fix is back");
  writeFileSync(join(l.d, TA), "// a fixed\n// kept\n// full case allowed\n");
  approves(proveIn(l, `${fid(first)}=${suite}`, `${fid(second)}=grep -q allowed ${TA}`), TA);
  assert.equal(readFileSync(join(l.d, TA), "utf8"), "// a fixed\n// kept\n// full case allowed\n");
});

test("a command that cannot start on one put-back change does not tell two findings apart", () => {
  const first = guardBug(TA);
  const second = `[must-fix] ${TA}:3: the full case is refused — witness: "x" → refused`;
  const l = namedLoop("prove-partial-127", [first, second], { own: { [TA]: "// a v1\n// kept\n" } });
  // One repair, and a helper apart from it that the second command runs after the same check.
  writeFileSync(join(l.d, TA), "// a fixed\n// kept\n// helper\n");
  const check = `grep -q fixed ${TA}`;
  const r = proveIn(l, `${fid(first)}=${check}`, `${fid(second)}=${check} && { grep -q helper ${TA} || exit 127; }`);
  assert.equal(r.rc, 1, r.out);
  assert.match(r.err, /one fix could pass for both/);
  assert.equal(readFileSync(join(l.d, TA), "utf8"), "// a fixed\n// kept\n// helper\n", "the fix is back");
});

test("a test ended by a signal on the reviewed code proves nothing", () => {
  const { l, id } = fixedLoop("prove-signal");
  for (const code of [130, 137, 143]) {
    const r = proveIn(l, `${id}=grep -q 'c = 3' ${C} || exit ${code}`);
    assert.equal(r.rc, 1, r.out);
    assert.match(r.err, new RegExp(`could not run on the reviewed code \\(exit ${code}\\)`));
  }
  const child = proveIn(l, `${id}=grep -q 'c = 3' ${C} || { bash -c 'kill -TERM $$'; exit $?; }`);
  assert.equal(child.rc, 1, child.out);
  assert.match(child.err, /exit 143/);
});

test("a declared companion's change no open finding names is more than the last fix", () => {
  const { l, bug, root } = companionLoop("companion-extra", (r) => `${r}::${X}`);
  const before = readFileSync(join(root, A), "utf8");
  const cmd = `${fid(bug)}=${fixInCompanion(l, X, "// x fixed\n")}`;
  appendFileSync(join(root, A), "// another edit\n");
  const r = proveIn(l, cmd);
  assert.equal(r.rc, 1, r.out);
  assert.match(r.err, new RegExp(`a declared companion's change no open finding names: ${root}::${A}`));
  writeFileSync(join(root, A), before);
  approves(proveIn(l, cmd), `${root}::${X}`);
});

test("the other repo is recorded as the review began, so a fix saved while it answers is still the fix", () => {
  const p = pair("r158-mid");
  writeFileSync(join(p.l.d, C), "export const c = 3;\n");
  const BUG = bugAt(p.key);
  loopRound(p.l, [BUG], { before: () => writeFileSync(join(p.b, TOOLS), tool(3)) });
  assert.deepEqual(entryOf(p.l).receipt.blocking, [BUG]);
  spend(p.l, "build", { rounds: 3, final: true });
  approves(proveIn(p.l, has3(p, BUG)), p.key);
});

test("a reviewed file put back to the trunk's bytes is shown to the next round beside the repair", () => {
  const bug = `[must-fix] ${C}:1: c is 2 instead of 3 — witness: import c → 2`;
  const l = buildLoop("local-revert", [bug]);
  writeFileSync(join(l.d, A), A_SRC);
  writeFileSync(join(l.d, C), "export const c = 3;\n");
  const r = loopRound(l, []);
  assert.equal(r.rc, 0, r.err);
  assert.ok(r.items.changeFiles.includes(A), r.items.changeFiles.join(", "));
  assert.doesNotMatch(r.err, /outside this build's change left out/);
});

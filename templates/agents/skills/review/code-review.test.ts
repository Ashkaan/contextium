// code-review.test.ts — the INCREMENTAL review modes (`--snapshot`, `--since`),
// which stop the fix loop from re-reading settled code every round.
//
// The vendor-chain behaviors of this same script (fall-through on a dead or hung
// primary, hard failure on exhaustion, `--fixture`, the diff-byte budget) are
// asserted in policy-chain.test.ts's "caller-scoped rows" section and are NOT
// duplicated here — one fact, one home. What lives here is everything about
// WHICH BYTES reach the reviewer, which that suite does not look at.
//
// It also pins the BLAST-RADIUS PACK — the caller context
// blast-radius.ts computes and this script splices into SUBJECT. Same question,
// same reason: the packer has its own suite for whether the pack is RIGHT, and
// what lives here is whether it reaches the prompt, stays scoped on `--since`,
// and fails open when it cannot run.
//
// Every case drives a stub vendor that dumps its stdin, so the assertions are
// about the prompt actually sent, not about what a live model said. No case
// needs auth, quota, or a network. The stand-in packers are small .ts programs,
// because code-review.ts runs its packer with node.
//
// The snapshot ledger lives in this suite's own scratch dir
// (CODE_REVIEW_SNAP_STATE_DIR) for every call, so a run never reads or writes the
// ledger of the session running it.
//
// The cases share one scratch repo and run in order, as the bash suite did:
// each section builds on the commits and edits of the one before it.
//
// Run: node --test --experimental-strip-types .agents/skills/review/code-review.test.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
// node:sqlite through a child Node that has it (tests/sqlite-child.ts): on
// Node 22.5–22.12 it loads only behind a flag this suite cannot give itself.
import { DatabaseSync } from "../close/scripts/tests/sqlite-child.ts";
import { CHILD_LIMIT_MS } from "../../packages/test-limits/test-limits.ts";
import { pastCeilingApproval } from "./code-review.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REVIEW = join(SCRIPT_DIR, "code-review.ts");

const TMP = mkdtempSync(join(tmpdir(), "code-review-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

// ── Fixtures ──────────────────────────────────────────────────────────

const POLICY = `${TMP}/policy.json`;
writeFileSync(
  POLICY,
  `{
  "rows": {
    "adversarial-review": {
      "mode": "single",
      "chain": [{ "vendor": "codex", "model": "codex", "tracks": "gpt-{v}-sol" }, { "vendor": "grok", "model": "grok", "tracks": "grok-{v}" }]
    }
  }
}
`,
);

function exe(path: string, body: string): void {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

// A path as one bash word, whatever the temp folder's name holds (a space, an
// apostrophe): every path a stub's source names goes through this.
function shq(s: string): string {
  return `'${s.replaceAll("'", "'\\''")}'`;
}

// Model resolution reads a vendor's live catalog; these cases stub the vendor,
// so they stub the resolver too (POLICY_CHAIN_RESOLVER, policy-chain.ts). It
// resolves the fixture families the way a real catalog would and
// fails a family named `unresolvable-{v}`.
exe(
  `${TMP}/resolve-model.sh`,
  `#!/usr/bin/env bash
case "$2" in
  "gpt-{v}-sol") echo gpt-6-sol ;;
  "grok-{v}") echo grok-4.7 ;;
  unresolvable-*) echo "no $2 in the $1 catalog" >&2; exit 1 ;;
  *) echo "$2" ;;
esac
`,
);

// Dumps the prompt it was handed, then reviews clean. Every assertion about what
// the reviewer SAW reads the dump.
const SEEN = `${TMP}/seen.txt`;
const STUB = `${TMP}/dump-prompt.sh`;
exe(STUB, `#!/usr/bin/env bash\ncat > ${shq(SEEN)}\necho NO_FINDINGS\n`);

const BASE_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  POLICY_CHAIN_AUTHOR_VENDORS: "claude",
  HOME: TMP,
  T3CODE_HOME: `${TMP}/absent-t3`,
  WORKBENCH_THREAD_ID: "",
  POLICY_CHAIN_RESOLVER: `${TMP}/resolve-model.sh`,
  CODE_REVIEW_SNAP_STATE_DIR: `${TMP}/snaps`,
  // Every loop below walks the shipped 3-round ceiling, short
  // enough for the close's 180 s per suite; it was lowered here while the
  // shipped one was 5 or 10.
};

// A scratch repo standing in for a session worktree: two committed files, so a
// later `--since` diff can be shown to carry ONE of them and not the other.
const REPO = `${TMP}/repo`;
mkdirSync(REPO, { recursive: true });
function g(...args: string[]): string {
  const r = spawnSync("git", ["-C", REPO, ...args], { encoding: "utf8" });
  return (r.stdout ?? "").replace(/\n+$/, "");
}
g("init", "-q", ".");
g("config", "user.email", "t@t");
g("config", "user.name", "t");
writeFileSync(`${REPO}/alpha.txt`, "alpha one\nalpha two\nalpha three\n");
writeFileSync(`${REPO}/beta.txt`, "beta one\nbeta two\nbeta three\n");
writeFileSync(`${REPO}/.gitignore`, "ignored/\n");
g("add", "-A");
g("commit", "-qm", "init");

interface Result {
  rc: number | null;
  out: string;
  err: string;
}
function review(args: string[], env: NodeJS.ProcessEnv, cwd?: string): Result {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", REVIEW, ...args], {
    encoding: "utf8",
    env,
    cwd,
    timeout: CHILD_LIMIT_MS,
    maxBuffer: 1 << 26,
  });
  return { rc: r.status, out: r.stdout, err: r.stderr };
}

test("original-author exclusion reaches the executable review and missing provenance refuses it", () => {
  const fixture = join(SCRIPT_DIR, "tests/fixtures/planted-bugs");
  const env = { ...BASE_ENV, POLICY_JSON: POLICY, CODEX_BIN: STUB, GROK_BIN: STUB };
  const r = review(["--fixture", fixture], { ...env, POLICY_CHAIN_AUTHOR_VENDORS: "codex" });
  assert.equal(r.rc, 0, r.err);
  assert.match(r.err, /excluded codex\/codex: artifact author/);
  assert.match(r.err, /answered: grok\//);
  const missing: NodeJS.ProcessEnv = { ...env };
  delete missing.POLICY_CHAIN_AUTHOR_VENDORS;
  const refused = review(["--fixture", fixture], missing);
  assert.equal(refused.rc, 2, refused.err);
  assert.match(refused.err, /original-author provenance/);
  writeFileSync(SEEN, "");
});

test("a requested Grok review uses the existing round and records Grok in the result", () => {
  const reply = "BEGIN_REVIEW_V1\n" + JSON.stringify({ findings: "NO_FINDINGS", coverage: [] }) + "\nEND_REVIEW_V1";
  const answer = join(TMP, "requested-review-answer.sh");
  exe(answer, `#!/usr/bin/env bash\nprintf '%s\\n' ${shq(reply)}\n`);
  const result = join(TMP, "requested-review-result.json");
  const env = {
    ...BASE_ENV,
    CODEX_REVIEW_REPO: REPO,
    POLICY_JSON: POLICY,
    CODE_REVIEW_LOOP_ID: "requested-review-rounds",
    CODE_REVIEW_ROUND_STATE_DIR: join(TMP, "requested-review-rounds"),
    CODE_REVIEW_VENDOR: "grok",
    CODE_REVIEW_RESULT_FILE: result,
    CODEX_BIN: answer,
    GROK_BIN: answer,
  };
  // A full review needs a diff. Use an edit so retrying the same range spends
  // the same ordinary allowance.
  appendFileSync(join(REPO, "alpha.txt"), "requested reviewer\n");
  try {
    for (const _ of upTo(1, MAX)) {
      const r = review(["HEAD", "HEAD"], env);
      assert.equal(r.rc, 0, r.err);
      assert.match(r.err, /answered: grok\//);
      assert.match(JSON.parse(readFileSync(result, "utf8")).vendor, /^grok\//);
    }
    const spent = review(["HEAD", "HEAD"], env);
    assert.equal(spent.rc, 5, spent.err);
    assert.doesNotMatch(spent.err, /answered:/);
  } finally {
    g("checkout", "--", "alpha.txt");
  }
});

test("a requested review refuses an author, an off-policy vendor, and a simultaneous override", () => {
  const fixture = join(SCRIPT_DIR, "tests/fixtures/planted-bugs");
  const mark = join(TMP, "ineligible-reviewer-ran.txt");
  const caller = join(TMP, "ineligible-reviewer.sh");
  exe(caller, `#!/usr/bin/env bash\ntouch ${shq(mark)}\necho NO_FINDINGS\n`);
  const env = { ...BASE_ENV, POLICY_JSON: POLICY, CODEX_BIN: caller, GROK_BIN: caller, CLAUDE_BIN: caller };
  for (const [flags, diagnostic] of [
    [{ CODE_REVIEW_VENDOR: "grok", POLICY_CHAIN_AUTHOR_VENDORS: "grok" }, /requested reviewer "grok" is not eligible/],
    [{ CODE_REVIEW_VENDOR: "gemini" }, /requested reviewer "gemini" is not eligible/],
    [
      { CODE_REVIEW_VENDOR: "grok", CODE_REVIEW_REVIEWER_OVERRIDE_BY: '"override: use claude" — Robin, 2026-11-19' },
      /CODE_REVIEW_VENDOR cannot be combined with CODE_REVIEW_REVIEWER_OVERRIDE_BY/,
    ],
  ] as const) {
    const r = review(["--fixture", fixture], { ...env, ...flags });
    assert.equal(r.rc, 2, r.err);
    assert.match(r.err, diagnostic);
    assert.equal(existsSync(mark), false);
  }
});

test("an unavailable requested Grok review does not silently use an eligible Codex slot", () => {
  const fixture = join(SCRIPT_DIR, "tests/fixtures/planted-bugs");
  const r = review(["--fixture", fixture], {
    ...BASE_ENV,
    POLICY_JSON: POLICY,
    CODE_REVIEW_VENDOR: "grok",
    CODEX_BIN: STUB,
    GROK_BIN: join(TMP, "missing-grok"),
  });
  assert.equal(r.rc, 1, r.err);
  assert.doesNotMatch(r.err, /answered:/);
});

test("code review gives each reviewer 45 minutes by default and honors explicit timeout overrides", () => {
  const fixture = join(SCRIPT_DIR, "tests/fixtures/planted-bugs");
  const budgetFile = join(TMP, "review-slot-timeout.txt");
  const reviewer = join(TMP, "record-review-timeout.sh");
  exe(
    reviewer,
    `#!/usr/bin/env bash\nprintf '%s' "$POLICY_CHAIN_SLOT_TIMEOUT_S" > ${shq(budgetFile)}\necho NO_FINDINGS\n`,
  );
  const env = { ...BASE_ENV, POLICY_JSON: POLICY, CODEX_BIN: reviewer };
  for (const [slotTimeout, legacyTimeout, expected] of [
    ["", "", "2700"],
    ["invalid", "", "2700"],
    ["1e308", "", "2700"],
    ["", "60", "60"],
    ["90", "60", "90"],
  ]) {
    const r = review(["--fixture", fixture], {
      ...env,
      POLICY_CHAIN_SLOT_TIMEOUT_S: slotTimeout,
      CODEX_REVIEW_TIMEOUT_S: legacyTimeout,
    });
    assert.equal(r.rc, 0, r.err);
    assert.equal(readFileSync(budgetFile, "utf8"), expected);
  }
});
// Each call is its own fix loop, with its own round state in this suite's
// scratch dir. A repeated full review of one owner spends a round
// (it no longer resets the loop), so cases that only look at WHICH BYTES reach
// the reviewer must not share a counter, or the sixth full review in the file
// would be refused at the ceiling for a reason unrelated to its assertion.
let LOOP = 0;
// The shipped ceiling as the program states it — read from its text, never
// imported — and the lowered one BASE_ENV sets for every other loop here.
const SHIPPED = Number(
  /^export const MAX_ROUNDS = (\d+);$/m.exec(
    readFileSync(new URL("../implement-audit/scripts/audit-dedupe.ts", import.meta.url), "utf8"),
  )?.[1],
);
assert.ok(
  SHIPPED >= 3,
  "audit-dedupe.ts states a MAX_ROUNDS ceiling of at least three: a first review and two repair rounds",
);
const MAX = SHIPPED;
/** Round numbers a..b, inclusive. */
const upTo = (a: number, b: number): number[] => Array.from({ length: b - a + 1 }, (_, i) => a + i);
function runReview(args: string[], extra: NodeJS.ProcessEnv = {}): Result {
  LOOP += 1;
  return review(args, {
    ...BASE_ENV,
    CODEX_REVIEW_REPO: REPO,
    POLICY_JSON: POLICY,
    CODE_REVIEW_ROUND_STATE_DIR: `${TMP}/rounds-${LOOP}`,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
    ...extra,
  });
}
// The thread a test's rounds run in, when one sets it (the closing rounds' test).
let THREAD_ENV: NodeJS.ProcessEnv = {};
function snapshot(): string {
  return review(["--snapshot"], { ...BASE_ENV, CODEX_REVIEW_REPO: REPO, ...THREAD_ENV }).out.replace(/\n+$/, "");
}
const seen = (): string => (existsSync(SEEN) ? readFileSync(SEEN, "utf8").replace(/\n+$/, "") : "");

test("T3 identity enforces the review ceiling and isolates another thread without Claude ids", () => {
  const env = {
    ...BASE_ENV,
    CLAUDE_CODE_SESSION_ID: "",
    CLAUDE_SESSION_ID: "",
    WORKBENCH_THREAD_ID: "t3-ceiling-test",
    CODEX_REVIEW_REPO: REPO,
    CODE_REVIEW_ROUND_STATE_DIR: `${TMP}/t3-rounds`,
    POLICY_JSON: POLICY,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
  };
  for (const round of upTo(2, MAX + 1)) {
    const snap = review(["--snapshot"], env);
    assert.equal(snap.rc, 0, snap.err);
    appendFileSync(`${REPO}/alpha.txt`, `T3 round ${round}\n`);
    const result = review(["--since", snap.out.trim()], env);
    assert.equal(result.rc, round === MAX + 1 ? 5 : 0, result.err);
  }
  const other = { ...env, WORKBENCH_THREAD_ID: "t3-other-thread" };
  const snap = review(["--snapshot"], other);
  appendFileSync(`${REPO}/alpha.txt`, "other T3 thread\n");
  assert.equal(review(["--since", snap.out.trim()], other).rc, 0);
  writeFileSync(SEEN, "");
});

test("executing threads that differ share only their declared audit owner's round budget", () => {
  const base = {
    ...BASE_ENV,
    CODEX_REVIEW_REPO: REPO,
    POLICY_JSON: POLICY,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
    CLAUDE_CODE_SESSION_ID: "",
    CLAUDE_SESSION_ID: "",
    CODE_REVIEW_LOOP_ID: "original-audit-owner",
    CODE_REVIEW_ROUND_STATE_DIR: `${TMP}/delegated-rounds`,
  };
  for (const round of upTo(2, MAX + 1)) {
    const env = { ...base, WORKBENCH_THREAD_ID: `thread:fresh-review-child:${round}` };
    const snap = review(["--snapshot"], env);
    appendFileSync(`${REPO}/alpha.txt`, `delegated review round ${round}\n`);
    const result = review(["--since", snap.out.trim()], env);
    assert.equal(result.rc, round === MAX + 1 ? 5 : 0, result.err);
  }
  const other = { ...base, CODE_REVIEW_LOOP_ID: "another-audit-owner", WORKBENCH_THREAD_ID: "thread:another-review" };
  const snap = review(["--snapshot"], other);
  appendFileSync(`${REPO}/alpha.txt`, "other audit's independent budget\n");
  assert.equal(review(["--since", snap.out.trim()], other).rc, 0);
  writeFileSync(SEEN, "");
});

test("a T3 review run by a thread other than the writer requires explicit writer and owner before spending a round, and binds issued snapshots", () => {
  const home = join(TMP, "composition-t3");
  mkdirSync(join(home, "userdata"), { recursive: true });
  const db = new DatabaseSync(join(home, "userdata/statev2.sqlite"));
  db.exec(
    "create table orchestration_v2_projection_threads(thread_id text,title text,created_at text,deleted_at text,payload_json text); create table orchestration_v2_projection_provider_sessions(thread_id text,provider text,driver text)",
  );
  for (const [id, provider] of [
    ["writer-owner", "codex"],
    ["another-owner", "codex"],
    ["review-child", "grok"],
  ]) {
    db.prepare("insert into orchestration_v2_projection_threads values (?,'fixture','0',null,?)").run(
      id,
      JSON.stringify({ worktreePath: REPO, branch: "fixture" }),
    );
    db.prepare("insert into orchestration_v2_projection_provider_sessions values (?,?,?)").run(id, provider, provider);
  }
  db.close();
  const rounds = join(TMP, "composition-rounds");
  const inContext = (args: string[], context: NodeJS.ProcessEnv) => review(args, context, REPO);
  const env = {
    ...BASE_ENV,
    T3CODE_HOME: home,
    WORKBENCH_THREAD_ID: "review-child",
    CODE_REVIEW_LOOP_ID: "writer-owner",
    POLICY_CHAIN_AUTHOR_THREAD_ID: "writer-owner",
    POLICY_CHAIN_AUTHOR_VENDORS: "codex",
    CODEX_REVIEW_REPO: REPO,
    CODE_REVIEW_ROUND_STATE_DIR: rounds,
    CODE_REVIEW_SNAP_STATE_DIR: join(TMP, "composition-snaps"),
    POLICY_JSON: POLICY,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
  };
  const tree = g("rev-parse", "HEAD^{tree}");
  appendFileSync(`${REPO}/alpha.txt`, "T3 composition fixture\n");
  const missingOwner = inContext(["--since", tree], { ...env, CODE_REVIEW_LOOP_ID: "" });
  assert.equal(missingOwner.rc, 2, missingOwner.err);
  assert.match(missingOwner.err, /CODE_REVIEW_LOOP_ID/);
  const ambiguousOwner = inContext(["--since", tree], { ...env, CODE_REVIEW_LOOP_ID: "", WORKBENCH_THREAD_ID: "" });
  assert.equal(ambiguousOwner.rc, 2, ambiguousOwner.err);
  assert.match(ambiguousOwner.err, /CODE_REVIEW_LOOP_ID/);
  const missingWriter = inContext(["--since", tree], {
    ...env,
    POLICY_CHAIN_AUTHOR_THREAD_ID: "",
    POLICY_CHAIN_AUTHOR_VENDORS: "grok",
  });
  assert.equal(missingWriter.rc, 2, missingWriter.err);
  assert.match(missingWriter.err, /POLICY_CHAIN_AUTHOR_THREAD_ID/);
  const wrongAuthors = inContext(["--since", tree], { ...env, POLICY_CHAIN_AUTHOR_VENDORS: "grok" });
  assert.equal(wrongAuthors.rc, 2, wrongAuthors.err);
  assert.match(wrongAuthors.err, /recorded.*codex/);
  assert.deepEqual(existsSync(rounds) ? readdirSync(rounds) : [], [], "input failures spend no review round");
  const unissued = inContext(["--since", tree], env);
  assert.equal(unissued.rc, 2, unissued.err);
  assert.match(unissued.err, /never issued/);
  const snap = inContext(["--snapshot"], env);
  assert.equal(snap.rc, 0, snap.err);
  const clone = join(TMP, "composition-other-repo");
  assert.equal(spawnSync("git", ["clone", "-q", "--shared", REPO, clone]).status, 0);
  const wrongRepo = inContext(["--since", snap.out.trim()], { ...env, CODEX_REVIEW_REPO: clone });
  assert.equal(wrongRepo.rc, 2, wrongRepo.err);
  assert.match(wrongRepo.err, /never issued/);
  appendFileSync(`${REPO}/alpha.txt`, "only these fixes were reviewed\n");
  const otherOwner = inContext(["--since", snap.out.trim()], { ...env, CODE_REVIEW_LOOP_ID: "another-owner" });
  assert.equal(otherOwner.rc, 2, otherOwner.err);
  const good = inContext(["--since", snap.out.trim()], env);
  assert.equal(good.rc, 0, good.err);
  assert.match(good.err, /answered: grok\//);
  writeFileSync(SEEN, "");
});

function rcIs(name: string, expect: number, got: number | null): void {
  assert.equal(got, expect, `${name} — expected rc=${expect}, got rc=${got}`);
}
function has(name: string, needle: string, hay: string): void {
  assert.ok(hay.includes(needle), `${name} — missing '${needle}'`);
}
function lacks(name: string, needle: string, hay: string): void {
  assert.ok(!hay.includes(needle), `${name} — unexpected '${needle}'`);
}
function eq(name: string, expect: string | number, got: string | number): void {
  assert.equal(got, expect, `${name} — expected '${expect}', got '${got}'`);
}

// ── --snapshot ────────────────────────────────────────────────────────

let SNAP_UNTRACKED = "";

test("--snapshot", () => {
  const SNAP0 = snapshot();
  assert.match(SNAP0, /^[0-9a-f]{40}$/, `snapshot prints a 40-hex object id — got '${SNAP0}'`);
  eq("snapshot's object is a tree", "tree", g("cat-file", "-t", SNAP0));

  // The script runs mid-session against uncommitted work, so a snapshot that
  // disturbed the session's own git state would be worse than no snapshot at all.
  appendFileSync(`${REPO}/beta.txt`, "staged edit\n");
  g("add", "beta.txt");
  const HEAD_BEFORE = g("rev-parse", "HEAD");
  const STATUS_BEFORE = g("status", "--porcelain");
  const STASH_BEFORE = g("stash", "list");
  const BETA_BEFORE = readFileSync(`${REPO}/beta.txt`, "utf8");
  snapshot();
  eq("snapshot leaves HEAD alone", HEAD_BEFORE, g("rev-parse", "HEAD"));
  eq("snapshot leaves the index alone", STATUS_BEFORE, g("status", "--porcelain"));
  eq("snapshot leaves the stash alone", STASH_BEFORE, g("stash", "list"));
  eq("snapshot leaves the working tree alone", BETA_BEFORE, readFileSync(`${REPO}/beta.txt`, "utf8"));

  // Untracked capture is the reason this is not `git stash create`: a file a fix
  // round CREATES must not read as new surface in every round after it.
  g("reset", "-q", "--hard");
  writeFileSync(`${REPO}/helper.txt`, "untracked helper\n");
  mkdirSync(`${REPO}/ignored`, { recursive: true });
  writeFileSync(`${REPO}/ignored/junk.txt`, "noise\n");
  SNAP_UNTRACKED = snapshot();
  const TREE_FILES = g("ls-tree", "-r", "--name-only", SNAP_UNTRACKED);
  has("snapshot captures untracked files", "helper.txt", TREE_FILES);
  lacks("snapshot honors .gitignore", "ignored/junk.txt", TREE_FILES);
});

// A merge driver running while a review is taken leaves git's own scratch files
// at the root; they are gone by the close.
test("git's merge scratch files reach neither the snapshot nor the reviewer", () => {
  const SCRATCH_FILE = `${REPO}/.merge_file_67RGsD`;
  const REAL_FILE = `${REPO}/.merge_file_67RGsD.ts`;
  writeFileSync(REAL_FILE, "a real new file's text\n");
  try {
    const without = snapshot();
    writeFileSync(SCRATCH_FILE, "git's scratch text\n");
    eq("the snapshot is the tree it prints without one", without, snapshot());
    const r = runReview(["HEAD", "HEAD"]);
    rcIs("the full review runs", 0, r.rc);
    has("the real untracked file is reviewed", "a real new file's text", seen());
    lacks("the scratch file is not", "git's scratch text", seen());
  } finally {
    rmSync(SCRATCH_FILE, { force: true });
    rmSync(REAL_FILE, { force: true });
    // The next case reads this file to show no reviewer was called.
    writeFileSync(SEEN, "");
  }
});

test("--since: the converged case, and the delta only", () => {
  let r = runReview(["--since", SNAP_UNTRACKED]);
  rcIs("--since with nothing changed exits 4 (converged)", 4, r.rc);
  has("the converged exit says so", "converged", r.err);
  eq("the converged exit spends no vendor call", "", seen());

  const SNAP1 = snapshot();
  writeFileSync(`${REPO}/alpha.txt`, "alpha one\nalpha two FIXED\nalpha three\n");
  r = runReview(["--since", SNAP1]);
  rcIs("--since with a fix reviews and exits 0", 0, r.rc);
  const SEEN_TEXT = seen();
  has("the fixed file reaches the reviewer", "alpha two FIXED", SEEN_TEXT);
  // The point of the whole change: settled code stops being re-sent every round.
  lacks("the untouched file does NOT reach the reviewer", "beta two", SEEN_TEXT);
  has("the reviewer is told this is a follow-up round", "FOLLOW-UP ROUND", SEEN_TEXT);
  has("the follow-up asks for bugs the repairs cause or expose", "Report any bug these repairs cause", SEEN_TEXT);
  has(
    "a break in an untouched caller is reported with its cause",
    'with "caused by <the changed file:line>"',
    SEEN_TEXT,
  );
  lacks("and drops the test-strength hunt", "9. Claims against failure", SEEN_TEXT);
  // AGENTS.md § Standards names no validation library; neither may the reviewer.
  lacks("the conventions do not demand Zod", "Zod", SEEN_TEXT);
  has("the conventions still ask for validation at the boundary", "validated at every boundary", SEEN_TEXT);

  // A file created BY a fix round belongs in that round's diff — and, once
  // snapshotted, must not reappear in the next one.
  const SNAP2 = snapshot();
  writeFileSync(`${REPO}/created-by-fix.ts`, "export const shared = 1\n");
  r = runReview(["--since", SNAP2]);
  rcIs("a file created by a fix round is reviewable", 0, r.rc);
  has("the newly created file reaches the reviewer", "created-by-fix.ts", seen());

  const SNAP3 = snapshot();
  r = runReview(["--since", SNAP3]);
  rcIs("the created file does not re-review forever", 4, r.rc);
});

test("a git read that FAILS is not 'nothing changed'", () => {
  // A failed `git diff` read as empty would print "converged" (exit 4) — an
  // APPROVE over a review that never compared anything. It is a failed review.
  const fakegit = `${TMP}/fakegit`;
  mkdirSync(fakegit, { recursive: true });
  const realgit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  exe(
    `${fakegit}/git`,
    `#!/usr/bin/env bash
for a in "$@"; do
  if [ "$a" = "\${FAKE_GIT_FAIL:-}" ]; then echo "fatal: simulated $a failure" >&2; exit 128; fi
done
exec ${shq(realgit)} "$@"
`,
  );
  const PATHX = `${fakegit}:${process.env.PATH ?? ""}`;
  const SNAP_GF = snapshot();
  appendFileSync(`${REPO}/created-by-fix.ts`, "export const afterGitFail = 1\n");
  let r = runReview(["--since", SNAP_GF], { PATH: PATHX, FAKE_GIT_FAIL: "diff" });
  rcIs("a failed git diff on --since is exit 1, not converged", 1, r.rc);
  has("…and names the failed read", "git diff failed", r.err);
  r = runReview(["HEAD", "HEAD"], { PATH: PATHX, FAKE_GIT_FAIL: "diff" });
  rcIs("a failed git diff on a full review is exit 1", 1, r.rc);
  has("…and names the failed read", "git diff failed", r.err);

  // The blast-radius pack's own diff read fails open — the review still runs —
  // but it says so: silently incomplete caller context is not acceptable.
  exe(
    `${fakegit}/git`,
    `#!/usr/bin/env bash
if [ "$*" = "\${FAKE_GIT_FAIL_ARGV:-}" ] || [[ -n "\${FAKE_GIT_FAIL_PART:-}" && " $* " == *" $FAKE_GIT_FAIL_PART "* ]]; then echo "fatal: simulated failure" >&2; exit 128; fi
exec ${shq(realgit)} "$@"
`,
  );
  writeFileSync(`${REPO}/pack-probe.ts`, "export const packProbe = 1\n");
  g("add", "-A");
  g("commit", "-qm", "pack-probe");
  const PACK_BASE = g("rev-parse", "HEAD~1");
  r = runReview(["HEAD~1", "HEAD"], { PATH: PATHX, FAKE_GIT_FAIL_ARGV: `diff ${PACK_BASE}` });
  rcIs("a failed pack diff still reviews (fails open)", 0, r.rc);
  has("…and says the caller context is incomplete", "blast-radius diff could not be read", r.err);

  // A failed `git add -A` inside the snapshot leaves the temp index at HEAD's
  // tree, and writing that tree anyway reads as "nothing changed" — a false
  // converged (exit 4) over an edit the snapshot never staged.
  const SNAP_ADD = snapshot();
  appendFileSync(`${REPO}/pack-probe.ts`, "export const afterAddFail = 1\n");
  r = runReview(["--since", SNAP_ADD], { PATH: PATHX, FAKE_GIT_FAIL_PART: "add -A" });
  rcIs("a failed git add in the --since snapshot is exit 2, not converged", 2, r.rc);
  has("…and says the snapshot failed", "could not snapshot the working tree", r.err);
  const snapFail = review(["--snapshot"], {
    ...BASE_ENV,
    CODEX_REVIEW_REPO: REPO,
    PATH: PATHX,
    FAKE_GIT_FAIL_PART: "add -A",
  });
  rcIs("a failed git add in --snapshot is exit 2", 2, snapFail.rc);
});

test("--since: caller errors, and the byte budget", () => {
  let r = runReview(["--since", "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"]);
  rcIs("an unresolvable --since tree is a caller error", 2, r.rc);
  has("the caller error names the snapshot contract", "written by --snapshot", r.err);

  r = runReview(["--since"]);
  rcIs("--since with no tree is a caller error", 2, r.rc);

  // An over-budget follow-up is refused rather than truncated, exactly as the full
  // review is — a partial review reported as clean is the failure this script exists
  // to prevent, and the follow-up path must not be the hole in it.
  const SNAP4 = snapshot();
  writeFileSync(`${REPO}/big.txt`, "x".repeat(2000));
  r = review(["--since", SNAP4], {
    ...BASE_ENV,
    CODEX_REVIEW_MAX_DIFF_BYTES: "500",
    CODEX_REVIEW_REPO: REPO,
    POLICY_JSON: POLICY,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
  });
  rcIs("an over-budget follow-up is refused, not truncated", 1, r.rc);
  has("the refusal says why", "Refusing rather than reviewing a truncated slice", r.err);
});

// ── The round ceiling ───────────────────────────────────────────────────
//
// The skill's prose said "stop" before this script did, and a 34-round audit is
// what that was worth. These cases assert the mechanism, not the instruction.

const CEIL_STATE = `${TMP}/rounds`;
let CEIL_ERR = "";
function ceilReview(snap: string, sid = "ceiling-test", extra: string[] = []): Result {
  return review(["--since", snap, ...extra], {
    ...BASE_ENV,
    CODE_REVIEW_ROUND_STATE_DIR: CEIL_STATE,
    CLAUDE_CODE_SESSION_ID: sid,
    CODEX_REVIEW_REPO: REPO,
    POLICY_JSON: POLICY,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
    ...THREAD_ENV,
  });
}
// Each round needs a real edit, or the converged exit fires before the ceiling.
function ceilRound(n: number | string): number | null {
  const snap = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, `round ${n} edit\n`);
  const r = ceilReview(snap);
  CEIL_ERR = r.err;
  return r.rc;
}

test("the round ceiling", () => {
  for (const n of upTo(2, MAX)) rcIs(`round ${n} is allowed`, 0, ceilRound(n));
  has("the last allowed round says it is the last", `round ${MAX} of at most ${MAX}`, CEIL_ERR);
  rcIs(`round ${MAX + 1} is refused`, 5, ceilRound(MAX + 1));
  has("the refusal names the reason", "re-opens ground", CEIL_ERR);
  has("the refusal says what to do instead", "the next step is the one final review", CEIL_ERR);

  // A refused round must not have spent the call it was refusing.
  writeFileSync(SEEN, "");
  ceilRound(MAX + 2);
  eq("a refused round spends no vendor call", "", seen());

  // A converged round is not a round — otherwise a clean loop would burn ceiling
  // budget it never used.
  rmSync(CEIL_STATE, { recursive: true, force: true });
  const SNAP_CONV = snapshot();
  const r = ceilReview(SNAP_CONV);
  rcIs("a converged round exits 4, not 5", 4, r.rc);
  const files = existsSync(CEIL_STATE) ? readdirSync(CEIL_STATE) : [];
  const first =
    files.length > 0 ? (readFileSync(join(CEIL_STATE, files[0] as string), "utf8").split("\n")[0] ?? "") : "0";
  eq("a converged round does not consume ceiling budget", "0", first);

  // No session id: the owner is the close's thread id (thread.ts generates one
  // once and remembers it for the tree), so the cap still holds on a harness
  // that exports none.
  const NOSID_STATE = `${TMP}/nosid-rounds`;
  const nosidRound = (n: number): number | null => {
    const env = {
      ...BASE_ENV,
      CLAUDE_CODE_SESSION_ID: "",
      CLAUDE_SESSION_ID: "",
      CONTEXTIUM_SESSION: "",
      CODEX_REVIEW_REPO: REPO,
    };
    const snap = review(["--snapshot"], env).out.replace(/\n+$/, "");
    appendFileSync(`${REPO}/alpha.txt`, `no-session round ${n} edit\n`);
    return review(["--since", snap], {
      ...env,
      CODE_REVIEW_ROUND_STATE_DIR: NOSID_STATE,
      POLICY_JSON: POLICY,
      CODEX_BIN: STUB,
      GROK_BIN: STUB,
    }).rc;
  };
  for (const n of upTo(2, MAX)) rcIs(`no session id: round ${n} is allowed`, 0, nosidRound(n));
  rcIs(`no session id: round ${MAX + 1} is still refused`, 5, nosidRound(MAX + 1));
  eq(
    "no session id: the counter is keyed on the generated thread id",
    "session-",
    (readdirSync(NOSID_STATE).find((n) => n.startsWith("session-")) ?? "").slice(0, 8),
  );

  // Sessions are independent: one session's loop cannot exhaust another's budget.
  rmSync(CEIL_STATE, { recursive: true, force: true });
  for (const n of upTo(2, MAX)) ceilRound(n);
  const SNAP_OTHER = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "other session edit\n");
  rcIs("a second session starts at round 2", 0, ceilReview(SNAP_OTHER, "a-different-session").rc);
});

test("the shipped ceiling is MAX_ROUNDS, and the override cannot raise it", () => {
  rmSync(CEIL_STATE, { recursive: true, force: true });
  const walk = (n: number): Result => {
    const snap = snapshot();
    appendFileSync(`${REPO}/alpha.txt`, `shipped round ${n} edit\n`);
    return review(["--since", snap], {
      ...BASE_ENV,
      CODE_REVIEW_MAX_ROUNDS: "50",
      CODE_REVIEW_ROUND_STATE_DIR: CEIL_STATE,
      CLAUDE_CODE_SESSION_ID: "shipped-ceiling",
      CODEX_REVIEW_REPO: REPO,
      POLICY_JSON: POLICY,
      CODEX_BIN: STUB,
      GROK_BIN: STUB,
    });
  };
  let last: Result | null = null;
  for (const n of upTo(2, SHIPPED)) {
    last = walk(n);
    rcIs(`shipped round ${n} is allowed`, 0, last.rc);
  }
  has("the last one says the shipped ceiling", `round ${SHIPPED} of at most ${SHIPPED}`, last?.err ?? "");
  rcIs("a value that would raise the ceiling is ignored", 5, walk(SHIPPED + 1).rc);
  rmSync(CEIL_STATE, { recursive: true, force: true });
});

/** Follow the step a held last review prints: register <repo> to the thread the
 *  close answers for (the one the step names, else the session's own), as
 *  write-root.sh does, and run the close's checks there. Returns the thread's
 *  folder: a test removes it at its end, or the repo stays that thread's. */
function passCloseChecks(held: Result, repo: string, session: NodeJS.ProcessEnv): string {
  has("the held round names the step", "verify.ts --before-review", held.err);
  const named = /WORKBENCH_THREAD_ID=(\S+)/.exec(held.err)?.[1];
  const env = named === undefined ? session : { ...session, WORKBENCH_THREAD_ID: named };
  const close = (script: string, arg: string) =>
    spawnSync(process.execPath, ["--experimental-strip-types", join(SCRIPT_DIR, "../close/scripts", script), arg], {
      encoding: "utf8",
      env,
      cwd: repo,
      timeout: CHILD_LIMIT_MS,
    });
  const id = close("thread.ts", "--id");
  rcIs(`the close has a thread (${id.stderr})`, 0, id.status);
  const ledger = join(TMP, ".cache/workbench/threads", id.stdout.trim());
  mkdirSync(ledger, { recursive: true });
  writeFileSync(join(ledger, "worktrees"), `${repo}\t${repo}\tmain\n`);
  const v = close("verify.ts", "--before-review");
  rcIs(`the close's checks pass on this content (${v.stdout}${v.stderr})`, 0, v.status);
  return ledger;
}

// ── The user's approval past the ceiling ────────────────────────────────
test("past the ceiling, a round runs only on the user's dated approval, and each is recorded", () => {
  rmSync(CEIL_STATE, { recursive: true, force: true });
  for (const n of upTo(2, MAX)) ceilRound(n);
  const run = (tree: string, words: string, vendor = STUB): Result =>
    review(["--since", tree], {
      ...BASE_ENV,
      CODE_REVIEW_PAST_CEILING_BY: words,
      CODE_REVIEW_ROUND_STATE_DIR: CEIL_STATE,
      CLAUDE_CODE_SESSION_ID: "ceiling-test",
      CODEX_REVIEW_REPO: REPO,
      POLICY_JSON: POLICY,
      CODEX_BIN: vendor,
      GROK_BIN: vendor,
    });
  const withWords = (words: string, n: string): Result => {
    const tree = snapshot();
    appendFileSync(`${REPO}/alpha.txt`, `approved ${n} edit\n`);
    return run(tree, words);
  };
  rcIs("words with no date or name are no approval", 5, withWords("sure, go ahead", "vague").rc);
  const land = withWords(`"Land the session now!!!" — Robin, 2026-11-20`, "land");
  rcIs("the user's words asking to land are no approval for another round", 5, land.rc);
  has("the ordinary limit remains in force", "Refusing round", land.err);
  rcIs(
    "nor are words asking to close",
    5,
    withWords(`"That's fine. Close this out!!" — Robin, 2026-11-05`, "close").rc,
  );
  const words = `"OK, one more review of the two fixes." — Robin, 2026-11-05`;
  const tree = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "approved edit\n");
  const timeout = join(TMP, "approved-review-timeout.sh");
  exe(timeout, "#!/usr/bin/env bash\ncat >/dev/null\nexit 124\n");
  const spent = rounds(CEIL_STATE);
  // Outside T3 a session has a close of its own, whose checks come first.
  const held = run(tree, words, timeout);
  rcIs("the approved review waits for the close's checks", 5, held.rc);
  passCloseChecks(held, REPO, { ...BASE_ENV, CLAUDE_CODE_SESSION_ID: "ceiling-test" });
  const interrupted = run(tree, words, timeout);
  rcIs("the approved review timed out", 124, interrupted.rc);
  has("the failure identifies the timeout", "ended on a timeout", interrupted.err);
  eq("a timeout leaves the round counter unchanged", spent, rounds(CEIL_STATE));
  eq("no approval is spent on the timeout", 0, readdirSync(CEIL_STATE).filter((x) => x.endsWith(".authorized")).length);
  const ok = run(tree, words);
  rcIs("the user's dated approval lets the round past the ceiling run", 0, ok.rc);
  has("the run says it was authorized and by what", "past the round-", ok.err);
  const files = readdirSync(CEIL_STATE).filter((x) => x.endsWith(".authorized"));
  eq("one approval record beside the counter after the retry", 1, files.length);
  has(
    "the record quotes the user's words",
    "one more review of the two fixes",
    readFileSync(join(CEIL_STATE, files[0] as string), "utf8"),
  );
  const more = `"Yes, fix those and run another review." — Robin, 2026-11-26`;
  const next = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "approved another edit\n");
  const ledger = passCloseChecks(run(next, more), REPO, { ...BASE_ENV, CLAUDE_CODE_SESSION_ID: "ceiling-test" });
  rcIs("an explicit request for another repair review is also allowed", 0, run(next, more).rc);
  rmSync(ledger, { recursive: true, force: true });
  rmSync(CEIL_STATE, { recursive: true, force: true });
});

// A repeated full review the user approves past the ceiling has no review after
// it, so it waits for the close's checks on its content too.
test("a full review approved past the ceiling waits for the close's checks", () => {
  // A T3 id as write-root.sh keeps it, unsanitized (write-root.test.ts).
  const tid = "mcp:ffffffff-1111-2222-3333-131813181320";
  const ledger = join(TMP, ".cache/workbench/threads", tid);
  mkdirSync(ledger, { recursive: true });
  writeFileSync(join(ledger, "worktrees"), `${REPO}\t${REPO}\tmain\n`);
  const env = {
    ...BASE_ENV,
    WORKBENCH_THREAD_ID: tid,
    CODEX_REVIEW_REPO: REPO,
    POLICY_JSON: POLICY,
    CODE_REVIEW_LOOP_ID: tid,
    CODE_REVIEW_ROUND_STATE_DIR: join(TMP, "full-past-ceiling-rounds"),
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
  };
  appendFileSync(join(REPO, "alpha.txt"), "full review past the ceiling\n");
  try {
    for (const _ of upTo(1, MAX)) rcIs("a full review within the allowance runs", 0, review(["HEAD", "HEAD"], env).rc);
    const words = { CODE_REVIEW_PAST_CEILING_BY: `"Yes, review it once more." — Robin, 2026-12-21` };
    writeFileSync(SEEN, "");
    const held = review(["HEAD", "HEAD"], { ...env, ...words });
    rcIs("the approved full review waits for the close's checks", 5, held.rc);
    has("and says why", "no review follows a round past the ceiling", held.err);
    eq("a held review spends no vendor call", "", seen());
    const v = spawnSync(
      process.execPath,
      ["--experimental-strip-types", join(SCRIPT_DIR, "../close/scripts/verify.ts"), "--before-review"],
      { encoding: "utf8", env, cwd: REPO, timeout: CHILD_LIMIT_MS },
    );
    rcIs(`the close's checks pass (${v.stdout}${v.stderr})`, 0, v.status);
    const ran = review(["HEAD", "HEAD"], { ...env, ...words });
    rcIs("then the approved full review runs", 0, ran.rc);
    has("and records the approval", "past the round-", ran.err);
  } finally {
    g("checkout", "--", "alpha.txt");
    rmSync(ledger, { recursive: true, force: true });
  }
});

// ── One final review past the ceiling ─────────────────────────────────
// Round 4's fixes used to ship unreviewed: the ceiling refused round 5 and the
// skill said stop, so final fixes were either approved without review or the
// loop stalled on them. `--final` reviews just those fixes, once.
function finalRound(n: string, sid = "ceiling-test"): Result {
  const snap = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, `final ${n} edit\n`);
  return ceilReview(snap, sid, ["--final"]);
}
test("past the ceiling, --final reviews the outstanding fixes exactly once", () => {
  rmSync(CEIL_STATE, { recursive: true, force: true });
  const early = finalRound("early");
  rcIs("--final before the ceiling is a caller error", 2, early.rc);
  has("and says a normal round is the call", "normal round", early.err);

  rmSync(CEIL_STATE, { recursive: true, force: true });
  for (const n of upTo(2, MAX)) ceilRound(n);
  rcIs("the round past the ceiling is still refused", 5, ceilRound(MAX + 1));
  has("the refusal points at the final review", "--final", CEIL_ERR);

  writeFileSync(SEEN, "");
  const fin = finalRound("one");
  rcIs("the final review runs past the ceiling", 0, fin.rc);
  has("the reviewer is told it is the final pass", "FINAL REVIEW", seen());

  writeFileSync(SEEN, "");
  const again = finalRound("two");
  rcIs("a second final review is refused", 5, again.rc);
  has("and says why", "final review already ran", again.err);
  eq("a refused final review spends no vendor call", "", seen());
});

// ── Closing rounds ──
// A build that may land only on a review that finds nothing new waits on the
// user: reviewers find about one a round. A receipt round after the final review rechecks the bugs
// already found, holds a new one only when the repairs broke it, and stops
// after three.
test("after the final review, a receipt round is a closing round that holds only regressions", () => {
  rmSync(CEIL_STATE, { recursive: true, force: true });
  // Every round runs in one thread whose ledger holds the scratch repo, so the
  // last closing round can ask the close's checks about it.
  const VTID = "ffffffff-1111-2222-3333-131813181318";
  const ledger = join(TMP, ".cache/workbench/threads", VTID);
  mkdirSync(ledger, { recursive: true });
  writeFileSync(join(ledger, "worktrees"), `${REPO}\t${REPO}\tmain\n`);
  THREAD_ENV = { WORKBENCH_THREAD_ID: VTID };
  for (const n of upTo(2, MAX)) ceilRound(n);
  rcIs("the final review runs", 0, finalRound("closing").rc);
  rcIs("a round with no receipt after the final review is still refused", 5, ceilRound("closing-plain"));
  const OPEN = "[must-fix] alpha.txt:1: drops the total — witness: 3 rows → 2";
  const REG = "[must-fix] alpha.txt:2 REGRESSION: 2 rows gave 2 before these repairs and now gives 0";
  const NEW = "[must-fix] alpha.txt:3: a rare layout is skipped — witness: an empty row → skipped";
  const AWAY = "[must-fix] beta.txt:4 REGRESSION: worked before and now fails";
  const DOT = "[must-fix] ./alpha.txt:5: REGRESSION: 1 row gave 1 before these repairs and now gives 0";
  const QUOTED = "[must-fix] alpha.txt:6: silently drops existing REGRESSION: records — witness: old report → empty";
  const NIT = "[nit] alpha.txt:7: spell out the heading";
  // A break in a caller nobody edited, which this round's repair caused.
  const CALLER =
    "[must-fix] gamma.txt:4 REGRESSION: 2 rows gave 2 before these repairs and now gives 0, caused by alpha.txt:2";
  const CALLER_AWAY = "[must-fix] gamma.txt:5 REGRESSION: worked before and now fails, caused by beta.txt:4";
  const closing = (name: string, findings: string, extra: NodeJS.ProcessEnv = {}, since?: string): Result => {
    const items = `${TMP}/cl-${name}.json`;
    writeFileSync(items, JSON.stringify({ items: [{ id: "E1", text: "e" }], openFindings: [OPEN] }));
    let snap = since;
    if (snap === undefined) {
      snap = snapshot();
      appendFileSync(`${REPO}/alpha.txt`, `closing ${name} edit\n`);
    }
    const frame = JSON.stringify({
      findings,
      coverage: [{ id: "E1", status: "checked", evidence: ["r"] }],
      verdicts: [{ id: fid(OPEN), verdict: "fixed", evidence: "3 rows → 3 in the new test" }],
    });
    writeFileSync(`${TMP}/cl-${name}.frame`, `BEGIN_REVIEW_V1\n${frame}\nEND_REVIEW_V1\n`);
    const stub = `${TMP}/cl-${name}.sh`;
    exe(stub, `#!/usr/bin/env bash\ncat > ${shq(SEEN)}\ncat ${shq(`${TMP}/cl-${name}.frame`)}\n`);
    return review(["--since", snap], {
      ...BASE_ENV,
      CODE_REVIEW_ROUND_STATE_DIR: CEIL_STATE,
      CLAUDE_CODE_SESSION_ID: "ceiling-test",
      CODEX_REVIEW_REPO: REPO,
      POLICY_JSON: POLICY,
      CODEX_BIN: stub,
      GROK_BIN: stub,
      CODE_REVIEW_RESULT_FILE: `${TMP}/cl-${name}-result.json`,
      CODE_REVIEW_COVERAGE_FILE: items,
      ...THREAD_ENV,
      ...extra,
    });
  };
  // An approval for one more round left in the environment does not turn a
  // closing round back into an open-ended review.
  const one = closing("one", [REG, NEW, AWAY, DOT, QUOTED, NIT, CALLER, CALLER_AWAY].join("\n"), {
    CODE_REVIEW_PAST_CEILING_BY: `"OK, one more review of the two fixes." — Robin, 2026-11-05`,
  });
  rcIs("the first closing round runs", 0, one.rc);
  has("the reviewer is told it only rechecks", "THIS IS A CLOSING ROUND", seen());
  has("and is shown the bug already found", `${fid(OPEN)}  ${OPEN}`, seen());
  has("the run names the closing round", "closing round 1 of at most 3", one.err);
  const res = JSON.parse(readFileSync(`${TMP}/cl-one-result.json`, "utf8"));
  eq(
    "a regression in a changed file, or in an untouched caller it says a changed file caused, holds the change, however its path is spelled; a nit stays a nit",
    JSON.stringify([REG, DOT, NIT, CALLER]),
    JSON.stringify(res.findings),
  );
  eq(
    "a new bug the repairs did not cause, one outside this round's files or caused by one, or one quoting the marker mid-text is late",
    JSON.stringify([NEW, AWAY, QUOTED, CALLER_AWAY]),
    JSON.stringify(res.late),
  );
  rcIs("the second closing round runs", 0, closing("two", "NO_FINDINGS").rc);
  // The last closing round runs only on content the close's checks passed: a
  // test failure met at the close comes after the last review.
  const three = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "closing three edit\n");
  writeFileSync(SEEN, "");
  const held = closing("three", "NO_FINDINGS", {}, three);
  rcIs("the last closing round waits for the close's checks", 5, held.rc);
  has("and says why", "the close's checks have not passed on this content", held.err);
  has("and names the run that clears it", "verify.ts --before-review", held.err);
  eq("a held round spends no vendor call", "", seen());
  const verified = spawnSync(
    process.execPath,
    ["--experimental-strip-types", join(SCRIPT_DIR, "../close/scripts/verify.ts"), "--before-review"],
    { encoding: "utf8", env: { ...BASE_ENV, ...THREAD_ENV }, cwd: REPO, timeout: CHILD_LIMIT_MS },
  );
  rcIs(`the close's checks pass on this content (${verified.stdout}${verified.stderr})`, 0, verified.status);
  const last = closing("three", "NO_FINDINGS", {}, three);
  rcIs("then the third closing round runs", 0, last.rc);
  has("and it is still round 3: the held try spent nothing", "closing round 3 of at most 3", last.err);
  has("the last closing round says no review is left for a fix", "no review is left for a fix", seen());
  writeFileSync(SEEN, "");
  const four = closing("four", "NO_FINDINGS");
  rcIs("a fourth closing round is refused", 5, four.rc);
  has("and says the closing rounds are spent", "closing rounds are spent", four.err);
  eq("a refused closing round spends no vendor call", "", seen());
  // A round the user approves past the ceiling has no review after it either.
  const words = { CODE_REVIEW_PAST_CEILING_BY: `"OK, one more review of the test fix." — Robin, 2026-12-21` };
  const past = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "past the ceiling edit\n");
  const heldPast = closing("past", "NO_FINDINGS", words, past);
  rcIs("the approved round waits for the close's checks", 5, heldPast.rc);
  has("and says which round", "no review follows a round past the ceiling", heldPast.err);
  eq("a held approved round spends no vendor call", "", seen());
  const again = spawnSync(
    process.execPath,
    ["--experimental-strip-types", join(SCRIPT_DIR, "../close/scripts/verify.ts"), "--before-review"],
    { encoding: "utf8", env: { ...BASE_ENV, ...THREAD_ENV }, cwd: REPO, timeout: CHILD_LIMIT_MS },
  );
  rcIs(`the close's checks pass on this content (${again.stdout}${again.stderr})`, 0, again.status);
  const ran = closing("past", "NO_FINDINGS", words, past);
  rcIs("then the approved round runs", 0, ran.rc);
  has("and records the approval", "past the round-", ran.err);
  rmSync(CEIL_STATE, { recursive: true, force: true });
  rmSync(ledger, { recursive: true, force: true });
  THREAD_ENV = {};
});

// ── A merge loop ends like a build loop ──
// Without closing rounds of its own, a merge review's last should-fix, its fix
// and test ready, could be closed only by the user's approval past the ceiling.
test("a merge loop's final review is followed by closing rounds, then prove", () => {
  const sid = "merge-closing";
  const dir = `${TMP}/merge-closing-rounds`;
  rmSync(`${dir}-merge`, { recursive: true, force: true });
  const stateFile = join(TMP, ".cache/workbench/threads", sid, "review.json");
  mkdirSync(dirname(stateFile), { recursive: true });
  // An open integration for this repo, its attempt open, as audit-dedupe.ts begin leaves it.
  const receipt = {
    status: "incomplete",
    mode: "since",
    bucket: "merge",
    tree: "0".repeat(40),
    base: "HEAD",
    scope: "",
    startedAt: "2026-11-29T00:00:00Z",
    block: null,
    covered: {},
    requiredItems: [],
  };
  const rs = {
    required: true,
    base: "HEAD",
    scope: "",
    report: null,
    registeredAt: "2026-11-29T00:00:00Z",
    spendInit: {},
    integration: { id: "r218", anchor: "0".repeat(40), merge: "1".repeat(40), complete: false },
    receipt,
  };
  writeFileSync(stateFile, JSON.stringify({ version: 1, owner: sid, repos: { [realpathSync(REPO)]: rs } }));
  const items = `${TMP}/merge-closing-items.json`;
  writeFileSync(items, JSON.stringify({ items: [{ id: "E1", text: "e" }], openFindings: [] }));
  const frame = `${TMP}/merge-closing.frame`;
  writeFileSync(
    frame,
    `BEGIN_REVIEW_V1\n${JSON.stringify({ findings: "NO_FINDINGS", coverage: [{ id: "E1", status: "checked", evidence: ["r"] }] })}\nEND_REVIEW_V1\n`,
  );
  const stub = `${TMP}/merge-closing.sh`;
  exe(stub, `#!/usr/bin/env bash\ncat > ${shq(SEEN)}\ncat ${shq(frame)}\n`);
  const merge = (n: string, extra: string[] = [], withReceipt = false, since?: string): Result => {
    const snap = since ?? snapshot();
    if (since === undefined) appendFileSync(`${REPO}/alpha.txt`, `merge ${n} edit\n`);
    return review(["--since", snap, ...extra], {
      ...BASE_ENV,
      CODE_REVIEW_BUCKET: "merge",
      CODE_REVIEW_ROUND_STATE_DIR: dir,
      CLAUDE_CODE_SESSION_ID: sid,
      CODEX_REVIEW_REPO: REPO,
      POLICY_JSON: POLICY,
      CODEX_BIN: withReceipt ? stub : STUB,
      GROK_BIN: withReceipt ? stub : STUB,
      ...(withReceipt
        ? { CODE_REVIEW_RESULT_FILE: `${TMP}/merge-closing-${n}.json`, CODE_REVIEW_COVERAGE_FILE: items }
        : {}),
    });
  };
  for (const n of [1, 2, 3]) {
    const r = merge(`round ${n}`);
    rcIs(`merge round ${n} runs`, 0, r.rc);
    has(`merge round ${n} is counted from one`, `round ${n} of at most 3`, r.err);
  }
  const fourth = merge("round 4");
  rcIs("the round past the ceiling is refused", 5, fourth.rc);
  has("and names the final review", "--final", fourth.err);
  rcIs("the merge's final review runs", 0, merge("final", ["--final"]).rc);
  const plain = merge("no receipt");
  rcIs("a closing round needs the review receipt", 5, plain.rc);
  has("and the refusal names the closing round, not spent ones", "closing round 1 of at most 3", plain.err);
  assert.doesNotMatch(plain.err, /closing rounds are spent/, "no closing round has run");
  for (const n of [1, 2, 3]) {
    const snap = snapshot();
    appendFileSync(`${REPO}/alpha.txt`, `merge closing ${n} edit\n`);
    let r = merge(`closing ${n}`, [], true, snap);
    if (n === 3) {
      // Outside T3 a session has a close of its own, whose checks come first.
      rcIs("the last one waits for the close's checks", 5, r.rc);
      passCloseChecks(r, REPO, { ...BASE_ENV, CLAUDE_CODE_SESSION_ID: sid });
      r = merge(`closing ${n}`, [], true, snap);
    }
    rcIs(`merge closing round ${n} runs`, 0, r.rc);
    has(`merge closing round ${n} says so`, `closing round ${n} of at most 3`, r.err);
  }
  writeFileSync(SEEN, "");
  const spent = merge("closing 4", [], true);
  rcIs("a fourth merge closing round is refused", 5, spent.rc);
  has("and says the closing rounds are spent", "closing rounds are spent", spent.err);
  has("and names prove as the next step", "audit-dedupe.ts prove", spent.err);
  eq("a refused closing round spends no vendor call", "", seen());
  const again = merge("final again", ["--final"]);
  rcIs("a second final review is refused", 5, again.rc);
  has("and it names prove too", "audit-dedupe.ts prove", again.err);
  rmSync(`${dir}-merge`, { recursive: true, force: true });
  rmSync(dirname(stateFile), { recursive: true, force: true });
});

test("a repeated full review after every closing round names prove, the next step", () => {
  rmSync(CEIL_STATE, { recursive: true, force: true });
  for (const n of upTo(2, MAX)) ceilRound(n);
  rcIs("the final review runs", 0, finalRound("full-after").rc);
  const key = readdirSync(CEIL_STATE).find((n) => !n.includes(".")) as string;
  writeFileSync(join(CEIL_STATE, `${key}.closing`), "3\n");
  const r = review(["HEAD", "HEAD"], {
    ...BASE_ENV,
    CODE_REVIEW_ROUND_STATE_DIR: CEIL_STATE,
    CLAUDE_CODE_SESSION_ID: "ceiling-test",
    CODEX_REVIEW_REPO: REPO,
    POLICY_JSON: POLICY,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
  });
  rcIs("the repeated full review is refused", 5, r.rc);
  has("and names prove, not another --final", "audit-dedupe.ts prove", r.err);
  rmSync(CEIL_STATE, { recursive: true, force: true });
});

test("an approval is read by its words: every one plain approval or the review's own, and the review named", () => {
  for (const words of [
    "Please run the remaining pieces later today.",
    "Finish the review, then publish",
    "Yes, fix those and run another review.",
    "OK, one more review of the two fixes.",
    "Read the other 6 pieces",
  ])
    assert.ok(pastCeilingApproval(`"${words}" — Sam Rivera, 2026-12-28`), words);
  for (const words of [
    "Another review would be a waste.",
    "0 more reviews.",
    "00 rounds",
    "Review the budget before more rounds",
    "OK",
    "One final review, please.",
  ])
    assert.ok(!pastCeilingApproval(`"${words}" — Sam Rivera, 2026-12-28`), words);
});

test("landing words keep the normal final review available without buying another round", () => {
  rmSync(CEIL_STATE, { recursive: true, force: true });
  for (const n of upTo(2, MAX)) ceilRound(n);
  const tree = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "outstanding final fixes\n");
  const run = (words: string, extra: string[]): Result =>
    review(["--since", tree, ...extra], {
      ...BASE_ENV,
      CODE_REVIEW_PAST_CEILING_BY: words,
      CODE_REVIEW_ROUND_STATE_DIR: CEIL_STATE,
      CLAUDE_CODE_SESSION_ID: "ceiling-test",
      CODEX_REVIEW_REPO: REPO,
      POLICY_JSON: POLICY,
      CODEX_BIN: STUB,
      GROK_BIN: STUB,
    });
  const land = `"LAND AND DEPLOY!" — Taylor, 2026-11-23`;
  const final = `"We need to land this, so make it the final review and set of fixes and land it." — Taylor, 2026-11-24`;
  writeFileSync(SEEN, "");
  rcIs("direct landing cannot buy an extra round", 5, run(land, []).rc);
  eq("direct landing spends no extra vendor call", "", seen());
  const ordinary = run(final, []);
  rcIs("a final-review request leaves the ordinary ceiling in place", 5, ordinary.rc);
  assert.doesNotMatch(ordinary.err, /CLOSE_REVIEW_OVERRIDDEN_BY/);
  for (const request of ["One final review of the fixes, please.", "One last review, please."]) {
    rcIs(request, 5, run(`"${request}" — Taylor, 2026-11-26`, []).rc);
  }
  eq("requests for the final pass spend no extra vendor call", "", seen());
  rcIs("the final review still runs under the ordinary allowance", 0, run(land, ["--final"]).rc);
  has("the request gets the focused final prompt", "FINAL REVIEW", seen());
  writeFileSync(SEEN, "");
  rcIs("the same words cannot run a second final review", 5, run(final, ["--final"]).rc);
  eq("the repeated request spends no vendor call", "", seen());
  rmSync(CEIL_STATE, { recursive: true, force: true });
});

// ── One fix loop per repo ─────────────────────────────────────────────
//
// A row whose code is in another repo reviews each repo as its own loop
// (CODEX_REVIEW_REPO). Keyed on the session alone, the loops shared one budget:
// a row that reviewed three repos in parallel had the third round of each
// refused as "round 5" after one
// follow-up apiece — and each repo's full review reset the others' counts.
test("each repo's fix loop has its own ceiling", () => {
  rmSync(CEIL_STATE, { recursive: true, force: true });
  const REPO2 = `${TMP}/repo2`;
  mkdirSync(REPO2, { recursive: true });
  const g2 = (...args: string[]) => spawnSync("git", ["-C", REPO2, ...args], { encoding: "utf8" });
  g2("init", "-q", ".");
  g2("config", "user.email", "t@t");
  g2("config", "user.name", "t");
  writeFileSync(`${REPO2}/gamma.txt`, "gamma\n");
  g2("add", "-A");
  g2("commit", "-qm", "init");
  const env2 = {
    ...BASE_ENV,
    CODE_REVIEW_ROUND_STATE_DIR: CEIL_STATE,
    CLAUDE_CODE_SESSION_ID: "ceiling-test",
    CODEX_REVIEW_REPO: REPO2,
    POLICY_JSON: POLICY,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
  };
  const round2 = (n: number): number | null => {
    // Taken as snapshot() takes them, so this repo adds nothing to the test
    // session's snapshot ledger that the first repo's rounds are checked against.
    const snap = review(["--snapshot"], { ...BASE_ENV, CODEX_REVIEW_REPO: REPO2 }).out.replace(/\n+$/, "");
    appendFileSync(`${REPO2}/gamma.txt`, `round ${n} edit\n`);
    return review(["--since", snap], env2).rc;
  };
  rcIs("the first repo's loop runs to its ceiling", 0, ceilRound(2));
  for (const n of upTo(3, MAX)) ceilRound(n);
  rcIs("the second repo's first fix round is round 2, not past the ceiling", 0, round2(2));
  for (const n of upTo(3, MAX - 1)) round2(n);
  rcIs("and its own last round is allowed", 0, round2(MAX));
  rcIs("the round past it is refused like any other", 5, round2(MAX + 1));
  rcIs("the first repo is still at its own ceiling", 5, ceilRound(MAX + 1));
});

// ── Round 1 is unchanged ──────────────────────────────────────────────
//
// The two-arg form is what every round-1 review and every existing caller uses;
// adding the incremental modes must not have moved it.
test("round 1 is unchanged", () => {
  g("add", "-A");
  g("commit", "-qm", "second");
  const r = runReview(["HEAD~1", "HEAD"]);
  rcIs("the two-arg full review still works", 0, r.rc);
  const SEEN_TEXT = seen();
  has("the full review carries the committed range", "CHANGED FILES (committed range)", SEEN_TEXT);
  lacks("the full review is not framed as a follow-up", "FOLLOW-UP ROUND", SEEN_TEXT);
});

// ── A repeated full review is a round, never a new loop ───────────────
//
// A full review used to reset the loop's counter, so a full retry of the
// SAME change bought four more rounds and another final pass: the ceiling
// bounded nothing. One owner's implementation task is one loop now; a second
// full review spends a round like a --since does, and a genuinely new change
// starts in a new owning thread with its own counter.
function fullReview(env: NodeJS.ProcessEnv = {}): Result {
  return review(["HEAD~1", "HEAD"], {
    ...BASE_ENV,
    CODE_REVIEW_ROUND_STATE_DIR: CEIL_STATE,
    CLAUDE_CODE_SESSION_ID: "ceiling-test",
    CODEX_REVIEW_REPO: REPO,
    POLICY_JSON: POLICY,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
    ...env,
  });
}
test("a repeated full review spends a round and never resets the loop", () => {
  rmSync(CEIL_STATE, { recursive: true, force: true });
  rcIs("the first full review is round 1", 0, fullReview().rc);
  const retry = fullReview();
  rcIs("a full retry of the same loop runs", 0, retry.rc);
  has("and is counted as round 2", `round 2 of at most ${MAX}`, retry.err);
  rcIs("so the next follow-up is round 3", 0, ceilRound(3));
  for (const n of upTo(4, MAX)) rcIs(`and round ${n}`, 0, ceilRound(n));
  rcIs("and the round past the ceiling is refused, as without the retry", 5, ceilRound(MAX + 1));
  writeFileSync(SEEN, "");
  const again = fullReview();
  rcIs("a full review cannot renew a spent budget", 5, again.rc);
  has("and says the full review is not a new loop", "does not start a new loop", again.err);
  eq("the refused full review spends no vendor call", "", seen());
  rcIs("the one final review is still available", 0, finalRound("after a refused full review").rc);
});

test("a full review the chain never answered spends nothing; one it answered is round 1", () => {
  const dir = `${TMP}/unanswered-rounds`;
  const dead = `${TMP}/dead-vendor.sh`;
  exe(dead, "#!/usr/bin/env bash\nexit 1\n");
  const env = {
    CODE_REVIEW_ROUND_STATE_DIR: dir,
    CLAUDE_CODE_SESSION_ID: "unanswered",
    CODEX_BIN: dead,
    GROK_BIN: dead,
  };
  rcIs("a dead chain fails the review", 1, fullReview(env).rc);
  const ok = fullReview({ CODE_REVIEW_ROUND_STATE_DIR: dir, CLAUDE_CODE_SESSION_ID: "unanswered" });
  rcIs("the retry after a dead chain runs", 0, ok.rc);
  lacks("and is still round 1", "round 2", ok.err);
});

test("the counters are durable under the owner's thread cache and carry a /tmp counter's spend", () => {
  const home = `${TMP}/durable-home`;
  const owner = `durable-owner-${process.pid}`;
  const env = {
    ...BASE_ENV,
    HOME: home,
    CODE_REVIEW_ROUND_STATE_DIR: "",
    CLAUDE_CODE_SESSION_ID: "",
    CODE_REVIEW_LOOP_ID: owner,
    CODEX_REVIEW_REPO: REPO,
    POLICY_JSON: POLICY,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
  };
  const legacyDir = "/tmp/code-review-rounds";
  // The key code-review.ts has always used: loop-<sha256(owner)>-<repo hash>.
  const sid = `loop-${createHash("sha256").update(owner).digest("hex")}`;
  const key = `${sid}-${createHash("sha256").update(realpathSync(REPO)).digest("hex").slice(0, 12)}`;
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(`${legacyDir}/${key}`, `${MAX - 2}\n`);
  try {
    const snap = review(["--snapshot"], env).out.trim();
    appendFileSync(`${REPO}/alpha.txt`, "durable edit\n");
    const r = review(["--since", snap], env);
    rcIs("a /tmp counter at MAX - 2 makes the next follow-up the last round", 0, r.rc);
    has("and says so", `round ${MAX} of at most ${MAX}`, r.err);
    const durable = `${home}/.cache/workbench/threads/${owner}/review-rounds/${key}`;
    eq("the spend is written durably under the owner", String(MAX - 1), readFileSync(durable, "utf8").trim());
    rmSync(`${legacyDir}/${key}`, { force: true });
    const snap2 = review(["--snapshot"], env).out.trim();
    appendFileSync(`${REPO}/alpha.txt`, "durable edit 2\n");
    rcIs(
      `with /tmp cleared (a reboot) the durable counter still refuses round ${MAX + 1}`,
      5,
      review(["--since", snap2], env).rc,
    );

    writeFileSync(durable, "garbage\n");
    const snap3 = review(["--snapshot"], env).out.trim();
    appendFileSync(`${REPO}/alpha.txt`, "durable edit 3\n");
    const corrupt = review(["--since", snap3, "--final"], env);
    rcIs("an unreadable counter is spent, never zero", 5, corrupt.rc);
    has("and says why", "unreadable", corrupt.err);

    // A registered audit whose counter vanished is spent too — even with an
    // older /tmp counter still on disk, which is behind what was spent since.
    rmSync(durable, { force: true });
    writeFileSync(`${legacyDir}/${key}`, "1\n");
    const state = `${home}/.cache/workbench/threads/${owner}/review.json`;
    writeFileSync(
      state,
      JSON.stringify({
        version: 1,
        owner,
        repos: {
          [realpathSync(REPO)]: {
            required: true,
            base: "",
            scope: "",
            report: null,
            registeredAt: "",
            spendInit: { build: true, qa: true },
          },
        },
      }),
    );
    const snap4 = review(["--snapshot"], env).out.trim();
    appendFileSync(`${REPO}/alpha.txt`, "durable edit 4\n");
    const missing = review(["--since", snap4], env);
    rcIs("a counter missing after the audit registered one is spent", 5, missing.rc);
    has("and says why", "missing although this audit registered one", missing.err);
  } finally {
    rmSync(`${legacyDir}/${key}`, { force: true });
  }
});

// ── Receipt mode: one framed reply, split before the finding parser ────
const RESULT = `${TMP}/result.json`;
const ITEMS = `${TMP}/items.json`;
writeFileSync(
  ITEMS,
  JSON.stringify({
    items: [
      { id: "E1", text: "entry point a.ts" },
      { id: "C1", text: "claim x" },
    ],
  }),
);
function framed(reply: string, extra: NodeJS.ProcessEnv = {}, args = ["HEAD~1", "HEAD"]): Result & { result: string } {
  const stub = `${TMP}/framed-${createHash("sha256").update(reply).digest("hex").slice(0, 8)}.sh`;
  writeFileSync(`${stub}.reply`, reply);
  exe(stub, `#!/usr/bin/env bash\ncat > ${shq(SEEN)}\ncat ${shq(`${stub}.reply`)}\n`);
  rmSync(RESULT, { force: true });
  const r = runReview(args, {
    CODEX_BIN: stub,
    GROK_BIN: stub,
    CODE_REVIEW_RESULT_FILE: RESULT,
    CODE_REVIEW_COVERAGE_FILE: ITEMS,
    ...extra,
  });
  return { ...r, result: existsSync(RESULT) ? readFileSync(RESULT, "utf8") : "" };
}
const frame = (obj: unknown, pre = "", post = ""): string =>
  `${pre}BEGIN_REVIEW_V1\n${typeof obj === "string" ? obj : JSON.stringify(obj)}\nEND_REVIEW_V1\n${post}`;
const cov = [
  { id: "E1", status: "checked", evidence: ["a.ts:1 [must-fix] text inside evidence is not a finding"] },
  { id: "C1", status: "unchecked", evidence: ["NO_FINDINGS appears here too"] },
];

test("receipt mode: a clean frame is a clean review, and the result records coverage", () => {
  const r = framed(frame({ findings: "NO_FINDINGS", coverage: cov }, "[must-fix] narration before the frame\n"));
  rcIs("a clean frame exits 0", 0, r.rc);
  eq("stdout stays triage lines only — empty on a clean review", "", r.out);
  has("the reviewer was asked for the frame", "BEGIN_REVIEW_V1", seen());
  has("and given the coverage items", "- E1: entry point a.ts", seen());
  const res = JSON.parse(r.result);
  eq("no finding is read from the evidence or the narration", 0, res.findings.length);
  eq("the coverage is recorded", "checked,unchecked", res.coverage.map((c: { status: string }) => c.status).join(","));
  has("with the answering vendor", "codex/", res.vendor);
});

test("receipt mode: findings come only from the findings field", () => {
  const r = framed(frame({ findings: "[must-fix] a.ts:1: broken — fix — crash\n[nit] tidy", coverage: cov }));
  rcIs("findings exit 0", 0, r.rc);
  eq("stdout carries exactly the two lines", "[must-fix] a.ts:1: broken — fix — crash\n[nit] tidy\n", r.out);
  eq("the result carries them too", 2, JSON.parse(r.result).findings.length);
});

test("receipt mode: a primary that empties the temp folder mid-review leaves the backup's verdict recorded", () => {
  // validate.ts keeps the result file in a folder of its own under the temp
  // folder; a wipe of that folder during Codex's run took it with the prompt and
  // the answer, so Grok's verdict was read and then lost writing the result.
  const dir = `${TMP}/receipt-wipe`;
  mkdirSync(`${dir}/validate-review-x`, { recursive: true });
  const result = `${dir}/validate-review-x/result.json`;
  const wipe = `${TMP}/receipt-wipe-codex.sh`;
  exe(
    wipe,
    `#!/usr/bin/env bash\ncase "$TMPDIR" in ${shq(dir)}) rm -rf "$TMPDIR"/* || exit 98 ;; *) exit 99 ;; esac\necho NO_FINDINGS\n`,
  );
  const grok = `${TMP}/receipt-wipe-grok.sh`;
  writeFileSync(`${grok}.reply`, `${JSON.stringify({ text: frame({ findings: "NO_FINDINGS", coverage: cov }) })}\n`);
  exe(grok, `#!/usr/bin/env bash\ncat ${shq(`${grok}.reply`)}\n`);
  const r = runReview(["HEAD~1", "HEAD"], {
    TMPDIR: dir,
    CODEX_BIN: wipe,
    GROK_BIN: grok,
    CODE_REVIEW_RESULT_FILE: result,
    CODE_REVIEW_COVERAGE_FILE: ITEMS,
  });
  assert.equal(r.rc, 0, r.err);
  assert.match(r.err, /codex's working files were removed mid-run/);
  assert.match(r.err, /answered: grok/);
  assert.ok(existsSync(result), `the result was recorded: ${r.err}`);
  assert.match(JSON.parse(readFileSync(result, "utf8")).vendor, /^grok\//);
});

test("receipt mode: Grok's concatenated narration cannot hide a valid final frame", () => {
  const before = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "frame transport regression\n");
  const r = framed(frame({ findings: "NO_FINDINGS", coverage: cov }, "I'll read the files.", "All done."), {}, [
    "--since",
    before,
  ]);
  assert.equal(r.rc, 0, `a final frame glued to narration is still a completed review: ${r.err}`);
  eq("narration is not reported as findings", 0, JSON.parse(r.result).findings.length);
});

test("receipt mode: a malformed frame is not a review", () => {
  for (const [name, reply] of [
    ["no frame (the old triage format)", "NO_FINDINGS\n"],
    [
      "two frames glued to narration",
      frame({ findings: "NO_FINDINGS", coverage: cov }, "Reading.") +
        frame({ findings: "NO_FINDINGS", coverage: cov }, "Done."),
    ],
    [
      "two frames",
      frame({ findings: "NO_FINDINGS", coverage: cov }) + frame({ findings: "NO_FINDINGS", coverage: cov }),
    ],
    ["a duplicate key", frame(`{"findings":"NO_FINDINGS","findings":"[nit] x","coverage":${JSON.stringify(cov)}}`)],
    [
      "an unknown item",
      frame({ findings: "NO_FINDINGS", coverage: [...cov, { id: "Z9", status: "checked", evidence: [] }] }),
    ],
    ["a missing item", frame({ findings: "NO_FINDINGS", coverage: [cov[0]] })],
    ["a bad status", frame({ findings: "NO_FINDINGS", coverage: [cov[0], { ...cov[1], status: "maybe" }] })],
    ["an extra key", frame({ findings: "NO_FINDINGS", coverage: cov, note: "x" })],
    ["empty findings", frame({ findings: "", coverage: cov })],
    ["narration as findings", frame({ findings: "Reading the files", coverage: cov })],
    ["a sentinel beside a finding", frame({ findings: "NO_FINDINGS\n[nit] x", coverage: cov })],
    [
      "over 64 KiB",
      frame({ findings: "NO_FINDINGS", coverage: [cov[0], { ...cov[1], evidence: Array(40).fill("x".repeat(3000)) }] }),
    ],
  ] as const) {
    const r = framed(reply);
    rcIs(`${name}: not a review`, 1, r.rc);
    eq(`${name}: no result is written`, "", r.result);
    eq(`${name}: nothing on stdout`, "", r.out);
  }
});

test("receipt mode: a finding glued onto the closing marker cannot grant approval", () => {
  const before = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "closing marker regression\n");
  const reply = frame({ findings: "NO_FINDINGS", coverage: cov }).replace(
    "END_REVIEW_V1\n",
    "END_REVIEW_V1[must-fix] alpha.txt:1: defect\n",
  );
  const r = framed(reply, {}, ["--since", before]);
  assert.equal(r.rc, 1, "a glued trailing finding must reject the frame");
  assert.equal(r.result, "", "a rejected frame grants no receipt");
});

// ── The blast-radius pack reaches the reviewer ────────────────────────

// Every case below is its OWN fix loop, not a fifth round of one, so each gets a
// fresh round counter. Sharing the ceiling budget with the sections above made
// these fail with exit 5 for a reason that has nothing to do with the pack.
const PACK_ROUNDS = `${TMP}/pack-rounds`;
function packReview(args: string[], packer?: string, extra: NodeJS.ProcessEnv = {}): Result {
  rmSync(PACK_ROUNDS, { recursive: true, force: true });
  return review(args, {
    ...BASE_ENV,
    ...(packer !== undefined ? { CODE_REVIEW_BLAST_RADIUS: packer } : {}),
    CODE_REVIEW_ROUND_STATE_DIR: PACK_ROUNDS,
    CODEX_REVIEW_REPO: REPO,
    POLICY_JSON: POLICY,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
    ...extra,
  });
}

test("the blast-radius pack reaches the reviewer", () => {
  // Everything above this point edits .txt files, so the pack is empty for all of
  // it — which is itself the first assertion: a change in no packable language
  // must not put an empty heading in front of the reviewer.
  lacks("a .txt-only change carries no pack", "BLAST RADIUS", seen());

  // A .ts change with a real caller in another file. This is the finding class the
  // pack exists for: the caller lives in a file the diff never mentions.
  mkdirSync(`${REPO}/pack`, { recursive: true });
  writeFileSync(`${REPO}/pack/api.ts`, "export function packedThing() {\n  return 1\n}\n");
  writeFileSync(`${REPO}/pack/consumer.ts`, "import { packedThing } from './api'\nexport const used = packedThing()\n");
  g("add", "pack");
  g("commit", "-qm", "pack-fixture");

  const SNAP_PACK = snapshot();
  writeFileSync(`${REPO}/pack/api.ts`, "export function packedThing() {\n  return 2\n}\n");
  let r = packReview(["--since", SNAP_PACK]);
  rcIs("a .ts change reviews normally with a pack attached", 0, r.rc);
  let SEEN_TEXT = seen();
  has("the pack reaches the reviewer", "BLAST RADIUS", SEEN_TEXT);
  has("the pack names the changed symbol", "packedThing", SEEN_TEXT);
  has("the pack names the caller the diff never shows", "pack/consumer.ts", SEEN_TEXT);
  // Order matters: the pack is context for the diff, so it must arrive before it.
  const lines = SEEN_TEXT.split("\n");
  const packAt = lines.findIndex((l) => l.includes("BLAST RADIUS"));
  const diffAt = lines.findIndex((l) => l.startsWith("DIFF:"));
  assert.ok(
    packAt >= 0 && diffAt >= 0 && packAt < diffAt,
    `the pack sits between the file list and DIFF: — pack at '${packAt + 1}', DIFF at '${diffAt + 1}'`,
  );

  // A follow-up round packs only ITS files. Re-packing the settled ones would put
  // back exactly the code `--since` exists to keep out.
  const SNAP_SCOPE = snapshot();
  writeFileSync(`${REPO}/pack/later.ts`, "export function laterThing() {\n  return 3\n}\n");
  r = packReview(["--since", SNAP_SCOPE]);
  rcIs("the follow-up round reviews the new file", 0, r.rc);
  SEEN_TEXT = seen();
  has("the follow-up pack names this round's symbol", "laterThing", SEEN_TEXT);
  eq(
    "the follow-up pack does NOT re-pack the settled file",
    0,
    SEEN_TEXT.split("\n").filter((l) => l === "pack/api.ts").length,
  );

  g("add", "pack");
  g("commit", "-qm", "pack-second");
});

// ── The pack fails open ───────────────────────────────────────────────
//
// Unknown callers are not a defect, so a packer that is missing or broken costs
// the review its extra context and NOTHING else. A packer failure that took a
// real review down would be strictly worse than having no packer.
test("the pack fails open", () => {
  const SNAP_MISSING = snapshot();
  writeFileSync(`${REPO}/pack/api.ts`, "export function packedThing() {\n  return 4\n}\n");
  let r = packReview(["--since", SNAP_MISSING], `${TMP}/definitely-not-here.ts`);
  rcIs("a missing packer still reviews", 0, r.rc);
  let SEEN_TEXT = seen();
  has("a missing packer still sends the diff", "DIFF:", SEEN_TEXT);
  lacks("a missing packer sends no pack", "BLAST RADIUS", SEEN_TEXT);
  has("a missing packer says so on stderr", "no blast-radius packer", r.err);

  const BROKEN = `${TMP}/broken-packer.ts`;
  writeFileSync(BROKEN, 'process.stderr.write("packer broke\\n");\nprocess.exitCode = 2;\n');
  const SNAP_BROKEN = snapshot();
  writeFileSync(`${REPO}/pack/api.ts`, "export function packedThing() {\n  return 5\n}\n");
  r = packReview(["--since", SNAP_BROKEN], BROKEN);
  rcIs("a packer exiting 2 still reviews", 0, r.rc);
  has("a packer exiting 2 still sends the diff", "DIFF:", seen());
  has("a packer exiting 2 says so on stderr", "exited 2", r.err);

  // A packer that prints nothing (nothing to say about this change) must not leave
  // an empty heading behind.
  const QUIET = `${TMP}/quiet-packer.ts`;
  writeFileSync(QUIET, "process.exitCode = 0;\n");
  const SNAP_QUIET = snapshot();
  writeFileSync(`${REPO}/pack/api.ts`, "export function packedThing() {\n  return 6\n}\n");
  r = packReview(["--since", SNAP_QUIET], QUIET);
  rcIs("an empty pack still reviews", 0, r.rc);
  SEEN_TEXT = seen();
  lacks("an empty pack leaves no heading", "BLAST RADIUS", SEEN_TEXT);
});

// ── The packer's cap holds against a packer that ignores TERM ─────────
//
// The cap is what keeps a stuck packer from holding the review; TERM alone
// waited on one that ignored it for as long as it chose to run.
test("a packer that ignores TERM is KILLed at its cap, and the review goes on", () => {
  const STUCK = `${TMP}/stuck-packer.ts`;
  writeFileSync(STUCK, 'process.on("SIGTERM", () => {});\nsetTimeout(() => {}, 12_000);\n');
  const SNAP_STUCK = snapshot();
  writeFileSync(`${REPO}/pack/api.ts`, "export function packedThing() {\n  return 7\n}\n");
  const start = Date.now();
  const r = packReview(["--since", SNAP_STUCK], STUCK, { CODE_REVIEW_BLAST_RADIUS_TIMEOUT_S: "1" });
  const elapsed = (Date.now() - start) / 1000;
  rcIs("a stuck packer still reviews", 0, r.rc);
  has("a stuck packer is reported as a timeout", "packer timed out after 1s", r.err);
  assert.ok(elapsed < 10, `a TERM-ignoring packer held the review ${elapsed}s past its 1s cap`);
});

// ── The range-mode pack gets ONE diff, not a concatenation ────────────
//
// The review body glues `base..head` onto `HEAD..working-tree`. For a file
// touched in BOTH, the committed hunks' new-side line numbers index the HEAD
// version while the packer parses the WORKING TREE — so a working-tree insertion
// above them shifts every committed coordinate and the lookup lands somewhere
// else entirely. The symbol that actually changed is then never named, and its
// callers never reach the reviewer: a pack that is confidently about the wrong
// code.
//
// The fixture makes the miss total rather than partial. The committed edit is
// ADD-ONLY, so there is no removed line for the old-side text match to rescue it
// with, and the working tree then prepends 40 lines.
test("the range-mode pack gets ONE diff, not a concatenation", () => {
  mkdirSync(`${REPO}/skew`, { recursive: true });
  let api = "";
  for (let i = 1; i <= 5; i++) api += `export const base${String(i).padStart(2, "0")} = ${i}\n`;
  api += "export function deepSymbol() {\n  return 1\n}\n";
  api += "export function tailSymbol() {\n  return 2\n}\n";
  writeFileSync(`${REPO}/skew/api.ts`, api);
  writeFileSync(`${REPO}/skew/consumer.ts`, "import { deepSymbol } from './api'\nexport const used = deepSymbol()\n");
  g("add", "skew");
  g("commit", "-qm", "skew-base");
  const SKEW_BASE = g("rev-parse", "HEAD");

  const s = readFileSync(`${REPO}/skew/api.ts`, "utf8");
  writeFileSync(`${REPO}/skew/api.ts`, s.replaceAll("  return 1\n", "  const extra = 42\n  return 1\n"));
  g("add", "skew/api.ts");
  g("commit", "-qm", "skew-insert");

  let pad = "";
  for (let i = 1; i <= 40; i++) pad += `export const newpad${String(i).padStart(2, "0")} = ${i}\n`;
  writeFileSync(`${REPO}/skew/api.ts`, pad + readFileSync(`${REPO}/skew/api.ts`, "utf8"));

  const r = packReview([SKEW_BASE, "HEAD"]);
  rcIs("a range with committed+uncommitted work reviews", 0, r.rc);
  const SEEN_TEXT = seen();
  has("the pack names the symbol the committed hunk changed", "deepSymbol — callers:", SEEN_TEXT);
  has("and its caller, which the diff never shows", "skew/consumer.ts", SEEN_TEXT);

  g("checkout", "-q", "--", "skew/api.ts");
});

// ── The packer is bounded, and its stderr is not swallowed ────────────
//
// "Fail open" has to include failing to FINISH: optional context that hangs is
// blocking the review it was only meant to enrich.
test("the packer is bounded, and its stderr is not swallowed", () => {
  const HANG = `${TMP}/hanging-packer.ts`;
  writeFileSync(HANG, "setTimeout(() => {}, 30_000);\n");
  const SNAP_HANG = snapshot();
  writeFileSync(`${REPO}/pack/api.ts`, "export function packedThing() {\n  return 8\n}\n");
  const start = Date.now();
  let r = packReview(["--since", SNAP_HANG], HANG, { CODE_REVIEW_BLAST_RADIUS_TIMEOUT_S: "2" });
  const elapsed = Math.floor((Date.now() - start) / 1000);
  rcIs("a hanging packer still reviews", 0, r.rc);
  assert.ok(elapsed < 20, `the packer timeout is enforced — took ${elapsed}s`);
  has("the timeout says so", "timed out", r.err);
  has("and the diff still reached the reviewer", "DIFF:", seen());

  // A packer that WARNs (a parser that fell back to regex, say) must have that
  // warning reach a human. Dropping it makes a degraded pack look like a good one.
  const NOISY = `${TMP}/noisy-packer.ts`;
  writeFileSync(
    NOISY,
    'process.stderr.write("blast-radius: WARN the parser fell back to regex\\n");\nprocess.stdout.write("BLAST RADIUS\\nnoisy/file.ts\\n");\n',
  );
  const SNAP_NOISY = snapshot();
  writeFileSync(`${REPO}/pack/api.ts`, "export function packedThing() {\n  return 9\n}\n");
  r = packReview(["--since", SNAP_NOISY], NOISY);
  rcIs("a warning packer still reviews", 0, r.rc);
  has("the packer's warning reaches stderr", "fell back to regex", r.err);
  has("and its pack still reaches the reviewer", "BLAST RADIUS", seen());
});

// ── --fixture gets no pack ────────────────────────────────────────────
//
// There is no working tree behind a fixture directory, so there is nothing to
// compute a blast radius from.
test("--fixture gets no pack; the two-arg full review carries one", () => {
  const FIXTURE = `${TMP}/fixture`;
  mkdirSync(FIXTURE, { recursive: true });
  writeFileSync(`${FIXTURE}/thing.ts`, "export function fixtureThing() {\n  return 1\n}\n");
  let r = packReview(["--fixture", FIXTURE]);
  rcIs("a fixture review still works", 0, r.rc);
  let SEEN_TEXT = seen();
  has("the fixture files reach the reviewer", "fixtureThing", SEEN_TEXT);
  lacks("a fixture review carries no pack", "BLAST RADIUS", SEEN_TEXT);

  // ── The two-arg full review carries a pack too ──
  g("add", "pack");
  g("commit", "-qm", "pack-third");
  writeFileSync(`${REPO}/pack/api.ts`, "export function packedThing() {\n  return 7\n}\n");
  g("add", "pack/api.ts");
  g("commit", "-qm", "pack-fourth");
  r = packReview(["HEAD~1", "HEAD"]);
  rcIs("the two-arg full review still works with a pack", 0, r.rc);
  SEEN_TEXT = seen();
  has("the full review carries the pack", "BLAST RADIUS", SEEN_TEXT);
  has("the full review's pack names the caller", "pack/consumer.ts", SEEN_TEXT);
  has("the full review still carries the committed range", "CHANGED FILES (committed range)", SEEN_TEXT);
});

// ── A name git would C-quote reaches the reviewer and the pack ─────────
// Without -z, `ls-files --others` prints `"caf\303\251.ts"`, and
// `diff --no-index` on that missing path drops the file from the reviewed diff;
// a name holding a newline split into two records on its way to the packer.
test("an untracked file with a quoted name is in the reviewed diff and the pack", () => {
  writeFileSync(`${REPO}/pack/café.ts`, "export function cafeThing() {\n  return 1\n}\n");
  writeFileSync(`${REPO}/pack/nl\nname.ts`, "export function newlineThing() {\n  return 2\n}\n");
  try {
    const r = packReview(["HEAD", "HEAD"]);
    rcIs("the review of an untracked quoted name runs", 0, r.rc);
    const SEEN_TEXT = seen();
    has("the file list names the file as it is on disk", "pack/café.ts", SEEN_TEXT);
    has("the untracked file's body is in the reviewed diff", "return 1", SEEN_TEXT);
    // The pack alone: both symbols are in the diff body too.
    const PACK = SEEN_TEXT.slice(SEEN_TEXT.indexOf("BLAST RADIUS"), SEEN_TEXT.indexOf("\nDIFF:"));
    has("the pack names its symbol", "cafeThing —", PACK);
    has("a name holding a newline reaches the pack as one file", "newlineThing —", PACK);
  } finally {
    rmSync(`${REPO}/pack/café.ts`, { force: true });
    rmSync(`${REPO}/pack/nl\nname.ts`, { force: true });
  }
});

// ── Companion worktrees: the other half of a cross-repo change ──
// A change reviewed from the product repo had the reviewer read the LANDED
// workbench for the workbench half — findings about code the active worktree
// had already changed.
test("companion worktrees reach the reviewer, named with their branch; a non-repo is refused", () => {
  const COMP = `${TMP}/companion`;
  mkdirSync(COMP, { recursive: true });
  const gc = (...args: string[]) => spawnSync("git", ["-C", COMP, ...args], { encoding: "utf8" });
  gc("init", "-q", "-b", "t3/companion-half", ".");
  gc("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "c");
  writeFileSync(`${REPO}/companion-subject.txt`, "under review\n");
  g("add", "companion-subject.txt");
  g("commit", "-qm", "companion subject");
  let r = runReview(["HEAD~1", "HEAD"], { CODEX_REVIEW_COMPANIONS: COMP });
  rcIs("a review with a companion still works", 0, r.rc);
  const SEEN_TEXT = seen();
  has("the prompt names the companion section", "COMPANION WORKTREES", SEEN_TEXT);
  has("the prompt names the companion path", COMP, SEEN_TEXT);
  has("the prompt names the companion branch", "t3/companion-half", SEEN_TEXT);
  has("the prompt says to read it, not the landed checkout", "which does not carry this change yet", SEEN_TEXT);

  r = runReview(["HEAD~1", "HEAD"], { CODEX_REVIEW_COMPANIONS: `${TMP}/no-such-worktree` });
  rcIs("a companion that is not a git repo is refused", 2, r.rc);
  has("the refusal names the path", `${TMP}/no-such-worktree`, r.err);
});

// ── No repo anywhere: a one-line failure, never the script's own checkout ──
// A cwd outside any repo must not fall back to the folder above the script —
// the main checkout, the tree a session never touched.
test("no repo anywhere: a one-line failure", (t) => {
  if (spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: TMP, stdio: "ignore" }).status === 0) {
    t.skip(`${TMP} is inside a git checkout; skipping the no-repo case`);
    return;
  }
  const env: NodeJS.ProcessEnv = { ...BASE_ENV };
  delete env.CODEX_REVIEW_REPO;
  let r = review(["HEAD~1", "HEAD"], env, TMP);
  rcIs("outside any repo with no CODEX_REVIEW_REPO: exit 2", 2, r.rc);
  has("and the line names the cause", "code-review: not inside a git repository", r.err);
  // --fixture reads a directory, not a repo, so it runs from anywhere; the
  // usage line likewise. Neither may die on the repo check first.
  r = review([], env, TMP);
  rcIs("usage outside any repo is still the usage line", 2, r.rc);
  has("and prints it", "Usage:", r.err);
  lacks("not the repo error", "not inside a git repository", r.err);
  mkdirSync(`${TMP}/fixture-norepo`, { recursive: true });
  writeFileSync(`${TMP}/fixture-norepo/thing.ts`, "export function norepoThing() {\n  return 1\n}\n");
  r = review(["--fixture", `${TMP}/fixture-norepo`], { ...env, CODEX_BIN: STUB, GROK_BIN: STUB }, TMP);
  rcIs("--fixture outside any repo still reviews the directory", 0, r.rc);
  lacks("and never hits the repo check", "not inside a git repository", r.err);
});

// ── The eval's free half finds the scripts one level above evals/ ─────
test("caller-contract.eval.ts --pack-only resolves the scripts from .agents/skills/review/evals/", () => {
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", join(SCRIPT_DIR, "evals/caller-contract.eval.ts"), "--pack-only"],
    { encoding: "utf8", timeout: CHILD_LIMIT_MS },
  );
  rcIs("caller-contract.eval.ts --pack-only resolves the scripts from .agents/skills/review/evals/", 0, r.status);
});

// The loop skills run this program by path, without `node`, so it must stay
// executable and its shebang must run it.
test("invoked directly by path, the program runs", () => {
  const r = spawnSync(REVIEW, [], { encoding: "utf8" });
  assert.equal(r.error, undefined, `direct invocation failed to start: ${r.error?.message}`);
  assert.equal(r.status, 2, `no arguments is a usage error — got ${r.status}`);
  assert.match(r.stderr, /Usage: /);
});

// ── A finding glued onto narration is kept, not dropped ───────────────────────
//
// The salvage rule had no test. Both review entry points now read answers
// through policy-chain.ts's salvageTriageLine; this pins code-review's side of
// that shared reading.
test("a prefixed finding and a prefixed sentinel are salvaged", () => {
  const glued = `${TMP}/glued.sh`;
  exe(
    glued,
    `#!/usr/bin/env bash\ncat >/dev/null\nprintf 'Reading alpha [first] now.[should-fix] alpha.txt:1: first\\n[nit] beta.txt:2: second\\n'\n`,
  );
  const fixture = join(SCRIPT_DIR, "tests/fixtures/planted-bugs");
  const env = { ...BASE_ENV, POLICY_JSON: POLICY, CODEX_BIN: glued, GROK_BIN: glued };
  const r = review(["--fixture", fixture], env);
  rcIs("a review with a salvaged finding", 0, r.rc);
  eq("both findings reach stdout", "[should-fix] alpha.txt:1: first\n[nit] beta.txt:2: second\n", r.out);
  has("the salvage is reported", "salvaged a triage marker from a prefixed line", r.err);
  const clean = `${TMP}/glued-clean.sh`;
  exe(clean, `#!/usr/bin/env bash\ncat >/dev/null\nprintf 'All read.NO_FINDINGS\\n'\n`);
  const c = review(["--fixture", fixture], { ...env, CODEX_BIN: clean, GROK_BIN: clean });
  rcIs("a prefixed sentinel is a clean review", 0, c.rc);
  eq("a clean review prints nothing", "", c.out);
});

// The plain shape test reads an answer as the parser does. A sentence that only
// names the sentinel once passed the shape test (a bare substring match), failed
// the parser, and the primary was re-asked twice while a healthy backup sat
// untried (Contextium v9.2.0 review).
test("a sentence that merely mentions the sentinel falls through to a working backup", () => {
  const prose = `${TMP}/prose-sentinel.sh`;
  exe(
    prose,
    `#!/usr/bin/env bash\ncat >/dev/null\nprintf 'I could not complete the audit and cannot return NO_FINDINGS\\n'\n`,
  );
  const good = `${TMP}/prose-backup.sh`;
  exe(good, `#!/usr/bin/env bash\ncat >/dev/null\nprintf '[nit] beta.txt:2: from the backup\\n'\n`);
  const fixture = join(SCRIPT_DIR, "tests/fixtures/planted-bugs");
  const r = review(["--fixture", fixture], { ...BASE_ENV, POLICY_JSON: POLICY, CODEX_BIN: prose, GROK_BIN: good });
  rcIs("the backup's review completes", 0, r.rc);
  eq("the backup's finding is the answer", "[nit] beta.txt:2: from the backup\n", r.out);
  has("answered by the backup", "1 finding(s) from grok", r.err);
});

/** A finding's id as audit-dedupe.ts findingId gives it: F and six hex digits of the normalised line. */
const fid = (line: string): string =>
  `F${createHash("sha256").update(line.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 6)}`;
test("receipt mode: a follow-up round is shown the findings still open", () => {
  const items = `${TMP}/open-items.json`;
  const OPEN1 = "[must-fix] alpha.txt:1: still wrong — x — y";
  writeFileSync(items, JSON.stringify({ items: [{ id: "E1", text: "e" }], openFindings: [OPEN1] }));
  const snap = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "open findings edit\n");
  const stub = `${TMP}/open-stub.sh`;
  const frame = JSON.stringify({
    findings: "NO_FINDINGS",
    coverage: [{ id: "E1", status: "checked", evidence: ["r"] }],
    verdicts: [{ id: fid(OPEN1), verdict: "fixed", evidence: "alpha.txt:1 now right" }],
  });
  writeFileSync(`${TMP}/open.frame`, `BEGIN_REVIEW_V1\n${frame}\nEND_REVIEW_V1\n`);
  exe(stub, `#!/usr/bin/env bash\ncat > ${shq(SEEN)}\ncat ${shq(`${TMP}/open.frame`)}\n`);
  const r = runReview(["--since", snap], {
    CODEX_BIN: stub,
    GROK_BIN: stub,
    CODE_REVIEW_RESULT_FILE: `${TMP}/open-result.json`,
    CODE_REVIEW_COVERAGE_FILE: items,
  });
  rcIs("the follow-up runs", 0, r.rc);
  has("the open finding is in the prompt", "EARLIER FINDINGS STILL OPEN", seen());
  has("verbatim, under its id", `${fid(OPEN1)}  [must-fix] alpha.txt:1: still wrong`, seen());
  has("and the reviewer is asked for one verdict each", '"verdict": "fixed" | "disproved" | "open"', seen());
  eq(
    "the result records the verdicts",
    "fixed",
    JSON.parse(readFileSync(`${TMP}/open-result.json`, "utf8")).verdicts[0].verdict,
  );
  // The result names what the prompt showed: a finding the round was shown and
  // did not re-raise is closed by the receipt, one it never saw stays open.
  eq(
    "the result records the open findings the prompt listed",
    JSON.stringify(["[must-fix] alpha.txt:1: still wrong — x — y"]),
    JSON.stringify(JSON.parse(readFileSync(`${TMP}/open-result.json`, "utf8")).shown),
  );
});

// The output cap limits NEW findings. Combined pieces can leave more than
// eight blockers open, and a round that re-reported only eight would close the
// ninth by leaving it out, so the open list is exempt from the cap.
test("receipt mode: findings still open are exempt from the output cap", () => {
  const items = `${TMP}/cap-items.json`;
  const open = Array.from({ length: 9 }, (_, i) => `[must-fix] alpha.txt:${(i + 1) * 100}: open ${i + 1} — x — y`);
  writeFileSync(items, JSON.stringify({ items: [{ id: "E1", text: "e" }], openFindings: open }));
  const snap = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "cap edit\n");
  const frame = JSON.stringify({
    findings: "[must-fix] alpha.txt:2: a new one — witness: a normal run → exit 1",
    coverage: [{ id: "E1", status: "checked", evidence: ["r"] }],
    verdicts: open.map((f) => ({ id: fid(f), verdict: "open", evidence: "still fails" })),
  });
  writeFileSync(`${TMP}/cap.frame`, `BEGIN_REVIEW_V1\n${frame}\nEND_REVIEW_V1\n`);
  const stub = `${TMP}/cap-stub.sh`;
  exe(stub, `#!/usr/bin/env bash\ncat > ${shq(SEEN)}\ncat ${shq(`${TMP}/cap.frame`)}\n`);
  const r = runReview(["--since", snap], {
    CODEX_BIN: stub,
    GROK_BIN: stub,
    CODE_REVIEW_RESULT_FILE: `${TMP}/cap-result.json`,
    CODE_REVIEW_COVERAGE_FILE: items,
  });
  rcIs("the follow-up runs", 0, r.rc);
  has("the cap counts new findings only", "at most 8 NEW findings", seen());
  has("the open list gets verdicts outside the cap", "so it never counts toward the cap", seen());
  const res = JSON.parse(readFileSync(`${TMP}/cap-result.json`, "utf8"));
  eq("the new finding is recorded", 1, res.findings.length);
  eq("the nine open findings were shown", 9, res.shown.length);
  eq("and all nine have a verdict", 9, res.verdicts.length);
});

// One follow-up round over a scratch edit, its reviewer answering <findings>
// (and <verdicts>) inside the receipt frame.
function followUp(
  name: string,
  open: string[],
  findings: string,
  o: {
    verdicts?: unknown;
    changeFiles?: string[];
    otherRepos?: unknown;
    openElsewhere?: string[];
    extra?: NodeJS.ProcessEnv;
    edit?: boolean;
  } = {},
  // verdicts: "omit" sends a frame with no verdicts key at all.
): Result {
  const items = `${TMP}/fu-${name}.json`;
  writeFileSync(
    items,
    JSON.stringify({
      items: [{ id: "E1", text: "e" }],
      openFindings: open,
      ...(o.changeFiles ? { changeFiles: o.changeFiles } : {}),
      ...(o.otherRepos ? { otherRepos: o.otherRepos } : {}),
      ...(o.openElsewhere ? { openElsewhere: o.openElsewhere } : {}),
    }),
  );
  const snap = snapshot();
  if (o.edit !== false) appendFileSync(`${REPO}/alpha.txt`, `follow-up ${name} edit\n`);
  const stub = `${TMP}/fu-${name}.sh`;
  const verdicts =
    o.verdicts ??
    (open.length > 0 ? open.map((f) => ({ id: fid(f), verdict: "open", evidence: "still fails" })) : undefined);
  const frame = JSON.stringify({
    findings,
    coverage: [{ id: "E1", status: "checked", evidence: ["r"] }],
    ...(verdicts === undefined || verdicts === "omit" ? {} : { verdicts }),
  });
  writeFileSync(`${TMP}/fu-${name}.frame`, `BEGIN_REVIEW_V1\n${frame}\nEND_REVIEW_V1\n`);
  exe(stub, `#!/usr/bin/env bash\ncat > ${shq(SEEN)}\ncat ${shq(`${TMP}/fu-${name}.frame`)}\n`);
  return runReview(["--since", snap], {
    CODEX_BIN: stub,
    GROK_BIN: stub,
    CODE_REVIEW_RESULT_FILE: `${TMP}/fu-${name}-result.json`,
    CODE_REVIEW_COVERAGE_FILE: items,
    ...o.extra,
  });
}
const fuResult = (name: string) => JSON.parse(readFileSync(`${TMP}/fu-${name}-result.json`, "utf8"));

// ── How a review's findings are sorted ──
// A must-fix or should-fix is a bug and holds the change; an [idea] never does
// and is recorded in the report, unless it may touch sending, money or
// deleting; a finding outside the build's change is another session's code
// unless it says how this change causes it.
test("ideas never hold the change, a held-topic idea does, and a finding outside the change needs its cause", () => {
  const lines = [
    "[idea] alpha.txt: show the count beside the total",
    "[idea] alpha.txt: resend the summary email when it bounces",
    "[must-fix] src/untouched.ts:10: an old corner — witness: a blank → a crash",
    "[must-fix] src/caller.ts:5: double-sends on retry — witness: a timeout → two sends — caused by alpha.txt:2",
    "[must-fix] src/other.ts:5: wrong — witness: x → y — caused by src/also-untouched.ts:3",
    "[must-fix] alpha.txt:1: wrong total — witness: 3 rows → 4",
    "[nit] src/untouched.ts:3: a name",
  ].join("\n");
  const r = followUp("sort", [], lines, { changeFiles: ["alpha.txt", "beta.txt"] });
  rcIs("the round completes", 0, r.rc);
  lacks("an idea is not a finding", "show the count beside the total", r.out);
  has(
    "an idea about sending is held as a should-fix",
    "[should-fix] alpha.txt: resend the summary email when it bounces (held:",
    r.out,
  );
  lacks("a finding outside the change with no cause is not this change's", "src/untouched.ts:10", r.out);
  has("a break this change causes in an untouched caller holds it", "src/caller.ts:5: double-sends", r.out);
  lacks("a cause outside the change does not count", "src/other.ts:5", r.out);
  has("a bug in the change holds it", "alpha.txt:1: wrong total", r.out);
  has("a nit passes as written", "[nit] src/untouched.ts:3", r.out);
  has("the note is named on stderr", "outside this build's change, noted: [must-fix] src/untouched.ts:10", r.err);
  const res = fuResult("sort");
  eq(
    "the result records the idea",
    JSON.stringify(["[idea] alpha.txt: show the count beside the total"]),
    JSON.stringify(res.ideas),
  );
  eq("and the two notes", 2, res.noted.length);
  eq("a round shown nothing records an empty shown list", "[]", JSON.stringify(res.shown));
  const blind = followUp(
    "sort-unknown",
    [],
    "[must-fix] src/untouched.ts:10: an old corner — witness: a blank → a crash",
  );
  has("with the build's change unknown, nothing is set aside", "src/untouched.ts:10", blind.out);
  const all = followUp("sort-clean", [], "[idea] alpha.txt: a clearer label", { changeFiles: ["alpha.txt"] });
  rcIs("ideas alone are a clean review", 0, all.rc);
  eq("with nothing on stdout", "", all.out);
  has("and say so", "ideas and notes only", all.err);
});

// ── A finding is read as the changed file it names ──
// A finding that cites a changed file by the end of its path must not be noted
// as another session's while the round approves.
test("a shortened path to a changed file holds the change and is printed in full", () => {
  const deep = "projects/x/specs/002-y/evidence/line-lengths.ts";
  const lines = [
    "[must-fix] evidence/line-lengths.ts:134: the job page is left out — witness: a → b",
    "[must-fix] src/index.ts:9: wrong total — witness: 3 rows → 4",
    "[must-fix] src/other.ts:5: an old corner — witness: x → y",
  ].join("\n");
  const r = followUp("short", [], lines, {
    changeFiles: ["alpha.txt", deep, "apps/a/src/index.ts", "apps/b/src/index.ts"],
  });
  rcIs("the round completes", 0, r.rc);
  const full = `[must-fix] ${deep}:134: the job page is left out — witness: a → b`;
  const both =
    "[must-fix] src/index.ts:9: wrong total — witness: 3 rows → 4 — the path fits several changed files: caused by apps/a/src/index.ts:9, caused by apps/b/src/index.ts:9";
  eq("one match is printed with the full path, several name each file", `${full}\n${both}\n`, r.out);
  const res = fuResult("short");
  eq("the result holds the same lines", JSON.stringify([full, both]), JSON.stringify(res.findings));
  eq(
    "only the untouched file with no cause is noted",
    JSON.stringify(["[must-fix] src/other.ts:5: an old corner — witness: x → y"]),
    JSON.stringify(res.noted),
  );
});

const OTHER_WT = "/w/trees/mcp-demo.example.tech-1a/7";
const otherRepos = {
  names: ["workbench"],
  repos: [
    { root: OTHER_WT, names: ["mcp-demo.example.tech-1a", "7", "mcp-demo.example.tech"], files: ["src/tools.ts"] },
  ],
  unread: [] as string[],
};
test("a finding in the build's other worktree holds this review, printed <worktree>::<path>", () => {
  const said = "sends twice — witness: a retry → two sends";
  const r = followUp("other", [], `[must-fix] mcp-demo.example.tech/src/tools.ts:146: ${said}`, {
    changeFiles: ["alpha.txt"],
    otherRepos,
  });
  rcIs("the round completes", 0, r.rc);
  eq("on stdout", `[must-fix] ${OTHER_WT}::src/tools.ts:146: ${said}\n`, r.out);
  const res = fuResult("other");
  eq(
    "in the result",
    JSON.stringify([`[must-fix] ${OTHER_WT}::src/tools.ts:146: ${said}`]),
    JSON.stringify(res.findings),
  );
  eq("and nothing is noted", "[]", JSON.stringify(res.noted));
  // Part of the build unread: a finding that fits nothing is kept, with why.
  const kept = followUp("unread", [], `[must-fix] src/tools.ts:146: ${said}`, {
    changeFiles: ["alpha.txt"],
    otherRepos: { ...otherRepos, repos: [], unread: ["the change in /w/x could not be read (no repo)"] },
  });
  has("it says what could not be read", "— kept open: the change in /w/x could not be read (no repo)", kept.out);
  const bad = followUp("other-bad", [], "NO_FINDINGS", { changeFiles: ["alpha.txt"], otherRepos: { repos: [{}] } });
  rcIs("a malformed list is a caller error, never read as one repo", 2, bad.rc);
  const moved = followUp("other-bad-open", [], "NO_FINDINGS", { openElsewhere: [1] as unknown as string[] });
  rcIs("so is a list of them that is not strings", 2, moved.rc);
});

test("an open finding in the other worktree is judged on the builder's evidence, though nothing changed here", () => {
  const OPEN1 = `[must-fix] ${OTHER_WT}::src/tools.ts:146: sends twice — witness: a retry → two sends`;
  const HERE = "[must-fix] alpha.txt:8: wrong — witness: x → y";
  const o = { changeFiles: ["alpha.txt"], otherRepos, openElsewhere: [OPEN1], edit: false };
  const stuck = followUp("other-stuck", [OPEN1, HERE], "NO_FINDINGS", o);
  rcIs("with no evidence and nothing changed the round ends without a call", 4, stuck.rc);
  has(
    "naming the finding and its worktree",
    `in another worktree of this build (${OTHER_WT}): ${fid(OPEN1)}`,
    stuck.err,
  );
  has("and what to supply", "--rebuttal <file>", stuck.err);
  lacks("a finding in this repo is not one", fid(HERE), stuck.err);
  const reb = `${TMP}/other-rebuttal.txt`;
  writeFileSync(reb, `${fid(OPEN1)}: the key is spent once now; tests/tools.test.ts retries\n`);
  const judged = followUp("other-judged", [OPEN1], "NO_FINDINGS", {
    ...o,
    verdicts: [{ id: fid(OPEN1), verdict: "fixed", evidence: "read the worktree" }],
    extra: { CODE_REVIEW_REBUTTAL_FILE: reb },
  });
  rcIs("the evidence round runs", 0, judged.rc);
  const where = "A path written <folder>::<path> is that path in another worktree of this build";
  has("the reviewer is told where the path is", where, seen());
  has(
    "and that the text is evidence of the fix",
    "the builder's evidence of the fix, or that it is not a bug: the key is spent once now",
    seen(),
  );
  eq("the verdict is recorded", "fixed", fuResult("other-judged").verdicts[0].verdict);
  followUp("other-none", [HERE], "NO_FINDINGS", { changeFiles: ["alpha.txt"], otherRepos });
  lacks("with no such finding listed the prompt says nothing of it", where, seen());
});

// ── A follow-up judges every open finding by its id ──
test("a follow-up must give each open finding exactly one verdict by its id", () => {
  const OPEN1 = "[must-fix] alpha.txt:7: reads the minutes as hours — witness: 2 h 1 min → 1";
  const none = followUp("vd-none", [OPEN1], "NO_FINDINGS", { verdicts: [] });
  assert.notEqual(none.rc, 0, "a frame with no verdict for a shown finding is not a review");
  has("and says which is missing", `verdicts omit ${fid(OPEN1)}`, none.err);
  const odd = followUp("vd-odd", [OPEN1], "NO_FINDINGS", {
    verdicts: [{ id: fid(OPEN1), verdict: "maybe", evidence: "x" }],
  });
  assert.notEqual(odd.rc, 0, "a verdict outside fixed, disproved and open is not a review");
  const missingKey = followUp("vd-key", [OPEN1], "NO_FINDINGS", { verdicts: "omit" });
  assert.notEqual(missingKey.rc, 0, "a frame without the verdicts key is not a review");
  const ok = followUp("vd-ok", [OPEN1], "NO_FINDINGS", {
    verdicts: [
      { id: fid(OPEN1), verdict: "disproved", evidence: "the input names both units; 2 h stays 2" },
    ],
  });
  rcIs("one verdict each is a review", 0, ok.rc);
  eq("and is recorded", "disproved", fuResult("vd-ok").verdicts[0].verdict);
});

// ── Another session's work merged in is not this build's ──
// A trunk merge counts as an integration only when it moves a covered file; one
// that moves none must not carry other sessions' work into the next round's diff.
test("a follow-up round leaves out files outside the build's change", () => {
  const items = `${TMP}/merged-items.json`;
  writeFileSync(
    items,
    JSON.stringify({ items: [{ id: "E1", text: "e" }], openFindings: [], changeFiles: ["alpha.txt"] }),
  );
  const snap = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "the build's own repair\n");
  appendFileSync(`${REPO}/beta.txt`, "another session's merged work\n");
  const stub = `${TMP}/merged-stub.sh`;
  const frame = JSON.stringify({
    findings: "NO_FINDINGS",
    coverage: [{ id: "E1", status: "checked", evidence: ["r"] }],
  });
  writeFileSync(`${TMP}/merged.frame`, `BEGIN_REVIEW_V1\n${frame}\nEND_REVIEW_V1\n`);
  exe(stub, `#!/usr/bin/env bash\ncat > ${shq(SEEN)}\ncat ${shq(`${TMP}/merged.frame`)}\n`);
  const r = runReview(["--since", snap], {
    CODEX_BIN: stub,
    GROK_BIN: stub,
    CODE_REVIEW_RESULT_FILE: `${TMP}/merged-result.json`,
    CODE_REVIEW_COVERAGE_FILE: items,
  });
  rcIs("the round runs", 0, r.rc);
  has("the build's repair reaches the reviewer", "the build's own repair", seen());
  lacks("the merged-in work does not", "another session's merged work", seen());
  has("and the build is told", "1 changed file(s) outside this build's change left out", r.err);
});

// ── The builder's evidence gets a review without a code change ─────────────
test("a rebuttal runs a round with no source change, and reaches the reviewer beside its finding", () => {
  const OPEN1 = "[must-fix] alpha.txt:8: a Unix-millisecond date sorts wrong — witness: 1785056400000 → 1970";
  const reb = `${TMP}/rebuttal.txt`;
  writeFileSync(
    reb,
    `${fid(OPEN1)}: the spec's supported inputs are ISO dates; any other string gets the fallback "date unknown"\n`,
  );
  const r = followUp("rebut", [OPEN1], "NO_FINDINGS", {
    edit: false,
    verdicts: [{ id: fid(OPEN1), verdict: "disproved", evidence: "fallback applies" }],
    extra: { CODE_REVIEW_REBUTTAL_FILE: reb },
  });
  rcIs("the round runs although nothing changed", 0, r.rc);
  has(
    "the evidence sits under its finding",
    "the builder's evidence that it is not a bug: the spec's supported inputs are ISO dates",
    seen(),
  );
  writeFileSync(reb, "not an id line\n");
  const bad = followUp("rebut-bad", [OPEN1], "NO_FINDINGS", { edit: false, extra: { CODE_REVIEW_REBUTTAL_FILE: reb } });
  rcIs("a rebuttal line without an id is a caller error", 2, bad.rc);
});

test("a QA-bucket follow-up's finding holds the change like any other", () => {
  const items = `${TMP}/qa-bucket.json`;
  writeFileSync(items, JSON.stringify({ items: [{ id: "E1", text: "e" }], openFindings: [] }));
  const snap = snapshot();
  appendFileSync(`${REPO}/alpha.txt`, "qa bucket edit\n");
  const stub = `${TMP}/qa-bucket.sh`;
  const frame = JSON.stringify({
    findings: "[must-fix] alpha.txt:1: a new defect — x — y",
    coverage: [{ id: "E1", status: "checked", evidence: ["r"] }],
  });
  writeFileSync(`${TMP}/qa-bucket.frame`, `BEGIN_REVIEW_V1\n${frame}\nEND_REVIEW_V1\n`);
  exe(stub, `#!/usr/bin/env bash\ncat >/dev/null\ncat ${shq(`${TMP}/qa-bucket.frame`)}\n`);
  const r = runReview(["--since", snap], {
    CODEX_BIN: stub,
    GROK_BIN: stub,
    CODE_REVIEW_BUCKET: "qa",
    CODE_REVIEW_RESULT_FILE: `${TMP}/qa-bucket-result.json`,
    CODE_REVIEW_COVERAGE_FILE: items,
  });
  rcIs("the QA round completes", 0, r.rc);
  has("an unlabeled finding still blocks there", "[must-fix] alpha.txt:1: a new defect", r.out);
});

test("receipt mode: a primary whose findings are narration falls through to a working backup", () => {
  const narrator = `${TMP}/narrator.sh`;
  exe(
    narrator,
    `#!/usr/bin/env bash\ncat >/dev/null\nprintf 'BEGIN_REVIEW_V1\\n{"findings":"Reading the files","coverage":[{"id":"E1","status":"checked","evidence":["r"]},{"id":"C1","status":"checked","evidence":["r"]}]}\\nEND_REVIEW_V1\\n'\n`,
  );
  const good = `${TMP}/good-backup.sh`;
  exe(
    good,
    `#!/usr/bin/env bash\ncat >/dev/null\nprintf 'BEGIN_REVIEW_V1\\n{"findings":"NO_FINDINGS","coverage":[{"id":"E1","status":"checked","evidence":["r"]},{"id":"C1","status":"checked","evidence":["r"]}]}\\nEND_REVIEW_V1\\n'\n`,
  );
  rmSync(RESULT, { force: true });
  const r = runReview(["HEAD~1", "HEAD"], {
    CODEX_BIN: narrator,
    GROK_BIN: good,
    CODE_REVIEW_RESULT_FILE: RESULT,
    CODE_REVIEW_COVERAGE_FILE: ITEMS,
  });
  rcIs("the backup's review completes", 0, r.rc);
  has("answered by the backup", "grok/", JSON.parse(readFileSync(RESULT, "utf8")).vendor);
});

test("receipt mode: the sentinel with stray whitespace is the same clean review to the shape test and the parser", () => {
  const r = framed(frame({ findings: "NO_FINDINGS \n", coverage: cov }));
  rcIs("accepted and parsed as clean", 0, r.rc);
  eq("no finding", "", r.out);
  eq("the result is clean", 0, JSON.parse(r.result).findings.length);
});

// ── Pieces: a full review of a declared subset of the changed files ──
//
// A change too large for one review call is reviewed as pieces over one base
// and head, each listing its files in a NUL-separated piece file. These cases
// pin which bytes a piece hands the reviewer, and that a refused review —
// a piece or a repeated full review — spends nothing. Their own repo, so the
// shared one above keeps its history.
const SREPO = `${TMP}/slice-repo`;
mkdirSync(SREPO, { recursive: true });
function sg(...args: string[]): string {
  const r = spawnSync("git", ["-C", SREPO, ...args], { encoding: "utf8" });
  return (r.stdout ?? "").replace(/\n+$/, "");
}
sg("init", "-q", ".");
sg("config", "user.email", "t@t");
sg("config", "user.name", "t");
for (const f of ["a.ts", "b.ts", "c.ts", "d.ts", "*.ts", "?.ts", "[x].ts", ":lead.ts"])
  writeFileSync(join(SREPO, f), `export const base_${f.replace(/[^a-z]/g, "_")} = 0;\n`);
sg("add", "-A");
sg("commit", "-qm", "init");
const SBASE = sg("rev-parse", "HEAD");
writeFileSync(join(SREPO, "a.ts"), "export const committedA = 1;\n");
writeFileSync(join(SREPO, "b.ts"), "export const committedB = 1;\n");
sg("commit", "-qam", "pieces");
writeFileSync(join(SREPO, "c.ts"), "export const workingC = 1;\n");
writeFileSync(join(SREPO, "d.ts"), "export const workingD = 1;\n");
writeFileSync(join(SREPO, "e.ts"), "export const untrackedE = 1;\n");
writeFileSync(join(SREPO, "f.ts"), "export const untrackedF = 1;\n");
// A stand-in packer that names the files it was handed, so the pack's scope is visible.
const SPACKER = `${TMP}/slice-packer.ts`;
writeFileSync(
  SPACKER,
  `import { readFileSync } from "node:fs";
const a = process.argv.slice(2);
const files = readFileSync(a[a.indexOf("--files-file") + 1], "utf8").split("\\0").filter(Boolean);
process.stdout.write("BLAST RADIUS (stand-in)\\n" + files.map((f) => "PACKED " + f).join("\\n") + "\\n");
`,
);
function pieceFile(name: string, paths: string[]): string {
  const f = `${TMP}/piece-${name}`;
  writeFileSync(f, paths.map((p) => `${p}\0`).join(""));
  return f;
}
function sliceReview(args: string[], extra: NodeJS.ProcessEnv = {}): Result {
  writeFileSync(SEEN, "");
  return review(args, {
    ...BASE_ENV,
    CODEX_REVIEW_REPO: SREPO,
    POLICY_JSON: POLICY,
    CODEX_BIN: STUB,
    GROK_BIN: STUB,
    CODE_REVIEW_BLAST_RADIUS: SPACKER,
    CLAUDE_CODE_SESSION_ID: "slice-session",
    ...extra,
  });
}
/** The build counter for one round-state dir: its single counter file, or 0. */
function rounds(dir: string): number {
  if (!existsSync(dir)) return 0;
  const f = readdirSync(dir).find((n) => !n.includes("."));
  return f ? Number(readFileSync(join(dir, f), "utf8").trim()) : 0;
}

test("interrupted follow-up, repeated full and final reviews keep their allowance for the retry", () => {
  for (const mode of ["since", "range", "final"]) {
    const dir = `${TMP}/interrupted-${mode}`;
    const env = { CODE_REVIEW_ROUND_STATE_DIR: dir, CODE_REVIEW_LOOP_ID: `interrupted-${mode}` };
    assert.equal(sliceReview([SBASE, "HEAD"], env).rc, 0);
    const before = sliceReview(["--snapshot"], env).out.trim();
    appendFileSync(`${SREPO}/a.ts`, `\n// pending ${mode}\n`);
    if (mode === "final") {
      for (let round = 2; round <= MAX; round++) {
        const pre = sliceReview(["--snapshot"], env).out.trim();
        appendFileSync(`${SREPO}/a.ts`, `\n// round ${round}\n`);
        assert.equal(sliceReview(["--since", pre], env).rc, 0);
      }
    }
    const args = mode === "range" ? [SBASE, "HEAD"] : ["--since", before, ...(mode === "final" ? ["--final"] : [])];
    const spent = rounds(dir);
    const dead = `${TMP}/interrupted-${mode}.sh`;
    exe(dead, "#!/usr/bin/env bash\ncat >/dev/null\nexit 1\n");
    const failed = sliceReview(args, { ...env, CODEX_BIN: dead, GROK_BIN: dead });
    assert.notEqual(failed.rc, 0, `${mode}: the reviewer was unavailable`);
    assert.equal(rounds(dir), spent, `${mode}: an interrupted/unanswered review must not spend a round`);
    const retry = sliceReview(args, env);
    assert.equal(retry.rc, 0, `${mode}: the same review can resume without fresh approval: ${retry.err}`);
  }
});

test("issued snapshots survive temporary-directory cleanup and a reviewer retry", () => {
  const auditOwner = "durable-snapshot-owner";
  const env = {
    CODE_REVIEW_LOOP_ID: auditOwner,
    CODE_REVIEW_SNAP_STATE_DIR: "",
    CODE_REVIEW_ROUND_STATE_DIR: `${TMP}/durable-snapshot-rounds`,
  };
  const snapshot = sliceReview(["--snapshot"], env);
  assert.equal(snapshot.rc, 0, snapshot.err);
  const durable = join(TMP, ".cache/workbench/threads", auditOwner, "review-snapshots");
  assert.ok(existsSync(durable), "the snapshot ledger must live in durable thread state, not /tmp");
  appendFileSync(`${SREPO}/a.ts`, "\n// after restart\n");
  const r = sliceReview(["--since", snapshot.out.trim()], env);
  assert.equal(r.rc, 0, r.err);
});

test("the final review accepts the clean tree selected by a standalone restart", () => {
  const id = "landed-standalone-final";
  const env = { CODE_REVIEW_LOOP_ID: id, CODE_REVIEW_ROUND_STATE_DIR: join(TMP, `${id}-rounds`) };
  assert.equal(sliceReview([SBASE, "HEAD"], env).rc, 0);
  const counter = readdirSync(env.CODE_REVIEW_ROUND_STATE_DIR).find((file) => !file.includes("."));
  assert.ok(counter);
  writeFileSync(join(env.CODE_REVIEW_ROUND_STATE_DIR, counter), `${MAX - 1}\n`);

  const baseTree = sg("rev-parse", `${SBASE}^{tree}`);
  const dir = join(TMP, ".cache/workbench/threads", id);
  mkdirSync(dir, { recursive: true });
  const state = join(dir, "review.json");
  const receipt = {
    status: "incomplete",
    mode: "range",
    bucket: "build",
    tree: sliceReview(["--snapshot"], env).out.trim(),
    since: baseTree,
    base: SBASE,
    scope: "",
    startedAt: new Date().toISOString(),
    block: null,
    covered: {},
    requiredItems: [],
    authors: "claude",
    restartedAfterLanding: false,
  };
  const save = () =>
    writeFileSync(
      state,
      JSON.stringify({
        version: 1,
        owner: id,
        repos: {
          [SREPO]: {
            required: true,
            base: SBASE,
            scope: "",
            report: null,
            registeredAt: receipt.startedAt,
            spendInit: {},
            receipt,
          },
        },
      }),
    );
  save();
  assert.equal(sliceReview(["--since", baseTree, "--final"], env).rc, 2, "an ordinary receipt issues no extra tree");

  receipt.restartedAfterLanding = true;
  save();
  const smallBudget = { ...env, CODEX_REVIEW_MAX_DIFF_BYTES: "300" };
  const large = sliceReview(["--since", baseTree], smallBudget);
  assert.equal(large.rc, 1, large.err);
  assert.match(large.err, new RegExp(`${SBASE} HEAD --slice`));
  assert.match(large.err, /ordinary review rounds are spent.*authorization/);
  assert.equal(seen(), "", "oversized work reaches no reviewer");

  assert.equal(sliceReview(["--since", baseTree], env).rc, 5, "the normal round still honors the exhausted budget");
  const final = sliceReview(["--since", baseTree, "--final"], env);
  assert.equal(final.rc, 0, final.err);
  assert.match(seen(), /FINAL REVIEW/);
  assert.equal(sliceReview(["--since", baseTree, "--final"], env).rc, 5, "the final pass is only available once");
  const piece = [SBASE, "HEAD", "--slice", pieceFile("standalone-e", ["e.ts"])];
  assert.equal(sliceReview(piece, smallBudget).rc, 5, "the piece still needs a review round");
  const approved = { ...smallBudget, CODE_REVIEW_PAST_CEILING_BY: '"Review this piece" — Robin, 2026-11-25' };
  const ledger = passCloseChecks(sliceReview(piece, approved), SREPO, { ...BASE_ENV, ...env });
  const authorized = sliceReview(piece, approved);
  assert.equal(authorized.rc, 0, authorized.err);
  assert.match(seen(), /diff --git a\/e\.ts b\/e\.ts/);
  rmSync(ledger, { recursive: true, force: true });
});

test("a symlinked repo recovers its completed receipt snapshot after the old ledger disappears", () => {
  const id = "alias-recovery",
    ledger = `${TMP}/alias-recovery-ledger`;
  const env = {
    CODE_REVIEW_LOOP_ID: id,
    CODE_REVIEW_SNAP_STATE_DIR: ledger,
    CODE_REVIEW_ROUND_STATE_DIR: `${TMP}/alias-recovery-rounds`,
  };
  const tree = sliceReview(["--snapshot"], env).out.trim();
  const dir = join(TMP, ".cache/workbench/threads", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "review.json"),
    JSON.stringify({
      version: 1,
      owner: id,
      repos: {
        [SREPO]: {
          required: true,
          base: SBASE,
          scope: "",
          report: null,
          registeredAt: new Date().toISOString(),
          spendInit: {},
          receipt: {
            status: "complete",
            mode: "range",
            bucket: "build",
            tree,
            base: SBASE,
            scope: "",
            startedAt: new Date().toISOString(),
            block: null,
            covered: {},
            requiredItems: [],
            authors: "claude",
            reviewer: "codex/stub",
            approved: true,
          },
        },
      },
    }),
  );
  rmSync(ledger, { recursive: true, force: true });
  const alias = `${TMP}/alias-recovery-repo`;
  symlinkSync(SREPO, alias);
  appendFileSync(join(SREPO, "a.ts"), "\n// pending after old ledger cleanup\n");
  const r = sliceReview(["--since", tree], { ...env, CODEX_REVIEW_REPO: alias });
  assert.equal(r.rc, 0, "aliases must find the same durable receipt: " + r.err);
});

test("a changed companion or declaration gets a coverage-only review even with no product diff", () => {
  const env = { CODE_REVIEW_LOOP_ID: "coverage-only", CODE_REVIEW_ROUND_STATE_DIR: `${TMP}/coverage-only-rounds` };
  const previous = sliceReview(["--snapshot"], env).out.trim();
  const items = `${TMP}/coverage-only-items.json`;
  writeFileSync(
    items,
    JSON.stringify({
      items: [{ id: "D1", text: "read companion/shared.ts" }],
      changedCoverage: ["companion::shared.ts"],
    }),
  );
  const stub = `${TMP}/coverage-only.sh`;
  exe(
    stub,
    `#!/usr/bin/env bash\ncat > ${shq(SEEN)}\nprintf '%s\\n' 'BEGIN_REVIEW_V1' '{"findings":"NO_FINDINGS","coverage":[{"id":"D1","status":"checked","evidence":["companion/shared.ts"]}]}' 'END_REVIEW_V1'\n`,
  );
  const r = sliceReview(["--since", previous], {
    ...env,
    CODEX_BIN: stub,
    GROK_BIN: stub,
    CODE_REVIEW_COVERAGE_FILE: items,
    CODE_REVIEW_RESULT_FILE: `${TMP}/coverage-only-result.json`,
  });
  assert.equal(r.rc, 0, "changed external coverage is reviewed, not mistaken for convergence: " + r.err);
  assert.match(seen(), /companion::shared.ts/);
});

test("a refused repeated full review spends no round: over the budget, or an empty diff", () => {
  const dir = `${TMP}/refusal-rounds`;
  rmSync(dir, { recursive: true, force: true });
  rcIs("the first full review is round 1", 0, sliceReview([SBASE, "HEAD"], { CODE_REVIEW_ROUND_STATE_DIR: dir }).rc);
  eq("round 1 spends the full flag, not a counted round", 0, rounds(dir));
  const big = sliceReview([SBASE, "HEAD"], { CODE_REVIEW_ROUND_STATE_DIR: dir, CODEX_REVIEW_MAX_DIFF_BYTES: "10" });
  rcIs("an over-budget repeated full review is refused", 1, big.rc);
  has("and says why", "over the 10-byte budget", big.err);
  eq("and spends no round", 0, rounds(dir));
  eq("and makes no reviewer call", "", seen());
  const empty = sliceReview(["HEAD", "HEAD", "--slice", pieceFile("unchanged", ["?.ts"])], {
    CODE_REVIEW_ROUND_STATE_DIR: dir,
  });
  rcIs("an empty diff is refused", 1, empty.rc);
  has("and says the diff is empty", "diff is empty", empty.err);
  eq("and spends no round", 0, rounds(dir));
  const real = sliceReview([SBASE, "HEAD"], { CODE_REVIEW_ROUND_STATE_DIR: dir });
  rcIs("a repeated full review that is reviewed", 0, real.rc);
  eq("spends its round", 1, rounds(dir));
});

test("a piece hands the reviewer only its files: committed, uncommitted and untracked, and the pack", () => {
  const r = sliceReview([SBASE, "HEAD", "--slice", pieceFile("ace", ["a.ts", "c.ts", "e.ts"])], {
    CODE_REVIEW_ROUND_STATE_DIR: `${TMP}/piece-rounds-1`,
  });
  rcIs("the piece is reviewed", 0, r.rc);
  const s = seen();
  for (const want of ["committedA", "workingC", "untrackedE"]) has(`the piece carries ${want}`, want, s);
  for (const not of ["committedB", "workingD", "untrackedF"]) lacks(`the piece leaves out ${not}`, not, s);
  const pack = s.slice(s.indexOf("BLAST RADIUS"), s.indexOf("\nDIFF:"));
  for (const want of ["PACKED a.ts", "PACKED c.ts", "PACKED e.ts"]) has("the pack is the piece's", want, pack);
  for (const not of ["PACKED b.ts", "PACKED d.ts", "PACKED f.ts"]) lacks("the pack is the piece's only", not, pack);
  has("the reviewer is told it reads a piece", "THIS IS ONE PIECE OF A LARGER REVIEW", s);
  has("and how many changed files other pieces read", "3 other changed file(s)", s);
  has("and which piece", "piece-ace", s);
});

test("a piece's names are literal: a wildcard or pathspec magic selects only itself", () => {
  for (const f of ["*.ts", "?.ts", "[x].ts", ":lead.ts"])
    writeFileSync(join(SREPO, f), `export const edited = "${f}";\n`);
  try {
    for (const name of ["*.ts", "?.ts", "[x].ts", ":lead.ts"]) {
      const r = sliceReview([SBASE, "HEAD", "--slice", pieceFile(`lit-${name.length}`, [name])], {
        CODE_REVIEW_ROUND_STATE_DIR: `${TMP}/piece-rounds-lit`,
        CODE_REVIEW_LOOP_ID: `lit-${name}`,
      });
      rcIs(`${name} is reviewed`, 0, r.rc);
      const diff = seen().slice(seen().indexOf("\nDIFF:"));
      has(`${name} reaches the reviewer`, `edited = "${name}"`, diff);
      for (const other of ["committedA", "workingC", "untrackedE"]) lacks(`${name} matches no other file`, other, diff);
      for (const o of ["*.ts", "?.ts", "[x].ts", ":lead.ts"].filter((o) => o !== name))
        lacks(`${name} does not match ${o}`, `edited = "${o}"`, diff);
    }
  } finally {
    sg("checkout", "-q", "--", "*.ts");
  }
});

test("a malformed piece file is a caller error before any call", () => {
  for (const [why, file] of [
    ["empty", pieceFile("empty", [])],
    ["absolute", pieceFile("abs", ["/etc/passwd"])],
    ["outside", pieceFile("dotdot", ["../x.ts"])],
    ["missing", `${TMP}/no-such-piece`],
  ] as const) {
    const r = sliceReview([SBASE, "HEAD", "--slice", file], { CODE_REVIEW_ROUND_STATE_DIR: `${TMP}/piece-bad` });
    rcIs(`${why} piece file`, 2, r.rc);
    eq(`${why}: no reviewer call`, "", seen());
  }
  const misplaced = sliceReview([SBASE, "--slice", pieceFile("ok", ["a.ts"]), "HEAD"], {});
  rcIs("--slice in the wrong place is a usage error", 2, misplaced.rc);
});

test("a piece in T3 needs the audit owner, as the two-arg form does", () => {
  const home = join(TMP, "slice-t3");
  mkdirSync(join(home, "userdata"), { recursive: true });
  const db = new DatabaseSync(join(home, "userdata/statev2.sqlite"));
  db.exec(
    "create table orchestration_v2_projection_threads(thread_id text,title text,created_at text,deleted_at text,payload_json text); create table orchestration_v2_projection_provider_sessions(thread_id text,provider text,driver text)",
  );
  db.prepare("insert into orchestration_v2_projection_threads values (?,'fixture','0',null,?)").run(
    "slice-child",
    JSON.stringify({ worktreePath: SREPO, branch: "fixture" }),
  );
  db.prepare("insert into orchestration_v2_projection_provider_sessions values (?,?,?)").run(
    "slice-child",
    "grok",
    "grok",
  );
  db.close();
  const r = review(
    [SBASE, "HEAD", "--slice", pieceFile("t3", ["a.ts"])],
    {
      ...BASE_ENV,
      T3CODE_HOME: home,
      WORKBENCH_THREAD_ID: "slice-child",
      CODE_REVIEW_LOOP_ID: "",
      CODEX_REVIEW_REPO: SREPO,
      POLICY_JSON: POLICY,
      CODEX_BIN: STUB,
      GROK_BIN: STUB,
    },
    SREPO,
  );
  rcIs("refused without CODE_REVIEW_LOOP_ID", 2, r.rc);
  has("and says so", "CODE_REVIEW_LOOP_ID is required in T3", r.err);
});

// ── The reviewer override ──────────────────────────────────────────────
// Both chain vendors out (one at its usage limit, one out of credit), the user
// writes "override: use claude". CODE_REVIEW_REVIEWER_OVERRIDE_BY carries their
// words; the review then goes to Claude, read-only, recorded as Claude.

/** A commit of its own, so each case reviews HEAD~1..HEAD whatever ran before it. */
let OVERRIDE_N = 0;
function overrideCommit(): void {
  OVERRIDE_N += 1;
  writeFileSync(`${REPO}/override-${OVERRIDE_N}.txt`, `override case ${OVERRIDE_N}\n`);
  g("add", "-A");
  g("commit", "-qm", `override case ${OVERRIDE_N}`);
}

test("the reviewer override sends the review to Claude, read-only, and records it as Claude with the user's words", () => {
  const CLAUDE_SEEN = `${TMP}/claude-seen.txt`;
  const CLAUDE_ARGS = `${TMP}/claude-args.txt`;
  const CLAUDE = `${TMP}/claude-stub.sh`;
  exe(
    CLAUDE,
    `#!/usr/bin/env bash\necho "$@" > ${shq(CLAUDE_ARGS)}\npwd >> ${shq(CLAUDE_ARGS)}\ncat > ${shq(CLAUDE_SEEN)}\necho '{"type":"result","is_error":false,"result":"NO_FINDINGS"}'\n`,
  );
  const fail = `${TMP}/vendor-must-not-run.sh`;
  exe(fail, `#!/usr/bin/env bash\necho "a chain vendor ran" >&2\nexit 1\n`);
  const words = '"override: use claude" — Robin, 2026-11-19';
  overrideCommit();
  const r = runReview(["HEAD~1", "HEAD"], {
    CODE_REVIEW_REVIEWER_OVERRIDE_BY: words,
    CLAUDE_BIN: CLAUDE,
    CODEX_BIN: fail,
    GROK_BIN: fail,
  });
  assert.equal(r.rc, 0, r.err);
  assert.match(r.err, /answered: claude\/opus \(reviewer override: "override: use claude" — Robin, 2026-11-19\)/);
  assert.doesNotMatch(r.err, /a chain vendor ran/);
  const args = readFileSync(CLAUDE_ARGS, "utf8");
  // No model is pinned: Claude Code runs the user's own default.
  assert.match(args, /--print --output-format json/);
  assert.match(args, /--tools Read,Grep,Glob/);
  assert.match(args, /--no-session-persistence/);
  assert.match(args.trim().split("\n").at(-1) ?? "", new RegExp(`${realpathSync(REPO)}$`));
  assert.match(readFileSync(CLAUDE_SEEN, "utf8"), /DIFF|diff --git/);
});

test("the reviewer override refuses words that do not name the user and a date, before any reviewer runs", () => {
  const CLAUDE = `${TMP}/claude-must-not-run.sh`;
  exe(CLAUDE, `#!/usr/bin/env bash\necho "claude ran" >&2\necho '{"result":"NO_FINDINGS"}'\n`);
  overrideCommit();
  for (const words of ["use claude", "override — 2026-11-19"]) {
    overrideCommit();
    const r = runReview(["HEAD~1", "HEAD"], { CODE_REVIEW_REVIEWER_OVERRIDE_BY: words, CLAUDE_BIN: CLAUDE });
    assert.equal(r.rc, 2, `${words}: ${r.err}`);
    assert.match(r.err, /CODE_REVIEW_REVIEWER_OVERRIDE_BY must quote the user's words with their name and the date/);
    assert.doesNotMatch(r.err, /claude ran/);
  }
});

test("a Claude answer that is an error envelope, or not JSON, is a failed review", () => {
  const CLAUDE = `${TMP}/claude-error.sh`;
  exe(
    CLAUDE,
    `#!/usr/bin/env bash\ncat > /dev/null\necho '{"type":"result","is_error":true,"subtype":"error_max_turns","result":""}'\n`,
  );
  overrideCommit();
  const r = runReview(["HEAD~1", "HEAD"], {
    CODE_REVIEW_REVIEWER_OVERRIDE_BY: '"override: use claude" — Robin, 2026-11-19',
    CLAUDE_BIN: CLAUDE,
  });
  assert.equal(r.rc, 1, r.err);
  assert.match(r.err, /Claude did not answer \(error_max_turns\)/);

  exe(CLAUDE, `#!/usr/bin/env bash\necho '{"type":"result","is_error":true,"result":"Provider failed"}'\nexit 2\n`);
  overrideCommit();
  const nonzero = runReview(["HEAD~1", "HEAD"], {
    CODE_REVIEW_REVIEWER_OVERRIDE_BY: '"override: use claude" — Robin, 2026-11-19',
    CLAUDE_BIN: CLAUDE,
  });
  assert.equal(nonzero.rc, 1, nonzero.err);
  assert.match(nonzero.err, /Provider failed/);
});

// ── A fix round does not re-review records ──────────────────────────────
// Fix rounds that attack the one-off scripts a build saved as evidence spend
// their blockers on records. In a workbench, a changed record reaches a follow-up round only
// while an open finding points at it.
test("a follow-up round leaves out changed records no open finding names", () => {
  const W = `${TMP}/records-repo`;
  mkdirSync(`${W}/.agents/skills/demo`, { recursive: true });
  mkdirSync(`${W}/projects/p/specs/001-x/evidence`, { recursive: true });
  const wg = (...args: string[]): void => {
    spawnSync("git", ["-C", W, ...args], { encoding: "utf8" });
  };
  wg("init", "-q", ".");
  wg("config", "user.email", "t@t");
  wg("config", "user.name", "t");
  const src = ".agents/skills/demo/a.ts";
  const rec = "projects/p/specs/001-x/evidence/helper.ts.txt";
  writeFileSync(`${W}/${src}`, "export const a = 1;\n");
  writeFileSync(`${W}/${rec}`, "one-off helper v1\n");
  wg("add", "-A");
  wg("commit", "-qm", "init");
  const prompt = `${TMP}/records-prompt.txt`;
  const stub = `${TMP}/records-stub.sh`;
  const frame = `${TMP}/records.frame`;
  writeFileSync(
    frame,
    `BEGIN_REVIEW_V1\n${JSON.stringify({ findings: "NO_FINDINGS", coverage: [] })}\nEND_REVIEW_V1\n`,
  );
  exe(stub, `#!/usr/bin/env bash\ncat >${shq(prompt)}\ncat ${shq(frame)}\n`);
  const round = (name: string, open: string[]): Result => {
    const items = `${TMP}/records-${name}.json`;
    writeFileSync(items, JSON.stringify({ items: [], openFindings: open }));
    const verdicts = open.map((f) => ({ id: fid(f), verdict: "fixed", evidence: "read it" }));
    writeFileSync(
      frame,
      `BEGIN_REVIEW_V1\n${JSON.stringify({ findings: "NO_FINDINGS", coverage: [], ...(open.length > 0 ? { verdicts } : {}) })}\nEND_REVIEW_V1\n`,
    );
    const snap = review(["--snapshot"], { ...BASE_ENV, CODEX_REVIEW_REPO: W }).out.replace(/\n+$/, "");
    appendFileSync(`${W}/${src}`, `export const ${name} = 2;\n`);
    appendFileSync(`${W}/${rec}`, `helper edit ${name.length}\n`);
    LOOP += 1;
    return review(["--since", snap], {
      ...BASE_ENV,
      CODEX_REVIEW_REPO: W,
      POLICY_JSON: POLICY,
      CODE_REVIEW_ROUND_STATE_DIR: `${TMP}/rounds-${LOOP}`,
      CODEX_BIN: stub,
      GROK_BIN: stub,
      CODE_REVIEW_COVERAGE_FILE: items,
      CODE_REVIEW_RESULT_FILE: `${TMP}/records-${name}-result.json`,
    });
  };
  const plain = round("plain", []);
  rcIs("the round runs", 0, plain.rc);
  const sent = readFileSync(prompt, "utf8");
  has("the source change reaches the reviewer", src, sent);
  lacks("the record's lines do not", "+helper edit", sent);
  has("and the build is told", "1 changed record(s) not re-reviewed", plain.err);
  const named = round("named", [`[must-fix] ${rec}:1: the helper is wrong — x — y`]);
  rcIs("the named round runs", 0, named.rc);
  has("a record an open finding names is read so it can close", "+helper edit", readFileSync(prompt, "utf8"));
});

// ── A first review read in pieces counts once ────────────────
// Until then each piece spent a round, so a four-piece set used up the whole
// fix allowance before the first repair.
test("the pieces of a first review count as one review, up to four", () => {
  const dir = `${TMP}/pieces-once`;
  const env = { CODE_REVIEW_ROUND_STATE_DIR: dir, CODE_REVIEW_LOOP_ID: "pieces-once" };
  const files = ["p1.ts", "p2.ts", "p3.ts", "p4.ts", "p5.ts"];
  for (const f of files) writeFileSync(join(SREPO, f), `export const ${f.replace(".ts", "")} = 1;\n`);
  const first = sliceReview([SBASE, "HEAD", "--slice", pieceFile("once-1", [files[0] as string])], env);
  assert.equal(first.rc, 0, first.err);
  for (const n of [2, 3, 4]) {
    const p = sliceReview([SBASE, "HEAD", "--slice", pieceFile(`once-${n}`, [files[n - 1] as string])], env);
    assert.equal(p.rc, 0, `piece ${n}: ${p.err}`);
    has(`piece ${n} says it is part of the one review`, `piece ${n} of the first review`, p.err);
  }
  const fifth = sliceReview([SBASE, "HEAD", "--slice", pieceFile("once-5", [files[4] as string])], env);
  rcIs("a fifth piece is refused", 5, fifth.rc);
  has("and says why", "fits in four pieces", fifth.err);
  // The user's dated words let one more run, and are recorded beside the counter.
  const more = (words: string) =>
    sliceReview([SBASE, "HEAD", "--slice", pieceFile("once-5", [files[4] as string])], {
      ...env,
      CODE_REVIEW_PAST_CEILING_BY: words,
    });
  for (const words of [
    '"Finish the review"',
    '"Just land it" — Sam Rivera, 2026-12-28',
    '"Do not run another review." — Sam Rivera, 2026-12-28',
    '"No more rounds, stop here." — Sam Rivera, 2026-12-28',
    '"I don’t want another review" — Sam Rivera, 2026-12-28',
    '"What does this cost each time?" — Sam Rivera, 2026-12-28',
    '"Another review is forbidden." — Sam Rivera, 2026-12-28',
    '"How many reviews are left?" — Sam Rivera, 2026-12-28',
    '"Review rounds cost too much" — Sam Rivera, 2026-12-28',
    '"Please avoid another review." — Sam Rivera, 2026-12-28',
    '"OK, reviews are too slow for this" — Sam Rivera, 2026-12-28',
    '"Another review, even a partial one, is out of the question." — Sam Rivera, 2026-12-28',
    '"Yes, go ahead" — Sam Rivera, 2026-12-28',
  ])
    rcIs(`not on ${words}`, 5, more(words).rc);
  const approved = more('"Finish the review, then publish" — Sam Rivera, 2026-12-28');
  rcIs("the user's approval lets a fifth piece run", 0, approved.rc);
  has("as part of the one review", "piece 5 of the first review", approved.err);
  const kept = readdirSync(dir).find((f) => f.endsWith(".authorized")) ?? "";
  has("with their words kept", 'piece 5: "Finish the review, then publish"', readFileSync(join(dir, kept), "utf8"));
  const snap = sliceReview(["--snapshot"], env).out.trim();
  appendFileSync(`${SREPO}/a.ts`, "\n// first repair\n");
  const fix = sliceReview(["--since", snap], env);
  assert.equal(fix.rc, 0, fix.err);
  has("the first repair's review is round 2", `round 2 of at most ${MAX}`, fix.err);
});

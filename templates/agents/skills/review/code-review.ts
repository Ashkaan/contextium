#!/usr/bin/env -S node --experimental-strip-types
// code-review.ts — Adversarial code review of a diff, on whichever vendor the
// policy's `adversarial-review` row selects.
//
// The diff-side mirror of spec-audit.ts. The caller supplies verified original
// authors via POLICY_CHAIN_AUTHOR_VENDORS (.agents/skills/review/SKILL.md); the chain
// excludes them. WHICH eligible vendor answers is not decided here — it is read from
// the policy table (policy.json beside this script) via
// .agents/skills/review/policy-chain.ts.
// Renamed from an old vendor-named filename: that name was a pin, and a filename
// naming a vendor is a promise the table cannot keep.
//
// Usage:
//   code-review.ts <base-sha> <head-sha>      full review (round 1)
//   code-review.ts --since <tree>             follow-up round: ONLY what changed
//   code-review.ts --since <tree> --final     the one review past the round
//                                             ceiling, of the fixes still unreviewed
//                                             since <tree>
//   code-review.ts --snapshot                 print a tree SHA capturing the
//                                             current working tree
//   code-review.ts --fixture <dir>
//
// ROUNDS 2+ REVIEW ONLY THE FIXES, NOT THE WHOLE DIFF. Until this
// change every round re-read the entire cumulative diff, so the reviewer kept
// re-deciding settled code and each round's own fixes became the next round's
// findings. Measured across 225 audits in the session transcripts: by round 5,
// 61% of must-fix findings landed within 25 lines of a spot an earlier round had
// already flagged, and that share never fell again — the loop was mostly
// re-opening its own work. Fix loops of 14, 17, 24 and 34 rounds are what that
// cost, at one full vendor call per round.
//
// The follow-up round is scoped with `--since <tree>`, where <tree> came from a
// `--snapshot` taken immediately before the PREVIOUS round's review. Snapshots
// are plain git tree objects written through a temporary index: HEAD, the real
// index, the stash and the working tree are all left alone, which matters
// because this script runs mid-session against uncommitted work by design.
// `git stash create` was the obvious alternative and is wrong here — it does not
// capture untracked files, so a file a fix ROUND created would read as new
// surface in every later round, which is the exact loop being closed.
//
// Output (stdout): ONLY triaged findings, one per line. The /implement-audit
// fix loop parses this stream, so nothing else may appear on it.
//   [must-fix]   <file:line> <issue> — <suggested fix> — <the failure it causes>
//   [should-fix] <target> <issue>
//   [nit]        <issue>
//
// Output (stderr): every diagnostic, progress line, and error — including one
// line per chain slot tried and an `answered: <vendor>/<model>` line naming who
// actually did the review.
//
// Exit:
//   0    Review completed. Zero or more findings on stdout.
//   1    Review did NOT complete — the whole chain was exhausted, or the
//        answering vendor produced empty stdout with no sentinel and no
//        parseable triage line. The caller MUST treat this as "not reviewed"
//        even when partial findings were printed; partial findings are never a
//        pass.
//   2    Caller error (bad arity, unresolvable SHA/tree, base not an ancestor).
//   4    `--since` only: nothing changed since the snapshot, so there is nothing
//        to review and the fix loop has converged. NOT a failure — the caller
//        stops the loop and approves. Distinct from the empty-diff exit 1 below,
//        which means a FULL review was pointed at the wrong tree.
//   5    `--since` only: the fix loop hit the MAX_ROUNDS ceiling, or `--final`
//        already ran once in this loop, or every closing round has run, or the
//        round counter cannot be read. Also not a failure — stderr names the
//        next step (audit-dedupe.ts nextLoopStep): `--final`, a closing round,
//        `prove`, or restoring the counter. Session-keyed (outside T3 the
//        close's thread id stands in, so the cap holds on every harness); see
//        the ceiling block in the --since branch. Also a round no review
//        follows (the last closing round, a round past the ceiling on the
//        user's approval) held until the close's checks pass on its content,
//        with `verify.ts --before-review` named as the step.
//   3    No independent reviewer: the chain reached a CLAUDE slot, or (on the
//        shipped table) every vendor in the row was unavailable. Contextium:
//        the caller runs the implement-audit-reviewer agent in a FRESH context
//        and records `implement-audit: claude-fallback (fresh context, NOT
//        independent) …` — a completed but weaker review, never a clean
//        independent pass. See below.
//   124  The chain ended on a timeout without a verdict. The caller can retry
//        from the last completed review without spending another round.
//
// FALLBACK IS AUTOMATIC. Before it, a
// primary that was absent, non-zero, or hung ended the review at exit 1/124 with
// no second attempt, so a four-day Codex quota lockout took the gate down
// entirely. The `adversarial-review` row already declared a backup; nothing
// walked it. Now the chain walks itself, and only whole-chain exhaustion fails.
//
// A reviewer that cannot run is still a FAILED review. Never substitute an
// artifact author or an undeclared fallback. Exit 3 means no independent
// reviewer can answer here: an eligible Claude slot (this executor has no Claude
// agent dispatch — that is unavailable here, not evidence that Claude authored
// every artifact), or a row whose DECLARED `"fallback": "fresh-context"` found
// no eligible vendor (Contextium: most installs have a single model CLI). The
// caller then runs a FRESH-CONTEXT review with its own agent and records it as
// `claude-fallback (fresh context, NOT independent)` through validate.ts
// --fallback-review, so a weaker review is never mistaken for an independent
// one; no review at all is worse than a weaker one that says so.
//
// CODE_REVIEW_LOOP_ID is the stable audit-owner id, the calling thread's own
// T3 id in the ordinary case; set before snapshots and preserve through every
// round. It does not identify the author. Without it the owner is the session
// (audit-dedupe.ts reviewOwner: the T3 task in T3 Code, the close's thread id
// elsewhere).
//
// CODEX_BIN / GROK_BIN / CLAUDE_BIN override the vendor binaries so the failure paths
// (absent, non-zero, hang, empty) are testable against stubs without touching
// real auth or quota. Both are honored by policy-chain.ts; see
// .agents/skills/review/policy-chain.test.ts.
//
// CODEX_REVIEW_TIMEOUT_S is now the PER-SLOT budget, not a total one, and this
// script deliberately does NOT wrap the chain in its own `timeout`: an outer
// wrap becomes a total-chain cap that kills the walk mid-fallthrough, the exact
// behavior the per-slot design removes.
//
// THE SUBJECT CARRIES A BLAST-RADIUS PACK. Between the file list
// and the DIFF sits blast-radius.ts's output: who imports each changed file, what
// it imports, and who calls each symbol the diff actually changed. That is the
// whole-repo context a GitHub-app code reviewer sells, computed here at review
// time instead of read out of an index. It is context and never a verdict — the
// packer fails open, and `--fixture` gets no pack at all because there is no
// working tree to walk. See blastRadiusPack below.
//
// policy-chain.ts holds the CLI invocation shapes. Runs on: /implement-audit
// step-2 (via the agent's tool call), not pre-commit.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { authorizedBy, quotedReviewWords } from "./authorized-by.ts";
import { realpathSync } from "node:fs";
import { exit, runToExit } from "../../packages/cli-exit/cli-exit.ts";
import { NO_SCRATCH_LS, stageAll } from "../close/scripts/git-scratch.ts";
import { inT3ReviewContext } from "../close/scripts/t3-db.ts";
import {
  asKeyIn,
  type Bucket,
  baselineDelta,
  branchBase,
  buildChange,
  canonicalRepo,
  counterKey,
  findingFiles,
  hunksOf,
  incomingParents,
  mapLine,
  mergeBaseline,
  type OtherRepos,
  resolveFinding,
  snapshotOf,
  spotOf,
  type TrunkImport,
  trunkImportedLines,
  trunkNoted,
  trunkWriter,
  isRecord,
  isWorkbench,
  loopKey,
  ownerDir,
  parseStrictJson,
  readSpend,
  readState,
  reviewOwner,
  CLOSING_ROUNDS,
  closeChecks,
  closeChecksStep,
  closingFindings,
  findingId,
  nextLoopStep,
  roundCeiling,
  sortFindings,
  VERDICTS,
  roundDirs,
  writeSpend,
} from "../implement-audit/scripts/audit-dedupe.ts";
import {
  DEFAULT_REVIEW_SLOT_TIMEOUT_S,
  policyRunChain,
  reviewAuthorVendors,
  runClaudeReview,
  salvageTriageLine,
  spawnCapped,
  type ValidatorResult,
} from "./policy-chain.ts";

const err = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

// The fix loop's round ceiling: round 1 is the full review, and the ceiling is
// round 3: one first review and up to three repairs, each repair reviewed — rounds 2 and 3 here, and the third
// repair's review is the one final review past the ceiling (`--final`). A
// receipt approves nothing while a finding is open, so a higher ceiling only
// let a long loop keep rewriting under review instead of repairing; a fix
// round reviews the repairs, and a loop that needs more than three of them is
// rewriting, not repairing. A first review read in pieces counts once.
// The number is MAX_ROUNDS in audit-dedupe.ts, beside CLOSING_ROUNDS, so that
// `prove` names the same next step these refusals do. CODE_REVIEW_MAX_ROUNDS
// may only lower it (roundCeiling).
const CEILING = roundCeiling();

// ── Closing rounds ──
// After the final review a build used to land only on a review that found
// nothing new, and reviewers find about one new must-fix a round however deep
// the loop runs, so builds sat waiting on the user for "one more review".
// Now, once the final review has run, a round with a receipt is a closing
// round: it gives a verdict on each bug already found and may hold the build
// on a new one only when these repairs broke it (closingFindings in
// audit-dedupe.ts). Every other new bug is LATE: fixed with a test seen
// failing first, never re-reviewed. Each closing round re-reviews only
// smaller repairs, so the open list shrinks; three is a backstop, past which
// the build proves its last fix with a test (audit-dedupe.ts prove).
// A merge loop (CODE_REVIEW_BUCKET=merge) ends the same way: without closing
// rounds, a merge review's last should-fix, its fix and test ready, could be
// closed only by the user's approval past the ceiling.
const MAX_CLOSING = CLOSING_ROUNDS;

// ── The close's checks before the last review ──
// A round no review follows — the last closing round, or a round the user
// approved past the ceiling — runs only on content the close's checks passed
// (audit-dedupe.ts closeChecks says why). A held round exits 5 with the step
// named and spends nothing.
function closeChecksBeforeLastRound(repoRoot: string, what: string): void {
  const checks = closeChecks(repoRoot);
  if ("ok" in checks && checks.ok) return;
  if ("unknown" in checks) {
    err(`[code-review] the close's checks could not be read (${checks.unknown}); ${what} runs without them`);
    return;
  }
  err(`Error: no review follows ${what}, and the close's checks have not passed on this content:`);
  for (const l of checks.lines) err(`  ${l}`);
  err(`Next: ${closeChecksStep(checks.thread)}, then run this round again. No round was spent.`);
  exit(5);
}

// ── The owner's approval past the ceiling ──
// implement-audit step-4 and the refusals below tell a build to ask the user to
// authorize spending past the allowance, and without this nothing could carry
// their answer. CODE_REVIEW_PAST_CEILING_BY carries it: their own words quoted
// with their name and the date ("<words>" — <name>, <YYYY-MM-DD>;
// authorized-by.ts). It lets a round past the ceiling run, or a piece past the
// fourth, and each is recorded, with the words, in `<counter>.authorized` beside
// the counter, which is never reset.
const PAST_CEILING_BY = (process.env.CODE_REVIEW_PAST_CEILING_BY ?? "").trim();
// No program can tell what free text means, so every word must be on this list,
// which holds approval and the review's own words and none that refuse, and one
// must name the review. An answer with any other word is refused: quote the part
// that approves, or ask with a choice in these words. A landing instruction or a
// request for the normal final pass cannot spend an extra round. The close
// validates its waiver separately.
const APPROVING = new Set(
  (
    "yes yeah ok okay sure please approved go ahead and then also with to for on of in from the a an this that these those " +
    "it them all both each every one two three four five six seven eight nine ten more another again once twice extra next " +
    "remaining rest other full whole review reviews reviewed reviewing round rounds piece pieces read reading check checks " +
    "checking recheck do run start finish complete continue keep going fix fixes fixed fixing repair repairs bug bugs " +
    "finding findings change changes changed file files code test tests spec release publish now today tonight tomorrow later"
  ).split(" "),
);
const NAMES_REVIEW = /\b(?:review(?:s|ed|ing)?|rounds?|pieces?|read(?:ing)?|(?:re)?check(?:s|ing)?)\b/i;
export const pastCeilingApproval = (words: string): boolean => {
  const said = quotedReviewWords(words);
  return (
    authorizedBy(words) &&
    NAMES_REVIEW.test(said) &&
    !said.includes("?") &&
    (said.toLowerCase().match(/[\p{L}\p{N}'’]+/gu) ?? []).every((w) => APPROVING.has(w) || /^[1-9]\d*$/.test(w)) &&
    !/\bfinal\b|\blast\s+review\b/i.test(said)
  );
};
function recordPastCeiling(repoRoot: string, bucket: Bucket, n: number, what: "round" | "piece" = "round"): void {
  const key = counterKey(repoRoot, bucket);
  if (key === "") return;
  const { dir } = roundDirs(bucket);
  mkdirSync(dir, { recursive: true });
  appendFileSync(`${dir}/${key}.authorized`, `${new Date().toISOString()} ${what} ${n}: ${PAST_CEILING_BY}\n`);
  const limit = what === "round" ? `the round-${CEILING} ceiling` : "the four-piece limit";
  err(`[code-review] ${what} ${n} past ${limit}, authorized: ${PAST_CEILING_BY}`);
}

// ── THE REVIEWER OVERRIDE ──
// Every independent vendor out at once — one at its usage limit, another out of
// credit — leaves a finished change with no reviewer, and the gate rightly
// refuses an artifact author in their place. The user can overrule that for a
// change in front of them ("override: use claude").
// CODE_REVIEW_REVIEWER_OVERRIDE_BY carries it, their own words quoted with
// their name and the date as CODE_REVIEW_PAST_CEILING_BY does: the review then
// goes to Claude — read-only (Read, Grep, Glob; no session kept, no MCP), at
// its own default model, from the repo under review — and is recorded as
// claude/opus with the words, on stderr, in the result the receipt keeps, and
// in `<counter>.reviewer-override` beside the round counter. Every other rule
// holds: rounds spend, the ceiling stands, findings must close. Without the
// variable nothing changes. CLAUDE_BIN stands in for the CLI in tests.
const REVIEWER_OVERRIDE_BY = (process.env.CODE_REVIEW_REVIEWER_OVERRIDE_BY ?? "").trim();
/**
 * One Claude review of the prompt, answered into `out` as the chain would:
 * 0 answered, 125 answered in the wrong shape, 124 timed out, 1 failed.
 */
function claudeReview(
  promptFile: string,
  out: string,
  repoRoot: string,
  validator: (file: string) => { rc: number; stderr: string },
  timeoutS: string,
): number {
  const rc = runClaudeReview(promptFile, out, {
    bin: process.env.CLAUDE_BIN || "claude",
    model: "",
    timeoutS,
    cwd: repoRoot,
  });
  if (rc !== 0) return rc;
  process.env.POLICY_CHAIN_VENDOR = "claude";
  process.env.POLICY_CHAIN_MODEL = `opus (reviewer override: ${REVIEWER_OVERRIDE_BY})`;
  const shape = validator(out);
  if (shape.rc !== 0) {
    if (shape.stderr) err(shape.stderr);
    return 125;
  }
  err(`answered: claude/opus (reviewer override: ${REVIEWER_OVERRIDE_BY})`);
  return 0;
}

// ── STILL OPEN ──
// A blocker a follow-up judges still open twice in a row is printed by
// audit-dedupe.ts finish as a STILL OPEN line: the approach, not the patch, is
// wrong. It replaced the REPEAT SPOT line, which guessed the same defect from
// two findings within 25 lines of each other.

// `$(...)` drops trailing newlines; every captured read below goes through it.
const chomp = (s: string): string => s.replace(/\n+$/, "");

// A file under $TMPDIR with a random suffix, created empty — `mktemp -t`.
function mktempFile(prefix: string): string {
  for (;;) {
    const p = join(tmpdir(), `${prefix}${randomBytes(4).toString("hex")}`);
    try {
      writeFileSync(p, "", { flag: "wx" });
      return p;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

interface Captured {
  status: number;
  stdout: string;
}
// Run git with stdout captured and stderr passed through, as `x=$(git …)` did.
function git(args: string[], opts: { env?: NodeJS.ProcessEnv; quiet?: boolean } = {}): Captured {
  const r = spawnSync("git", args, {
    encoding: "utf8",
    env: opts.env ?? process.env,
    stdio: ["ignore", "pipe", opts.quiet ? "ignore" : "inherit"],
    maxBuffer: 1 << 30,
  });
  return { status: r.status ?? (r.error ? 127 : 128), stdout: r.stdout ?? "" };
}

// A byte count, as `printf '%s' "$x" | wc -c` gave it.
const bytes = (s: string): number => Buffer.byteLength(s, "utf8");

// Lines of a text as `while IFS= read -r` reads them: a final unterminated
// line is dropped.
function readLines(text: string): string[] {
  const lines = text.split("\n");
  lines.pop();
  return lines;
}

// `sort` / `sort -u` in the caller's locale, as the pipeline ran it.
function sortLines(text: string, unique: boolean): string {
  const r = spawnSync("sort", unique ? ["-u"] : [], { input: text, encoding: "utf8", maxBuffer: 1 << 30 });
  return chomp(r.stdout ?? "");
}

// The audit owner, the counter key (owner AND repo) and what the owner has
// spent live with the review receipt, in the implement-audit skill's
// audit-dedupe.ts: one owner of the state, durable across a reboot, and a
// repeated full review no longer resets it. A row whose code is in other repos
// runs one loop per repo (CODEX_REVIEW_REPO); keyed on the session alone they
// shared one budget, and parallel loops in one session reached "round 5" after
// one follow-up apiece.

// The shell's $PWD: the inherited PWD when it still names the working
// directory (it keeps a symlinked path as typed), else the real one.
function logicalCwd(): string {
  const cwd = process.cwd();
  const pwd = process.env.PWD ?? "";
  try {
    if (pwd !== "" && realpathSync(pwd) === realpathSync(cwd)) return pwd;
  } catch {
    // a PWD that no longer exists is not the working directory
  }
  return cwd;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const requestedReviewer = process.env.CODE_REVIEW_VENDOR?.trim() || undefined;
  delete process.env.CODE_REVIEW_VENDOR;
  // Every caller names the review's owner and the work's original authors, a
  // scripted one too: evals/caller-contract.eval.ts sets its own loop id and
  // names its fixture's author "human", since no model wrote that diff
  // (Contextium v9.2.0 review).
  const isPiece = argv.length === 4 && argv[2] === "--slice";
  const needsReviewContext =
    argv[0] === "--snapshot" || argv[0] === "--since" || argv[0] === "--fixture" || argv.length === 2 || isPiece;
  if (needsReviewContext && inT3ReviewContext() && !process.env.CODE_REVIEW_LOOP_ID?.trim()) {
    err(
      "Error: CODE_REVIEW_LOOP_ID is required in T3; pass the audit owner's id on every snapshot and review round (.agents/skills/review/SKILL.md § Where things are found).",
    );
    exit(2);
  }

  if (needsReviewContext && argv[0] !== "--snapshot") {
    if (requestedReviewer && REVIEWER_OVERRIDE_BY) {
      err("Error: CODE_REVIEW_VENDOR cannot be combined with CODE_REVIEW_REVIEWER_OVERRIDE_BY.");
      exit(2);
    }
    const authors = reviewAuthorVendors();
    if ("error" in authors) {
      err(`policy-chain: ${authors.error}`);
      exit(2);
    }
  }

  // Per-slot wall clock. CODEX_REVIEW_TIMEOUT_S is kept as an alias so every
  // existing caller and runbook keeps working; the MEANING changed from total to
  // per-slot, which is stated in the header above. An explicit
  // POLICY_CHAIN_SLOT_TIMEOUT_S wins — writing the walker's own knob and having it
  // silently overwritten here is the kind of "I set it and nothing happened" that
  // makes a timeout look un-tunable.
  const configuredSlotTimeout = process.env.POLICY_CHAIN_SLOT_TIMEOUT_S || process.env.CODEX_REVIEW_TIMEOUT_S;
  const configuredSlotMs = Math.round(Number(configuredSlotTimeout) * 1000);
  const SLOT_TIMEOUT =
    configuredSlotTimeout && Number.isFinite(configuredSlotMs) && configuredSlotMs > 0
      ? configuredSlotTimeout
      : DEFAULT_REVIEW_SLOT_TIMEOUT_S;
  process.env.POLICY_CHAIN_SLOT_TIMEOUT_S = SLOT_TIMEOUT;
  // A diff past this budget is REFUSED, not truncated — reviewing a silent slice
  // of a change while reporting a clean pass is the failure this gate prevents.
  const MAX_DIFF_BYTES = Number(process.env.CODEX_REVIEW_MAX_DIFF_BYTES || "400000");

  // The repo whose SHAs get resolved and diffed. CODEX_REVIEW_REPO points it at
  // a SEPARATE repo — a product with its own checkout — so work living there can
  // still get the independent review the gate exists to provide; without it the
  // only way is to copy the script and patch this line, which quietly becomes
  // "we didn't review it".
  // Resolution order: explicit override, then the CALLER's repo — never the
  // script's own location. The caller's repo is the one under review, because
  // every editing session works inside a linked worktree and invokes this script
  // by absolute path out of the main checkout. Deriving the root from the
  // script's path points the review at the main checkout — a tree the session
  // never touched — which yields findings about untouched files, or an EMPTY
  // diff reported as "reviewed clean (NO_FINDINGS)". A gate that reports a pass
  // on work it never read is worse than no gate. That is also why a cwd outside
  // any repo is a one-line failure and not a fallback to the script's checkout.
  const REPO_ROOT =
    process.env.CODEX_REVIEW_REPO ||
    chomp(
      spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
        .stdout ?? "",
    );

  // Checked by the modes that read a repo — a full review, --since, --snapshot —
  // and not by --fixture or the usage line, which have no repo to need.
  // Ask git, don't stat for a `.git` DIRECTORY. In a linked worktree `.git` is a
  // FILE holding a gitdir pointer, so the directory test rejected every worktree —
  // and every editing session runs in one, which would make this gate unrunnable
  // for the sessions it exists to review. Still a real check:
  // a non-repo path fails exactly as before.
  function requireRepo(): void {
    if (REPO_ROOT === "") {
      err(`code-review: not inside a git repository (cwd ${logicalCwd()}) and CODEX_REVIEW_REPO is unset`);
      exit(2);
    }
    if (git(["-C", REPO_ROOT, "rev-parse", "--git-dir"], { quiet: true }).status !== 0) {
      err(`Error: CODEX_REVIEW_REPO is not a git repo: ${REPO_ROOT}`);
      exit(2);
    }
  }

  // ── Argument parsing ──────────────────────────────────────────────────

  // A git read that FAILS is not an empty one. Swallowed, a failed diff is "the
  // fix loop converged" (exit 4, an approve) or a review of part of the change
  // reported as the whole. The review did not happen: exit 1, named.
  function gitReadFailed(sub: string, code: number): never {
    err(
      `Error: git ${sub} failed (exit ${code}) — the review did NOT happen; not reading the failure as an empty diff.`,
    );
    exit(1);
  }
  // `x=$(git …) || git_read_failed <sub> $?`
  function gitRead(sub: string, args: string[]): string {
    const r = git(args);
    if (r.status !== 0) gitReadFailed(sub, r.status);
    return chomp(r.stdout);
  }
  // A path listing, run with -z at the call site: NUL-separated records, never
  // trimmed, so a name git would C-quote or one holding a newline arrives as it
  // is on disk.
  function gitPaths(sub: string, args: string[]): string[] {
    const r = git(args);
    if (r.status !== 0) gitReadFailed(sub, r.status);
    return r.stdout.split("\0").filter((p) => p !== "");
  }

  function usage(): void {
    const me = basename(process.argv[1] ?? "code-review.ts");
    err(`Usage: ${me} <base-sha> <head-sha>   full review`);
    err(`       ${me} <base-sha> <head-sha> --slice <file>   one piece of a full review`);
    err(`       ${me} --since <tree>          follow-up round`);
    err(`       ${me} --since <tree> --final  the one review past the ceiling`);
    err(`       ${me} --snapshot              print a tree SHA`);
    err(`       ${me} --fixture <dir>`);
  }

  // Capture the working tree as a git tree object without touching HEAD, the real
  // index, the stash, or any file on disk. Includes untracked-but-not-ignored
  // files, which is the whole reason this is not `git stash create` — see the
  // header. Writes through GIT_INDEX_FILE pointed at a temp path so the session's
  // own staged state survives untouched. Returns the tree, or null when git
  // could not build or write it.
  function snapshotTree(): string | null {
    const idx = mktempFile("code-review-index-");
    rmSync(idx, { force: true });
    try {
      const env = { ...process.env, GIT_INDEX_FILE: idx };
      const run = (args: string[], errTo: "ignore" | "inherit", out: "ignore" | "pipe" = "ignore") =>
        spawnSync("git", args, { cwd: REPO_ROOT, env, encoding: "utf8", stdio: ["ignore", out, errTo] });
      if (run(["read-tree", "HEAD"], "ignore").status !== 0 && run(["read-tree", "--empty"], "inherit").status !== 0) {
        return null;
      }
      // A failed add leaves the temp index at HEAD's tree; writing it anyway
      // would snapshot "no edits" and let `--since` report a false converged.
      if (!stageAll(REPO_ROOT, { index: idx })) return null;
      const w = run(["write-tree"], "inherit", "pipe");
      if (w.status !== 0) return null;
      return chomp(w.stdout ?? "");
    } finally {
      rmSync(idx, { force: true });
    }
  }

  // ── The blast-radius pack ─────────────────────────────────────────────
  //
  // The reviewer reads a DIFF, and a diff cannot answer "who calls this?". That is
  // a whole finding class an isolated review structurally cannot produce — a
  // signature moves, the three callers in directories the diff never mentions stay
  // broken, and the review comes back clean. Hosted review apps sell exactly that
  // answer over a persistent whole-repo index; blast-radius.ts computes it per
  // review from the working tree instead, so there is no vendor and no index going
  // stale while the session edits.
  //
  // It is pasted into SUBJECT rather than offered as "read any file you need",
  // because the prompt already says that (see the PROMPT block below) and a
  // reviewer that has to choose to go looking mostly does not.
  //
  // FAIL-OPEN, ALWAYS. A missing packer, a packer that exits 2, a packer that
  // hangs — each costs the review its extra context and nothing else. Unknown
  // callers are not a defect, so a packer failure must never become the reason a
  // real diff went unreviewed.
  //
  // Its byte budget is its own (32KiB, inside blast-radius.ts) and is never taken
  // out of MAX_DIFF_BYTES: a large pack shrinking the DIFF would mean reviewing a
  // truncated slice, which is the failure this whole script exists to prevent.
  //
  // CODE_REVIEW_BLAST_RADIUS names the packer program; it is run with node, as
  // every script of this folder is.
  const BLAST_RADIUS = process.env.CODE_REVIEW_BLAST_RADIUS || `${SCRIPT_DIR}/blast-radius.ts`;

  // Bounded, because "fail open" has to include failing to FINISH. The packer
  // greps the repo once per changed symbol, and a pathological pattern or a
  // gigantic tree could sit there — at which point optional context is blocking
  // the review it was only ever meant to enrich, which is worse than no packer.
  const BLAST_RADIUS_TIMEOUT_S = process.env.CODE_REVIEW_BLAST_RADIUS_TIMEOUT_S || "120";

  function blastRadiusPack(files: string[], diffText: string, oldRef: string): string {
    if (files.length === 0) return "";
    if (!existsSync(BLAST_RADIUS) || !statSync(BLAST_RADIUS).isFile()) {
      err(`[code-review] no blast-radius packer at ${BLAST_RADIUS} — reviewing the diff without caller context`);
      return "";
    }

    const dir = mkdtempSync(join(tmpdir(), "code-review-pack-"));
    let rc: number;
    let pack: string;
    try {
      // NUL-separated, as blast-radius.ts reads --files-file.
      writeFileSync(`${dir}/files`, files.map((p) => `${p}\0`).join(""));
      writeFileSync(`${dir}/diff`, `${diffText}\n`);
      // The bound is policy-chain's spawnCapped, which KILLs a packer that
      // ignores TERM; a packer it stops reads as 124.
      const r = spawnCapped(
        Math.max(1, Math.round(Number(BLAST_RADIUS_TIMEOUT_S) * 1000)) || 120_000,
        process.execPath,
        [
          "--experimental-strip-types",
          // Node 22.6-22.17 warn on type stripping; that line is not the packer's.
          "--disable-warning=ExperimentalWarning",
          BLAST_RADIUS,
          "--repo",
          REPO_ROOT,
          "--files-file",
          `${dir}/files`,
          "--diff-file",
          `${dir}/diff`,
          "--old-ref",
          oldRef,
        ],
        {
          env: { ...process.env, CODEX_REVIEW_REPO: REPO_ROOT },
          encoding: "utf8",
          stdio: ["inherit", "pipe", "pipe"],
          maxBuffer: 1 << 30,
        },
      );
      rc = r.status ?? 124;
      pack = chomp(String(r.stdout ?? ""));
      // Forward the packer's stderr BEFORE the temp dir goes. A parser that fell
      // back to regex, or a grammar that would not load, says so here and nowhere
      // else; dropping it makes a degraded pack indistinguishable from a good one.
      for (const l of readLines(String(r.stderr ?? ""))) err(l);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    if (rc === 124) {
      err(
        `[code-review] the blast-radius packer timed out after ${BLAST_RADIUS_TIMEOUT_S}s — reviewing the diff without caller context`,
      );
      return "";
    }
    if (rc !== 0) {
      err(`[code-review] the blast-radius packer exited ${rc} — reviewing the diff without caller context`);
      return "";
    }
    return pack;
  }

  // Where `--snapshot` records every tree it hands out, so `--since` can refuse a
  // ref it did not issue. Same session-keyed shape as the round counter below;
  // overridable for the fixture tests.
  const SNAP_STATE_DIR = process.env.CODE_REVIEW_SNAP_STATE_DIR || join(ownerDir(reviewOwner()), "review-snapshots");

  // The file this session's snapshots are appended to, or null when no key
  // resolves. Callers MUST treat null as "cannot verify" and fall through, never
  // as "reject".
  function snapLedgerPath(): string | null {
    const key = loopKey(REPO_ROOT);
    return key === "" ? null : `${SNAP_STATE_DIR}/${key}`;
  }

  let MODE = "";

  /** `--since <tree> --final`: the one review past the ceiling. */

  let FINAL = false;
  /** A round after the final review that only rechecks bugs already found (MAX_CLOSING). */
  let CLOSING = false;
  /** The last closing round: no review is left for a fix it would ask for. */
  let LAST_CLOSING = false;
  /** The files this follow-up round's diff changed: where a closing round's regression must sit. */
  let ROUND_FILES = new Set<string>();
  /** A first full review: marked spent once a vendor has answered it. */
  let spendReview: () => void = () => {};
  let FIXTURE_DIR = "";
  let BASE_SHA = "";
  let HEAD_SHA = "";
  let PREV_TREE = "";
  /** `--slice <file>`: the piece file naming this piece's paths, NUL-separated. */
  let SLICE_FILE = "";

  if (argv.length === 1 && argv[0] === "--snapshot") {
    requireRepo();
    const snap = snapshotTree();
    if (snap === null) {
      err("Error: could not snapshot the working tree.");
      exit(2);
    }
    // Record it before printing, so a tree the caller can see is always a tree
    // `--since` will accept. Ledger failures are non-fatal: the snapshot is still
    // valid, and refusing to emit one because a /tmp write failed would break the
    // loop this guard exists to protect.
    const ledger = snapLedgerPath();
    if (ledger !== null) {
      try {
        mkdirSync(SNAP_STATE_DIR, { recursive: true });
        appendFileSync(ledger, `${snap}\n`);
      } catch {
        // fail open
      }
    }
    process.stdout.write(`${snap}\n`);
    exit(0);
  } else if (argv.length === 2 && argv[0] === "--fixture") {
    MODE = "fixture";
    FIXTURE_DIR = argv[1] as string;
    if (!existsSync(FIXTURE_DIR) || !statSync(FIXTURE_DIR).isDirectory()) {
      err(`Error: fixture dir not found: ${FIXTURE_DIR}`);
      exit(2);
    }
  } else if ((argv.length === 2 || (argv.length === 3 && argv[2] === "--final")) && argv[0] === "--since") {
    requireRepo();
    MODE = "since";
    PREV_TREE = argv[1] as string;
    FINAL = argv.length === 3;
  } else if (argv.length === 2 || (isPiece && !(argv[0] as string).startsWith("--"))) {
    requireRepo();
    MODE = "range";
    BASE_SHA = argv[0] as string;
    HEAD_SHA = argv[1] as string;
    SLICE_FILE = isPiece ? resolve(argv[3] as string) : "";
  } else {
    usage();
    exit(2);
  }

  // ── Receipt mode ──────────────────────────────────────────────────────
  //
  // With CODE_REVIEW_RESULT_FILE set, the reviewer replies inside one frame —
  // BEGIN_REVIEW_V1, a strict JSON object {findings, coverage}, END_REVIEW_V1 —
  // and this script writes the parsed result there for validate.ts to bind to
  // the reviewed content (.agents/skills/implement-audit/scripts/audit-dedupe.ts). The
  // frame is split and validated BEFORE the finding parser sees anything, and
  // that parser reads only the findings field: a severity marker or the clean
  // sentinel inside the coverage evidence or the narration around the frame is
  // never read as a finding. stdout is unchanged — triage lines only. Without
  // the variable the reply is the plain triage lines it always was, and no
  // receipt can come of it.
  const RESULT_FILE = process.env.CODE_REVIEW_RESULT_FILE || "";
  const RECEIPT = RESULT_FILE !== "";
  let ITEMS: { id: string; text: string }[] = [];
  /** Must-fix/should-fix lines the last receipt left open, shown to a follow-up round. */
  let OPEN_FINDINGS: string[] = [];
  let CHANGED_COVERAGE: string[] = [];
  /**
   * The open findings this round's prompt actually listed, written into the
   * result: the receipt closes one the round was shown and did not re-raise.
   */
  let SHOWN: string[] = [];
  // Improvements the spec did not ask for, and findings outside this build's
  // change (sortFindings): neither holds the build; both go to its report.
  let IDEAS: string[] = [];
  let NOTED: string[] = [];
  /** A closing round's new bugs its repairs did not cause: fixed with a test, never re-reviewed. */
  let LATE: string[] = [];
  /** The build's whole change, from the receipt; null when unknown (no filter). */
  let CHANGE_FILES: Set<string> | null = null;
  /** The build's other worktrees and their changes, from the receipt (audit-dedupe.ts otherRepos). */
  let OTHERS: OtherRepos = { names: [], repos: [], unread: [] };
  /** The open findings about those worktrees, and the files changed there since the last review read them. */
  let OPEN_ELSEWHERE = new Set<string>();
  let MOVED_ELSEWHERE: string[] = [];
  /** The tree each open finding was reported against, by its line: where its line number holds. */
  let OPEN_FINDINGS_AT: Record<string, string> = {};
  /** The same for declared companions: by finding line, then root, the companion's tree. */
  let OPEN_FINDINGS_IN: Record<string, Record<string, string>> = {};
  /** Open findings this round found at a line the trunk's import wrote: noted, and closed in the receipt. */
  const RELEASED: string[] = [];
  /** Per repo (canonical root), what attributing a line to the trunk's import needs; empty without a baseline. */
  const TRUNK = new Map<string, TrunkImport>();
  /** The trunk commit that wrote each finding spot (set by a follow-up round with a baseline). */
  let trunkLinesAt: (spots: { file: string; line: number }[]) => Map<string, Map<number, string>> = () => new Map();
  /**
   * The builder's evidence that an open finding is not a bug, by its id:
   * CODE_REVIEW_REBUTTAL_FILE, one `<id>: <evidence>` line each. A round can
   * judge it even when no source changed.
   */
  const REBUTTALS = new Map<string, string>();
  if (process.env.CODE_REVIEW_REBUTTAL_FILE) {
    try {
      for (const l of readFileSync(process.env.CODE_REVIEW_REBUTTAL_FILE, "utf8").split("\n")) {
        const m = /^\s*(F[0-9a-f]{6})\s*:\s*(.+?)\s*$/.exec(l);
        if (m) REBUTTALS.set(m[1] as string, m[2] as string);
        else if (l.trim() !== "") {
          err(`Error: CODE_REVIEW_REBUTTAL_FILE line is not "<F-id>: <evidence>": ${l}`);
          exit(2);
        }
      }
    } catch (e) {
      err(`Error: CODE_REVIEW_REBUTTAL_FILE could not be read: ${(e as Error).message}`);
      exit(2);
    }
  }
  if (RECEIPT && process.env.CODE_REVIEW_COVERAGE_FILE) {
    try {
      const v = JSON.parse(readFileSync(process.env.CODE_REVIEW_COVERAGE_FILE, "utf8")) as {
        items?: unknown;
        openFindings?: unknown;
        changedCoverage?: unknown;
        changeFiles?: unknown;
        openFindingsAt?: unknown;
        openFindingsIn?: unknown;
        otherRepos?: unknown;
        openElsewhere?: unknown;
        movedElsewhere?: unknown;
      };
      if (v.changeFiles !== undefined) {
        if (!Array.isArray(v.changeFiles) || !v.changeFiles.every((x) => typeof x === "string"))
          throw new Error("changeFiles must be a list of strings");
        CHANGE_FILES = new Set(v.changeFiles as string[]);
      }
      const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((y) => typeof y === "string");
      for (const k of ["openElsewhere", "movedElsewhere"] as const)
        if (v[k] !== undefined && !strings(v[k])) throw new Error(`${k} must be a list of strings`);
      OPEN_ELSEWHERE = new Set((v.openElsewhere as string[] | undefined) ?? []);
      MOVED_ELSEWHERE = (v.movedElsewhere as string[] | undefined) ?? [];
      if (v.otherRepos !== undefined) {
        const o = v.otherRepos as OtherRepos | null;
        if (
          !strings(o?.names) ||
          !strings(o?.unread) ||
          !Array.isArray(o?.repos) ||
          !o.repos.every((r) => typeof r?.root === "string" && strings(r.names) && strings(r.files))
        )
          throw new Error("otherRepos must hold names, unread and a list of {root, names, files}");
        OTHERS = o;
      }
      if (v.openFindingsAt !== undefined) {
        const at = v.openFindingsAt;
        if (
          typeof at !== "object" ||
          at === null ||
          Array.isArray(at) ||
          !Object.values(at).every((x) => typeof x === "string")
        )
          throw new Error("openFindingsAt must map finding lines to trees");
        OPEN_FINDINGS_AT = at as Record<string, string>;
      }
      if (v.openFindingsIn !== undefined) {
        const at = v.openFindingsIn;
        const isMap = (x: unknown): x is Record<string, unknown> =>
          typeof x === "object" && x !== null && !Array.isArray(x);
        if (
          !isMap(at) ||
          !Object.values(at).every((m) => isMap(m) && Object.values(m).every((t) => typeof t === "string"))
        )
          throw new Error("openFindingsIn must map finding lines to each companion's tree");
        OPEN_FINDINGS_IN = at as Record<string, Record<string, string>>;
      }
      if (v.openFindings !== undefined) {
        if (!Array.isArray(v.openFindings) || !v.openFindings.every((x) => typeof x === "string"))
          throw new Error("openFindings must be a list of strings");
        OPEN_FINDINGS = v.openFindings as string[];
      }
      if (!Array.isArray(v.items) || !v.items.every((i) => typeof i?.id === "string" && typeof i?.text === "string"))
        throw new Error("items must be a list of {id, text}");
      ITEMS = v.items as { id: string; text: string }[];
      if (v.changedCoverage !== undefined) {
        if (!Array.isArray(v.changedCoverage) || !v.changedCoverage.every((x) => typeof x === "string"))
          throw new Error("changedCoverage must be a list of strings");
        CHANGED_COVERAGE = v.changedCoverage as string[];
      }
    } catch (e) {
      err(`Error: CODE_REVIEW_COVERAGE_FILE could not be read: ${(e as Error).message}`);
      exit(2);
    }
  }
  // What a finding is sorted against: this review's change and the build's other
  // worktrees'. What a round's diff holds is still CHANGE_FILES alone.
  const BUILD_CHANGE = CHANGE_FILES === null ? null : buildChange(CHANGE_FILES, OTHERS.repos);
  const FRAME_MAX = 64 * 1024;
  type Coverage = { id: string; status: "checked" | "unchecked"; evidence: string[] };
  type FrameVerdict = { id: string; verdict: string; evidence: string };
  function parseFrame(
    text: string,
  ): { findings: string; coverage: Coverage[]; verdicts: FrameVerdict[] } | { error: string } {
    const lines = text.split("\n");
    // Grok's JSON envelope joins assistant turns without a separator. Its
    // final frame can therefore touch earlier narration (live probe 2026-11-06).
    // Read the delimited body, as before, without depending on that separator.
    // Keep exact marker counts and the strict body/schema checks below.
    const b = lines.flatMap((l, i) => (/BEGIN_REVIEW_V1\s*$/.test(l) ? [i] : []));
    const e = lines.flatMap((l, i) => (l.trim() === "END_REVIEW_V1" ? [i] : []));
    if (b.length === 0 && e.length === 0) return { error: "no BEGIN_REVIEW_V1 frame" };
    if (b.length !== 1 || e.length !== 1 || (b[0] as number) > (e[0] as number))
      return { error: "the reply needs exactly one BEGIN_REVIEW_V1 … END_REVIEW_V1 frame" };
    const body = lines.slice((b[0] as number) + 1, e[0]).join("\n");
    if (bytes(body) > FRAME_MAX) return { error: `the frame is over ${FRAME_MAX} bytes` };
    let v: unknown;
    try {
      v = parseStrictJson(body);
    } catch (x) {
      return { error: `the frame is not strict JSON: ${(x as Error).message}` };
    }
    const obj = (o: unknown): o is Record<string, unknown> => typeof o === "object" && o !== null && !Array.isArray(o);
    if (!obj(v)) return { error: "the frame is not a JSON object" };
    const keys = Object.keys(v).sort().join(",");
    const wantKeys = SHOWN.length > 0 ? "coverage,findings,verdicts" : "coverage,findings";
    if (keys !== wantKeys) return { error: `the frame's keys are ${keys}, not ${wantKeys}` };
    // Every open finding the prompt listed gets exactly one verdict by its id:
    // an omission is not a judgment.
    let verdicts: { id: string; verdict: string; evidence: string }[] = [];
    if (SHOWN.length > 0) {
      if (!Array.isArray(v.verdicts)) return { error: "verdicts is not an array" };
      const ids = new Set(SHOWN.map(findingId));
      const got = new Set<string>();
      for (const x of v.verdicts) {
        if (!obj(x) || Object.keys(x).sort().join(",") !== "evidence,id,verdict")
          return { error: "a verdict is not exactly {id, verdict, evidence}" };
        if (typeof x.id !== "string" || !ids.has(x.id))
          return { error: `a verdict names an unknown finding ${String(x.id)}` };
        if (got.has(x.id)) return { error: `${x.id} has two verdicts` };
        got.add(x.id);
        if (typeof x.verdict !== "string" || !(VERDICTS as readonly string[]).includes(x.verdict))
          return { error: `${x.id}'s verdict is not fixed, disproved or open` };
        if (typeof x.evidence !== "string" || x.evidence.trim() === "" || x.evidence.length > 4000)
          return { error: `${x.id}'s evidence is empty or too long` };
      }
      const missing = [...ids].filter((id) => !got.has(id));
      if (missing.length > 0) return { error: `verdicts omit ${missing.join(", ")}` };
      verdicts = v.verdicts as typeof verdicts;
    }
    if (typeof v.findings !== "string" || v.findings.trim() === "") return { error: "findings is empty" };
    // The findings field is the review, so it is held to the review's shape here,
    // inside the chain's shape test: exactly NO_FINDINGS, or only triage lines.
    // Narration in it is an unusable answer, and the chain tries the next slot.
    const findingLines = v.findings.split("\n").filter((l) => l.trim() !== "");
    if (
      !(findingLines.length === 1 && findingLines[0]?.trim() === "NO_FINDINGS") &&
      !findingLines.every((l) => /^\[(?:must-fix|should-fix|nit|idea)\]/.test(l.trim()))
    )
      return { error: "findings is neither NO_FINDINGS nor only triage lines" };
    if (!Array.isArray(v.coverage)) return { error: "coverage is not an array" };
    const want = new Set(ITEMS.map((i) => i.id));
    const seen = new Set<string>();
    for (const c of v.coverage) {
      if (!obj(c) || Object.keys(c).sort().join(",") !== "evidence,id,status")
        return { error: "a coverage entry is not exactly {id, status, evidence}" };
      if (typeof c.id !== "string" || !want.has(c.id))
        return { error: `coverage names an unknown item ${String(c.id)}` };
      if (seen.has(c.id)) return { error: `coverage names ${c.id} twice` };
      seen.add(c.id);
      if (c.status !== "checked" && c.status !== "unchecked")
        return { error: `${c.id}'s status is not checked or unchecked` };
      if (!Array.isArray(c.evidence) || !c.evidence.every((x) => typeof x === "string" && x.length <= 4000))
        return { error: `${c.id}'s evidence is not a list of short strings` };
    }
    const missing = [...want].filter((id) => !seen.has(id));
    if (missing.length > 0) return { error: `coverage omits ${missing.join(", ")}` };
    // Handed on trimmed, so the finding parser reads exactly what the shape
    // test accepted ("NO_FINDINGS " is the sentinel in both).
    return { findings: findingLines.map((l) => l.trim()).join("\n"), coverage: v.coverage as Coverage[], verdicts };
  }
  const REPLY_FORMAT = RECEIPT
    ? `REPLY FRAME — this review is recorded as a coverage receipt. Reply with exactly
three parts and nothing else: a line holding only BEGIN_REVIEW_V1, one JSON
object, and a line holding only END_REVIEW_V1:

BEGIN_REVIEW_V1
{"findings": "<the triage lines, joined by \\n, or exactly NO_FINDINGS>", "coverage": [{"id": "<item id>", "status": "checked", "evidence": ["<file:line you read, or the recorded run you inspected>"]}]}
END_REVIEW_V1

"findings" holds the triage lines in the strict format above, or exactly
NO_FINDINGS when you reviewed the code and found nothing — never empty.
"coverage" has one entry per COVERAGE ITEM below, every id exactly once:
"checked" with the evidence you actually read, or "unchecked" with why you
could not check it. Never mark an item checked that you did not read. No other
keys, and no text outside the frame.

COVERAGE ITEMS:
${ITEMS.map((i) => `- ${i.id}: ${i.text}`).join("\n") || "(none declared — return an empty coverage array)"}
`
    : `IF YOU REVIEWED THE CODE AND FOUND NOTHING, emit exactly this one line and
nothing else:

NO_FINDINGS

That sentinel is REQUIRED for a clean review. Emitting nothing at all is
indistinguishable from a crash, and the caller treats silence as a FAILED
review rather than a pass. Never emit an empty response.

Be concise. No prose introduction. No summary at the end. Just findings.
`;

  // ── Build the review subject ──────────────────────────────────────────

  let SUBJECT = "";
  let SUBJECT_LABEL = "";
  let DIRTY_NOTE = "";
  let ROUND_NOTE = "";
  let PIECE_NOTE = "";

  if (MODE === "range") {
    // ── A PIECE ──
    //
    // A change too large for one review call is reviewed as pieces: each one
    // a full review over the same base and head that reads only the paths its
    // piece file lists (NUL-separated, repo-relative), so a name holding a
    // space, a newline or a wildcard stays one path. audit-dedupe.ts keeps the
    // completed pieces and combines a set that read every changed file into
    // one receipt. A list that is unreadable, empty or names a path outside
    // the repo is a caller error before anything else, and spends nothing.
    let PIECE: Set<string> | null = null;
    if (SLICE_FILE !== "") {
      let raw: string;
      try {
        raw = readFileSync(SLICE_FILE, "utf8");
      } catch (e) {
        err(`Error: the piece file ${SLICE_FILE} could not be read: ${(e as Error).message}`);
        exit(2);
      }
      const paths = raw.split("\0").filter((p) => p !== "");
      if (paths.length === 0) {
        err(`Error: the piece file ${SLICE_FILE} names no path (paths are NUL-separated).`);
        exit(2);
      }
      for (const p of paths) {
        const parts = p.split("/");
        if (p.startsWith("/") || parts.includes("..") || parts.includes(".") || parts.includes("")) {
          err(`Error: the piece file names ${JSON.stringify(p)}, which is not a repo-relative path inside the repo.`);
          exit(2);
        }
      }
      PIECE = new Set(paths);
    }
    process.chdir(REPO_ROOT);

    const base = git(["rev-parse", "--verify", `${BASE_SHA}^{commit}`], { quiet: true });
    if (base.status !== 0) {
      err(`Error: cannot resolve base SHA: ${BASE_SHA}`);
      exit(2);
    }
    const head = git(["rev-parse", "--verify", `${HEAD_SHA}^{commit}`], { quiet: true });
    if (head.status !== 0) {
      err(`Error: cannot resolve head SHA: ${HEAD_SHA}`);
      exit(2);
    }
    const baseResolved = chomp(base.stdout);
    const headResolved = chomp(head.stdout);

    // Reviewing a nonsense range is worse than refusing one.
    if (git(["merge-base", "--is-ancestor", baseResolved, headResolved], { quiet: true }).status !== 0) {
      err(`Error: base ${BASE_SHA} is not an ancestor of head ${HEAD_SHA}`);
      exit(2);
    }

    // Uncommitted state is reviewed as-is — /implement-audit runs pre-commit by
    // design — but the reviewer is told, so it never reports on a tree it did not
    // see.
    if (
      git(["diff", "--quiet"], { quiet: true }).status !== 0 ||
      git(["diff", "--cached", "--quiet"], { quiet: true }).status !== 0
    ) {
      DIRTY_NOTE = `NOTE: the working tree has uncommitted changes. The diff below is
the committed range PLUS uncommitted work; you are NOT reviewing a clean tree.`;
    }

    // ── A REPEATED FULL REVIEW IS A ROUND, NOT A NEW LOOP ──
    //
    // A full review used to reset this loop's counter, on the theory that a
    // session reviewing four unrelated changes is four loops. It also meant a
    // full retry of the SAME change bought four more rounds and another final
    // pass, so the ceiling bounded nothing. Now one implementation task is one
    // owner: its first full review is round 1, and any later full review of the
    // same owner and repo spends a round like a `--since` does. A genuinely new
    // change starts in a new owning thread, which has its own counter.
    //
    // The ceiling is checked here, before anything is read; the round itself is
    // spent only after the empty-diff and byte-budget refusals below. A
    // refused review made no call, and refusing it again is deterministic, so
    // spending on it bought nothing — and a misjudged piece would burn one of
    // the rounds a piece set has. The `--since` branch already refused
    // before it spent.
    const BUCKET: Bucket =
      process.env.CODE_REVIEW_BUCKET === "merge" ? "merge" : process.env.CODE_REVIEW_BUCKET === "qa" ? "qa" : "build";
    {
      const spent = readSpend(REPO_ROOT, BUCKET);
      if (spent !== null && "unknown" in spent) {
        err(`Error: ${nextLoopStep(spent, BUCKET, CEILING)}. This audit's review allowance is treated as spent.`);
        exit(5);
      }
      // A piece of the first review, while no fix round has run, is part of
      // that one review: a set counts once, up to four pieces, or
      // as many as the user approves for a change too large for four.
      // Until then each piece spent a round, so a four-piece set used up the
      // whole fix allowance before the first repair.
      if (PIECE && spent !== null && spent.full && spent.rounds === 0) {
        const pieces = spent.pieces ?? 0;
        const fifth = pieces >= 3;
        if (fifth && !pastCeilingApproval(PAST_CEILING_BY)) {
          err("Error: a first review fits in four pieces, and this would be the fifth.");
          err("Group the remaining files into the pieces you have, or review the fixes with --since. A change");
          err("over four pieces' size needs the user's approval to read the rest: CODE_REVIEW_PAST_CEILING_BY.");
          exit(5);
        }
        spendReview = () => {
          writeSpend(REPO_ROOT, BUCKET, { ...spent, pieces: pieces + 1 });
          if (fifth) recordPastCeiling(REPO_ROOT, BUCKET, pieces + 2, "piece");
          err(`[code-review] piece ${pieces + 2} of the first review — the set counts as one review`);
        };
      } else if (spent !== null && (spent.full || spent.rounds > 0)) {
        const round = spent.rounds + 2;
        const approved = round > CEILING && pastCeilingApproval(PAST_CEILING_BY);
        if (round > CEILING && !approved) {
          err(`Error: a repeated full review would be round ${round}; the fix loop's ceiling is ${CEILING}.`);
          err("A full review does not start a new loop for the same change; review the fixes since the last round.");
          err(`Next: ${nextLoopStep(spent, BUCKET, CEILING)}.`);
          if (PIECE) err("A piece set fits in four pieces; the files no piece has read stay unreviewed.");
          exit(5);
        }
        if (approved) closeChecksBeforeLastRound(REPO_ROOT, "a round past the ceiling");
        spendReview = () => {
          writeSpend(REPO_ROOT, BUCKET, { ...spent, rounds: spent.rounds + 1 });
          if (approved) recordPastCeiling(REPO_ROOT, BUCKET, round);
          else err(`[code-review] a repeated full review — round ${round} of at most ${CEILING}`);
        };
      } else {
        if (spent !== null) spendReview = () => writeSpend(REPO_ROOT, BUCKET, { ...spent, full: true });
      }
    }

    // A piece lists its renames' two names separately, so its name reads keep
    // a rename as two paths, as audit-dedupe.ts counts what changed.
    const renames = PIECE ? ["--no-renames"] : [];
    const allChanged = gitPaths("diff", ["diff", "-z", ...renames, "--name-only", baseResolved, headResolved]);
    const allTracked = gitPaths("diff", ["diff", "-z", ...renames, "--name-only", "HEAD"]);

    // `git diff HEAD` shows only files git already TRACKS, so a file the session
    // created and has not staged is invisible to it. That is a false GREEN, not a
    // gap in coverage: a brand-new script goes through a round-1 review unread
    // and the review still reports clean. The --since
    // path never had this hole (its snapshot writes untracked files into a temp
    // index), so this is the two-arg form catching up. --exclude-standard keeps
    // build output and other gitignored noise out.
    const allUntracked = gitPaths("ls-files", ["ls-files", "-z", "--others", "--exclude-standard", ...NO_SCRATCH_LS]);
    // A piece keeps the changed paths its file names, compared as exact strings.
    const inPiece = (p: string): boolean => PIECE === null || PIECE.has(p);
    const changedFiles = allChanged.filter(inPiece);
    const trackedFiles = allTracked.filter(inPiece);
    const untrackedList = allUntracked.filter(inPiece);
    const workingFiles = [...trackedFiles, ...untrackedList];
    // Each kept path as a LITERAL pathspec, so `*`, `?`, `[x]` or a leading
    // `:` in a name selects that file alone. A piece whose read holds no path
    // skips the read: `git diff` with no pathspec would read everything.
    const only = (paths: string[]): string[] | null =>
      PIECE === null ? [] : paths.length === 0 ? null : ["--", ...paths.map((p) => `:(literal)${p}`)];

    // Each read is checked on its own: a failed one would drop that part of the
    // change and review the rest as if whole.
    const committedSpec = only(changedFiles);
    const workingSpec = only(trackedFiles);
    const committedDiff =
      committedSpec === null ? "" : gitRead("diff", ["diff", ...renames, baseResolved, headResolved, ...committedSpec]);
    const workingDiff = workingSpec === null ? "" : gitRead("diff", ["diff", ...renames, "HEAD", ...workingSpec]);
    let untrackedDiff = "";
    for (const u of untrackedList) {
      // --no-index against /dev/null renders a whole untracked file as an
      // addition; it exits 1 on any difference, which is the normal case here.
      const one = git(["diff", "--no-index", "--", "/dev/null", u]);
      if (one.status > 1) gitReadFailed("diff", one.status);
      untrackedDiff += `${chomp(one.stdout)}\n`;
    }
    // Trailing newlines dropped, so three empty reads are an empty diff.
    const diffBody = chomp(`${committedDiff}\n${workingDiff}\n${untrackedDiff}`);

    const diffBytes = bytes(diffBody);
    // Backstop for the wrong-tree class above. There is no such thing as a clean
    // review of nothing: an empty diff means the range or the repo is wrong, and
    // reporting NO_FINDINGS on it hands the caller a passing gate for work that was
    // never read. Refuse loudly instead — the caller treats exit 1 as "not
    // reviewed", which is the truth.
    if (diffBytes === 0) {
      err(`Error: the ${PIECE ? "piece's " : ""}diff is empty — nothing was reviewed.`);
      err(`  repo:  ${REPO_ROOT}`);
      err(`  range: ${baseResolved.slice(0, 8)}..${headResolved.slice(0, 8)} (plus uncommitted)`);
      if (PIECE) err(`  piece: ${SLICE_FILE} names no path this range or the working tree changed`);
      err("This usually means the resolved repo is not the tree holding the work");
      err("(a session worktree invoking the script from the main checkout), or the");
      err("SHA range is wrong. Set CODEX_REVIEW_REPO or fix the range and re-run.");
      exit(1);
    }
    if (diffBytes > MAX_DIFF_BYTES) {
      err(`Error: ${PIECE ? "the piece's " : ""}diff is ${diffBytes} bytes, over the ${MAX_DIFF_BYTES}-byte budget.`);
      err("Refusing rather than reviewing a truncated slice. Review it as pieces by file over");
      err("this one base and head (--slice <file>, at most four), or raise");
      err("CODEX_REVIEW_MAX_DIFF_BYTES deliberately. Nothing was spent.");
      exit(1);
    }

    // What the reviewer is told about the rest of the change: the changed
    // paths outside this piece, which other pieces read.
    if (PIECE) {
      const read = new Set([...changedFiles, ...workingFiles]);
      const others = [...new Set([...allChanged, ...allTracked, ...allUntracked])].filter((p) => !read.has(p));
      PIECE_NOTE = `THIS IS ONE PIECE OF A LARGER REVIEW (${basename(SLICE_FILE)}): ${read.size} of the
changed files, over the same base and head as the other pieces. ${others.length} other changed file(s)
are reviewed in other pieces; their diff is not below. Read them in the repo for
context whenever a finding depends on them — a caller outside this piece that a
change inside it breaks is a finding in this piece.`;
    }

    SUBJECT_LABEL = `diff ${baseResolved.slice(0, 8)}..${headResolved.slice(0, 8)}${PIECE ? ` (piece ${basename(SLICE_FILE)})` : ""}`;
    // The pack's file list is the UNION of both lists above — the same bytes the
    // reviewer is about to read, so the pack can never cite a file the diff did
    // not show it.
    const packFiles = [...new Set([...changedFiles, ...workingFiles])].sort();
    const packSpec = only(packFiles.filter((p) => !untrackedList.includes(p)));

    // …but the DIFF it gets is not the one above. `diffBody` concatenates two
    // diffs with two different bases (base..head, then HEAD..working-tree), so for
    // a file touched in both, the committed hunks' new-side line numbers index the
    // HEAD version while the packer parses the WORKING TREE — and an export added
    // after the base and then deleted in the working tree exists in neither side
    // it can reach. Both make the pack name the wrong symbol with full confidence.
    //
    // One diff, one pair of endpoints: base on the old side, the working tree on
    // the new side. `git diff <base>` is exactly that for tracked files, and the
    // untracked walk supplies the rest. Now every new-side line number indexes the
    // bytes the packer reads, and `--old-ref $baseResolved` is precisely the tree
    // the `-` lines came from.
    // The pack fails open, so a failed read here does not stop the review — but
    // it is said: a pack built on part of the diff names fewer callers than it
    // should, and "no callers found" must not read as a fact.
    // (`git diff` exits non-zero only on an error; `--no-index` exits 1 for "the
    // files differ", which is the normal case, and 2 or more on an error.)
    let packRc = 0;
    let packDiff = "";
    if (packSpec !== null) {
      const pd = git(["diff", ...renames, baseResolved, ...packSpec], { quiet: true });
      if (pd.status !== 0) packRc = pd.status;
      packDiff = chomp(pd.stdout);
    }
    for (const u of untrackedList) {
      const one = git(["diff", "--no-index", "--", "/dev/null", u], { quiet: true });
      if (one.status > 1) packRc = one.status;
      packDiff += `\n${chomp(one.stdout)}`;
    }
    if (packRc !== 0) {
      err(
        `[code-review] the blast-radius diff could not be read (git exit ${packRc}) — the caller context in this review is incomplete`,
      );
    }
    const blastPack = blastRadiusPack(packFiles, packDiff, baseResolved);
    SUBJECT = `CHANGED FILES (committed range):
${changedFiles.join("\n") || "(none)"}

CHANGED FILES (uncommitted, vs HEAD):
${workingFiles.join("\n") || "(none)"}
${blastPack ? `\n${blastPack}` : ""}

DIFF:
${diffBody}`;
  } else if (MODE === "since") {
    process.chdir(REPO_ROOT);

    if (git(["rev-parse", "--verify", `${PREV_TREE}^{tree}`], { quiet: true }).status !== 0) {
      err(`Error: --since needs a tree written by --snapshot; cannot resolve: ${PREV_TREE}`);
      exit(2);
    }

    // Resolving to a tree is NOT enough, and the gap is not theoretical: EVERY
    // commit resolves to a tree, so a commit sha — the thing a caller reaches for
    // by mistake — passes the check above and gets reviewed as if it were a
    // snapshot, producing confident findings about files the session never
    // touched, because the diff spans other sessions' commits on main.
    //
    // T3 requires a stable audit-owner key and an issued snapshot for this repo.
    // With no owner at all (an ambiguous T3 context) it falls through. An
    // existing ledger missing this tree is always a rejection.
    const ledger = snapLedgerPath();
    const legacy =
      !process.env.CODE_REVIEW_SNAP_STATE_DIR && loopKey(REPO_ROOT) !== ""
        ? `/tmp/code-review-snapshots/${loopKey(REPO_ROOT)}`
        : null;
    const known = new Set<string>();
    for (const file of [ledger, legacy]) {
      if (file && existsSync(file) && statSync(file).isFile()) {
        try {
          for (const tree of readLines(readFileSync(file, "utf8"))) known.add(tree);
        } catch {
          /* the receipt below can recover issued trees */
        }
      }
    }
    // An old /tmp ledger can disappear on restart. A completed independent
    // review already established that its stored pre-review tree was issued.
    const state = readState(reviewOwner());
    let restartBase = "";
    if (!("corrupt" in state)) {
      const rs = state.state.repos[canonicalRepo(REPO_ROOT)];
      for (const r of [rs?.receipt, rs?.last, rs?.approvedReceipt])
        if (r?.status === "complete" && r.reviewer) known.add(r.tree);
      // A standalone restart uses its proven trunk merge base as the clean
      // snapshot. Review the full current diff with the normal follow-up budget.
      const restart = rs?.receipt;
      if (
        restart?.restartedAfterLanding &&
        restart.status === "incomplete" &&
        restart.mode === "range" &&
        restart.since === PREV_TREE &&
        chomp(git(["rev-parse", "--verify", `${restart.base}^{tree}`], { quiet: true }).stdout) === PREV_TREE
      ) {
        known.add(PREV_TREE);
        restartBase = restart.base;
      }
    }
    if (process.env.CODE_REVIEW_LOOP_ID && known.size === 0) {
      err(
        `Error: --since was given a ref this audit's --snapshot never issued: ${PREV_TREE} (no snapshot ledger for this repo)`,
      );
      exit(2);
    }
    if (ledger !== null && (known.size > 0 || existsSync(ledger))) {
      if (!known.has(PREV_TREE)) {
        err(`Error: --since was given a ref this session's --snapshot never issued: ${PREV_TREE}`);
        err("A commit sha resolves to a tree and will pass the resolve check above, so it");
        err("would silently review everything between that commit and now — including other");
        err("sessions' work. Pass the tree printed by the --snapshot taken just before the");
        err("PREVIOUS round. Snapshots issued this session:");
        for (const s of known) err(`  ${s}`);
        exit(2);
      }
    }

    const nowTree = snapshotTree();
    if (nowTree === null) {
      err("Error: could not snapshot the working tree for the follow-up round.");
      exit(2);
    }

    // An upstream-merge review reads only this build's work since its last
    // review: what changed against the clean-merge baseline below, or, where
    // none could be built, this branch's files and the covered ones that moved
    // (audit-dedupe.ts mergeReviewPaths, handed over as CODE_REVIEW_PATHS_FILE).
    // The rest of what the trunk imported, other rows' hunks in a shared file
    // included, is other sessions' reviewed work; diffing it made every review
    // after merging a busy trunk too big to send, and held one build on
    // another's code. An empty
    // list reads nothing — git would read an empty pathspec file as "everything".
    const PATHS_FILE = process.env.CODE_REVIEW_BUCKET === "merge" ? (process.env.CODE_REVIEW_PATHS_FILE ?? "") : "";
    let only: string[] | null = null;
    if (PATHS_FILE !== "") {
      try {
        only = readFileSync(PATHS_FILE, "utf8")
          .split("\0")
          .filter((p) => p !== "");
      } catch (e) {
        err(`Error: CODE_REVIEW_PATHS_FILE could not be read: ${(e as Error).message}`);
        exit(2);
      }
    }
    // ── The clean-merge baseline ──
    // When the delta since the last review holds a trunk merge, the receipt
    // keeper hands over a baseline per repo (audit-dedupe.ts mergeBaseline,
    // CODE_REVIEW_BASELINE_FILE): the last reviewed tree with only the trunk's
    // import applied. This round diffs from it, so the reviewer reads this
    // build's fixes and conflict resolutions and none of another row's hunks
    // in a shared file; a file git could not merge as text is diffed from the
    // last review as before. Each entry is recomputed here from the receipt
    // the --since tree belongs to and refused (exit 2, nothing spent) unless it
    // matches: a baseline is a narrower review, so it is never taken on trust.
    const BASELINE_FILE = process.env.CODE_REVIEW_BASELINE_FILE ?? "";
    let BASELINE: { tree: string; fallback: string[] } | null = null;
    if (BASELINE_FILE !== "") {
      const refuse = (why: string): never => {
        err(`Error: CODE_REVIEW_BASELINE_FILE ${why} — no review ran.`);
        return exit(2);
      };
      let entries: Record<string, Record<string, unknown>> = {};
      try {
        const v = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as unknown;
        if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("not a JSON object");
        entries = v as Record<string, Record<string, unknown>>;
      } catch (e) {
        refuse(`could not be read: ${(e as Error).message}`);
      }
      const st = readState(reviewOwner());
      if ("corrupt" in st) refuse(`cannot be checked: ${st.corrupt}`);
      const rs = "state" in st ? st.state.repos[canonicalRepo(REPO_ROOT)] : undefined;
      const prior = [rs?.last, rs?.approvedReceipt, rs?.receipt].find(
        (r) => r?.status === "complete" && r.tree === PREV_TREE,
      );
      if (!prior) refuse(`names a baseline, but no completed review of ${PREV_TREE} is recorded`);
      const self = canonicalRepo(REPO_ROOT);
      for (const [root, e] of Object.entries(entries)) {
        const at = `for ${root}`;
        if (typeof e !== "object" || e === null) refuse(`${at} is not an object`);
        const { prevTree, prevHead, prevMergeHead, incoming, tree, fallback } = e;
        if (
          typeof prevTree !== "string" ||
          typeof prevHead !== "string" ||
          typeof incoming !== "string" ||
          typeof tree !== "string" ||
          !(prevMergeHead === null || typeof prevMergeHead === "string") ||
          !Array.isArray(fallback) ||
          !fallback.every((x) => typeof x === "string")
        )
          refuse(`${at} does not hold prevTree, prevHead, prevMergeHead, incoming, tree and fallback`);
        const primary = canonicalRepo(root) === self;
        const companion = !primary && prior?.companionTrees?.[root] !== undefined;
        if (!primary && !companion) refuse(`names ${root}, which is not the repo under review or a declared companion`);
        const want = primary
          ? { prevTree: prior?.tree, prevHead: prior?.head, prevMergeHead: prior?.mergeHead ?? null }
          : {
              prevTree: prior?.companionTrees?.[root],
              prevHead: prior?.companionHeads?.[root],
              prevMergeHead: prior?.companionMergeHeads?.[root] ?? null,
            };
        if (prevTree !== want.prevTree || prevHead !== want.prevHead || prevMergeHead !== want.prevMergeHead)
          refuse(`${at} does not start from the last completed review's tree, HEAD and staged merge`);
        if (!incomingParents(root, prevHead as string).includes(incoming as string))
          refuse(`${at} names ${incoming}, which no trunk merge since the last review brought in`);
        const again = mergeBaseline(
          root,
          prevTree as string,
          prevHead as string,
          prevMergeHead as string | null,
          incoming as string,
        );
        if (again.tree === null) refuse(`${at} cannot be rebuilt: ${again.reason}`);
        if (
          again.tree !== tree ||
          JSON.stringify([...(again.tree === null ? [] : again.fallback)].sort()) !==
            JSON.stringify([...(fallback as string[])].sort())
        )
          refuse(`${at} does not match the baseline rebuilt from the review`);
        if (again.tree === null) continue;
        const now = primary ? nowTree : snapshotOf(root);
        if (now === null) refuse(`${at}: the companion could not be snapshotted`);
        TRUNK.set(canonicalRepo(root), {
          repo: root,
          prevTree: prevTree as string,
          baselineTree: again.tree,
          branchBase: branchBase(root, ""),
          nowTree: now as string,
          incoming: incoming as string,
          base: again.base,
          fallback: again.fallback,
        });
        if (primary) BASELINE = { tree: again.tree, fallback: again.fallback };
      }
      if (BASELINE) {
        const b: { tree: string; fallback: string[] } = BASELINE;
        if (only === null) only = baselineDelta(REPO_ROOT, PREV_TREE, b, nowTree);
        err(
          `[code-review] diffing from the clean-merge baseline ${b.tree.slice(0, 8)}: the trunk's own hunks are left out${b.fallback.length > 0 ? `; ${b.fallback.length} file(s) git could not merge as text are diffed from the last review` : ""}`,
        );
      }
    }
    /**
     * The trunk commit that wrote each of <spots>, keyed as sortFindings looks
     * a finding's file up (its change key, `./` dropped). Empty without a baseline.
     */
    trunkLinesAt = (spots: { file: string; line: number }[]): Map<string, Map<number, string>> => {
      const out = new Map<string, Map<number, string>>();
      if (TRUNK.size === 0) return out;
      const byRepo = new Map<string, { key: string; file: string; line: number }[]>();
      for (const s of spots) {
        const key = spotKey(s.file);
        const at = locate(key);
        if (at) byRepo.set(at.root, [...(byRepo.get(at.root) ?? []), { key, file: at.file, line: s.line }]);
      }
      for (const [root, list] of byRepo) {
        const t = TRUNK.get(root);
        if (!t) continue;
        const found = trunkImportedLines(t, list);
        for (const s of list) {
          const by = found.get(s.file)?.get(s.line);
          if (by === undefined) continue;
          let m = out.get(s.key);
          if (!m) out.set(s.key, (m = new Map()));
          m.set(s.line, by);
        }
      }
      return out;
    };
    // ── Mapping a finding's spot to the repo its line is in ──
    /** A spot's file as sortFindings looks it up: its change key, `./` dropped. */
    function spotKey(file: string): string {
      return asKeyIn(file, BUILD_CHANGE ?? new Set()).replace(/^\.\//, "");
    }
    /**
     * The repo a spot key's line is in, and the path there: a companion key
     * (`<root>::<path>`), an absolute path under a repo with a baseline (a
     * companion file only its trunk moved is in no change, so it keeps its
     * absolute spelling), else this repo. Null for an absolute path in none.
     */
    function locate(key: string): { root: string; file: string } | null {
      const sep = key.indexOf("::");
      if (sep >= 0) return { root: canonicalRepo(key.slice(0, sep)), file: key.slice(sep + 2) };
      if (!key.startsWith("/")) return { root: canonicalRepo(REPO_ROOT), file: key };
      for (const root of TRUNK.keys())
        if (key.startsWith(`${root}/`)) return { root, file: key.slice(root.length + 1) };
      return null;
    }
    // An open finding carried from an earlier round whose spot, mapped from
    // the tree it was reported against to now through unchanged lines, is a
    // line the trunk's import wrote is another row's code: it is noted, and
    // the receipt closes it. One that does not map stays open.
    if (TRUNK.size > 0 && OPEN_FINDINGS.length > 0) {
      const moved: { finding: string; file: string; line: number; was: number }[] = [];
      for (const f of OPEN_FINDINGS) {
        // One about another worktree of the build closes by a verdict or a proof alone.
        if (OPEN_ELSEWHERE.has(f)) continue;
        const spot = spotOf(f);
        const at = spot ? locate(spotKey(spot.file)) : null;
        const t = at ? TRUNK.get(at.root) : undefined;
        // Where its line number holds: this repo's tree, or the companion's, when it was reported.
        const then =
          at && (at.root === canonicalRepo(REPO_ROOT) ? OPEN_FINDINGS_AT[f] : OPEN_FINDINGS_IN[f]?.[at.root]);
        if (!spot || !at || !t || !then) continue;
        const h = hunksOf(t.repo, then, t.nowTree, at.file);
        const line = h === null ? null : mapLine(spot.line, h, true);
        if (line !== null) moved.push({ finding: f, file: spot.file, line, was: spot.line });
      }
      const lines = trunkLinesAt(moved);
      for (const m of moved) {
        // The trunk's answer is at the line's place now; the finding names it where it was.
        const key = spotKey(m.file);
        const label = lines.get(key)?.get(m.line);
        const by =
          label && trunkWriter(m.finding, key, m.was, BUILD_CHANGE, new Map([[key, new Map([[m.was, label]])]]));
        if (!by) continue;
        RELEASED.push(m.finding);
        NOTED.push(trunkNoted(m.finding, by));
        err(`[code-review] an open finding sits on a line the trunk's import wrote, noted: ${m.finding}`);
      }
      OPEN_FINDINGS = OPEN_FINDINGS.filter((f) => !RELEASED.includes(f));
    }
    // ── A fix round does not re-review records ──
    // The build's write-up and the one-off scripts it saved as evidence are
    // records. Fix rounds that read them spend most of their blockers there:
    // each fix made a one-time migration helper more elaborate, and the
    // next round attacked the new lines. After the first review a changed record
    // is read only while an open finding points at it, so that finding can close.
    if (isWorkbench(REPO_ROOT)) {
      const named = findingFiles(OPEN_FINDINGS);
      const from = only ?? gitPaths("diff", ["diff", "-z", "--name-only", PREV_TREE, nowTree]);
      const records = from.filter((p) => isRecord(p, true) && !named.has(p));
      if (records.length > 0) {
        only = from.filter((p) => !records.includes(p));
        err(`[code-review] ${records.length} changed record(s) not re-reviewed: no open finding names them`);
      }
    }
    // ── Another session's work merged in is not this build's ──
    // A trunk merge counts as an integration (its own allowance and scope) only
    // when it moves a file the approved review covered. One that moves none would
    // be read here as this build's repair, and other sessions' work would carry
    // the round past the size budget.
    // The receipt names the build's whole change; a file outside it is left out.
    // An upstream-merge review keeps its own path list.
    // With a baseline the trunk's work is already in it, and what differs from
    // it is the build's own, a conflict resolved to the trunk's side included:
    // nothing is left out.
    if (CHANGE_FILES !== null && process.env.CODE_REVIEW_BUCKET !== "merge" && BASELINE === null) {
      const ours = CHANGE_FILES;
      const from = only ?? gitPaths("diff", ["diff", "-z", "--name-only", PREV_TREE, nowTree]);
      const theirs = from.filter((p) => !ours.has(p));
      if (theirs.length > 0) {
        only = from.filter((p) => ours.has(p));
        err(
          `[code-review] ${theirs.length} changed file(s) outside this build's change left out: work merged in from other sessions`,
        );
      }
    }
    // `git diff` takes no pathspec file, so the paths follow `--` as literal
    // pathspecs (`:(literal)`, so a name holding `*` or `:` is not a pattern).
    const literal = (list: string[]): string[] => ["--", ...list.map((p) => `:(literal)${p}`)];
    const scoped = only === null ? [] : literal(only);
    let changedFiles: string[];
    let diffBody: string;
    if (BASELINE !== null && only !== null) {
      // From the baseline, except the files git could not merge as text,
      // which are diffed from the last review as before.
      const fb = new Set((BASELINE as { fallback: string[] }).fallback);
      const parts = [
        { from: (BASELINE as { tree: string }).tree, list: only.filter((p) => !fb.has(p)) },
        { from: PREV_TREE, list: only.filter((p) => fb.has(p)) },
      ].filter((x) => x.list.length > 0);
      changedFiles = parts.flatMap((x) =>
        gitPaths("diff", ["diff", "-z", "--name-only", x.from, nowTree, ...literal(x.list)]),
      );
      diffBody = parts
        .map((x) => gitRead("diff", ["diff", x.from, nowTree, ...literal(x.list)]))
        .filter((d) => d !== "")
        .join("\n");
    } else {
      changedFiles =
        only !== null && only.length === 0
          ? []
          : gitPaths("diff", ["diff", "-z", "--name-only", PREV_TREE, nowTree, ...scoped]);
      diffBody = only !== null && only.length === 0 ? "" : gitRead("diff", ["diff", PREV_TREE, nowTree, ...scoped]);
    }

    // Converged. Nothing was edited between the last review and this one, so there
    // is no new surface and another vendor call would re-read settled code — the
    // precise waste this mode exists to stop. Exit 4 says "stop the loop and
    // approve", which is a different claim from the exit 1 below.
    // A round that judges the builder's evidence runs even with no source
    // change: a finding the builder disproves needs a review, not a code edit.
    if (diffBody === "" && CHANGED_COVERAGE.length === 0 && REBUTTALS.size === 0) {
      err("[code-review] nothing changed since the last round — the fix loop has converged.");
      // A fix in another worktree of the build changes nothing here, so the
      // round that judges it runs on the builder's evidence.
      for (const f of OPEN_FINDINGS.filter((x) => OPEN_ELSEWHERE.has(x))) {
        const key = [...findingFiles([f])].find((k) => k.startsWith("/") && k.includes("::") && !CHANGE_FILES?.has(k));
        const where = key ? `in another worktree of this build (${key.slice(0, key.indexOf("::"))})` : "kept open";
        err(`[code-review] still open, ${where}: ${findingId(f)} ${f}`);
        err(
          `Fix it there, then run this round again with the evidence: a file holding "${findingId(f)}: <what was fixed and the test that shows it>", given as validate.ts --rebuttal <file> (CODE_REVIEW_REBUTTAL_FILE).`,
        );
      }
      exit(4);
    }

    const BUCKET: Bucket =
      process.env.CODE_REVIEW_BUCKET === "merge" ? "merge" : process.env.CODE_REVIEW_BUCKET === "qa" ? "qa" : "build";
    const spent = readSpend(REPO_ROOT, BUCKET);
    const diffBytes = bytes(diffBody);
    if (diffBytes > MAX_DIFF_BYTES) {
      err(`Error: follow-up diff is ${diffBytes} bytes, over the ${MAX_DIFF_BYTES}-byte budget.`);
      err("Refusing rather than reviewing a truncated slice.");
      if (restartBase !== "") {
        err(`Review the current change in pieces with ${restartBase} HEAD --slice <file>.`);
        if (spent && "unknown" in spent)
          err(`Restore the round counter before reviewing the pieces: ${spent.unknown}.`);
        else if (spent && spent.rounds + 2 > CEILING && !pastCeilingApproval(PAST_CEILING_BY))
          err("The ordinary review rounds are spent. The pieces need the user's dated authorization before review.");
      }
      exit(1);
    }

    // ── The round ceiling, enforced here rather than only in the skill ──
    //
    // A review fix loop ends at CEILING rounds. Leaving
    // that to the skill's prose alone is what the 34-round audit did: the
    // instruction existed, the loop ran anyway, and nothing could observe it until
    // the vendor calls were already spent. Round 1 is the two-arg full review, so
    // the Nth `--since` call is round N+1, and round CEILING + 1 is refused.
    //
    // Keyed on the session id and the repo, and the landing epoch (`counterKey`);
    // outside T3 the close's thread id stands in for the session, so the cap
    // holds on every harness.
    //
    // It counts rounds within ONE owner's fix loop on one repo. Nothing resets
    // it: not a repeated full review (see the two-arg branch), not a new
    // executing thread or shell, not a content, scope or base change. A proven
    // landing of the thread's earlier change starts a fresh epoch's counter for
    // the next change (audit-dedupe.ts landingEpoch); the spent one stays as it is.
    // Spending lives with the receipt (audit-dedupe.ts): durable per owner and
    // repo, in the build bucket or, for /qa's edits, the qa bucket.
    if (spent !== null && "unknown" in spent) {
      err(`Error: ${nextLoopStep(spent, BUCKET, CEILING)}. This audit's review allowance is treated as spent.`);
      exit(5);
    }
    if (spent !== null) {
      const prior = spent.rounds;
      const round = prior + (BUCKET === "merge" ? 1 : 2);
      // ── One final review past the ceiling ──
      // The ceiling stops the CHURN, but without this the last round's own fixes
      // ship with no review at all, or the loop stalls on them. `--final` reviews
      // exactly those fixes, once per
      // loop; its findings are fixed and reported, never another round.
      if (FINAL) {
        if (round <= CEILING) {
          err(
            `Error: --final is the one review past the round-${CEILING} ceiling, and this loop is at round ${round} — a normal round is the call.`,
          );
          exit(2);
        }
        if (spent.final) {
          err(`Error: the final review already ran in this fix loop; ${nextLoopStep(spent, BUCKET, CEILING)}.`);
          exit(5);
        }
        spendReview = () => {
          writeSpend(REPO_ROOT, BUCKET, { ...spent, final: true });
          err(`[code-review] final review past the round-${CEILING} ceiling — the loop ends after it`);
        };
      } else if (round > CEILING && spent.final && RECEIPT && (spent.closing ?? 0) < MAX_CLOSING) {
        // Before the user's past-ceiling words: an approval left in the environment
        // must not turn the closing rounds back into open-ended reviews.
        const n = (spent.closing ?? 0) + 1;
        CLOSING = true;
        LAST_CLOSING = n === MAX_CLOSING;
        spendReview = () => {
          writeSpend(REPO_ROOT, BUCKET, { ...spent, closing: n });
          err(`[code-review] closing round ${n} of at most ${MAX_CLOSING}: rechecks the bugs already found`);
        };
      } else if (round > CEILING && pastCeilingApproval(PAST_CEILING_BY)) {
        closeChecksBeforeLastRound(REPO_ROOT, "a round past the ceiling");
        spendReview = () => {
          writeSpend(REPO_ROOT, BUCKET, { ...spent, rounds: prior + 1 });
          recordPastCeiling(REPO_ROOT, BUCKET, round);
        };
      } else if (round > CEILING) {
        err(
          `Error: the fix loop has reached the round-${CEILING} ceiling — another round mostly re-opens ground earlier rounds already touched.`,
        );
        err(`Refusing round ${round}: ${nextLoopStep(spent, BUCKET, CEILING)}.`);
        exit(5);
      } else {
        spendReview = () => {
          writeSpend(REPO_ROOT, BUCKET, { ...spent, rounds: prior + 1 });
          err(`[code-review] round ${round} of at most ${CEILING}`);
        };
      }
    }
    if (LAST_CLOSING) closeChecksBeforeLastRound(REPO_ROOT, "the last closing round");

    // A declared companion file this round moved (`<root>::<path>`, from the
    // receipt) is one of its files too, so a regression there holds the change
    // rather than being filed LATE. So is a file a repair changed in another
    // worktree of the build.
    ROUND_FILES = new Set([...changedFiles, ...CHANGED_COVERAGE.filter((k) => k.includes("::")), ...MOVED_ELSEWHERE]);
    SUBJECT_LABEL = `fixes since ${PREV_TREE.slice(0, 8)}`;
    // The reviewer is told what it is looking at. Without this it reads a diff of
    // fixes as if it were fresh feature code, reports that the surrounding
    // function is missing context it cannot see, and the round produces findings
    // about code that was already dispositioned.
    ROUND_NOTE = `THIS IS A FOLLOW-UP ROUND, NOT A FULL REVIEW. The diff below is
ONLY the changes made since the previous review round — the repairs made for
earlier findings, plus any work done alongside them. Earlier rounds already
reviewed the rest of the change; do not re-report findings they settled.

Answer these about the repairs:
  1. Give every earlier finding listed as still open its verdict (below).
  2. Report any bug these repairs cause, or any bug in this change they expose
     that an earlier round missed, with its witness.
  3. An improvement nobody asked for is an [idea], never a must-fix.

Unchanged code is in scope where these repairs change what it relies on: when
a repair moves a signature, a contract or a behavior, read the unchanged
callers, entry points and instructions that depend on it, and report a break
there with "caused by <the changed file:line>". Do not hunt the rest of the
file for something to say.

If the repairs are correct, report no findings (NO_FINDINGS).`;
    let openBlock = "";
    if (RECEIPT && OPEN_FINDINGS.length > 0) {
      openBlock = `EARLIER FINDINGS STILL OPEN. The last review reported these. This round's
frame has a third key, "verdicts", beside "findings" and "coverage": one entry
per finding below, by its id, exactly once —
{"id": "<id>", "verdict": "fixed" | "disproved" | "open", "evidence": "<what you read or traced>"}
  fixed      the repairs close it.
  disproved  it was never a bug: the builder's evidence holds, or the input is
             outside the spec's supported inputs and gets the spec's fallback.
  open       it still fails: give the input and the wrong result it gets.
Do not repeat an open finding as a finding line; its verdict keeps it open.
${
  OPEN_FINDINGS.some((f) => f.includes("::"))
    ? `A path written <folder>::<path> is that path in another worktree of this build:
read it there, as it is now. The builder's text beside such a finding is the
evidence of its fix there, or that it is not a bug.
`
    : ""
}${OPEN_FINDINGS.map((f) => {
  const id = findingId(f);
  const r = REBUTTALS.get(id);
  const says = f.includes("::") ? "of the fix, or that it is not a bug" : "that it is not a bug";
  return `  ${id}  ${f}${r ? `\n          the builder's evidence ${says}: ${r}` : ""}`;
}).join("\n")}`;
      ROUND_NOTE = `${ROUND_NOTE}

${openBlock}`;
      SHOWN = OPEN_FINDINGS;
    }
    if (CLOSING) {
      ROUND_NOTE = `THIS IS A CLOSING ROUND. The final review has run. This round
rechecks the bugs already found; it does not look for new ones.

Answer only these:
  1. Give every earlier finding listed as still open its verdict (below).
     "fixed" needs the repair to make the finding's own witness input give the
     right result, with a test that feeds that input. "open" means that same
     witness input still gives the wrong result; a different input that fails
     is a new finding (item 3), not a reason to keep this one open.
  2. Report a new bug only when these repairs broke behavior that worked
     before them. Write it as
     [must-fix] <changed file:line> REGRESSION: <input> gave <right result>
     before these repairs and now gives <wrong result>
     A break in an unchanged caller is written at the caller, ending with
     "caused by <the changed file:line>" that broke it.
  3. Do not look for other bugs. One you notice anyway is still reported, as
     an ordinary finding line: it does not hold the change, and the builder
     ${LAST_CLOSING ? "records it in the build's report, since no review is left for a fix" : "fixes it with a test before the next closing round"}.

If the repairs close the findings and break nothing, report no findings
(NO_FINDINGS).

${openBlock}`;
    }
    if (FINAL) {
      ROUND_NOTE = `THIS IS THE FINAL REVIEW of this fix loop: the round-${CEILING} ceiling has been
reached. Later rounds only recheck the bugs already found, so this is the last
review that looks for new ones. Report only real bugs these repairs cause or
expose: each holds the change until a later round judges it fixed.

${ROUND_NOTE}`;
    }

    // A follow-up round packs ONLY this round's files. Re-packing the original
    // diff's files would put the settled code back in front of the reviewer that
    // `--since` exists to keep out — the 34-round failure described at the top of
    // this file, arriving by a different door.
    const blastPack = blastRadiusPack(changedFiles, diffBody, (BASELINE as { tree: string } | null)?.tree ?? PREV_TREE);
    SUBJECT = `CHANGED FILES (since the last review round):
${changedFiles.join("\n") || "(none)"}
${blastPack ? `\n${blastPack}` : ""}
${CHANGED_COVERAGE.length > 0 ? `\nCOVERAGE CHANGED SINCE THE LAST REVIEW:\n${CHANGED_COVERAGE.join("\n")}\nRead these current files and the declared checks even when the source diff is empty.\n` : ""}

DIFF:
${diffBody}`;
  } else {
    SUBJECT_LABEL = `fixture ${FIXTURE_DIR}`;
    const found = spawnSync("find", [FIXTURE_DIR, "-type", "f"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 1 << 30,
    });
    const fixtureFiles = sortLines(found.stdout ?? "", false);
    if (fixtureFiles === "") {
      err(`Error: fixture dir is empty: ${FIXTURE_DIR}`);
      exit(2);
    }
    let fixtureBody = "";
    for (const f of fixtureFiles.split("\n")) {
      let body = "";
      try {
        body = chomp(readFileSync(f, "utf8"));
      } catch (e) {
        err(`cat: ${f}: ${(e as Error).message}`);
      }
      fixtureBody = `${fixtureBody}
--- FILE: ${f} ---
${body}
`;
    }
    SUBJECT = `FILES UNDER REVIEW:
${fixtureBody}`;
  }

  // ── Companion worktrees ───────────────────────────────────────────────
  //
  // A change that spans repos is reviewed one repo at a time, and the reviewer
  // reads the OTHER repo for context. Left to itself it reads the landed
  // checkout, which does not carry this change yet, and a round is lost to
  // findings about code the session's worktree has already changed.
  // CODEX_REVIEW_COMPANIONS lists those worktrees, comma-separated; each must be
  // a git checkout or the review is refused, since a wrong path would send the
  // reviewer to the same stale tree with false confidence.
  let COMPANION_NOTE = "";
  const companions = (process.env.CODEX_REVIEW_COMPANIONS ?? "")
    .split(/[,\n]/)
    .map((c) => c.trim())
    .filter((c) => c !== "");
  if (companions.length > 0) {
    const lines: string[] = [];
    for (const c of companions) {
      const top = git(["-C", c, "rev-parse", "--show-toplevel"], { quiet: true });
      if (top.status !== 0) {
        err(`Error: CODEX_REVIEW_COMPANIONS names ${c}, which is not a git checkout`);
        exit(2);
      }
      const branch = chomp(git(["-C", c, "rev-parse", "--abbrev-ref", "HEAD"], { quiet: true }).stdout ?? "");
      lines.push(`- ${chomp(top.stdout ?? "")} (branch ${branch || "unknown"})`);
    }
    COMPANION_NOTE = `
COMPANION WORKTREES — this change spans more than one repo. The diff below is
from ${REPO_ROOT}. Its other half lives in these worktrees; when you need a
file from one of those repos, read it from the worktree listed here, not from
the landed checkout, which does not carry this change yet. Keep every finding
about the diff under review.
${lines.join("\n")}
`;
  }

  // ── Prompt ────────────────────────────────────────────────────────────

  const PROMPT = `You are an adversarial reviewer of freshly-written code in a small repo where
every caller is the owner's own code. You are reviewing CODE, not a SPEC. Assume things were missed and
find them. Do not confirm the work is good; find what is wrong. You have
read access to the repo — read any file you need for context before judging.

The conventions you must hold the code to: behaviour enumerated at 0 / 1 /
empty / max / error inputs; a fix to a shared mechanism lands in every
instance; no enforcement for a failure that has not happened; a bad fetch
keeps the last good value rather than overwriting it; outcomes are validated
for correctness, not just presence; one writer per stored data product;
external data is validated at every boundary; shell scripts run under
\`set -euo pipefail\`; and the simplest mechanism that works wins.

CRITICAL FRAMING — this code runs where every caller is the owner's own code. Defense-in-depth findings (per-caller credentials, allowlists,
retry primitives, isolation layers) MUST be weighed against the simplest
mechanism that works, and nothing is built for a failure mode that has not
occurred. If a finding adds a control surface against an unenumerated threat,
downgrade it to [nit] or omit it. Defense-in-depth is over-engineering until a
real threat is named.

Attack across these dimensions:

1. Correctness — logic errors, off-by-one, wrong operator, inverted condition.
2. Boundary cases — behavior at 0 / 1 / empty / max / error inputs.
3. Error handling — swallowed errors, empty catch, silent degradation, a
   failure path that reports success.
4. Integration — do imports resolve, do callers/callees still agree, does data
   survive the boundaries it crosses.
5. Peer/sibling consistency — does a sibling file do this same thing
   differently, and is one of them now wrong?
6. Class-fix atomicity — if this fixes a shared mechanism, did every peer get
   fixed, or was one quietly left behind?
7. Contract drift — does the code do what its own header/SPEC/comment claims?
8. Entry points and unchanged assumptions — find what reaches the changed
   code (its callers, CLI wiring, the skill step or hook that runs it) and the
   unchanged files whose assumptions it relies on. Read them. A caller the diff
   never touched that now breaks is a finding in this diff.
${
  MODE === "since"
    ? ""
    : `9. Claims against failure — for each important behavior the change claims,
   name the concrete input that would make it fail, and check that a test or a
   recorded run actually exercises that input and fails without the change. A
   passing suite that never reaches the failure is not evidence; say so.
`
}
Required: every [must-fix] finding MUST name the concrete failure it causes
(the wrong output, the lost data, the crash, the silent skip). A finding that
names no failure cannot be must-fix.

A must-fix or should-fix is a bug in this change. Name the behavior it breaks
(a requirement or supported input in the spec, or a plainly wrong result, a
crash, a hang, lost data) and its witness: the concrete input and the wrong
result it gets. An input the spec's supported inputs do not cover, which gets
the fallback the spec states for such inputs, is not a bug. Anything that can
send a message, move money or delete data wrongly is always a must-fix, never
an idea.

A finding in a file this change did not touch must say how this change causes
it: end it with "caused by <changed file:line>". Without that it is recorded as
another session's code and does not count against this change.

Improvements a user would expect that nobody asked for — a related case the
spec missed, a better fallback, a clearer message — are [idea] lines: at most 5,
outside the cap below. They are recorded for the builder to assess separately.

OUTPUT CAP: at most 8 NEW findings, ranked by severity. If you have more than
8, the top 8 displace the rest. An earlier finding this prompt lists as still
open gets a verdict, not a finding line, so it never counts toward the cap:
give every one its verdict, however many there are.

OUTPUT FORMAT — STRICT. Each finding MUST appear on its own line with the
literal bracket prefix at the very start of the line. No markdown bold (no
\`**[must-fix]**\`). No alternate prefixes (no \`must-fix:\`, no \`-- must-fix --\`).
The caller parses by line-anchored match; deviations are silently dropped.

  [must-fix]   <file:line>: <issue> — witness: <input> → <wrong result> — <suggested fix>
  [should-fix] <file-or-target>: <issue> — witness: <input> → <wrong result>
  [nit]        <issue>
  [idea]       <file-or-target>: <improvement>

${REPLY_FORMAT}

REVIEW SUBJECT: ${SUBJECT_LABEL}
${DIRTY_NOTE}${COMPANION_NOTE}
${ROUND_NOTE}${PIECE_NOTE}

${SUBJECT}`;

  // ── Invoke ────────────────────────────────────────────────────────────

  const RAW_OUT = mktempFile("code-review-out-");
  const PROMPT_FILE = mktempFile("code-review-prompt-");
  try {
    // The prompt reaches the chain walker as a FILE and is piped on stdin, never
    // placed on argv. The diff is embedded in it, so passing it as an argument dies
    // with "Argument list too long" (exit 126) on exactly the large changes that
    // most need reviewing — a 26-file, ~2,700-line commit once could not be reviewed
    // at all.
    writeFileSync(PROMPT_FILE, `${PROMPT}\n`);

    err(`[code-review] reviewing ${SUBJECT_LABEL} (per-slot timeout ${SLOT_TIMEOUT}s)`);

    // ── Dispatch, parse, and ONE re-ask ───────────────────────────────────
    //
    // A vendor that answers with only progress narration ("I'll review the full
    // diff...Reading the changed implementations.") has spent the review without
    // delivering one. That is not chain exhaustion — the walk already stopped,
    // because from the chain's side the slot succeeded — so the fall-through cannot
    // help, and the caller gets a FAILED review for work the vendor was willing to
    // do. Observed three times in one session, twice in a row.
    //
    // So: one re-ask, same slot, naming what was missing. ONLY for the
    // answered-but-unusable case — a non-zero RC is a genuinely exhausted chain and
    // stays terminal below, because re-asking a chain that has no live slot left
    // just spends the timeout twice.
    // Deliberately vendor-agnostic ("a previous attempt", not "your previous
    // attempt"): the re-ask re-walks the WHOLE chain rather than pinning the slot
    // that narrated, so the vendor reading this may not be the one that produced the
    // narration. Re-walking is the right default anyway — any slot returning a real
    // review is a valid independent review, and a dead primary re-fails in seconds —
    // but it does mean the text must not accuse its reader of something it may not
    // have done, which would be a confusing instruction to act on.
    const REASK_PREAMBLE = `A previous attempt at this review returned only progress
narration and no review output. Do the review and reply with ONLY ${
      RECEIPT
        ? "the frame the format below specifies"
        : "the triage\nlines the format below specifies (or the bare word NO_FINDINGS if the diff is\nclean)"
    }. No preamble, no narration, no announcement of what you are about to do.

`;

    // ── Parse ─────────────────────────────────────────────────────────────
    //
    // stdout carries triage lines only. Anything else is echoed to stderr rather
    // than dropped silently, so an unparseable review is diagnosable.
    const MARKERS = ["[must-fix]", "[should-fix]", "[nit]", "[idea]"];
    const startsWithMarker = (l: string) => MARKERS.some((m) => l.startsWith(m));
    /**
     * The answer as both readers see it: the shape test below and the parse.
     * One reading, so the gate that decides whether a slot answered cannot pass
     * what the parse then rejects. A bare substring test once passed "cannot
     * return NO_FINDINGS", the parse found no verdict, and the primary was
     * re-asked while a healthy backup sat untried (Contextium v9.2.0 review).
     * `report` is false for the shape test, so a salvage is reported once.
     */
    function readReview(
      text: string,
      report: boolean,
    ): { findings: string; count: number; sentinel: boolean; coverage: Coverage[]; verdicts: FrameVerdict[] } {
      let findings = "";
      let count = 0;
      let sentinel = false;
      const note = (line: string): void => {
        if (report) err(line);
      };
      for (const raw of readLines(text)) {
        // Salvage a marker an agent CLI glued onto its own progress narration with no
        // newline between them (salvageTriageLine in policy-chain.ts owns the rule and
        // its reasons). Strict line-anchoring once discarded grok's entire review and
        // the caller read that as a dead vendor — a false "chain exhausted" that cost a
        // session while grok was answering correctly the whole time. The
        // contract still ASKS for line-anchored output; this only stops a real finding
        // from being thrown away when a vendor scuffs the prefix.
        const { line, salvaged } = salvageTriageLine(raw, MARKERS, "NO_FINDINGS");
        if (salvaged === "marker") note("[code-review] salvaged a triage marker from a prefixed line");
        if (salvaged === "sentinel") note("[code-review] salvaged the NO_FINDINGS sentinel from a prefixed line");
        if (startsWithMarker(line)) {
          findings += `${line}\n`;
          count += 1;
        } else if (line === "NO_FINDINGS") {
          sentinel = true;
        } else if (line !== "") {
          note(`[code-review] dropped non-triage line: ${line}`);
        }
      }
      return { findings, count, sentinel, coverage: [], verdicts: [] };
    }

    function parseReviewOutput(): {
      findings: string;
      count: number;
      sentinel: boolean;
      coverage: Coverage[];
      verdicts: FrameVerdict[];
    } {
      const text = readFileSync(RAW_OUT, "utf8");
      if (!RECEIPT) return readReview(text, true);
      const f = parseFrame(text);
      if ("error" in f) {
        err(`[code-review] unusable framed reply: ${f.error}`);
        return { findings: "", count: 0, sentinel: false, coverage: [], verdicts: [] };
      }
      return { ...readReview(`${f.findings}\n`, true), coverage: f.coverage, verdicts: f.verdicts };
    }

    // Code review is read-only repo investigation, so scope grok to the read-only
    // ALLOWLIST rather than a denylist. Under the denylist the run was
    // CANCELLED the moment the model reaches for the shell, and the gate reported a
    // healthy vendor as exhausted. Verified: same prompt, denylist ->
    // stopReason "cancelled", 0 findings; allowlist -> end_turn, 9 turns, 8 findings.
    // Complementary to the narration re-ask below: the allowlist removes the cause,
    // the re-ask covers a vendor that narrates for any other reason.
    process.env.POLICY_CHAIN_GROK_TOOLS = "read_file,list_dir,grep";

    // The chain's shape test: is this output a REVIEW at all? Deliberately the
    // cheapest question that separates a review from prose — one triage marker, or
    // the clean-pass sentinel. `parseReviewOutput` still does the full parse
    // afterwards, including its salvage rules; this is only the gate that decides
    // whether the slot answered.
    //
    // It exists because the full parse used to run OUTSIDE the walk. A vendor that
    // replied "Sure, I can help you review that" was banked as the answer, the
    // backup was never tried, and the gate reported the whole chain exhausted while
    // a healthy vendor sat untried behind it.
    //
    // It reads the answer through readReview, the parser's own reading, salvage
    // included: grok routinely glues its marker onto the end of a narration line,
    // and a stricter gate than the parser turns good answers into chain burn; a
    // looser one banks prose the parser then rejects, and the backup never runs.
    const looksLikeAReview = (file: string): ValidatorResult => {
      const text = readFileSync(file, "utf8");
      if (RECEIPT) {
        const f = parseFrame(text);
        return "error" in f ? { rc: 1, stderr: `[code-review] ${f.error}` } : { rc: 0, stderr: "" };
      }
      const r = readReview(text, false);
      return { rc: r.count > 0 || r.sentinel ? 0 : 1, stderr: "" };
    };

    // The parsed result, for validate.ts to bind to the content it reviewed. A
    // result that cannot be written is a review that cannot be counted. Every
    // mode spends only after a usable answer is parsed and its result is saved;
    // a timeout, restart, malformed answer or unavailable chain keeps its slot.
    const writeResult = (lines: string, coverage: Coverage[], attempt: number, verdicts: FrameVerdict[]): void => {
      if (!RECEIPT) return;
      try {
        // validate.ts keeps this file in a folder of its own under the temp
        // folder, which a process can empty while a reviewer runs; the chain
        // survives that by asking the backup (policy-chain.ts), so the backup's
        // verdict must not be lost here for want of the folder.
        mkdirSync(dirname(RESULT_FILE), { recursive: true });
        writeFileSync(
          RESULT_FILE,
          `${JSON.stringify({
            vendor: `${process.env.POLICY_CHAIN_VENDOR || "unknown"}/${process.env.POLICY_CHAIN_MODEL || "unknown"}`,
            attempt,
            findings: readLines(lines),
            coverage,
            shown: SHOWN,
            verdicts,
            ideas: IDEAS,
            noted: NOTED,
            late: LATE,
            released: RELEASED,
          })}\n`,
        );
      } catch (e) {
        err(`Error: the review result could not be recorded at ${RESULT_FILE}: ${(e as Error).message}`);
        exit(1);
      }
    };

    if (REVIEWER_OVERRIDE_BY) {
      // Checked before any reviewer runs, and recorded beside the counter for good.
      if (!authorizedBy(REVIEWER_OVERRIDE_BY)) {
        err("Error: CODE_REVIEW_REVIEWER_OVERRIDE_BY must quote the user's words with their name and the date");
        err(`(\"<their words>\" — <their name>, YYYY-MM-DD); got ${JSON.stringify(REVIEWER_OVERRIDE_BY)}. No review ran.`);
        exit(2);
      }
      const bucket: Bucket = process.env.CODE_REVIEW_BUCKET === "qa" ? "qa" : "build";
      const key = counterKey(REPO_ROOT, bucket);
      if (key !== "") {
        const { dir } = roundDirs(bucket);
        mkdirSync(dir, { recursive: true });
        appendFileSync(
          `${dir}/${key}.reviewer-override`,
          `${new Date().toISOString()} claude/opus: ${REVIEWER_OVERRIDE_BY}\n`,
        );
      }
      err(`[code-review] reviewer override: Claude Opus reviews this, read-only — ${REVIEWER_OVERRIDE_BY}`);
    }

    for (const attempt of [1, 2]) {
      if (attempt === 2) {
        err("[code-review] the chain answered with narration only — re-asking once");
        writeFileSync(PROMPT_FILE, `${REASK_PREAMBLE}${PROMPT}\n`);
      }

      // The shape test is passed per call: policyRunChain drops any validator on
      // return, so one gate's contract cannot bleed onto another's answer.
      const RC = REVIEWER_OVERRIDE_BY
        ? claudeReview(PROMPT_FILE, RAW_OUT, REPO_ROOT, looksLikeAReview, SLOT_TIMEOUT)
        : policyRunChain("adversarial-review", PROMPT_FILE, {
            out: RAW_OUT,
            validator: looksLikeAReview,
            reviewer: requestedReviewer,
          });

      // 125: every vendor was alive and answered, and none produced a review. That
      // is exactly what the re-ask below is for. An unusable answer spends no round. A
      // plain exhaustion (1) means there is nobody left to ask, and re-walking a
      // dead chain would double the outage's cost for no chance of an answer.
      if (RC === 125) {
        if (attempt === 1) continue;
        err("Error: no vendor in the chain produced a parseable review, on two attempts.");
        err("Treating as a FAILED review, not a clean pass.");
        exit(1);
      }

      if (RC === 2) {
        err("Error: the review could not be dispatched (see above). Review did NOT run.");
        exit(2);
      }

      if (RC === 3) {
        err("[code-review] no independent reviewer answered the 'adversarial-review' row.");
        err("Run the implement-audit-reviewer agent (.agents/agents/implement-audit-reviewer.md)");
        err("in a FRESH context on this diff, and record it as");
        err("  implement-audit: round-<N>; claude-fallback (fresh context, NOT independent); …");
        err("(validate.ts --fallback-review <file> records it against the review receipt).");
        err("It is a completed but weaker review — never an independent pass, and never");
        err("an artifact author substituted for the chain. Install codex or grok for an");
        err("independent one.");
        exit(3);
      }

      if (RC === 124) {
        err(`Error: the review chain ended on a timeout (${SLOT_TIMEOUT}s per slot). Review did NOT complete.`);
        exit(124);
      }

      if (RC !== 0) {
        err("Error: the 'adversarial-review' chain is exhausted. Review did NOT complete.");
        exit(1);
      }

      const parsed = parseReviewOutput();
      const { sentinel, coverage } = parsed;
      let { findings, count } = parsed;
      const vendor = process.env.POLICY_CHAIN_VENDOR || "unknown";
      // Ideas and findings outside this build's change never hold it; both
      // reach the receipt for the build's report (sortFindings).
      if (RECEIPT && count > 0) {
        // Each cited path is read as the changed file it names before anything
        // matches on it, so a shortened one cannot pass as another session's.
        const found = findings.split("\n").map((l) =>
          resolveFinding(l, {
            ...OTHERS,
            change: CHANGE_FILES,
            repo: canonicalRepo(REPO_ROOT),
            exists: (p) => existsSync(join(REPO_ROOT, p)),
          }),
        );
        const trunkLines = trunkLinesAt(found.flatMap((l) => spotOf(l) ?? []));
        const sorted = sortFindings(found, BUILD_CHANGE, OPEN_FINDINGS, trunkLines);
        IDEAS = sorted.ideas;
        NOTED = [...NOTED.filter((n) => RELEASED.some((r) => n.startsWith(r))), ...sorted.noted];
        for (const l of NOTED) err(`[code-review] outside this build's change, noted: ${l}`);
        for (const l of IDEAS) err(`[code-review] an idea, not a bug: ${l}`);
        let kept = sorted.kept;
        if (CLOSING) {
          const closing = closingFindings(kept, ROUND_FILES, OPEN_FINDINGS);
          LATE = closing.late;
          for (const l of LATE) err(`[code-review] new in a closing round, fix it with a test: ${l}`);
          kept = closing.held;
        }
        findings = kept.length > 0 ? `${kept.join("\n")}\n` : "";
        count = kept.length;
      }

      if (count > 0) {
        writeResult(findings, coverage, attempt, parsed.verdicts);
        spendReview();
        process.stdout.write(findings);
        if (sentinel) err("[code-review] both findings and NO_FINDINGS present; findings win.");
        const via = attempt === 2 ? " (on the re-ask)" : "";
        err(`[code-review] complete — ${count} finding(s) from ${vendor}${via}.`);
        exit(0);
      }

      if (sentinel || parsed.count > 0) {
        writeResult("", coverage, attempt, parsed.verdicts);
        spendReview();
        err(
          sentinel
            ? `[code-review] complete — reviewed clean (NO_FINDINGS) by ${vendor}.`
            : `[code-review] complete — no bug in this change from ${vendor} (ideas and notes only).`,
        );
        exit(0);
      }
    }

    // Empty stdout with no sentinel, TWICE. This is the highest-severity failure the
    // contract guards: without the sentinel it is byte-identical to a clean review,
    // so treating it as a pass ships unreviewed code carrying the gate's assurance.
    // It is NOT chain fallthrough — a vendor answered; what it said was unusable —
    // so the walk has already stopped and this verdict is the caller's to make.
    err(
      `Error: ${process.env.POLICY_CHAIN_VENDOR || "the reviewer"} produced no parseable findings and no NO_FINDINGS sentinel, on two attempts.`,
    );
    err("Treating as a FAILED review, not a clean pass.");
    exit(1);
  } finally {
    rmSync(RAW_OUT, { force: true });
    rmSync(PROMPT_FILE, { force: true });
  }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  await runToExit(main);
}

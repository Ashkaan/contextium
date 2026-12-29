#!/usr/bin/env -S node --experimental-strip-types
// audit-dedupe.ts — the review receipt: what an independent review checked, of
// which bytes, with what result, and how many review calls the audit has spent.
//
// WHY A RECEIPT AND NOT A SESSION FLAG. This file used to store one trailer
// per session: `mark "<trailer>"` wrote
// it, and `status` re-printed it as `done` for the rest of the session. That
// answered "did an audit run in this session?", which is not the question a
// close needs answered. Fixes after the audit, /qa's edits, held nits fixed at
// the end and a trunk merge all changed the source a trailer still vouched for,
// and the post-QA review needed a separate bypass because the flag would have
// no-op'd it. A receipt binds the review to the content it read instead:
//
//   - the audit owner (CODE_REVIEW_LOOP_ID, else the session — see reviewOwner) and the
//     canonical repo/worktree, so another owner, repo or same-named worktree
//     never borrows it, and a realpath alias of the same worktree is the same;
//   - the content: a digest (verify.ts's `digest`: absent, link target, or exec
//     bit + bytes) of every changed non-record path, every path the report's
//     coverage declaration names, and the spec's behavior contract; plus the
//     declaration's own bytes. An unchanged caller or instruction that changes
//     makes the receipt stale even when the implementation did not move;
//   - the result: the answering reviewer, the writers it excluded, the
//     unresolved must-fix/should-fix lines, cosmetic suggestions, and the reviewer's
//     checked/unchecked status for each declared item. A follow-up round
//     keeps the earlier review's check of an item it left unchecked when the
//     claim and the covered inputs it names still match the earlier review.
//
// A review attempt is written `incomplete` BEFORE dispatch, so an interrupted or
// failed attempt never inherits the earlier success; only the earlier complete
// receipt still matches the content it covered (undoing the unreviewed edit is
// a recovery). Approval comes from validate.ts's reading of the parsed result,
// never from code-review.ts's exit 0 alone, and never from a trailer.
//
// THE FRESH-CONTEXT FALLBACK (Contextium). Most installs have one model CLI, so
// the review chain can end with no independent vendor (code-review.ts exit 3,
// from a row whose declared fallback is "fresh-context"). `finish --rc 3` marks
// the open attempt pending; `finish --fallback <file>` then records the
// fresh-context reviewer's reply (validate.ts --fallback-review) against the
// same content, as reviewer `fresh-context` and `independent: false`. It
// satisfies a close like any receipt — no review at all is worse than a weaker
// one — and every line that reports it says NOT independent. Only an attempt the
// chain itself left pending can take one: a fallback never stands in for a
// vendor that answered, failed or timed out.
//
// SPENDING. The review rounds an owner has spent on a repo (build and QA
// buckets, the one final pass) live here too, in the owner's durable thread
// cache rather than /tmp, so a reboot loses no budget. A content, scope, base
// or executing-thread change never renews them, and a missing or unreadable counter for
// an owner that registered an audit reads as spent, never as zero. Only a
// proven landing of the thread's earlier change starts a fresh epoch of them
// for its next change (landingEpoch, counterKey).
//
// THE OBLIGATION. /close refuses every changed reviewed path (needsReview)
// without a valid receipt, in every thread: an /implement build, an ad-hoc
// fix and a website fix alike: checking only a thread that shows
// implementation work lets every other landing go unreviewed. The first
// review-driver entry also registers `required` for the repo, so the repo
// stays owed even after its paths revert or the report or receipt is deleted.
//
// PIECES. A change too large for one
// review call is reviewed in pieces: full reviews over one base and head, each
// reading a disjoint list of the changed files (`begin --slice <file>`). Each
// completed piece is kept in `slices` with the files its reviewed diff actually
// held; when the pieces together have read every changed file at its current
// content, `finish` combines them into one ordinary full-review receipt, read by
// every reader below like any other. A file that moved after the piece that
// read it is unread again; a declared item counts only from a piece that
// checked it and whose digests for it still hold; a different base, head,
// branch base, scope, writer set or declaration starts a new set. Every piece
// spends a round from the same allowance (code-review.ts).
//
// State: ~/.cache/workbench/threads/<owner>/review.json, one entry per repo,
// written atomically under an exclusive lock on review.json.lock beside it:
// each command re-reads the record under the lock and replaces only its own
// repo's entry, so two commands for two repos at once keep both.
// Readers take no lock. A write that cannot take the lock within 30 s, or finds
// the record unreadable, refuses (exit 1) and writes nothing.
// Counters: <owner dir>/review-rounds[-qa]/<counter key>[.final|.full], or under
// CODE_REVIEW_ROUND_STATE_DIR[-qa] when that is set (the suites set it).
//
// peers:
//   .agents/skills/implement-audit/SKILL.md
//   .agents/skills/implement/SKILL.md
//   .agents/skills/implement/scripts/validate.ts   (begin / finish: the one review path)
//   .agents/skills/review/code-review.ts           (spend; framed result)
//   .agents/skills/close/scripts/verify.ts         (check, at verification)
//   .agents/skills/close/scripts/land.ts           (check, before the push)
//
// Usage:
//   audit-dedupe.ts status [--repo <dir>]
//       line 1 `done` when this owner's receipt for the repo still matches the
//       content it covered (line 2: its trailer or summary), else `fresh`, with
//       the reasons on stderr. Exit 0.
//   audit-dedupe.ts mark "<trailer>" [--repo <dir>]
//       attach the trailer to the valid receipt. Exit 1 when none is valid: a
//       trailer is a record, never proof of review.
//   audit-dedupe.ts begin --repo <dir> --base <sha> --scope <s> --tree <tree>
//                         --mode range|since|final --bucket build|qa
//                         [--since <tree>] [--report <path>] [--head <sha>]
//                         [--slice <file>]
//       register the obligation, validate the declaration, and either print
//       `RECEIPT=reuse` (a valid receipt matches; no review is needed) or write
//       the attempt `incomplete` and print `RECEIPT=review` + `ITEMS_FILE=<path>`.
//       With --slice (mode range only), the attempt is one piece: its file lists
//       NUL-separated repo-relative paths, each changed since the branch base,
//       none a record, none read at its current content by an earlier piece of
//       the same set — else exit 2 before any state change.
//   audit-dedupe.ts finish --repo <dir> --rc <n> [--result <file>] [--checks-failed]
//       record the attempt's outcome; prints `APPROVED=0|1` and the reasons.
//       For a piece whose set is not complete it also prints
//       `SLICE_PENDING=<n>`, one `unread: <path>` line per changed file no
//       piece has read, one `unchecked: <id>` per declared item no piece has
//       checked yet, and `SLICE_BLOCKED=1` when a reason other than those
//       (a finding, a writer as reviewer, a later commit) already stands.
//       --rc 3 leaves the attempt open and pending the fresh-context fallback;
//       --rc 3 --checks-failed again on a pending attempt keeps that layers
//       1+2 failed over it, so the fallback that finishes it cannot approve.
//   audit-dedupe.ts finish --repo <dir> --fallback <file> [--checks-failed]
//       record the fresh-context reviewer's reply (triage lines, its own
//       verdict format, or the BEGIN_REVIEW_V1 frame) for a pending attempt.
//   audit-dedupe.ts prove --repo <dir> --test <finding id>=<command> [--test …]
//       after final review: prove one finding fixed in one source file.
//       After all closing rounds, prove every remaining fix.
//       Each open finding needs a test command that passes on the fixed code
//       and fails with the code put back as the last review read it (the new
//       tests kept). Then the receipt approves the current content, recording
//       the tests and the code no review read (`UNREVIEWED:` lines). Exit 1,
//       nothing written, when any part does not hold.
//   audit-dedupe.ts check --owner <id> <worktree>...
//       the close's reader: exit 0 when every worktree that needs a review has
//       a valid receipt and none holds an open finding about another worktree
//       of the build, else 1 with one `review: <worktree>: <why>` line each.
// Test-only environment (the suite sets these; nothing else should):
//   AUDIT_DEDUPE_LOCK_WAIT_SECONDS=<s>   the record lock's wait, in place of 30
//   AUDIT_DEDUPE_TEST_WRITE_BARRIER=<p>  before the first record write, create
//                                        <p>.waiting and wait (at most 30 s) for <p>
// Exit: 0 ok · 1 refused (reasons on stderr) · 2 usage or caller error.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  lstatSync,
  readlinkSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";
import { withLock } from "../../../packages/file-lock/file-lock.ts";
import { authorizedBy } from "../../review/authorized-by.ts";
import { NO_SCRATCH_LS, stageAll } from "../../close/scripts/git-scratch.ts";
import { currentThread, inT3ReviewContext, reviewSessionId } from "../../close/scripts/t3-db.ts";
import { digest } from "../../close/scripts/verify.ts";
import { readNote } from "../../implement/scripts/handoff-note.ts";

export type Bucket = "build" | "qa" | "merge";
export type Mode = "range" | "since" | "final";

const sha256 = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");

/** Whether a path is known not to exist: lstat says so (ENOENT, ENOTDIR). A read
 *  that fails any other way (EACCES on its folder) proves nothing, and a path
 *  that may still be there is never let go unreviewed. */
function confirmedGone(p: string): boolean {
  try {
    lstatSync(p);
    return false;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

// ── Identity ────────────────────────────────────────────────────────────────

/**
 * Outside T3 Code: the close's own thread id (close/scripts/thread.ts --id —
 * the harness's session id, else one generated once and remembered for the
 * tree), so a receipt is filed under the id the close checks, on every harness,
 * including one that exports no session id. "" when it cannot answer.
 */
function closeThreadId(): string {
  const thread = fileURLToPath(new URL("../../close/scripts/thread.ts", import.meta.url));
  if (!existsSync(thread)) return process.env.CLAUDE_CODE_SESSION_ID || process.env.CLAUDE_SESSION_ID || "";
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", thread, "--id"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return r.status === 0 ? (r.stdout ?? "").trim() : "";
}

let ownerCache: string | undefined;
/**
 * The audit owner: CODE_REVIEW_LOOP_ID, set by the calling thread on every
 * review command; else, in T3 Code, the executing task (reviewSessionId);
 * elsewhere the close's thread id.
 */
export function reviewOwner(): string {
  if (ownerCache !== undefined) return ownerCache;
  ownerCache =
    process.env.CODE_REVIEW_LOOP_ID?.trim() || (inT3ReviewContext() ? reviewSessionId() : closeThreadId());
  return ownerCache;
}

let sidCache: string | undefined;
/** The counter key's session half, unchanged from code-review.ts so legacy counters migrate. */
export function reviewSid(): string {
  if (sidCache !== undefined) return sidCache;
  const owner = process.env.CODE_REVIEW_LOOP_ID;
  const sid = owner ? `loop-${sha256(owner)}` : reviewOwner();
  sidCache = sid.replace(/[^A-Za-z0-9_-]/g, "_");
  return sidCache;
}

export function canonicalRepo(repo: string): string {
  try {
    return realpathSync(repo);
  } catch {
    return resolve(repo);
  }
}

/**
 * One owner's key on one repo: the owner AND the repo. Empty without an owner.
 * It names the snapshot ledger (code-review.ts), which outlives a landing so a
 * snapshot issued before it still resolves; the round counters are named by
 * counterKey below, which adds the landing epoch.
 * A merge's key also names its integration, and resolves while that
 * integration is open and unapproved — between rounds too, so `prove` can read
 * the loop it ends. Once a review or a proof
 * approves it, nothing is charged to it again; a later real merge opens a new
 * integration with a fresh counter.
 */
export function loopKey(repo: string, bucket: Bucket = "build"): string {
  const sid = reviewSid();
  if (sid === "") return "";
  const key = `${sid}-${sha256(canonicalRepo(repo)).slice(0, 12)}`;
  if (bucket !== "merge") return key;
  const state = readState(reviewOwner());
  if ("corrupt" in state) return "";
  const rs = state.state.repos[canonicalRepo(repo)];
  return rs?.integration && !rs.integration.complete ? `${key}-${rs.integration.id}` : "";
}

// ── A fix after landing gets its own allowance ──
// With the build and QA counters keyed by owner and repo only, a thread that
// had landed and then made a fix would find its rounds spent, and only another
// row's landing (which opens an integration) could get it a review. A landing the
// driver proves (landingEpoch) is recorded as the repo's `landedAt`, and the
// round counters, the past-ceiling authorizations and the reviewer overrides
// beside them are keyed by it from then on: the same ceiling, final review,
// closing rounds and `prove` as any loop, counted afresh for the next change.
/** The counter key for an epoch: <loop key>, then the landed commit. */
export const epochKey = (key: string, landedAt: string | undefined): string =>
  key === "" || !landedAt ? key : `${key}-landed-${landedAt.slice(0, 12)}`;
/**
 * The key a bucket's round counter and the files kept beside it are named by:
 * loopKey, plus the landing epoch for the build and QA buckets. A merge
 * loop's key already names its integration.
 */
export function counterKey(repo: string, bucket: Bucket = "build"): string {
  const key = loopKey(repo, bucket);
  if (key === "" || bucket === "merge") return key;
  const state = readState(reviewOwner());
  if ("corrupt" in state) return key;
  return epochKey(key, state.state.repos[canonicalRepo(repo)]?.landedAt);
}

const safeName = (s: string): string => s.replace(/[^A-Za-z0-9_.-]/g, "_");
export function ownerDir(owner: string): string {
  return join(process.env.HOME || homedir(), ".cache/workbench/threads", safeName(owner));
}
export const statePath = (owner: string): string => join(ownerDir(owner), "review.json");

function writeAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

// ── State ───────────────────────────────────────────────────────────────────

export interface ItemResult {
  id: string;
  status: "checked" | "unchecked";
  evidence: string[];
  carriedFrom?: string;
  checkedBy?: string[];
}
export interface Receipt {
  status: "incomplete" | "complete";
  mode: Mode;
  bucket: Bucket;
  tree: string;
  since?: string;
  /** HEAD at review time (or the explicitly requested full-range head). */
  head?: string;
  /** Retry a fresh range selected after the previous standalone change landed. */
  restartedAfterLanding?: boolean;
  base: string;
  scope: string;
  startedAt: string;
  finishedAt?: string;
  block: string | null;
  covered: Record<string, string>;
  /** Issued trees of declared companion repos, for merge provenance. */
  companionTrees?: Record<string, string>;
  companionHeads?: Record<string, string>;
  /** MERGE_HEAD when a trunk merge was staged but not committed: approved with the content. */
  mergeHead?: string;
  companionMergeHeads?: Record<string, string>;
  /**
   * The build's other worktrees, each as the last review left it: what
   * `prove` puts back in one an open finding names, and what a later repair
   * there is told from. Not companions: nothing here is covered, and a landing
   * never waits on it.
   */
  otherTrees?: Record<string, OtherTree>;
  /** The ones it could not snapshot, so what changes there after it is unknown. */
  otherUnread?: string[];
  /** The landing epoch (RepoState.landedAt) this review began in: a landing ends the findings it carried. */
  epoch?: string;
  requiredItems: string[];
  /** Each declared path's covered key and the item the reviewer reports it under. */
  itemKeys?: Record<string, string>;
  /**
   * Each declared item's covered keys. The reverse of itemKeys, which
   * keeps one item per path: claims that share an evidence file each keep it.
   */
  itemPaths?: Record<string, string[]>;
  /** Claim IDs and hashes of their declared wording, test, and scope for follow-up reuse. */
  evidenceClaims?: Record<string, string>;
  /** Recorded run IDs in earlier receipts, including attempts opened before the upgrade. */
  evidenceItems?: string[];
  authors: string;
  reviewer?: string;
  items?: ItemResult[];
  blocking?: string[];
  /** Improvements the reviewers suggested that the spec did not ask for, kept across the loop (sortFindings). */
  ideas?: string[];
  /** Findings set aside as outside this build's change, kept across the loop (sortFindings). */
  noted?: string[];
  /** New bugs a closing round reported that its repairs did not cause (closingFindings): fixed with a test, never re-reviewed. */
  late?: string[];
  /** The last fix, proven by tests (`prove`). */
  proven?: { at: string; tests: Record<string, string>; findings: string[]; unreviewed: string[]; merged?: string[] };
  /** Blockers a reviewer judged not a bug after the builder's evidence: "<id> <finding> — <evidence>". */
  disproved?: string[];
  /** How many rounds in a row each open blocker was judged still open, by findingId. */
  stillOpen?: Record<string, number>;
  /** The tree each open blocker was reported against, by findingId: where its line number holds. */
  reportedAt?: Record<string, string>;
  /** The same for declared companions: each one's tree when the blocker was reported, by findingId then root. */
  reportedIn?: Record<string, Record<string, string>>;
  /** The clean-merge baseline this round's diff was taken from, when a trunk merge was in its delta. */
  baseline?: { tree: string; fallback: string[] };
  /**
   * Covered keys only the trunk moved (their diff is not shown) that a
   * declared item names: each is reviewed only when a round reports its item
   * checked, and stays a gap, re-asked every round, until one does. A key no
   * item names is never listed: the trunk's lines in it are covered.
   */
  recheck?: string[];
  /** An older receipt's non-blocking fix-round findings; read as ideas. */
  deferred?: string[];
  nits?: string[];
  gaps?: string[];
  approved?: boolean;
  trailer?: string;
  /** A piece: the paths its piece file listed. */
  slice?: string[];
  /** A piece: the listed paths its reviewed diff actually held. */
  read?: string[];
  /** A combined receipt: every answering reviewer, each held to the writer exclusion. */
  reviewers?: string[];
  /** A combined receipt: how many pieces it was made of. */
  pieces?: number;
  /** The chain left no independent vendor (code-review.ts exit 3): a fresh-context fallback may finish it. */
  pendingFallback?: boolean;
  /** Layers 1+2 failed in the phase that left it pending: the fallback that finishes it is checks-failed. */
  checksFailed?: boolean;
  /** false: the fresh-context fallback reviewed it — recorded, and reported, as NOT independent. */
  independent?: boolean;
}
export interface OtherTree {
  tree: string;
  head?: string;
  /** MERGE_HEAD when a merge was staged there. */
  mergeHead?: string;
}
/** What makes pieces one set: both ends of the reviewed range and what the review was bound to. */
export interface SliceSet {
  base: string;
  head: string;
  branchBase: string;
  scope: string;
  authors: string;
  block: string | null;
}
export interface RepoState {
  required: boolean;
  base: string;
  scope: string;
  report: string | null;
  registeredAt: string;
  spendInit: Partial<Record<Bucket, boolean>>;
  receipt?: Receipt;
  last?: Receipt;
  /** Last clean approval, retained through incomplete attempts and integration fixes. */
  approvedReceipt?: Receipt;
  /** One bounded fix loop for a real upstream merge after approval. */
  integration?: { id: string; anchor: string; merge: string; complete: boolean };
  /** The commit the last proven landing put on the trunk: the epoch the round counters are keyed by (counterKey). */
  landedAt?: string;
  /** The completed pieces of the set being reviewed; absent reads as no set. */
  slices?: Receipt[];
  sliceSet?: SliceSet;
}
export interface State {
  version: 1;
  owner: string;
  repos: Record<string, RepoState>;
}
type Read = { state: State } | { corrupt: string };

// ── A declared record is bound by presence, not bytes ──
// A claim's evidence is a recorded test run. Rerunning the same tests on the
// same code rewrites it, and until this its new bytes made the receipt stale
// and sent every claim it backs back to the reviewer, round after round
// re-reading rerun logs of code nobody had touched. The code those
// runs exercise is covered by its own bytes, so a change to it still reopens
// the review; the record only has to exist.
export const RECORD_PRESENT = "record";
/** Whether a covered key names a record: a `<root>::<path>` key is judged in
 *  its own repo, a plain one in <workbench>'s. */
function recordKey(key: string, workbench: boolean): boolean {
  if (key.startsWith("contract:")) return false;
  const sep = key.indexOf("::");
  return sep < 0 ? isRecord(key, workbench) : isRecord(key.slice(sep + 2), isWorkbench(key.slice(0, sep)));
}
/** A covered map with every present record's value replaced by RECORD_PRESENT. */
export function boundByPresence(covered: Record<string, string>, workbench: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(covered)) out[k] = v !== "absent" && recordKey(k, workbench) ? RECORD_PRESENT : v;
  return out;
}
function presenceReceipt(r: Receipt | undefined, workbench: boolean): void {
  if (r?.covered) r.covered = boundByPresence(r.covered, workbench);
}
/**
 * A key only a receipt holds whose path is a record now: a receipt written
 * before skills' state became records covered
 * it as source. Neither comparison
 * counts such a key, so the reclassification alone makes no receipt stale and
 * never lets an older approval outrank a newer blocked review of these bytes.
 */
function legacyRecordKey(k: string, cov: Coverage): boolean {
  return !Object.hasOwn(cov.covered, k) && recordKey(k, cov.workbench === true);
}

export function readState(owner: string): Read {
  const f = statePath(owner);
  if (!existsSync(f)) return { state: { version: 1, owner, repos: {} } };
  try {
    const s = JSON.parse(readFileSync(f, "utf8")) as State;
    if (s?.version !== 1 || typeof s.repos !== "object" || s.repos === null)
      return { corrupt: `${f} is not version 1` };
    // An older receipt holds a record's bytes; read them the
    // way coverageNow writes now, so none goes stale on the change alone.
    for (const [repo, rs] of Object.entries(s.repos)) {
      const wb = isWorkbench(repo);
      for (const r of [rs.receipt, rs.last, rs.approvedReceipt, ...(rs.slices ?? [])]) presenceReceipt(r, wb);
    }
    return { state: s };
  } catch (e) {
    return { corrupt: `${f} could not be read: ${(e as Error).message}` };
  }
}
let barrierPassed = false;
/**
 * Test-only (AUDIT_DEDUPE_TEST_WRITE_BARRIER=<path>): before this command's
 * first record write, create `<path>.waiting` and wait, at most 30 s, until
 * `<path>` exists — so the suite can run another writer in between.
 */
function testWriteBarrier(): void {
  const b = process.env.AUDIT_DEDUPE_TEST_WRITE_BARRIER;
  if (!b || barrierPassed) return;
  barrierPassed = true;
  writeFileSync(`${b}.waiting`, "");
  const until = Date.now() + 30_000;
  const cell = new Int32Array(new SharedArrayBuffer(4));
  while (!existsSync(b) && Date.now() < until) Atomics.wait(cell, 0, 0, 20);
}
/** How long a write waits for the record's lock: AUDIT_DEDUPE_LOCK_WAIT_SECONDS (test-only), else 30 s. */
function lockWaitSeconds(): number {
  const v = Number(process.env.AUDIT_DEDUPE_LOCK_WAIT_SECONDS);
  return Number.isFinite(v) && v > 0 ? v : 30;
}
/**
 * Record one repo's entry. Two commands for different repos under one owner
 * may run at once (a workbench review beside a product review), and each read
 * the record when it started; writing back the whole copy it read would erase
 * the other's entry. So under an exclusive lock
 * beside the record, re-read it as it stands now, replace only this repo's
 * entry, and write it atomically. Readers take no lock: the rename means they
 * always see one whole version. Throws, writing nothing, when the lock cannot
 * be taken or the record re-read is unreadable.
 */
function writeRepo(owner: string, repo: string, rs: RepoState): void {
  testWriteBarrier();
  // The lock file is opened inside the owner's folder, which opening does not create.
  mkdirSync(ownerDir(owner), { recursive: true });
  withLock(
    `${statePath(owner)}.lock`,
    () => {
      const now = readState(owner);
      if ("corrupt" in now) throw new Error(`${now.corrupt} — refusing rather than reading it as no review`);
      now.state.repos[repo] = rs;
      writeAtomic(statePath(owner), `${JSON.stringify(now.state, null, 1)}\n`);
    },
    { waitSeconds: lockWaitSeconds() },
  );
}
/** mark and begin: a write that cannot be made safely ends the command. */
function recordOrExit(owner: string, repo: string, rs: RepoState): void {
  try {
    writeRepo(owner, repo, rs);
  } catch (e) {
    warn(`implement-audit: could not record the review: ${(e as Error).message}`);
    exit(1);
  }
}

// ── Spending ────────────────────────────────────────────────────────────────

export interface Spend {
  rounds: number;
  final: boolean;
  full: boolean;
  /** Pieces of the first review after the first: the set counts as one review. */
  pieces?: number;
  /** Closing rounds run after the final review: each only rechecks bugs already found. */
  closing?: number;
}
export function roundDirs(bucket: Bucket): { dir: string; legacy: string | null } {
  const sfx = bucket === "build" ? "" : `-${bucket}`;
  const o = process.env.CODE_REVIEW_ROUND_STATE_DIR;
  if (o) return { dir: `${o}${sfx}`, legacy: null };
  return {
    dir: join(ownerDir(reviewOwner()), `review-rounds${sfx}`),
    legacy: bucket === "merge" ? null : `/tmp/code-review-rounds${sfx}`,
  };
}
function readCount(p: string): number | "absent" | "corrupt" {
  if (!existsSync(p)) return "absent";
  try {
    const raw = readFileSync(p, "utf8").replace(/\n+$/, "");
    return /^[0-9]+$/.test(raw) ? Number(raw) : "corrupt";
  } catch {
    return "corrupt";
  }
}
function spendRegistered(repo: string, bucket: Bucket): boolean | "corrupt" {
  const owner = reviewOwner();
  if (owner === "") return false;
  const r = readState(owner);
  if ("corrupt" in r) return "corrupt";
  return r.state.repos[canonicalRepo(repo)]?.spendInit?.[bucket] === true;
}

/**
 * What this owner has spent on this repo's bucket. null: no owner, so no counter
 * (a missing env var never blocks a review). `unknown`: a counter that cannot be
 * read, or is missing after the audit registered one — spent, never zero.
 */
export function readSpend(repo: string, bucket: Bucket): Spend | { unknown: string } | null {
  const key = counterKey(repo, bucket);
  if (key === "") return bucket === "merge" ? { unknown: "no verified upstream integration attempt is open" } : null;
  const { dir, legacy } = roundDirs(bucket);
  const d = readCount(`${dir}/${key}`);
  const l = legacy ? readCount(`${legacy}/${key}`) : "absent";
  if (d === "corrupt" || l === "corrupt")
    return { unknown: `the ${bucket} round counter for this audit is unreadable` };
  const final = existsSync(`${dir}/${key}.final`) || (legacy !== null && existsSync(`${legacy}/${key}.final`));
  const full = existsSync(`${dir}/${key}.full`);
  const p = readCount(`${dir}/${key}.pieces`);
  if (p === "corrupt") return { unknown: `the ${bucket} piece counter for this audit is unreadable` };
  const pieces = p === "absent" ? 0 : p;
  const c = readCount(`${dir}/${key}.closing`);
  if (c === "corrupt") return { unknown: `the ${bucket} closing-round counter for this audit is unreadable` };
  const closing = c === "absent" ? 0 : c;
  if (d === "absent") {
    // Once the audit registered its durable counter, a missing one is spent:
    // the /tmp counter it was migrated from can be older than what was spent
    // since, so it never stands in for the durable value.
    const reg = spendRegistered(repo, bucket);
    if (reg === "corrupt") return { unknown: "the review state for this audit is unreadable" };
    if (reg) return { unknown: `the ${bucket} round counter is missing although this audit registered one` };
    if (l === "absent") return { rounds: 0, final, full, pieces, closing };
  }
  return { rounds: Math.max(d === "absent" ? 0 : d, l === "absent" ? 0 : l), final, full, pieces, closing };
}

export function writeSpend(repo: string, bucket: Bucket, s: Spend): void {
  const key = counterKey(repo, bucket);
  if (key === "") return;
  const { dir } = roundDirs(bucket);
  writeAtomic(`${dir}/${key}`, `${s.rounds}\n`);
  if (s.final && !existsSync(`${dir}/${key}.final`))
    writeAtomic(`${dir}/${key}.final`, `${new Date().toISOString()}\n`);
  if (s.full && !existsSync(`${dir}/${key}.full`)) writeAtomic(`${dir}/${key}.full`, `${new Date().toISOString()}\n`);
  if (s.pieces) writeAtomic(`${dir}/${key}.pieces`, `${s.pieces}\n`);
  if (s.closing) writeAtomic(`${dir}/${key}.closing`, `${s.closing}\n`);
}

// ── The coverage declaration ────────────────────────────────────────────────

export const OPEN = "<!-- review-coverage:v1 -->";
export const CLOSE = "<!-- /review-coverage -->";

export interface Declaration {
  base: string;
  scope: string;
  entryPoints: { id: string; path: string; note?: string }[];
  dependencies: { id: string; path: string; repo?: string; why: string; required?: boolean }[];
  claims: {
    id: string;
    claim: string;
    negativeTest?: { trigger: string; expected: string; evidence: string[]; repo?: string };
    inapplicable?: string;
  }[];
}

/**
 * Strict JSON: JSON.parse, after a scan that refuses a duplicate key in any
 * object (JSON.parse keeps the last one silently).
 */
export function parseStrictJson(text: string): unknown {
  const value = JSON.parse(text);
  const stack: { keys: Set<string> | null; expectKey: boolean }[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const top = stack[stack.length - 1];
      if (top?.keys && top.expectKey) {
        const key = JSON.parse(text.slice(i, j + 1)) as string;
        if (top.keys.has(key)) throw new Error(`duplicate key "${key}"`);
        top.keys.add(key);
        top.expectKey = false;
      }
      i = j + 1;
      continue;
    }
    if (c === "{") stack.push({ keys: new Set(), expectKey: true });
    else if (c === "[") stack.push({ keys: null, expectKey: false });
    else if (c === "}" || c === "]") stack.pop();
    else if (c === ",") {
      const top = stack[stack.length - 1];
      if (top?.keys) top.expectKey = true;
    }
    i++;
  }
  return value;
}

const ID = /^[A-Za-z0-9_.-]{1,40}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const relPath = (p: string): boolean => !isAbsolute(p) && !p.split("/").includes("..") && p !== "";
function exactKeys(o: Record<string, unknown>, required: string[], optional: string[], where: string): void {
  for (const k of required) if (!(k in o)) throw new Error(`${where} lacks "${k}"`);
  for (const k of Object.keys(o))
    if (!required.includes(k) && !optional.includes(k)) throw new Error(`${where} has an unknown key "${k}"`);
}

/**
 * The report's one coverage block: null when the report has none, else the
 * declaration and the sha256 of the exact bytes between the two delimiter
 * lines. Throws on two blocks, an unpaired delimiter or an invalid object.
 */
export function parseDeclaration(report: string): { decl: Declaration; hash: string } | null {
  const lines = report.split("\n");
  const opens = lines.flatMap((l, n) => (l.trim() === OPEN ? [n] : []));
  const closes = lines.flatMap((l, n) => (l.trim() === CLOSE ? [n] : []));
  if (opens.length === 0 && closes.length === 0) return null;
  if (opens.length !== 1 || closes.length !== 1 || (opens[0] as number) > (closes[0] as number))
    throw new Error(`the report needs exactly one ${OPEN} … ${CLOSE} pair`);
  const inner = lines.slice((opens[0] as number) + 1, closes[0]).join("\n");
  const body = inner
    .trim()
    .replace(/^```(?:json)?\n/, "")
    .replace(/\n```$/, "");
  let v: unknown;
  try {
    v = parseStrictJson(body);
  } catch (e) {
    throw new Error(`the coverage block is not strict JSON: ${(e as Error).message}`);
  }
  if (!isObj(v)) throw new Error("the coverage block is not a JSON object");
  exactKeys(v, ["base", "scope", "entryPoints", "dependencies", "claims"], [], "the coverage block");
  if (!str(v.base) || typeof v.scope !== "string") throw new Error("base and scope must be strings");
  const ids = new Set<string>();
  const id = (o: Record<string, unknown>, where: string): void => {
    if (typeof o.id !== "string" || !ID.test(o.id)) throw new Error(`${where} has no valid id`);
    if (ids.has(o.id)) throw new Error(`id ${o.id} is used twice`);
    ids.add(o.id);
  };
  const arr = (x: unknown, where: string): Record<string, unknown>[] => {
    if (!Array.isArray(x) || !x.every(isObj)) throw new Error(`${where} must be an array of objects`);
    return x as Record<string, unknown>[];
  };
  for (const e of arr(v.entryPoints, "entryPoints")) {
    exactKeys(e, ["id", "path"], ["note"], "an entry point");
    id(e, "an entry point");
    if (typeof e.path !== "string" || !relPath(e.path))
      throw new Error(`entry point ${e.id}: path must be repo-relative`);
  }
  for (const d of arr(v.dependencies, "dependencies")) {
    exactKeys(d, ["id", "path", "why"], ["repo", "required"], "a dependency");
    id(d, "a dependency");
    if (typeof d.path !== "string" || !relPath(d.path))
      throw new Error(`dependency ${d.id}: path must be repo-relative`);
    if (d.repo !== undefined && (typeof d.repo !== "string" || !isAbsolute(d.repo)))
      throw new Error(`dependency ${d.id}: repo must be an absolute path`);
    if (!str(d.why)) throw new Error(`dependency ${d.id}: why is empty`);
    if (d.required !== undefined && typeof d.required !== "boolean")
      throw new Error(`dependency ${d.id}: required is not a boolean`);
  }
  for (const c of arr(v.claims, "claims")) {
    exactKeys(c, ["id", "claim"], ["negativeTest", "inapplicable"], "a claim");
    id(c, "a claim");
    if (!str(c.claim)) throw new Error(`claim ${c.id}: claim is empty`);
    if ((c.negativeTest === undefined) === (c.inapplicable === undefined))
      throw new Error(`claim ${c.id}: name exactly one of negativeTest or inapplicable`);
    if (c.inapplicable !== undefined && !str(c.inapplicable)) throw new Error(`claim ${c.id}: inapplicable is empty`);
    if (c.negativeTest !== undefined) {
      const t = c.negativeTest;
      if (!isObj(t)) throw new Error(`claim ${c.id}: negativeTest is not an object`);
      exactKeys(t, ["trigger", "expected", "evidence"], ["repo"], `claim ${c.id}'s negativeTest`);
      if (!str(t.trigger) || !str(t.expected)) throw new Error(`claim ${c.id}: trigger and expected must be named`);
      if (
        !Array.isArray(t.evidence) ||
        t.evidence.length === 0 ||
        !t.evidence.every((p) => typeof p === "string" && relPath(p))
      )
        throw new Error(`claim ${c.id}: evidence must list repo-relative paths`);
      if (t.repo !== undefined && (typeof t.repo !== "string" || !isAbsolute(t.repo)))
        throw new Error(`claim ${c.id}: repo must be an absolute path`);
    }
  }
  return { decl: v as unknown as Declaration, hash: sha256(Buffer.from(inner, "utf8")) };
}

/** A claim's recorded runs as covered keys: "<repo>::<path>" when they live in another repo. */
function evidenceKeys(c: Declaration["claims"][number]): string[] {
  const t = c.negativeTest;
  if (!t) return [];
  return t.repo ? t.evidence.map((p) => `${canonicalRepo(t.repo as string)}::${p}`) : [...t.evidence];
}

/** Each declared path's covered key, mapped to the item that names it. */
export function declaredKeys(decl: Declaration | null): Record<string, string> {
  const keys: Record<string, string> = {};
  if (!decl) return keys;
  for (const e of decl.entryPoints) keys[e.path] = e.id;
  for (const d of decl.dependencies) keys[d.repo ? `${canonicalRepo(d.repo)}::${d.path}` : d.path] = d.id;
  for (const c of decl.claims) for (const k of evidenceKeys(c)) keys[k] = c.id;
  return keys;
}

/** Each declared item's covered keys, every item keeping every path it names. */
export function declaredItemPaths(decl: Declaration | null): Record<string, string[]> {
  const paths: Record<string, string[]> = {};
  if (!decl) return paths;
  for (const e of decl.entryPoints) paths[e.id] = [e.path];
  for (const d of decl.dependencies) paths[d.id] = [d.repo ? `${canonicalRepo(d.repo)}::${d.path}` : d.path];
  for (const c of decl.claims) paths[c.id] = evidenceKeys(c);
  return paths;
}

/** The items the reviewer reports on, one per declared entry point, dependency and claim. */
export function declarationItems(decl: Declaration | null): { id: string; required: boolean; text: string }[] {
  if (!decl) return [];
  return [
    ...decl.entryPoints.map((e) => ({
      id: e.id,
      required: true,
      text: `entry point ${e.path}${e.note ? ` — ${e.note}` : ""}: read it and confirm it still reaches the changed code correctly`,
    })),
    ...decl.dependencies.map((d) => ({
      id: d.id,
      required: d.required !== false,
      text: `unchanged dependency ${d.repo ? `${d.repo}::` : ""}${d.path} — ${d.why}: confirm the change still honors it`,
    })),
    ...decl.claims.map((c) => ({
      id: c.id,
      required: true,
      text: c.negativeTest
        ? `claim: ${c.claim}; negative test: ${c.negativeTest.trigger} must produce ${c.negativeTest.expected}; observed in ${c.negativeTest.evidence.map((p) => (c.negativeTest?.repo ? `${c.negativeTest.repo}::${p}` : p)).join(", ")} — read the evidence and say whether it shows that failure and the restored pass`
        : `claim: ${c.claim}; no negative test, because ${c.inapplicable} — judge whether that is true`,
    })),
  ];
}

// ── What a receipt covers ───────────────────────────────────────────────────

/** A folder a project's scripts run from or read: what is under it is source,
 *  whatever the extension — a fixture's .md or .json included. */
const PROJECT_SOURCE_DIR = /^projects\/(?:[^/]+\/)*(?:scripts|tests?|fixtures|src|stubs|harness|prompts)\//;
/** The planning assets a project keeps: notes, captures, page images and mockups. */
const PLANNING_ASSET = /\.(?:md|png|jpe?g|gif|webp|svg|html?|txt|csv|log)$/i;
/** Data a spec saved as evidence of a check. */
const SPEC_EVIDENCE = /\/(?:specs|evidence)\/.*\.json$/i;

/** Records /close and planning write: never a reason to review again unless
 *  declared. Under projects/ only the planning assets listed above, and a
 *  spec's saved JSON evidence, are records, and never under a source folder;
 *  anything else there — a script, a PowerShell file a device manager runs, a config —
 *  is source (a spec's mockup.html and an earlier row's evidence PNG and JSON
 *  read as source would hold a planning-only close). */
export function isRecord(p: string, workbench: boolean): boolean {
  if (/^(?:journal|knowledge|decisions)\//.test(p)) return true;
  if (workbench) {
    // A skill's state is data its own script writes during a run (AGENTS.md
    // § Skill shape); the folder's _doc.md is its documentation and stays source.
    if (/^\.agents\/skills\/[^/]+\/state\/(?!_doc\.md$)/.test(p)) return true;
  }
  if (!/^projects\//.test(p) || PROJECT_SOURCE_DIR.test(p)) return false;
  return PLANNING_ASSET.test(p) || SPEC_EVIDENCE.test(p);
}

/**
 * The plan's backstop: a changed path that needs an independent review to land.
 * In a workbench the instructions count too: AGENTS.md (and .agents/AGENTS.md,
 * which the root one links to), and the skills and
 * agents under .agents/ that tell a model what to do.
 */
export function needsReview(p: string, workbench: boolean): boolean {
  if (!workbench) return !isRecord(p, false) && !p.endsWith(".md");
  // The installer links AGENTS.md to .agents/AGENTS.md, so a change edits
  // the installed file: both spellings are the working agreement.
  if (p === "AGENTS.md" || p === ".agents/AGENTS.md") return true;
  if (isRecord(p, true)) return false;
  // A project's own scripts run in layer-2 like an app's code, so they and the
  // inputs they read are reviewed like it; the project's records stay records.
  if (/^projects\//.test(p)) return true;
  if (/^(?:apps|integrations|packages|\.agents)\//.test(p) && !p.endsWith(".md")) return true;
  return /^\.agents\/(?:skills|agents)\//.test(p) && p.endsWith(".md");
}

export const isWorkbench = (repo: string): boolean =>
  existsSync(join(repo, ".agents/skills")) && existsSync(join(repo, "projects"));

function gitZ(repo: string, args: string[]): string[] {
  const r = spawnSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1 << 28,
  });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")} failed in ${repo}: ${(r.stderr ?? "").trim() || r.status}`);
  return (r.stdout ?? "").split("\0").filter((p) => p !== "");
}
function gitLine(repo: string, args: string[]): string | null {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 ? (r.stdout ?? "").trim() : null;
}

/** Where a repo's trunk is read from, first match wins. */
const TRUNK_REFS = ["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"];

/** A real trunk merge that imports code beyond the approved history. */
function integrationMerge(repo: string, approved: Receipt, report: string | null, companion = false): string | null {
  const covered = new Set(
    Object.keys(approved.covered).map((key) =>
      key.startsWith(`contract:${repo}/`) ? key.slice(`contract:${repo}/`.length) : key,
    ),
  );
  const reportPath = report?.startsWith(`${repo}/`) ? report.slice(repo.length + 1) : null;
  const trunk = TRUNK_REFS.find((ref) => gitLine(repo, ["rev-parse", "--verify", "-q", ref]) !== null);
  if (!trunk) return null;
  const after = new Date(Date.parse(approved.startedAt) - 1000).toISOString();
  const merges = gitLine(repo, ["rev-list", "--first-parent", "--min-parents=2", `--since=${after}`, "HEAD"]);
  if (merges === null) throw new Error("could not read upstream merge history");
  for (const merge of merges.split("\n").filter(Boolean)) {
    const parents = gitLine(repo, ["show", "-s", "--format=%P", merge])?.split(" ") ?? [];
    const first = parents[0];
    if (!first || parents.length !== 2) continue;
    const incoming = parents[1] as string;
    if (gitLine(repo, ["merge-base", "--is-ancestor", incoming, trunk]) === null) continue;
    if (gitLine(repo, ["merge-base", "--is-ancestor", incoming, first]) !== null) continue;
    if (approved.head) {
      if (gitLine(repo, ["merge-base", "--is-ancestor", approved.head, first]) === null) continue;
      if (gitLine(repo, ["merge-base", "--is-ancestor", incoming, approved.head]) !== null) continue;
      // A merge staged when the review or proof approved it was read with it.
      if (approved.mergeHead && gitLine(repo, ["merge-base", "--is-ancestor", incoming, approved.mergeHead]) !== null)
        continue;
    } else {
      const committed = Number(gitLine(repo, ["show", "-s", "--format=%ct", merge]));
      if (committed < Math.floor(Date.parse(approved.finishedAt ?? approved.startedAt) / 1000)) continue;
    }
    // New receipts prove history with HEAD ancestry above. Local fixes made
    // since approval stay in the delta from the last completed review, so they
    // cannot hide behind the upstream merge. Legacy receipts without HEAD need
    // the stronger content match to prove their first-parent provenance.
    if (
      !approved.head &&
      gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", approved.tree, first]).some((p) =>
        companion ? covered.has(p) : !isRecord(p, isWorkbench(repo)) || covered.has(p),
      )
    )
      continue;
    // A merge commit already on the trunk is landed work, not a new
    // integration: a landing under a waiver leaves one behind.
    if (gitLine(repo, ["merge-base", "--is-ancestor", merge, trunk]) !== null) continue;
    const changed = gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", first, merge]);
    if (changed.some((p) => covered.has(p))) return merge;
    // The report's bookkeeping may move freely; its coverage block is reviewed
    // metadata. Compare that one fact instead of treating all prose as source.
    if (reportPath && changed.includes(reportPath)) {
      const before = gitLine(repo, ["show", `${first}:${reportPath}`]);
      const after = gitLine(repo, ["show", `${merge}:${reportPath}`]);
      if (before !== null && after !== null) {
        try {
          const oldBlock = parseDeclaration(before)?.hash ?? null;
          const newBlock = parseDeclaration(after)?.hash ?? null;
          if (oldBlock === approved.block && oldBlock !== newBlock) return merge;
        } catch {
          // Historical malformed metadata grants nothing. Current metadata is
          // validated by coverage() before this history scan.
          continue;
        }
      }
    }
  }
  return null;
}

/** Use the existing snapshot program for companion source; no model call. */
function companionTrees(repo: string, covered: Record<string, string>, report: string | null): Record<string, string> {
  const roots = new Set(
    Object.keys(covered)
      .filter((k) => k.includes("::"))
      .map((k) => k.slice(0, k.indexOf("::"))),
  );
  if (report) {
    const root = gitLine(dirname(report), ["rev-parse", "--show-toplevel"]);
    if (root && canonicalRepo(root) !== repo) roots.add(canonicalRepo(root));
  }
  const trees: Record<string, string> = {};
  for (const root of roots) {
    const r = spawnSync(
      process.execPath,
      ["--experimental-strip-types", fileURLToPath(new URL("../../review/code-review.ts", import.meta.url)), "--snapshot"],
      {
        env: { ...process.env, CODEX_REVIEW_REPO: root },
        encoding: "utf8",
        // A product review can snapshot the full Workbench checkout as its companion.
        timeout: 180_000,
      },
    );
    const tree = r.stdout?.trim();
    if (r.status !== 0 || !/^[a-f0-9]{40,64}$/.test(tree ?? ""))
      throw new Error(
        `could not snapshot declared companion ${root}: ${r.stderr?.trim() || r.error?.message || r.status}`,
      );
    trees[root] = tree as string;
  }
  return trees;
}

/**
 * Where this branch left its trunk: the merge-base with origin's trunk, else the declared base, else HEAD.
 * A merge in progress counts as made (`git merge-base <trunk> HEAD MERGE_HEAD`): land.ts leaves a
 * conflicted trunk merge uncommitted, and measured from HEAD alone everything that merge brings in
 * read as this branch's own work.
 */
export function branchBase(repo: string, declared: string): string {
  const merging = gitLine(repo, ["rev-parse", "--verify", "-q", "MERGE_HEAD"]) !== null;
  for (const ref of TRUNK_REFS) {
    if (gitLine(repo, ["rev-parse", "--verify", "-q", ref]) === null) continue;
    const mb = gitLine(repo, ["merge-base", ref, "HEAD", ...(merging ? ["MERGE_HEAD"] : [])]);
    if (mb) return mb;
  }
  if (declared && gitLine(repo, ["rev-parse", "--verify", "-q", `${declared}^{commit}`])) return declared;
  return "HEAD";
}

/** Whether a report bound by an earlier build in this thread has landed: its own
 *  repo holds it unchanged against the trunk. A report that cannot be read or
 *  placed in git has not, so coverageNow reports the problem rather than this
 *  guessing it away. */
export function reportLanded(report: string | null): boolean {
  if (report === null || !existsSync(report)) return false;
  try {
    const top = gitLine(dirname(report), ["rev-parse", "--show-toplevel"]);
    if (!top) return false;
    const rel = relative(realpathSync(top), realpathSync(report));
    return !changedSince(top, branchBase(top, "")).includes(rel);
  } catch {
    return false;
  }
}

/** A close of this worktree published the earlier standalone change. Use the
 * durable landing row, or an older close's push record while its window is
 * still available. Git must also prove that the recorded commit reached trunk
 * and included the reviewed paths. A close may have landed repairs made after
 * the review, with an explicit override, so those paths can differ in bytes. */
function standaloneLanded(owner: string, repo: string, review: Receipt): boolean {
  const head = review.head;
  const paths = Object.keys(review.covered);
  if (!head || paths.length === 0) return false;
  const cache = ownerDir(owner);
  const rows = (file: string): string[][] => {
    try {
      return readFileSync(join(cache, file), "utf8")
        .split("\n")
        .slice(0, -1)
        .map((line) => line.split("\t"));
    } catch {
      return [];
    }
  };
  const after = Date.parse(review.finishedAt ?? review.startedAt);
  const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  const on = (commit: string, ref: string): boolean =>
    gitLine(repo, ["merge-base", "--is-ancestor", commit, ref]) !== null;
  const proves = (landed: string, trunk: string, before: string, checkedAt: number): boolean => {
    if (!(checkedAt > after) || !sha.test(before) || !sha.test(landed) || before === landed) return false;
    if (!on(landed, `refs/remotes/origin/${trunk}`) || !on(before, landed) || !on(head, landed)) return false;
    try {
      const pushed = new Set(gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", before, landed]));
      const different = new Set(gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", review.tree, landed]));
      return paths.every((path) => pushed.has(path) || !different.has(path));
    } catch {
      return false;
    }
  };
  for (const [, landed = "", wt = "", trunk = "", before = "", at = ""] of rows("landed").reverse())
    if (wt === repo && proves(landed, trunk, before, Number(at))) return true;

  // Old push records identify the shared checkout only. They prove a landing
  // for this worktree only if it was the owner's sole checkout for that repo.
  const ledger = rows("worktrees");
  const shared = ledger.find(([wt]) => wt === repo)?.[1];
  if (!shared || ledger.filter(([, root]) => root === shared).length !== 1) return false;
  const pushes = rows("landed-pushes");
  const refused = new Set(pushes.filter(([kind]) => kind === "refused").map(([, id]) => id));
  return pushes.some(
    ([kind, id = "", root, trunk = "", before = "", landed = ""]) =>
      kind === "push" &&
      root === shared &&
      !refused.has(id) &&
      proves(landed, trunk, before, Number.parseInt(id.split("-")[0] ?? "", 36)),
  );
}

/**
 * The commit that published this thread's earlier reviewed change to the
 * trunk, or null when nothing proves one. Proof is either
 *   - the close's durable landing row for this worktree, written after a
 *     review of it began, whose landed commit is on origin's trunk (a landing
 *     under the user's waiver, with no approved receipt, included); or
 *   - the approved receipt's HEAD on origin's trunk with the receipt's tree
 *     equal to that HEAD's tree, so no uncommitted edit was reviewed, and the
 *     same for every declared companion it recorded.
 * A report on the trunk (reportLanded) is not proof: it says nothing of the code.
 */
export function landingEpoch(owner: string, repo: string, rs: RepoState | undefined): string | null {
  if (!rs) return null;
  const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  const on = (dir: string, commit: string, ref: string): boolean =>
    gitLine(dir, ["merge-base", "--is-ancestor", commit, ref]) !== null;
  const reviews = [rs.receipt, rs.last, rs.approvedReceipt].filter((r): r is Receipt => r !== undefined);
  const firstReview = Math.min(...reviews.map((r) => Date.parse(r.startedAt)).filter(Number.isFinite));
  let rows: string[][] = [];
  try {
    rows = readFileSync(join(ownerDir(owner), "landed"), "utf8")
      .split("\n")
      .slice(0, -1)
      .map((line) => line.split("\t"));
  } catch {
    rows = [];
  }
  for (const [, landed = "", wt = "", trunk = "", , at = ""] of rows.reverse()) {
    if (wt !== repo || !sha.test(landed) || !/^[A-Za-z0-9._/-]+$/.test(trunk)) continue;
    if (!(Number(at) > firstReview)) continue;
    if (on(repo, landed, `refs/remotes/origin/${trunk}`)) return landed;
  }
  const approved = rs.approvedReceipt;
  if (!approved?.head) return null;
  const onTrunk = (dir: string, head: string, tree: string): boolean => {
    const trunk = TRUNK_REFS.find((ref) => gitLine(dir, ["rev-parse", "--verify", "-q", ref]) !== null);
    return (
      trunk !== undefined &&
      on(dir, head, trunk) &&
      gitLine(dir, ["rev-parse", "--verify", "-q", `${head}^{tree}`]) === tree
    );
  };
  if (!onTrunk(repo, approved.head, approved.tree)) return null;
  for (const [root, tree] of Object.entries(approved.companionTrees ?? {})) {
    const head = approved.companionHeads?.[root];
    if (!head || !existsSync(root) || !onTrunk(root, head, tree)) return null;
  }
  return approved.head;
}

/**
 * The landing <rs> has not counted yet, or null. One already inside the current
 * epoch's landed commit is the same landing proven the other way, and is none.
 */
function uncountedLanding(owner: string, repo: string, rs: RepoState | undefined): string | null {
  const landing = landingEpoch(owner, repo, rs);
  if (landing === null || landing === rs?.landedAt) return null;
  return rs?.landedAt && gitLine(repo, ["merge-base", "--is-ancestor", landing, rs.landedAt]) !== null ? null : landing;
}

/** Every path changed since the branch base: committed, uncommitted and untracked, renames as two paths. */
export function changedSince(repo: string, base: string): string[] {
  const paths = [
    ...gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", base]),
    ...gitZ(repo, ["ls-files", "-z", "--others", "--exclude-standard", ...NO_SCRATCH_LS]),
  ];
  return [...new Set(paths)].sort();
}

/**
 * The change a worktree would land. Throws when it cannot be read. With no
 * trunk ref to leave from, the change is measured from HEAD and every committed
 * edit is invisible; a repo with a remote can land, so that is a failed read,
 * never an empty change.
 */
function changeToLand(wt: string, declared: string): string[] {
  const base = branchBase(wt, declared);
  if (base === "HEAD" && gitLine(wt, ["remote", "get-url", "origin"]) !== null)
    throw new Error(
      `no trunk ref (${TRUNK_REFS.join(", ")}) to measure the change from — fetch origin, then close again`,
    );
  return changedSince(wt, base);
}

/**
 * The paths an upstream-merge review reads: what changed between the last
 * completed review's tree (`since`) and the tree about to be reviewed, kept to
 * this branch's own files (changed since its trunk merge-base) and the covered
 * files whose content moved since that review (`changedCovered`, repo-relative).
 * Everything else the merge imported is another session's work, reviewed in
 * that session; without this, a review after merging a busy trunk read every
 * file the trunk had changed and was refused over the diff budget, so the
 * thread could never close.
 */
export function mergeReviewPaths(
  repo: string,
  since: string,
  tree: string,
  changedCovered: string[],
  baseline: { tree: string; fallback: string[] } | null = null,
): string[] {
  if (baseline) return baselineDelta(repo, since, baseline, tree);
  const own = new Set([...changedSince(repo, branchBase(repo, "")), ...changedCovered]);
  return gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", since, tree])
    .filter((p) => own.has(p))
    .sort();
}

// ── The landing review reads only this build's work ──
// A merge review that diffs the last reviewed tree against now over whole
// files hands the reviewer every hunk the trunk brought into a file this build
// also edits, and a finding there holds this build over another row's code. The
// review diffs against a baseline instead: the last reviewed tree with only the
// trunk's import applied, git's own three-way merge, so what is left is this
// build's local fixes and how it resolved each conflict. Where the baseline
// cannot be built the review falls back to the wider scope, never a narrower one.
export type Baseline = { tree: string; fallback: string[]; base: string | null } | { tree: null; reason: string };

/**
 * The clean-merge baseline: <prevTree> (the last reviewed tree) merged with
 * <incoming> (the trunk side of the merge: a merge commit's second parent, or
 * MERGE_HEAD), on the merge base of <incoming> and the reviewed HEAD — or on
 * the reviewed staged merge parent when it is an ancestor of <incoming>, since
 * that import is already in <prevTree>. A text conflict keeps git's markers,
 * so the review shows its resolution; a path git cannot merge as text (binary,
 * modify/delete, rename) is listed in `fallback`, to be diffed from <prevTree>.
 * Never throws: a failure is `{ tree: null, reason }`.
 */
export function mergeBaseline(
  repo: string,
  prevTree: string,
  prevHead: string | undefined | null,
  prevMergeHead: string | undefined | null,
  incoming: string,
): Baseline {
  try {
    if (!prevHead) return { tree: null, reason: "the last review recorded no HEAD (an older receipt)" };
    const commit = (x: string): string | null => gitLine(repo, ["rev-parse", "--verify", "-q", `${x}^{commit}`]);
    const inc = commit(incoming);
    const head = commit(prevHead);
    if (!inc) return { tree: null, reason: `the incoming trunk commit ${incoming} cannot be read` };
    if (!head) return { tree: null, reason: `the reviewed HEAD ${prevHead} cannot be read` };
    if (gitLine(repo, ["rev-parse", "--verify", "-q", `${prevTree}^{tree}`]) === null)
      return { tree: null, reason: `the reviewed tree ${prevTree} cannot be read` };
    const staged = prevMergeHead ? commit(prevMergeHead) : null;
    if (staged === inc) return { tree: prevTree, fallback: [], base: null };
    const isAnc = (a: string, b: string): boolean => gitLine(repo, ["merge-base", "--is-ancestor", a, b]) !== null;
    // The local merge commit holds this build's resolutions and fixes: merged
    // onto the reviewed tree it would hide them. Only the trunk side is applied,
    // told by being on origin's trunk, not by ancestry: a reviewed HEAD that is
    // itself on the trunk (an uncommitted change reviewed at the trunk's tip)
    // has trunk commits descending from it.
    const trunk = TRUNK_REFS.find((ref) => gitLine(repo, ["rev-parse", "--verify", "-q", ref]) !== null);
    if (!trunk || !isAnc(inc, trunk))
      return { tree: null, reason: `${incoming} is not on origin's trunk: it is not the trunk's side` };
    const base = staged && isAnc(staged, inc) ? staged : gitLine(repo, ["merge-base", head, inc]);
    if (!base) return { tree: null, reason: `no merge base between the reviewed HEAD and ${incoming}` };
    if (base === inc) return { tree: prevTree, fallback: [], base };
    const r = spawnSync(
      "git",
      [
        "-C",
        repo,
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        "-z",
        `--merge-base=${base}`,
        prevTree,
        inc,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 },
    );
    if (r.status !== 0 && r.status !== 1)
      return { tree: null, reason: `git merge-tree failed: ${(r.stderr ?? "").trim() || r.status}` };
    const [tree = "", ...conflicted] = (r.stdout ?? "").split("\0").filter((p) => p !== "");
    if (!/^[a-f0-9]{40,64}$/.test(tree)) return { tree: null, reason: "git merge-tree wrote no tree" };
    const fallback: string[] = [];
    for (const p of [...new Set(conflicted)].sort()) {
      const blob = spawnSync("git", ["-C", repo, "cat-file", "-p", `${tree}:${p}`], { maxBuffer: 1 << 28 });
      const marked = blob.status === 0 && /^<{7} /m.test(blob.stdout.toString("latin1"));
      if (!marked) fallback.push(p);
    }
    return { tree, fallback, base };
  } catch (e) {
    return { tree: null, reason: (e as Error).message };
  }
}

/**
 * The trunk commits a merge since <prevHead> brought in, as the commits their
 * merges named: each second parent of a merge on HEAD's first-parent chain
 * since <prevHead> that is on origin's trunk, newest first, then MERGE_HEAD
 * when a trunk merge is staged. Empty when nothing was merged.
 */
export function incomingParents(repo: string, prevHead: string): string[] {
  const trunk = TRUNK_REFS.find((ref) => gitLine(repo, ["rev-parse", "--verify", "-q", ref]) !== null);
  if (!trunk) return [];
  const onTrunk = (c: string): boolean => gitLine(repo, ["merge-base", "--is-ancestor", c, trunk]) !== null;
  const out: string[] = [];
  const staged = gitLine(repo, ["rev-parse", "--verify", "-q", "MERGE_HEAD"]);
  if (staged && onTrunk(staged)) out.push(staged);
  const merges = gitLine(repo, ["rev-list", "--first-parent", "--min-parents=2", `${prevHead}..HEAD`]) ?? "";
  for (const m of merges.split("\n").filter(Boolean)) {
    const second = gitLine(repo, ["rev-parse", "--verify", "-q", `${m}^2`]);
    if (second && onTrunk(second) && !out.includes(second)) out.push(second);
  }
  return out;
}

/**
 * What a review reads given a baseline: the paths that differ between the
 * baseline and <tree>, the fallback paths taken from what changed since
 * <since> instead.
 */
export function baselineDelta(
  repo: string,
  since: string,
  baseline: { tree: string; fallback: string[] },
  tree: string,
): string[] {
  const fb = new Set(baseline.fallback);
  const fromBaseline = gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", baseline.tree, tree]);
  const fromSince = gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", since, tree]);
  return [...new Set([...fromBaseline.filter((p) => !fb.has(p)), ...fromSince.filter((p) => fb.has(p))])].sort();
}

/** One baseline handed to code-review.ts (REVIEW_BASELINE_FILE), keyed by repo in the file. */
export interface BaselineEntry {
  prevTree: string;
  prevHead: string;
  prevMergeHead: string | null;
  incoming: string;
  tree: string;
  fallback: string[];
}

/** A `git diff -U0` hunk: old start and count, new start and count. */
type Hunk = [number, number, number, number];
/** The hunks of <file> between two tree-ishes, or null when git cannot read them. */
export function hunksOf(repo: string, from: string, to: string, file: string): Hunk[] | null {
  const r = spawnSync(
    "git",
    ["-C", repo, "diff", "-U0", "--no-renames", "--no-color", from, to, "--", `:(literal)${file}`],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1 << 28,
    },
  );
  if (r.status !== 0) return null;
  const out: Hunk[] = [];
  for (const m of (r.stdout ?? "").matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm))
    out.push([
      Number(m[1]),
      m[2] === undefined ? 1 : Number(m[2]),
      Number(m[3]),
      m[4] === undefined ? 1 : Number(m[4]),
    ]);
  return out;
}
/**
 * A line of the NEW side of <hunks> mapped to the old side through unchanged
 * lines, or null when the line is one the diff added. `reverse` maps an old
 * line to the new side the same way.
 */
export function mapLine(n: number, hunks: Hunk[], reverse = false): number | null {
  let delta = 0;
  for (const [a, b, c, d] of hunks) {
    const [start, count, other] = reverse ? [a, b, d] : [c, d, b];
    const first = count > 0 ? start : start + 1;
    if (n < first) break;
    if (count > 0 && n <= start + count - 1) return null;
    delta += other - count;
  }
  return n + delta;
}
/** The new-side line numbers <hunks> added. */
const addedLines = (hunks: Hunk[]): Set<number> =>
  new Set(hunks.flatMap(([, , c, d]) => Array.from({ length: d }, (_, i) => c + i)));

/** What attributing a line to the trunk's import needs. */
export interface TrunkImport {
  repo: string;
  prevTree: string;
  baselineTree: string;
  branchBase: string;
  nowTree: string;
  incoming: string;
  /** Where the import began (mergeBaseline's base): only commits after it are imported. */
  base: string | null;
  fallback: string[];
}
/**
 * Which of <spots> are lines the trunk's import wrote, each with the commit
 * that wrote it (`<short sha> "<subject>"`), by file then line. A
 * line qualifies when it is new since the last reviewed tree, is not new
 * against the baseline (so not a local edit or resolution) nor against the
 * branch base (so not this build's own line), maps through unchanged lines to
 * the baseline and from there to the incoming trunk commit's file, and blame
 * at that commit lands on a commit the merge imported. Anything that does not
 * map, a fallback file, or a blame outside the import is left out, so its
 * finding is kept.
 */
export function trunkImportedLines(
  t: TrunkImport,
  spots: { file: string; line: number }[],
): Map<string, Map<number, string>> {
  const out = new Map<string, Map<number, string>>();
  if (!t.base) return out;
  const fb = new Set(t.fallback);
  const byFile = new Map<string, number[]>();
  for (const s of spots) if (!fb.has(s.file)) byFile.set(s.file, [...(byFile.get(s.file) ?? []), s.line]);
  for (const [file, lines] of byFile) {
    const sincePrev = hunksOf(t.repo, t.prevTree, t.nowTree, file);
    const fromBaseline = hunksOf(t.repo, t.baselineTree, t.nowTree, file);
    const fromBranch = hunksOf(t.repo, t.branchBase, t.nowTree, file);
    const toIncoming = hunksOf(t.repo, t.incoming, t.baselineTree, file);
    if (!sincePrev || !fromBaseline || !fromBranch || !toIncoming) continue;
    const imported = addedLines(sincePrev);
    const local = addedLines(fromBaseline);
    const own = addedLines(fromBranch);
    for (const n of new Set(lines)) {
      if (!imported.has(n) || local.has(n) || own.has(n)) continue;
      const atBaseline = mapLine(n, fromBaseline);
      const atIncoming = atBaseline === null ? null : mapLine(atBaseline, toIncoming);
      if (atIncoming === null) continue;
      const blame = spawnSync(
        "git",
        [
          "-C",
          t.repo,
          "blame",
          "--porcelain",
          "-L",
          `${atIncoming},${atIncoming}`,
          `${t.base}..${t.incoming}`,
          "--",
          file,
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );
      if (blame.status !== 0) continue;
      const lines2 = (blame.stdout ?? "").split("\n");
      const commit = /^([a-f0-9]{40,64}) /.exec(lines2[0] ?? "")?.[1];
      const header = lines2.slice(
        1,
        lines2.findIndex((l) => l.startsWith("\t")),
      );
      if (!commit || header.includes("boundary")) continue;
      const subject = (header.find((l) => l.startsWith("summary ")) ?? "summary ").slice(8);
      let m = out.get(file);
      if (!m) out.set(file, (m = new Map()));
      m.set(n, `${commit.slice(0, 12)} ${JSON.stringify(subject)}`);
    }
  }
  return out;
}

/**
 * Every AGENTS.md at or above a path, repo-relative: the nearest one and each
 * one above it up to the root, all of which apply (root AGENTS.md: "follow it
 * alongside this file").
 */
function applicableInstructions(repo: string, p: string): string[] {
  const found: string[] = [];
  let dir = dirname(p);
  for (;;) {
    const cand = dir === "." ? "AGENTS.md" : `${dir}/AGENTS.md`;
    if (existsSync(join(repo, cand))) found.push(cand);
    if (dir === "." || dir === "") return found;
    dir = dirname(dir);
  }
}

export interface Coverage {
  covered: Record<string, string>;
  block: string | null;
  decl: Declaration | null;
  problems: string[];
  changed: string[];
  /** HEAD when the coverage was read; absent where a caller builds one by hand. */
  head?: string | null;
  /** MERGE_HEAD when the coverage was read, if a merge is staged. */
  mergeHead?: string | null;
  /** Whether the repo is workbench (isWorkbench), which decides its records. */
  workbench?: boolean;
}

/**
 * The content a review of this repo covers now. Throws when git cannot list
 * what changed — a failed read is never an empty change.
 */
export function coverageNow(repo: string, base: string, report: string | null): Coverage {
  const problems: string[] = [];
  let decl: Declaration | null = null;
  let block: string | null = null;
  if (report !== null) {
    if (!existsSync(report)) problems.push(`the report ${report} is missing`);
    else {
      try {
        const parsed = parseDeclaration(readFileSync(report, "utf8"));
        if (parsed === null) problems.push(`the report has no ${OPEN} block`);
        else ({ decl, hash: block } = parsed);
      } catch (e) {
        problems.push((e as Error).message);
      }
    }
  }
  const changed = changedSince(repo, branchBase(repo, decl?.base ?? base));
  const workbench = isWorkbench(repo);
  const members = changed.filter((p) => !isRecord(p, workbench));
  const covered: Record<string, string> = {};
  for (const p of members) covered[p] = digest(join(repo, p));
  if (decl) {
    const declared = new Set<string>();
    const add = (p: string, root = repo, key = p): void => {
      const d = digest(join(root, p));
      if (d === "absent") problems.push(`declared path ${key} does not exist`);
      covered[key] = d;
      if (root === repo) declared.add(p);
    };
    for (const e of decl.entryPoints) add(e.path);
    for (const d of decl.dependencies) {
      if (d.repo) add(d.path, d.repo, `${canonicalRepo(d.repo)}::${d.path}`);
      else add(d.path);
    }
    for (const c of decl.claims) {
      const t = c.negativeTest;
      for (const p of t?.evidence ?? [])
        if (t?.repo) add(p, t.repo, `${canonicalRepo(t.repo)}::${p}`);
        else add(p);
    }
    // The applicable instructions: every AGENTS.md at or above each changed path.
    const need = new Set(members.flatMap((p) => applicableInstructions(repo, p)));
    for (const ins of need)
      if (!declared.has(ins) && !members.includes(ins))
        problems.push(`the declaration omits the applicable instruction ${ins}`);
  }
  if (report !== null) {
    const contract = join(dirname(report), "spec.md");
    if (existsSync(contract)) covered[`contract:${contract}`] = digest(contract);
  }
  return {
    covered: boundByPresence(covered, workbench),
    workbench,
    block,
    decl,
    problems,
    changed,
    head: gitLine(repo, ["rev-parse", "--verify", "HEAD^{commit}"]),
    mergeHead: gitLine(repo, ["rev-parse", "--verify", "-q", "MERGE_HEAD"]),
  };
}
/** Each root's MERGE_HEAD, where a merge is staged there. */
function mergeHeadsOf(roots: string[]): Record<string, string> {
  return Object.fromEntries(
    roots.flatMap((root) => {
      const h = gitLine(root, ["rev-parse", "--verify", "-q", "MERGE_HEAD"]);
      return h ? [[root, h]] : [];
    }),
  );
}

/** The writer vendors of an `<vendors>|<thread>` authors string, normalised. */
export function authorVendors(authors: string): string[] {
  return (authors.split("|")[0] ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .sort();
}
const normaliseAuthors = (vendors: string, thread: string): string =>
  `${authorVendors(vendors).join(",")}|${thread.trim()}`;

function sameContent(r: Receipt, cov: Coverage): boolean {
  if (r.block !== cov.block) return false;
  const keys = new Set([...Object.keys(cov.covered), ...Object.keys(r.covered)]);
  return [...keys].every((k) => cov.covered[k] === r.covered[k] || legacyRecordKey(k, cov));
}

/** Gap tokens that are not covered keys. */
const GAP_WORDS: Record<string, string> = {
  "#declaration": "the coverage declaration",
  "#no-base": "no earlier complete review for this follow-up to build on",
  "#checks": "the deterministic checks failed before this review",
  "#head": "commits after the --head the full review ended at",
  "#pieces": "the rest of the change: this round built on one piece of an incomplete piece set",
};

/**
 * A covered key of this repo that no declared item names. Only a declared
 * item's check clears a re-check, so such a key has nothing a re-check could
 * ask: begin never lists one, and finish judges it by its own diff. Listed, a
 * standalone review, which declares nothing, would stay "not reviewed" on a
 * clean round with no way out.
 */
export function itemless(k: string, itemKeys: Record<string, string> | undefined): boolean {
  return !k.includes("::") && !k.startsWith("contract:") && !k.startsWith("#") && itemKeys?.[k] === undefined;
}

/**
 * The gaps an older receipt holds only because it listed an
 * itemless key as a re-check. Every such key entered the list moved by the
 * trunk alone, and every later round that moved it again showed its diff, so
 * the gap never meant more than "no item was checked" — which no item could.
 */
export function vacuousRecheckGaps(r: Receipt): string[] {
  return (r.gaps ?? []).filter((g) => r.recheck?.includes(g) && itemless(g, r.itemKeys));
}

const MARKDOWN_LINK = /^\[([^\]\s][^\]]*)\]\([^)\s]*\)/;
/** The path-like token leading <text>, or null: the one rule for where a
 *  finding points, used by the REPEAT SPOT detector below. It decides no
 *  finding's closure: a blocker closes when a round that was shown it leaves it
 *  out (finish), never by the file it names. The token is the text up to the first
 *  whitespace, backtick or quote, an opening backtick or quote skipped and,
 *  when it closes on the line, read through to it (`dir/my file.ts:12`): with a
 *  `:<line>` it is whatever precedes the line (`Makefile:12`, `localhost:3000`);
 *  without one it is a path when it holds a `/` or ends in an extension and
 *  holds no colon, so prose (`Note:`) and `node:sqlite` lead with none; a
 *  colon inside a lined path is the path's (`src/x:y.tsx:160`). A markdown link
 *  (`[a.ts:9](/abs/a.ts:9)`) is read by its text.
 *  `loc` is the path with its line; `end` is where the token, with any
 *  closing backtick, quote or link target, ends in <text>. */
export function leadingPath(text: string): { path: string; loc: string; end: number } | null {
  const lead = leadingToken(text);
  if (lead === null) return null;
  const { tok, end } = lead;
  const lined = /^(.+?)(:\d+(?:[-:]\d+)*)$/.exec(tok);
  if (lined && /[A-Za-z._/]/.test(lined[1] ?? "")) return { path: lined[1] as string, loc: tok, end };
  if (!tok.includes(":") && /[A-Za-z0-9]/.test(tok) && (tok.includes("/") || /\.[A-Za-z0-9]+$/.test(tok)))
    return { path: tok, loc: tok, end };
  return null;
}
/** The token leadingPath judges, its quoting, parentheses and link target read as described there. */
function leadingToken(text: string): { tok: string; end: number } | null {
  const link = MARKDOWN_LINK.exec(text);
  if (link) {
    const inner = leadingToken(link[1] ?? "");
    return inner ? { tok: inner.tok, end: link[0].length } : null;
  }
  // A leading parenthesis wraps the location only when its close ends the
  // token, sentence punctuation and outer closing brackets aside (`(a/b.ts:12).`,
  // `(remark, caused by (a/b.ts:12)).`). One that more path
  // follows is the name's own: a route group (`(group)/page.tsx`) or a file
  // named so (`(draft).ts`).
  const group = /^\([^()\s]*\)/.exec(text);
  const named = group !== null && !/^[.,;:!?)]*(?:\s|$)/.test(text.slice(group[0].length));
  const open = named ? 0 : (/^[`'"(]?/.exec(text)?.[0].length ?? 0);
  const t = text.slice(open);
  const shut = open > 0 ? (text[0] === "(" ? ")" : text[0]) : "";
  const close = (n: number): number => open + n + (shut !== "" && t[n] === shut ? 1 : 0);
  // A backticked or quoted location runs to its closing delimiter, a space in
  // the name included; one that does not close on the line is read bare.
  const quoted = shut !== "" && shut !== ")" ? t.indexOf(shut) : -1;
  const raw =
    quoted > 0 && !t.slice(0, quoted).includes("\n") ? t.slice(0, quoted) : (/^[^\s`'",;]+/.exec(t)?.[0] ?? "");
  // Trailing punctuation is not the path's: a sentence's `.` or `:`, and a `)`
  // that closes nothing the token opened (`app/(group)/page.tsx` keeps its own).
  let tok = raw;
  const opens = (x: string): number => x.split("(").length - x.split(")").length;
  while (/[.:]$/.test(tok) || (tok.endsWith(")") && opens(tok) < 0)) tok = tok.slice(0, -1);
  return tok === "" ? null : { tok, end: close(tok.length) };
}

// ── REPEAT SPOT ──
// The spot is the finding's file and line, read by leadingPath: bare,
// backticked or a markdown link (`[f.ts:9](/abs/f.ts:9)`), a path holding a
// colon included. A regex of its own cut such a path at the colon.
export function spotOf(finding: string): { file: string; line: number } | null {
  const t = finding.trim();
  const tag = /^\[(?:must-fix|should-fix)\]\s+/.exec(t);
  const lead = tag ? leadingPath(t.slice(tag[0].length)) : null;
  const line = lead ? /^:(\d+)/.exec(lead.loc.slice(lead.path.length)) : null;
  return lead && line ? { file: lead.path, line: Number(line[1]) } : null;
}

// ── How a review's findings are sorted ──
// A must-fix or should-fix is a bug in this build and holds it until a round
// judges it fixed or disproved. An `[idea]` is an improvement the spec did not
// ask for: it never holds the build and is kept in the report. A
// fix round that blocked only on `NOT FIXED:` or a cited `BROKE:` stayed open
// to invented inputs (three NOT FIXED, each a different made-up layout; four
// BROKE, all citing one broad spec line), while new real bugs were filed for
// later. Anything that may touch sending, money or deleting always holds the
// build, so an idea that reads that way is held as a should-fix the
// builder disproves if it is wrong. The words are a backstop for the prompt's
// own rule, not the rule.
export const HELD_TOPIC =
  /\b(?:send|sends|sent|sending|resend|e-?mails?|e-?mailed|sms|texts? messages?|money|payments?|pay|paid|charges?|charged|refunds?|invoices?|payouts?|delete[sd]?|deleting|deletion|purge[sd]?|wipe[sd]?|erase[sd]?)\b/i;
// A finding in a file outside this build's change is another session's code,
// unless it says how this change causes it: `caused by <changed path>`. Such a
// break, in an untouched caller included, is this build's bug (a
// retry change can double-send through a caller nobody edited).
// The path after "caused by" is read by the same rules as a finding's own
// location (leadingPath): a companion key's `::`, a route group's parentheses
// and a quoted name with a space all stay one path.
/** The changed paths a finding says caused it (`caused by <path>`), `./` dropped. */
function causesOf(t: string): string[] {
  const out: string[] = [];
  for (const m of t.matchAll(/caused by\s+/gi)) {
    const lead = leadingPath(t.slice((m.index ?? 0) + m[0].length));
    if (lead) out.push(lead.path.replace(/^\.\//, ""));
  }
  return out;
}
/**
 * <path> as <known> spells it. A finding may name a declared companion file by
 * its absolute path (`/root/src/x.ts`) where the change holds its key
 * (`/root::src/x.ts`); read that way it is the same file. Any
 * other path is returned as it is.
 */
export function asKeyIn(path: string, known: Set<string>): string {
  if (known.has(path) || !isAbsolute(path)) return path;
  for (const k of known) {
    const at = k.indexOf("::");
    if (at > 0 && path === join(k.slice(0, at), k.slice(at + 2))) return k;
  }
  return path;
}
// A must-fix or should-fix at a line the trunk's import wrote is another
// row's landed code, and is noted naming the commit that wrote it, unless it
// says how this change causes it. <trunkLines> is
// trunkImportedLines' answer, keyed as <change> keys files; a line it does not
// hold — this build's own, one nobody recently changed, one that did not map —
// is sorted as before.
/** The trunk commit <t> sits on, when it is a blocker at a trunk-imported line no change of this build causes. */
export function trunkWriter(
  t: string,
  file: string | undefined,
  line: number | undefined,
  change: Set<string> | null,
  trunkLines: Map<string, Map<number, string>> | undefined,
): string | undefined {
  if (!trunkLines || file === undefined || line === undefined || !/^\[(?:must-fix|should-fix)\]/.test(t)) return;
  const by = trunkLines.get(file)?.get(line);
  // A line kept open for want of the build's whole change is no one's yet (resolveFinding).
  if (by === undefined || KEPT_OPEN.test(t)) return;
  const causes = causesOf(t);
  if (causes.length > 0 && (change === null || causes.some((c) => change.has(asKeyIn(c, change))))) return;
  return by;
}
/** A noted trunk finding as the build reads it: the line, then the commit that wrote its spot. */
export const trunkNoted = (t: string, by: string): string => `${t} — written by ${by} on the trunk`;
export function sortFindings(
  lines: string[],
  change: Set<string> | null,
  open: string[],
  trunkLines?: Map<string, Map<number, string>>,
): { kept: string[]; ideas: string[]; noted: string[] } {
  const openFiles = new Set(open.flatMap((f) => spotOf(f)?.file ?? []));
  const kept: string[] = [];
  const ideas: string[] = [];
  const noted: string[] = [];
  for (const raw of lines) {
    const t = raw.trim();
    if (t === "") continue;
    if (/^\[idea\]/.test(t)) {
      if (HELD_TOPIC.test(t))
        kept.push(
          `[should-fix] ${t.replace(/^\[idea\]\s*/, "")} (held: it may touch sending, money or deleting; disprove it if not)`,
        );
      else ideas.push(t);
      continue;
    }
    const spot = spotOf(t);
    const file = spot && change !== null ? asKeyIn(spot.file, change) : spot?.file;
    const by = trunkWriter(t, file?.replace(/^\.\//, ""), spot?.line, change, trunkLines);
    if (by !== undefined) {
      noted.push(trunkNoted(t, by));
      continue;
    }
    if (
      change !== null &&
      file !== undefined &&
      !change.has(file) &&
      !openFiles.has(spot?.file ?? "") &&
      !KEPT_OPEN.test(t)
    ) {
      if (!causesOf(t).some((c) => change.has(asKeyIn(c, change)))) {
        noted.push(t);
        continue;
      }
    }
    kept.push(t);
  }
  return { kept, ideas, noted };
}
// ── A finding is read as the changed file it names ──
// Counted as the build's own only when the reviewer typed a changed path letter
// for letter, a finding that cites `evidence/line-lengths.ts` for a file deep
// under projects/, or a file in the build's other repo, would be noted as
// another session's while the receipt said approved. So
// each cited path is resolved once, before anything reads it, and the line is
// rewritten with the full path: sorting, verdicts, the record filter, closing
// rounds and `prove` all match exactly, as before.
/** One of the build's other worktrees, with what it has changed since it left its trunk. */
export interface OtherRepo {
  root: string;
  /** What a reviewer may call it: its last two folder names and its shared checkout's. */
  names: string[];
  files: string[];
}
export interface OtherRepos {
  /** This worktree's own names. */
  names: string[];
  repos: OtherRepo[];
  /** What could not be read, each with why: while any stands, an unmatched finding is kept open. */
  unread: string[];
}
export interface ResolveContext extends OtherRepos {
  /** This review's change (changeFiles), or null when unknown: then nothing is resolved or sorted. */
  change: Set<string> | null;
  /** This worktree's root. */
  repo: string;
  /** Whether this worktree has a file at a repo-relative path. */
  exists: (path: string) => boolean;
}
const FITS_SEVERAL = " — the path fits several changed files: ";
const KEPT_OPEN = / — kept open: .+ could not be read/;
/** A `<root>::<path>` key's two parts, or null for a path of the reviewed repo. */
function splitKey(key: string): { root: string; path: string } | null {
  const at = key.indexOf("::");
  return at > 0 && isAbsolute(key) ? { root: key.slice(0, at), path: key.slice(at + 2) } : null;
}
/** Every changed file of the build as findings name them: this review's change and the other worktrees'. */
export function buildChange(change: Set<string>, others: OtherRepo[]): Set<string> {
  return new Set([...change, ...others.flatMap((o) => o.files.map((f) => `${o.root}::${f}`))]);
}
const worktreeNames = (wt: string, shared = ""): string[] => [
  ...new Set([basename(dirname(wt)), basename(wt), basename(shared)].filter((n) => n !== "")),
];
/** The changed files <cited> names: none, the one, or every one a shortened path fits. */
function filesNamed(cited: string, ctx: ResolveContext & { change: Set<string> }): string[] {
  const path = cited.replace(/^(?:\.\/)+/, "");
  const known = buildChange(ctx.change, ctx.repos);
  if (known.has(path)) return [path];
  const named = new Map<string, Set<string>>([[ctx.repo, new Set(ctx.names)]]);
  const files: { root: string; path: string; key: string }[] = [];
  for (const key of known) {
    const other = splitKey(key);
    files.push({ root: other?.root ?? ctx.repo, path: other?.path ?? key, key });
    if (other && !named.has(other.root)) named.set(other.root, new Set(worktreeNames(other.root)));
  }
  for (const o of ctx.repos) named.set(o.root, new Set([...(named.get(o.root) ?? []), ...o.names]));
  if (isAbsolute(path)) return files.filter((f) => path === join(f.root, f.path)).map((f) => f.key);
  // `<repo name>/<path>`, when no file here has that path. A name may be cut
  // at a `.` or `-`: `mcp-tickets` for `mcp-tickets.example.tech`.
  const lead = ctx.exists(path) ? null : /^([^/]+?)(?:::|\/)(.+)$/.exec(path);
  if (lead) {
    const [, label, rest] = lead as unknown as [string, string, string];
    const isIt = (n: string): boolean => n === label || n.startsWith(`${label}.`) || n.startsWith(`${label}-`);
    const hits = files.filter((f) => f.path === rest && [...(named.get(f.root) ?? [])].some(isIt));
    if (hits.length > 0) return hits.map((f) => f.key);
  }
  return files.filter((f) => f.path === path || f.path.endsWith(`/${path}`)).map((f) => f.key);
}
/**
 * A cause leadingPath cannot tell from prose: a repo and a path with no line
 * (`b::src/x.ts`) or an extensionless name (`Makefile`). It is one only when it
 * names a changed file, which the caller checks.
 */
function bareCause(text: string): ReturnType<typeof leadingPath> {
  const lead = leadingToken(text);
  return lead && { path: lead.tok, loc: lead.tok, end: lead.end };
}
/** The line a citation of <key> carries: <line>, or 1 when leadingPath could not read <key> without one. */
const lineFor = (key: string, line: string): string =>
  line === "" && (key.includes(":") || leadingPath(key)?.path !== key) ? ":1" : line;
/** <key> at <line> as leadingPath reads it back, quoted when the bare form would be cut short. */
function citation(key: string, line: string, rest = ""): string {
  const loc = `${key}${lineFor(key, line)}`;
  const forms = [loc, ...["`", '"', "'"].map((q) => `${q}${loc}${q}`)];
  return `${forms.find((f) => leadingPath(`${f}${rest}`)?.path === key) ?? loc}${rest}`;
}
/** <text> with the path leading it replaced by <key>, its line and what follows kept; a markdown link becomes its text. */
function withPath(text: string, lead: NonNullable<ReturnType<typeof leadingPath>>, key: string): string {
  const line = lead.loc.slice(lead.path.length);
  if (key === lead.path && lineFor(key, line) === line) return text;
  const at = text.startsWith(lead.loc) ? 0 : 1;
  const kept = `${text.slice(0, at)}${key}${lineFor(key, line)}${text.slice(at + lead.loc.length)}`;
  if (text.slice(at).startsWith(lead.loc) && !MARKDOWN_LINK.test(text) && leadingPath(kept)?.path === key) return kept;
  return citation(key, line, text.slice(lead.end));
}
/**
 * A must-fix or should-fix line with each path it cites — where it is, and
 * every `caused by` — replaced by the full path of the changed file it names
 * (`<worktree>::<path>` in another worktree of the build). A path that fits
 * several is kept as written, and each candidate is added as a cause, so the
 * line holds the build and every reader accepts any of them. One that fits none
 * is left for sortFindings, unless part of the build's change could not be read.
 */
export function resolveFinding(line: string, ctx: ResolveContext): string {
  const { change } = ctx;
  if (change === null) return line;
  const t = line.trim();
  const tag = /^\[(must-fix|should-fix|idea)\]\s+/.exec(t);
  // A held idea becomes a should-fix (sortFindings), so its path is resolved too.
  if (!tag || (tag[1] === "idea" && !HELD_TOPIC.test(t))) return line;
  let body = t.slice(tag[0].length);
  const spot = leadingPath(body);
  const at = spot ? /^:(\d+)/.exec(spot.loc.slice(spot.path.length)) : null;
  if (!spot || !at) return line;
  const several: string[] = [];
  // Whether some cited path fits a changed file, and whether each cause does.
  let matched = false;
  let caused = true;
  const resolved = (text: string, lead: typeof spot): string => {
    const keys = filesNamed(lead.path, { ...ctx, change });
    if (keys.length > 0) matched = true;
    else if (lead !== spot) caused = false;
    if (keys.length === 1) return withPath(text, lead, keys[0] as string);
    several.push(...keys);
    return text;
  };
  // Last first, so an earlier cause's place in the text still holds.
  for (const m of [...body.matchAll(/caused by\s+/gi)].reverse()) {
    const start = m.index + m[0].length;
    const said = body.slice(start);
    const lead = leadingPath(said) ?? bareCause(said);
    if (lead) body = body.slice(0, start) + resolved(said, lead);
  }
  let out = `${tag[0]}${resolved(body, spot)}`;
  const causes = new Set(causesOf(out));
  const add = [...new Set(several)].filter((k) => !causes.has(k)).sort();
  if (add.length > 0 && !out.includes(FITS_SEVERAL))
    out = `${out}${FITS_SEVERAL}${add.map((k) => `caused by ${citation(k, `:${at[1]}`)}`).join(", ")}`;
  // One that fits none, or names a cause that does, may be in the part of the
  // build's change that could not be read: the line stays open and says so.
  if ((matched && caused) || ctx.unread.length === 0 || tag[1] === "idea" || KEPT_OPEN.test(out)) return out;
  return `${out} — kept open: ${ctx.unread.join("; ").replace(/\s+/g, " ")}`;
}
/**
 * The files outside this receipt's own content a finding names: `<root>::<path>`
 * keys <covered> does not hold (a declared companion's covered file keeps its
 * own rules). They are in the build's other worktrees, so nothing this repo's
 * bytes say settles such a finding: only a verdict or a proof does.
 */
function otherRepoKeys(finding: string, covered: Record<string, string>): string[] {
  return [...findingFiles([finding])].filter((k) => splitKey(k) !== null && !Object.hasOwn(covered, k));
}
/**
 * The must-fix and should-fix lines <r> holds open about the build's other
 * worktrees: each that names a file in one, and each kept open because one could
 * not be read, whose file may be there.
 */
const otherRepoFindings = (r: Receipt | undefined): string[] =>
  (r?.blocking ?? []).filter((b) => KEPT_OPEN.test(b) || otherRepoKeys(b, r?.covered ?? {}).length > 0);
/**
 * The files the builder changed in the build's other worktrees since the review
 * <r> read them: this round's repairs there, whichever finding they are for. A
 * file put back to the trunk's bytes is one; a file only a trunk merge brought
 * in is not. Every changed file of a worktree new to the build since then. One
 * whose repairs cannot be read is named in `unread`: a file put back there
 * would be missing from its change.
 */
function movedElsewhere(
  r: Receipt | undefined,
  others: OtherRepo[],
): { moved: Map<string, string[]>; unread: string[] } {
  const unread: string[] = [];
  const moved = new Map(
    others.map(({ root, files }): [string, string[]] => {
      const was = r?.otherTrees?.[root];
      if (!was && !r?.otherUnread?.includes(root)) return [root, files];
      const failed = (why: string): [string, string[]] => {
        unread.push(`what changed in ${root} since the last review could not be read (${why})`);
        return [root, files];
      };
      if (!was) return failed("that review could not snapshot it");
      const now = snapshotOf(root);
      if (now === null) return failed("it could not be snapshotted");
      try {
        const heads = [was.head, was.mergeHead].filter((h): h is string => h !== undefined);
        const trunk = TRUNK_REFS.find((ref) => gitLine(root, ["rev-parse", "--verify", "-q", ref]) !== null);
        const fork = trunk && heads.length > 0 ? gitLine(root, ["merge-base", trunk, ...heads]) : null;
        const own = new Set([
          ...files,
          ...(fork ? gitZ(root, ["diff", "-z", "--no-renames", "--name-only", fork, was.tree]) : []),
        ]);
        const all = gitZ(root, ["diff", "-z", "--no-renames", "--name-only", was.tree, now]);
        return [root, fork ? all.filter((f) => own.has(f)) : all];
      } catch (e) {
        return failed((e as Error).message);
      }
    }),
  );
  return { moved, unread };
}
/** How many closing rounds may follow the final review. */
export const CLOSING_ROUNDS = 3;
/** The fix loop's round ceiling; code-review.ts holds its history. */
export const MAX_ROUNDS = 3;
/** The ceiling in force: CODE_REVIEW_MAX_ROUNDS may only lower it (2..MAX_ROUNDS-1), so a
 *  test suite can walk a short loop; a value that would raise it, or is not a whole
 *  number, is ignored, so no caller can buy rounds with it. */
export function roundCeiling(): number {
  const lowered = Number(process.env.CODE_REVIEW_MAX_ROUNDS);
  return Number.isInteger(lowered) && lowered >= 2 && lowered < MAX_ROUNDS ? lowered : MAX_ROUNDS;
}
// ── One stop rule for every review loop ──
// A merge loop ends the way a build loop does: its rounds, the one final
// review, then proof or up to CLOSING_ROUNDS closing rounds. code-review.ts's
// refusals and prove's refusal name the step from here, so the two scripts
// cannot disagree: a merge loop told "the closing rounds are spent" when none
// had run would need the user to approve a review past the ceiling for a fix
// whose test was ready.
/** The step that comes next in a review loop at <spent>, as one clause. */
export function nextLoopStep(spent: Spend | { unknown: string }, bucket: Bucket, ceiling: number): string {
  if ("unknown" in spent) return `${spent.unknown} — restore the counter; never reset it`;
  if (!spent.final) {
    // Round 1 of a build is its full review; an integration's first round is a fix round.
    const round = spent.rounds + (bucket === "merge" ? 1 : 2);
    return round <= ceiling
      ? `the next step is review round ${round} of at most ${ceiling}: --since <tree>`
      : "the next step is the one final review of the last repairs: --since <tree> --final, once per loop";
  }
  const closing = spent.closing ?? 0;
  if (closing < CLOSING_ROUNDS)
    return `the next step is closing round ${closing + 1} of at most ${CLOSING_ROUNDS}: --since <tree> with the review receipt (validate.ts --phase review)`;
  return (
    `the final review and all ${CLOSING_ROUNDS} closing rounds have run, so the closing rounds are spent; ` +
    "the next step is to prove the last fix: audit-dedupe.ts prove --repo <repo> --test <finding id>=<command> " +
    "for each open finding. A finding no test can prove holds the change: tell the user exactly what still fails"
  );
}
// ── The close's checks before the last review ──
// A build's own checks run its app's tests; the close's verify runs every suite
// of every folder the thread changed and fails a test that leaves files in its
// temp folder. Met first at the close, after all three closing rounds are spent,
// such a failure's fix can be reviewed only with the user's approval past the
// ceiling. So a review or proof
// that no review follows — the last closing round, a round they approved past
// the ceiling, a proof once the closing rounds are spent — runs only on
// content `verify.ts --before-review` passed (code-review.ts and prove ask
// here), and a failure it finds is fixed before that last look. Like the round
// counter it fails open when verify cannot name the thread (its exit 2): a
// review outside a thread has no close to answer to.
const VERIFY = fileURLToPath(new URL("../../close/scripts/verify.ts", import.meta.url));
const THREAD_TS = fileURLToPath(new URL("../../close/scripts/thread.ts", import.meta.url));
const ledgerFile = (id: string): string =>
  join(process.env.HOME || homedir(), ".cache/workbench/threads", id, "worktrees");
/** The worktrees a thread's ledger lists (write-root.sh); none when it has no ledger. Throws when one is there and cannot be read. */
function ledgerRows(id: string): { wt: string; shared: string }[] {
  if (id === "") return [];
  let text: string;
  try {
    text = readFileSync(ledgerFile(id), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return text.split("\n").flatMap((l) => {
    const [wt = "", shared = ""] = l.split("\t");
    return wt === "" ? [] : [{ wt, shared }];
  });
}
// Whose checks count: the thread that closes the change, by its id as the
// ledger keeps it (write-root.sh does not sanitize it). That is the audit
// owner — a helper reviewing another thread's build passes the build's id as
// CODE_REVIEW_LOOP_ID, and only the build closes — except a row handed to a
// fresh thread: the successor runs the command, holds the moved ledger rows
// and closes, and a handoff note in one of its worktrees (the T3 one; a
// product worktree holds none) names the owner as the row's audit owner and
// the successor as the row's owner, for the successor and a helper alike. With
// no owner set, the thread running the command.
function closingThread(cwd: string, me: string): string | null {
  const owner = process.env.CODE_REVIEW_LOOP_ID?.trim() ?? "";
  if (owner === "") return null;
  const ledgerOf = (id: string): string[] => {
    try {
      return ledgerRows(id).map((r) => r.wt);
    } catch {
      return [];
    }
  };
  // The note in the reviewed worktree, or in a worktree of the thread running
  // the command (the successor's T3 worktree, when it reviews a product one).
  for (const wt of [cwd, ...ledgerOf(me)]) {
    const r = readNote(wt);
    if ("note" in r && r.note && r.note.auditOwner === owner) return r.note.owner;
  }
  return owner;
}
/** The ledger rows of the build <repo> belongs to. Throws when they cannot be read. */
function buildRows(repo: string): { wt: string; shared: string }[] {
  let me = process.env.WORKBENCH_THREAD_ID?.trim() || process.env.T3CODE_THREAD_ID?.trim() || "";
  if (me === "") {
    const here = currentThread();
    me = "id" in here ? here.id : "";
  }
  const thread = closingThread(repo, me) ?? me;
  try {
    return ledgerRows(thread).map((r) => ({ ...r, wt: canonicalRepo(r.wt) }));
  } catch (e) {
    throw new Error(`the worktree ledger ${ledgerFile(thread)} could not be read (${(e as Error).message})`);
  }
}
/**
 * The build's other repos: the other worktrees in its thread's ledger, each
 * with its change. A worktree that is gone is not one of them; one whose change
 * cannot be read is named in `unread`, as a ledger that cannot be read is.
 */
export function otherRepos(repo: string): OtherRepos {
  let rows: { wt: string; shared: string }[];
  try {
    rows = buildRows(repo);
  } catch (e) {
    return { names: worktreeNames(repo), repos: [], unread: [(e as Error).message] };
  }
  const repos = new Map<string, OtherRepo>();
  const unread: string[] = [];
  for (const { wt, shared } of rows) {
    if (wt === repo || repos.has(wt) || confirmedGone(wt)) continue;
    try {
      repos.set(wt, { root: wt, names: worktreeNames(wt, shared), files: changeToLand(wt, "") });
    } catch (e) {
      unread.push(`the change in ${wt} could not be read (${(e as Error).message})`);
    }
  }
  return {
    names: worktreeNames(repo, rows.find((r) => r.wt === repo)?.shared),
    repos: [...repos.values()],
    unread,
  };
}
/** The step that clears a held last review, as one clause. */
export function closeChecksStep(thread: string | null): string {
  const id = thread === null ? "" : `WORKBENCH_THREAD_ID=${thread} `;
  return `run \`${id}node --experimental-strip-types .agents/skills/close/scripts/verify.ts --before-review\` from the thread's worktree and fix what it fails, each with a test seen failing first`;
}
/** Whether the close's checks passed on the content as it is now: `verify.ts --stamped --before-review`. */
export function closeChecks(
  cwd: string,
): { ok: true } | { ok: false; lines: string[]; thread: string | null } | { unknown: string } {
  // Outside any thread there is no close to answer to: the same lookup the
  // close makes (thread.ts --id) finds none, and the check fails open.
  const inThread = spawnSync(process.execPath, ["--experimental-strip-types", THREAD_TS, "--id"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (inThread.status !== 0)
    return {
      unknown: (inThread.stderr ?? "").trim().split("\n").pop() || `thread.ts exited ${inThread.status}`,
    };
  const thread = closingThread(cwd, (inThread.stdout ?? "").trim());
  const r = spawnSync(process.execPath, ["--experimental-strip-types", VERIFY, "--stamped", "--before-review"], {
    cwd,
    encoding: "utf8",
    env: thread === null ? process.env : { ...process.env, WORKBENCH_THREAD_ID: thread },
  });
  const lines = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim() !== "");
  if (r.status === 0) return { ok: true };
  if (r.status === 2) return { unknown: lines.at(-1) ?? "verify exited 2" };
  return { ok: false, lines: r.error ? [...lines, `verify could not run: ${r.error.message}`] : lines, thread };
}
// ── Closing rounds ──
// After the final review a round only rechecks the bugs already found. A new
// bug holds the build only when it is a REGRESSION: behavior these repairs
// broke, at a file this round changed or in an untouched caller whose
// `caused by <path>` names one (the reviewer is told to report
// a break in a caller there, and a location-only check would file such a break
// as LATE, so the last closing round would land it unrepaired). Any other new bug is LATE: the builder
// fixes it with a test seen failing first, and no review reopens it. Reviewers
// return about one new must-fix a round however deep the loop runs (measured
// over a few hundred audits), so a loop that holds on every new one never ends.
// The marker must open the finding's text, right after its location, so a
// finding that quotes the word elsewhere is not one.
function regressionAt(line: string): string | null {
  const t = line.trim();
  const tag = /^\[(?:must-fix|should-fix)\]\s+/.exec(t);
  if (!tag) return null;
  const lead = leadingPath(t.slice(tag[0].length));
  if (!lead) return null;
  const rest = t.slice(tag[0].length + lead.end);
  return /^\s*:?\s*REGRESSION:/.test(rest) ? lead.path.replace(/^\.\//, "") : null;
}
export function closingFindings(
  kept: string[],
  roundFiles: Set<string>,
  open: string[],
): { held: string[]; late: string[] } {
  const openKeys = new Set(open.map(findingKey));
  const held: string[] = [];
  const late: string[] = [];
  for (const t of kept) {
    const at = regressionAt(t);
    // A re-raised open finding is judged by the receipt, as in any round; a
    // cosmetic suggestion never holds anything, so it is no late bug either.
    if (openKeys.has(findingKey(t)) || !/^\[(?:must-fix|should-fix)\]/.test(t.trim())) held.push(t);
    else if (
      at !== null &&
      // Where one kept open is could not be read, so it may be a repair's file.
      (KEPT_OPEN.test(t) ||
        roundFiles.has(asKeyIn(at, roundFiles)) ||
        causesOf(t).some((c) => roundFiles.has(asKeyIn(c, roundFiles))))
    )
      held.push(t);
    else late.push(t);
  }
  return { held, late };
}
/** A finding's stable id across rounds: F and six hex digits of its normalised line. */
export function findingId(line: string): string {
  return `F${sha256(findingKey(line)).slice(0, 6)}`;
}
/** The verdicts a follow-up gives the open findings it was shown. */
export const VERDICTS = ["fixed", "disproved", "open"] as const;
export type Verdict = { id: string; verdict: (typeof VERDICTS)[number]; evidence: string };

/** The files the must-fix and should-fix findings among <findings> point at, and the changed files they say caused them. */
export function findingFiles(findings: string[]): Set<string> {
  return new Set(
    findings.flatMap((f) => {
      const spot = spotOf(f);
      return spot ? [spot.file, ...causesOf(f)] : [];
    }),
  );
}

/** The form two finding lines are compared in: runs of whitespace collapsed, ends trimmed. */
export function findingKey(line: string): string {
  return line.replace(/\s+/g, " ").trim();
}

function receiptItemKeys(receipt: Receipt, id: string): string[] {
  return (
    receipt.itemPaths?.[id] ??
    Object.entries(receipt.itemKeys ?? {})
      .filter(([, itemId]) => itemId === id)
      .map(([key]) => key)
  );
}

/** Checks a follow-up can omit from the prompt and retain in its receipt. */
function unchangedChecks(current: Receipt, previous: Receipt | undefined): ItemResult[] {
  if (
    current.mode === "range" ||
    previous?.status !== "complete" ||
    previous.slice ||
    current.base !== previous.base ||
    current.scope !== previous.scope
  )
    return [];
  const previousReviewers = previous.reviewers ?? (previous.reviewer ? [previous.reviewer] : []);
  const writers = new Set([...authorVendors(previous.authors), ...authorVendors(current.authors)]);
  const sameBlock = current.block === previous.block;
  const retained: ItemResult[] = [];
  for (const item of previous.items ?? []) {
    // A file can stay unchanged while the code it calls or constrains moves.
    if (item.status !== "checked") continue;
    const hash = current.evidenceClaims?.[item.id];
    const priorHash = previous.evidenceClaims?.[item.id];
    const hasClaim = typeof hash === "string" || current.evidenceItems?.includes(item.id);
    // A legacy receipt can prove the claim only through the whole block.
    if (!hasClaim || (!sameBlock && (typeof hash !== "string" || hash !== priorHash))) continue;
    // Older carry-forward entries name a date but omit the original reviewer.
    const checkedBy = item.checkedBy ?? (item.carriedFrom ? undefined : previousReviewers);
    if (checkedBy === undefined && current.authors !== previous.authors) continue;
    const reviewers = checkedBy ?? previousReviewers;
    if (reviewers.length === 0 || reviewers.some((v) => writers.has(v.split("/")[0] ?? "") && !overrideReviewer(v)))
      continue;
    const keys = receiptItemKeys(current, item.id);
    const priorKeys = new Set(receiptItemKeys(previous, item.id));
    if (
      keys.length > 0 &&
      keys.length === priorKeys.size &&
      keys.every(
        (key) =>
          priorKeys.has(key) && Object.hasOwn(current.covered, key) && current.covered[key] === previous.covered[key],
      )
    ) {
      retained.push({ ...item, carriedFrom: item.carriedFrom ?? previous.finishedAt, checkedBy });
    }
  }
  return retained;
}

/**
 * A reviewer recorded under the user's override (code-review.ts
 * CODE_REVIEW_REVIEWER_OVERRIDE_BY): `<vendor>/<model> (reviewer override:
 * <their words>)`, the words quoted with their name and a date
 * (authorized-by.ts). Only that lets a writer's vendor answer; anything short
 * of it is a writer reviewing itself.
 */
export function overrideReviewer(v: string): boolean {
  const m = /\(reviewer override: (.+)\)$/.exec(v);
  return m !== null && authorizedBy(m[1] as string);
}

/** Why a receipt does not describe this content, or [] when it does. */
export function receiptReasons(r: Receipt | undefined, cov: Coverage, scope: string | null): string[] {
  if (!r) return ["no completed independent review"];
  if (r.status !== "complete") return ["the last review attempt did not complete"];
  const why: string[] = [];
  if (r.slice) why.push("one piece of a larger review, not a review of the whole change");
  const reviewers = r.reviewers ?? (r.reviewer ? [r.reviewer] : []);
  if (reviewers.length === 0) why.push("the review recorded no answering reviewer, so it is not a coverage receipt");
  for (const v of reviewers)
    if (authorVendors(r.authors).includes(v.split("/")[0] ?? "") && !overrideReviewer(v))
      why.push(`the reviewer ${v} is one of the writers`);
  if ((r.blocking ?? []).length > 0) why.push(`${(r.blocking ?? []).length} must-fix/should-fix finding(s) unresolved`);
  for (const g of r.gaps ?? []) why.push(`not reviewed: ${GAP_WORDS[g] ?? g}`);
  const status = new Map((r.items ?? []).map((i) => [i.id, i]));
  for (const id of r.requiredItems) {
    const it = status.get(id);
    if (!it && r.pieces) why.push(`no piece checked ${id} at its current content`);
    else if (!it) why.push(`the reviewer reported nothing for ${id}`);
    else if (it.status !== "checked")
      why.push(`the reviewer did not check ${id}: ${it.evidence.join("; ") || "no reason"}`);
  }
  if (scope !== null && r.scope !== scope) why.push(`reviewed scope '${r.scope}', not '${scope}'`);
  if (r.block !== cov.block) why.push("the report's coverage declaration changed since the review");
  const moved = [...new Set([...Object.keys(cov.covered), ...Object.keys(r.covered)])]
    .filter((k) => cov.covered[k] !== r.covered[k] && !legacyRecordKey(k, cov))
    .sort();
  if (moved.length > 0) why.push(`changed since the review: ${moved.join(", ")}`);
  return why;
}

export interface PieceSet {
  /** Changed non-record paths no piece has read at their current content. */
  unread: string[];
  /** Required declared items no piece has checked at their current content. */
  unchecked: string[];
  /** Every other reason the set does not approve. */
  why: string[];
  /** The set as one full-review receipt, bound to the current content. */
  combined: Receipt;
}

/**
 * The other worktrees as a set of pieces read them: the earliest reading among
 * the pieces that report a finding there, so a fix made between two of them
 * stays inside what `prove` compares; else the last one.
 */
function elsewhereOf(pieces: Receipt[]): Pick<Receipt, "otherTrees" | "otherUnread"> {
  const names = (p: Receipt, root: string): boolean =>
    otherRepoFindings(p).some((b) => otherRepoKeys(b, p.covered).some((k) => splitKey(k)?.root === root));
  const otherTrees: Record<string, OtherTree> = {};
  const otherUnread: string[] = [];
  for (const root of new Set(pieces.flatMap((p) => [...Object.keys(p.otherTrees ?? {}), ...(p.otherUnread ?? [])]))) {
    const from = pieces.find((p) => names(p, root)) ?? pieces.at(-1);
    const entry = from?.otherTrees?.[root];
    if (entry) otherTrees[root] = entry;
    else if (from?.otherUnread?.includes(root)) otherUnread.push(root);
  }
  return { otherTrees, ...(otherUnread.length > 0 ? { otherUnread } : {}) };
}
/**
 * Pieces combined against the content as it is now. A changed path is read
 * when a piece's reviewed diff held it and that piece's digest of it is the
 * current one; a declared item is checked when a piece reported it checked and
 * that piece's digests of every path naming it are the current ones. Any other
 * covered key (the behavior contract, a declared path no checked item vouches
 * for) must not have moved under any piece.
 */
export function pieceSet(pieces: Receipt[], cov: Coverage, scope: string | null): PieceSet {
  const last = pieces[pieces.length - 1] as Receipt;
  const now = cov.covered;
  const unread = cov.changed.filter(
    (p) =>
      !isRecord(p, cov.workbench === true) &&
      !pieces.some((pc) => (pc.read ?? []).includes(p) && pc.covered[p] === now[p]),
  );
  const ids = [...new Set(pieces.flatMap((pc) => (pc.items ?? []).map((i) => i.id)))];
  const items: ItemResult[] = [];
  const vouched = new Set<string>();
  for (const id of ids) {
    const pc = pieces.find(
      (x) =>
        (x.items ?? []).some((i) => i.id === id && i.status === "checked") &&
        receiptItemKeys(x, id).every((k) => x.covered[k] === now[k]),
    );
    const it = pc?.items?.find((i) => i.id === id);
    if (pc && it) {
      items.push(it);
      for (const k of receiptItemKeys(pc, id)) vouched.add(k);
    }
  }
  const changed = new Set(cov.changed);
  const gaps = new Set<string>(pieces.flatMap((pc) => (pc.gaps ?? []).filter((g) => g.startsWith("#"))));
  if (last.head && cov.head && last.head !== cov.head) gaps.add("#head");
  for (const k of Object.keys(now).sort()) {
    if (changed.has(k) || vouched.has(k)) continue;
    if (pieces.some((pc) => pc.covered[k] !== now[k])) gaps.add(k);
  }
  const uniq = (xs: string[]): string[] => [...new Set(xs)];
  const combined: Receipt = {
    status: "complete",
    mode: "range",
    bucket: "build",
    tree: last.tree,
    ...(last.head ? { head: last.head } : {}),
    base: last.base,
    scope: last.scope,
    startedAt: (pieces[0] as Receipt).startedAt,
    finishedAt: new Date().toISOString(),
    block: last.block,
    covered: { ...now },
    ...(last.companionTrees ? { companionTrees: last.companionTrees } : {}),
    ...(last.companionHeads ? { companionHeads: last.companionHeads } : {}),
    ...(last.mergeHead ? { mergeHead: last.mergeHead } : {}),
    ...(last.companionMergeHeads ? { companionMergeHeads: last.companionMergeHeads } : {}),
    ...elsewhereOf(pieces),
    ...(last.epoch ? { epoch: last.epoch } : {}),
    requiredItems: last.requiredItems,
    itemKeys: last.itemKeys,
    ...(last.itemPaths ? { itemPaths: last.itemPaths } : {}),
    ...(last.evidenceClaims ? { evidenceClaims: last.evidenceClaims } : {}),
    authors: last.authors,
    reviewer: pieces.find((pc) => pc.reviewer)?.reviewer,
    reviewers: uniq(pieces.flatMap((pc) => (pc.reviewer ? [pc.reviewer] : []))),
    items,
    blocking: uniq(pieces.flatMap((pc) => pc.blocking ?? [])),
    reportedAt: Object.assign({}, ...pieces.map((pc) => pc.reportedAt ?? {})),
    reportedIn: Object.assign({}, ...pieces.map((pc) => pc.reportedIn ?? {})),
    nits: uniq(pieces.flatMap((pc) => pc.nits ?? [])),
    ideas: uniq(pieces.flatMap((pc) => pc.ideas ?? [])),
    noted: uniq(pieces.flatMap((pc) => pc.noted ?? [])),
    gaps: [...gaps],
    pieces: pieces.length,
    // One piece the fresh-context fallback reviewed makes the whole set NOT independent.
    ...(pieces.some((pc) => pc.independent === false) ? { independent: false } : {}),
  };
  const checked = new Set(items.filter((i) => i.status === "checked").map((i) => i.id));
  const unchecked = last.requiredItems.filter((id) => !checked.has(id));
  const why = receiptReasons({ ...combined, requiredItems: [] }, cov, scope);
  // Every piece answered by a reviewer, or the set is not a review: a piece
  // with none is never kept (finish), and this holds if one ever is.
  pieces.forEach((pc, i) => {
    if (!pc.reviewer) why.push(`piece ${i + 1} recorded no answering reviewer`);
  });
  return { unread, unchecked, why: [...cov.problems, ...why], combined };
}

/** A valid receipt among the latest attempt and the latest complete one, or the reasons neither is. */
/**
 * The changed paths a trunk merge since <r> was resolved to differently from
 * git's own merge of it (mergeBaseline): a resolution no review read, though
 * every covered file may still hold the bytes <r> approved — one resolved back
 * to the build's side drops the trunk's change unseen.
 * Empty when no trunk merge followed <r>, or none can be rebuilt (a receipt
 * from before reviews recorded HEAD), which reads as before.
 */
export function unreviewedResolution(repo: string, r: Receipt): string[] {
  // This repo, then each declared companion the receipt recorded, its paths
  // spelled as covered keys (`<root>::<path>`).
  const sides: { root: string; tree: string; head?: string; staged?: string; key: (p: string) => string }[] = [
    { root: repo, tree: r.tree, head: r.head, staged: r.mergeHead, key: (p) => p },
    ...Object.entries(r.companionTrees ?? {}).map(([root, tree]) => ({
      root,
      tree,
      head: r.companionHeads?.[root],
      staged: r.companionMergeHeads?.[root],
      key: (p: string) => `${root}::${p}`,
    })),
  ];
  return sides.flatMap((side) => {
    if (!side.head || !existsSync(side.root)) return [];
    const delta = resolutionDelta(side.root, side.tree, side.head, side.staged);
    // A companion's source outside the primary declaration is its own
    // receipt's to review: this receipt's review can ask about nothing else.
    return delta
      .filter((p) => !isRecord(p, isWorkbench(side.root)))
      .map(side.key)
      .filter((k) => side.root === repo || Object.hasOwn(r.covered, k));
  });
}
/**
 * What differs in <root> now from git's own merge of the trunk commits a merge
 * since <head> brought in, applied to <tree> (mergeBaseline); [] when no
 * trunk merge followed <head> or none can be rebuilt. Throws when <root> cannot
 * be snapshotted: what it was resolved to is then unknown, never git's own.
 */
function resolutionDelta(root: string, tree: string, head: string, staged: string | undefined): string[] {
  const incoming = incomingParents(root, head)[0];
  if (!incoming) return [];
  const b = mergeBaseline(root, tree, head, staged, incoming);
  if (b.tree === null) return [];
  const now = snapshotOf(root);
  if (now === null)
    throw new Error(`${root} could not be snapshotted, so how a trunk merge since the review was resolved is unknown`);
  return baselineDelta(root, tree, b, now);
}

export function validity(
  rs: RepoState,
  cov: Coverage,
  scope: string | null,
  repo?: string,
): { ok: Receipt } | { why: string[] } {
  const v = validityOf(rs, cov, scope);
  if (!("ok" in v) || repo === undefined) return v;
  let unread: string[];
  try {
    unread = unreviewedResolution(repo, v.ok);
  } catch (e) {
    return { why: [(e as Error).message] };
  }
  return unread.length === 0
    ? v
    : { why: [`a trunk merge since the review was resolved differently from git's own merge: ${unread.join(", ")}`] };
}
function validityOf(rs: RepoState, cov: Coverage, scope: string | null): { ok: Receipt } | { why: string[] } {
  if (cov.problems.length > 0) return { why: cov.problems };
  // A piece set still being reviewed: what the whole set lacks, never only
  // the latest piece's own reasons.
  if ((rs.slices ?? []).length > 0 && rs.receipt?.slice) {
    const set = pieceSet(rs.slices as Receipt[], cov, scope);
    const why = [...set.why, ...set.unchecked.map((id) => `no piece checked ${id} at its current content`)];
    if (rs.receipt.status !== "complete") why.unshift("the last review attempt did not complete");
    why.push(
      set.unread.length > 0
        ? `pieces pending: ${set.unread.length} changed file(s) unread by any piece: ${set.unread.join(", ")}`
        : "every changed file was read by a piece, but the set was never combined — a full review replaces it",
    );
    return { why };
  }
  const a = receiptReasons(rs.receipt, cov, scope);
  if (a.length === 0 && rs.receipt) return { ok: rs.receipt };
  // The earlier complete receipt stands only when the latest one is an attempt
  // that never finished, or judged other content (the bytes were restored).
  // A completed review of these same bytes supersedes it, blockers and all.
  const judgedThis = rs.receipt?.status === "complete" && sameContent(rs.receipt, cov);
  if (rs.last && !judgedThis) {
    const b = receiptReasons(rs.last, cov, scope);
    if (b.length === 0) return { ok: rs.last };
  }
  return { why: a };
}

/**
 * git's own merge of three blobs of <dir>'s repo, or null when they collide or
 * one cannot be read. Through files: `merge-file --object-id` aborts in a
 * linked worktree (git 2.53).
 */
export function mergeBlobs(dir: string, ours: string, base: string, theirs: string): Buffer | null {
  const tmp = mkdtempSync(join(tmpdir(), "audit-merge-"));
  try {
    const files: string[] = [];
    for (const oid of [ours, base, theirs]) {
      const b = spawnSync("git", ["-C", dir, "cat-file", "blob", oid], { maxBuffer: 1 << 30 });
      if (b.status !== 0) return null;
      const f = join(tmp, String(files.length));
      writeFileSync(f, b.stdout);
      files.push(f);
    }
    const m = spawnSync("git", ["-C", dir, "merge-file", "-p", ...files], { maxBuffer: 1 << 30 });
    return m.status === 0 ? m.stdout : null;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * <now> with one change to <path> since <reviewed> put back, a tree for each:
 * its hunks with no context. The whole file is one change when git gives no
 * hunk (a binary file, one added or removed) or a hunk cannot be put back.
 */
export function eachChangeBack(dir: string, reviewed: string, now: string, path: string): string[] {
  const diff = spawnSync(
    "git",
    ["-C", dir, "diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", reviewed, now, "--", `:(literal)${path}`],
    { encoding: "latin1", maxBuffer: 1 << 30 },
  );
  const [head = "", ...hunks] = diff.stdout.split(/^(?=@@ )/m);
  const idx = join(tmpdir(), `audit-change-${process.pid}-${Math.random().toString(16).slice(2)}`);
  const env = { ...process.env, GIT_INDEX_FILE: idx };
  const git = (args: string[], input?: Buffer) =>
    spawnSync("git", ["-C", dir, ...args], { env, input, encoding: "utf8" });
  try {
    const out: string[] = [];
    for (const hunk of hunks) {
      if (git(["read-tree", now]).status !== 0) return [reviewed];
      const back = git(["apply", "--cached", "-R", "--unidiff-zero", "-"], Buffer.from(head + hunk, "latin1"));
      const tree = back.status === 0 ? git(["write-tree"]) : null;
      if (tree === null || tree.status !== 0) return [reviewed];
      out.push(tree.stdout.trim());
    }
    return out.length > 0 ? out : [reviewed];
  } finally {
    rmSync(idx, { force: true });
  }
}

/** The working tree as a git tree, HEAD and index untouched (code-review.ts --snapshot reads it the same way). */
export function snapshotOf(repo: string): string | null {
  const idx = join(tmpdir(), `audit-snapshot-${process.pid}-${Math.random().toString(16).slice(2)}`);
  try {
    const env = { ...process.env, GIT_INDEX_FILE: idx };
    const run = (args: string[]) => spawnSync("git", ["-C", repo, ...args], { env, encoding: "utf8" });
    if (run(["read-tree", "HEAD"]).status !== 0 && run(["read-tree", "--empty"]).status !== 0) return null;
    if (!stageAll(repo, { index: idx })) return null;
    const w = run(["write-tree"]);
    return w.status === 0 ? w.stdout.trim() : null;
  } finally {
    rmSync(idx, { force: true });
  }
}

/** Each of <roots>, worktrees of the build beside the reviewed one, as it is now; the ones that cannot be read apart. */
function readOthers(roots: string[]): Pick<Receipt, "otherTrees" | "otherUnread"> {
  const otherTrees: Record<string, OtherTree> = {};
  const otherUnread: string[] = [];
  for (const root of new Set(roots)) {
    const tree = snapshotOf(root);
    if (tree === null) {
      otherUnread.push(root);
      continue;
    }
    const head = gitLine(root, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]);
    const merging = gitLine(root, ["rev-parse", "--verify", "-q", "MERGE_HEAD"]);
    otherTrees[root] = { tree, ...(head ? { head } : {}), ...(merging ? { mergeHead: merging } : {}) };
  }
  return { otherTrees, ...(otherUnread.length > 0 ? { otherUnread } : {}) };
}

// ── The CLI ─────────────────────────────────────────────────────────────────

/** A piece file: NUL-separated repo-relative paths, deduplicated and sorted. */
export function readPieceFile(file: string): string[] | { error: string } {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    return { error: `the piece file ${file} could not be read: ${(e as Error).message}` };
  }
  const paths = [...new Set(raw.split("\0").filter((p) => p !== ""))].sort();
  if (paths.length === 0) return { error: `the piece file ${file} names no path (paths are NUL-separated)` };
  for (const p of paths) {
    const parts = p.split("/");
    if (isAbsolute(p) || parts.includes("..") || parts.includes(".") || parts.includes(""))
      return { error: `the piece names ${JSON.stringify(p)}, which is not a repo-relative path inside the repo` };
  }
  return paths;
}
const SET_FIELDS: [keyof SliceSet, string][] = [
  ["base", "base"],
  ["head", "head"],
  ["branchBase", "branch base"],
  ["scope", "scope"],
  ["authors", "writers"],
  ["block", "declaration"],
];

function flags(argv: string[], known: string[], bools: string[] = []): { f: Record<string, string>; rest: string[] } {
  const f: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (bools.includes(a)) f[a] = "1";
    else if (known.includes(a)) {
      if (i + 1 >= argv.length) usageExit(`${a} needs a value`);
      f[a] = argv[++i] as string;
    } else if (a.startsWith("--")) usageExit(`unknown flag ${a}`);
    else rest.push(a);
  }
  return { f, rest };
}
function usageExit(why: string): never {
  process.stderr.write(
    `audit-dedupe: ${why}\nusage: audit-dedupe.ts status|mark|begin|finish|prove|check (see the header)\n`,
  );
  return exit(2);
}
const say = (l: string): void => {
  process.stdout.write(`${l}\n`);
};
const warn = (l: string): void => {
  process.stderr.write(`${l}\n`);
};
function toplevel(): string {
  return gitLine(process.cwd(), ["rev-parse", "--show-toplevel"]) ?? "";
}
function needOwner(): string {
  const owner = reviewOwner();
  if (owner === "") {
    warn(
      "implement-audit: no audit owner (CODE_REVIEW_LOOP_ID), native session or T3 thread id — no receipt can be kept",
    );
  }
  return owner;
}
function loadOrFail(owner: string): State {
  const r = readState(owner);
  if ("corrupt" in r) {
    warn(`implement-audit: ${r.corrupt} — refusing rather than reading it as no review`);
    exit(1);
  }
  return (r as { state: State }).state;
}
/** How a receipt's reviewer is reported: a fresh-context fallback always says it is not independent. */
const byWhom = (r: Receipt): string => {
  const who = (r.reviewers ?? [r.reviewer]).join(", ");
  return r.independent === false ? `${who} (claude-fallback: fresh context, NOT independent)` : who;
};
function summary(r: Receipt): string {
  return (
    r.trailer ??
    `implement-audit: receipt ${r.mode} review${r.pieces ? ` in ${r.pieces} pieces` : ""} by ${byWhom(r)} at ${r.finishedAt}; ${(r.nits ?? []).length} nit(s) held; APPROVE`
  );
}

/**
 * A numbered finding of the fallback reviewer's format (`N. **title**: `a.ts:12` —
 * nature — …`) with its location moved to the front (`a.ts:12: **title** — …`),
 * the shape a vendor's triage line has, so a finding's spot reads where
 * it points. Where it points decides nothing else: a blocker closes when a
 * round shown it leaves it out (finish). The location is what leadingPath reads
 * right after the title (its closing `**`, else the first `: ` or ` — `): the
 * first path-like token, backticked or bare, with or without a line. A line
 * with nothing path-like after its title is returned as it came.
 */
function fileFirst(l: string): string {
  const close = l.startsWith("**") ? l.indexOf("**", 2) : -1;
  const sep = /: | — /.exec(l);
  const end = close >= 0 ? close + 2 : sep ? sep.index + sep[0].length : 0;
  const at = end + (/^[\s:—]*/.exec(l.slice(end))?.[0].length ?? 0);
  const loc = leadingPath(l.slice(at));
  if (!loc) return l;
  const head = l.slice(0, at).replace(/[\s:—]+$/, "");
  const tail = l.slice(at + loc.end).replace(/^[\s:]+/, "");
  // A location holding a space keeps its backticks, so it is read whole again.
  const lead = /\s/.test(loc.loc) ? `\`${loc.loc}\`` : loc.loc;
  return `${lead}: ${tail === "" ? head : `${head} ${tail}`}`;
}

/**
 * The fresh-context fallback reviewer's reply, read into the shape a framed
 * vendor result has. Three spellings, so its output can be saved as it is: the
 * BEGIN_REVIEW_V1 frame (findings + coverage), triage lines with NO_FINDINGS,
 * and the implement-audit-reviewer agent's own format (`verdict: **fix-now**`
 * and `deferred-batch-N` block, the others are held; "Zero findings." is clean).
 * A reply holding none of them is a review that did not happen: an error.
 */
export function parseFallbackReply(text: string): { findings: string[]; coverage: ItemResult[] } | { error: string } {
  const lines = text.split("\n");
  const at = (w: string): number[] => lines.flatMap((l, i) => (l.trim() === w ? [i] : []));
  const b = at("BEGIN_REVIEW_V1");
  const e = at("END_REVIEW_V1");
  let coverage: ItemResult[] = [];
  let body = lines;
  if (b.length > 0 || e.length > 0) {
    if (b.length !== 1 || e.length !== 1 || (b[0] as number) > (e[0] as number))
      return { error: "the reply needs exactly one BEGIN_REVIEW_V1 … END_REVIEW_V1 frame" };
    let v: unknown;
    try {
      v = parseStrictJson(lines.slice((b[0] as number) + 1, e[0]).join("\n"));
    } catch (x) {
      return { error: `the frame is not strict JSON: ${(x as Error).message}` };
    }
    if (!isObj(v) || typeof v.findings !== "string" || !Array.isArray(v.coverage))
      return { error: "the frame is not {findings, coverage}" };
    for (const c of v.coverage) {
      if (
        !isObj(c) ||
        typeof c.id !== "string" ||
        (c.status !== "checked" && c.status !== "unchecked") ||
        !Array.isArray(c.evidence) ||
        !c.evidence.every((x) => typeof x === "string")
      )
        return { error: "a coverage entry is not {id, status: checked|unchecked, evidence: [strings]}" };
    }
    // One answer per item: with two, the receipt's lookup keeps the last, and an
    // item the reviewer said it did not check could read as checked.
    const ids = new Set<string>();
    for (const c of v.coverage as { id: string }[]) {
      if (ids.has(c.id)) return { error: `the frame names coverage item ${c.id} more than once` };
      ids.add(c.id);
    }
    coverage = v.coverage as ItemResult[];
    body = v.findings.split("\n");
  }
  const findings: string[] = [];
  let clean = false;
  for (const raw of body) {
    const l = raw.trim();
    if (/^\[(?:must-fix|should-fix|nit)\]/.test(l)) findings.push(l);
    else if (l === "NO_FINDINGS" || l.startsWith("Zero findings.")) clean = true;
    else {
      const m = /verdict: \*\*(fix-now|deferred-batch-[0-9]+|speculative|out-of-scope)\*\*/.exec(l);
      if (m) findings.push(`${m[1] === "fix-now" ? "[must-fix]" : m[1]?.startsWith("deferred") ? "[should-fix]" : "[nit]"} ${fileFirst(l.replace(/^[0-9]+\.\s*/, ""))}`);
    }
  }
  if (findings.length === 0 && !clean) return { error: "it holds no finding line and no NO_FINDINGS — the fallback review did NOT happen" };
  return { findings, coverage };
}

async function main(): Promise<void> {
  const [verb, ...argv] = process.argv.slice(2);
  switch (verb ?? "") {
    case "status": {
      const { f } = flags(argv, ["--repo"]);
      const owner = reviewOwner();
      const repo = canonicalRepo(f["--repo"] ?? toplevel());
      const r = owner === "" ? null : readState(owner);
      const rs = r && "state" in r ? r.state.repos[repo] : undefined;
      if (!rs) {
        say("fresh");
        return;
      }
      let v: ReturnType<typeof validity>;
      try {
        v = validity(rs, coverageNow(repo, rs.base, rs.report), rs.scope, repo);
      } catch (e) {
        v = { why: [(e as Error).message] };
      }
      if ("ok" in v) {
        say("done");
        say(summary(v.ok));
      } else {
        say("fresh");
        for (const w of v.why) warn(`implement-audit: ${w}`);
      }
      return;
    }
    case "mark": {
      const { f, rest } = flags(argv, ["--repo"]);
      const trailer = rest[0] ?? "";
      if (trailer === "" || rest.length > 1) {
        process.stderr.write('usage: audit-dedupe.ts mark "<trailer>"\n');
        exit(2);
      }
      const owner = reviewOwner();
      if (owner === "") {
        warn("implement-audit: no native session or T3 thread id — dedupe skipped; carry the trailer inline");
        exit(0);
      }
      const repo = canonicalRepo(f["--repo"] ?? toplevel());
      const state = loadOrFail(owner);
      const rs = state.repos[repo];
      if (!rs) {
        warn(`implement-audit: no review receipt for ${repo} — a trailer is a record, not proof of review`);
        exit(1);
      }
      const v = validity(rs, coverageNow(repo, rs.base, rs.report), rs.scope, repo);
      if (!("ok" in v)) {
        for (const w of v.why) warn(`implement-audit: ${w}`);
        warn("implement-audit: not marked — a trailer cannot stand in for a review of this content");
        exit(1);
      }
      v.ok.trailer = trailer;
      recordOrExit(owner, repo, rs);
      say(`implement-audit: receipt for ${repo} carries the trailer (${statePath(owner)})`);
      return;
    }
    case "begin": {
      const { f } = flags(argv, [
        "--repo",
        "--base",
        "--head",
        "--scope",
        "--tree",
        "--mode",
        "--bucket",
        "--since",
        "--report",
        "--slice",
      ]);
      for (const k of ["--repo", "--tree", "--mode", "--bucket"]) if (!f[k]) usageExit(`begin needs ${k}`);
      let mode = f["--mode"] as Mode;
      let bucket = f["--bucket"] as Bucket;
      let since: string | undefined = f["--since"];
      if (!["range", "since", "final"].includes(mode)) usageExit(`unknown mode ${mode}`);
      if (!["build", "qa"].includes(bucket)) usageExit(`unknown bucket ${bucket}`);
      // A piece is one part of the build bucket's full review; refused here,
      // before anything is read or written, when its list cannot be one.
      let slice: string[] | null = null;
      if (f["--slice"] !== undefined) {
        if (mode !== "range" || bucket !== "build")
          usageExit("--slice is a piece of the build bucket's full review (--mode range --bucket build)");
        const got = readPieceFile(f["--slice"] as string);
        if ("error" in got) usageExit(got.error);
        slice = got;
      }
      const owner = needOwner();
      if (owner === "") exit(1);
      const repo = canonicalRepo(f["--repo"] as string);
      const report = f["--report"] ? resolve(f["--report"]) : null;
      const state = loadOrFail(owner);
      const now = new Date().toISOString();
      // A full review given no --report, in a thread whose earlier build has
      // landed (the report it was bound to is on the trunk unchanged), starts
      // the repo's record afresh: that build's receipt, open findings and
      // declaration described landed work, and carrying them made every later
      // review re-check it (an earlier row's declaration would hold a
      // planning-only change, each review asking for that row's code). Round
      // counters are kept elsewhere; a proven landing starts a fresh epoch of
      // them below (landingEpoch), never a reset.
      const registered = state.repos[repo];
      // A proven landing this thread has not counted yet: the build and QA
      // counters of the next change are keyed by it (counterKey).
      const landing = uncountedLanding(owner, repo, registered);
      const landed =
        registered !== undefined &&
        report === null &&
        mode === "range" &&
        registered.report !== null &&
        reportLanded(registered.report);
      // A recorded push can prove the same boundary for work with no report.
      const standalone = report === null && registered?.report === null && registered.receipt;
      const landedStandalone = !!standalone && standaloneLanded(owner, repo, standalone);
      const rs: RepoState = (landed || landedStandalone ? undefined : registered) ?? {
        required: true,
        base: f["--base"] ?? "",
        scope: f["--scope"] ?? "",
        report,
        registeredAt: now,
        spendInit: registered?.spendInit ?? {},
        ...(registered?.landedAt ? { landedAt: registered.landedAt } : {}),
      };
      if (landing) {
        // The new epoch's counters exist before the record names them, so the
        // missing-counter rule never reads them as spent; an existing one is
        // never rewritten.
        for (const b of ["build", "qa"] as Bucket[]) {
          const key = epochKey(loopKey(repo, b), landing);
          if (key === "") continue;
          const file = `${roundDirs(b).dir}/${key}`;
          if (!existsSync(file)) writeAtomic(file, "0\n");
          rs.spendInit[b] = true;
        }
        rs.landedAt = landing;
        // An integration still open when its work landed (under a waiver)
        // ended with that landing; the next change does not inherit it.
        rs.integration = undefined;
        recordOrExit(owner, repo, rs);
        say(
          `NOTE: this thread's earlier change landed (${landing.slice(0, 12)}) — the next change has a fresh review allowance`,
        );
      }
      // A follow-up's old snapshot spans two separate changes. Review the
      // entire current change against its trunk merge-base, including any
      // earlier unreviewed edits in that change. Retries use the same mode.
      const restartRange =
        report === null &&
        mode === "since" &&
        (landedStandalone || (rs.receipt?.restartedAfterLanding === true && rs.receipt.status === "incomplete"));
      if (restartRange) {
        rs.base = branchBase(repo, "");
        since = gitLine(repo, ["rev-parse", "--verify", `${rs.base}^{tree}`]) ?? undefined;
        if (!since) {
          warn("implement-audit: could not read the trunk merge-base tree for the current change");
          exit(1);
        }
        mode = "range";
      } else if (f["--base"]) rs.base = f["--base"];
      rs.required = true;
      rs.scope = f["--scope"] ?? rs.scope;
      if (report !== null) rs.report = report;
      // Initialise each bucket's durable counter once, carrying any spend a
      // /tmp counter from before the receipt holds, so a later missing file reads as spent.
      for (const b of ["build", "qa"] as Bucket[]) {
        if (rs.spendInit[b]) continue;
        const s = readSpend(repo, b);
        if (s !== null && !("unknown" in s)) writeSpend(repo, b, s);
        rs.spendInit[b] = true;
      }
      state.repos[repo] = rs;
      let cov: Coverage;
      try {
        cov = coverageNow(repo, rs.base, rs.report);
      } catch (e) {
        recordOrExit(owner, repo, rs);
        warn(`implement-audit: ${(e as Error).message} — the review cannot be bound to its content`);
        exit(1);
      }
      if (cov.problems.length > 0) {
        recordOrExit(owner, repo, rs);
        for (const p of cov.problems) warn(`implement-audit: coverage: ${p}`);
        warn("implement-audit: fix the report's coverage declaration before spending a review call");
        exit(1);
      }
      const authors = normaliseAuthors(
        process.env.POLICY_CHAIN_AUTHOR_VENDORS ?? "",
        process.env.POLICY_CHAIN_AUTHOR_THREAD_ID ?? "",
      );
      // The set this attempt belongs to. Earlier pieces count only toward the
      // same set; a different set, or a full review, which reads everything,
      // replaces them. Their spending stays spent.
      const headCommit =
        mode === "range" ? (gitLine(repo, ["rev-parse", "--verify", `${f["--head"] ?? "HEAD"}^{commit}`]) ?? "") : "";
      let sliceSet: SliceSet | null = null;
      if (slice) {
        sliceSet = {
          base: gitLine(repo, ["rev-parse", "--verify", `${rs.base || "HEAD"}^{commit}`]) ?? rs.base,
          head: headCommit || (f["--head"] ?? "HEAD"),
          branchBase: branchBase(repo, cov.decl?.base ?? rs.base),
          scope: rs.scope,
          authors,
          block: cov.block,
        };
        const kept = rs.slices ?? [];
        const was = rs.sliceSet;
        const differs = was ? SET_FIELDS.find(([k]) => was[k] !== (sliceSet as SliceSet)[k]) : undefined;
        if (kept.length > 0 && (was === undefined || differs)) {
          warn(
            `implement-audit: ${kept.length} earlier piece(s) no longer count: the ${differs?.[1] ?? "set"} differs — this piece starts a new set`,
          );
          rs.slices = [];
        }
        // Refused before any reviewer call, and before anything is written.
        const changed = new Set(cov.changed);
        const refuse = (why: string): never => {
          warn(`implement-audit: ${why} — no review call was made`);
          return exit(2);
        };
        for (const pth of slice) {
          if (isRecord(pth, cov.workbench === true))
            refuse(
              `the piece names ${pth}, a record (journal, knowledge, decisions, project Markdown, a skill's state)`,
            );
          if (!changed.has(pth)) refuse(`the piece names a path not changed since the branch base: ${pth}`);
          const n = (rs.slices ?? []).findIndex(
            (pc) => (pc.read ?? []).includes(pth) && pc.covered[pth] === cov.covered[pth],
          );
          if (n >= 0) refuse(`piece ${n + 1} already read ${pth} at its current content`);
        }
      } else if (mode === "range" && (rs.slices ?? []).length > 0) {
        warn(
          `implement-audit: ${(rs.slices ?? []).length} earlier piece(s) no longer count: a full review reads the whole change`,
        );
        rs.slices = [];
        rs.sliceSet = undefined;
      }
      const v = validity(rs, cov, rs.scope, repo);
      if ("ok" in v && v.ok.authors === authors) {
        recordOrExit(owner, repo, rs);
        say("RECEIPT=reuse");
        say(
          `NOTE: the ${v.ok.mode} review by ${byWhom(v.ok)} (${v.ok.finishedAt}) still covers this content — no review call`,
        );
        return;
      }
      const prior = rs.receipt?.status === "complete" ? rs.receipt : rs.last;
      if (
        mode === "since" &&
        rs.receipt?.status === "incomplete" &&
        prior &&
        !prior.slice &&
        prior.authors === authors &&
        prior.scope === rs.scope
      )
        since = prior.tree;
      const approved = rs.approvedReceipt ?? [rs.receipt, rs.last].find((r) => r?.status === "complete" && r.approved);
      // Imported trunk changes are new integration work, not more attempts at
      // fixing this implementation. Keep one bounded allowance through its
      // findings/retries; only another clean approval can close that loop.
      if (!slice && bucket === "build" && prior && prior.authors === authors && prior.scope === rs.scope) {
        if (!rs.integration || rs.integration.complete) {
          let merge =
            approved?.authors === authors && approved.scope === rs.scope
              ? integrationMerge(repo, approved, rs.report)
              : null;
          if (!merge && approved?.authors === authors && approved.scope === rs.scope) {
            for (const [root, tree] of Object.entries(approved.companionTrees ?? {})) {
              const covered = Object.fromEntries(
                Object.entries(approved.covered).flatMap(([key, value]) => {
                  if (key.startsWith(`${root}::`)) return [[key.slice(root.length + 2), value]];
                  if (key.startsWith(`contract:${root}/`)) return [[key.slice(`contract:${root}/`.length), value]];
                  return [];
                }),
              );
              const incoming = integrationMerge(
                root,
                {
                  ...approved,
                  tree,
                  head: approved.companionHeads?.[root],
                  mergeHead: approved.companionMergeHeads?.[root],
                  covered,
                },
                rs.report,
                true,
              );
              if (incoming) {
                merge = `${root}::${incoming}`;
                break;
              }
            }
          }
          if (merge && approved) {
            rs.integration = {
              id: sha256(`${approved.tree}\0${merge}`),
              anchor: approved.tree,
              merge,
              complete: false,
            };
            rs.spendInit.merge = false;
          }
        }
        if (rs.integration && !rs.integration.complete) {
          bucket = "merge";
          mode = "since";
          since = prior.tree;
          // Persist the proven anchor before initializing its separate counter.
          recordOrExit(owner, repo, rs);
        }
      }
      if (rs.receipt?.status === "complete") rs.last = rs.receipt;
      // ── The clean-merge baseline (mergeBaseline) ──
      // When the delta since the last reviewed tree holds a trunk merge, in the
      // merge bucket or a build-bucket follow-up, the round reads what changed
      // against the last reviewed tree with only the trunk's import applied.
      // Built per repo: this one and each declared companion the receipt
      // recorded. A baseline that cannot be built leaves the wider scope.
      const baselines: Record<string, BaselineEntry> = {};
      let baseline: { tree: string; fallback: string[] } | null = null;
      if (mode !== "range" && since && !slice) {
        const reviewedAt = [rs.last, rs.approvedReceipt, rs.receipt].find(
          (x) => x?.status === "complete" && x.tree === since,
        );
        const sides: { root: string; prevTree: string; head?: string; staged?: string }[] = reviewedAt
          ? [
              { root: repo, prevTree: since, head: reviewedAt.head, staged: reviewedAt.mergeHead },
              ...Object.entries(reviewedAt.companionTrees ?? {}).map(([root, prevTree]) => ({
                root,
                prevTree,
                head: reviewedAt.companionHeads?.[root],
                staged: reviewedAt.companionMergeHeads?.[root],
              })),
            ]
          : [];
        if (!reviewedAt && bucket === "merge")
          say("NOTE: review baseline unavailable — no completed review of the last tree; reviewing the whole delta");
        for (const side of sides) {
          if (!existsSync(side.root)) continue;
          if (!side.head) {
            if (bucket === "merge" && side.root === repo)
              say("NOTE: review baseline unavailable — the last review recorded no HEAD; reviewing the whole delta");
            continue;
          }
          const incoming = incomingParents(side.root, side.head)[0];
          if (!incoming) continue;
          const b = mergeBaseline(side.root, side.prevTree, side.head, side.staged, incoming);
          const where = side.root === repo ? "" : ` in ${side.root}`;
          if (b.tree === null) {
            say(`NOTE: review baseline unavailable${where} — ${b.reason}; reviewing the whole delta`);
            continue;
          }
          for (const p of b.fallback)
            say(
              `NOTE: ${p}${where} could not be merged as text — reviewed as everything changed since the last review`,
            );
          baselines[side.root] = {
            prevTree: side.prevTree,
            prevHead: side.head,
            prevMergeHead: side.staged ?? null,
            incoming,
            tree: b.tree,
            fallback: b.fallback,
          };
          if (side.root === repo) baseline = { tree: b.tree, fallback: b.fallback };
        }
      }
      if (sliceSet) rs.sliceSet = sliceSet;
      const items = declarationItems(cov.decl);
      const itemKeys = declaredKeys(cov.decl),
        itemPaths = declaredItemPaths(cov.decl);
      const declarationNeedsCheck =
        mode !== "range" && (cov.block !== rs.last?.block || rs.last?.gaps?.includes("#declaration"));
      // Fix rounds normally omit records from the diff, including a local report.
      if (declarationNeedsCheck && rs.report) {
        items.push({
          id: "@review-declaration",
          required: true,
          text: `coverage declaration ${rs.report}: verify the current block's base, scope and declared items. Read test evidence for checks asked for separately. Declaration: ${JSON.stringify(cov.decl)}`,
        });
      }
      const contract = rs.report ? join(dirname(rs.report), "spec.md") : null;
      const contractKey = contract ? `contract:${contract}` : null;
      const contractNeedsCheck =
        mode !== "range" &&
        contractKey !== null &&
        (cov.covered[contractKey] !== rs.last?.covered[contractKey] || rs.last?.gaps?.includes(contractKey));
      const contractDeclared =
        contract &&
        Object.keys(itemKeys).some((key) => {
          const at = key.indexOf("::");
          const path = at >= 0 ? join(key.slice(0, at), key.slice(at + 2)) : join(repo, key);
          return canonicalRepo(path) === canonicalRepo(contract);
        });
      if (contract && contractKey && contractNeedsCheck && !contractDeclared) {
        items.push({
          id: "@review-contract",
          required: true,
          text: cov.covered[contractKey]
            ? `behavior contract ${contract}: read the current contract and confirm the implementation and declared checks still satisfy it`
            : `behavior contract ${contract} was removed: verify where the implementation's behavior is now specified`,
        });
        itemKeys[contractKey] = "@review-contract";
        itemPaths["@review-contract"] = [contractKey];
      }
      const externalTrees = companionTrees(repo, cov.covered, rs.report);
      const externalHeads = Object.fromEntries(
        Object.keys(externalTrees).flatMap((root) => {
          const head = gitLine(root, ["rev-parse", "--verify", "HEAD"]);
          return head ? [[root, head]] : [];
        }),
      );
      const evidenceClaims: Record<string, string> = Object.create(null);
      if (cov.decl) {
        const { base, scope, claims } = cov.decl;
        for (const { id, claim, negativeTest } of claims) {
          if (!negativeTest) continue;
          const { trigger, expected, evidence, repo } = negativeTest;
          evidenceClaims[id] = sha256(JSON.stringify([base, scope, claim, trigger, expected, evidence, repo]));
        }
      }
      const movedKeys =
        mode === "range" || !rs.last
          ? []
          : Object.keys(cov.covered).filter((key) => cov.covered[key] !== rs.last?.covered[key]);
      if (contractNeedsCheck && contractKey && !movedKeys.includes(contractKey)) movedKeys.push(contractKey);
      // What this round reads of this repo with a baseline: what changed
      // against it, and nothing the trunk alone moved.
      const baselinePaths = baseline && since ? baselineDelta(repo, since, baseline, f["--tree"] as string) : null;
      // A covered key only the trunk moved is not diffed: its declared item is
      // re-checked against the merged code instead, and stays required, asked
      // again every round, until a round checks it.
      // A pending re-check carries while its key is still covered: one that
      // left the change has nothing left to check.
      // An itemless key has nothing a re-check could ask: what this build
      // wrote in it was reviewed, and what the trunk wrote is other sessions'
      // reviewed work, so it is never put on the list (itemless).
      const recheck = new Set<string>(
        mode === "range"
          ? []
          : (rs.last?.recheck ?? []).filter(
              (k) => rs.last?.gaps?.includes(k) && Object.hasOwn(cov.covered, k) && !itemless(k, itemKeys),
            ),
      );
      if (baselinePaths)
        for (const k of movedKeys)
          if (!k.includes("::") && !k.startsWith("contract:") && !baselinePaths.includes(k) && !itemless(k, itemKeys))
            recheck.add(k);
      // A declared companion's file never enters this repo's diff, so one that
      // moved is likewise re-asked until a round checks it.
      for (const k of movedKeys) if (k.includes("::")) recheck.add(k);
      // A declared companion file that differs from that companion's own
      // baseline is a resolution no diff shows, though its bytes may equal the
      // reviewed ones: its item is re-checked too.
      for (const [root, bl] of Object.entries(baselines)) {
        if (root === repo) continue;
        const now = snapshotOf(root);
        for (const p of now === null ? [] : baselineDelta(root, bl.prevTree, bl, now))
          if (itemKeys[`${root}::${p}`] !== undefined) recheck.add(`${root}::${p}`);
      }
      rs.receipt = {
        status: "incomplete",
        mode,
        bucket,
        tree: f["--tree"] as string,
        ...(since ? { since } : {}),
        ...(restartRange || landedStandalone ? { restartedAfterLanding: true } : {}),
        ...(mode === "range" && f["--head"] ? { head: headCommit || f["--head"] } : cov.head ? { head: cov.head } : {}),
        ...(slice ? { slice } : {}),
        base: rs.base,
        scope: rs.scope,
        startedAt: now,
        block: cov.block,
        covered: cov.covered,
        companionTrees: externalTrees,
        companionHeads: externalHeads,
        ...(cov.mergeHead ? { mergeHead: cov.mergeHead } : {}),
        companionMergeHeads: mergeHeadsOf(Object.keys(externalTrees)),
        ...(rs.landedAt ? { epoch: rs.landedAt } : {}),
        requiredItems: items.filter((i) => i.required).map((i) => i.id),
        itemKeys,
        itemPaths,
        ...(cov.decl ? { evidenceClaims } : {}),
        ...(baseline ? { baseline } : {}),
        ...(recheck.size > 0 ? { recheck: [...recheck].sort() } : {}),
        authors,
      };
      const itemsFile = join(ownerDir(owner), `review-items-${sha256(repo).slice(0, 12)}.json`);
      // The build's other worktrees as the reviewer is about to read them: an
      // edit made there while it answers is a repair, not what it read.
      try {
        Object.assign(
          rs.receipt,
          readOthers(buildRows(repo).flatMap((x) => (x.wt === repo || confirmedGone(x.wt) ? [] : [x.wt]))),
        );
      } catch {
        // No ledger to read them from: finish reads the ones a finding names.
      }
      try {
        writeRepo(owner, repo, rs);
        if (bucket === "merge" && !rs.spendInit.merge) {
          writeSpend(repo, bucket, { rounds: 0, final: false, full: false });
          rs.spendInit.merge = true;
          writeRepo(owner, repo, rs);
        }
        // A follow-up is shown the findings still open, so a fix that does not
        // close one is re-reported rather than taken as settled, and one the
        // round leaves out is closed (finish).
        const openFindings = mode === "range" ? [] : (rs.last?.blocking ?? []);
        const pieces = rs.slices ?? [];
        const earlier = slice && pieces.length > 0 ? pieceSet(pieces, cov, rs.scope) : null;
        const settled = new Set(
          (earlier?.combined.items ?? unchangedChecks(rs.receipt, rs.last)).map((item) => item.id),
        );
        // An item a re-check names is asked again, whatever an earlier check said.
        for (const k of rs.receipt.recheck ?? []) {
          const id = itemKeys[k];
          if (id !== undefined) settled.delete(id);
        }
        let pendingItems = items.filter(({ id }) => !settled.has(id));
        if (slice) {
          const paths = new Set(slice);
          const changedPaths = new Set(cov.changed.filter((path) => !isRecord(path, cov.workbench === true)));
          const lastPiece = (earlier?.unread ?? [...changedPaths]).every((path) => paths.has(path));
          // The last piece gets outstanding checks so a missed earlier check
          // can still be answered while covering the remaining diff.
          if (!lastPiece) {
            pendingItems = pendingItems.filter(({ id }) => {
              const changedKeys = (itemPaths[id] ?? []).filter((key) => changedPaths.has(key));
              return changedKeys.length === 0 || changedKeys.some((key) => paths.has(key));
            });
          }
        }
        // An upstream-merge review reads what changed against the baseline
        // (this build's fixes and conflict resolutions), or without one this
        // branch's files and the covered ones that moved; never the rest of what
        // the trunk imported (mergeReviewPaths). The list is NUL-separated for
        // git's --pathspec-from-file and the checks' --paths-file.
        let mergePaths: string[] = [];
        if (bucket === "merge" && since) {
          const plain = movedKeys.filter((k) => !k.includes("::") && !k.startsWith("contract:"));
          const pathsFile = join(ownerDir(owner), `review-paths-${sha256(repo).slice(0, 12)}.txt`);
          mergePaths = baselinePaths ?? mergeReviewPaths(repo, since, f["--tree"] as string, plain);
          writeAtomic(pathsFile, mergePaths.map((p) => `${p}\0`).join(""));
          say(`REVIEW_PATHS_FILE=${pathsFile}`);
        }
        // The baselines themselves, for code-review.ts to diff from (it
        // recomputes each one before using it) and validate.ts to scope the
        // checks by. A stale file from an earlier round is never named.
        if (Object.keys(baselines).length > 0) {
          const baselineFile = join(ownerDir(owner), `review-baseline-${sha256(repo).slice(0, 12)}.json`);
          writeAtomic(baselineFile, `${JSON.stringify(baselines)}\n`);
          say(`REVIEW_BASELINE_FILE=${baselineFile}`);
        }
        // A declared companion file this build changed, or one that moved since
        // the last review, is in this change too (`<root>::<path>`), so a
        // finding on it reaches the receipt.
        const companionOwn = new Map<string, Set<string>>();
        const companionDelta = new Map<string, Set<string>>();
        const companionKeys = Object.keys(cov.covered).filter((k) => {
          const at = k.indexOf("::");
          if (at < 0) return false;
          const root = k.slice(0, at);
          // With a baseline there, a key only that trunk moved is its work, and
          // one that differs from the baseline is this build's: a conflict
          // resolved to the trunk's side included.
          const bl = baselines[root];
          if (movedKeys.includes(k) && !bl) return true;
          if (bl) {
            let delta = companionDelta.get(root);
            if (!delta) {
              const now = snapshotOf(root);
              delta = new Set(now === null ? [] : baselineDelta(root, bl.prevTree, bl, now));
              companionDelta.set(root, delta);
            }
            if (delta.has(k.slice(at + 2))) return true;
          }
          let own = companionOwn.get(root);
          if (!own) {
            own = new Set(existsSync(root) ? changedSince(root, branchBase(root, "")) : []);
            companionOwn.set(root, own);
          }
          return own.has(k.slice(at + 2));
        });
        // A file the last review read as this build's, put back to the trunk's
        // bytes since, has left the build's change and is still its repair.
        const putBack = ((): string[] => {
          const was = mode === "range" ? undefined : rs.last;
          const trunk = TRUNK_REFS.find((ref) => gitLine(repo, ["rev-parse", "--verify", "-q", ref]) !== null);
          const from = was?.head && trunk ? gitLine(repo, ["merge-base", trunk, was.head]) : null;
          if (!was || !from) return [];
          const names = (a: string, b: string) => gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", a, b]);
          const read = new Set(names(from, was.tree));
          return names(was.tree, f["--tree"] as string).filter((p) => read.has(p));
        })();
        // A repaired file is the build's own in this round, one put back to the
        // trunk's bytes included.
        const others = otherRepos(repo);
        const repairs = mode === "range" ? null : movedElsewhere(rs.last, others.repos);
        const repaired = repairs?.moved ?? new Map<string, string[]>();
        others.unread.push(...(repairs?.unread ?? []));
        for (const o of others.repos) o.files = [...new Set([...o.files, ...(repaired.get(o.root) ?? [])])].sort();
        writeAtomic(
          itemsFile,
          `${JSON.stringify({
            items: pendingItems.map(({ id, text }) => ({ id, text })),
            openFindings,
            // The build's whole change, so a finding outside it can be told
            // from a break this change causes (sortFindings). A merge round's
            // change also holds what its review reads. A covered file only the
            // trunk changed is other sessions' reviewed work, not diffed: its
            // declared item, if it has one, is re-checked.
            changeFiles: [
              ...new Set([...cov.changed, ...putBack, ...mergePaths, ...(baselinePaths ?? []), ...companionKeys]),
            ].sort(),
            // The build's other worktrees and what each changed, so a finding
            // about one is told from another session's code (resolveFinding).
            otherRepos: others,
            // The open findings about those worktrees, and what changed there
            // since the last review read them: a repair made there is this
            // round's, and no trunk merge here settles one (code-review.ts).
            openElsewhere: otherRepoFindings(rs.last).filter((b) => openFindings.includes(b)),
            movedElsewhere: [...repaired].flatMap(([root, files]) => files.map((f) => `${root}::${f}`)),
            // Where each open finding's line number holds, so one at a line the
            // trunk's import wrote can be told apart (code-review.ts).
            openFindingsAt: Object.fromEntries(
              openFindings.flatMap((b) => {
                const t = rs.last?.reportedAt?.[findingId(b)];
                return t ? [[b, t]] : [];
              }),
            ),
            openFindingsIn: Object.fromEntries(
              openFindings.flatMap((b) => {
                const t = rs.last?.reportedIn?.[findingId(b)];
                return t ? [[b, t]] : [];
              }),
            ),
            changedCoverage:
              mode === "range" || !rs.last
                ? []
                : [
                    ...new Set([
                      ...movedKeys,
                      ...recheck,
                      ...(declarationNeedsCheck ? [`coverage declaration ${rs.report}`] : []),
                    ]),
                  ],
          })}\n`,
        );
      } catch (e) {
        warn(`implement-audit: could not record the attempt: ${(e as Error).message}`);
        exit(1);
      }
      say("RECEIPT=review");
      say(`ITEMS_FILE=${itemsFile}`);
      if (restartRange) say(`REVIEW_RANGE_BASE=${rs.base}`);
      if (bucket === "merge") say("REVIEW_BUCKET=merge");
      if (since && since !== f["--since"]) say(`REVIEW_SINCE=${since}`);
      return;
    }
    case "finish": {
      const { f } = flags(argv, ["--repo", "--rc", "--result", "--fallback"], ["--checks-failed"]);
      const fallback = f["--fallback"];
      if (!f["--repo"] || (f["--rc"] === undefined) === (fallback === undefined))
        usageExit("finish needs --repo and exactly one of --rc or --fallback");
      const owner = needOwner();
      if (owner === "") exit(1);
      const repo = canonicalRepo(f["--repo"] as string);
      const state = loadOrFail(owner);
      const rs = state.repos[repo];
      const r = rs?.receipt;
      if (!rs || !r || r.status !== "incomplete") {
        warn("implement-audit: no review attempt is open for this repo — nothing to finish");
        say("APPROVED=0");
        exit(1);
      }
      const rc = fallback !== undefined ? 0 : Number(f["--rc"]);
      if (fallback === undefined && rc === 3) {
        // No independent vendor: the attempt stays open, pending the declared
        // fresh-context fallback (see the header).
        r.pendingFallback = true;
        // The phase's layers failed after the chain left it pending: the
        // fallback, a later invocation that runs no layer, must not forget it.
        if (f["--checks-failed"]) r.checksFailed = true;
        try {
          writeRepo(owner, repo, rs);
        } catch (e) {
          warn(`implement-audit: could not record the attempt: ${(e as Error).message}`);
          say("APPROVED=0");
          exit(1);
        }
        warn("implement-audit: no independent reviewer answered — pending the fresh-context fallback review");
        say("APPROVED=0");
        return;
      }
      if (fallback !== undefined && !r.pendingFallback) {
        warn(
          "implement-audit: this attempt is not pending a fallback — only a chain that found no independent vendor (exit 3) can take one",
        );
        say("APPROVED=0");
        exit(1);
      }
      if (rc === 4 && rs.last) {
        // Converged: nothing was reviewed, so the earlier complete receipt
        // stands as it was, less any gap it holds only for an itemless re-check
        // (vacuousRecheckGaps): a thread stuck on an older receipt's has no
        // other round to clear it when nothing has changed since.
        const vacuous = vacuousRecheckGaps(rs.last);
        rs.receipt =
          vacuous.length === 0
            ? rs.last
            : {
                ...rs.last,
                gaps: (rs.last.gaps ?? []).filter((g) => !vacuous.includes(g)),
                recheck: (rs.last.recheck ?? []).filter((k) => !vacuous.includes(k)),
              };
        try {
          writeRepo(owner, repo, rs);
        } catch (e) {
          warn(`implement-audit: could not record the review: ${(e as Error).message}`);
          say("APPROVED=0");
          exit(1);
        }
        const why = receiptReasons(
          rs.receipt,
          { covered: r.covered, block: r.block, decl: null, problems: [], changed: [] },
          rs.scope,
        );
        // Nothing reviewed a resolution the earlier receipt never read.
        try {
          const unread = unreviewedResolution(repo, rs.receipt);
          if (unread.length > 0)
            why.push(
              `a trunk merge since the review was resolved differently from git's own merge: ${unread.join(", ")}`,
            );
        } catch (e) {
          why.push((e as Error).message);
        }
        if (vacuous.length > 0 && why.length === 0) {
          // As a completed round records its approval (below).
          rs.receipt.approved = true;
          rs.approvedReceipt = rs.receipt;
          if (rs.integration) rs.integration.complete = true;
        }
        try {
          if (vacuous.length > 0) writeRepo(owner, repo, rs);
        } catch (e) {
          warn(`implement-audit: could not record the review: ${(e as Error).message}`);
          say("APPROVED=0");
          exit(1);
        }
        for (const w of why) warn(`implement-audit: ${w}`);
        say(`APPROVED=${why.length === 0 ? 1 : 0}`);
        return;
      }
      if (fallback === undefined && (rc !== 0 || !f["--result"])) {
        if (rc === 0)
          warn("implement-audit: the reviewer returned findings without a framed result — no coverage receipt");
        say("APPROVED=0");
        return;
      }
      let res: {
        vendor?: unknown;
        findings?: unknown;
        coverage?: unknown;
        shown?: unknown;
        ideas?: unknown;
        noted?: unknown;
        late?: unknown;
        verdicts?: unknown;
        deferred?: unknown;
        released?: unknown;
      };
      if (fallback !== undefined) {
        let parsed: ReturnType<typeof parseFallbackReply>;
        try {
          parsed = parseFallbackReply(readFileSync(fallback, "utf8"));
        } catch (e) {
          parsed = { error: (e as Error).message };
        }
        if ("error" in parsed) {
          warn(`implement-audit: the fallback review ${fallback}: ${parsed.error}`);
          say("APPROVED=0");
          exit(1);
        }
        // It names files as any reviewer does, so each path is read as the
        // changed file it names, from the change begin handed it.
        const given = JSON.parse(
          readFileSync(join(ownerDir(owner), `review-items-${sha256(repo).slice(0, 12)}.json`), "utf8"),
        ) as { changeFiles: string[]; otherRepos: OtherRepos };
        const change = new Set(given.changeFiles);
        parsed.findings = parsed.findings.map((l) =>
          resolveFinding(l, { ...given.otherRepos, change, repo, exists: (p) => existsSync(join(repo, p)) }),
        );
        // The fallback reviewer was handed the items file, whose openFindings
        // are what begin wrote for this round (none for a full review): those
        // are what it was shown. It re-reports each one the change does not
        // close, so one it left out is its verdict "fixed", and one it
        // re-raised stays open below.
        const handed = r.mode === "range" ? [] : (rs.last?.blocking ?? []);
        const raised = new Set(parsed.findings.map(findingKey));
        const verdicts: Verdict[] = handed
          .filter((h) => !raised.has(findingKey(h)))
          .map((h) => ({
            id: findingId(h),
            verdict: "fixed",
            evidence: "the fresh-context fallback was shown it and did not re-report it",
          }));
        res = { vendor: "fresh-context/claude-fallback", ...parsed, shown: handed, verdicts };
        r.independent = false;
        delete r.pendingFallback;
        // The chain's exit 3 charged nothing, as code-review.ts charges a first
        // full review only when it completes: this completion is that review,
        // so it is spent here, and a repeated full review counts as a round.
        if (r.mode === "range") {
          const bucket: Bucket =
            process.env.CODE_REVIEW_BUCKET === "merge" ? "merge" : process.env.CODE_REVIEW_BUCKET === "qa" ? "qa" : "build";
          const spent = readSpend(repo, bucket);
          if (spent !== null && !("unknown" in spent) && !spent.full) writeSpend(repo, bucket, { ...spent, full: true });
        }
      } else {
        try {
          res = JSON.parse(readFileSync(f["--result"] as string, "utf8"));
        } catch (e) {
          warn(`implement-audit: the review result could not be read: ${(e as Error).message}`);
          say("APPROVED=0");
          return;
        }
      }
      const lines = Array.isArray(res.findings) ? (res.findings as string[]) : [];
      // The open findings the round was shown: what a vendor's prompt listed
      // (code-review.ts writes them), or what the fallback was handed; anything
      // else is a round shown nothing.
      const shownList =
        Array.isArray(res.shown) && res.shown.every((x) => typeof x === "string") ? (res.shown as string[]) : [];
      r.reviewer = typeof res.vendor === "string" && res.vendor.trim() !== "" ? res.vendor : undefined;
      if (r.slice && !r.reviewer) {
        // A piece is kept only as a completed review; with no answering
        // reviewer it read nothing, and the attempt stays incomplete.
        warn("implement-audit: the piece's result names no answering reviewer — not kept, nothing counted as read");
        say("APPROVED=0");
        return;
      }
      r.blocking = lines.filter((l) => /^\[(?:must-fix|should-fix)\]/.test(l));
      // Where each blocker's line number holds: this round's tree for one it
      // reported, the earlier tree for one carried open (below).
      r.reportedAt = Object.fromEntries(r.blocking.map((b) => [findingId(b), r.tree]));
      r.reportedIn =
        Object.keys(r.companionTrees ?? {}).length > 0
          ? Object.fromEntries(r.blocking.map((b) => [findingId(b), { ...r.companionTrees }]))
          : {};
      const prev = r.mode === "range" ? undefined : rs.last;
      r.nits = lines.filter((l) => l.startsWith("[nit]"));
      const strings = (v: unknown): string[] =>
        Array.isArray(v) ? (v as unknown[]).filter((x): x is string => typeof x === "string") : [];
      // One record across the loop: a later round never drops an earlier idea,
      // note or disproved blocker. An older receipt kept its
      // non-blocking findings as `deferred`; they are ideas now.
      const carry = (earlier: string[] | undefined, now: string[]): string[] =>
        r.mode === "range" ? now : [...new Set([...(earlier ?? []), ...now])];
      r.ideas = carry(
        [...(rs.last?.ideas ?? []), ...(rs.last?.deferred ?? [])],
        [...strings(res.ideas), ...strings(res.deferred)],
      );
      // One note per finding: a later round without a baseline notes the same
      // finding without the commit that wrote its line.
      r.noted = carry(rs.last?.noted, strings(res.noted));
      // The first attributed note of a finding is the one it was routed by.
      // The attribution is exactly what trunkNoted appends: a 12-digit commit
      // and its subject as a JSON string, so a subject holding the same words
      // cannot split the finding.
      const findingOf = (n: string): string =>
        n.replace(/ — written by [0-9a-f]{12} "(?:[^"\\]|\\.)*" on the trunk$/, "");
      const byFinding = new Map<string, string>();
      for (const n of r.noted) {
        const was = byFinding.get(findingOf(n));
        if (was === undefined || (was === findingOf(was) && n !== findingOf(n))) byFinding.set(findingOf(n), n);
      }
      r.noted = [...byFinding.values()];
      // A closing round's new bugs its repairs did not cause: the builder fixes
      // each with a test seen failing first, and no review reopens it.
      r.late = carry(rs.last?.late, strings(res.late));
      r.disproved = carry(rs.last?.disproved, []);
      const verdicts = new Map<string, Verdict>();
      if (Array.isArray(res.verdicts))
        for (const v of res.verdicts as Verdict[])
          if (typeof v?.id === "string" && (VERDICTS as readonly string[]).includes(v?.verdict))
            verdicts.set(v.id, {
              id: v.id,
              verdict: v.verdict,
              evidence: typeof v.evidence === "string" ? v.evidence : "",
            });
      r.items = Array.isArray(res.coverage) ? (res.coverage as ItemResult[]) : [];
      const gaps: string[] = [];
      if (f["--checks-failed"] || r.checksFailed) gaps.push("#checks");
      delete r.checksFailed;
      if (r.mode === "range") {
        // What the full review read, as code-review.ts builds it: the committed
        // range base..head, the uncommitted changes against HEAD, and the
        // untracked files. A changed path outside all three was never read.
        // A full review that ended before HEAD read none of the later commits'
        // versions, even of a file it read at an earlier version: refused whole.
        const head = r.head ?? "HEAD";
        const headNow = gitLine(repo, ["rev-parse", "--verify", "HEAD^{commit}"]);
        if (r.head && headNow !== null && r.head !== headNow) gaps.push("#head");
        const read = new Set([
          ...gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", r.base || "HEAD", head]),
          ...gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", "HEAD"]),
          ...gitZ(repo, ["ls-files", "-z", "--others", "--exclude-standard", ...NO_SCRATCH_LS]),
        ]);
        if (r.slice) {
          // A piece read only the listed paths its reviewed diff held; what
          // the other pieces read is judged when the set is combined below.
          r.read = (r.slice ?? []).filter((p) => read.has(p));
        } else {
          const base = branchBase(repo, r.base);
          for (const p of changedSince(repo, base)) if (!isRecord(p, isWorkbench(repo)) && !read.has(p)) gaps.push(p);
        }
      } else {
        if (!prev) gaps.push("#no-base");
        else if (prev.slice) gaps.push("#pieces");
        else {
          // With a baseline, what the round's diff held is what changed
          // against it; a covered key only the trunk moved was not shown.
          const delta = new Set(
            r.baseline
              ? baselineDelta(repo, r.since ?? "", r.baseline, r.tree)
              : gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", r.since ?? "", r.tree]),
          );
          // An itemless key is never a re-check: its own diff reviews it.
          // begin no longer lists one, but an older receipt may.
          const recheck = new Set((r.recheck ?? []).filter((k) => !itemless(k, r.itemKeys)));
          // A path in another repo (a companion, or the report beside a product) is
          // never in this repo's delta, so its change is a gap unless it has left
          // the change (leftChange, below).
          // A covered key is reviewed by this round when its file is in the
          // round's diff, or when it is a declared path whose item the reviewer
          // reported checked this round: an unchanged dependency newly declared,
          // or one that moved outside this repo, never enters the diff.
          const checked = new Set((r.items ?? []).filter((i) => i.status === "checked").map((i) => i.id));
          // The behavior contract is keyed by its absolute path; a declared
          // item naming the same file (in this repo, or another by "repo") is
          // its item too — the only way a spec beside a product can be reviewed.
          const byFile = new Map<string, string>();
          for (const [key, id] of Object.entries(r.itemKeys ?? {})) {
            const at = key.indexOf("::");
            byFile.set(at >= 0 ? join(key.slice(0, at), key.slice(at + 2)) : join(repo, key), id);
          }
          const reviewed = (k: string): boolean => {
            if (!k.startsWith("contract:") && !recheck.has(k) && delta.has(k)) return true;
            const id =
              r.itemKeys?.[k] ??
              (k.startsWith("contract:") ? byFile.get(canonicalRepo(k.slice("contract:".length))) : undefined);
            return id !== undefined && checked.has(id);
          };
          // A path the change no longer holds needs no review. When a release
          // is published the trunk takes the released commits and the branch
          // base moves past them, so each file they touched leaves the change,
          // and judged here it would read "not reviewed" on every later round
          // although nothing in it changed. This round's coverage
          // holds every path changed since the branch base, a file the change
          // deletes included (as absent), so a repo path missing from it has
          // left the change. The behavior contract is not a path of this change
          // and is judged as before. Another repo's path is in this round's
          // coverage only while the declaration names it, so one missing from
          // it whose file is also gone (the missing-file test coverageNow uses,
          // so a dangling symlink is still there) has left the change: a
          // replaced red-run log in a companion repo. Judged otherwise, such
          // logs stay a "not reviewed" gap on every later receipt, cleared only
          // by recreating them and reviewing each repo again. One still on disk is judged as
          // before, so evidence is never undeclared unreviewed.
          // With a baseline, a key of this repo that no declared item names and
          // that matches the clean-merge baseline moved only by the trunk's
          // hand: this build's lines in it were reviewed before the merge, and
          // the trunk's are other sessions' reviewed work.
          const trunkOnly = (k: string): boolean => !!r.baseline && itemless(k, r.itemKeys) && !delta.has(k);
          const leftChange = (k: string): boolean => {
            if (Object.hasOwn(r.covered, k) || k.startsWith("#") || k.startsWith("contract:")) return false;
            const at = k.indexOf("::");
            return at < 0 || confirmedGone(join(k.slice(0, at), k.slice(at + 2)));
          };
          for (const k of [...new Set([...Object.keys(r.covered), ...Object.keys(prev.covered)])].sort()) {
            if (r.covered[k] === prev.covered[k] || leftChange(k) || trunkOnly(k)) continue;
            if (!reviewed(k)) gaps.push(k);
          }
          if (r.block !== prev.block && !checked.has("@review-declaration")) gaps.push("#declaration");
          // A re-check holds until its item is checked, moved or not.
          for (const k of recheck) if (!reviewed(k) && !leftChange(k) && !gaps.includes(k)) gaps.push(k);
          // What the earlier receipt left unreviewed stays unreviewed until a
          // round's delta actually carries it, or the change no longer holds it.
          const vacuous = new Set(vacuousRecheckGaps(prev));
          for (const g of prev.gaps ?? []) {
            if (g === "#checks" || gaps.includes(g) || leftChange(g)) continue;
            // A gap an older receipt holds only for an itemless
            // re-check never meant more than "no item was checked" (vacuousRecheckGaps).
            if (vacuous.has(g)) continue;
            if (g === "#declaration" ? checked.has("@review-declaration") : !g.startsWith("#") && reviewed(g)) continue;
            gaps.push(g);
          }
          // Keep the local proof for checks omitted from this round's prompt.
          const checks = new Map(r.items.map((item) => [item.id, item]));
          const recheckIds = new Set((r.recheck ?? []).flatMap((k) => r.itemKeys?.[k] ?? []));
          for (const item of unchangedChecks(r, prev)) {
            if (recheckIds.has(item.id)) continue;
            if (checks.get(item.id)?.status !== "checked") checks.set(item.id, item);
          }
          r.items = [...checks.values()];
          // An earlier blocker stands until a round that was shown it completes
          // without re-raising it. The follow-up prompt lists every open
          // blocker and says one it does not re-report is recorded as closed,
          // and the result names what that prompt listed, so a fix in any file
          // can close it. Re-raised is the same line by findingKey; a re-raised
          // blocker is kept once. A blocker the round was not shown — a result
          // that lists other findings or none — stands. Closing a blocker only
          // when the file it seemed to name changed kept a fix in a neighbouring
          // file from ever closing it, and guessing that file from free text
          // went wrong one new way per review (a later citation, a space or
          // colon in the name, an extensionless or unknown file).
          // Now the round gives each blocker it was shown a verdict by its id
          // (findingId): fixed and disproved close it, open keeps it. Leaving
          // one out no longer closes it, and a shown blocker with no verdict
          // stays open: an omission is not a judgment. A blocker judged open
          // twice in a row survived two repairs: the approach, not the patch,
          // is wrong.
          const shown = new Set(shownList.map(findingKey));
          const open = new Set(r.blocking.map(findingKey));
          // A carried blocker the round found at a line the trunk's import
          // wrote (code-review.ts) is NOTED, never carried again.
          const released = new Set(strings(res.released).map(findingKey));
          r.stillOpen = {};
          for (const b of prev.blocking ?? []) {
            const k = findingKey(b);
            const id = findingId(b);
            if (released.has(k) && !open.has(k)) continue;
            const v = shown.has(k) ? verdicts.get(id) : undefined;
            if (v && v.verdict !== "open" && !open.has(k)) {
              if (v.verdict === "disproved") r.disproved.push(`${id} ${b} — ${v.evidence}`);
              continue;
            }
            // The reviewer's reason, so the build can test the input it names.
            if (v?.verdict === "open") say(`OPEN: ${id} — the reviewer: ${v.evidence}`);
            if (v?.verdict === "open" || open.has(k)) {
              const n = (prev.stillOpen?.[id] ?? 0) + 1;
              r.stillOpen[id] = n;
              if (n >= 2)
                say(
                  `STILL OPEN: ${id} ${b} — judged open after ${n} repairs in a row. Stop patching it: change the approach for that piece (the step that reads the input, the data it starts from) so the whole kind of failure goes, and say why in the report.`,
                );
            }
            if (open.has(k)) continue;
            r.blocking.push(b);
            const at = prev.reportedAt?.[id];
            if (at) r.reportedAt[id] = at;
            else delete r.reportedAt[id];
            const atIn = prev.reportedIn?.[id];
            if (atIn) r.reportedIn[id] = atIn;
            else delete r.reportedIn[id];
            open.add(k);
          }
          // The base this round builds on was read by the fresh-context
          // fallback: what the round inherits is NOT independent, as one such
          // piece makes a whole piece set (pieceSet).
          if (prev.independent === false) r.independent = false;
        }
      }
      // ── A finding about another worktree of the build outlives this repo's reviews ──
      // A full review, a piece, or a follow-up built on one piece replaces the
      // earlier receipt's blockers because it reads this change again. It never
      // reads the other worktree's, so those stay, until a round shown one
      // judges it or `prove` closes it. A landing ends them with the receipt.
      const earlier = rs.last;
      const carriedRoots = new Set<string>();
      const carries =
        r.mode === "range" ? earlier !== undefined && earlier.epoch === r.epoch : prev?.slice !== undefined;
      if (carries && earlier) {
        const held = new Set(r.blocking.map(findingKey));
        const shown = new Set(shownList.map(findingKey));
        for (const b of otherRepoFindings(earlier)) {
          const id = findingId(b);
          const v = shown.has(findingKey(b)) ? verdicts.get(id) : undefined;
          if (held.has(findingKey(b))) continue;
          if (v && v.verdict !== "open") {
            if (v.verdict === "disproved") r.disproved.push(`${id} ${b} — ${v.evidence}`);
            continue;
          }
          r.blocking.push(b);
          for (const k of otherRepoKeys(b, r.covered)) carriedRoots.add(splitKey(k)?.root ?? "");
          const tree = earlier.reportedAt?.[id];
          if (tree) r.reportedAt[id] = tree;
          const trees = earlier.reportedIn?.[id];
          if (trees) r.reportedIn[id] = trees;
        }
      }
      // Each other worktree of the build as this round leaves it: `prove` puts
      // back the ones a finding names, and the next round's repairs are what
      // changed there since. A follow-up judged every finding, so it reads them
      // afresh; a full review or a piece judged none it carries, so the earlier
      // entry of a worktree a carried one names stands.
      const named = new Set(
        otherRepoFindings(r).flatMap((b) => otherRepoKeys(b, r.covered).map((k) => splitKey(k)?.root)),
      );
      let roots: (string | undefined)[];
      try {
        roots = buildRows(repo).flatMap((x) => (x.wt === repo || confirmedGone(x.wt) ? [] : [x.wt]));
      } catch {
        roots = [...named];
      }
      if (roots.length > 0) {
        const began = r.otherTrees ?? {};
        const unread = r.otherUnread ?? [];
        r.otherTrees = {};
        delete r.otherUnread;
        for (const root of new Set(roots)) {
          if (root === undefined) continue;
          const kept = r.mode === "range" && carriedRoots.has(root) ? earlier?.otherTrees?.[root] : undefined;
          const read =
            kept ?? began[root] ?? (unread.includes(root) ? undefined : readOthers([root]).otherTrees?.[root]);
          if (read) {
            r.otherTrees[root] = read;
            continue;
          }
          (r.otherUnread ??= []).push(root);
          if (named.has(root))
            warn(
              `implement-audit: ${root} could not be snapshotted, so prove cannot be used for the finding there; a round given the evidence of its fix still can close it`,
            );
        }
      }
      r.gaps = gaps;
      r.status = "complete";
      r.finishedAt = new Date().toISOString();
      let why = receiptReasons(
        r,
        { covered: r.covered, block: r.block, decl: null, problems: [], changed: [] },
        rs.scope,
      );
      let pending: PieceSet | null = null;
      if (r.slice) {
        // Combine the set against the content as it is now. Nothing is
        // written until the end, so a failure here leaves the set as it was.
        let cov: Coverage;
        try {
          cov = coverageNow(repo, rs.base, rs.report);
        } catch (e) {
          warn(`implement-audit: ${(e as Error).message} — the piece cannot be bound to its content`);
          say("APPROVED=0");
          exit(1);
        }
        const pieces = [...(rs.slices ?? []), r];
        const set = pieceSet(pieces, cov, rs.scope);
        if (set.unread.length === 0) {
          rs.receipt = set.combined;
          rs.slices = undefined;
          rs.sliceSet = undefined;
          why = receiptReasons(set.combined, cov, rs.scope);
        } else {
          rs.slices = pieces;
          pending = set;
          why = set.why;
        }
      }
      const done = rs.receipt as Receipt;
      done.approved = why.length === 0 && pending === null;
      if (done.approved) {
        rs.approvedReceipt = done;
        if (rs.integration) rs.integration.complete = true;
      }
      // An earlier approval stands when this repo's bytes are put back to what
      // it read (validityOf). They say nothing of an open finding in another
      // worktree, so it is not left to fall back to; approvedReceipt keeps it
      // for landings.
      if (rs.last?.approved && otherRepoFindings(done).length > 0) rs.last = undefined;
      try {
        writeRepo(owner, repo, rs);
      } catch (e) {
        warn(`implement-audit: could not record the review: ${(e as Error).message}`);
        say("APPROVED=0");
        exit(1);
      }
      for (const w of why) warn(`implement-audit: ${w}`);
      // None of these hold the build. The build lists the first three in its
      // report's § Not built (.agents/skills/implement/SKILL.md) and fixes each LATE one
      // with a test (.agents/skills/implement-audit/SKILL.md § closing rounds).
      for (const i of r.ideas ?? []) say(`IDEA: ${i}`);
      for (const n of r.noted ?? []) say(`NOTED: ${n}`);
      for (const d of r.disproved ?? []) say(`DISPROVED: ${d}`);
      for (const l of r.late ?? []) say(`LATE: ${findingId(l)} ${l}`);
      say(`APPROVED=${done.approved ? 1 : 0}`);
      if (pending) {
        // Not a failure: the next piece reads these. Anything else that already
        // stands is SLICE_BLOCKED, so a caller can tell a set still being read
        // from one that will not approve once it is.
        say(`SLICE_PENDING=${pending.unread.length}`);
        if (pending.why.length > 0) say("SLICE_BLOCKED=1");
        // One line per path: a name holding a control character or a quote is
        // printed as a JSON string, so a newline in it cannot split the line.
        for (const u of pending.unread) say(`unread: ${/[\u0000-\u001f"\\]/.test(u) ? JSON.stringify(u) : u}`);
        for (const id of pending.unchecked) say(`unchecked: ${id}`);
      }
      return;
    }
    case "prove": {
      // ── The last fix, proven by tests ──
      // A build may land when its only unreviewed code is a fix with a test
      // that failed before it and passes now. Without this, a loop whose every
      // round finds that the last repair broke a case that had worked ends with
      // a fix that has no review left.
      // The proof is run, not claimed: each test passes on the fixed code and
      // fails with the reviewed code put back, the tests and records no finding
      // names kept (.agents/skills/implement-audit/SKILL.md § Prove the last fix). Content is
      // moved by git trees (modes and links kept), and the fixed tree is saved
      // under a ref first, so an interrupted proof is undone by the next one.
      const tests = new Map<string, string>();
      const plain: string[] = [];
      for (let i = 0; i < argv.length; i++) {
        if (argv[i] !== "--test") {
          plain.push(argv[i] as string);
          continue;
        }
        const m = /^(F[0-9a-f]{6})=([\s\S]+)$/.exec(argv[++i] ?? "");
        if (!m) usageExit("--test takes <finding id>=<command>");
        tests.set(m[1] as string, m[2] as string);
      }
      const { f } = flags(plain, ["--repo"]);
      if (!f["--repo"] || tests.size === 0)
        usageExit("prove needs --repo and one --test <finding id>=<command> per open finding");
      const owner = needOwner();
      if (owner === "") exit(1);
      const repo = canonicalRepo(f["--repo"] as string);
      const refuse = (why: string): never => {
        warn(`implement-audit: ${why}`);
        say("APPROVED=0");
        return exit(1);
      };
      const gitIn = (dir: string, args: string[], env: NodeJS.ProcessEnv = process.env) =>
        spawnSync("git", ["-C", dir, ...args], { env, encoding: "utf8", maxBuffer: 1 << 30 });
      // The fixed tree an interrupted proof left out of a worktree goes back
      // first. The ref is shared by every worktree of a repo, so the saved commit
      // names its worktree, and one saved by another worktree is never restored
      // here (a declared companion is often a repo other threads work in).
      const REF = "refs/workbench/prove-backup";
      const inTree = (dir: string, tree: string, paths: string[]): Set<string> =>
        new Set(paths.length === 0 ? [] : gitZ(dir, ["ls-tree", "-z", "-r", "--name-only", tree, "--", ...paths]));
      /** Puts <paths> in <dir>'s worktree as <tree> holds them; a path <tree> lacks is removed. */
      /** Whether a folder on the way to <q> in <dir> is a symlink: nothing is written or removed through one. */
      const linkedParent = (dir: string, q: string): boolean => {
        const parts = q.split("/").slice(0, -1);
        for (let i = 1; i <= parts.length; i++) {
          try {
            if (lstatSync(join(dir, ...parts.slice(0, i))).isSymbolicLink()) return true;
          } catch {
            return false;
          }
        }
        return false;
      };
      const checkout = (dir: string, tree: string, paths: string[]): boolean => {
        if (paths.some((q) => linkedParent(dir, q))) return false;
        const idx = join(tmpdir(), `prove-index-${process.pid}-${Math.random().toString(16).slice(2)}`);
        try {
          const present = inTree(dir, tree, paths);
          const env = { ...process.env, GIT_INDEX_FILE: idx };
          if (gitIn(dir, ["read-tree", tree], env).status !== 0) return false;
          const keep = paths.filter((q) => present.has(q));
          for (const q of paths.filter((x) => !present.has(x))) rmSync(join(dir, q), { force: true });
          return keep.length === 0 || gitIn(dir, ["checkout-index", "-f", "--", ...keep], env).status === 0;
        } catch {
          return false;
        } finally {
          rmSync(idx, { force: true });
        }
      };
      /** A path's mode and blob in <tree> ("<mode> <oid>"), or null where the tree has none. */
      const entry = (dir: string, tree: string, q: string): string | null => {
        const hit = gitZ(dir, ["ls-tree", "-z", tree, "--", q]).find((e) => e.slice(e.indexOf("\t") + 1) === q);
        if (!hit) return null;
        const [mode, , oid] = hit.slice(0, hit.indexOf("\t")).split(" ");
        return `${mode} ${oid}`;
      };
      // The saved commit names its worktree, the reviewed tree it put back and
      // each path it swapped, so a retry puts back only those paths, and only
      // where they still hold the reviewed bytes: work written after the
      // interruption stays.
      const MARK = "worktree: ";
      const REVIEWED = "reviewed: ";
      const PATH = "path: ";
      /**
       * Whether <q> on disk is exactly what checking it out of <tree> would
       * write: its raw bytes against git's output with the worktree's filters
       * (line endings included), and its mode. A hash would read a CRLF rewrite
       * as the LF original under core.autocrlf=input.
       */
      const diskIs = (dir: string, q: string, tree: string): boolean => {
        const want = entry(dir, tree, q);
        const f = join(dir, q);
        let st: ReturnType<typeof lstatSync>;
        try {
          st = lstatSync(f);
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          return want === null && (code === "ENOENT" || code === "ENOTDIR");
        }
        if (want === null) return false;
        const mode = want.split(" ")[0];
        const blobOut = (filters: boolean) =>
          spawnSync("git", ["-C", dir, "cat-file", filters ? "--filters" : "-p", `${tree}:${q}`], {
            maxBuffer: 1 << 30,
          });
        // A path that cannot be read is not known to match: it is left for a person.
        const raw = (): Buffer | null => {
          try {
            return st.isSymbolicLink() ? Buffer.from(readlinkSync(f)) : readFileSync(f);
          } catch {
            return null;
          }
        };
        if (st.isSymbolicLink()) {
          const b = blobOut(false);
          const got = raw();
          return mode === "120000" && b.status === 0 && got !== null && Buffer.compare(got, b.stdout) === 0;
        }
        if (!st.isFile() || (st.mode & 0o111 ? "100755" : "100644") !== mode) return false;
        const b = blobOut(true);
        const got = raw();
        return b.status === 0 && got !== null && Buffer.compare(got, b.stdout) === 0;
      };
      /**
       * Puts back what an interrupted proof swapped in <dir>, reading each path
       * on disk rather than through git, which skips an ignored file, and never
       * through a symlinked folder, where a removal would land elsewhere. A path
       * still holding the reviewed bytes is restored; one already at the fixed
       * bytes needs nothing; one holding anything else was written since, so it
       * is left, and so is the backup, which then holds the repair's only copy.
       * A backup that names no worktree may be another worktree's (the ref is
       * shared by every worktree of a repo), so nothing is restored from it.
       * Returns what a person must settle; an empty list means the ref is spent.
       */
      const restoreBackup = (dir: string): string[] => {
        const commit = gitIn(dir, ["rev-parse", "--verify", "-q", REF]).stdout.trim();
        if (commit === "") return [];
        const backup = gitIn(dir, ["rev-parse", "--verify", "-q", `${commit}^{tree}`]).stdout.trim();
        if (backup === "") return [`${REF} in ${dir} has no readable worktree tree`];
        const msg = (gitIn(dir, ["log", "-1", "--format=%B", commit]).stdout ?? "").split("\n");
        const field = (k: string): string[] => msg.filter((l) => l.startsWith(k)).map((l) => l.slice(k.length).trim());
        const by = field(MARK)[0];
        const reviewed = field(REVIEWED)[0];
        const deleteBackup = `git -C ${dir} update-ref -d ${REF} ${commit}`;
        const keep = `inspect it (git -C ${dir} show ${commit}), then delete it (${deleteBackup})`;
        if (by === undefined || !reviewed)
          return [
            `${REF} in ${dir} names no worktree, so it may be another worktree's; nothing was restored from it: ${keep}`,
          ];
        if (by !== dir) {
          warn(`implement-audit: ${REF} in ${dir} was saved by the worktree ${by}; left for it`);
          return [];
        }
        let swappedPaths: string[];
        try {
          swappedPaths = field(PATH).map((x) => JSON.parse(x) as string);
        } catch {
          return [`${REF} in ${dir} lists a path that cannot be read; nothing was restored from it: ${keep}`];
        }
        const paths: string[] = [];
        const changed: string[] = [];
        for (const q of swappedPaths) {
          if (linkedParent(dir, q)) changed.push(q);
          else if (diskIs(dir, q, backup)) continue;
          else if (diskIs(dir, q, reviewed)) paths.push(q);
          else changed.push(q);
        }
        if (!checkout(dir, backup, paths) || paths.some((q) => !diskIs(dir, q, backup)))
          return [`an interrupted proof left the fixed code out of ${dir}; restore it from ${REF}`];
        if (paths.length > 0)
          warn(
            `implement-audit: restored the fixed code an interrupted proof had left out (${paths.length} path(s)${dir === repo ? "" : ` in ${dir}`})`,
          );
        if (changed.length > 0)
          return [
            `${changed.join(", ")} changed after the interrupted proof in ${dir} (or a folder on its path is now a symlink), so its fixed version stays in ${REF} (git -C ${dir} show ${commit}:<path>); bring the repair back by hand, then delete the ref (${deleteBackup}) and prove again`,
          ];
        return gitIn(dir, ["update-ref", "-d", REF, commit]).status === 0
          ? []
          : [`could not clear the recovered backup in ${dir} because ${REF} changed or could not be written`];
      };
      const state = loadOrFail(owner);
      const rs = state.repos[repo];
      // Every repo is restored that can be before any is refused, so one
      // conflict never strands another repo's repair.
      const unsettled = [
        repo,
        ...[rs?.receipt, rs?.last].flatMap((x) => [
          ...Object.keys(x?.companionTrees ?? {}),
          ...Object.keys(x?.otherTrees ?? {}),
        ]),
      ]
        .filter((root, i, all) => all.indexOf(root) === i && existsSync(root))
        .flatMap(restoreBackup);
      if (unsettled.length > 0) return refuse(unsettled.join("; "));
      // A refused closing round leaves its attempt incomplete; the round before it is the review.
      const r = rs?.receipt?.status === "complete" ? rs.receipt : rs?.last?.status === "complete" ? rs.last : undefined;
      if (!rs || !r) return refuse("no completed review to prove the last fix against");
      // A build loop and a merge loop end alike; the
      // refusal names the step code-review.ts names in the same state.
      const spent = readSpend(repo, r.bucket);
      if (spent === null) return refuse("no round counter is kept without a review owner, so there is no loop to end");
      if ("unknown" in spent || !spent.final)
        return refuse(`prove runs after the final review; ${nextLoopStep(spent, r.bucket, roundCeiling())}`);
      const early = (spent.closing ?? 0) < CLOSING_ROUNDS;
      const open = r.blocking ?? [];
      if (open.length === 0) return refuse("no finding is open, so there is no fix to prove");
      const ids = new Set(open.map(findingId));
      const missing = [...ids].filter((id) => !tests.has(id));
      if (missing.length > 0) return refuse(`no test names ${missing.join(", ")}`);
      const stray = [...tests.keys()].filter((id) => !ids.has(id));
      if (stray.length > 0) return refuse(`${stray.join(", ")} is not an open finding`);
      const coverage = (): Coverage => {
        let c: Coverage;
        try {
          c = coverageNow(repo, rs.base, rs.report);
        } catch (e) {
          return refuse(`${(e as Error).message} — the fix cannot be bound to its content`);
        }
        if (c.problems.length > 0) return refuse(c.problems.join("; "));
        return c;
      };
      // Only the open findings and the files the fix moved, in this repo or a
      // declared companion, may stand between this receipt and approval: an
      // unchecked item, a gap, a changed declaration or another repo's change
      // is more than a last fix.
      const before = coverage();
      const others = receiptReasons({ ...r, blocking: [], covered: before.covered }, before, rs.scope);
      if (others.length > 0) return refuse(`more than the last fix is unapproved: ${others.join("; ")}`);
      const nowTree = snapshotOf(repo);
      if (nowTree === null) return refuse("the worktree could not be snapshotted");
      const moved = gitZ(repo, ["diff", "-z", "--no-renames", "--name-only", r.tree, nowTree]).sort();
      const movedSet = new Set(moved);
      // A moved test or record is kept as it is for the red run, so the new
      // regression test is there to fail; it is not the fix. The exception is
      // the file an open finding names, by its spot or a cause it names: a
      // defect in a guard or a checker is fixed there, and that file is the
      // fix (a guard in a test file, or a checker a spec keeps as a record).
      // It is matched as the named-file check below matches.
      const isTest = (q: string): boolean =>
        /(^|\/)(tests?|__tests__)\//.test(q) || /\.(test|spec)\.[A-Za-z0-9]+$/.test(q);
      const named = open.flatMap((b) => {
        const at = spotOf(b)?.file.replace(/^\.\//, "");
        return [...(at ? [at] : []), ...causesOf(b)];
      });
      const isNamed = (key: string): boolean => {
        const one = new Set([key]);
        return named.some((n) => asKeyIn(n, one) === key);
      };
      /** The test and record files let into the fix set because a finding names them, as `code` labels them. */
      const letIn = new Set<string>();
      // ── What the trunk brought in is not the fix ──
      // A file a trunk merge brought in is another session's landed, reviewed
      // work: it is neither put back nor called unreviewed. It is told by what the trunk itself changed between the
      // merge-base the reviewed code had (from the receipt's HEAD) and the one
      // the branch has now. Asking instead whether the branch differs from the
      // trunk called a repair back to the trunk's exact bytes merged work, and a
      // fix to a file a merge brought in needs the same rule
      // whichever way its bytes fall. A file both the trunk and this loop changed
      // is the fix; its reviewed bytes are the reviewed code with the trunk's
      // change applied, so the red run removes only the repair.
      const own = new Map<string, Set<string>>();
      const ownOf = (dir: string): Set<string> => {
        let set = own.get(dir);
        if (!set) {
          set = new Set(changedSince(dir, branchBase(dir, "")));
          own.set(dir, set);
        }
        return set;
      };
      const located = (k: string): { dir: string; path: string } | null => {
        const at = k.indexOf("::");
        if (at >= 0) return { dir: k.slice(0, at), path: k.slice(at + 2) };
        if (!isAbsolute(k)) return null;
        const top = gitLine(dirname(k), ["rev-parse", "--show-toplevel"]);
        return top ? { dir: top, path: relative(top, k) } : null;
      };
      interface Side {
        dir: string;
        label: (q: string) => string;
        reviewed: string;
        now: string;
        head: string | undefined;
        /** MERGE_HEAD staged when the review read this side, if any. */
        staged: string | undefined;
        code: string[];
        /** The reviewed entry of a file the trunk also changed ("<mode> <oid>"), or null for none. */
        rebuilt: Map<string, string | null>;
      }
      const merged: string[] = [];
      const sideBases = new Map<string, { then: string; now: string }>();
      // A merge staged when the review read the code was part of what it read,
      // so its incoming side counts toward the reviewed merge-base.
      const trunkSince = (
        dir: string,
        head: string | undefined,
        staged: string | undefined,
      ): Set<string> | "none" | null => {
        const trunk = TRUNK_REFS.find((ref) => gitLine(dir, ["rev-parse", "--verify", "-q", ref]) !== null);
        if (!trunk) return "none";
        const then = head ? gitLine(dir, ["merge-base", trunk, head, ...(staged ? [staged] : [])]) : null;
        if (!then) return null;
        const now = branchBase(dir, "");
        sideBases.set(dir, { then, now });
        return new Set(then === now ? [] : gitZ(dir, ["diff", "-z", "--no-renames", "--name-only", then, now]));
      };
      const classify = (side: Side, paths: string[]): string | null => {
        const trunk = trunkSince(side.dir, side.head, side.staged);
        for (const q of paths) {
          if (isTest(q) || isRecord(q, isWorkbench(side.dir))) {
            if (!isNamed(side.label(q))) continue;
            letIn.add(side.label(q));
          }
          if (trunk === null) {
            // A receipt from before reviews recorded HEAD: what this branch changed is its own.
            if (ownOf(side.dir).has(q)) side.code.push(q);
            else merged.push(side.label(q));
            continue;
          }
          if (trunk === "none" || !trunk.has(q)) {
            side.code.push(q);
            continue;
          }
          // Mode and bytes are merged alike, so a trunk change to either is
          // kept in the rebuilt file (an executable bit the trunk added is not
          // a failure the repair cured).
          const { then, now } = sideBases.get(side.dir) as { then: string; now: string };
          const mine = entry(side.dir, side.reviewed, q);
          const base = entry(side.dir, then, q);
          const theirs = entry(side.dir, now, q);
          const collide = `${side.label(q)}: the trunk's change to it conflicts with the reviewed code, so the reviewed bytes cannot be rebuilt to prove the fix`;
          let expected: string | null;
          if (mine === base) expected = theirs;
          else if (theirs === base || mine === theirs) expected = mine;
          else {
            if (!mine || !base || !theirs) return collide;
            const [mm, mo] = mine.split(" ") as [string, string];
            const [bm, bo] = base.split(" ") as [string, string];
            const [tm, to] = theirs.split(" ") as [string, string];
            const mode = mm === bm ? tm : tm === bm || tm === mm ? mm : null;
            if (mode === null) return collide;
            let oid: string;
            if (mo === bo) oid = to;
            else if (to === bo || mo === to) oid = mo;
            else {
              const m = mergeBlobs(side.dir, mo, bo, to);
              const w =
                m !== null
                  ? spawnSync("git", ["-C", side.dir, "hash-object", "-w", "--stdin"], { input: m, encoding: "utf8" })
                  : null;
              if (!w || w.status !== 0) return collide;
              oid = w.stdout.trim();
            }
            expected = `${mode} ${oid}`;
          }
          if (expected === entry(side.dir, side.now, q)) merged.push(side.label(q));
          else {
            side.code.push(q);
            side.rebuilt.set(q, expected);
          }
        }
        return null;
      };
      const sides: Side[] = [
        {
          dir: repo,
          label: (q) => q,
          reviewed: r.tree,
          now: nowTree,
          head: r.head,
          staged: r.mergeHead,
          code: [],
          rebuilt: new Map(),
        },
      ];
      const companionMoved = new Map<string, string[]>();
      const foreign: string[] = [];
      for (const k of [...new Set([...Object.keys(before.covered), ...Object.keys(r.covered)])]) {
        if (before.covered[k] === r.covered[k] || movedSet.has(k)) continue;
        const at = k.indexOf("::");
        const root = at >= 0 ? k.slice(0, at) : "";
        if (root !== "" && r.companionTrees?.[root]) {
          companionMoved.set(root, [...(companionMoved.get(root) ?? []), k.slice(at + 2)]);
          continue;
        }
        const loc = located(k);
        if (loc && existsSync(loc.dir) && !ownOf(loc.dir).has(loc.path)) merged.push(k);
        else foreign.push(k);
      }
      if (foreign.length > 0) return refuse(`the fix moved more than this repo's files: ${foreign.join(", ")}`);
      // A companion's record is covered by its presence alone, so a named one
      // that changed is found by its bytes, the reviewed companion tree against
      // the one now. A companion test file is found only when declared:
      // an undeclared one is bound to no receipt, so a proof could not hold it.
      const companionNow = new Map<string, string>();
      for (const [root, reviewed] of Object.entries(r.companionTrees ?? {})) {
        const paths = named.flatMap((n) => {
          if (n.startsWith(`${root}::`)) return [n.slice(root.length + 2)];
          return isAbsolute(n) && n.startsWith(`${root}/`) ? [relative(root, n)] : [];
        });
        const wanted = [...new Set(paths)].filter(
          (q) => isRecord(q, isWorkbench(root)) && !(companionMoved.get(root) ?? []).includes(q),
        );
        if (wanted.length === 0) continue;
        const now = snapshotOf(root);
        if (now === null) return refuse(`the declared companion ${root} could not be snapshotted`);
        companionNow.set(root, now);
        for (const q of wanted)
          if (entry(root, reviewed, q) !== entry(root, now, q))
            companionMoved.set(root, [...(companionMoved.get(root) ?? []), q]);
      }
      const primaryWhy = classify(sides[0] as Side, moved);
      if (primaryWhy) return refuse(primaryWhy);
      // Another worktree of the build an open finding names is proved there too:
      // everything that changed since the last review read it. One that
      // is also a declared companion is one side, from that same reading.
      const namedRoots = new Set(open.flatMap((b) => otherRepoKeys(b, r.covered).map((k) => splitKey(k)?.root)));
      const elsewhere = new Map(
        Object.entries(r.otherTrees ?? {}).filter(([root]) => namedRoots.has(root) && existsSync(root)),
      );
      for (const [root, was] of elsewhere) {
        const now = companionNow.get(root) ?? snapshotOf(root);
        if (now === null) return refuse(`the worktree ${root} an open finding names could not be snapshotted`);
        companionNow.set(root, now);
        const paths = gitZ(root, ["diff", "-z", "--no-renames", "--name-only", was.tree, now]);
        if (paths.length > 0) companionMoved.set(root, [...new Set([...(companionMoved.get(root) ?? []), ...paths])]);
      }
      // A declared companion's moved files are proved there, the same way.
      for (const [root, paths] of companionMoved) {
        const now = companionNow.get(root) ?? snapshotOf(root);
        if (now === null) return refuse(`the declared companion ${root} could not be snapshotted`);
        const was = elsewhere.get(root);
        sides.push({
          dir: root,
          label: (q) => `${root}::${q}`,
          reviewed: was?.tree ?? (r.companionTrees?.[root] as string),
          now,
          head: was ? was.head : r.companionHeads?.[root],
          staged: was ? was.mergeHead : r.companionMergeHeads?.[root],
          code: [],
          rebuilt: new Map(),
        });
        const side = sides.at(-1) as Side;
        const why = classify(side, paths.sort());
        if (why) return refuse(why);
        const extra = side.code
          .map(side.label)
          .filter(
            (k) =>
              Object.hasOwn(r.covered, k) &&
              !isNamed(k) &&
              !named.some((n) => n === join(root, splitKey(k)?.path ?? "")),
          );
        if (extra.length > 0)
          return refuse(
            `more than the last fix changed: a declared companion's change no open finding names: ${extra.join(", ")}`,
          );
      }
      const code = sides.flatMap((s) => s.code.map(s.label));
      if (code.length === 0) return refuse("no code changed since the last review, so there is no fix to prove");
      if (early && (open.length !== 1 || code.length !== 1))
        return refuse(
          `early proof needs one open finding and one changed source file; ${nextLoopStep(spent, r.bucket, roundCeiling())}`,
        );
      // With the closing rounds spent no review follows this proof.
      if (!early) {
        const checks = closeChecks(repo);
        if ("unknown" in checks)
          warn(
            `implement-audit: the close's checks could not be read (${checks.unknown}); the proof runs without them`,
          );
        else if (!checks.ok)
          return refuse(
            `no review follows this proof, and the close's checks have not passed on this content: ${checks.lines.join("; ")}. Next: ${closeChecksStep(checks.thread)}, then prove again`,
          );
      }
      // Each fix touches the file its finding names, or the changed file it says
      // caused a break in an untouched caller, so its test fails for that code.
      const codeSet = new Set(code);
      for (const b of open) {
        const at = spotOf(b)?.file.replace(/^\.\//, "");
        if (!at || ![at, ...causesOf(b)].some((f) => codeSet.has(asKeyIn(f, codeSet))))
          return refuse(`${findingId(b)}: the fix does not change the file the finding names (${at ?? "none"})`);
      }
      const ownFiles = (b: string): string[] =>
        [spotOf(b)?.file.replace(/^\.\//, "") ?? "", ...causesOf(b)]
          .map((f) => asKeyIn(f, codeSet))
          .filter((f): f is string => typeof f === "string" && codeSet.has(f));
      /** The pairs of open findings whose fixes are in one file. */
      const sharing = open.flatMap((a, i) => {
        const own = new Set(ownFiles(a));
        return open.slice(i + 1).flatMap((b) => (ownFiles(b).some((q) => own.has(q)) ? [[a, b] as const] : []));
      });
      const runTest = (cmd: string): number | null =>
        spawnSync("bash", ["-c", cmd], { cwd: repo, stdio: ["ignore", "ignore", "ignore"], timeout: 30 * 60 * 1000 })
          .status;
      /** The reviewed tree with each rebuilt file's reviewed bytes in place. */
      const reviewedTree = (s: Side): string | null => {
        if (s.rebuilt.size === 0) return s.reviewed;
        const idx = join(tmpdir(), `prove-reviewed-${process.pid}-${Math.random().toString(16).slice(2)}`);
        try {
          const env = { ...process.env, GIT_INDEX_FILE: idx };
          if (gitIn(s.dir, ["read-tree", s.reviewed], env).status !== 0) return null;
          for (const [q, e] of s.rebuilt) {
            const args =
              e === null
                ? ["update-index", "--force-remove", "--", q]
                : ["update-index", "--add", "--cacheinfo", e.replace(" ", ",") + `,${q}`];
            if (gitIn(s.dir, args, env).status !== 0) return null;
          }
          const w = gitIn(s.dir, ["write-tree"], env);
          return w.status === 0 ? w.stdout.trim() : null;
        } finally {
          rmSync(idx, { force: true });
        }
      };
      // The reviewed code put back in each repo the fix touched, the tests and
      // records no finding names kept; then the fix. Each fixed tree is saved
      // under a ref first, naming its worktree, so an interrupted proof is
      // undone by the next one.
      const swapped = sides.filter((s) => s.code.length > 0);
      const trees = new Map<Side, string>();
      for (const s of swapped) {
        const tree = reviewedTree(s);
        if (tree === null) return refuse("the reviewed code could not be rebuilt");
        trees.set(s, tree);
      }
      const saved = new Map<Side, string>();
      const unsave = (): void => {
        for (const [s, commit] of saved) gitIn(s.dir, ["update-ref", "-d", REF, commit]);
      };
      for (const s of swapped) {
        if (gitIn(s.dir, ["rev-parse", "--verify", "-q", REF]).stdout.trim() !== "") {
          unsave();
          return refuse(
            `${REF} in ${s.dir} holds another worktree's interrupted proof; prove again once it is restored`,
          );
        }
        const commit = gitIn(s.dir, [
          "commit-tree",
          s.now,
          "-m",
          [
            "prove: the fixed tree",
            "",
            `${MARK}${s.dir}`,
            `${REVIEWED}${trees.get(s)}`,
            ...s.code.map((q) => `${PATH}${JSON.stringify(q)}`),
          ].join("\n"),
        ]).stdout.trim();
        if (commit === "" || gitIn(s.dir, ["update-ref", REF, commit, "0".repeat(commit.length)]).status !== 0) {
          unsave();
          return refuse("the fixed tree could not be saved before the proof");
        }
        saved.set(s, commit);
      }
      // Which fix files hold the reviewed code on disk now, by label. A swap
      // writes only over the bytes the last one left, so an edit made while a
      // test runs is never overwritten.
      const reviewedNow = new Set<string>();
      const swap = (want: Set<string>): string | undefined => {
        for (const s of swapped) {
          const reviewed = trees.get(s) as string;
          const moves = s.code.filter((q) => want.has(s.label(q)) !== reviewedNow.has(s.label(q)));
          const edited = moves.filter((q) => !diskIs(s.dir, q, reviewedNow.has(s.label(q)) ? reviewed : s.now));
          if (edited.length > 0) return `${edited.map(s.label).join(", ")} changed while the proof ran; prove again`;
          for (const toReviewed of [true, false]) {
            const group = moves.filter((q) => want.has(s.label(q)) === toReviewed);
            // Marked first: a checkout that fails part way may have written some.
            if (toReviewed) for (const q of group) reviewedNow.add(s.label(q));
            if (group.length > 0 && !checkout(s.dir, toReviewed ? reviewed : s.now, group))
              return "the reviewed code could not be put back";
            if (!toReviewed) for (const q of group) reviewedNow.delete(s.label(q));
          }
        }
      };
      // The shell's own exits for a command it could not start, or one a signal
      // ended (128 + its number, 64 at most): no test failed.
      const notStarted = (st: number | null): boolean =>
        st === 126 || st === 127 || (typeof st === "number" && st > 128 && st <= 192);
      const couldNotRun = (id: string, st: number | null): string =>
        `${id}: its test could not run on the reviewed code (exit ${st}): ${tests.get(id)}`;
      const failed = new Set<string>();
      const testBothTrees = (): string | undefined => {
        for (const [id, cmd] of tests)
          if (runTest(cmd) !== 0) return `${id}: its test does not pass on the fixed code: ${cmd}`;
        const why = swap(codeSet);
        if (why) return why;
        // A test the shell could not finish (a signal, the time limit) proves
        // nothing, and neither does one it could not start.
        for (const [id, cmd] of tests) {
          const st = runTest(cmd);
          if (notStarted(st)) return couldNotRun(id, st);
          if (typeof st === "number" && st !== 0) failed.add(id);
        }
        // Two findings can name one suite, and one real fix then fails it for
        // both: each is run again with only the files its own finding names put
        // back, so a fix that does nothing is not carried by another's.
        if (open.length < 2 || failed.size < tests.size) return;
        for (const b of open) {
          const id = findingId(b);
          const moved = swap(new Set(ownFiles(b)));
          if (moved) return moved;
          const st = runTest(tests.get(id) as string);
          if (notStarted(st)) return couldNotRun(id, st);
          if (typeof st !== "number" || st === 0) failed.delete(id);
        }
        if (failed.size < tests.size) return;
        return swap(new Set()) ?? tellApart();
      };
      /**
       * Put back by file, one repair in a file two findings name fails a test
       * for both. So each change in their files is put back alone, and a pair
       * whose tests fail on the very same changes is refused: nothing shows
       * that more than one of them was fixed.
       */
      const tellApart = (): string | undefined => {
        const asked = [...new Set(sharing.flat())];
        const files = new Set(asked.flatMap(ownFiles));
        // Whether each change fails a finding's test; null when that run says nothing.
        const fails = new Map(asked.map((b) => [b, [] as (boolean | null)[]]));
        for (const s of swapped)
          for (const q of s.code.filter((x) => files.has(s.label(x))))
            for (const partial of eachChangeBack(s.dir, trees.get(s) as string, s.now, q)) {
              if (!diskIs(s.dir, q, s.now)) return `${s.label(q)} changed while the proof ran; prove again`;
              if (!checkout(s.dir, partial, [q])) return "the reviewed code could not be put back";
              const ran = new Map<string, number | null>();
              for (const b of asked) {
                const cmd = tests.get(findingId(b)) as string;
                const st = ran.has(cmd) ? (ran.get(cmd) as number | null) : runTest(cmd);
                ran.set(cmd, st);
                fails.get(b)?.push(notStarted(st) || st === null ? null : st !== 0);
              }
              if (!diskIs(s.dir, q, partial)) return `${s.label(q)} changed while the proof ran; prove again`;
              if (!checkout(s.dir, s.now, [q])) return "the fixed code could not be put back";
            }
        for (const [a, b] of sharing)
          if (!fails.get(a)?.some((x, i) => x !== null && fails.get(b)?.[i] === !x))
            return `${findingId(a)}, ${findingId(b)}: their tests fail on the same changes, so one fix could pass for both; give each a test of its own bug, and keep an unchanged line between the two fixes`;
      };
      let proofFailure: string | undefined;
      let recoveryFailure: string | undefined;
      try {
        proofFailure = testBothTrees();
      } finally {
        for (const [s, commit] of saved) {
          // Only a file still holding the reviewed bytes is put back to the fix.
          // One holding anything else was written while a test ran: it is left,
          // and so is the backup, which then holds the fix's only copy.
          const moved = s.code.filter((q) => !diskIs(s.dir, q, s.now));
          const back = moved.filter((q) => reviewedNow.has(s.label(q)) && diskIs(s.dir, q, trees.get(s) as string));
          const edited = moved.filter((q) => !back.includes(q));
          const put = back.length === 0 || checkout(s.dir, s.now, back);
          if (edited.length > 0)
            recoveryFailure ??= `${edited.map(s.label).join(", ")} changed while the proof ran and was left as it is; the fix's backup is kept in ${REF}: read it with git -C ${s.dir} show ${REF}:<path>, then delete it (git -C ${s.dir} update-ref -d ${REF} ${commit})`;
          else if (!put || (proofFailure === undefined && snapshotOf(s.dir) !== s.now))
            recoveryFailure ??= `the worktree ${s.dir} no longer matches the fixed code; its backup is kept in ${REF}`;
          else if (gitIn(s.dir, ["update-ref", "-d", REF, commit]).status !== 0)
            recoveryFailure ??= `could not clear the backup in ${s.dir} because ${REF} changed or could not be written`;
        }
      }
      if (recoveryFailure) return refuse(recoveryFailure);
      if (proofFailure) return refuse(proofFailure);
      const passing = [...tests.keys()].filter((id) => !failed.has(id));
      // A regression test written inside a named test file is put back with
      // that file, so it cannot fail; say so where that may be why.
      const namedIn = code.filter((q) => letIn.has(q));
      if (passing.length > 0)
        return refuse(
          `${passing.join(", ")}: its test does not fail on the reviewed code, so it does not prove the fix` +
            (namedIn.length > 0
              ? `; the red run puts back every file of the fix set (${code.join(", ")}), ${namedIn.join(", ")} included because a finding names it, so the regression test must live outside every file of the fix set`
              : "") +
            (early ? `; ${nextLoopStep(spent, r.bucket, roundCeiling())}` : ""),
        );
      const cov = coverage();
      if (JSON.stringify(cov.covered) !== JSON.stringify(before.covered) || cov.block !== before.block)
        return refuse("the content changed while the proof ran; prove again");
      const at = new Date().toISOString();
      // The proof approves what is there now, a merge it called MERGED
      // included, so the receipt records the heads and companion trees of now:
      // a later edit must not read that merge as new.
      const companionTreesNow: Record<string, string> = { ...(r.companionTrees ?? {}) };
      const companionHeadsNow: Record<string, string> = { ...(r.companionHeads ?? {}) };
      for (const root of Object.keys(r.companionTrees ?? {})) {
        const t = sides.find((s) => s.dir === root)?.now ?? snapshotOf(root);
        if (t) companionTreesNow[root] = t;
        const h = gitLine(root, ["rev-parse", "--verify", "HEAD"]);
        if (h) companionHeadsNow[root] = h;
      }
      const proven: Receipt = {
        ...r,
        tree: nowTree,
        ...(cov.head ? { head: cov.head } : {}),
        mergeHead: cov.mergeHead ?? undefined,
        companionTrees: companionTreesNow,
        companionHeads: companionHeadsNow,
        companionMergeHeads: mergeHeadsOf(Object.keys(r.companionTrees ?? {})),
        otherTrees: undefined,
        otherUnread: undefined,
        blocking: [],
        covered: cov.covered,
        block: cov.block,
        gaps: [],
        finishedAt: at,
        approved: true,
        proven: { at, tests: Object.fromEntries(tests), findings: open, unreviewed: code, merged },
      };
      rs.last = r;
      rs.receipt = proven;
      rs.approvedReceipt = proven;
      // A proof approves the merge it ends, as a clean review does (finish), so
      // a later real merge opens an integration of its own.
      if (rs.integration) rs.integration.complete = true;
      recordOrExit(owner, repo, rs);
      for (const [id, cmd] of tests) say(`PROVEN: ${id} — fails on the reviewed code, passes now: ${cmd}`);
      for (const q of code) say(`UNREVIEWED: ${q}`);
      for (const q of merged) say(`MERGED: ${q} — landed on the trunk by another session`);
      say("APPROVED=1");
      return;
    }
    case "check": {
      const { f, rest } = flags(argv, ["--owner"]);
      const owner = f["--owner"] ?? "";
      if (owner === "" || rest.length === 0) usageExit("check needs --owner <id> and at least one worktree");
      const read = readState(owner);
      const corrupt = "corrupt" in read ? read.corrupt : null;
      const state = "state" in read ? read.state : null;
      const changeOf = (wt: string): { wt: string; changed: string[] | null; err?: string } => {
        try {
          // An unreadable change is a refusal, never a pass; verify.ts and land.ts fetch first.
          return { wt, changed: changeToLand(wt, state?.repos[canonicalRepo(wt)]?.base ?? "") };
        } catch (e) {
          return { wt, changed: null, err: (e as Error).message };
        }
      };
      const rows = rest.map(changeOf);
      const why: string[] = [];
      for (const row of rows) {
        const repo = canonicalRepo(row.wt);
        const rs = state?.repos[repo];
        if (row.changed === null) {
          why.push(`review: ${row.wt}: ${row.err}`);
          continue;
        }
        // Nothing but records differs from the trunk: there is no source left
        // to land unreviewed, whatever was registered (a landed branch, a retry).
        const wb = isWorkbench(row.wt);
        if (row.changed.every((p) => isRecord(p, wb))) {
          // An open finding in another worktree of the build is no part of this
          // change: it holds while its file is still in that one's, and
          // one whose file could not be matched holds until a round judges it.
          // A landing since its review ended both.
          const latest = rs?.receipt?.status === "complete" ? rs.receipt : rs?.last;
          const theirs = otherRepoFindings(latest);
          const ended =
            theirs.length > 0 && (latest?.epoch !== rs?.landedAt || uncountedLanding(owner, repo, rs) !== null);
          for (const b of ended ? [] : theirs) {
            const at = otherRepoKeys(b, latest?.covered ?? {});
            const holds =
              KEPT_OPEN.test(b) ||
              at.some((k) => {
                const at = splitKey(k);
                if (!at || confirmedGone(at.root)) return false;
                const there = rows.find((x) => canonicalRepo(x.wt) === at.root) ?? changeOf(at.root);
                // A change that cannot be read may still hold the file.
                return there.changed === null || there.changed.includes(at.path);
              });
            if (holds)
              why.push(`review: ${row.wt}: an open finding is in another worktree of this build: ${findingId(b)} ${b}`);
          }
          continue;
        }
        // Every thread's reviewed code needs a receipt, whether or not it ran
        // /implement; a registered audit keeps the repo owed after its paths revert.
        const src = row.changed.filter((p) => needsReview(p, wb));
        if (!rs?.required && src.length === 0) continue;
        if (corrupt !== null) {
          why.push(`review: ${row.wt}: ${corrupt}`);
          continue;
        }
        if (!rs) {
          why.push(
            `review: ${row.wt}: no review receipt for changed source (${src.slice(0, 5).join(", ")}) — run /implement-audit, or land under the user's "Land without review" waiver`,
          );
          continue;
        }
        let v: ReturnType<typeof validity>;
        try {
          v = validity(rs, coverageNow(row.wt, rs.base, rs.report), rs.scope, repo);
        } catch (e) {
          v = { why: [(e as Error).message] };
        }
        if ("ok" in v) say(`review: ${row.wt}: receipt from ${byWhom(v.ok)} covers this content`);
        else for (const w of v.why) why.push(`review: ${row.wt}: ${w}`);
      }
      if (why.length > 0) {
        for (const w of why) warn(w);
        exit(1);
      }
      return;
    }
    default:
      usageExit(verb ? `unknown verb ${verb}` : "a verb is required");
  }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  await runToExit(main);
}

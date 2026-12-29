// handoff-note.ts — the note a long /implement row hands from one T3 thread to
// the next, and the readers that depend on it. Contextium ships the note's form
// and its readers; nothing here opens the next thread, so a workbench has a note
// only when a tool of the user's own writes one with newNote and writeNote.
//
// WHY A NOTE AT ALL. A row that outgrows one thread's context can continue
// in a fresh thread on the SAME worktree, so the checkout's edits carry over by
// themselves. What does not carry over is what only the old thread knew: the
// phase it reached, the open review findings, which thread owns the row now,
// and which thread owns the review allowance. This note holds exactly that.
//
// WHERE. In the linked worktree's private git dir (`git rev-parse
// --absolute-git-dir`, `.git/worktrees/<name>/` of the shared checkout): it
// stays with the checkout across threads, and it is outside the tree, so it
// never shows in `git status`, a review snapshot, an E2E fingerprint or a
// close's commit.
//
// WHO WRITES IT. The tool that hands the row on, under withNoteLock: the predecessor until it
// transfers the row, the candidate only to publish its readiness, the owner
// after that. Every other reader here is read-only:
//   - thread.ts      answers the note's owner for a path two threads share
//   - verify.ts and land.ts  ask auditOwnerFor() whose review receipt to read
//
// One owner per note is the whole rule: every other thread it names is a
// retired predecessor, a revoked candidate, or a candidate that is the same
// reservation as the owner until the owner hands over.
//
// peers:
//   .agents/skills/implement/scripts/handoff-note.test.ts
//   .agents/skills/close/scripts/thread.ts             (owner of a shared path)
//   .agents/skills/close/scripts/verify.ts, land.ts    (audit owner for the receipt)

import { spawnSync } from "node:child_process";
import { closeSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";

export const NOTE_NAME = "workbench-handoff.json";
export const NOTE_VERSION = 1;

export type AttemptState = "starting" | "ready" | "transferred" | "revoked";
const ATTEMPT_STATES = new Set<AttemptState>(["starting", "ready", "transferred", "revoked"]);

/** One try at handing the row to a fresh thread, keyed by that thread's id. */
export interface Attempt {
  id: string;
  state: AttemptState;
  /** When the state last changed. */
  at: string;
  /** Why it was revoked. */
  reason?: string;
}

/** Where the row stands, written by the thread that hands it on. */
export interface Progress {
  /** The last phase completed (`3`, `4.5`, `3 after T006`). */
  phase: string;
  lastTask: string | null;
  /** The next action, in one line. */
  next: string;
  /** The remaining checklist, open findings with their ids, evidence paths. */
  notes: string;
  /** What the user still has to see or decide in the thread handing on, or null. Absent in an older note. */
  owed?: string | null;
}

export interface SettleState {
  /** Absent on legacy self-waiters and revoked candidates. Ownership commits before retirement. */
  transfer?: {
    successor: string;
    readyAt: string;
    at: string;
    retired: boolean;
    /** The T3 turn that handed on. Only a check in that same turn may ask for the settle again. */
    run?: string;
    /** The settle was accepted: never ask again. */
    asked?: boolean;
  };
  state: "pending" | "settled" | "failed";
  tries: number;
  error?: string;
}

/** A close-ledger row (`wt shared branch`), as write-root.sh writes it. */
export interface Satellite {
  wt: string;
  shared: string;
  branch: string;
}

export interface HandoffNote {
  version: 1;
  /** The project folder, repo-relative (`projects/web/2026-01-10_x`). */
  project: string;
  /** The roadmap row, as the row names it (`R2`). */
  row: string;
  /** The worktree's real path. */
  worktree: string;
  branch: string;
  /** The thread whose review rounds and receipt the whole row uses. */
  auditOwner: string;
  /** The one thread that may edit the row. */
  owner: string;
  /** Retired predecessors, oldest first. */
  lineage: string[];
  attempt: Attempt | null;
  progress: Progress | null;
  /** Each retired thread's settle (a predecessor, or a revoked candidate), by its id. */
  settle: Record<string, SettleState>;
  /** Close-ledger rows moved from the predecessors to the owner. */
  satellites: Satellite[];
  satellitesMoved: boolean;
  /** The predecessors' held close (land.ts's `held`, `landed`, `live-owed`, …) merged into the owner's; absent in an older note, read as not yet adopted. */
  holdAdopted?: boolean;
  /** Predecessors whose held close a later predecessor already adopted (and may since have cleared): the next adoption reads only the threads after them. Absent in an older note, read as none. */
  holdAbsorbed?: string[];
  /** Candidates whose attempt was revoked; none may ever own the row. */
  revoked: string[];
  updatedAt: string;
}

export function newNote(o: {
  project: string;
  row: string;
  worktree: string;
  branch: string;
  owner: string;
  now: string;
}): HandoffNote {
  return {
    version: NOTE_VERSION,
    project: o.project,
    row: o.row,
    worktree: o.worktree,
    branch: o.branch,
    auditOwner: o.owner,
    owner: o.owner,
    lineage: [],
    attempt: null,
    progress: null,
    settle: {},
    satellites: [],
    satellitesMoved: true,
    revoked: [],
    updatedAt: o.now,
  };
}

/**
 * The worktree's private git dir: null when there is no checkout there (the
 * path is gone, or it is not in git), an error when git cannot answer — a
 * permission failure is not "no note", because a reader would then treat a
 * retired thread as one that never handed off.
 */
function gitDir(worktree: string): string | null | { error: string } {
  try {
    statSync(worktree);
  } catch (e) {
    // Gone is no checkout; any other failure (an unreadable parent) is not "no note".
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return { error: `cannot reach ${worktree}: ${(e as Error).message}` };
  }
  const r = spawnSync("git", ["-C", worktree, "rev-parse", "--absolute-git-dir"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const dir = r.status === 0 ? (r.stdout ?? "").trim() : "";
  if (dir !== "") return dir;
  const why = (r.stderr ?? "").trim() || `git exited ${r.status}`;
  if (/not a git repository/i.test(why)) return null;
  return { error: `cannot find the git dir of ${worktree}: ${why}` };
}

/** Where the note for this worktree lives, or null when it is not in git (or git cannot say). */
export function notePath(worktree: string): string | null {
  const dir = gitDir(worktree);
  return typeof dir === "string" ? `${dir}/${NOTE_NAME}` : null;
}

const str = (v: unknown) => typeof v === "string" && v !== "";
const strList = (v: unknown) => Array.isArray(v) && v.every(str);

/** The note, or why the text is not one. */
export function parseNote(text: string): HandoffNote | string {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return "handoff note is not JSON";
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return "handoff note is not an object";
  const n = v as Record<string, unknown>;
  if (n.version !== NOTE_VERSION) return `handoff note version ${String(n.version)} is not ${NOTE_VERSION}`;
  for (const k of ["project", "row", "worktree", "branch", "auditOwner", "owner", "updatedAt"])
    if (!str(n[k])) return `handoff note has no ${k}`;
  for (const k of ["lineage", "revoked"]) if (!strList(n[k])) return `handoff note ${k} is not a list of ids`;
  const a = n.attempt as Record<string, unknown> | null;
  if (a !== null && (typeof a !== "object" || !str(a.id) || !ATTEMPT_STATES.has(a.state as AttemptState) || !str(a.at)))
    return "handoff note attempt is malformed";
  const p = n.progress as Record<string, unknown> | null;
  if (p !== null && (typeof p !== "object" || !str(p.phase) || !str(p.next) || typeof p.notes !== "string"))
    return "handoff note progress is malformed";
  if (n.settle === null || typeof n.settle !== "object" || Array.isArray(n.settle))
    return "handoff note settle is malformed";
  if (!Array.isArray(n.satellites) || !n.satellites.every((s) => s && str(s.wt) && str(s.shared) && str(s.branch)))
    return "handoff note satellites are malformed";
  if (typeof n.satellitesMoved !== "boolean") return "handoff note satellitesMoved is malformed";
  if (n.holdAdopted !== undefined && typeof n.holdAdopted !== "boolean") return "handoff note holdAdopted is malformed";
  if (n.holdAbsorbed !== undefined && !strList(n.holdAbsorbed)) return "handoff note holdAbsorbed is not a list of ids";
  return n as unknown as HandoffNote;
}

/** The worktree's note: null when there is none, an error when it cannot be read. */
export function readNote(worktree: string): { note: HandoffNote | null } | { error: string } {
  const dir = gitDir(worktree);
  if (dir === null) return { note: null };
  if (typeof dir !== "string") return dir;
  const path = `${dir}/${NOTE_NAME}`;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { note: null };
    return { error: `cannot read ${path}: ${(e as Error).message}` };
  }
  const parsed = parseNote(text);
  return typeof parsed === "string" ? { error: `${path}: ${parsed}` } : { note: parsed };
}

/** Replace the note whole: a temporary file renamed over it, so a reader never sees half. */
export function writeNote(worktree: string, note: HandoffNote): void {
  const path = notePath(worktree);
  if (path === null) throw new Error(`${worktree} is not a git worktree; the handoff note has nowhere to go`);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(note, null, 2)}\n`);
  renameSync(tmp, path);
}

/** Whether the pid a lock names is no longer running (a crash left the lock). */
function holderGone(text: string): boolean {
  const pid = Number(text.trim());
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** A lock older than this was left by a process that died holding it. */
const STALE_LOCK_MS = 30_000;

/**
 * Run `fn` holding the note's lock: one read-modify-write at a time between the
 * predecessor and its candidate. Throws when the lock is not free within `waitMs`.
 */
export function withNoteLock<T>(worktree: string, fn: () => T, waitMs = 5_000): T {
  const path = notePath(worktree);
  if (path === null) throw new Error(`${worktree} is not a git worktree`);
  const lock = `${path}.lock`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > STALE_LOCK_MS || holderGone(readFileSync(lock, "utf8"))) {
          unlinkSync(lock);
          continue;
        }
      } catch {
        continue; // released between the open and the read
      }
      if (Date.now() >= deadline) throw new Error(`the handoff note lock ${lock} is held`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lock);
    } catch {
      // already broken as stale by another process
    }
  }
}

/** Every thread the note names that is not its owner: none of them may edit, build or be restarted. */
export function notOwners(note: HandoffNote): string[] {
  const ids = new Set([...note.lineage, ...note.revoked]);
  if (note.attempt) ids.add(note.attempt.id);
  ids.delete(note.owner);
  return [...ids];
}

/** Every thread that wrote the row, oldest first: the predecessors, then the owner. */
export function authorThreads(note: HandoffNote): string[] {
  return [...note.lineage.filter((id) => id !== note.owner), note.owner];
}

/** The note's owner for a worktree, or null with no readable note. */
export function noteOwnerOf(worktree: string): string | null {
  const r = readNote(worktree);
  return "note" in r && r.note ? r.note.owner : null;
}

/**
 * Whose review receipt a close by `tid` reads in `worktree`: the row's original
 * audit owner when the note names `tid` as the row's owner, else `tid` itself.
 */
export function auditOwnerFor(tid: string, worktree: string): string {
  const r = readNote(worktree);
  return "note" in r && r.note && r.note.owner === tid ? r.note.auditOwner : tid;
}

/**
 * The audit owner for a close by `tid` over its ledger worktrees: the row's
 * original audit owner when any of them holds a note naming `tid` as the row's
 * owner (the T3 worktree does; a satellite has none), else `tid`. One owner
 * for every repo the close lands, because the whole row was reviewed under it.
 */
export function rowAuditOwner(tid: string, worktrees: readonly string[]): string {
  for (const wt of worktrees) {
    const owner = auditOwnerFor(tid, wt);
    if (owner !== tid) return owner;
  }
  return tid;
}

/** Only the retired predecessor of the current, ready owner can finish this exit. */
export function transferFor(n: HandoffNote, me: string) {
  const entry = n.settle[me];
  const transfer = entry?.transfer;
  if (
    !transfer ||
    entry.state !== "pending" ||
    transfer.retired !== true ||
    transfer.successor !== n.owner ||
    n.attempt?.state !== "transferred" ||
    n.attempt.id !== n.owner ||
    n.lineage.at(-1) !== me ||
    n.lineage[0] !== n.auditOwner ||
    n.revoked.includes(n.owner) ||
    n.revoked.includes(me) ||
    n.lineage.includes(n.owner) ||
    !(Date.parse(transfer.readyAt) <= Date.parse(transfer.at))
  )
    return null;
  return transfer;
}

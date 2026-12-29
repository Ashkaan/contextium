// packages/file-lock — hold an exclusive (or, asked, a shared) flock(2) on a file for the length of a
// synchronous function, from a Node program.
//
// THE MECHANISM. Node has no flock binding, so `withLock` opens the file itself
// (`>` semantics: create + truncate, as bash's `9>path` did) and hands that
// descriptor to `flock -x 3` as the child's fd 3. A flock lock belongs to the
// OPEN FILE DESCRIPTION, which the child shares with this process, so it
// outlives the child and is held until this process closes the file or exits.
// The kernel releases it when the holder dies, however it dies, so a lock is
// never left behind by a killed process (a create-exclusive pid file is; that
// is why this is the repo's lock and not one).
//
// The descriptor is opened close-on-exec, as every `fs.openSync` descriptor
// is, so a child spawned inside `fn` does not inherit the lock unless the
// caller passes it on (through `onHeld`, so a killed wrapper leaves the lock
// with the action still running).
//
// NO flock(1). Stock macOS ships no `flock`. Where it cannot be run (not on
// PATH), the lock is a directory beside the file, `<path>.held`, made with
// mkdir (atomic on every filesystem) and holding the holder's pid; it is
// removed on release and when the process exits, and a lock whose pid is no
// longer running is taken over, so a killed holder never leaves it behind for
// good. A shared lock is exclusive there: slower, never unsafe.
//
// FAILURE. A lock that cannot be taken — the bounded wait ran out, `flock`
// could not be run, `flock` failed — throws a `LockError` naming the lock file,
// before `fn` runs; the caller decides whether that ends the program. A file
// that cannot be opened (its folder missing) throws the open's own error:
// creating the folder is the caller's business.
//
// WHERE A LOCK LIVES. Every writer of one record must open the same lock file,
// so a cross-process lock's path never comes from the temp folder: programs on
// one host start with different TMPDIRs, and two writers that build the path
// from it take two locks and can overwrite each other. A lock lives in its
// tool's folder of the home cache, `homeLockPath(tool, name)` →
// `~/.cache/<tool>/locks/<name>`, and a lock kept per record is named from the
// record's `canonicalPath`, which is the same before and after the record
// exists. A test that runs a writer gives it a scratch HOME, so tests leave no
// lock files in the real home cache.
//
// Consumers: .agents/skills/implement-audit/scripts/audit-dedupe.ts (the review
// record's per-repo write).
//
// WAITERS. `flockWaiters` reads the kernel's /proc/locks (Linux) for the flock
// requests blocked on a file, and `untilFlockWaiter` waits, bounded, for one:
// a test that must know a contender is waiting before it releases or writes
// asks the kernel instead of sleeping a fixed time.
//
// Import:
//   import { LockError, withLock } from "../../packages/file-lock/file-lock.ts";

import { spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, constants as osConstants } from "node:os";
import { isAbsolute, join } from "node:path";

export interface LockOptions {
  /** Give up after this many seconds (`flock -w`). Absent: wait as long as it takes. */
  waitSeconds?: number;
  /** Take a shared lock (`flock -s`), which any number of holders share and
   *  an exclusive one waits for. Absent: exclusive. */
  shared?: boolean;
  /** Called with the held descriptor after the lock is taken, before `fn`. */
  onHeld?(fd: number): void;
  /** Called with the descriptor after `fn`, before it is closed. */
  onReleased?(fd: number): void;
}

/** The lock was not taken; `fn` did not run. */
export class LockError extends Error {
  /** The lock file. */
  readonly path: string;
  /** The exit status bash would have reported for the `flock` child (127: could not run it). */
  readonly status: number;
  /** `flock`'s own stderr, as it wrote it. */
  readonly stderr: string;
  /** Why `flock` could not be started, when it could not. */
  readonly spawnError: string | null;
  constructor(path: string, reason: string, status: number, stderr: string, spawnError: string | null) {
    super(`cannot lock ${path}: ${reason}`);
    this.name = "LockError";
    this.path = path;
    this.status = status;
    this.stderr = stderr;
    this.spawnError = spawnError;
  }
}

export function withLock<T>(path: string, fn: () => T, opts: LockOptions = {}): T {
  const { fd, release } = take(path, opts);
  opts.onHeld?.(fd);
  try {
    return fn();
  } finally {
    opts.onReleased?.(fd);
    release();
    closeSync(fd);
  }
}

/**
 * Take the lock and keep it until the returned `release()`, or until this
 * process exits however it exits — for a holder whose work is asynchronous,
 * which withLock's synchronous `fn` cannot cover. Fails as withLock does.
 */
export function holdLock(path: string, opts: Pick<LockOptions, "waitSeconds"> = {}): () => void {
  const { fd, release } = take(path, opts);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    release();
    closeSync(fd);
  };
}

/**
 * Where a lock file lives: `<home>/.cache/<tool>/locks/<name>`, the folder
 * created. Every writer of one record must open the same file, so the path
 * depends only on the home folder (one user on one host) and never on TMPDIR,
 * which programs on one host set differently. `tool` and
 * `name` are single path components; anything else throws. A folder that
 * cannot be made throws mkdir's own error, naming it.
 */
export function homeLockPath(tool: string, name: string): string {
  for (const [what, v] of [
    ["tool", tool],
    ["name", name],
  ] as const) {
    if (v === "" || v.includes("/") || v.includes("..") || v.includes("\0")) {
      throw new Error(`lock ${what} must be one path component, got ${JSON.stringify(v)}`);
    }
  }
  const dir = join(homedir(), ".cache", tool, "locks");
  mkdirSync(dir, { recursive: true });
  return join(dir, name);
}

/**
 * A record path in the one form every writer computes, to key its lock by: the
 * real path of the nearest folder above it that exists, plus the rest of the
 * path as given. So a record keys the same before and after it is created,
 * under a symlinked folder too; a symlink at the record itself is not followed
 * (writers replace a record by rename, which turns that name into a file, so
 * following it would change the key between writes). A relative path is taken
 * from the working folder. A `..` is resolved by the file system, never by the
 * text: after a symlinked folder it means that folder's real parent, as it does
 * to the writer that opens the path. Throws when a folder above it exists but
 * cannot be resolved (permissions, a symlink loop).
 */
export function canonicalPath(path: string): string {
  const abs = isAbsolute(path) ? path : `${process.cwd()}/${path}`;
  // "." and empty components change nothing; ".." stays for realpath to resolve.
  const parts = abs.split("/").filter((p) => p !== "" && p !== ".");
  // The last component is never resolved, unless it is "..", which names a folder.
  const last = parts.length > 0 && parts[parts.length - 1] !== ".." ? (parts.pop() as string) : "";
  for (let keep = parts.length; ; keep--) {
    try {
      return join(realpathSync(`/${parts.slice(0, keep).join("/")}`), ...parts.slice(keep), last);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (keep === 0 || (code !== "ENOENT" && code !== "ENOTDIR")) throw e;
    }
  }
}

/**
 * How many flock requests are blocked on `path` now: the `->` FLOCK lines of
 * /proc/locks on the file's device and inode (`major:minor:inode`, the first
 * two in hex). Throws when the file or /proc/locks cannot be read.
 */
export function flockWaiters(path: string): number {
  const st = statSync(path, { bigint: true });
  const major = ((st.dev >> 8n) & 0xfffn) | ((st.dev >> 32n) & ~0xfffn);
  const minor = (st.dev & 0xffn) | ((st.dev >> 12n) & ~0xffn);
  const id = `${major.toString(16).padStart(2, "0")}:${minor.toString(16).padStart(2, "0")}:${st.ino}`;
  return readFileSync("/proc/locks", "utf8")
    .split("\n")
    .filter((l) => {
      const f = l.trim().split(/\s+/);
      return f[1] === "->" && f[2] === "FLOCK" && f[6] === id;
    }).length;
}

/**
 * Resolve once a flock request is blocked on `path`; reject after `limitMs`
 * with an error naming `what` and the file.
 */
export async function untilFlockWaiter(path: string, limitMs: number, what: string): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (flockWaiters(path) === 0) {
    if (Date.now() >= deadline) throw new Error(`${what} was not waiting on ${path} within ${limitMs} ms`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Open the lock file and take flock on it (or, with no flock to run, the
 *  directory lock); the open descriptor and what else releasing needs, or LockError. */
function take(path: string, opts: Pick<LockOptions, "waitSeconds" | "shared">): { fd: number; release: () => void } {
  const fd = openSync(path, "w");
  const wait = opts.waitSeconds;
  const r = spawnSync("flock", [...(wait === undefined ? [] : ["-w", String(wait)]), opts.shared ? "-s" : "-x", "3"], {
    stdio: ["ignore", "ignore", "pipe", fd],
    encoding: "utf8",
  });
  const stderr = typeof r.stderr === "string" ? r.stderr : "";
  let failure: LockError | null = null;
  if (r.error && (r.error as NodeJS.ErrnoException).code === "ENOENT") {
    const held = takeDir(path, wait);
    if (held instanceof LockError) {
      closeSync(fd);
      throw held;
    }
    return { fd, release: held };
  }
  if (r.error) {
    failure = new LockError(path, `flock could not be run (${r.error.message})`, 127, stderr, r.error.message);
  } else if (r.status !== 0) {
    const status = r.status !== null ? r.status : r.signal ? 128 + (osConstants.signals[r.signal] ?? 0) : 1;
    const reason =
      wait !== undefined && r.status === 1 && stderr.trim() === ""
        ? `another process held it past the ${wait}s wait`
        : `flock exited ${status}${stderr.trim() ? `: ${stderr.trim()}` : ""}`;
    failure = new LockError(path, reason, status, stderr, null);
  }
  if (failure) {
    closeSync(fd);
    throw failure;
  }
  return { fd, release: () => {} };
}

/** Whether a process with this pid is running (EPERM: running, someone else's). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The directory lock for a host with no flock(1): its release, or LockError. */
function takeDir(path: string, wait: number | undefined): (() => void) | LockError {
  const dir = `${path}.held`;
  const deadline = wait === undefined ? Number.POSITIVE_INFINITY : Date.now() + wait * 1000;
  for (;;) {
    try {
      mkdirSync(dir);
      writeFileSync(join(dir, "pid"), String(process.pid));
      let held = true;
      const release = (): void => {
        if (!held) return;
        held = false;
        process.removeListener("exit", release);
        rmSync(dir, { recursive: true, force: true });
      };
      process.on("exit", release);
      return release;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST")
        return new LockError(path, `cannot make ${dir}: ${(e as Error).message}`, 1, "", null);
    }
    // A pid not yet written (the holder is between its mkdir and its write)
    // reads as held; a pid no longer running is a dead holder's, taken over.
    let pid = Number.NaN;
    try {
      pid = Number(readFileSync(join(dir, "pid"), "utf8"));
    } catch {
      // not written yet
    }
    if (Number.isInteger(pid) && pid > 0 && !alive(pid)) {
      rmSync(dir, { recursive: true, force: true });
      continue;
    }
    if (Date.now() >= deadline) return new LockError(path, `another process held it past the ${wait}s wait`, 1, "", null);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  }
}

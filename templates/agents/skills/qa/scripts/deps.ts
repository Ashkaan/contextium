#!/usr/bin/env -S node --experimental-strip-types
// deps.ts — make an app's worktree build with the packages its own
// package-lock.json names.
//
// WHY. A worktree that reaches its packages through whatever node_modules is
// nearest builds with whatever versions that folder holds. One major version
// behind its lockfile, an app's Cloudflare adapter wrote no worker.config.json,
// so /qa found no databases and served pages with no data, and nothing said why.
//
// WHAT. For a linked git worktree with a package-lock.json, the worktree's
// `<lockfile dir>/node_modules` becomes a symlink to
// `~/.cache/workbench/deps/<repo>-<sha256(lockfile)[0:12]>/node_modules`.
// That folder is installed once per lockfile version with `npm ci`, under a
// lock on `<folder>.lock` (packages/file-lock) and rechecked inside it, into `<folder>.tmp-<pid>`,
// which becomes `<folder>` only after npm succeeds and the stamp
// `.workbench-deps` is written. A folder without the stamp is never treated as
// complete, never stamped and never removed, nor is anything else at that path (a
// file, a link): the run stops and names it. One with the stamp whose packages
// have changed since (`npm ci` in a worktree empties it through the link) is
// installed again and replaced. Each use touches the stamp; after
// a successful run, stamped folders unused for 30 days are pruned.
//
// A worktree's own install is kept when npm's record of it
// (`node_modules/.package-lock.json`) matches the lockfile; otherwise it is set
// aside only once the cache folder is ready, and put back if the link fails.
// A main checkout, an npm workspaces repo, a lockfile naming a local package,
// a folder outside git, or one with no lockfile is left as it is today, with
// one `skipped — <why>` line.
//
// peers:
//   .agents/skills/qa/scripts/serve.ts
//   .agents/skills/qa/scripts/a11y.ts
//   .agents/skills/qa/scripts/tests/deps.test.ts
//   .agents/skills/implement/SKILL.md
//
// Usage:
//   deps.ts <app dir>
// Prints one `deps: …` line on stdout.
// Exit: 0 linked, kept or skipped; 2 usage; 4 the packages could not be made to
// match (the line names why).
//
// Environment (tests): QA_DEPS_ROOT (the cache root), QA_DEPS_LOCK_WAIT_S,
// QA_DEPS_NPM_TIMEOUT_MS, QA_DEPS_FAIL_LINK=1 (the link step throws after an
// own folder is set aside), QA_DEPS_PRUNE_PAUSE_FIFO (the prune writes the
// candidate to `<fifo>.at` and reads the fifo before taking its lock).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";
import { holdLock, LockError } from "../../../packages/file-lock/file-lock.ts";

const STAMP = ".workbench-deps";
const PRUNE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_LOCK_WAIT_S = 300;
const DEFAULT_NPM_TIMEOUT_MS = 15 * 60 * 1000;

/** A failure the caller reports as one `deps:` line and exit 4. */
export class DepsError extends Error {}

export interface DepsOptions {
  root?: string;
  lockWaitS?: number;
  npmTimeoutMs?: number;
}

export interface DepsResult {
  /** installed | reused | adopted | own | replaced own | skipped: <why> */
  status: string;
  /** The cache folder (or the own node_modules); "" when skipped. */
  folder: string;
  note?: string;
  /** The one line to print. */
  line: string;
}

type LockEntry = { version?: string; optional: boolean; link: boolean; resolved?: string };
/** A lockfile, or npm's record of an install, as parseLockfile returns it: every field checked for its type. */
type Lockfile = { lockfileVersion?: number; packages: Record<string, LockEntry> };

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Read a package-lock.json, or npm's node_modules/.package-lock.json, into the
 * fields this script uses, each checked for its type; a reason string when it
 * is not one. Nothing else reads the raw JSON, so a malformed value of any kind
 * (null, an array, a number where a string belongs) is named here once, rather
 * than met later as a TypeError in whichever check reads it first. `undefined` for a version 1
 * lockfile, which has no packages map.
 */
export function parseLockfile(text: string): Lockfile | string | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return "is not valid JSON";
  }
  if (!isRecord(raw)) return "is not a lockfile: it holds no object";
  const version = raw.lockfileVersion;
  if (version !== undefined && typeof version !== "number") return "is not a lockfile: lockfileVersion is not a number";
  if (raw.packages === undefined && version === 1) return undefined;
  if (!isRecord(raw.packages)) return "is not a lockfile: it has no packages map";
  const packages: Record<string, LockEntry> = {};
  for (const [key, e] of Object.entries(raw.packages)) {
    if (!isRecord(e)) return `is not a lockfile: the entry "${key}" is not an object`;
    for (const [field, type] of [
      ["version", "string"],
      ["resolved", "string"],
      ["optional", "boolean"],
      ["link", "boolean"],
    ] as const) {
      if (e[field] !== undefined && typeof e[field] !== type) {
        return `is not a lockfile: "${key}" has a ${field} that is not a ${type}`;
      }
    }
    packages[key] = {
      ...(typeof e.version === "string" ? { version: e.version } : {}),
      ...(typeof e.resolved === "string" ? { resolved: e.resolved } : {}),
      optional: e.optional === true,
      link: e.link === true,
    };
  }
  return { ...(typeof version === "number" ? { lockfileVersion: version } : {}), packages };
}

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const lstatOrUndefined = (p: string) => {
  try {
    return lstatSync(p);
  } catch {
    return undefined;
  }
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The node_modules a build in `from` resolves from: the nearest at or above it
 * that holds a package, stopping short of $HOME and the root. An --after
 * worktree, in ~/.cache/workbench, has none beside it or above it, so a build
 * there finds no dependencies at all (`vite: not found` on an app whose packages
 * live in its checkout). One holding only dot-folders is a tool's cache, not
 * dependencies: a vitest run in a worktree leaves node_modules/.vite there, and
 * a build that linked it would find no vite, so the search goes on above it.
 * serve.ts uses it where ensureWorktreeDeps does not apply or skips.
 */
export function nearestNodeModules(from: string): string | undefined {
  const home = process.env.HOME ?? "";
  for (let d = resolve(from); d !== dirname(d) && d !== home; d = dirname(d)) {
    const nm = join(d, "node_modules");
    if (isDir(nm) && readdirSync(nm).some((e) => !e.startsWith("."))) return nm;
  }
  return undefined;
}

/**
 * Why npm's record of the install in `nodeModules` does not match `lock`, or
 * undefined when it does: every recorded package has the lockfile's version at
 * the same path and a package.json on disk there, and every lockfile package
 * that is not `optional` is recorded. The record alone proves nothing: a
 * package's folder can go while the record still names it.
 * A `devOptional` package is required: development dependencies are installed
 * (`--include=dev`), and it is on that path. Versions, never times: a record
 * newer than the lockfile can still hold the wrong versions.
 */
export function installMismatch(nodeModules: string, lock: Lockfile): string | undefined {
  const want = lock.packages;
  if (!isDir(nodeModules)) return `${nodeModules} is missing`;
  let text: string | undefined;
  try {
    text = readFileSync(join(nodeModules, ".package-lock.json"), "utf8");
  } catch (e) {
    // Only a record that is not there is an absent one; any other failure is a broken install.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      return `npm's node_modules/.package-lock.json cannot be read — ${reason(e)}`;
    }
    text = undefined;
  }
  if (text === undefined) {
    // npm leaves no record when the lockfile names nothing to install; then the
    // folder must hold no package either.
    const required = Object.entries(want).some(([k, e]) => k.startsWith("node_modules/") && !e.optional);
    if (required) return "npm left no readable node_modules/.package-lock.json";
    let entries: string[];
    try {
      entries = readdirSync(nodeModules);
    } catch (e) {
      return `node_modules cannot be listed — ${reason(e)}`;
    }
    const stray = entries.find((e) => !e.startsWith("."));
    return stray === undefined ? undefined : `node_modules holds ${stray}, which npm did not record`;
  }
  const record = parseLockfile(text);
  if (record === undefined || typeof record === "string") {
    return `npm's node_modules/.package-lock.json ${record ?? "has no packages map"}`;
  }
  const have = record.packages;
  for (const [key, entry] of Object.entries(have)) {
    const named = want[key]?.version;
    if (named === undefined) return `${key} is installed but the lockfile does not name it`;
    if (named !== entry.version) return `${key} is ${entry.version}, the lockfile names ${named}`;
    if (key.startsWith("node_modules/") && !existsSync(join(dirname(nodeModules), key, "package.json"))) {
      return `${key} is recorded but not there`;
    }
  }
  for (const [key, entry] of Object.entries(want)) {
    if (!key.startsWith("node_modules/") || entry.optional) continue;
    if (have[key] === undefined) return `${key} is missing`;
  }
  return undefined;
}

export const installMatches = (nodeModules: string, lock: Lockfile): boolean =>
  installMismatch(nodeModules, lock) === undefined;

/** Takes the lock on `<path>` within `waitS` seconds: its release, or undefined when another run kept it. */
function takeLock(path: string, waitS: number): (() => void) | undefined {
  try {
    return holdLock(path, { waitSeconds: waitS });
  } catch (e) {
    if (e instanceof LockError) return undefined;
    throw new DepsError(`cannot write ${path} — ${reason(e)}`);
  }
}

/**
 * Runs `<cmd> <args…>` in a process group of its own and ends the whole group
 * at the limit, so the scripts npm starts die with it. Exits with the command's
 * status, 124 at the limit, 127 when it cannot be started: timeout(1)'s, which
 * macOS does not ship.
 */
const LIMITED = `const [ms, cmd, ...args] = process.argv.slice(1);
let late = false;
const child = require("node:child_process").spawn(cmd, args, { detached: true, stdio: "inherit" });
const end = (signal) => { try { process.kill(-child.pid, signal); } catch {} };
child.on("error", (e) => { console.error(e.message); process.exit(127); });
child.on("exit", (code) => { if (late) end("SIGKILL"); process.exit(late ? 124 : (code ?? 1)); });
setTimeout(() => { late = true; end("SIGTERM"); setTimeout(() => end("SIGKILL"), 10_000); }, Number(ms));
for (const s of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(s, () => { end("SIGTERM"); process.exit(1); });`;

const touch = (p: string) => {
  const now = new Date();
  utimesSync(p, now, now);
};

/** The last `n` lines of a file ("" when unreadable). */
function tail(file: string, n: number): string {
  try {
    return readFileSync(file, "utf8").trimEnd().split("\n").slice(-n).join(" | ");
  } catch {
    return "";
  }
}

const git = (dir: string, args: string[]) =>
  spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

const isRealDir = (p: string): boolean => lstatOrUndefined(p)?.isDirectory() === true;

/** Stops the run when `folder` holds anything but a folder this script stamped: only that is ever removed. */
function refuseUnstamped(folder: string): void {
  if (lstatOrUndefined(folder) === undefined || (isRealDir(folder) && existsSync(join(folder, STAMP)))) return;
  throw new DepsError(
    `${folder} was not made by this step and does not hold the packages package-lock.json names — move it aside or remove it`,
  );
}

/** Remove `<folder>.tmp-<pid>` folders whose process is gone: an install killed midway. */
function removeDeadTemps(folder: string): void {
  const root = dirname(folder);
  const prefix = `${basename(folder)}.tmp-`;
  for (const e of readdirSync(root)) {
    if (!e.startsWith(prefix)) continue;
    const pid = Number(e.slice(prefix.length));
    const dead = Number.isSafeInteger(pid) && pid > 0 && (pid === process.pid || !alive(pid));
    if (dead && isRealDir(join(root, e))) rmSync(join(root, e), { recursive: true, force: true });
  }
}

/**
 * Make `folder` hold the lockfile's packages, under its lock. Returns
 * installed, reused (stamped, matching, stamp touched) or adopted (unstamped, matching).
 */
function ensureFolder(
  folder: string,
  lockDir: string,
  bytes: Buffer,
  lock: Lockfile,
  opts: Required<DepsOptions>,
): string {
  try {
    mkdirSync(opts.root, { recursive: true });
  } catch (e) {
    throw new DepsError(`cannot write ${opts.root} — ${reason(e)}`);
  }
  const release = takeLock(`${folder}.lock`, opts.lockWaitS);
  if (release === undefined) {
    const wait = opts.lockWaitS % 60 === 0 ? `${opts.lockWaitS / 60}m` : `${opts.lockWaitS}s`;
    throw new DepsError(`another run has held the install lock for ${wait} (${folder}.lock)`);
  }
  try {
    removeDeadTemps(folder);
    if (installMatches(join(folder, "node_modules"), lock)) {
      const stamped = existsSync(join(folder, STAMP));
      if (stamped) touch(join(folder, STAMP));
      return stamped ? "reused" : "adopted";
    }
    refuseUnstamped(folder);
    const tmp = `${folder}.tmp-${process.pid}`;
    try {
      mkdirSync(tmp);
    } catch (e) {
      throw new DepsError(`cannot write ${tmp} — ${reason(e)}`);
    }
    try {
      // The lockfile is written from the bytes its hash was taken of: the
      // worktree's copy may have moved while this run waited for the lock.
      writeFileSync(join(tmp, "package-lock.json"), bytes);
      for (const f of ["package.json", ".npmrc"]) {
        if (existsSync(join(lockDir, f))) copyFileSync(join(lockDir, f), join(tmp, f));
      }
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true });
      throw new DepsError(`cannot write ${tmp} — ${reason(e)}`);
    }
    const log = join(tmp, "ci.log");
    const logFd = openSync(log, "w");
    const npm = spawnSync(
      process.execPath,
      ["-e", LIMITED, "--", String(opts.npmTimeoutMs), "npm", "ci", "--include=dev", "--no-audit", "--no-fund"],
      { cwd: tmp, stdio: ["ignore", logFd, logFd] },
    );
    closeSync(logFd);
    if (npm.error || npm.status !== 0) {
      const timedOut = npm.status === 124;
      const why = tail(log, 5) || reason(npm.error ?? `exit ${npm.status}`);
      rmSync(tmp, { recursive: true, force: true });
      const minutes = Math.round((opts.npmTimeoutMs / 60_000) * 100) / 100;
      throw new DepsError(timedOut ? `install timed out after ${minutes}m — ${why}` : `install failed — ${why}`);
    }
    // A lockfile naming no package leaves no node_modules; the link still needs a target.
    mkdirSync(join(tmp, "node_modules"), { recursive: true });
    // npm exiting 0 is not proof: what it installed must be what the lockfile names.
    const mismatch = installMismatch(join(tmp, "node_modules"), lock);
    if (mismatch !== undefined) {
      rmSync(tmp, { recursive: true, force: true });
      throw new DepsError(`install did not match package-lock.json — ${mismatch}`);
    }
    try {
      writeFileSync(join(tmp, STAMP), "");
      refuseUnstamped(folder); // again: the install took minutes, and the path may have been taken since
      rmSync(folder, { recursive: true, force: true });
      renameSync(tmp, folder);
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true });
      if (e instanceof DepsError) throw e;
      throw new DepsError(`cannot write ${folder} — ${reason(e)}`);
    }
    return "installed";
  } finally {
    release();
  }
}

/** Point `linkPath` at `target` by renaming a new symlink over it, so a failure leaves the old one. */
function replaceLink(linkPath: string, target: string): void {
  const tmp = `${linkPath}.tmp-${process.pid}`;
  const isLink = () => lstatOrUndefined(tmp)?.isSymbolicLink() === true;
  try {
    if (process.env.QA_DEPS_FAIL_LINK === "1") throw new Error("QA_DEPS_FAIL_LINK is set");
    if (isLink()) unlinkSync(tmp);
    symlinkSync(target, tmp);
    renameSync(tmp, linkPath);
  } catch (e) {
    try {
      if (isLink()) unlinkSync(tmp);
    } catch {
      // nothing more to undo
    }
    throw new DepsError(`cannot write ${linkPath} — ${reason(e)}`);
  }
}

/** Add the link's own path to the repo's info/exclude; a note when that cannot be written. */
function excludeLink(commonDir: string, top: string, lockDir: string): string | undefined {
  const rel = relative(top, lockDir);
  // Escaped, so a folder named with a glob character (apps/[x]) matches only itself.
  // A backslash is a character of the name on Linux, never a separator.
  const literal = rel.replace(/[\\*?[\]]/g, "\\$&");
  const line = rel === "" ? "/node_modules" : `/${literal}/node_modules`;
  const file = join(commonDir, "info", "exclude");
  try {
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    if (text.split("\n").some((l) => l.trim() === line)) return undefined;
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`);
    return undefined;
  } catch (e) {
    return `cannot add ${line} to ${file} (${reason(e)}), so git may list the link as untracked`;
  }
}

/** Remove stamped folders unused for 30 days, each rechecked under a lock taken without waiting. */
function prune(root: string, keep: string): void {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return;
  }
  const old = (stamp: string) => {
    try {
      return Date.now() - statSync(stamp).mtimeMs > PRUNE_AFTER_MS;
    } catch {
      return false;
    }
  };
  for (const e of entries) {
    if (e.includes(".tmp-") || e.endsWith(".lock")) continue;
    const dir = join(root, e);
    if (dir === keep || !isRealDir(dir) || !old(join(dir, STAMP))) continue;
    const pause = process.env.QA_DEPS_PRUNE_PAUSE_FIFO;
    if (pause) {
      writeFileSync(`${pause}.at`, dir);
      readFileSync(pause);
    }
    let release: (() => void) | undefined;
    try {
      release = takeLock(`${dir}.lock`, 0);
    } catch {
      continue;
    }
    if (release === undefined) continue;
    try {
      if (isRealDir(dir) && old(join(dir, STAMP))) rmSync(dir, { recursive: true, force: true });
    } finally {
      release();
    }
  }
}

const skipped = (why: string, note?: string): DepsResult => ({
  status: `skipped: ${why}`,
  folder: "",
  ...(note ? { note } : {}),
  line: `deps: skipped — ${why}${note ? `; ${note}` : ""}`,
});

/** Make `appDir`'s worktree resolve the packages its package-lock.json names. Throws DepsError. */
export function ensureWorktreeDeps(appDir: string, options: DepsOptions = {}): DepsResult {
  const opts: Required<DepsOptions> = {
    root: options.root ?? process.env.QA_DEPS_ROOT ?? join(homedir(), ".cache", "workbench", "deps"),
    lockWaitS: options.lockWaitS ?? (Number(process.env.QA_DEPS_LOCK_WAIT_S) || DEFAULT_LOCK_WAIT_S),
    npmTimeoutMs: options.npmTimeoutMs ?? (Number(process.env.QA_DEPS_NPM_TIMEOUT_MS) || DEFAULT_NPM_TIMEOUT_MS),
  };
  const dir = resolve(appDir);
  const rev = git(dir, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"]);
  const [gitDir = "", commonDir = "", top = ""] = (rev.stdout ?? "").trim().split("\n");
  if (rev.error || rev.status !== 0 || top === "") return skipped("not a git worktree");

  let lockDir = "";
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, "package-lock.json"))) {
      lockDir = d;
      break;
    }
    if (d === top || d === dirname(d)) break;
  }
  if (lockDir === "") return skipped("no package-lock.json");
  try {
    const pkg = JSON.parse(readFileSync(join(lockDir, "package.json"), "utf8")) as { workspaces?: unknown };
    if (pkg.workspaces !== undefined) return skipped("npm workspaces");
  } catch {
    // npm ci reports a missing or broken package.json itself
  }

  const lockPath = join(lockDir, "package-lock.json");
  const nodeModules = join(lockDir, "node_modules");
  if (resolve(gitDir) === resolve(commonDir)) {
    let parsed: Lockfile | string | undefined;
    try {
      parsed = parseLockfile(readFileSync(lockPath, "utf8"));
    } catch {
      parsed = undefined;
    }
    const own = lstatOrUndefined(nodeModules);
    const stale = own?.isDirectory() === true && typeof parsed === "object" && !installMatches(nodeModules, parsed);
    return skipped("main checkout", stale ? "its node_modules is stale against package-lock.json" : undefined);
  }

  let bytes: Buffer;
  try {
    bytes = readFileSync(lockPath);
  } catch (e) {
    throw new DepsError(`cannot read ${lockPath} — ${reason(e)}`);
  }
  const lock = parseLockfile(bytes.toString("utf8"));
  if (lock === undefined) return skipped("lockfile version 1 has no packages map");
  if (typeof lock === "string") throw new DepsError(`package-lock.json ${lock} (${lockPath})`);
  for (const entry of Object.values(lock.packages)) {
    if (entry.link || entry.resolved?.startsWith("file:")) return skipped("lockfile names a local package");
  }

  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  const folder = join(opts.root, `${basename(dirname(commonDir))}-${hash}`);
  const target = join(folder, "node_modules");
  const current = lstatOrUndefined(nodeModules);

  if (current !== undefined && !current.isDirectory() && !current.isSymbolicLink()) {
    throw new DepsError(`${nodeModules} is neither a folder nor a link — move it aside`);
  }
  if (current?.isDirectory() && installMatches(nodeModules, lock)) {
    prune(opts.root, "");
    return { status: "own", folder: nodeModules, line: `deps: ${nodeModules} (own)` };
  }

  let status = ensureFolder(folder, lockDir, bytes, lock, opts);
  // The lockfile may have moved while this run waited for the lock or installed:
  // linking now would give the worktree the packages of a lockfile it no longer has.
  let now: Buffer | undefined;
  try {
    now = readFileSync(lockPath);
  } catch {
    now = undefined;
  }
  if (now === undefined || !now.equals(bytes)) {
    throw new DepsError(
      `package-lock.json changed while this run was preparing its packages — run it again (${lockPath})`,
    );
  }
  if (current?.isSymbolicLink()) {
    if (readlinkSync(nodeModules) !== target) replaceLink(nodeModules, target);
  } else if (current !== undefined) {
    // The worktree's own folder, not matching: set it aside, link, then remove it.
    const aside = `${nodeModules}.old-${process.pid}`;
    try {
      renameSync(nodeModules, aside);
    } catch (e) {
      throw new DepsError(`cannot write ${nodeModules} — ${reason(e)}`);
    }
    try {
      replaceLink(nodeModules, target);
    } catch (e) {
      renameSync(aside, nodeModules);
      throw e;
    }
    rmSync(aside, { recursive: true, force: true });
    status = "replaced own";
  } else {
    replaceLink(nodeModules, target);
  }

  const note = excludeLink(commonDir, top, lockDir);
  prune(opts.root, folder);
  return {
    status,
    folder,
    ...(note ? { note } : {}),
    line: `deps: ${folder} (${status})${note ? `; note: ${note}` : ""}`,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0] === "" || args[0]?.startsWith("-") || !isDir(args[0] ?? "")) {
    process.stderr.write("usage: deps.ts <app dir>\n");
    exit(2);
  }
  try {
    process.stdout.write(`${ensureWorktreeDeps(args[0] ?? "").line}\n`);
  } catch (e) {
    if (!(e instanceof DepsError)) throw e;
    process.stdout.write(`deps: ${e.message}\n`);
    exit(4);
  }
}

const self = fileURLToPath(import.meta.url);
const invoked = (() => {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === self;
  } catch {
    return false;
  }
})();
if (invoked) await runToExit(main);

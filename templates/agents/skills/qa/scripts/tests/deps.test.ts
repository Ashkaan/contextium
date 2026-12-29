// deps.test.ts — deps.ts links an app's worktree to the package folder its own
// package-lock.json names, installing that folder once per lockfile version.
// Every case runs the script as a program on temporary git repositories with
// linked worktrees. QA_DEPS_ROOT points the cache at a temporary folder and a
// stub `npm` (fixtures/deps/npm-stub.ts) stands in for the registry.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/tests/deps.test.ts
//
// peers: ../deps.ts, ./fixtures/deps/npm-stub.ts, ./serve.test.ts

import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS, waitUntil } from "../../../../packages/test-limits/test-limits.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "deps.ts");
const FIX = join(HERE, "fixtures", "deps");
const TMP = mkdtempSync(join(tmpdir(), "deps-test-"));
const ROOT = join(TMP, "cache");
const BIN = join(TMP, "bin");
const NPM_LOG = join(TMP, "npm.log");
const DAY_S = 24 * 60 * 60;

mkdirSync(BIN);
writeFileSync(
  join(BIN, "npm"),
  `#!/bin/sh\nexec '${process.execPath}' --experimental-strip-types --no-warnings '${join(FIX, "npm-stub.ts")}' "$@"\n`,
);
chmodSync(join(BIN, "npm"), 0o755);
writeFileSync(NPM_LOG, "");

const ENV: NodeJS.ProcessEnv = { ...process.env };
for (const k of Object.keys(ENV)) if (k.startsWith("QA_DEPS_") || k.startsWith("STUB_NPM_")) delete ENV[k];
Object.assign(ENV, {
  PATH: `${BIN}:${process.env.PATH}`,
  QA_DEPS_ROOT: ROOT,
  STUB_NPM_LOG: NPM_LOG,
  GIT_CONFIG_NOSYSTEM: "1",
});

// Whatever a case leaves read-only is made writable again so it can be removed.
const readOnly: string[] = [];
after(() => {
  for (const p of readOnly) if (existsSync(p)) chmodSync(p, 0o755);
  rmSync(TMP, { recursive: true, force: true });
});

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" });
const hash12 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 12);
const LOCK_100 = join(FIX, "a-1.0.0", "package-lock.json");
const LOCK_101 = join(FIX, "a-1.0.1", "package-lock.json");
const folderOf = (repo: string, lock = LOCK_100, root = ROOT) => join(root, `${repo}-${hash12(lock)}`);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Copy a fixture variant's package.json and package-lock.json into `dir`. */
function placeVariant(dir: string, variant: string): void {
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(join(FIX, variant))) copyFileSync(join(FIX, variant, f), join(dir, f));
}

/**
 * A git repo at TMP/<name> with `variant`'s files at `sub` (the repo root by
 * default), committed, plus linked worktrees TMP/<name>-wt1, -wt2, …
 * The repo's basename is the cache folder's prefix, so each case's name keeps
 * its folders apart.
 */
function makeRepo(name: string, variant: string | undefined, sub = "", extra: Record<string, string> = {}) {
  const main = join(TMP, name);
  mkdirSync(main);
  if (variant !== undefined) placeVariant(join(main, sub), variant);
  for (const [file, body] of Object.entries({ "README.md": "fixture\n", ...extra })) {
    mkdirSync(dirname(join(main, file)), { recursive: true });
    writeFileSync(join(main, file), body);
  }
  git(main, "init", "-q");
  git(main, "add", "-A");
  git(main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
  const wt = (n: number) => {
    const dir = join(TMP, `${name}-wt${n}`);
    if (!existsSync(dir)) git(main, "worktree", "add", "-q", "--detach", dir, "HEAD");
    return dir;
  };
  return { main, wt };
}

function run(dir: string, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, dir], {
    encoding: "utf8",
    env: { ...ENV, ...env },
    timeout: CHILD_LIMIT_MS,
  });
  return { rc: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
}

function runAsync(dir: string, env: Record<string, string> = {}) {
  const child: ChildProcess = spawn(process.execPath, ["--experimental-strip-types", SCRIPT, dir], {
    env: { ...ENV, ...env },
    timeout: CHILD_LIMIT_MS,
  });
  let out = "";
  child.stdout?.on("data", (d) => {
    out += String(d);
  });
  child.stderr?.on("data", (d) => {
    out += String(d);
  });
  const done = new Promise<{ rc: number | null; out: string }>((resolve) =>
    child.on("close", (rc) => resolve({ rc, out })),
  );
  return { child, done };
}

/** The `npm ci` calls the stub recorded whose cwd is a folder of `repo`. */
const ciCalls = (repo: string) =>
  readFileSync(NPM_LOG, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("ci ") && l.includes(`/${repo}-`));
const npmCallCount = () => readFileSync(NPM_LOG, "utf8").split("\n").filter(Boolean).length;
const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};
const isRealDir = (p: string) => {
  try {
    return lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};
const versionAt = (nm: string, pkg: string) =>
  (JSON.parse(readFileSync(join(nm, pkg, "package.json"), "utf8")) as { version: string }).version;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const ago = (p: string, days: number) => {
  const t = Date.now() / 1000 - days * DAY_S;
  utimesSync(p, t, t);
};

/** A node_modules folder in `dir` as npm would leave it, recording dep-a at `version`. */
function writeOwn(dir: string, version: string): string {
  const nm = join(dir, "node_modules");
  mkdirSync(join(nm, "dep-a"), { recursive: true });
  writeFileSync(join(nm, "dep-a", "package.json"), JSON.stringify({ name: "dep-a", version }));
  writeFileSync(join(nm, "keep.txt"), `own install ${version}\n`);
  const lock = JSON.parse(readFileSync(LOCK_100, "utf8")) as { packages: Record<string, { version: string }> };
  writeFileSync(
    join(nm, ".package-lock.json"),
    JSON.stringify({
      name: "own",
      lockfileVersion: 3,
      packages: { "node_modules/dep-a": { ...lock.packages["node_modules/dep-a"], version } },
    }),
  );
  return nm;
}
const snapshot = (nm: string) => ({
  record: readFileSync(join(nm, ".package-lock.json"), "utf8"),
  keep: readFileSync(join(nm, "keep.txt"), "utf8"),
});

/** A process holding flock on `lock` until it is killed; resolves once the lock is held. */
async function holdLock(lock: string): Promise<ChildProcess> {
  mkdirSync(dirname(lock), { recursive: true });
  const holder = spawn("flock", [lock, "sleep", `600.${process.pid}`], { detached: true, stdio: "ignore" });
  await waitUntil(() => spawnSync("flock", ["-n", lock, "true"]).status !== 0, `the test's hold on ${lock}`);
  return holder;
}
const release = (holder: ChildProcess) => {
  if (holder.pid !== undefined) process.kill(-holder.pid, "SIGKILL");
};

/** True when `pid` has a live child process named `name` (read from /proc). */
function hasChild(pid: number, name: string): boolean {
  for (const e of readdirSync("/proc")) {
    if (!/^\d+$/.test(e)) continue;
    try {
      const stat = readFileSync(`/proc/${e}/stat`, "utf8");
      const comm = stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")"));
      const ppid = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1];
      if (comm === name && ppid === String(pid)) return true;
    } catch {
      // the process ended while it was read
    }
  }
  return false;
}

// ── (a) installed, (b) reused ──
const alpha = makeRepo("alpha", "a-1.0.0");
test("(a) installed: no cache folder → installs one and links the worktree to it", () => {
  const wt = alpha.wt(1);
  const folder = folderOf("alpha");
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, new RegExp(`^deps: ${esc(folder)} \\(installed\\)`));
  assert.equal(r.stdout.trim().split("\n").length, 1, `one line: ${r.stdout}`);
  assert.ok(isLink(join(wt, "node_modules")), "node_modules is a symlink");
  assert.equal(readlinkSync(join(wt, "node_modules")), join(folder, "node_modules"));
  assert.equal(versionAt(join(wt, "node_modules"), "dep-a"), "1.0.0");
  assert.ok(existsSync(join(folder, ".workbench-deps")), "the stamp marks the folder complete");
  assert.ok(existsSync(join(folder, "ci.log")), "npm's output is kept beside it");
  const calls = ciCalls("alpha");
  assert.equal(calls.length, 1, calls.join("\n"));
  assert.match(calls[0] ?? "", new RegExp(`@ ${esc(folder)}\\.tmp-\\d+$`), "npm ci ran in a temporary folder");
  assert.match(calls[0] ?? "", /^ci .*--include=dev/, "dev dependencies are installed whatever NODE_ENV says");
});
test("(b) reused: a second worktree on the same lockfile links the same folder, no npm, stamp touched", () => {
  const wt = alpha.wt(2);
  const folder = folderOf("alpha");
  const stamp = join(folder, ".workbench-deps");
  ago(stamp, 1);
  const before = statSync(stamp).mtimeMs;
  const calls = npmCallCount();
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, new RegExp(`^deps: ${esc(folder)} \\(reused\\)`));
  assert.equal(npmCallCount(), calls, "npm was not called");
  assert.equal(readlinkSync(join(wt, "node_modules")), join(folder, "node_modules"));
  assert.ok(statSync(stamp).mtimeMs > before, "the stamp's last-used time moved");
});

// ── (b2) a shared folder changed since it was installed ──
for (const [name, what, change] of [
  // As a package changed in place leaves it: the package and npm's record both name version 2.
  ["bumped", "holds another version", (nm: string) => writeOwn(dirname(nm), "2.0.0")],
  // As `npm ci` run in a linked worktree leaves it: npm empties the folder through the link.
  ["emptied", "was emptied", (nm: string) => readdirSync(nm).forEach((e) => rmSync(join(nm, e), { recursive: true }))],
  // npm's record still names the package, and its folder is gone or holds nothing.
  ["pkggone", "lost a package npm recorded", (nm: string) => rmSync(join(nm, "dep-a"), { recursive: true })],
  ["pkgempty", "holds an emptied package", (nm: string) => rmSync(join(nm, "dep-a", "package.json"))],
] as const) {
  test(`(b2) a stamped folder that ${what} is installed again, and kept when that fails`, () => {
    const wt = makeRepo(name, "a-1.0.0").wt(1);
    const folder = folderOf(name);
    assert.match(run(wt).stdout, /\(installed\)/);
    change(join(wt, "node_modules"));
    const changed = readdirSync(join(folder, "node_modules"));
    const failed = run(wt, { STUB_NPM_MODE: "fail" });
    assert.equal(failed.rc, 4, failed.out);
    assert.deepEqual(readdirSync(join(folder, "node_modules")), changed, "the folder is left for the next run");
    const r = run(wt);
    assert.equal(r.rc, 0, r.out);
    assert.match(r.stdout, new RegExp(`^deps: ${esc(folder)} \\(installed\\)`));
    assert.equal(versionAt(join(wt, "node_modules"), "dep-a"), "1.0.0");
    assert.match(run(wt).stdout, /\(reused\)/);
  });
}

// ── (c) install failure, malformed lockfile ──
test("(c) install failure: exit 4, the ci.log tail named, no folder left, own folder untouched", () => {
  const repo = makeRepo("fails", "a-1.0.0");
  const wt = repo.wt(1);
  const nm = writeOwn(wt, "0.9.0");
  const own = snapshot(nm);
  const r = run(wt, { STUB_NPM_MODE: "fail" });
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: install failed — /);
  assert.match(r.out, /No matching version found for dep-a/);
  assert.deepEqual(
    readdirSync(ROOT).filter((e) => e.startsWith("fails-") && !e.endsWith(".lock")),
    [],
    "no folder or temporary folder left",
  );
  assert.ok(isRealDir(nm), "the own folder is still a folder");
  assert.deepEqual(snapshot(nm), own, "the own folder is unchanged, byte for byte");
});
test("(c) a package-lock.json that is not JSON: exit 4, named", () => {
  const repo = makeRepo("badjson", "a-1.0.0");
  const wt = repo.wt(1);
  writeFileSync(join(wt, "package-lock.json"), "{ not json");
  const r = run(wt);
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: package-lock\.json is not valid JSON/);
  assert.equal(existsSync(join(wt, "node_modules")), false);
});

// ── (c2) two first runs at once ──
test("(c2) two first runs on one lockfile: one installs, the other waits and reuses", async () => {
  const repo = makeRepo("both", "a-1.0.0");
  const fifo = join(TMP, "both.fifo");
  execFileSync("mkfifo", [fifo]);
  const env = { STUB_NPM_MODE: "block", STUB_NPM_FIFO: fifo };
  const one = runAsync(repo.wt(1), env);
  const two = runAsync(repo.wt(2), env);
  await waitUntil(() => ciCalls("both").length === 1, "the first run's npm ci");
  await waitUntil(
    () => [one.child.pid, two.child.pid].some((p) => p !== undefined && hasChild(p, "flock")),
    "the second run waiting on the install lock",
  );
  writeFileSync(fifo, "go");
  const [a, b] = await Promise.all([one.done, two.done]);
  assert.equal(a.rc, 0, a.out);
  assert.equal(b.rc, 0, b.out);
  const statuses = [a.out, b.out].map((o) => /\((installed|reused)\)/.exec(o)?.[1]).sort();
  assert.deepEqual(statuses, ["installed", "reused"], `${a.out}\n${b.out}`);
  assert.equal(ciCalls("both").length, 1, "npm ci ran once");
});

// ── (c3) an interrupted install ──
test("(c3) a run killed mid-install leaves only its temporary folder; the next run removes it and installs", async () => {
  const wt = makeRepo("interrupted", "a-1.0.0").wt(1);
  const folder = folderOf("interrupted");
  const pidfile = join(TMP, "interrupted.pid");
  const killed = runAsync(wt, { STUB_NPM_MODE: "hang", STUB_NPM_PIDFILE: pidfile });
  await waitUntil(() => existsSync(pidfile) && readFileSync(pidfile, "utf8") !== "", "the install to start");
  const npmPid = Number(readFileSync(pidfile, "utf8"));
  killed.child.kill("SIGKILL");
  process.kill(npmPid, "SIGKILL");
  await killed.done;
  await waitUntil(() => !alive(npmPid), "the killed install to be gone");
  assert.equal(existsSync(folder), false, "a killed install never leaves the folder itself");
  assert.equal(
    readdirSync(ROOT).filter((e) => e.startsWith(`${basename(folder)}.tmp-`)).length,
    1,
    "only its temporary folder is left",
  );
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /\(installed\)/);
  assert.deepEqual(
    readdirSync(ROOT).filter((e) => e.startsWith(`${basename(folder)}.tmp-`)),
    [],
    "the dead run's temporary folder is gone",
  );
  assert.ok(existsSync(join(folder, ".workbench-deps")));
  assert.equal(versionAt(join(wt, "node_modules"), "dep-a"), "1.0.0");
});

// ── (d) the lock held too long ──
test("(d) another run holding the install lock past the wait: exit 4, named", async () => {
  const repo = makeRepo("held", "a-1.0.0");
  const holder = await holdLock(`${folderOf("held")}.lock`);
  try {
    const r = run(repo.wt(1), { QA_DEPS_LOCK_WAIT_S: "1" });
    assert.equal(r.rc, 4, r.out);
    assert.match(r.out, /deps: another run has held the install lock/);
    assert.equal(existsSync(join(repo.wt(1), "node_modules")), false);
  } finally {
    release(holder);
  }
});

// ── (e) npm hangs ──
test("(e) npm ci that never finishes is killed at the limit: exit 4, timeout named, folder removed", async () => {
  const repo = makeRepo("hangs", "a-1.0.0");
  const pidfile = join(TMP, "hang.pid");
  const r = run(repo.wt(1), {
    STUB_NPM_MODE: "hang",
    STUB_NPM_PIDFILE: pidfile,
    QA_DEPS_NPM_TIMEOUT_MS: "1500",
  });
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: install timed out after /);
  const pid = Number(readFileSync(pidfile, "utf8"));
  await waitUntil(() => !alive(pid), `the hung npm (pid ${pid}) to be gone`);
  assert.deepEqual(
    readdirSync(ROOT).filter((e) => e.startsWith("hangs-") && !e.endsWith(".lock")),
    [],
  );
});

// ── (f) the worktree's own install ──
test("(f) own install matching the lockfile is kept, no npm call", () => {
  const repo = makeRepo("ownok", "a-1.0.0");
  const wt = repo.wt(1);
  writeOwn(wt, "1.0.0");
  const calls = npmCallCount();
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, new RegExp(`^deps: ${esc(join(wt, "node_modules"))} \\(own\\)`));
  assert.equal(npmCallCount(), calls);
  assert.ok(isRealDir(join(wt, "node_modules")), "still the worktree's own folder");
});
test("(f) own install newer than the lockfile but at the wrong version is replaced by the link", () => {
  const repo = makeRepo("ownstale", "a-1.0.0");
  const wt = repo.wt(1);
  const nm = writeOwn(wt, "0.9.0");
  const future = Date.now() / 1000 + DAY_S;
  utimesSync(join(nm, ".package-lock.json"), future, future);
  const folder = folderOf("ownstale");
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, new RegExp(`^deps: ${esc(folder)} \\(replaced own\\)`));
  assert.equal(readlinkSync(join(wt, "node_modules")), join(folder, "node_modules"));
  assert.ok(existsSync(join(folder, ".workbench-deps")));
  assert.deepEqual(
    readdirSync(wt).filter((e) => e.startsWith("node_modules.")),
    [],
    "no renamed-aside folder left",
  );
});

// ── (f2) a hand-made folder at the target name ──
test("(f2) an unstamped folder that matches is adopted, never stamped, never pruned", () => {
  const repo = makeRepo("handmade", "a-1.0.0");
  const wt = repo.wt(1);
  const folder = folderOf("handmade");
  writeOwn(folder, "1.0.0");
  const calls = npmCallCount();
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, new RegExp(`^deps: ${esc(folder)} \\(adopted\\)`));
  assert.equal(npmCallCount(), calls);
  assert.equal(existsSync(join(folder, ".workbench-deps")), false, "no stamp written");
  assert.equal(readlinkSync(join(wt, "node_modules")), join(folder, "node_modules"));
  ago(folder, 31);
  ago(join(folder, "node_modules"), 31);
  const again = run(wt);
  assert.equal(again.rc, 0, again.out);
  assert.ok(existsSync(join(folder, "node_modules", "dep-a")), "an unstamped folder is never pruned");
});
test("(f2) an unstamped folder that does not match: exit 4 naming it, folder unchanged", () => {
  const repo = makeRepo("handbad", "a-1.0.0");
  const folder = folderOf("handbad");
  const nm = writeOwn(folder, "0.9.0");
  const before = snapshot(nm);
  const r = run(repo.wt(1));
  assert.equal(r.rc, 4, r.out);
  assert.ok(r.out.includes(folder), r.out);
  assert.deepEqual(snapshot(nm), before);
  assert.equal(existsSync(join(folder, ".workbench-deps")), false);
});

test("(f) own install whose record names a package that is not there is replaced by the link", () => {
  const wt = makeRepo("owngone", "a-1.0.0").wt(1);
  rmSync(join(writeOwn(wt, "1.0.0"), "dep-a"), { recursive: true });
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /\(replaced own\)/);
  assert.equal(versionAt(join(wt, "node_modules"), "dep-a"), "1.0.0");
});

// ── (f3) something else at a path this script would remove ──
for (const [name, what, place] of [
  ["filefolder", "a file", (folder: string) => writeFileSync(folder, "someone's notes\n")],
  ["linkfolder", "a dangling link", (folder: string) => symlinkSync(join(TMP, "nowhere"), folder)],
  [
    "linkstamped",
    "a link to a stamped folder that does not match",
    (folder: string) => {
      const elsewhere = join(TMP, "linkstamped-elsewhere");
      writeOwn(elsewhere, "0.9.0");
      writeFileSync(join(elsewhere, ".workbench-deps"), "");
      symlinkSync(elsewhere, folder);
    },
  ],
] as const) {
  test(`(f3) ${what} at the cache folder's path: exit 4 naming it, kept, no npm call`, () => {
    const wt = makeRepo(name, "a-1.0.0").wt(1);
    const folder = folderOf(name);
    place(folder);
    const read = () => (isLink(folder) ? readlinkSync(folder) : readFileSync(folder, "utf8"));
    const before = read();
    const calls = npmCallCount();
    const r = run(wt);
    assert.equal(r.rc, 4, r.out);
    assert.ok(r.out.includes(`${folder} was not made by this step`), r.out);
    assert.equal(read(), before);
    assert.equal(npmCallCount(), calls, "refused before installing");
    assert.equal(lstatSync(join(wt, "node_modules"), { throwIfNoEntry: false }), undefined, "nothing was linked");
  });
}
test("(f3) a file that takes the cache folder's path during the install is kept: exit 4", async () => {
  const wt = makeRepo("latefile", "a-1.0.0").wt(1);
  const folder = folderOf("latefile");
  const fifo = join(TMP, "latefile.fifo");
  execFileSync("mkfifo", [fifo]);
  const child = runAsync(wt, { STUB_NPM_MODE: "block", STUB_NPM_FIFO: fifo });
  await waitUntil(() => ciCalls("latefile").length === 1, "the install to start");
  writeFileSync(folder, "someone's notes\n");
  writeFileSync(fifo, "go");
  const r = await child.done;
  assert.equal(r.rc, 4, r.out);
  assert.equal(readFileSync(folder, "utf8"), "someone's notes\n");
  assert.deepEqual(
    readdirSync(ROOT).filter((e) => e.startsWith(`${basename(folder)}.tmp-`)),
    [],
    "the install's own temporary folder is gone",
  );
});
test("(f3) a file named like a dead run's temporary folder is kept", () => {
  const wt = makeRepo("tmpfile", "a-1.0.0").wt(1);
  const file = `${folderOf("tmpfile")}.tmp-${spawnSync("true").pid}`;
  writeFileSync(file, "someone's notes\n");
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.equal(readFileSync(file, "utf8"), "someone's notes\n");
});

// ── (g) the lockfile moves on one worktree ──
test("(g) a worktree whose lockfile moved relinks; an older worktree keeps its link", () => {
  const repo = makeRepo("moved", "a-1.0.0");
  const [older, newer] = [repo.wt(1), repo.wt(2)];
  assert.equal(run(older).rc, 0);
  assert.equal(run(newer).rc, 0);
  placeVariant(newer, "a-1.0.1");
  const r = run(newer);
  assert.equal(r.rc, 0, r.out);
  assert.equal(readlinkSync(join(newer, "node_modules")), join(folderOf("moved", LOCK_101), "node_modules"));
  assert.equal(versionAt(join(newer, "node_modules"), "dep-a"), "1.0.1");
  assert.equal(readlinkSync(join(older, "node_modules")), join(folderOf("moved"), "node_modules"));
  assert.equal(versionAt(join(older, "node_modules"), "dep-a"), "1.0.0");
});

// ── (h) a dangling link ──
test("(h) a link whose folder was removed is reinstalled and relinked", () => {
  const repo = makeRepo("dangle", "a-1.0.0");
  const wt = repo.wt(1);
  assert.equal(run(wt).rc, 0);
  rmSync(folderOf("dangle"), { recursive: true });
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /\(installed\)/);
  assert.equal(versionAt(join(wt, "node_modules"), "dep-a"), "1.0.0");
});

// ── (i) the shapes left as today ──
test("(i) a main checkout is not linked; a stale own install is noted", () => {
  const repo = makeRepo("mainco", "a-1.0.0");
  const r = run(repo.main);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /^deps: skipped — main checkout\n$/);
  assert.equal(existsSync(join(repo.main, "node_modules")), false);
  writeOwn(repo.main, "0.9.0");
  const stale = run(repo.main);
  assert.equal(stale.rc, 0, stale.out);
  assert.match(stale.stdout, /^deps: skipped — main checkout.*stale/);
  assert.ok(isRealDir(join(repo.main, "node_modules")));
});
test("(i) npm workspaces are skipped", () => {
  const wt = makeRepo("ws", "workspaces").wt(1);
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /^deps: skipped — npm workspaces/);
  assert.equal(existsSync(join(wt, "node_modules")), false);
});
test("(i) a lockfile naming a local file: package is skipped", () => {
  const wt = makeRepo("localpkg", "local-file").wt(1);
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /^deps: skipped — lockfile names a local package/);
  assert.equal(existsSync(join(wt, "node_modules")), false);
});
test("(i) no package-lock.json is skipped", () => {
  const wt = makeRepo("nolock", undefined, "", { "package.json": '{"name":"nolock"}\n' }).wt(1);
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /^deps: skipped — no package-lock\.json/);
  assert.equal(existsSync(join(wt, "node_modules")), false);
});
test("(i) a folder outside git is skipped", () => {
  const plain = join(TMP, "plain");
  placeVariant(plain, "a-1.0.0");
  const r = run(plain);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /^deps: skipped — not a git worktree/);
  assert.equal(existsSync(join(plain, "node_modules")), false);
});

// ── (i2) nothing can be written ──
test("(i2) a read-only cache root: exit 4, cannot write", () => {
  const roRoot = join(TMP, "ro-root");
  mkdirSync(roRoot);
  chmodSync(roRoot, 0o555);
  readOnly.push(roRoot);
  const wt = makeRepo("rocache", "a-1.0.0").wt(1);
  const r = run(wt, { QA_DEPS_ROOT: roRoot });
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: cannot write /);
  assert.equal(existsSync(join(wt, "node_modules")), false);
});
test("(i2) a read-only worktree with a link elsewhere: exit 4, the old link unchanged", () => {
  const wt = makeRepo("rolink", "a-1.0.0").wt(1);
  const elsewhere = join(TMP, "elsewhere", "node_modules");
  mkdirSync(elsewhere, { recursive: true });
  symlinkSync(elsewhere, join(wt, "node_modules"));
  chmodSync(wt, 0o555);
  readOnly.push(wt);
  const r = run(wt);
  chmodSync(wt, 0o755);
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: cannot write /);
  assert.equal(readlinkSync(join(wt, "node_modules")), elsewhere);
});
test("(i2) a read-only worktree with its own mismatched folder: exit 4, the folder still in place", () => {
  const wt = makeRepo("roown", "a-1.0.0").wt(1);
  const nm = writeOwn(wt, "0.9.0");
  const own = snapshot(nm);
  chmodSync(wt, 0o555);
  readOnly.push(wt);
  const r = run(wt);
  chmodSync(wt, 0o755);
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: cannot write /);
  assert.ok(isRealDir(nm));
  assert.deepEqual(snapshot(nm), own);
});
test("(i2) the link failing after the own folder was set aside: it is renamed back, exit 4", () => {
  const wt = makeRepo("faillink", "a-1.0.0").wt(1);
  const nm = writeOwn(wt, "0.9.0");
  const own = snapshot(nm);
  const r = run(wt, { QA_DEPS_FAIL_LINK: "1" });
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: cannot write /);
  assert.ok(isRealDir(nm), "the own folder is back at node_modules");
  assert.deepEqual(snapshot(nm), own);
  assert.deepEqual(
    readdirSync(wt).filter((e) => e.startsWith("node_modules.")),
    [],
  );
});

// ── (j) git does not see the link; (l) a monorepo's two shapes ──
const excludeLines = (main: string) =>
  readFileSync(join(main, ".git", "info", "exclude"), "utf8")
    .split("\n")
    .filter((l) => l.includes("node_modules"));
test("(l)(j) app below the root, lockfile at the root: linked at the root, /node_modules excluded once", () => {
  const repo = makeRepo("monoroot", "a-1.0.0", "", { "apps/x/index.html": "<h1>x</h1>\n" });
  const wt = repo.wt(1);
  const r = run(join(wt, "apps", "x"));
  assert.equal(r.rc, 0, r.out);
  assert.ok(isLink(join(wt, "node_modules")), "linked beside the root lockfile");
  assert.equal(existsSync(join(wt, "apps", "x", "node_modules")), false);
  assert.equal(run(join(wt, "apps", "x")).rc, 0);
  assert.deepEqual(excludeLines(repo.main), ["/node_modules"]);
  assert.equal(git(wt, "status", "--porcelain", "--untracked-files=all"), "");
});
test("(l)(j) app with its own lockfile below the root: linked there, /apps/x/node_modules excluded once", () => {
  const repo = makeRepo("mononest", "a-1.0.0", "apps/x");
  const wt = repo.wt(1);
  const r = run(join(wt, "apps", "x"));
  assert.equal(r.rc, 0, r.out);
  assert.ok(isLink(join(wt, "apps", "x", "node_modules")));
  assert.equal(existsSync(join(wt, "node_modules")), false);
  assert.equal(run(join(wt, "apps", "x")).rc, 0);
  assert.deepEqual(excludeLines(repo.main), ["/apps/x/node_modules"]);
  assert.equal(git(wt, "status", "--porcelain", "--untracked-files=all"), "");
});
test("(j) a read-only info/exclude: a note, and the link is still made", () => {
  const repo = makeRepo("roexcl", "a-1.0.0");
  const exclude = join(repo.main, ".git", "info", "exclude");
  chmodSync(exclude, 0o444);
  readOnly.push(exclude);
  const wt = repo.wt(1);
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /\(installed\).*info\/exclude/);
  assert.ok(isLink(join(wt, "node_modules")));
});

// ── (m) malformed input and mismatched installs ──
test("(m) an install whose result does not match the lockfile is refused, not stamped", () => {
  const wt = makeRepo("wrongver", "a-1.0.0").wt(1);
  const r = run(wt, { STUB_NPM_MODE: "wrong" });
  assert.equal(r.rc, 4, r.out);
  assert.match(
    r.out,
    /deps: install did not match package-lock\.json — node_modules\/dep-a is 9\.9\.9, the lockfile names 1\.0\.0/,
  );
  assert.deepEqual(
    readdirSync(ROOT).filter((e) => e.startsWith("wrongver-") && !e.endsWith(".lock")),
    [],
  );
  assert.equal(existsSync(join(wt, "node_modules")), false);
});
test("(m) the lockfile changing while a run waits for the lock: the folder holds the bytes it was named for, and the worktree is not linked to it", async () => {
  const wt = makeRepo("lockrace", "a-1.0.0").wt(1);
  const folder = folderOf("lockrace");
  const holder = await holdLock(`${folder}.lock`);
  const waiting = runAsync(wt);
  try {
    await waitUntil(
      () => waiting.child.pid !== undefined && hasChild(waiting.child.pid, "flock"),
      "the run to wait on the lock",
    );
    placeVariant(wt, "a-1.0.1");
  } finally {
    release(holder);
  }
  const r = await waiting.done;
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: package-lock\.json changed while this run was preparing its packages — run it again/);
  assert.equal(
    existsSync(join(wt, "node_modules")),
    false,
    "the worktree is not linked to the old lockfile's packages",
  );
  assert.equal(readFileSync(join(folder, "package-lock.json"), "utf8"), readFileSync(LOCK_100, "utf8"));
  assert.equal(versionAt(join(folder, "node_modules"), "dep-a"), "1.0.0");
  const again = run(wt);
  assert.equal(again.rc, 0, again.out);
  assert.equal(versionAt(join(wt, "node_modules"), "dep-a"), "1.0.1");
});
test("(m) a lockfile that is JSON but not a lockfile: exit 4, named", () => {
  for (const [name, body] of [
    ["lknull", "null\n"],
    ["lkempty", "{}\n"],
    ["lkpkgs", '{"lockfileVersion":3,"packages":[]}\n'],
    ["lkentry", '{"lockfileVersion":3,"packages":{"node_modules/dep-a":null}}\n'],
    ["lkresolved", '{"lockfileVersion":3,"packages":{"node_modules/dep-a":{"version":"1.0.0","resolved":42}}}\n'],
    ["lkversion", '{"lockfileVersion":3,"packages":{"node_modules/dep-a":{"version":7}}}\n'],
    ["lkoptional", '{"lockfileVersion":3,"packages":{"node_modules/dep-a":{"version":"1.0.0","optional":"yes"}}}\n'],
    ["lkfileversion", '{"lockfileVersion":"3","packages":{}}\n'],
  ] as const) {
    const wt = makeRepo(name, "a-1.0.0").wt(1);
    writeFileSync(join(wt, "package-lock.json"), body);
    const r = run(wt);
    assert.equal(r.rc, 4, `${name}: ${r.out}`);
    assert.match(r.out, /deps: package-lock\.json is not a lockfile/, name);
    assert.equal(existsSync(join(wt, "node_modules")), false, name);
  }
});
test("(m) a node_modules that is a file is refused and kept as it is", () => {
  const wt = makeRepo("nmfile", "a-1.0.0").wt(1);
  writeFileSync(join(wt, "node_modules"), "not a folder\n");
  const r = run(wt);
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: .*node_modules is neither a folder nor a link/);
  assert.equal(readFileSync(join(wt, "node_modules"), "utf8"), "not a folder\n");
});
test("(m) an own install missing a devOptional package is replaced", () => {
  const wt = makeRepo("devopt", "a-1.0.0").wt(1);
  const lock = JSON.parse(readFileSync(LOCK_100, "utf8")) as { packages: Record<string, unknown> };
  lock.packages["node_modules/dep-dev"] = { version: "3.0.0", dev: true, devOptional: true };
  writeFileSync(join(wt, "package-lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
  writeOwn(wt, "1.0.0");
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /\(replaced own\)/);
  assert.equal(versionAt(join(wt, "node_modules"), "dep-dev"), "3.0.0");
});
test("(m) a lockfile that cannot be read: exit 4, named", () => {
  const wt = makeRepo("lkunread", "a-1.0.0").wt(1);
  chmodSync(join(wt, "package-lock.json"), 0o000);
  readOnly.push(join(wt, "package-lock.json"));
  const r = run(wt);
  chmodSync(join(wt, "package-lock.json"), 0o644);
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: cannot read .*package-lock\.json/);
});
test("(m) a lockfile with no dependencies installs an empty folder and links it", () => {
  const wt = makeRepo("nodeps", "a-1.0.0").wt(1);
  writeFileSync(join(wt, "package.json"), '{"name":"nodeps","version":"0.0.0","private":true}\n');
  writeFileSync(
    join(wt, "package-lock.json"),
    '{"name":"nodeps","lockfileVersion":3,"requires":true,"packages":{"":{"name":"nodeps"}}}\n',
  );
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /\(installed\)/);
  assert.ok(isRealDir(readlinkSync(join(wt, "node_modules"))), "the link's target exists");
});
test("(m) a hand-made folder for a lockfile with no dependencies is adopted only when its node_modules is there and empty", () => {
  const lockNoDeps = '{"name":"handempty","lockfileVersion":3,"requires":true,"packages":{"":{"name":"handempty"}}}\n';
  const repo = makeRepo("handempty", "a-1.0.0");
  const wt = repo.wt(1);
  writeFileSync(join(wt, "package.json"), '{"name":"handempty","version":"0.0.0","private":true}\n');
  writeFileSync(join(wt, "package-lock.json"), lockNoDeps);
  const folder = join(ROOT, `handempty-${createHash("sha256").update(lockNoDeps).digest("hex").slice(0, 12)}`);
  mkdirSync(folder, { recursive: true });
  const missing = run(wt);
  assert.equal(missing.rc, 4, missing.out);
  assert.ok(missing.out.includes(folder), missing.out);
  assert.equal(existsSync(join(wt, "node_modules")), false, "no dangling link");
  mkdirSync(join(folder, "node_modules", "stray"), { recursive: true });
  const stray = run(wt);
  assert.equal(stray.rc, 4, stray.out);
  rmSync(join(folder, "node_modules", "stray"), { recursive: true });
  const empty = run(wt);
  assert.equal(empty.rc, 0, empty.out);
  assert.match(empty.stdout, /\(adopted\)/);
});
test("(m) a hand-made empty folder whose npm record cannot be read, or whose node_modules cannot be listed, is refused with exit 4", () => {
  const lockNoDeps =
    '{"name":"handbroken","lockfileVersion":3,"requires":true,"packages":{"":{"name":"handbroken"}}}\n';
  const wt = makeRepo("handbroken", "a-1.0.0").wt(1);
  writeFileSync(join(wt, "package.json"), '{"name":"handbroken","version":"0.0.0","private":true}\n');
  writeFileSync(join(wt, "package-lock.json"), lockNoDeps);
  const folder = join(ROOT, `handbroken-${createHash("sha256").update(lockNoDeps).digest("hex").slice(0, 12)}`);
  mkdirSync(join(folder, "node_modules", ".package-lock.json"), { recursive: true });
  const unreadable = run(wt);
  assert.equal(unreadable.rc, 4, unreadable.out);
  assert.ok(unreadable.out.includes(folder), unreadable.out);
  rmSync(join(folder, "node_modules", ".package-lock.json"), { recursive: true });
  // Searchable but not listable: the record's absence reads as ENOENT, the listing fails.
  chmodSync(join(folder, "node_modules"), 0o300);
  readOnly.push(join(folder, "node_modules"));
  const unlisted = run(wt);
  chmodSync(join(folder, "node_modules"), 0o755);
  assert.equal(unlisted.rc, 4, unlisted.out);
  assert.match(unlisted.out, /^deps: /m);
  assert.equal(existsSync(join(wt, "node_modules")), false);
});
test("(m) an own matching install prunes its own hash's old stamped folder too", () => {
  const wt = makeRepo("ownself", "a-1.0.0").wt(1);
  writeOwn(wt, "1.0.0");
  const mine = folderOf("ownself");
  mkdirSync(join(mine, "node_modules"), { recursive: true });
  writeFileSync(join(mine, ".workbench-deps"), "");
  ago(join(mine, ".workbench-deps"), 31);
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /\(own\)/);
  assert.equal(existsSync(mine), false);
});
test("(m) a lockfile folder named with a backslash is excluded literally", () => {
  const repo = makeRepo("slashdir", "a-1.0.0", "apps/a\\b", { "apps/a/b/README.md": "x\n" });
  const wt = repo.wt(1);
  const r = run(join(wt, "apps", "a\\b"));
  assert.equal(r.rc, 0, r.out);
  assert.deepEqual(excludeLines(repo.main), ["/apps/a\\\\b/node_modules"]);
  assert.equal(git(wt, "status", "--porcelain", "--untracked-files=all"), "");
});
test("(m) an own matching install still prunes", () => {
  const wt = makeRepo("ownprune", "a-1.0.0").wt(1);
  writeOwn(wt, "1.0.0");
  const stale = join(ROOT, "ownprune-old-eeeeeeeeeeee");
  mkdirSync(join(stale, "node_modules"), { recursive: true });
  writeFileSync(join(stale, ".workbench-deps"), "");
  ago(join(stale, ".workbench-deps"), 31);
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /\(own\)/);
  assert.equal(existsSync(stale), false);
});
test("(m) a lockfile folder named with glob characters is excluded literally", () => {
  const repo = makeRepo("globdir", "a-1.0.0", "apps/[x]", { "apps/x/README.md": "x\n" });
  const wt = repo.wt(1);
  const r = run(join(wt, "apps", "[x]"));
  assert.equal(r.rc, 0, r.out);
  assert.ok(isLink(join(wt, "apps", "[x]", "node_modules")));
  assert.deepEqual(excludeLines(repo.main), ["/apps/\\[x\\]/node_modules"]);
  assert.equal(git(wt, "status", "--porcelain", "--untracked-files=all"), "");
});

// ── (k) pruning ──
/** A cache folder `name` under ROOT, stamped or not, last used `days` ago. */
function cacheFolder(name: string, stamped: boolean, days: number): string {
  const dir = join(ROOT, name);
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  if (stamped) {
    writeFileSync(join(dir, ".workbench-deps"), "");
    ago(join(dir, ".workbench-deps"), days);
  }
  ago(dir, days);
  return dir;
}
test("(k) prune: a stamped folder unused for 31 days goes; unstamped and locked ones stay", async () => {
  const wt = makeRepo("prune", "a-1.0.0").wt(1);
  const old = cacheFolder("gone-aaaaaaaaaaaa", true, 31);
  const recent = cacheFolder("recent-aaaaaaaaaaaa", true, 29);
  const hand = cacheFolder("hand-bbbbbbbbbbbb", false, 31);
  const locked = cacheFolder("locked-cccccccccccc", true, 31);
  const holder = await holdLock(`${locked}.lock`);
  try {
    const r = run(wt);
    assert.equal(r.rc, 0, r.out);
  } finally {
    release(holder);
  }
  assert.equal(existsSync(old), false, "the old stamped folder was pruned");
  assert.ok(existsSync(recent), "a folder used 29 days ago stays");
  assert.ok(existsSync(hand), "an unstamped folder is never pruned");
  assert.ok(existsSync(locked), "a folder whose lock is held is skipped");
});
test("(k) prune: a link to an old stamped folder is not this script's, and stays", () => {
  const wt = makeRepo("prunelink", "a-1.0.0").wt(1);
  const elsewhere = join(TMP, "prunelink-elsewhere");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, ".workbench-deps"), "");
  ago(join(elsewhere, ".workbench-deps"), 31);
  const link = join(ROOT, "linked-ffffffffffff");
  symlinkSync(elsewhere, link);
  const r = run(wt);
  assert.equal(r.rc, 0, r.out);
  assert.ok(isLink(link));
});
test("(k) prune: a folder reused between the scan and the lock stays", async () => {
  const wt = makeRepo("prunerace", "a-1.0.0").wt(1);
  assert.equal(run(wt).rc, 0, "the worktree's own folder exists first");
  const raced = cacheFolder("raced-dddddddddddd", true, 31);
  const fifo = join(TMP, "prune.fifo");
  execFileSync("mkfifo", [fifo]);
  const child = runAsync(wt, { QA_DEPS_PRUNE_PAUSE_FIFO: fifo });
  await waitUntil(() => existsSync(`${fifo}.at`), "the prune to pause before the lock");
  assert.equal(readFileSync(`${fifo}.at`, "utf8"), raced);
  const now = Date.now() / 1000;
  utimesSync(join(raced, ".workbench-deps"), now, now);
  writeFileSync(fifo, "go");
  const r = await child.done;
  assert.equal(r.rc, 0, r.out);
  assert.ok(existsSync(raced), "the age is checked again under the lock");
});

// ── (n) a machine with neither flock(1) nor timeout(1), as a stock Mac is ──
const PLAIN = join(TMP, "no-flock-bin");
mkdirSync(PLAIN);
for (const tool of ["git", "sh"])
  symlinkSync(execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim(), join(PLAIN, tool));
copyFileSync(join(BIN, "npm"), join(PLAIN, "npm"));
test("(n) no flock or timeout: installed, reused, and no lock left behind", () => {
  const repo = makeRepo("noflock", "a-1.0.0");
  const first = run(repo.wt(1), { PATH: PLAIN });
  assert.equal(first.rc, 0, first.out);
  assert.match(first.stdout, /\(installed\)/);
  const second = run(repo.wt(2), { PATH: PLAIN });
  assert.match(second.stdout, /\(reused\)/, second.out);
  assert.equal(existsSync(`${folderOf("noflock")}.lock.held`), false);
});
test("(n) no flock: a lock a live process holds is reported, one a dead process left is taken over", () => {
  const repo = makeRepo("plainheld", "a-1.0.0");
  const held = `${folderOf("plainheld")}.lock.held`;
  mkdirSync(held, { recursive: true });
  writeFileSync(join(held, "pid"), String(process.pid));
  const busy = run(repo.wt(1), { PATH: PLAIN, QA_DEPS_LOCK_WAIT_S: "1" });
  assert.equal(busy.rc, 4, busy.out);
  assert.match(busy.out, /another run has held the install lock for 1s/);
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  writeFileSync(join(held, "pid"), String(gone));
  const taken = run(repo.wt(1), { PATH: PLAIN, QA_DEPS_LOCK_WAIT_S: "1" });
  assert.equal(taken.rc, 0, taken.out);
});
test("(n) no timeout: npm ci that never finishes is still killed at the limit", async () => {
  const pidfile = join(TMP, "plain-hang.pid");
  const r = run(makeRepo("plainhangs", "a-1.0.0").wt(1), {
    PATH: PLAIN,
    STUB_NPM_MODE: "hang",
    STUB_NPM_PIDFILE: pidfile,
    QA_DEPS_NPM_TIMEOUT_MS: "1500",
  });
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: install timed out after /);
  const pid = Number(readFileSync(pidfile, "utf8"));
  await waitUntil(() => !alive(pid), `the hung npm (pid ${pid}) to be gone`);
});

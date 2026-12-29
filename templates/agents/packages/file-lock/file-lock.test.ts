// file-lock.test.ts — peer of file-lock.ts: one exclusive flock(2) per call.
// Run: node --test --experimental-strip-types packages/file-lock/file-lock.test.ts
//
// Every case runs the package the way a script does: a child `node` that
// imports it and takes the lock, so two takers are two processes, as they are
// in use (a flock is per open file description; one process cannot contend
// with itself the way two do).

import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CHILD_LIMIT_MS } from "../test-limits/test-limits.ts";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "file-lock.ts");
const TMP = mkdtempSync(join(tmpdir(), "file-lock-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

// The taker: `taker.ts <lock> <mode> [waitSeconds] [holdMs]`. Its lines on
// stdout say what happened, in order, written synchronously so a SIGKILL
// cannot lose one already printed.
const TAKER = join(TMP, "taker.ts");
writeFileSync(
  TAKER,
  `import { writeSync } from "node:fs";
import { LockError, withLock } from ${JSON.stringify(pathToFileURL(PKG).href)};
const [path, mode, wait, hold] = process.argv.slice(2);
const say = (l: string): void => { writeSync(1, l + "\\n"); };
const sleep = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const opts = {
  ...(wait ? { waitSeconds: Number(wait) } : {}),
  ...(mode.startsWith("shared-") ? { shared: true } : {}),
  ...(mode === "hooks"
    ? { onHeld: (fd: number) => say("held " + fd), onReleased: (fd: number) => say("released " + fd) }
    : {}),
};
const t0 = Date.now();
try {
  withLock(path, () => {
    say("RAN " + (Date.now() - t0));
    if (mode === "hold" || mode === "shared-hold") sleep(Number(hold));
    if (mode === "throw") throw new Error("boom");
    if (mode === "hooks") say("fn");
  }, opts);
  say("DONE");
} catch (e) {
  if (e instanceof LockError) say("LOCKERR " + e.status + " " + e.message);
  else say("THREW " + (e as Error).message);
  // Stay alive, so a release seen by another process is the code's, not the kernel's at exit.
  if (mode === "throw" && hold) sleep(Number(hold));
}
`,
);

// A holder's hold with no end of its own (Atomics.wait with no timeout): only the case's kill releases it.
const FOREVER = Number.POSITIVE_INFINITY;

interface R {
  out: string;
  rc: number | null;
}
function take(lock: string, mode: string, wait = "", hold = "", env: NodeJS.ProcessEnv = process.env): R {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", TAKER, lock, mode, wait, hold], {
    encoding: "utf8",
    env,
    timeout: CHILD_LIMIT_MS,
  });
  if (r.error) throw r.error;
  return { out: r.stdout.trim(), rc: r.status };
}
/**
 * Start a taker in the background and resolve once its output shows `marker` (default: it holds the lock).
 * A case holds it for FOREVER and kills it when done, so no timer decides when it lets go.
 */
function holder(lock: string, holdMs: number, mode = "hold", marker = "RAN "): Promise<ChildProcess> {
  const c = spawn(process.execPath, ["--experimental-strip-types", TAKER, lock, mode, "", String(holdMs)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((ok, no) => {
    let buf = "";
    c.stdout?.on("data", (d: Buffer) => {
      buf += d.toString();
      if (buf.includes(marker)) ok(c);
    });
    c.on("exit", () => no(new Error(`holder exited before holding: ${buf}`)));
  });
}
const exited = (c: ChildProcess): Promise<void> =>
  new Promise((ok) => {
    if (c.exitCode !== null || c.signalCode !== null) ok();
    else c.on("exit", () => ok());
  });
let n = 0;
const lockPath = (): string => {
  const d = join(TMP, `case-${++n}`);
  mkdirSync(d);
  return join(d, "x.lock");
};

/** A taker started in the background: its output so far, its exit, and `stop` for its group. */
function takeAsync(
  lock: string,
  mode: string,
  wait = "",
): { child: ChildProcess; out: () => string; done: Promise<number | null>; stop: () => void } {
  const c = spawn(process.execPath, ["--experimental-strip-types", TAKER, lock, mode, wait, ""], {
    stdio: ["ignore", "pipe", "inherit"],
    detached: true,
  });
  // Its own process group: the lock is taken through a `flock` child that waits synchronously,
  // so stopping the program alone would leave that child holding the lock's descriptor.
  const stop = (): void => {
    try {
      if (c.pid !== undefined) process.kill(-c.pid, "SIGKILL");
    } catch {
      // the group has already gone
    }
  };

  let buf = "";
  c.stdout?.on("data", (d: Buffer) => {
    buf += d.toString();
  });
  const done = new Promise<number | null>((ok) => c.on("close", (code) => ok(code)));
  return { child: c, out: () => buf.trim(), done, stop };
}

test("a second process waits for a held lock and takes it once the first releases", async () => {
  // The holder is this process (holdLock), released when the test says, after
  // the kernel shows the taker blocked on it: no timer decides who holds it.
  const { flockWaiters, holdLock, untilFlockWaiter } = (await import(
    pathToFileURL(PKG).href
  )) as typeof import("./file-lock.ts");
  const lock = lockPath();
  const release = holdLock(lock);
  const t = takeAsync(lock, "run");
  try {
    await untilFlockWaiter(lock, CHILD_LIMIT_MS, "the second taker");
    assert.equal(flockWaiters(lock), 1, "one request waits");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(t.out(), "", "nothing ran while the lock was held");
    release();
    // Bounded from the release (a guard against a hang, never a judge of speed): a taker that never
    // ends is killed and the test fails naming it.
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        t.stop();
        reject(new Error(`the second taker did not finish within ${CHILD_LIMIT_MS} ms of the release`));
      }, CHILD_LIMIT_MS);
    });
    assert.equal(await Promise.race([t.done, limit]).finally(() => clearTimeout(timer)), 0);
    assert.match(t.out(), /^RAN \d+\nDONE$/, `the second taker ran once released: ${t.out()}`);
    assert.equal(flockWaiters(lock), 0, "and nothing waits after");
  } finally {
    release();
    t.stop();
  }
});

test("flockWaiters counts only requests blocked on this file; untilFlockWaiter fails naming the file and what it waited for", async () => {
  const { flockWaiters, holdLock, untilFlockWaiter } = (await import(
    pathToFileURL(PKG).href
  )) as typeof import("./file-lock.ts");
  const lock = lockPath();
  const other = lockPath();
  const release = holdLock(lock);
  const releaseOther = holdLock(other);
  const t = takeAsync(other, "run");
  try {
    await untilFlockWaiter(other, CHILD_LIMIT_MS, "the other taker");
    assert.equal(flockWaiters(lock), 0, "a held lock nobody waits on has no waiter, whatever waits on another file");
    await assert.rejects(untilFlockWaiter(lock, 200, "the missing taker"), (e: Error) => {
      assert.match(e.message, /the missing taker/);
      assert.ok(e.message.includes(lock), e.message);
      assert.match(e.message, /200 ms/);
      return true;
    });
  } finally {
    release();
    releaseOther();
    t.stop();
  }
  assert.throws(() => flockWaiters(join(TMP, "no-such.lock")), /ENOENT/);
});

test("shared holders run together, and an exclusive taker waits for them", async () => {
  const lock = lockPath();
  const h = await holder(lock, FOREVER, "shared-hold");
  try {
    const shared = take(lock, "shared-run", "1");
    assert.match(shared.out, /^RAN \d+\nDONE$/, `a second shared taker runs while the first holds: ${shared.out}`);
    const exclusive = take(lock, "run", "1");
    assert.doesNotMatch(exclusive.out, /RAN/, "an exclusive taker must not run while a shared lock is held");
    assert.match(exclusive.out, /^LOCKERR 1 .*1s wait/);
  } finally {
    h.kill("SIGKILL");
    await exited(h);
  }
});

test("a shared taker waits for an exclusive holder", async () => {
  const lock = lockPath();
  const h = await holder(lock, FOREVER);
  try {
    const shared = take(lock, "shared-run", "1");
    assert.doesNotMatch(shared.out, /RAN/, "a shared taker must not run while an exclusive lock is held");
    assert.match(shared.out, /^LOCKERR 1 /);
  } finally {
    h.kill("SIGKILL");
    await exited(h);
  }
});

test("a bounded wait on a held lock fails with a LockError naming the lock, and fn never runs", async () => {
  const lock = lockPath();
  const h = await holder(lock, FOREVER);
  try {
    const r = take(lock, "run", "1");
    assert.doesNotMatch(r.out, /RAN/, "fn must not run without the lock");
    assert.match(r.out, /^LOCKERR 1 /);
    assert.ok(r.out.includes(lock), `the error names ${lock}: ${r.out}`);
    assert.match(r.out, /1s wait/);
  } finally {
    h.kill("SIGKILL");
    await exited(h);
  }
});

test("a throwing fn releases the lock and its error reaches the caller", async () => {
  const lock = lockPath();
  // The thrower stays alive after catching, so the kernel's release at exit cannot stand in for withLock's.
  const t = await holder(lock, FOREVER, "throw", "THREW boom");
  try {
    const next = take(lock, "run", "1");
    assert.match(next.out, /^RAN \d+\nDONE$/, `another process gets it while the thrower is still alive: ${next.out}`);
  } finally {
    t.kill("SIGKILL");
    await exited(t);
  }
});

test("a holder killed with SIGKILL releases the lock", async () => {
  const lock = lockPath();
  const h = await holder(lock, FOREVER);
  h.kill("SIGKILL");
  await exited(h);
  const r = take(lock, "run", "2");
  assert.match(r.out, /^RAN \d+\nDONE$/);
});

test("onHeld gets the open descriptor before fn, onReleased after", () => {
  const lock = lockPath();
  const r = take(lock, "hooks");
  const m = r.out.match(/^held (\d+)\nRAN \d+\nfn\nreleased (\d+)\nDONE$/);
  assert.ok(m, `hook order: ${r.out}`);
  assert.equal(m[1], m[2], "the same descriptor both times");
  assert.ok(Number(m[1]) > 2, "a real file descriptor, not stdio");
});

// Stock macOS has no flock(1): with none on PATH the lock is the directory
// <lock>.held, which a second process waits on, a bounded wait gives up on,
// and a SIGKILLed holder's dead pid gives up to the next taker.
test("with no flock on PATH, the directory lock excludes, times out, and is taken over from a dead holder", async () => {
  const empty = join(TMP, "empty-bin");
  mkdirSync(empty, { recursive: true });
  const env = { ...process.env, PATH: empty };
  const lock = lockPath();
  assert.match(take(lock, "run", "", "", env).out, /^RAN \d+\nDONE$/, "it runs without flock");
  assert.equal(existsSync(`${lock}.held`), false, "and leaves no lock behind");
  const h = spawn(process.execPath, ["--experimental-strip-types", TAKER, lock, "hold", "", "60000"], {
    stdio: ["ignore", "pipe", "inherit"],
    env,
  });
  await new Promise<void>((ok) => h.stdout?.on("data", (d: Buffer) => d.toString().includes("RAN ") && ok()));
  const busy = take(lock, "run", "1", "", env);
  assert.doesNotMatch(busy.out, /RAN/, "a held directory lock excludes");
  assert.match(busy.out, /^LOCKERR 1 .*past the 1s wait/);
  h.kill("SIGKILL");
  await exited(h);
  assert.match(take(lock, "run", "2", "", env).out, /^RAN \d+\nDONE$/, "a dead holder's lock is taken over");
});

/** A child process that tries the lock with no wait: "took" or "busy". */
function tryOnce(path: string): string {
  const r = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--input-type=module",
      "-e",
      `import { withLock } from ${JSON.stringify(pathToFileURL(PKG).href)};
try { withLock(${JSON.stringify(path)}, () => {}, { waitSeconds: 0 }); console.log("took"); } catch { console.log("busy"); }`,
    ],
    { encoding: "utf8" },
  );
  return r.stdout.trim();
}

test("holdLock keeps the lock across async work until release(); another process is refused meanwhile and takes it after", async () => {
  const { holdLock } = (await import(pathToFileURL(PKG).href)) as typeof import("./file-lock.ts");
  const p = join(TMP, "hold.lock");
  const release = holdLock(p);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(tryOnce(p), "busy");
  release();
  release();
  assert.equal(tryOnce(p), "took");
});

// ---- Where a lock lives: homeLockPath and canonicalPath ----
//
// Each runs in a child `node` with its own HOME and TMPDIR, as a writer would,
// so the answer is what a program started that way computes.

/** Run `expr` (using homeLockPath / canonicalPath) in a child; its JSON value, or the error it threw. */
function inChild(expr: string, env: NodeJS.ProcessEnv, cwd?: string): { value?: string; error?: string } {
  const r = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--input-type=module",
      "-e",
      `import { canonicalPath, homeLockPath } from ${JSON.stringify(pathToFileURL(PKG).href)};
try { console.log(JSON.stringify({ value: ${expr} })); } catch (e) { console.log(JSON.stringify({ error: e.message })); }`,
    ],
    { encoding: "utf8", env: { ...process.env, ...env }, ...(cwd ? { cwd } : {}) },
  );
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim()) as { value?: string; error?: string };
}
let homes = 0;
/** A scratch HOME and two scratch temp folders. */
function scratch(): { home: string; tmpA: string; tmpB: string } {
  const d = join(TMP, `home-case-${++homes}`);
  const home = join(d, "home");
  const tmpA = join(d, "tmp-a");
  const tmpB = join(d, "tmp-b");
  for (const p of [home, tmpA, tmpB]) mkdirSync(p, { recursive: true });
  return { home, tmpA, tmpB };
}

test("homeLockPath gives <HOME>/.cache/<tool>/locks/<name>, creates the folder, and reads no TMPDIR", () => {
  const { home, tmpA, tmpB } = scratch();
  const a = inChild(`homeLockPath("record-sweep", "x.lock")`, { HOME: home, TMPDIR: tmpA });
  const b = inChild(`homeLockPath("record-sweep", "x.lock")`, { HOME: home, TMPDIR: tmpB });
  const want = join(home, ".cache", "record-sweep", "locks", "x.lock");
  assert.equal(a.value, want, JSON.stringify(a));
  assert.equal(b.value, want, "the same path under another TMPDIR");
  assert.ok(statSync(dirname(want)).isDirectory(), "the locks folder exists");
  assert.equal(existsSync(want), false, "the lock file itself is the taker's to open");
});

test("homeLockPath refuses an empty, slashed or dotted tool or name, and fails naming the folder it cannot make", () => {
  const { home, tmpA } = scratch();
  for (const [tool, name] of [
    ["", "x.lock"],
    ["record-sweep", ""],
    ["a/b", "x.lock"],
    ["record-sweep", "../x.lock"],
    ["..", "x.lock"],
    ["record-sweep", "a/x.lock"],
  ]) {
    const r = inChild(`homeLockPath(${JSON.stringify(tool)}, ${JSON.stringify(name)})`, { HOME: home, TMPDIR: tmpA });
    assert.equal(r.value, undefined, `${tool} / ${name} must not give a path`);
    assert.match(r.error ?? "", /lock (tool|name)/, `${tool} / ${name}: ${r.error}`);
  }
  // An unwritable .cache: the error names the folder, and no path comes back.
  mkdirSync(join(home, ".cache"));
  chmodSync(join(home, ".cache"), 0o500);
  try {
    const r = inChild(`homeLockPath("record-sweep", "x.lock")`, { HOME: home, TMPDIR: tmpA });
    assert.equal(r.value, undefined);
    assert.match(r.error ?? "", /EACCES/);
    assert.ok((r.error ?? "").includes(join(home, ".cache", "record-sweep")), r.error);
  } finally {
    chmodSync(join(home, ".cache"), 0o700);
  }
});

test("canonicalPath: a real path for an existing file, the same before it exists under a symlinked parent, a final symlink kept", () => {
  const { home, tmpA } = scratch();
  const env = { HOME: home, TMPDIR: tmpA };
  const real = join(home, "real");
  mkdirSync(real);
  const link = join(home, "link");
  symlinkSync(real, link);
  // (b) missing file under a symlinked parent: the parent's real path plus the name.
  const before = inChild(`canonicalPath(${JSON.stringify(join(link, "record.json"))})`, env);
  assert.equal(before.value, join(real, "record.json"), JSON.stringify(before));
  // (a) the file exists: its real path, equal to (b).
  writeFileSync(join(real, "record.json"), "[]");
  const after = inChild(`canonicalPath(${JSON.stringify(join(link, "record.json"))})`, env);
  assert.equal(after.value, before.value, "the same key before and after the file exists");
  // (c) several missing components under the symlinked parent.
  const deep = inChild(`canonicalPath(${JSON.stringify(join(link, "a", "b", "c.json"))})`, env);
  assert.equal(deep.value, join(real, "a", "b", "c.json"));
  // (d) a symlink as the last component is not followed.
  symlinkSync(join(real, "record.json"), join(real, "alias.json"));
  const alias = inChild(`canonicalPath(${JSON.stringify(join(link, "alias.json"))})`, env);
  assert.equal(alias.value, join(real, "alias.json"));
  // (e) a relative path resolves against the cwd first.
  const rel = inChild(`canonicalPath("record.json")`, env, link);
  assert.equal(rel.value, join(real, "record.json"));
  // A file where a folder should be: keyed like a missing path, never thrown.
  const under = inChild(`canonicalPath(${JSON.stringify(join(link, "record.json", "x"))})`, env);
  assert.equal(under.value, join(real, "record.json", "x"));
});

test("canonicalPath resolves '..' after a symlinked folder as the file system does, not by the text", () => {
  const { home, tmpA } = scratch();
  const env = { HOME: home, TMPDIR: tmpA };
  const real = join(home, "real");
  mkdirSync(join(real, "sub"), { recursive: true });
  symlinkSync(join(real, "sub"), join(home, "lk"));
  // home/lk/../x.json is real/x.json to the kernel (lk is real/sub, whose parent is real);
  // read as text it would be home/x.json, another record's key.
  const viaLink = `${home}/lk/../x.json`;
  const r = inChild(`canonicalPath(${JSON.stringify(viaLink)})`, env);
  assert.equal(r.value, join(real, "x.json"), JSON.stringify(r));
  assert.equal(r.value, inChild(`canonicalPath(${JSON.stringify(join(real, "x.json"))})`, env).value);
  // Relative, the same: lk/../x.json from home.
  assert.equal(inChild(`canonicalPath("lk/../x.json")`, env, home).value, join(real, "x.json"));
});

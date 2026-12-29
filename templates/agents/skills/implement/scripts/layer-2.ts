#!/usr/bin/env -S node --experimental-strip-types
// layer-2.ts — Layer 2 of /implement Phase 4 (unit + integration tests).
//
// Reads a NUL-separated file list from stdin. Groups the files by PACKAGE —
// the nearest folder above each one holding a package.json or a Makefile — and
// runs each package's tests, by convention, with no settings file:
//   the `test` npm script, else the `make test` target, else `node --test` over
//   the package's `*.test.{ts,js,mjs,cjs}` files where they sit.
// A file under `integrations/<name>/` or `packages/<name>/` with no package
// above it runs that folder's test files in place the same way, and so does a
// project's own code (`projects/<domain>/<slug>/…`): any file there but
// markdown selects it — code, and the fixtures a suite reads — while its
// markdown records move nothing a test reads.
//
// The in-place branch closes a hole, not a nicety: a layer that prints
// `WARN … skip` for a library with no test script reports PASS over test files
// it never executed. A project's suites ran under no gate the same way.
//
// peers: layer-1.ts, layer-3.ts
//
// Output (stdout, TAP-ish):
//   PASS: layer-2 (no tests in scope)
//   PASS: layer-2 apps/foo (npm test)
//   PASS: layer-2 integrations/bar (N tests)
//   FAIL: layer-2 apps/foo — see stderr
//   FAIL: layer-2 tools/gen — make cannot read the Makefile   (make's error on stderr)
//
// Exit:
//   0  all PASS
//   1  any FAIL

import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, type Dirent, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";

function err(msg: string): void {
  process.stderr.write(`${msg}\n`);
}
function out(msg: string): void {
  process.stdout.write(`${msg}\n`);
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** `git rev-parse --show-toplevel`, or "" outside a repo. */
function gitToplevel(): string {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.replace(/\n+$/, "") : "";
}

/**
 * Every path on stdin: NUL-terminated records, as validate.ts writes them, so a
 * path holding a newline is one record. No record is trimmed.
 */
function stdinPaths(): string[] {
  let text = "";
  try {
    text = readFileSync(0, "utf8");
  } catch {
    text = "";
  }
  return text.split("\0").filter((p) => p !== "");
}

const TEST_FILE = /\.test\.(ts|js|mjs|cjs)$/;

/** Installed dependencies, build output and git internals: never a package's own tests. */
const PRUNED = new Set(["node_modules", ".git", "dist", "build"]);

/**
 * Every `*.test.{ts,js,mjs,cjs}` regular file a package owns, never following
 * a symlink, sorted; nothing at all when the directory is not there. The walk
 * skips the PRUNED folders — dist/ and build/ hold emitted copies of the same
 * tests, which ran twice — and stops at a nested package (a folder below the
 * start with its own package.json or Makefile): that one is tested by its own
 * runner when it is in scope, never through its parent's `node --test`.
 */
function findTests(dir: string): string[] {
  const found: string[] = [];
  const walk = (d: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    if (d !== dir && entries.some((e) => (e.name === "package.json" || e.name === "Makefile") && e.isFile())) return;
    for (const e of entries) {
      const p = `${d}/${e.name}`;
      if (e.isDirectory()) {
        if (!PRUNED.has(e.name)) walk(p);
      } else if (e.isFile() && TEST_FILE.test(e.name)) {
        found.push(p);
      }
    }
  };
  walk(dir);
  return found.sort();
}

/**
 * Run a command with stdout and stderr interleaved into one capture, in the
 * order they were written — `(cd dir && cmd 2>&1) > file 2>&1`. A file rather
 * than two pipes, because two pipes lose the interleaving.
 */
function runMerged(cmd: string, args: string[], cwd: string): { ok: boolean; out: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), "layer-2-out-"));
  const file = join(dir, "out");
  const fd = openSync(file, "w");
  let ok = false;
  try {
    // A `node --test` started under another one reports to it and exits 0
    // whatever its tests did, so the parent's NODE_TEST_CONTEXT is not passed on.
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const r = spawnSync(cmd, args, { cwd, env, stdio: ["ignore", fd, fd] });
    ok = r.status === 0;
  } finally {
    closeSync(fd);
  }
  const captured = readFileSync(file);
  rmSync(dir, { recursive: true, force: true });
  return { ok, out: captured };
}

/** `head -c 10240 >&2`. */
function headToStderr(buf: Buffer): void {
  process.stderr.write(buf.subarray(0, 10240));
}

// The unit that owns a repo-relative path: its package, else its
// apps/<name>, integrations/<name> or packages/<name> folder, else its project
// (projects/<domain>/<slug>), else "". Markdown, a file directly under a
// project's domain folder, and the other records folders own no tests.
function unitOf(file: string): string {
  if (file.endsWith(".md")) return "";
  if (/^(journal|knowledge|decisions)\//.test(file)) return "";
  const project = /^(projects\/[^/]+\/[^/]+)\/./.exec(file)?.[1];
  if (file.startsWith("projects/") && project === undefined) return "";
  let d = posix.dirname(file);
  for (;;) {
    if (isFile(`${d}/package.json`) || isFile(`${d}/Makefile`)) return d;
    if (d === "." || d === "/" || d === project) break;
    d = posix.dirname(d);
  }
  if (project !== undefined) return project;
  // No manifest: an app, integration or package folder still owns its tests,
  // run in place, or a whole app's suite would run under no gate.
  const m = /^((?:apps|integrations|packages)\/[^/]+)\/./.exec(file);
  return m?.[1] ?? "";
}

// Does this package's OWN package.json declare the script? Read as JSON, not
// grepped: "test" appearing in a dependency name would match a grep.
function declaresScript(pkg: string, name: string): boolean {
  try {
    const p: unknown = JSON.parse(readFileSync(`${pkg}/package.json`, "utf8"));
    const scripts = (p as { scripts?: unknown }).scripts || {};
    return Boolean((scripts as Record<string, unknown>)[name]);
  } catch {
    return false;
  }
}

/** The goal the make probe asks for; declared in the probe file, never the package's. */
const MAKE_PROBE_GOAL = ".contextium-make-probe";
let probeFile = "";
/** A one-line makefile declaring MAKE_PROBE_GOAL, written once per run. */
function makeProbe(): string {
  if (probeFile === "") {
    const dir = mkdtempSync(join(tmpdir(), "make-probe."));
    probeFile = join(dir, "probe.mk");
    writeFileSync(probeFile, `${MAKE_PROBE_GOAL}:\n`);
    process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  }
  return probeFile;
}

/**
 * The targets the package's Makefile declares, as make itself reads them: its
 * own database (`make -pnqr .DEFAULT`), so a rule naming several targets
 * (`lint typecheck:`) and a target from an included file both count — a match
 * on `^<name>:` saw neither, and a declared step was skipped as a WARN. `-n`
 * and the goal `.DEFAULT` run no recipe; `-r` leaves the built-in rules out.
 * In the database's file section a target is a `name[ name…]:` line that is not
 * a target-specific variable (`name: VAR = x`) and not marked `# Not a target:`.
 * When make is not installed the Makefile's own lines are read instead, so a
 * declared step still runs — and FAILs loudly — rather than being skipped.
 *
 * A Makefile make cannot READ is not one that declares nothing. make prints a
 * database even after a parse error (a syntax error, a missing include, an
 * `$(error)`), holding none of the file's targets, so that database is never
 * used: `broken` carries make's own error lines and the step FAILs with them.
 * Whether make could read the file is its exit status against a goal of our
 * own, never its message: an `$(error …)` spans lines, and a `$(warning …)` can
 * print `*** ` too.
 */
interface MakeDb {
  targets: Set<string>;
  broken: string;
}
const targetsMemo = new Map<string, MakeDb>();
function makeTargets(pkg: string): MakeDb {
  const memo = targetsMemo.get(pkg);
  if (memo) return memo;
  const targets = new Set<string>();
  const addNames = (line: string): void => {
    const m = /^([^#\s:=%][^:=%]*?)\s*::?(?!=)(.*)$/.exec(line);
    if (!m || (m[2] ?? "").includes("=")) return;
    for (const t of (m[1] ?? "").split(/\s+/)) if (t !== "" && t !== MAKE_PROBE_GOAL) targets.add(t);
  };
  // A goal of our own, from a second -f, so make's exit status says whether it
  // could read the package's makefile: 2 is a file it cannot read (a syntax
  // error, a missing include, an $(error), one line or many), 0 or 1 is one it
  // read. A second -f stops make reading its default file, so that is named.
  const mk = ["GNUmakefile", "makefile", "Makefile"].find((n) => existsSync(`${pkg}/${n}`)) ?? "Makefile";
  const r = spawnSync("make", ["-pnqr", "-f", mk, "-f", makeProbe(), MAKE_PROBE_GOAL], {
    cwd: pkg,
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  const broken = !r.error && r.status === 2 ? (r.stderr ?? "").trim() || "make exited 2" : "";
  if (broken !== "") {
    const db = { targets, broken };
    targetsMemo.set(pkg, db);
    return db;
  }
  const db = typeof r.stdout === "string" ? r.stdout.split("\n") : [];
  const start = db.indexOf("# Files");
  if (!r.error && start !== -1) {
    for (let i = start + 1; i < db.length && !(db[i] ?? "").startsWith("# files hash-table stats"); i++) {
      if (db[i - 1] !== "# Not a target:") addNames(db[i] ?? "");
    }
  } else {
    let text = "";
    try {
      text = readFileSync(`${pkg}/Makefile`, "utf8");
    } catch {
      text = "";
    }
    for (const line of text.split("\n")) addNames(line);
  }
  const found = { targets, broken: "" };
  targetsMemo.set(pkg, found);
  return found;
}

/** Does the package's Makefile declare the target? */
function hasTarget(pkg: string, name: string): boolean {
  return isFile(`${pkg}/Makefile`) && makeTargets(pkg).targets.has(name);
}

/** make's error when the package's Makefile does not parse; "" when it does, or there is none. */
function brokenMakefile(pkg: string): string {
  return isFile(`${pkg}/Makefile`) ? makeTargets(pkg).broken : "";
}

async function main(): Promise<void> {
  // CLAUDE_PROJECT_DIR is an optimization, not a hard dependency — fall back to
  // git when unset (some callers leave it unset). A failing rev-parse outside a
  // repo reads as "" so the guard below surfaces the documented exit code
  // rather than git's 128.
  const REPO_DIR = process.env.CLAUDE_PROJECT_DIR || gitToplevel();
  if (REPO_DIR === "") {
    err("CLAUDE_PROJECT_DIR unset and not inside a git repo");
    exit(1);
  }
  process.chdir(REPO_DIR);

  const files = stdinPaths();
  const units = [...new Set(files.map(unitOf).filter((u) => u !== ""))].sort();
  if (units.length === 0) {
    out("PASS: layer-2 (no tests in scope)");
    exit(0);
  }

  let anyFail = false;

  // Run test files in place, with no bundle.
  //
  // --experimental-test-module-mocks is NOT optional: without it a file calling
  // mock.module() dies with "mock.module is not a function" and is reported as a
  // FAILING TEST, which reads as a regression.
  //
  // --preserve-symlinks{,-main} because the skills a harness reads are often a
  // symlink into the workbench, and a test reached through it must resolve its
  // repo imports relative to the link, not the target.
  //
  // Node is this same binary.
  const runTestsInPlace = (label: string, tests: string[]): void => {
    const r = runMerged(
      process.execPath,
      [
        "--test",
        "--experimental-strip-types",
        "--experimental-test-module-mocks",
        "--preserve-symlinks",
        "--preserve-symlinks-main",
        ...tests,
      ],
      process.cwd(),
    );
    if (r.ok) {
      out(`PASS: layer-2 ${label} (${tests.length} tests)`);
    } else {
      out(`FAIL: layer-2 ${label}`);
      headToStderr(r.out);
      anyFail = true;
    }
  };

  for (const unit of units) {
    const label = unit === "." ? "(root)" : unit.replace(/^\.\//, "");
    let cmd: string[] | null = null;
    if (declaresScript(unit, "test")) cmd = ["npm", "test", "--silent"];
    else if (brokenMakefile(unit) !== "") {
      out(`FAIL: layer-2 ${label} — make cannot read the Makefile`);
      headToStderr(Buffer.from(`${brokenMakefile(unit)}\n`));
      anyFail = true;
      continue;
    } else if (hasTarget(unit, "test")) cmd = ["make", "--no-print-directory", "test"];
    if (cmd !== null) {
      // The package owns its own test script — its answer, not a guess.
      const [bin = "", ...args] = cmd;
      const r = runMerged(bin, args, unit);
      if (r.ok) {
        out(`PASS: layer-2 ${label} (${bin} test)`);
      } else {
        out(`FAIL: layer-2 ${label}`);
        headToStderr(r.out);
        anyFail = true;
      }
      continue;
    }
    const unitTests = findTests(unit);
    if (unitTests.length === 0) {
      out(`PASS: layer-2 ${label} (no tests in scope)`);
      continue;
    }
    runTestsInPlace(label, unitTests);
  }

  exit(anyFail ? 1 : 0);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  await runToExit(main);
}

#!/usr/bin/env -S node --experimental-strip-types
// check-scripts.ts — hold every script under .agents/ (the skills, checks,
// generators and hooks) to "carries a test, and the test RUNS it", before a
// close pushes it.
//
// WHY. A script with no test is changed blind, and a test that imports or
// sources its subject instead of running it breaks the day the program changes
// language, while a test that spawns it survives with the interpreter line
// changed. AGENTS.md § Standards "Tests and evals" states that rule, and
// AGENTS.md § Standards "Scripts are TypeScript" states which language a
// script under .agents/ is written in; this program owns whether a given tree
// obeys both.
//
// WHAT IT CHECKS — each violation carries the letter of the part it breaks:
//   (a)  every script has a paired test: `<stem>.test.ts` (or a legacy
//        `.test.sh`) beside it, or `tests/<stem>.test.*` in its folder or its
//        parent. Whether the suite asserts anything is the runner's and the
//        reviewer's business, not this check's — an empty test file passes.
//   (b)  when the script is a PROGRAM, its paired test does not import or
//        source the script's own path — it runs it as a subprocess. A LIBRARY
//        is exempt from (b) only: it is a file at least one non-test file
//        under the roots imports or sources, so there is no program to run and
//        the import IS how it is used. Library status is re-derived on every run, so
//        deleting a library's last importer turns its import test into a (b)
//        violation on the next scan, incremental included.
//   (c)  the language, over EVERY file under ROOTS — tracked, or untracked
//        and not ignored, anywhere but under a `node_modules/` segment — in
//        every mode: no `.js`, `.mjs`, `.cjs` or `.py` at all, and a `.sh`
//        only in the tier AGENTS.md § Standards "Scripts are TypeScript"
//        names. Files outside ROOTS are the workbench owner's own work, in
//        whatever language they chose, and are never judged. The tier is
//        derived on each run from what the files of the WHOLE worktree do (a
//        hook config or a sourcing file may sit outside ROOTS), never from a
//        list of names. A `.sh` is in it when it is
//          - named by a hook `command` in any JSON hook config of the repo
//            (`.agents/hooks/claude-hooks.json`, `.agents/hooks.json`, …) — the harness
//            fires it on every tool call;
//          - a maker of the tree TypeScript runs from: a command line (not a
//            comment, not inside a string) running `git … worktree add` or
//            `git … clone`, or `git -C <other tree> … reset --hard`;
//          - the script a `curl … | bash` line in the repo's README installs;
//          - a provisioner of a stock host: `apt-get install` in a file that
//            runs `ssh`;
//          - SOURCED by a file in the tier, transitively — bash cannot source
//            TypeScript. A `source`/`.` path built from a variable is resolved
//            through that variable's assignments in the same file. A file a
//            tier script merely executes is not in the tier.
//        A tier file whose `source` names a `.ts`, or whose `source` line
//        cannot be resolved to a file, is a violation too, and so is a `.ts`
//        whose shebang passes flags without `env -S` (Linux hands the whole
//        rest of the line to env as ONE argument).
//   (d)  no script runs a git file listing without `-z`. Without it git
//        C-quotes a path holding a non-ASCII byte, a tab or a newline
//        (`"caf\303\251.md"`), and a reader splitting on newlines gets a name
//        that is not on disk, so a scan that reads the listing silently never
//        sees that file. A git invocation is a shell command line whose
//        head is `git` (comments blanked); a TypeScript string or template
//        literal handed to `execSync`/`exec`/`spawnSync` that begins `git `,
//        read as shell; or a TypeScript call handing literal arguments to
//        `spawnSync`/`spawn`/`execFileSync`/`execFile` with "git" as the
//        program, or to a function of the same file whose body runs git —
//        read together with the literal arguments that function adds. It
//        is a listing when its arguments hold `--name-only`, `--name-status`,
//        `ls-files` or `ls-tree`, or are `grep` with `-l`, `-n`, `-c` or their
//        long forms (short flags read letter by letter, so `-nE` is `-n`), and
//        clean when they hold `-z`, `--null` or `--error-unmatch` (a bundled
//        `z` counts). `status --porcelain` is outside (d): a reader of its paths
//        must use `-z` itself, and its other uses only test emptiness. Literal
//        arguments only: a `-z` held in a variable is not seen.
//   (e)  no TEST file under ROOTS — a `*.test.*`, or a `.ts` under a `tests/`
//        segment — sets its own number as a time limit. A busy machine makes a
//        correct program slow, and a test that judges it by its own 30 s fails
//        builds that are right, so every test uses the one hang limit in
//        .agents/packages/test-limits. A number is a limit when it is a `timeout:`
//        value (a fallback such as `opts.timeout ?? 120_000` included), a
//        `timeout` parameter's default, the N of `Date.now() + N`, the delay of
//        a `setTimeout` whose callback rejects or kills, or the bound of a
//        one-line `for` loop that awaits a delay; a name in one of the first
//        four is read at the declaration its scope sees in the same file.
//        Comments and strings are blanked first. Each side of a choice (`??`,
//        `?:`, `Math.min`) is read on its own; a multiple of
//        `CHILD_LIMIT_MS` passes, and so does a number with `// not a hang
//        limit: <why>` on its line or alone on the line above (a wait that
//        expects nothing, the tested code's own setting, a browser or network
//        deadline). A repo without that package has no shared limit to use, so
//        (e) does not run there.
//
// WHAT IS A SCRIPT, for (a), (b) and (d). Under ROOTS below: every `*.sh`; every
// `.ts`, `.mjs`, `.js` or `.py` whose first line starts `#!` or whose parent
// folder is one of SCRIPT_DIRS. Never a `*.test.*`, a `*.template.*`, or
// anything under a `references/`, `tests/`, `templates/` or `node_modules/`
// segment. Nothing else re-derives the definition. The bash scripts (the
// hooks, lock.sh, …) pair the same way as the TypeScript:
// `hooks/lib/paths.sh` is covered by `hooks/lib/paths.test.ts` beside it.
// Part (c) has no definition of a script: it reads extensions.
//
// WHAT CONTEXTIUM SHIPPED. A script the installer put here and that still
// matches the checksum it recorded (`.agents/<folder>/.contextium-manifest`)
// passes (a): its tests run in the Contextium repo, and the installer copies
// no tests. Once edited it no longer matches and is yours, test included —
// the same rule the installer uses to decide what it may remove.
//
// WHAT COUNTS AS AN IMPORT. A TypeScript/JS `from "<specifier>"` whose
// specifier, resolved against the importer's directory, is the subject's own
// path; or a shell `source <path>` / `. <path>` line whose path resolves the
// same way. A shell path built at run time (`"$(dirname "$0")/x.sh"`,
// `"$SCRIPT_DIR/x.sh"`, `"$HERE/../x.sh"`) cannot be resolved, so it counts
// when the importer sits in the subject's directory, or one folder below it.
// A comment that mentions the file matches neither shape.
//
// WHAT IT SCANS. With no arguments: parts (a) and (d) over the scripts changed in this
// worktree since HEAD, staged or not, plus untracked ones, so a hand run
// sees a script before it is committed (land.ts calls it after the commit, on
// the merged tree); a changed or deleted `*.test.*` selects its paired
// subject (removing a script's only test is refused); a subject no longer on
// disk is skipped. Part (b) over EVERY test in the universe whose text
// imports or sources its own subject, changed or not. Part (c) over every file
// under ROOTS, changed or not, because a file leaves the tier when ANOTHER file
// changes (a hook entry deleted, a `source` line removed). With `--since <ref>`
// the same, measured from where this branch left <ref>: a script the session
// already COMMITTED differs from nothing at HEAD. `--all` runs (a), (b) and (d) over every
// script under ROOTS; explicit paths run them over exactly those files, or
// every script beneath a directory argument. Part (c) is the same in all four.
//
// Usage:
//   check-scripts.ts                  scripts changed since HEAD
//   check-scripts.ts --since <ref>    …since this branch left <ref>
//   check-scripts.ts --all            every script under the roots
//   check-scripts.ts <path>...        those files / directories
//
// Output (stdout): exactly one line — `OK — N script(s) checked`, or
//   `FAIL — N script(s) checked, M violation(s)`. N is the number of scripts
//   parts (a) and (d) were run over; a (b) or (c) violation found by a whole-universe or
//   whole-roots pass does not add to it.
// Output (stderr): one line per violation, `<path>: (<part>) <what is wrong>`.
//
// peers:
//   AGENTS.md § Standards "Tests and evals"         (the rule (a) and (b) enforce)
//   AGENTS.md § Standards "Scripts are TypeScript"  (the rule (c) enforces)
//   .agents/skills/close/scripts/land.ts     (the gate that calls it)
//   .agents/checks/check-scripts.test.ts
//   .agents/skills/close/scripts/verify.ts   (runs the suites this pairs)
//
// Exit: 0 clean · 1 one or more violations · 2 caller error

import { spawnSync } from "node:child_process";
import type { Dirent } from "node:fs";
import {
  accessSync,
  closeSync,
  constants,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  statSync,
  existsSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// ── The universe ─────────────────────────────────────────────────────────
const ROOTS = [".agents"];
const SCRIPT_DIRS = ["scripts", "checks", "deploy", "generators", "hooks"];
const EXCLUDE_SEGMENTS = ["references", "tests", "templates", "node_modules"];
const SCRIPT_EXTS = ["sh", "ts", "mjs", "js", "py"];
const TEST_EXTS = ["sh", "ts"];

/** Thrown to end the run with a code from deep inside a scan. */
class Exit extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`exit ${code}`);
    this.code = code;
  }
}

function err(msg: string): void {
  process.stderr.write(`${msg}\n`);
}

function die(msg: string): never {
  err(msg);
  throw new Exit(2);
}

function scriptRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

/** `[[ -f p ]]`: a regular file, symlinks followed. */
function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** `[[ -d p ]]`: a directory, symlinks followed. */
function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function inRoots(p: string): boolean {
  return ROOTS.some((r) => p.startsWith(`${r}/`));
}

function excludedSegment(p: string): boolean {
  return EXCLUDE_SEGMENTS.some((s) => `/${p}/`.includes(`/${s}/`));
}

function inScriptDir(p: string): boolean {
  return SCRIPT_DIRS.includes(basename(dirname(p)));
}

/** The first two bytes, or what precedes the first newline within them —
 *  `read -n 2` stops at the delimiter. Empty when the file cannot be read. */
function firstTwo(p: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(p, "r");
    const buf = Buffer.alloc(2);
    const n = readSync(fd, buf, 0, 2, 0);
    const s = buf.subarray(0, n).toString("latin1");
    const nl = s.indexOf("\n");
    return nl === -1 ? s : s.slice(0, nl);
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The definition in the header. Reads the first line for the shebang, so the
 *  file has to be on disk. */
function isScript(p: string): boolean {
  const b = basename(p);
  if (!inRoots(p)) return false;
  if (excludedSegment(p)) return false;
  if (b.includes(".test.") || b.includes(".template.")) return false;
  if (b.endsWith(".sh")) return true;
  if (b.endsWith(".ts") || b.endsWith(".mjs") || b.endsWith(".js") || b.endsWith(".py")) {
    if (!isFile(p)) return false;
    if (firstTwo(p) === "#!") return true;
    return inScriptDir(p);
  }
  return false;
}

/** C-locale byte order, which is what `sort` gives under C.UTF-8. */
function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

/** Every script under ROOTS, sorted. `find` rather than `git ls-files` so a
 *  script that appeared since the last commit counts. A `find` that fails is a
 *  caller error, not an empty universe. */
function everyScript(): string[] {
  const prune: string[] = [];
  for (const s of EXCLUDE_SEGMENTS) prune.push("-o", "-name", s);
  const listing: string[] = [];
  for (const r of ROOTS) {
    if (!isDir(r)) continue;
    const res = spawnSync(
      "find",
      [
        r,
        "(",
        "-type",
        "d",
        "(",
        "-false",
        ...prune,
        ")",
        "-prune",
        ")",
        "-o",
        "-type",
        "f",
        "(",
        "-name",
        "*.sh",
        "-o",
        "-name",
        "*.ts",
        "-o",
        "-name",
        "*.mjs",
        "-o",
        "-name",
        "*.js",
        "-o",
        "-name",
        "*.py",
        ")",
        "-print",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 256 * 1024 * 1024 },
    );
    if (res.status !== 0) die(`check-scripts: find failed under ${r}`);
    for (const line of res.stdout.split("\n")) if (line !== "") listing.push(line);
  }
  listing.sort(byteCompare);
  return listing.filter(isScript);
}

let universeCache: string[] | undefined;
function universe(): string[] {
  if (universeCache === undefined) universeCache = everyScript();
  return universeCache;
}

/** `${b%.*}` */
function stemOf(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i === -1 ? b : b.slice(0, i);
}

/** Every paired test's path, in the three shapes. Part (a) needs one; part (b)
 *  reads them all, because a program with a clean `.test.sh` beside an
 *  importing `.test.ts` is still imported. */
function findTests(p: string): string[] {
  const d = dirname(p);
  const stem = stemOf(p);
  const found: string[] = [];
  for (const c of [`${d}/${stem}`, `${d}/tests/${stem}`, `${dirname(d)}/tests/${stem}`]) {
    for (const e of TEST_EXTS) {
      if (isFile(`${c}.test.${e}`)) found.push(`${c.startsWith("./") ? c.slice(2) : c}.test.${e}`);
    }
  }
  return found;
}

/** The subdirectories `"$parent"/*\/` expands to: not hidden, glob-sorted,
 *  symlinks to folders included. */
function subdirs(parent: string): string[] {
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return [];
  }
  return names
    .filter((n) => !n.startsWith(".") && isDir(`${parent}/${n}`))
    .sort(byteCompare)
    .map((n) => `${parent}/${n}`);
}

/** The scripts this test pairs with (usually one), so a changed or deleted
 *  test selects its subject. */
function subjectsOfTest(t: string): string[] {
  const d = dirname(t);
  const b = basename(t);
  const stem = b.slice(0, b.indexOf(".test."));
  // findTests' three shapes, inverted: a test beside its script; in the
  // script's tests/ (script in the parent); in the tests/ beside the script's
  // folder (script in any sibling folder of this tests/).
  const dirs = [d];
  if (basename(d) === "tests") {
    const parent = dirname(d);
    dirs.push(parent);
    for (const sib of subdirs(parent)) if (sib !== d) dirs.push(sib);
  }
  const subjects: string[] = [];
  for (const c of dirs) {
    for (const e of SCRIPT_EXTS) {
      const cand = `${c}/${stem}.${e}`;
      if (isFile(cand) && isScript(cand)) subjects.push(cand);
    }
  }
  return subjects;
}

// ── Imports ──────────────────────────────────────────────────────────────

/** `realpath -m`: symlinks resolved component by component, `..` applied
 *  after, missing components allowed. */
const realCache = new Map<string, string>();
function realpathM(p: string): string {
  const abs = isAbsolute(p) ? p : `${process.cwd()}/${p}`;
  const hit = realCache.get(abs);
  if (hit !== undefined) return hit;
  const queue = abs.split("/");
  let out = "";
  let links = 0;
  while (queue.length > 0) {
    const c = queue.shift() ?? "";
    if (c === "" || c === ".") continue;
    if (c === "..") {
      out = out.slice(0, Math.max(0, out.lastIndexOf("/")));
      continue;
    }
    const next = `${out}/${c}`;
    let link: string | undefined;
    try {
      if (lstatSync(next).isSymbolicLink() && links < 40) link = readlinkSync(next);
    } catch {
      link = undefined;
    }
    if (link === undefined) {
      out = next;
      continue;
    }
    links += 1;
    if (link.startsWith("/")) out = "";
    queue.unshift(...link.split("/"));
  }
  const real = out === "" ? "/" : out;
  realCache.set(abs, real);
  return real;
}

/** The literal text after the last run-time part of a shell path. Each `$(…)`
 *  and `${…}` is skipped whole, and inside one, quotes and further
 *  substitutions are skipped with their own scope, so a `)` in `tr -d ")"` or
 *  in a folder's own name never ends anything early. `$NAME` and backtick spans
 *  are run-time too. Quotes outside every substitution are dropped. */
function literalTail(s: string): string {
  const n = s.length;
  let pos = 0;
  const at = (i: number): string => s.charAt(i);
  const opensSubst = (i: number): boolean => at(i) === "$" && (at(i + 1) === "(" || at(i + 1) === "{");
  const backtick = (): void => {
    pos += 1;
    while (pos < n && at(pos) !== "`") pos += 1;
    pos += 1;
  };
  const dquote = (): void => {
    while (pos < n) {
      const c = at(pos);
      if (c === "\\") {
        pos += 2;
      } else if (c === '"') {
        pos += 1;
        return;
      } else if (opensSubst(pos)) {
        pos += 2;
        subst(at(pos - 1));
      } else if (c === "`") {
        backtick();
      } else {
        pos += 1;
      }
    }
  };
  const subst = (open: string): void => {
    const close = open === "{" ? "}" : ")";
    let depth = 1;
    while (pos < n) {
      const c = at(pos);
      if (c === "'") {
        pos += 1;
        while (pos < n && at(pos) !== "'") pos += 1;
        pos += 1;
      } else if (c === '"') {
        pos += 1;
        dquote();
      } else if (c === "\\") {
        pos += 2;
      } else if (opensSubst(pos)) {
        pos += 2;
        subst(at(pos - 1));
      } else if (c === "`") {
        backtick();
      } else if (c === open) {
        depth += 1;
        pos += 1;
      } else if (c === close) {
        depth -= 1;
        pos += 1;
        if (depth === 0) return;
      } else {
        pos += 1;
      }
    }
  };
  let tail = "";
  while (pos < n) {
    const c = at(pos);
    if (opensSubst(pos)) {
      pos += 2;
      subst(at(pos - 1));
      tail = "";
    } else if (c === "$") {
      pos += 1;
      while (pos < n && /[A-Za-z0-9_]/.test(at(pos))) pos += 1;
      tail = "";
    } else if (c === "`") {
      backtick();
      tail = "";
    } else {
      if (c !== '"' && c !== "'") tail += c;
      pos += 1;
    }
  }
  return tail;
}

/** Does this specifier, read from <importer>, name the subject (given as its
 *  `realpath -m`)? Run-time-built shell paths (anything holding `$` or a
 *  backtick) resolve by proximity: the importer sits in the subject's folder
 *  or one below it. */
function resolvesTo(importer: string, spec: string, subject: string): boolean {
  const idir = dirname(importer);
  const sdir = dirname(subject);
  if (spec.includes("$") || spec.includes("`")) {
    const ireal = realpathM(idir);
    // The literal tail after the last run-time part (`/../scripts/x.sh` of
    // `$HERE/../scripts/x.sh`). A tail with folders in it names where it
    // points, read from the importer's folder; only a bare `/x.sh` is left to
    // proximity.
    let tail = literalTail(spec);
    if (tail.startsWith("/")) tail = tail.slice(1);
    if (tail.includes("/")) return realpathM(`${ireal}/${tail}`) === subject;
    if (ireal === sdir) return true;
    if (dirname(ireal) === sdir && basename(ireal) === "tests") return true;
    // the tests/ beside the subject's folder (`$HERE/../scripts/x.sh`)
    if (basename(ireal) === "tests" && dirname(ireal) === dirname(sdir)) return true;
    return false;
  }
  if (spec.startsWith("/")) return realpathM(spec) === subject;
  return realpathM(`${idir}/${spec}`) === subject;
}

const textCache = new Map<string, string | null>();
/** A file's text, or null when it cannot be read (grep's `2>/dev/null`). */
function readText(p: string): string | null {
  let t = textCache.get(p);
  if (t === undefined) {
    try {
      t = readFileSync(p, "utf8");
    } catch {
      t = null;
    }
    textCache.set(p, t);
  }
  return t;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// [[:space:]] within one line.
const SP = "[ \\t\\v\\f\\r]";
// `s`: bash's `.` also matches a carriage return, which JS's does not by default.
const SOURCE_LINE = new RegExp(`^${SP}*(source|\\.)${SP}+(.*)$`, "s");
const COMMENT_LINE = new RegExp(`^${SP}*(//|/\\*|\\*)`);

function sourcePattern(stem: string): RegExp {
  return new RegExp(`^${SP}*(source|\\.)${SP}+.*${escapeRe(stem)}\\.sh`, "s");
}
function fromPattern(stem: string, flags = ""): RegExp {
  return new RegExp(`from${SP}+["'][^"']*${escapeRe(stem)}\\.(ts|mjs|js)["']`, flags);
}

/** Does <file> import or source <subject>? Only `from "…"` and a leading
 *  `source`/`.` count; a comment naming the file matches neither. */
function importsSubject(file: string, subject: string): boolean {
  // A file that cannot be read cannot be cleared: stop, never read it as clean.
  try {
    accessSync(file, constants.R_OK);
  } catch {
    die(`check-scripts: cannot read ${file}`);
  }
  const stem = stemOf(subject);
  const sreal = realpathM(subject);
  const text = readText(file);
  if (text === null) return false;
  if (subject.endsWith(".sh")) {
    if (!text.includes(`${stem}.sh`)) return false;
    const grep = sourcePattern(stem);
    for (const line of text.split("\n")) {
      if (!grep.test(line)) continue;
      const m = SOURCE_LINE.exec(line);
      if (m === null) continue;
      // The path is everything up to the first `;`, `&&` or `||`; quotes
      // come off after, so a `$(dirname "$0")/x.sh` keeps its inner quotes.
      let spec = m[2] ?? "";
      for (const cut of [";", "&&", "||"]) {
        const i = spec.indexOf(cut);
        if (i !== -1) spec = spec.slice(0, i);
      }
      spec = spec.replace(/[ \t\n\v\f\r]+$/, "");
      if (spec.endsWith('"')) spec = spec.slice(0, -1);
      if (spec.startsWith('"')) spec = spec.slice(1);
      if (spec.endsWith("'")) spec = spec.slice(0, -1);
      if (spec.startsWith("'")) spec = spec.slice(1);
      if (!spec.includes(`${stem}.sh`)) continue;
      if (resolvesTo(file, spec, sreal)) return true;
    }
    return false;
  }
  // Comment lines (`//`, `/*`, ` *`) are dropped before the match: a test
  // that says it "used to `import … from "./x.ts"`" is not importing.
  if (!text.includes(stem)) return false;
  const from = fromPattern(stem, "g");
  const head = new RegExp(`^from${SP}+["']`);
  for (const line of text.split("\n")) {
    if (COMMENT_LINE.test(line)) continue;
    for (const m of line.matchAll(from)) {
      const spec = m[0].replace(head, "").replace(/["']$/, "");
      if (resolvesTo(file, spec, sreal)) return true;
    }
  }
  return false;
}

/** Every file `grep -r --exclude='*.test.*' --exclude-dir=node_modules` reads
 *  under the roots: symlinks below a root are not followed. */
let libraryPoolCache: string[] | undefined;
function libraryPool(): string[] {
  if (libraryPoolCache !== undefined) return libraryPoolCache;
  const pool: string[] = [];
  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules") walk(p);
      } else if (e.isFile() && !e.name.includes(".test.")) {
        pool.push(p);
      }
    }
  };
  for (const r of ROOTS) if (isDir(r)) walk(r);
  libraryPoolCache = pool;
  return pool;
}

/** Does a non-test file under the roots import or source <subject>? One scan
 *  of the roots for the stem, then each candidate resolved. */
function isLibrary(subject: string): boolean {
  const stem = stemOf(subject);
  const isSh = subject.endsWith(".sh");
  const needle = isSh ? `${stem}.sh` : stem;
  const pat = isSh ? sourcePattern(stem) : fromPattern(stem);
  for (const cand of libraryPool()) {
    if (cand === subject) continue;
    const text = readText(cand);
    if (text === null || !text.includes(needle)) continue;
    if (!text.split("\n").some((line) => pat.test(line))) continue;
    if (importsSubject(cand, subject)) return true;
  }
  return false;
}

// ── Parts ────────────────────────────────────────────────────────────────

let violations = 0;
function violation(p: string, part: string, what: string): void {
  violations += 1;
  err(`${p}: (${part}) ${what}`);
}

/** POSIX `cksum` of a file as `<CRC> <byte count>`, the form the installer
 *  records. Computed here rather than spawned, so it reads the same on macOS. */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i << 24;
    for (let k = 0; k < 8; k += 1) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
    t[i] = c >>> 0;
  }
  return t;
})();
function cksum(buf: Buffer): string {
  let crc = 0;
  const step = (b: number): void => {
    crc = ((crc << 8) ^ (CRC_TABLE[((crc >>> 24) ^ b) & 0xff] ?? 0)) >>> 0;
  };
  for (const b of buf) step(b);
  for (let len = buf.length; len > 0; len = Math.floor(len / 256)) step(len & 0xff);
  return `${(~crc) >>> 0} ${buf.length}`;
}

/** Contextium installed it and it is unchanged since: its folder's manifest
 *  lists it with the checksum it still has. */
function shipped(p: string): boolean {
  const item = p.replace(/^\.agents\//, "").split("/")[0] ?? "";
  const manifest = `.agents/${item}/.contextium-manifest`;
  if (!isFile(manifest)) return false;
  const text = readText(manifest);
  if (text === null) return false;
  let want = "";
  for (const line of text.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab !== -1 && line.slice(0, tab) === p) {
      want = line.slice(tab + 1).split("\t")[0] ?? "";
      break;
    }
  }
  if (want === "") return false;
  try {
    return cksum(readFileSync(p)) === want;
  } catch {
    return false;
  }
}

function partA(p: string): boolean {
  if (findTests(p).length > 0) return true;
  if (shipped(p)) return true;
  const stem = stemOf(p);
  violation(p, "a", `no test — expected ${stem}.test.ts beside it, or tests/${stem}.test.ts in its folder or parent`);
  return false;
}

function partB(p: string): void {
  let library: boolean | undefined;
  for (const t of findTests(p)) {
    if (!importsSubject(t, p)) continue;
    if (library === undefined) library = isLibrary(p);
    if (library) return;
    violation(t, "b", `imports its subject ${p} — run it as a subprocess`);
  }
}

// ── Part (c): the language, and the bash tier ────────────────────────────

/** Every file of the worktree a commit could carry: tracked, plus untracked and
 *  not ignored (land.ts runs this on the merged tree, before the push), still on disk,
 *  outside `node_modules/`. A listing that fails is a caller error. */
function worktreeFiles(): string[] {
  const r = git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], false);
  if (!r.ok) die("check-scripts: git ls-files failed");
  const files = new Set<string>();
  for (const p of r.out.split("\0")) {
    if (p === "" || `/${p}/`.includes("/node_modules/")) continue;
    if (isFile(p)) files.add(p);
  }
  return [...files].sort(byteCompare);
}

/** Two copies of a shell file's text, each the same length as the text so an
 *  offset in one is the same place in the other. In `code`, comments and
 *  heredoc bodies are blanked and the inside of every quoted string is masked
 *  with `_` — except a `$( … )` inside double quotes, which is a command and is
 *  kept. In `bare`, only comments are blanked. A backslash-newline is a space
 *  in both, so a continued command reads as one line. */
function shellText(text: string): { code: string; bare: string } {
  const n = text.length;
  const code = text.split("");
  const bare = text.split("");
  let i = 0;
  const heredocs: { delim: string; strip: boolean }[] = [];
  const mask = (from: number, to: number, ch: string, both: boolean): void => {
    for (let k = from; k < to && k < n; k++) {
      if (code[k] === "\n") continue;
      code[k] = ch;
      if (both) bare[k] = ch;
    }
  };
  const wordStart = (k: number): boolean => k === 0 || /[\s;&|()<>]/.test(text.charAt(k - 1));
  const backtick = (): void => {
    while (i < n && text.charAt(i) !== "`") i += text.charAt(i) === "\\" ? 2 : 1;
    i += 1;
  };
  // At the newline that ends a line holding `<<DELIM`, the body runs to the
  // line that is the delimiter. It is data: blanked in `code`, kept in `bare`
  // (a provisioner's `ssh host bash <<EOF` body is where its apt-get is).
  const bodies = (): void => {
    for (const { delim, strip } of heredocs.splice(0)) {
      while (i < n) {
        const e = text.indexOf("\n", i);
        const end = e === -1 ? n : e;
        const line = text.slice(i, end);
        mask(i, end, " ", false);
        i = end + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === delim) break;
      }
    }
  };
  const dquote = (): void => {
    let run = i;
    while (i < n) {
      const c = text.charAt(i);
      if (c === "\\") {
        i += 2;
      } else if (c === '"') {
        mask(run, i, "_", false);
        i += 1;
        return;
      } else if (c === "$" && text.charAt(i + 1) === "(") {
        mask(run, i, "_", false);
        i += 2;
        normal(true);
        run = i;
      } else if (c === "`") {
        mask(run, i, "_", false);
        i += 1;
        backtick();
        run = i;
      } else {
        i += 1;
      }
    }
    mask(run, i, "_", false);
  };
  // Code until the end of the text, or — inside a `$(` — the `)` closing it.
  const normal = (inSubst: boolean): void => {
    let depth = 0;
    while (i < n) {
      const c = text.charAt(i);
      if (c === "\n") {
        i += 1;
        if (heredocs.length > 0) bodies();
      } else if (c === "\\") {
        if (text.charAt(i + 1) === "\n") {
          code[i] = " ";
          bare[i] = " ";
          code[i + 1] = " ";
          bare[i + 1] = " ";
        }
        i += 2;
      } else if (c === "#" && wordStart(i)) {
        const e = text.indexOf("\n", i);
        const end = e === -1 ? n : e;
        mask(i, end, " ", true);
        i = end;
      } else if (c === "'" || (c === "$" && text.charAt(i + 1) === "'")) {
        const ansi = c === "$";
        i += ansi ? 2 : 1;
        const start = i;
        while (i < n && text.charAt(i) !== "'") i += ansi && text.charAt(i) === "\\" ? 2 : 1;
        mask(start, i, "_", false);
        i += 1;
      } else if (c === '"') {
        i += 1;
        dquote();
      } else if (c === "`") {
        i += 1;
        backtick();
      } else if (c === "<" && text.charAt(i + 1) === "<" && text.charAt(i + 2) !== "<") {
        const m = /^<<(-?)[ \t]*(['"]?)\\?([A-Za-z_][A-Za-z0-9_]*)\2/.exec(text.slice(i, i + 80));
        if (m !== null) {
          heredocs.push({ delim: m[3] ?? "", strip: m[1] === "-" });
          i += m[0].length;
        } else {
          i += 2;
        }
      } else if (c === "(") {
        depth += 1;
        i += 1;
      } else if (c === ")") {
        i += 1;
        if (inSubst && depth === 0) return;
        depth = Math.max(0, depth - 1);
      } else {
        i += 1;
      }
    }
  };
  normal(false);
  return { code: code.join(""), bare: bare.join("") };
}

/** One shell word from offset <i>: up to unquoted whitespace or an operator,
 *  quotes and `$( … )` / `${ … }` taken whole. */
function shellWord(s: string, i: number): string {
  const n = s.length;
  const skipDquote = (j: number): number => {
    while (j < n) {
      const c = s.charAt(j);
      if (c === "\\") j += 2;
      else if (c === '"') return j + 1;
      else if (c === "$" && (s.charAt(j + 1) === "(" || s.charAt(j + 1) === "{")) j = skipGroup(j + 1);
      else j += 1;
    }
    return j;
  };
  const skipGroup = (j: number): number => {
    const open = s.charAt(j);
    const close = open === "{" ? "}" : ")";
    let depth = 0;
    while (j < n) {
      const c = s.charAt(j);
      if (c === "\\") {
        j += 2;
        continue;
      }
      if (c === "'") {
        j = s.indexOf("'", j + 1);
        j = j === -1 ? n : j + 1;
        continue;
      }
      if (c === '"') {
        j = skipDquote(j + 1);
        continue;
      }
      if (c === open) depth += 1;
      if (c === close) {
        depth -= 1;
        if (depth === 0) return j + 1;
      }
      j += 1;
    }
    return j;
  };
  let j = i;
  while (j < n) {
    const c = s.charAt(j);
    if (/[ \t\n;&|<>)]/.test(c)) break;
    if (c === "\\") j += 2;
    else if (c === "'") {
      const e = s.indexOf("'", j + 1);
      j = e === -1 ? n : e + 1;
    } else if (c === '"') j = skipDquote(j + 1);
    else if (c === "$" && (s.charAt(j + 1) === "(" || s.charAt(j + 1) === "{")) j = skipGroup(j + 1);
    else j += 1;
  }
  return s.slice(i, j);
}

/** `"x"` → `x`, `'x'` → `x`: one layer of quotes around a whole word. */
function unquote(w: string): string {
  if (w.length >= 2 && (w[0] === '"' || w[0] === "'") && w.at(-1) === w[0]) return w.slice(1, -1);
  return w;
}

const LINE_START = "(?:^|[;&|({!`]|\\bthen|\\bdo|\\belse)[ \\t]*";
// `git`, its global options (`-C <dir>`, `-c k=v`, `--no-pager`…), then the verb.
const GIT_HEAD = "(?:^|[\\s;&|(`])git((?:[ \\t]+(?:-[Cc][ \\t]+\\S+|--?[A-Za-z][\\w-]*(?:=\\S+)?))*)[ \\t]+";
const MAKES_TREE = new RegExp(`${GIT_HEAD}(?:worktree[ \\t]+add|clone)(?=[ \\t;&|)]|$)`, "m");
const RESETS = new RegExp(`${GIT_HEAD}reset\\b([^\\n;&|]*)`, "gm");
const APT_INSTALL = /(?:^|[\s;&|(`'"])(?:sudo[ \t]+)?apt(?:-get)?[ \t]+(?:-\S+[ \t]+)*install\b/m;
const RUNS_SSH = /(?:^|[\s;&|(`])ssh(?=[ \t]|$)/m;
const SOURCE_AT = new RegExp(`${LINE_START}(?:source|\\.)[ \\t]+`, "gm");
// An assignment at a command position — a line start, or after `;`, `&&`,
// `then`… — so `LIB=b.sh; . "$LIB"` sees the assignment before it on its line.
const ASSIGN_AT = new RegExp(
  `${LINE_START}(?:(?:export|local|readonly|declare(?:[ \\t]+-[A-Za-z]+)*)[ \\t]+)?([A-Za-z_][A-Za-z0-9_]*)=`,
  "gm",
);

interface ShellFacts {
  /** a bootstrap shape: makes a worktree or a clone, resets another tree, provisions a host */
  bootstrap: boolean;
  /** each `source`/`.` line: its offset, 1-based line number and raw path word */
  sources: { at: number; line: number; word: string }[];
  /** each same-file assignment: name → [offset, value] in file order */
  assigns: Map<string, { at: number; value: string }[]>;
}

const factsCache = new Map<string, ShellFacts>();
function shellFacts(p: string): ShellFacts {
  const hit = factsCache.get(p);
  if (hit !== undefined) return hit;
  const { code, bare } = shellText(readText(p) ?? "");
  const lineAt = (off: number): number => {
    let line = 1;
    for (let k = code.indexOf("\n"); k !== -1 && k < off; k = code.indexOf("\n", k + 1)) line += 1;
    return line;
  };
  let resets = false;
  for (const m of code.matchAll(RESETS)) {
    if (/(?:^|[ \t])-C[ \t]/.test(m[1] ?? "") && /(?:^|[ \t])--hard\b/.test(m[2] ?? "")) resets = true;
  }
  const bootstrap = MAKES_TREE.test(code) || resets || (APT_INSTALL.test(bare) && RUNS_SSH.test(code));
  const sources: ShellFacts["sources"] = [];
  for (const m of code.matchAll(SOURCE_AT)) {
    const at = (m.index ?? 0) + m[0].length;
    const word = shellWord(bare, at);
    if (word !== "") sources.push({ at, line: lineAt(at), word });
  }
  const assigns: ShellFacts["assigns"] = new Map();
  for (const m of bare.matchAll(ASSIGN_AT)) {
    const name = m[1] ?? "";
    const at = (m.index ?? 0) + m[0].length;
    // An assignment inside a heredoc body or a string is data, not this file's.
    if (code.slice(at - name.length - 1, at) !== `${name}=`) continue;
    const list = assigns.get(name) ?? [];
    list.push({ at, value: unquote(shellWord(bare, at)) });
    assigns.set(name, list);
  }
  const facts = { bootstrap, sources, assigns };
  factsCache.set(p, facts);
  return facts;
}

const VAR_REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

/** <word> with each `$NAME` / `${NAME}` replaced by NAME's assignment in the
 *  same file — the last one before offset <at>, else the first anywhere —
 *  whose own value is expanded the same way at THAT assignment's offset, as
 *  the shell expanded it when the assignment ran, so a variable built from
 *  another resolves and a later reassignment of the inner one does not move
 *  it. Eight levels deep at most, so a name assigned from itself ends. A name
 *  with no assignment stays, and `unassigned` says so. */
function expandVars(
  word: string,
  at: number,
  assigns: ShellFacts["assigns"],
): { expanded: string; unassigned: boolean } {
  const expand = (w: string, off: number, depth: number): string =>
    depth >= 8
      ? w
      : w.replace(VAR_REF, (whole, a: string | undefined, b: string | undefined) => {
          const list = assigns.get(a ?? b ?? "");
          if (list === undefined) return whole;
          const hit = list.filter((x) => x.at < off).at(-1) ?? list[0];
          return hit === undefined ? whole : expand(hit.value, hit.at, depth + 1);
        });
  const out = expand(word, at, 0);
  // `$0` and `${BASH_SOURCE[0]}` are the file's own path and never assigned;
  // any other name still here has no value this file gives it.
  return { expanded: out, unassigned: [...out.matchAll(VAR_REF)].length > 0 };
}

type SourceTarget = { kind: "file"; path: string } | { kind: "ts"; path: string } | { kind: "unresolvable" };

/** Where a tier file's `source <word>` at offset <at> points. A path holding a
 *  variable the file never assigns is unresolvable, whatever its tail names.
 *  Otherwise a run-time prefix (`$(dirname "$0")`, a `HOOK_DIR` built from it)
 *  is the file's own folder in every form the repo uses, so the literal tail
 *  after it is read from that folder, then from the repo root. A literal
 *  relative path is read the way the shell reads it — from the working
 *  directory, the repo root when the harness runs a hook — and only then from
 *  the file's folder. */
function sourceTarget(file: string, word: string, at: number): SourceTarget {
  const { expanded, unassigned } = expandVars(word, at, shellFacts(file).assigns);
  if (unassigned) return { kind: "unresolvable" };
  const runtime = /[$`]/.test(expanded);
  const tail = runtime ? literalTail(expanded) : unquote(expanded).replace(/["']/g, "");
  if (tail === "" || tail.endsWith("/")) return { kind: "unresolvable" };
  if (tail.endsWith(".ts")) return { kind: "ts", path: tail };
  const cands: string[] = [];
  if (!runtime && tail.startsWith("/")) {
    cands.push(tail);
  } else if (!runtime) {
    cands.push(normalize(tail), normalize(join(dirname(file), tail)));
  } else {
    const rel = tail.replace(/^\/+/, "");
    cands.push(normalize(join(dirname(file), rel)), normalize(rel));
  }
  for (const c of cands) if (isFile(c)) return { kind: "file", path: c };
  return { kind: "unresolvable" };
}

/** The index of the `)` closing the `(` at <open>, quotes, escapes, nested
 *  substitutions and backticks respected; the text's length when unclosed. */
function closeParen(s: string, open: number): number {
  let depth = 1;
  let q = "";
  for (let k = open + 1; k < s.length; k++) {
    const c = s.charAt(k);
    if (q === "'") {
      if (c === "'") q = "";
    } else if (c === "\\") {
      k += 1;
    } else if (q === '"') {
      if (c === '"') q = "";
      else if (c === "$" && s.charAt(k + 1) === "(") k = closeParen(s, k + 1);
      else if (c === "`") k = closeBacktick(s, k + 1);
    } else if (c === "'" || c === '"') {
      q = c;
    } else if (c === "`") {
      k = closeBacktick(s, k + 1);
    } else if (c === "(") {
      depth += 1;
    } else if (c === ")") {
      depth -= 1;
      if (depth === 0) return k;
    }
  }
  return s.length;
}

/** The index of the backtick closing one opened just before <from>. */
function closeBacktick(s: string, from: number): number {
  for (let k = from; k < s.length; k++) {
    if (s.charAt(k) === "\\") k += 1;
    else if (s.charAt(k) === "`") return k;
  }
  return s.length;
}

/** One pass over a shell command: where its top-level `;`, `&`, `|` and
 *  newlines are, and the body of each top-level `$( … )` or backtick
 *  substitution — outside single quotes and not escaped, inside double quotes
 *  included, because there it still runs. */
function scanShell(s: string): { seps: number[]; subs: { at: number; body: string }[] } {
  const seps: number[] = [];
  const subs: { at: number; body: string }[] = [];
  let q = "";
  for (let k = 0; k < s.length; k++) {
    const c = s.charAt(k);
    if (q === "'") {
      if (c === "'") q = "";
    } else if (c === "\\") {
      k += 1;
    } else if (c === '"') {
      q = q === '"' ? "" : '"';
    } else if (c === "'" && q === "") {
      q = "'";
    } else if (c === "`") {
      const e = closeBacktick(s, k + 1);
      subs.push({ at: k, body: s.slice(k + 1, e) });
      k = e;
    } else if (c === "$" && s.charAt(k + 1) === "(") {
      const e = closeParen(s, k + 1);
      subs.push({ at: k, body: s.slice(k + 2, e) });
      k = e;
    } else if (q === "" && /[;&|\n]/.test(c)) {
      seps.push(k);
    }
  }
  return { seps, subs };
}

/** <s> with each comment blanked to spaces, offsets kept: a `#` that starts a
 *  word outside quotes runs to the end of its line. Substitutions are stepped
 *  over whole. */
function blankComments(s: string): string {
  const out = s.split("");
  let q = "";
  for (let k = 0; k < s.length; k++) {
    const c = s.charAt(k);
    if (q === "'") {
      if (c === "'") q = "";
    } else if (c === "\\") {
      k += 1;
    } else if (c === '"') {
      q = q === '"' ? "" : '"';
    } else if (q === '"') {
      if (c === "$" && s.charAt(k + 1) === "(") k = closeParen(s, k + 1);
      else if (c === "`") k = closeBacktick(s, k + 1);
    } else if (c === "'") {
      q = "'";
    } else if (c === "`") {
      k = closeBacktick(s, k + 1);
    } else if (c === "$" && s.charAt(k + 1) === "(") {
      k = closeParen(s, k + 1);
    } else if (c === "#" && (k === 0 || /[\s;&|(]/.test(s.charAt(k - 1)))) {
      while (k < s.length && s.charAt(k) !== "\n") out[k++] = " ";
      k -= 1;
    }
  }
  return out.join("");
}

/** What in a shell command runs. Comments go first. Each top-level command is
 *  kept unless it only prints (`echo`, `printf`, `:`, after any `then`, `do`,
 *  `!`… in front of it); of a printing command only its substitutions run.
 *  Either way every substitution's body is read the same way, so an echo
 *  inside `x=$( … )` prints and runs nothing. */
function runnableText(raw: string): string {
  const cmd = blankComments(raw);
  const { seps, subs } = scanShell(cmd);
  const out: string[] = [];
  let from = 0;
  for (const to of [...seps, cmd.length]) {
    const seg = cmd.slice(from, to);
    const lead = seg.length - seg.trimStart().length;
    const bare = seg.trimStart().replace(/^(?:(?:then|do|else|elif|if|while|until|!|\{|\()[ \t]+)+/, "");
    const inside = subs.filter((sub) => sub.at >= from + lead && sub.at < to);
    if (/^(?:echo|printf|:)(?:[ \t]|$)/.test(bare)) {
      for (const sub of inside) out.push(runnableText(sub.body));
    } else {
      // The segment's own words, with each substitution swapped for what in it runs.
      let text = "";
      let at = from;
      for (const sub of inside) {
        text += `${cmd.slice(at, sub.at)}\n${runnableText(sub.body)}\n`;
        at = sub.at + (cmd.charAt(sub.at) === "`" ? sub.body.length + 2 : sub.body.length + 3);
      }
      out.push(text + cmd.slice(at, to));
    }
    from = to + 1;
  }
  return out.join("\n");
}

/** Every `command` string under a `hooks` key, at any depth. */
function hookCommands(node: unknown, underHooks: boolean, out: string[]): string[] {
  if (Array.isArray(node)) {
    for (const v of node) hookCommands(v, underHooks, out);
  } else if (node !== null && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === "command" && typeof v === "string" && underHooks) out.push(v);
      else hookCommands(v, underHooks || k === "hooks", out);
    }
  }
  return out;
}

/** The `.sh` files a JSON hook config names. A path in a command is read from
 *  the repo root, then from the config's folder (`bash hooks/x.sh` in
 *  `.agents/hooks.json`); a path that names neither — an installed layout such
 *  as `$d/.agents/hooks/x.sh` in `.agents/hooks/claude-hooks.json`, or the
 *  installed workbench's `__WORKBENCH__/.agents/hooks/x.sh` — matches the bash file whose last two path parts it ends with. */
function hookFiles(files: string[], bash: Set<string>): Set<string> {
  const found = new Set<string>();
  for (const cfg of files) {
    if (!cfg.endsWith(".json")) continue;
    const text = readText(cfg);
    if (text === null || !text.includes('"hooks"') || !text.includes('"command"')) continue;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      continue; // not a config any harness could load
    }
    for (const cmd of hookCommands(json, false, [])) {
      // `$d/h.sh` is the path `/h.sh` under a run-time folder, not `d/h.sh`;
      // and a path only printed (`echo "old.sh moved"`) is not a hook.
      const literal = runnableText(cmd).replace(/\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*/g, " ");
      for (const m of literal.matchAll(/[A-Za-z0-9_./-]*[A-Za-z0-9_-]\.sh(?![A-Za-z0-9_])/g)) {
        const tok = m[0].replace(/^\/+/, "");
        const direct = [normalize(tok), normalize(join(dirname(cfg), tok))].find((c) => bash.has(c));
        if (direct !== undefined) {
          found.add(direct);
          continue;
        }
        const parts = tok.split("/");
        if (parts.length < 2) continue;
        const suffix = parts.slice(-2).join("/");
        for (const b of bash) if (b === suffix || b.endsWith(`/${suffix}`)) found.add(b);
      }
    }
  }
  return found;
}

/** The script a `curl … | bash` line in the repo's README installs: the bash
 *  file named by the URL's last segment (with or without `.sh`) whose path the
 *  URL ends with, else the one at the repo root (`contextium.ai/install`). */
function installerFiles(files: string[], bash: Set<string>): Set<string> {
  const found = new Set<string>();
  for (const readme of files) {
    if (!/^README(\.md)?$/i.test(readme)) continue;
    for (const line of (readText(readme) ?? "").split("\n")) {
      const m = /\bcurl\b([^|\n]*)\|[ \t]*(?:sudo[ \t]+)?(?:ba|z)?sh\b/.exec(line);
      if (m === null) continue;
      const url = (m[1] ?? "")
        .trim()
        .split(/[ \t]+/)
        .filter((t) => !t.startsWith("-") && /[./]/.test(t))
        .at(-1);
      if (url === undefined) continue;
      const segs = url
        .replace(/["'`]/g, "")
        .replace(/^[a-z]+:\/\//i, "")
        .split(/[?#]/)[0]
        ?.split("/")
        .filter(Boolean)
        .slice(1);
      const last = segs?.at(-1);
      if (segs === undefined || last === undefined) continue;
      const named = [...bash].filter((b) => basename(b) === last || basename(b) === `${last}.sh`);
      const urlPath = segs.join("/");
      const bySuffix = named.filter((b) => urlPath === b || urlPath.endsWith(`/${b}`));
      for (const b of bySuffix.length > 0 ? bySuffix : named.filter((b) => !b.includes("/"))) found.add(b);
    }
  }
  return found;
}

/** The first line of a file, up to 256 bytes. */
function firstLine(p: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(p, "r");
    const buf = Buffer.alloc(256);
    const n = readSync(fd, buf, 0, 256, 0);
    return buf.subarray(0, n).toString("utf8").split("\n")[0] ?? "";
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** `#!/usr/bin/env node --experimental-strip-types` hands env ONE argument,
 *  `node --experimental-strip-types`, which names no program. A direct
 *  interpreter gets the rest of the line as one argument too, so
 *  `#!/usr/bin/node --experimental-strip-types` works and a second flag does not. */
function shebangNeedsS(p: string): boolean {
  const line = firstLine(p);
  if (!line.startsWith("#!")) return false;
  const words = line
    .slice(2)
    .trim()
    .split(/[ \t]+/);
  if (basename(words[0] ?? "") !== "env") return words.length > 2;
  if ((words[1] ?? "").startsWith("-S")) return false;
  return words.length > 2;
}

/** Part (c): the files under ROOTS in a language other than TypeScript or the
 *  bash tier, and every tier file under ROOTS whose `source` line breaks. */
function partC(): void {
  const files = worktreeFiles();
  const bash = new Set(files.filter((p) => p.endsWith(".sh")));
  const found: [string, string][] = [];
  const tier = new Set<string>([...hookFiles(files, bash), ...installerFiles(files, bash)]);
  for (const p of bash) if (shellFacts(p).bootstrap) tier.add(p);
  // The closure, over SOURCE edges only.
  const queue = [...tier];
  for (let p = queue.shift(); p !== undefined; p = queue.shift()) {
    for (const { at, line, word } of shellFacts(p).sources) {
      const t = sourceTarget(p, word, at);
      if (t.kind === "ts") {
        if (inRoots(p)) found.push([p, `tier-1 bash sources a TypeScript file — line ${line}: ${word}`]);
      } else if (t.kind === "unresolvable") {
        if (inRoots(p)) found.push([p, `unresolvable source line — line ${line}: ${word}`]);
      } else if (bash.has(t.path) && !tier.has(t.path)) {
        tier.add(t.path);
        queue.push(t.path);
      }
    }
  }
  // Only files under ROOTS are judged; the rest of the worktree is read above
  // for the tier alone.
  for (const p of files.filter(inRoots)) {
    if (p.endsWith(".sh")) {
      if (!tier.has(p))
        found.push([p, "bash outside the hook/bootstrap tier — AGENTS.md § Standards → Scripts are TypeScript"]);
    } else if (/\.[mc]?js$/.test(p)) {
      found.push([p, "JavaScript — TypeScript everywhere"]);
    } else if (p.endsWith(".py")) {
      found.push([p, "Python — TypeScript everywhere"]);
    } else if (p.endsWith(".ts") && shebangNeedsS(p)) {
      found.push([p, "shebang needs env -S — `#!/usr/bin/env -S node --experimental-strip-types`"]);
    }
  }
  found.sort((a, b) => byteCompare(a[0], b[0]));
  for (const [p, what] of found) violation(p, "c", what);
}

// ── Part (d): a git file listing without -z ──────────────────────────────

// Without `-z`, git C-quotes a path holding a non-ASCII byte, a tab or a
// newline (`"caf\303\251.md"`), so a reader splitting on newlines gets a name
// that is not on disk and the file drops out of whatever it was listed for.
const LISTS = new Set(["--name-only", "--name-status", "ls-files", "ls-tree"]);
const GREP_LISTS = new Set(["--name-only", "--files-with-matches", "--line-number", "--count"]);
const CLEAN = new Set(["-z", "--null", "--error-unmatch"]);
const SHORT = /^-[A-Za-z]+$/;
const GIT_LISTING = new RegExp(`${GIT_HEAD}(\\S+)([^\\n;&|)]*)`, "gm");
const SPAWNS = "(?:spawnSync|spawn|execFileSync|execFile|execFileAsync)";
const SHELLS = "(?:execSync|exec|execAsync|spawnSync|spawn)";
// A call by name: not a method (`x.read(`), but a spread (`...read(`) is still a call.
const CALLED = "(?<![\\w$])(?<![^.]\\.)";

/** Is this argument list — the verb first, global options already dropped — a
 *  listing that is not NUL-separated? Short flags are read letter by letter, so
 *  `-nE` is `-n` and `-lz` carries `-z`. <fixed> are the literal arguments a
 *  wrapper adds itself, wherever it puts them. */
function listsWithoutZ(args: string[], fixed: string[] = []): boolean {
  const all = [...args, ...fixed];
  if (all.some((a) => CLEAN.has(a) || (SHORT.test(a) && a.includes("z")))) return false;
  if (all.some((a) => LISTS.has(a))) return true;
  if (args[0] !== "grep" && !fixed.includes("grep")) return false;
  return all.some((a) => GREP_LISTS.has(a) || (SHORT.test(a) && /[lnc]/.test(a)));
}

/** <args> without git's global options: `-C <dir>`, `-c <k=v>`, `--no-pager`… */
function verbOn(args: (string | null)[]): string[] {
  let k = 0;
  while (k < args.length) {
    const a = args[k];
    if (a === "-C" || a === "-c") k += 2;
    else if (a !== null && a.startsWith("-")) k += 1;
    else break;
  }
  return args.slice(k).map((a) => a ?? "");
}

/** Shell text (comments blanked) → the offset of every `git` listing in it. */
function shellListings(code: string): number[] {
  const at: number[] = [];
  for (const m of code.matchAll(GIT_LISTING)) {
    const args = [m[2] ?? "", ...(m[3] ?? "").split(/\s+/).filter((w) => w !== "")];
    if (listsWithoutZ(args)) at.push((m.index ?? 0) + m[0].indexOf("git"));
  }
  return at;
}

interface TsLiteral {
  start: number;
  end: number;
  /** the text between the quotes; a template's `${…}` reads as `_` */
  value: string;
}

/** TypeScript with its comments blanked (offsets kept) and every string,
 *  template and regex literal located. A lexer, not a parser: enough to tell a
 *  comment from code and a `"` inside a regex from a string's. */
function tsLex(text: string): { code: string; literals: Map<number, TsLiteral> } {
  const out = text.split("");
  const literals = new Map<number, TsLiteral>();
  const n = text.length;
  let i = 0;
  let prev = ""; // the last significant character of code, for the regex rule
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  const quoted = (q: string): void => {
    const start = i;
    i += 1;
    let value = "";
    while (i < n && text.charAt(i) !== q) {
      if (text.charAt(i) === "\\") {
        value += text.charAt(i + 1);
        i += 2;
      } else if (q === "`" && text.startsWith("${", i)) {
        value += "_";
        let depth = 0;
        for (i += 2; i < n; i++) {
          const c = text.charAt(i);
          if (c === "{") depth += 1;
          else if (c === "}" && depth-- === 0) break;
        }
        i += 1;
      } else {
        value += text.charAt(i);
        i += 1;
      }
    }
    i += 1;
    literals.set(start, { start, end: i, value });
  };
  while (i < n) {
    const c = text.charAt(i);
    if (c === "/" && text.charAt(i + 1) === "/") {
      const e = text.indexOf("\n", i);
      const end = e === -1 ? n : e;
      blank(i, end);
      i = end;
    } else if (c === "/" && text.charAt(i + 1) === "*") {
      const e = text.indexOf("*/", i + 2);
      const end = e === -1 ? n : e + 2;
      blank(i, end);
      i = end;
    } else if (c === '"' || c === "'" || c === "`") {
      quoted(c);
      prev = c;
    } else if (c === "/" && (prev === "" || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev))) {
      let cls = false;
      for (i += 1; i < n && text.charAt(i) !== "\n"; i++) {
        const r = text.charAt(i);
        if (r === "\\") i += 1;
        else if (r === "[") cls = true;
        else if (r === "]") cls = false;
        else if (r === "/" && !cls) break;
      }
      i += 1;
      prev = "/";
    } else {
      if (!/\s/.test(c)) prev = c;
      i += 1;
    }
  }
  return { code: out.join(""), literals };
}

/** The offset just past the bracket closing the one at <open>, literals skipped. */
function closeAt(code: string, open: number, literals: Map<number, TsLiteral>): number {
  let depth = 0;
  for (let k = open; k < code.length; k++) {
    const lit = literals.get(k);
    if (lit !== undefined) {
      k = lit.end - 1;
      continue;
    }
    const c = code.charAt(k);
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if ((c === ")" || c === "]" || c === "}") && --depth === 0) return k + 1;
  }
  return code.length;
}

interface ArgItem {
  /** a string literal's value, or null for anything else */
  value: string | null;
  /** the argument's own text, trimmed */
  raw: string;
}

/** The arguments of a call or the elements of an array, <from> to <to>. With
 *  <flatten>, an array argument is read element by element in place. */
function argItems(
  code: string,
  from: number,
  to: number,
  literals: Map<number, TsLiteral>,
  flatten: boolean,
): ArgItem[] {
  const args: ArgItem[] = [];
  const take = (s: number, e: number): void => {
    while (s < e && /\s/.test(code.charAt(s))) s += 1;
    while (e > s && /\s/.test(code.charAt(e - 1))) e -= 1;
    if (s === e) return;
    if (flatten && code.charAt(s) === "[") {
      args.push(...argItems(code, s + 1, closeAt(code, s, literals) - 1, literals, true));
      return;
    }
    const lit = literals.get(s);
    args.push({ value: lit !== undefined && lit.end === e ? lit.value : null, raw: code.slice(s, e) });
  };
  let item = from;
  for (let k = from; k < to; ) {
    const lit = literals.get(k);
    const c = code.charAt(k);
    if (lit !== undefined) {
      k = lit.end;
    } else if (c === "(" || c === "[" || c === "{") {
      k = closeAt(code, k, literals);
    } else if (c === ",") {
      take(item, k);
      k += 1;
      item = k;
    } else {
      k += 1;
    }
  }
  take(item, to);
  return args;
}

/** A TypeScript file → the offset of every call that runs a git listing
 *  without -z: an array handed to a spawn with "git" as the program, a shell
 *  string handed to an exec, or the arguments of a function in the same file
 *  whose body runs git. */
function tsListings(text: string): number[] {
  const { code, literals } = tsLex(text);
  const at: number[] = [];
  // A string or template literal handed to an exec is a shell command line.
  for (const m of code.matchAll(new RegExp(`${CALLED}${SHELLS}\\s*\\(\\s*`, "g"))) {
    const lit = literals.get((m.index ?? 0) + m[0].length);
    if (lit !== undefined && /^\s*git\s/.test(lit.value) && shellListings(lit.value).length > 0) at.push(m.index ?? 0);
  }
  // The wrappers: a function whose body spawns git, or calls a wrapper, to a
  // fixpoint — each with the literal arguments it adds to its callers' own.
  const defs: { name: string; start: number; end: number; params: Set<string> }[] = [];
  const DEF =
    /^([ \t]*)(?:export\s+)?(?:async\s+)?(?:function\s+([A-Za-z_$][\w$]*)|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=)/gm;
  for (const m of code.matchAll(DEF)) {
    const indent = (m[1] ?? "").length;
    const start = m.index ?? 0;
    let end = code.indexOf("\n", start);
    while (end !== -1) {
      const next = code.indexOf("\n", end + 1);
      const line = code.slice(end + 1, next === -1 ? code.length : next);
      if (line.trim() !== "" && line.length - line.trimStart().length <= indent) {
        // `): Run {` closes a parameter list that spans lines and opens the body.
        if (/^\s*\)[^;]*[{(]\s*$/.test(line)) {
          end = next;
          continue;
        }
        if (/^\s*[)}\]]/.test(line)) end = next;
        break;
      }
      end = next;
    }
    // Its parameters: `(a, ...rest: string[])` after the name or the `=`, or one bare `a =>`.
    const after = start + m[0].length;
    const params = new Set<string>();
    const paren = /^\s*(?:async\s*)?(?:function\s*[\w$]*\s*)?\(/.exec(code.slice(after, after + 200));
    if (paren !== null) {
      const open = after + paren[0].length - 1;
      for (const p of argItems(code, open + 1, closeAt(code, open, literals) - 1, literals, false)) {
        const id = /^(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(p.raw);
        if (id !== null) params.add(id[1] ?? "");
      }
    } else {
      const bare = /^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*=>/.exec(code.slice(after, after + 200));
      if (bare !== null) params.add(bare[1] ?? "");
    }
    // A local bound from a parameter (`const args = a;`) forwards it too.
    const body = code.slice(start, end === -1 ? code.length : end);
    for (let grew = true; grew; ) {
      grew = false;
      for (const b of body.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*([^;\n]+)/g)) {
        const alias = b[1] ?? "";
        if (params.has(alias)) continue;
        if ([...params].some((p) => new RegExp(`(?<![\\w$])${escapeRe(p)}(?![\\w$])`).test(b[2] ?? ""))) {
          params.add(alias);
          grew = true;
        }
      }
    }
    defs.push({ name: m[2] ?? m[3] ?? "", start, end: end === -1 ? code.length : end, params });
  }
  // A runner: a function of this file that spawns its own parameter as the
  // program (`run("git", [...])`), read like a spawn. To a fixpoint, so a
  // runner of a runner counts.
  // Each keeps the literal arguments it adds itself (`[...args, "-z"]`), per spawn.
  const runners = new Map<string, string[][]>();
  const spawnNames = (): string[] => [SPAWNS, ...[...runners.keys()].map(escapeRe)];
  /** The literal arguments a spawn or runner call adds around what it is handed. */
  const addedBy = (open: number, list: ArgItem | undefined): string[] => {
    if (list === undefined || !list.raw.startsWith("[")) return [];
    const bracket = code.indexOf("[", code.indexOf(list.raw, open));
    return argItems(code, bracket + 1, closeAt(code, bracket, literals) - 1, literals, true)
      .map((a) => a.value)
      .filter((a): a is string => a !== null);
  };
  for (let grew = true; grew; ) {
    grew = false;
    for (const { name, start, end, params } of defs) {
      if (runners.has(name)) continue;
      const re = new RegExp(`${CALLED}(${spawnNames().join("|")})\\s*\\(`, "g");
      re.lastIndex = start;
      const runs: string[][] = [];
      for (let m = re.exec(code); m !== null && m.index < end; m = re.exec(code)) {
        const open = m.index + m[0].length - 1;
        const [program, list] = argItems(code, open + 1, closeAt(code, open, literals) - 1, literals, false);
        if (program === undefined || program.value !== null || !params.has(program.raw)) continue;
        const own = addedBy(open, list);
        for (const v of runners.get(m[1] ?? "") ?? [[]]) runs.push([...v, ...own]);
      }
      if (runs.length > 0) {
        runners.set(name, runs);
        grew = true;
      }
    }
  }
  const isSpawn = (callee: string): boolean => new RegExp(`^${SPAWNS}$`).test(callee) || runners.has(callee);
  /** What a spawn-like callee adds itself: nothing for a spawn, a runner's own. */
  const spawnRuns = (callee: string): string[][] => runners.get(callee) ?? [[]];
  // `for (const args of [[…], […]]) spawnSync("git", args)`: each array is a git invocation.
  const forOf: { name: string; from: number; to: number; rows: { at: number; args: (string | null)[] }[] }[] = [];
  for (const m of code.matchAll(/\bfor\s*\(\s*(?:const|let)\s+([A-Za-z_$][\w$]*)\s+of\s*\[/g)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    // The loop's body: a block, or one statement up to its `;` or line end.
    const header = closeAt(code, code.indexOf("(", m.index ?? 0), literals);
    let from = header;
    while (/\s/.test(code.charAt(from))) from += 1;
    let to = code.charAt(from) === "{" ? closeAt(code, from, literals) : code.slice(from).search(/[;\n]/);
    if (code.charAt(from) !== "{") to = to === -1 ? code.length : from + to;
    const rows: { at: number; args: (string | null)[] }[] = [];
    for (const el of argItems(code, open + 1, closeAt(code, open, literals) - 1, literals, false)) {
      if (!el.raw.startsWith("[")) continue;
      const at = code.indexOf(el.raw, open + 1);
      rows.push({
        at,
        args: argItems(code, at + 1, closeAt(code, at, literals) - 1, literals, true).map((a) => a.value),
      });
    }
    forOf.push({ name: m[1] ?? "", from, to, rows });
  }
  /** Each call in code[from, to) to one of <names>: the callee and the arguments
   *  it hands git — a spawn's argument array (never its options), a wrapper's
   *  every argument — or null for a spawn whose program is not "git". */
  const callsIn = (
    from: number,
    to: number,
    names: string[],
  ): { callee: string; at: number; args: ArgItem[]; runs: string[][] }[] => {
    if (names.length === 0) return [];
    const out: { callee: string; at: number; args: ArgItem[]; runs: string[][] }[] = [];
    const re = new RegExp(`${CALLED}(${names.join("|")})\\s*\\(`, "g");
    re.lastIndex = from;
    for (let m = re.exec(code); m !== null && m.index < to; m = re.exec(code)) {
      // A definition's own parameter list is not a call.
      if (/(?:function\s+|(?:const|let)\s+)$/.test(code.slice(Math.max(0, m.index - 20), m.index))) continue;
      const open = m.index + m[0].length - 1;
      const close = closeAt(code, open, literals) - 1;
      const callee = m[1] ?? "";
      if (!isSpawn(callee)) {
        out.push({ callee, at: m.index, args: argItems(code, open + 1, close, literals, true), runs: [[]] });
        continue;
      }
      const [program, list] = argItems(code, open + 1, close, literals, false);
      if (program?.value !== "git" || list === undefined) continue;
      // The array is the first `[` after the program literal, which holds none.
      const bracket = code.indexOf("[", open);
      out.push({
        callee,
        at: m.index,
        runs: spawnRuns(callee),
        args: list.raw.startsWith("[")
          ? argItems(code, bracket + 1, closeAt(code, bracket, literals) - 1, literals, true)
          : [list],
      });
    }
    return out;
  };
  // A wrapper is a set of git invocations that forward one of its own
  // parameters (`a`, `...args`); each keeps its own literal arguments, so a
  // `-z` on one git call never clears another, and a call that forwards
  // nothing of the caller's is no part of what the caller runs.
  const wrappers = new Map<string, string[][]>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const { name, start, end, params } of defs) {
      if (wrappers.has(name)) continue;
      const runs: string[][] = [];
      for (const c of callsIn(start, end, [...spawnNames(), ...[...wrappers.keys()].map(escapeRe)])) {
        if (!c.args.some((a) => a.value === null && params.has(a.raw.replace(/^\.\.\.\s*/, "")))) continue;
        const inner = isSpawn(c.callee) ? c.runs : (wrappers.get(c.callee) ?? []);
        const lits = c.args.map((a) => a.value).filter((a): a is string => a !== null);
        for (const v of inner) runs.push([...v, ...lits]);
      }
      if (runs.length > 0) {
        wrappers.set(name, runs);
        grew = true;
      }
    }
  }
  // Every call: a spawn of "git" reads the arguments after the program; a
  // wrapper reads all of its own, plus the ones it adds.
  for (const c of callsIn(0, code.length, [...spawnNames(), ...[...wrappers.keys()].map(escapeRe)])) {
    let list = c.args.map((a) => a.value);
    let runs = c.runs;
    const only = c.args.length === 1 && c.args[0]?.value === null ? c.args[0].raw : undefined;
    const loop = forOf.find((l) => l.name === only && l.from <= c.at && c.at < l.to);
    if (isSpawn(c.callee) && loop !== undefined) {
      for (const row of loop.rows) if (runs.some((fixed) => listsWithoutZ(verbOn(row.args), fixed))) at.push(row.at);
      continue;
    }
    if (!isSpawn(c.callee)) {
      runs = wrappers.get(c.callee) ?? [[]];
      // A wrapper's leading non-literal arguments are its own (a cwd, a root).
      while (list[0] === null) list = list.slice(1);
    }
    if (runs.some((fixed) => listsWithoutZ(verbOn(list), fixed))) at.push(c.at);
  }
  return at;
}

function partD(p: string): void {
  const text = readText(p);
  if (text === null) return;
  const offsets = p.endsWith(".sh") ? shellListings(shellText(text).code) : p.endsWith(".ts") ? tsListings(text) : [];
  for (const off of [...new Set(offsets)].sort((a, b) => a - b)) {
    const line = text.slice(0, off).split("\n").length;
    violation(p, "d", `git file listing without -z at line ${line}`);
  }
}

// ── Part (e): a test's own fixed time limit ──────────────────────────────

// A test that gives a program it started its own number of milliseconds fails
// when a busy machine makes that program slow. Tests use the one hang limit in
// .agents/packages/test-limits.
const LIMIT_FIX =
  "use CHILD_LIMIT_MS from .agents/packages/test-limits/test-limits.ts, or mark the line `// not a hang limit: <why>`";
const SHARED_LIMIT = "CHILD_LIMIT_MS";
const NOT_A_HANG_LIMIT = /\/\/\s*not a hang limit:\s*\S/;
// A number in any form a test writes one: `30_000`, `1.5`, `3e4`, `0x7530`.
// A number is any token starting with a digit (or `.` and a digit) that
// Number() reads, separators removed: `30_000`, `.5e5`, `3e0_2`, `0x7530`.
const NUMBER_TEXT = String.raw`(?:\d|\.\d)(?:[eE][+-]\d|[\w.])*`;
const isNumberToken = (s: string): boolean => Number.isFinite(Number(s.replace(/_/g, "")));
/** <s> as a number token: whole, or the part before a `+` or `-` that is not
 *  an exponent's sign (`0x1e+3` is `0x1e`, then `+ 3`); null when neither reads. */
const numberToken = (s: string): string | null => {
  if (isNumberToken(s)) return s;
  const cut = s.search(/[+-]/);
  return cut > 0 && isNumberToken(s.slice(0, cut)) ? s.slice(0, cut) : null;
};
const NUMERIC_RE = new RegExp(String.raw`^${NUMBER_TEXT}`);
const NUMERIC = {
  exec: (s: string): RegExpExecArray | null => {
    const m = NUMERIC_RE.exec(s);
    const tok = m === null ? null : numberToken(m[0]);
    if (m === null || tok === null) return null;
    m[0] = tok;
    return m;
  },
};
// A number anywhere in a limit expression: `opts.timeout ?? 120_000`.
const NUMERIC_IN_RE = new RegExp(String.raw`(?<![\w$.])${NUMBER_TEXT}`, "g");
const NUMERIC_IN = {
  exec: (s: string): RegExpExecArray | null => {
    for (const m of s.matchAll(NUMERIC_IN_RE)) {
      const tok = numberToken(m[0]);
      if (tok !== null) {
        m[0] = tok;
        return m as RegExpExecArray;
      }
    }
    return null;
  },
};
// The head of a count-bounded loop: `for (let i = 0; i < 50 …; i++)`.
const COUNTED_LOOP = new RegExp(
  String.raw`\bfor\s*\(\s*(?:let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*0\s*;\s*\1\s*<=?\s*(${NUMBER_TEXT})(?![\w$])[^;]*;[^)]*\)`,
  "g",
);
// What a guard does when its timer fires: fail the wait, or end the program.
// (An abort fired at the code under test, even with an Error, is no guard.)
const GUARD_ACTS = /\breject\s*\(|\bkill\s*\(|\bthrow\b|\bfail\s*\(|^(?:[\w$.]+\.)?(?:reject|kill|fail)$/;
// What stands before a function that is a `new Promise` executor.
const EXECUTOR_OF = /\bnew\s+Promise\s*(?:<[^()]*>)?\s*\(\s*(?:async\s*)?(?:function\b[^(]*)?$/;
// What stands before a `function` that is a value, not a declaration.
const FUNCTION_VALUE = /(?:[=(,:[?&|!>]|\b(?:return|new|void|await|yield))\s*(?:async\s*)?$/;
// A delay a poll awaits: `setTimeout`, or a call named for waiting (`wait`, `sleep`, `delay`, `pause`).
const DELAY_CALL = /(?<![\w$])(?:setTimeout|[A-Za-z_$]*(?:[Ww]ait|[Ss]leep|[Dd]elay|[Pp]ause)[\w$]*)\s*\(/;
// Where a function's parameter list opens: `function f(`, `const f = (`,
// `const f = async (`, a method `f(…) {`, or a property `f: async (…) =>`.
const FUNCTION_HEAD =
  /\bfunction\b\s*\*?\s*([A-Za-z_$][\w$]*)?\s*(?:<[^>()]*>)?\s*\(|(?<![\w$.])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*(?:async\s*)?(?:<[^>()]*>)?\s*\(|^[ \t]*(?:(?:async|static|public|private|protected)\s+)*([A-Za-z_$][\w$]*)\s*\((?=[^()]*(?:\([^()]*\)[^()]*)*\)\s*(?::[^{;\n]+)?\{)|(?<![\w$.])([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?\(/gm;
const NOT_A_METHOD = new Set(["if", "for", "while", "switch", "catch", "with", "return", "function"]);

/** Does this repo hold the shared limit part (e) points at? One without it is outside (e). */
function hasSharedLimit(): boolean {
  return isFile(".agents/packages/test-limits/test-limits.ts");
}

/** A test file: `*.test.*`, or a `.ts` under a `tests/` segment. */
function isTestFile(p: string): boolean {
  if (`/${p}/`.includes("/node_modules/")) return false;
  if (!/\.(?:ts|tsx|mts)$/.test(p)) return false;
  return basename(p).includes(".test.") || `/${p}`.includes("/tests/");
}

/** The items between <from> and <to> split at top-level commas, each with its
 *  trimmed span. */
function itemSpans(
  code: string,
  from: number,
  to: number,
  literals: Map<number, TsLiteral>,
): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  const take = (s: number, e: number): void => {
    while (s < e && /\s/.test(code.charAt(s))) s += 1;
    while (e > s && /\s/.test(code.charAt(e - 1))) e -= 1;
    if (s < e) spans.push({ start: s, end: e });
  };
  let item = from;
  for (let k = from; k < to; ) {
    const lit = literals.get(k);
    const c = code.charAt(k);
    if (lit !== undefined) k = lit.end;
    else if (c === "(" || c === "[" || c === "{") k = closeAt(code, k, literals);
    else if (c === ",") {
      take(item, k);
      k += 1;
      item = k;
    } else k += 1;
  }
  take(item, to);
  return spans;
}

interface Param {
  name: string;
  /** where its default value starts, when it has one */
  defaultAt?: number;
}
interface FunctionShape {
  name?: string;
  /** a method or property helper's object, called as `<owner>.<name>(…)` (or `this.`) */
  member?: { owner?: string; from: number; to: number };
  /** the offset of the parameter list's `(`, or of a bare `x =>` parameter */
  open: number;
  /** just past the function's body */
  end: number;
  params: Param[];
  /** every name its parameters bind, destructured ones included */
  binds: string[];
  /** a `function <name>`: where it stands, and whether it is a value there */
  named?: { at: number; value: boolean };
}

/** Every function in <code> with its parameters, for resolving a limit that
 *  arrives as a parameter. */
/** Where a function's body starts once its parameter list closes at <close>:
 *  its `{`, or the expression after `=>`; null when it has none. A return
 *  type's own brackets (`Promise<{ code: number }>`, `: { a: 1 }`) are skipped. */
function bodyStart(
  code: string,
  masked: string,
  close: number,
  literals: Map<number, TsLiteral>,
): { at: number; arrow: boolean } | null {
  let angle = 0;
  let prev = ")";
  for (let k = close; k < masked.length; k++) {
    const c = masked.charAt(k);
    if (/\s/.test(c)) continue;
    if (c === "=" && masked.charAt(k + 1) === ">") {
      if (angle === 0) {
        let s = k + 2;
        while (s < masked.length && /\s/.test(masked.charAt(s))) s += 1;
        return { at: s, arrow: true };
      }
      k += 1;
    } else if (c === "<") angle += 1;
    else if (c === ">") angle -= 1;
    else if (c === "(" || c === "[") k = closeAt(code, k, literals) - 1;
    else if (c === "{") {
      if (angle === 0 && !/[:|&,]/.test(prev)) return { at: k, arrow: false };
      k = closeAt(code, k, literals) - 1;
    } else if (angle === 0 && (c === ";" || c === "," || c === ")" || c === "}")) return null;
    prev = masked.charAt(k);
  }
  return null;
}

/** The offset of the innermost `{` whose block holds <at>, or -1 at top level. */
function enclosingBlock(masked: string, at: number): number {
  let depth = 0;
  for (let k = at - 1; k >= 0; k--) {
    const c = masked.charAt(k);
    if (c === "}") depth += 1;
    else if (c === "{") {
      if (depth === 0) return k;
      depth -= 1;
    }
  }
  return -1;
}

/** Where a name declared at <at> can be read: from its block's `{` to the
 *  block's end, a `for (…)` head's through its body, or -1 to the file's end. */
function declarationScope(
  code: string,
  masked: string,
  at: number,
  literals: Map<number, TsLiteral>,
): { from: number; to: number } {
  let depth = 0;
  for (let k = at - 1; k >= 0; k--) {
    const c = masked.charAt(k);
    if (c === ")" || c === "]" || c === "}") depth += 1;
    else if (c === "(" || c === "[" || c === "{") {
      if (depth > 0) {
        depth -= 1;
        continue;
      }
      const to = closeAt(code, k, literals);
      if (c !== "(") return { from: k, to };
      const body = to + Math.max(0, masked.slice(to).search(/\S/));
      if (masked.charAt(body) === "{") return { from: k, to: closeAt(code, body, literals) };
      return { from: k, to: body + masked.slice(body).search(/[;\n]|$/) };
    }
  }
  return { from: -1, to: masked.length };
}

/** The names a declaration binds, its target starting at <at>: a name, or each
 *  one a destructuring pattern declares. A property's key and a default's value
 *  are read, not declared. */
function boundNames(code: string, masked: string, at: number, literals: Map<number, TsLiteral>): string[] {
  if (!/[[{]/.test(masked.charAt(at))) return /^[A-Za-z_$][\w$]*/.exec(masked.slice(at, at + 200)) ?? [];
  return itemSpans(code, at + 1, closeAt(code, at, literals) - 1, literals).flatMap(({ start, end }) => {
    const item = masked.slice(start, end);
    const key = masked.charAt(at) === "{" ? /^\s*(?:[\w$]+|\[[^\]]*\]|"[^"]*"|'[^']*')\s*:/.exec(item)?.[0] : undefined;
    const target =
      start + (key?.length ?? 0) + (/^\s*(?:\.\.\.)?\s*/.exec(item.slice(key?.length ?? 0))?.[0].length ?? 0);
    return boundNames(code, masked, target, literals);
  });
}

/** The expression starting at <at>, the same length as its source: it ends at
 *  a `,`, `;` or closing bracket outside any bracket of its own, at a `=>` (a
 *  function is no number), or at the end of a line it does not carry over. Grouping parentheses and `Math.min` / `Math.max`
 *  are read whole. In any other bracket only the start of the first item is kept
 *  and the rest blanked: a call's later arguments are no part of its result. */
function expressionAt(code: string, masked: string, at: number, literals: Map<number, TsLiteral>): string {
  let out = "";
  let k = at;
  while (k < masked.length) {
    const c = masked.charAt(k);
    const lit = literals.get(k);
    let next = k + 1;
    if (lit !== undefined) next = lit.end;
    else if (/[([{]/.test(c)) {
      next = closeAt(code, k, literals);
      const before = masked.slice(at, k);
      if (c !== "(" || (/[\w$)\]>]\s*$/.test(before) && !/\bMath\.(?:min|max)\s*$/.test(before))) {
        const inside = masked.slice(k + 1, next);
        const kept = inside.slice(0, inside.search(/[,;)}\]\n]|$/));
        out += (c + kept).padEnd(next - k);
        k = next;
        continue;
      }
      // Each item of the group by the same rule, so a call inside it still shows
      // only its first argument; a function inside it is no number.
      out += c;
      for (let j = k + 1; j < next; ) {
        const item = expressionAt(code, masked, j, literals);
        out += item;
        j += item.length;
        if (masked.startsWith("=>", j)) {
          out = out.padEnd(out.length + next - 1 - j);
          j = next - 1;
        }
        if (j < next) out += masked.charAt(j++);
      }
      k = next;
      continue;
    } else if (/[,;)}\]]/.test(c) || masked.startsWith("=>", k)) break;
    else if (c === "\n") {
      if (!carriesOver(masked, at, k)) break;
    }
    out += masked.slice(k, next);
    k = next;
  }
  return out;
}

/** Just past the expression starting at <at>: a `,`, `;` or closing bracket
 *  outside its own brackets, or the end of a line it does not carry over. */
function expressionEnd(code: string, masked: string, at: number, literals: Map<number, TsLiteral>): number {
  let k = at;
  while (k < masked.length) {
    const c = masked.charAt(k);
    const lit = literals.get(k);
    if (lit !== undefined) k = lit.end;
    else if (/[([{]/.test(c)) k = closeAt(code, k, literals);
    else if (/[,;)}\]]/.test(c)) break;
    else if (c === "\n" && !carriesOver(masked, at, k)) break;
    else k += 1;
  }
  return k;
}

/** Does the expression that began at <at> go on past the line end at <k>? */
function carriesOver(masked: string, at: number, k: number): boolean {
  return /[-+*/%?:&|<>=]\s*$/.test(masked.slice(at, k)) || /^\s*[-+*/%?:&|<>.]/.test(masked.slice(k, k + 400));
}

interface Operator {
  at: number;
  op: string;
}
/** The operators between <from> and <to> outside any bracket: `?`, `:`,
 *  `??`, `||`, `&&`, a comparison as `<`, and binary arithmetic as `+`. */
function operatorsIn(
  code: string,
  masked: string,
  from: number,
  to: number,
  literals: Map<number, TsLiteral>,
): Operator[] {
  const found: Operator[] = [];
  let operand = false; // is there a left side for a binary operator?
  for (let k = from; k < to; ) {
    const c = masked.charAt(k);
    const rest = masked.slice(k, Math.min(to, k + 80));
    const token = literals.has(k)
      ? (literals.get(k)?.end ?? k + 1) - k
      : /[([{]/.test(c)
        ? closeAt(code, k, literals) - k
        : (NUMERIC.exec(rest)?.[0].length ?? /^(?:[\w$]+|\?\.(?!\d)|\.)/.exec(rest)?.[0].length ?? 0);
    if (token > 0) {
      operand = true;
      k += token;
      continue;
    }
    const op = /^(?:\?\?|\|\||&&|[=!]==?|[<>]=?|[?:]|[-+*/%])/.exec(rest)?.[0];
    if (op !== undefined) {
      const kind = /^[-+*/%]$/.test(op) ? "+" : /[<>=]/.test(op) ? "<" : op;
      if (kind !== "+" || operand) found.push({ at: k, op: kind });
      operand = false;
    }
    k += op?.length ?? 1;
  }
  return found;
}

/** What a limit expression can come to: the fixed numbers and the names among
 *  its operands, and whether it is otherwise the shared limit or a multiple. */
interface LimitRead {
  shared: boolean;
  numbers: { at: number; text: string; leads: boolean }[];
  names: { at: number; name: string }[];
}

/** Reads the limit expression between <from> and <to>, each operand on its
 *  own. <expr> is `expressionAt(<base>)`, which blanks what is no operand. */
function readLimit(
  src: { code: string; masked: string; literals: Map<number, TsLiteral>; expr: string; base: number },
  from: number,
  to: number,
): LimitRead {
  const { code, masked, literals } = src;
  while (from < to && /\s/.test(masked.charAt(from))) from += 1;
  while (to > from && /\s/.test(masked.charAt(to - 1))) to -= 1;
  /** One of <spans>, whichever the program picks. */
  const anyOf = (spans: [number, number][]): LimitRead => {
    const reads = spans.map(([a, b]) => readLimit(src, a, b));
    const numbers = reads.flatMap((r) => r.numbers);
    return {
      shared: numbers.length === 0 && reads.some((r) => r.shared),
      numbers,
      names: reads.flatMap((r) => r.names),
    };
  };
  if (from >= to) return { shared: false, numbers: [], names: [] };
  if (masked.charAt(from) === "(" && closeAt(code, from, literals) === to) return readLimit(src, from + 1, to - 1);
  const ops = operatorsIn(code, masked, from, to, literals);
  const ask = ops.find((o) => o.op === "?");
  if (ask !== undefined) {
    let depth = 0;
    const colon = ops.find((o) => {
      if (o.at > ask.at && o.op === "?") depth += 1;
      return o.at > ask.at && o.op === ":" && depth-- === 0;
    });
    // The condition is no operand: `n > 5 ? a : b` is <a> or <b>.
    if (colon !== undefined)
      return anyOf([
        [ask.at + 1, colon.at],
        [colon.at + 1, to],
      ]);
  }
  const choices = ops.filter((o) => /^(?:\?\?|\|\||&&)$/.test(o.op));
  if (choices.length > 0) {
    const spans: [number, number][] = [];
    let start = from;
    for (const o of choices) {
      if (o.op !== "&&") spans.push([start, o.at]); // the left of `&&` is a condition
      start = o.at + 2;
    }
    return anyOf([...spans, [start, to]]);
  }
  const sums = ops.filter((o) => o.op === "+");
  if (sums.length > 0 && !ops.some((o) => o.op === "<")) {
    const edges = [from - 1, ...sums.map((o) => o.at), to];
    const terms = edges.slice(1).map((end, i) => readLimit(src, (edges[i] ?? 0) + 1, end));
    if (terms.some((r) => r.shared)) return { shared: true, numbers: [], names: [] };
    const first = terms.findIndex((r) => r.numbers.length > 0);
    const number = terms[first]?.numbers[0];
    const numbers = number === undefined ? [] : [{ ...number, leads: number.leads && first === 0 }];
    return { shared: false, numbers, names: [] };
  }
  const pick = /^Math\s*\.\s*(min|max)\s*(?=\()/.exec(masked.slice(from, to));
  if (pick !== null && closeAt(code, from + pick[0].length, literals) === to) {
    const args = itemSpans(code, from + pick[0].length + 1, to - 1, literals);
    // A floor under the shared limit never shortens it.
    if (pick[1] === "max" && args.some((a) => readLimit(src, a.start, a.end).shared))
      return { shared: true, numbers: [], names: [] };
    return anyOf(args.map((a) => [a.start, a.end]));
  }
  const text = src.expr.slice(from - src.base, to - src.base);
  if (new RegExp(`(?<![\\w$])${SHARED_LIMIT}(?![\\w$])`).test(text)) return { shared: true, numbers: [], names: [] };
  const num = NUMERIC_IN.exec(text);
  if (num !== null)
    return {
      shared: false,
      numbers: [{ at: from + num.index, text: num[0], leads: num.index === 0 }],
      names: [],
    };
  const name = /^([A-Za-z_$][\w$]*)\s*(?:!|(?:as|satisfies)\s[^]*)?$/.exec(text)?.[1];
  return { shared: false, numbers: [], names: name === undefined ? [] : [{ at: from, name }] };
}

/** The name a `{` block is assigned to: `const h = {` → `h`. */
function assignedName(masked: string, at: number): string | undefined {
  const before = masked.slice(Math.max(0, at - 200), at);
  return (
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*$/.exec(before)?.[1] ??
    /\bclass\s+([A-Za-z_$][\w$]*)[^{;]*$/.exec(before)?.[1]
  );
}

function functionShapes(code: string, masked: string, literals: Map<number, TsLiteral>): FunctionShape[] {
  const shapes: FunctionShape[] = [];
  /** The names the parameters in <spans> bind, a modifier or `...` before one skipped. */
  const bindsOf = (spans: { start: number; end: number }[]): string[] =>
    spans.flatMap(({ start, end }) => {
      const lead = /^(?:(?:public|private|protected|readonly|override)\s+|\.\.\.\s*)*/.exec(masked.slice(start, end));
      return boundNames(code, masked, start + (lead?.[0].length ?? 0), literals);
    });
  const bodyEnd = (at: number): number =>
    masked.charAt(at) === "{" ? closeAt(code, at, literals) : expressionEnd(code, masked, at, literals);
  for (const m of masked.matchAll(FUNCTION_HEAD)) {
    const name = m[1] ?? m[2] ?? m[3] ?? m[4];
    if (m[3] !== undefined && NOT_A_METHOD.has(m[3])) continue;
    const open = (m.index ?? 0) + m[0].length - 1;
    if (masked.charAt(open) !== "(") continue;
    const close = closeAt(code, open, literals);
    const body = bodyStart(code, masked, close, literals);
    // An arrow needs `=>` after its parameters (and any return type).
    if ((m[2] !== undefined || m[4] !== undefined) && body?.arrow !== true) continue;
    const end = body === null ? close : bodyEnd(body.at);
    const params: Param[] = [];
    const spans = itemSpans(code, open + 1, close - 1, literals);
    for (const span of spans) {
      const text = masked.slice(span.start, span.end);
      const p = /^(?:\.\.\.)?([A-Za-z_$][\w$]*)\??\s*(?::[^=]*)?(=\s*)?/.exec(text);
      if (p === null) {
        params.push({ name: "" });
        continue;
      }
      params.push(
        p[2] === undefined ? { name: p[1] ?? "" } : { name: p[1] ?? "", defaultAt: span.start + p[0].length },
      );
    }
    const member =
      m[3] !== undefined || m[4] !== undefined
        ? (() => {
            const block = enclosingBlock(masked, open);
            return {
              owner: assignedName(masked, block),
              from: block,
              to: block === -1 ? masked.length : closeAt(code, block, literals),
            };
          })()
        : undefined;
    const at = m.index ?? 0;
    const named =
      m[1] === undefined ? undefined : { at, value: FUNCTION_VALUE.test(masked.slice(Math.max(0, at - 40), at)) };
    shapes.push({ name, member, open, end, params, binds: bindsOf(spans), named });
  }
  // Every other arrow function: a callback's parameters hide outer names too.
  const known = new Set(shapes.map((fn) => fn.open));
  for (const m of masked.matchAll(/\(|(?<![\w$.])([A-Za-z_$][\w$]*)\s*=>\s*/g)) {
    const open = m.index ?? 0;
    if (m[1] !== undefined) {
      const params = [{ name: m[1] }];
      shapes.push({ open, end: bodyEnd(open + m[0].length), params, binds: [m[1]] });
      continue;
    }
    const before = masked.slice(Math.max(0, open - 40), open).trimEnd();
    if (known.has(open) || (/[\w$)\]?]$/.test(before) && !/\b(?:async|return|yield|default)$/.test(before))) continue;
    const close = closeAt(code, open, literals);
    if (!/^\s*(?:=>|:)/.test(masked.slice(close, close + 200))) continue;
    const body = bodyStart(code, masked, close, literals);
    if (body?.arrow !== true) continue;
    const spans = itemSpans(code, open + 1, close - 1, literals);
    const params = spans.map(({ start, end }) => ({
      name: /^[A-Za-z_$][\w$]*/.exec(masked.slice(start, end))?.[0] ?? "",
    }));
    shapes.push({ open, end: bodyEnd(body.at), params, binds: bindsOf(spans) });
  }
  return shapes;
}

/** The limit parameters a module's functions take, as `<name>#<index>`, by
 *  path: a test that imports one of them passes it a limit. */
const moduleLimitParams = new Map<string, Set<string>>();
function limitParamsOf(path: string): Set<string> {
  let found = moduleLimitParams.get(path);
  if (found === undefined) {
    moduleLimitParams.set(path, new Set()); // an import cycle reads as none
    const text = readText(path);
    found = text === null ? new Set() : scanLimits(path, text).limitParams;
    moduleLimitParams.set(path, found);
  }
  return found;
}

/** A module only tests use: a test file or fixture, or a `packages/test-*` helper. */
function isTestSide(path: string): boolean {
  return isTestFile(path) || /(?:^|\/)fixtures\//.test(path) || /(?:^|\/)packages\/test-[^/]+\//.test(path);
}

/** A relative import `import { a, b as c } from "./m.ts"`: each name as the
 *  importing file calls it, with the module's own name for it and its path. */
function relativeImports(
  p: string,
  code: string,
  literals: Map<number, TsLiteral>,
): { local: string; remote: string; path: string }[] {
  const out: { local: string; remote: string; path: string }[] = [];
  for (const m of code.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*(?=["'])/g)) {
    const lit = literals.get((m.index ?? 0) + m[0].length);
    if (lit === undefined || !/^\.\.?\//.test(lit.value) || !/\.(?:ts|mts|tsx)$/.test(lit.value)) continue;
    const path = normalize(join(dirname(p), lit.value));
    for (const part of (m[1] ?? "").split(",")) {
      const names = /^\s*(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(part);
      if (names === null) continue;
      out.push({ remote: names[1] ?? "", local: names[2] ?? names[1] ?? "", path });
    }
  }
  return out;
}

function partE(p: string): void {
  const text = readText(p);
  if (text === null) return;
  const { flagged, lineOf } = scanLimits(p, text, true);
  for (const [at, literal] of [...flagged].sort((a, b) => a[0] - b[0])) {
    violation(`${p}:${lineOf(at)}`, "e", `fixed time limit ${literal} — ${LIMIT_FIX}`);
  }
}

/** Every fixed limit in <text> (offset → its number), and the limit
 *  parameters its functions take. With <follow>, a number passed where a
 *  relatively imported helper takes its limit counts too. */
function scanLimits(
  p: string,
  text: string,
  follow = false,
): { flagged: Map<number, string>; lineOf: (off: number) => number; limitParams: Set<string> } {
  const { code, literals } = tsLex(text);
  // Comments are already blanked; blank the inside of every string too, so a
  // fixture string that holds `timeout: 30_000` is not this file's limit.
  const chars = code.split("");
  for (const lit of literals.values()) {
    for (let k = lit.start + 1; k < lit.end - 1; k++) if (chars[k] !== "\n") chars[k] = " ";
  }
  const masked = chars.join("");
  // The comments alone, so a why-comment counts only where it is one: a
  // string that reads `// not a hang limit: …` excuses nothing.
  const comments = text
    .split("")
    .map((c, k) => (c === "\n" || code.charAt(k) !== c ? c : " "))
    .join("")
    .split("\n");
  const starts = [0];
  for (let k = text.indexOf("\n"); k !== -1; k = text.indexOf("\n", k + 1)) starts.push(k + 1);
  const lineOf = (off: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] ?? 0) <= off) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const shapes = functionShapes(code, masked, literals);
  // Every scope that binds each name — a declaration's block, a function's
  // parameters — and each plain declaration's value.
  const scopes = new Map<string, { from: number; to: number }[]>();
  const values = new Map<string, { at: number; from: number }[]>();
  const add = <T>(map: Map<string, T[]>, name: string, item: T): void => {
    const list = map.get(name);
    if (list === undefined) map.set(name, [item]);
    else list.push(item);
  };
  for (const d of masked.matchAll(/(?<![\w$.])(?:const|let|var|class)\b\s*/g)) {
    const at = (d.index ?? 0) + d[0].length;
    const names = boundNames(code, masked, at, literals);
    if (names.length === 0) continue;
    // A var belongs to the whole function around it, not to its block.
    const fn = d[0].startsWith("var")
      ? shapes.filter((f) => f.open < at && at < f.end).sort((a, b) => b.open - a.open)[0]
      : undefined;
    const scope = !d[0].startsWith("var")
      ? declarationScope(code, masked, d.index ?? 0, literals)
      : fn === undefined
        ? { from: -1, to: masked.length }
        : { from: fn.open, to: fn.end };
    for (const name of names) add(scopes, name, scope);
    const value = /^([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=(?![=>])/.exec(masked.slice(at, at + 1000));
    if (value !== null) add(values, value[1] ?? "", { at: at + value[0].length, from: scope.from });
  }
  for (const c of masked.matchAll(/(?<![\w$.])catch\s*\(\s*/g)) {
    const at = (c.index ?? 0) + c[0].length;
    const scope = declarationScope(code, masked, at, literals);
    for (const name of boundNames(code, masked, at, literals)) add(scopes, name, scope);
  }
  for (const fn of shapes) {
    for (const name of fn.binds) add(scopes, name, { from: fn.open, to: fn.end });
    if (fn.name === undefined || fn.named === undefined) continue;
    // A function that is a value is named only inside itself.
    const scope = fn.named.value
      ? { from: fn.open - 1, to: fn.end }
      : declarationScope(code, masked, fn.named.at, literals);
    add(scopes, fn.name, scope);
  }
  /** Where the scope <name> is read from at <at> opens: the nearest one around
   *  it that binds the name; undefined when none does. */
  const readFrom = (name: string, at: number): number | undefined => {
    let nearest: number | undefined;
    for (const { from, to } of scopes.get(name) ?? [])
      if (from < at && at < to && (nearest === undefined || from > nearest)) nearest = from;
    return nearest;
  };
  const flagged = new Map<number, string>();
  const flag = (at: number, literal: string): void => {
    // A zero limit looks once and waits for nothing.
    if (Number(literal.replace(/_/g, "")) === 0) return;
    const line = lineOf(at);
    if (NOT_A_HANG_LIMIT.test(comments[line - 1] ?? "")) return;
    // On the line above it counts only alone: after code it speaks of that code.
    const above = code.slice(starts[line - 2] ?? 0, starts[line - 1]);
    if (NOT_A_HANG_LIMIT.test(comments[line - 2] ?? "") && above.trim() === "") return;
    flagged.set(at, literal);
  };
  // A helper's parameter that carries a limit, as `<name>#<index>`: a number
  // its callers pass there is a limit too.
  const limitParams = new Set<string>();
  const seenParams = new Set<string>();
  const seenValues = new Set<string>();
  /** <from>: where the scope that holds the helper opens (its object's, for a member). */
  interface Helper {
    name: string;
    index: number;
    from: number | undefined;
    member?: FunctionShape["member"];
  }
  const pending: Helper[] = [];
  /** The limit expression starting at <at>, each operand read on its own: a
   *  number is flagged; a name is read at the declaration its scope sees, and a
   *  parameter at its default and at each number its callers pass.
   *  With <waitsOnly> (a `Date.now() +` sum, which is as often a date the code
   *  under test reads) a parameter counts only in a helper that waits. With
   *  <declared> (a declaration's value or a default) only a number the operand
   *  starts with counts. */
  const limitAt = (at: number, waitsOnly = false, declared = false): void => {
    let s = at;
    while (s < masked.length && /\s/.test(masked.charAt(s))) s += 1;
    const expr = expressionAt(code, masked, s, literals);
    // The sum with `Date.now()` ends where a looser operator starts.
    const looser =
      waitsOnly && !declared
        ? operatorsIn(code, masked, s, s + expr.length, literals).find((o) => o.op !== "+")
        : undefined;
    const read = readLimit({ code, masked, literals, expr, base: s }, s, looser?.at ?? s + expr.length);
    for (const num of read.numbers) if (num.leads || !declared) flag(num.at, num.text);
    for (const { at: used, name } of read.names) nameAt(used, name, waitsOnly);
  };
  /** The limit <name>, read at <at>. */
  const nameAt = (at: number, name: string, waitsOnly: boolean): void => {
    const from = readFrom(name, at);
    const owner = shapes.find((fn) => fn.open === from && fn.params.some((q) => q.name === name));
    if (owner === undefined) {
      for (const value of values.get(name) ?? []) {
        const key = `${value.at}#${waitsOnly}`;
        if (value.from !== from || seenValues.has(key)) continue;
        seenValues.add(key);
        limitAt(value.at, waitsOnly, true);
      }
      return;
    }
    if (waitsOnly) {
      const body = masked.slice(owner.open, owner.end);
      if (!/\bawait\b/.test(body) || !DELAY_CALL.test(body)) return;
    }
    const index = owner.params.findIndex((q) => q.name === name);
    if (seenParams.has(`${owner.open}#${index}`)) return;
    seenParams.add(`${owner.open}#${index}`);
    const defaultAt = owner.params[index]?.defaultAt;
    if (defaultAt !== undefined) limitAt(defaultAt, false, true);
    if (owner.name === undefined) return;
    const held = owner.member === undefined ? owner.name : owner.member.owner;
    const scope = held === undefined ? undefined : readFrom(held, owner.member?.from ?? owner.open);
    // Only a file's own top-level function can be imported.
    if (owner.member === undefined && scope === -1) limitParams.add(`${owner.name}#${index}`);
    pending.push({ name: owner.name, index, from: scope, member: owner.member });
  };
  /** Is <name>, read at <at>, the reject a `new Promise` executor binds? */
  const isReject = (name: string, at: number): boolean => {
    const from = readFrom(name, at);
    const fn = shapes.find((q) => q.open === from);
    return fn?.params[1]?.name === name && EXECUTOR_OF.test(masked.slice(Math.max(0, fn.open - 200), fn.open));
  };
  for (const m of masked.matchAll(/(?<![\w$])timeout\s*:/g)) limitAt((m.index ?? 0) + m[0].length);
  // A parameter or variable named `timeout` given a number: `timeout = 60_000`.
  for (const m of masked.matchAll(/(?<![\w$.])timeout\s*(?::\s*number\s*)?=(?![=>])/g))
    limitAt((m.index ?? 0) + m[0].length);
  for (const m of masked.matchAll(/\bDate\.now\(\)\s*\+/g)) limitAt((m.index ?? 0) + m[0].length, true);
  const races = [...masked.matchAll(/\bPromise\.race\s*\(/g)].map((m) => {
    const open = (m.index ?? 0) + m[0].length - 1;
    return { from: open, to: closeAt(code, open, literals) };
  });
  // A timer's promise raced by its name, later in the block that declares it,
  // is raced too: a same-named variable in another test's block is not it.
  const racedIn = (name: string, at: number): boolean => {
    const open = enclosingBlock(masked, at);
    const close = open === -1 ? masked.length : closeAt(code, open, literals);
    const named = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`);
    const declares = new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g");
    const blocks = new Set([...masked.matchAll(declares)].map((d) => enclosingBlock(masked, d.index ?? 0)));
    // The race reads the declaration of its nearest block that declares the name.
    const resolves = (from: number): number => {
      for (let b = enclosingBlock(masked, from); ; b = enclosingBlock(masked, b)) {
        if (blocks.has(b) || b === -1) return b;
      }
    };
    return races.some((r) => r.to <= close && named.test(masked.slice(r.from, r.to)) && resolves(r.from) === open);
  };
  for (const m of masked.matchAll(/(?<![\w$.])setTimeout\s*\(/g)) {
    const start = m.index ?? 0;
    const open = start + m[0].length - 1;
    const [fn, delay] = itemSpans(code, open + 1, closeAt(code, open, literals) - 1, literals);
    if (fn === undefined || delay === undefined) continue;
    const act = masked.slice(fn.start, fn.end);
    let around = -1;
    let promiseName: string | undefined;
    let promiseAt = 0;
    for (const pm of masked
      .slice(0, start)
      .matchAll(/\bnew\s+Promise\s*(?:<[^>()]*>)?\s*\(\s*(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>/g)) {
      const at = (pm.index ?? 0) + pm[0].indexOf("(");
      if (closeAt(code, at, literals) > start && at > around) {
        around = at;
        promiseName = assignedName(masked, pm.index ?? 0);
        promiseAt = pm.index ?? 0;
      }
    }
    // The promise's reject, whatever it is named, called by the callback or handed over as it.
    const rejects = [...act.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].some((q) => isReject(q[0], fn.start + q.index));
    // A timer raced against the work is a deadline, whatever it settles with.
    const raced =
      races.some((r) => r.from < start && start < r.to) ||
      (promiseName !== undefined && racedIn(promiseName, promiseAt));
    if (!GUARD_ACTS.test(act) && !rejects && !raced) continue;
    limitAt(delay.start);
  }
  for (const m of masked.matchAll(COUNTED_LOOP)) {
    const head = m.index ?? 0;
    const after = head + m[0].length;
    const lead = masked.slice(after).search(/\S/);
    const first = lead === -1 ? after : after + lead;
    // The loop's body: its block, or the one statement on the line.
    const body =
      masked.charAt(first) === "{"
        ? masked.slice(first, closeAt(code, first, literals))
        : masked.slice(first, masked.indexOf("\n", first) === -1 ? masked.length : masked.indexOf("\n", first));
    if (!/\bawait\b/.test(body) || !DELAY_CALL.test(body)) continue;
    const bound = numberToken(m[2] ?? "");
    if (bound === null) continue;
    flag(head + m[0].indexOf(bound, m[0].indexOf(";")), bound);
  }
  if (follow) {
    for (const imp of relativeImports(p, code, literals)) {
      // Only a test-side helper: a limit the code under test takes is its own setting.
      if (!isTestSide(imp.path)) continue;
      for (const key of limitParamsOf(imp.path)) {
        const [name, index] = key.split("#");
        if (name === imp.remote) pending.push({ name: imp.local, index: Number(index), from: undefined });
      }
    }
  }
  // A number a caller passes where a helper takes its limit.
  for (let next = pending.shift(); next !== undefined; next = pending.shift()) {
    // A plain helper is called bare; a method or property helper on its own
    // object (`h.until(…)`, or `this.until(…)`), never another object's method.
    const esc = (s: string): string => s.replace(/\$/g, "\\$");
    const receiver =
      next.member === undefined
        ? "(?<![\\w$.])"
        : `(?<![\\w$.])(?:${next.member.owner === undefined ? "" : `${esc(next.member.owner)}|`}this)\\s*\\.\\s*`;
    const call = new RegExp(`${receiver}${esc(next.name)}\\s*\\(`, "g");
    for (const c of masked.matchAll(call)) {
      const open = (c.index ?? 0) + c[0].length - 1;
      if (shapes.some((fn) => fn.open === open)) continue;
      if (/^this\s*\./.test(c[0])) {
        if (next.member !== undefined && !(next.member.from < open && open < next.member.to)) continue;
      } else if (readFrom(next.member === undefined ? next.name : (next.member.owner ?? ""), open) !== next.from)
        continue;
      const arg = itemSpans(code, open + 1, closeAt(code, open, literals) - 1, literals)[next.index];
      if (arg !== undefined) limitAt(arg.start);
    }
  }
  return { flagged, lineOf, limitParams };
}

// ── Modes ────────────────────────────────────────────────────────────────

function git(args: string[], quietErr: boolean): { ok: boolean; out: string } {
  const res = spawnSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", quietErr ? "ignore" : "inherit"],
    maxBuffer: 256 * 1024 * 1024,
  });
  return { ok: res.status === 0, out: res.stdout ?? "" };
}

function toplevel(quietErr: boolean): string | undefined {
  const r = git(["rev-parse", "--show-toplevel"], quietErr);
  return r.ok ? r.out.replace(/\n$/, "") : undefined;
}

function chdirOrExit(dir: string): void {
  try {
    process.chdir(dir);
  } catch {
    throw new Exit(2);
  }
}

function run(argv: string[], targets: string[]): number {
  const seen = new Set<string>();
  const tests: string[] = [];
  const addTest = (p: string): void => {
    if (inRoots(p) && isTestFile(p) && isFile(p) && !tests.includes(p)) tests.push(p);
  };
  const addTarget = (p: string): void => {
    if (seen.has(p)) return;
    seen.add(p);
    targets.push(p);
  };

  let mode: "changed" | "all" | "paths" = "changed";
  let since = "";
  const first = argv[0] ?? "";
  if (first === "--all") {
    if (argv.length !== 1) die("check-scripts: --all takes no paths");
    mode = "all";
  } else if (first === "--since") {
    if (!argv[1]) die("check-scripts: --since needs a ref");
    since = argv[1];
    if (argv.length !== 2) die("check-scripts: --since takes no paths");
  } else if (first.startsWith("-")) {
    die(`check-scripts: unknown option ${first}`);
  } else if (first !== "") {
    mode = "paths";
  }

  if (mode === "paths") {
    const repoRoot = toplevel(true) ?? scriptRoot();
    chdirOrExit(repoRoot);
    for (let arg of argv) {
      if (arg.startsWith(`${repoRoot}/`)) arg = arg.slice(repoRoot.length + 1);
      if (arg.startsWith("./")) arg = arg.slice(2);
      if (isDir(arg)) {
        for (const p of universe()) if (p.startsWith(`${arg}/`) || p === arg) addTarget(p);
        const under = arg === "." ? "" : `${arg.replace(/\/+$/, "")}/`;
        for (const p of worktreeFiles()) if (p.startsWith(under)) addTest(p);
      } else if (isFile(arg)) {
        if (isScript(arg)) addTarget(arg);
        addTest(arg);
      } else {
        die(`check-scripts: no such file or directory: ${arg}`);
      }
    }
    for (const p of targets) if (partA(p)) partB(p);
    for (const p of targets) partD(p);
  } else if (mode === "all") {
    chdirOrExit(toplevel(true) ?? scriptRoot());
    for (const p of universe()) addTarget(p);
    for (const p of targets) if (partA(p)) partB(p);
    for (const p of targets) partD(p);
    for (const p of worktreeFiles()) addTest(p);
  } else {
    const repoRoot = toplevel(false);
    if (repoRoot === undefined) die("check-scripts: not inside a git work tree");
    chdirOrExit(repoRoot);
    let base = "HEAD";
    if (since !== "") {
      const mb = git(["merge-base", "HEAD", since], false);
      if (!mb.ok) die(`check-scripts: cannot find where HEAD left ${since}`);
      base = mb.out.replace(/\n$/, "");
    }
    // Tracked changes against the base plus untracked files, one per file.
    // `--no-renames` lists a move as its two halves; the half no longer on disk
    // is skipped as a subject, but as a TEST it still selects what it paired —
    // and a test under `tests/` is read BEFORE the excluded-segment rule, which
    // is about scripts, or deleting a script's only test there would pass.
    // Either listing failing is a caller error, never an empty change set.
    const diff = git(["diff", "-z", "--name-only", "--no-renames", base], false);
    if (!diff.ok) die(`check-scripts: git diff against ${base} failed`);
    const others = git(["ls-files", "-z", "--others", "--exclude-standard"], false);
    if (!others.ok) die("check-scripts: git ls-files failed");
    for (const path of `${diff.out}${others.out}`.split("\0")) {
      if (path !== "") addTest(path);
      if (path === "" || !inRoots(path)) continue;
      if (basename(path).includes(".test.")) {
        for (const p of subjectsOfTest(path)) addTarget(p);
      } else {
        if (excludedSegment(path)) continue;
        if (!isFile(path)) continue;
        if (isScript(path)) addTarget(path);
      }
    }
    for (const p of targets) partA(p);
    for (const p of targets) partD(p);
    // Part (b) over the whole universe: library status depends on files that
    // did not change, so the changed set cannot scope it.
    for (const p of universe()) partB(p);
  }

  // Part (e) in every mode, over the test files the mode selects.
  if (hasSharedLimit()) for (const p of tests.sort(byteCompare)) partE(p);

  // Part (c) in every mode: a file's tier can move when another file changes.
  partC();

  if (violations > 0) {
    process.stdout.write(`FAIL — ${targets.length} script(s) checked, ${violations} violation(s)\n`);
    return 1;
  }
  process.stdout.write(`OK — ${targets.length} script(s) checked\n`);
  return 0;
}

function main(): void {
  const targets: string[] = [];
  let code = 0;
  try {
    code = run(process.argv.slice(2), targets);
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    code = e.code;
  }
  process.exitCode = code;
}

if (
  process.argv[1] !== undefined &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main();
}

#!/usr/bin/env -S node --experimental-strip-types
// qa-targets.ts — which web apps does this change put pixels in front of?
//
// `/implement` has to decide whether a UI was touched BEFORE it can require a
// full `/qa` pass, and "is this a UI change?" was a judgment the model made from
// the file paths. This makes it a lookup: walk up from each changed file to the
// nearest directory that owns a package.json, ask detect-app.ts what that
// directory IS, and keep the ones it calls web. Nothing here guesses, and
// nothing here reads a hand-maintained list of app names.
//
// Usage:
//   qa-targets.ts --repo <worktree> [--base <sha>] [--files-file PATH|-] [FILE...]
//
// Flags:
//   --repo <dir>       the worktree the changed files are relative to (required)
//   --base <sha>       the session's base commit. Without it the changed set is
//                      `git diff --name-only HEAD` plus untracked, which misses
//                      everything the session already COMMITTED — and
//                      /implement-audit reviews BASE_SHA..HEAD plus uncommitted,
//                      so a committed UI change is in the review and invisible
//                      here. That answered "skipped-not-web" for a change that
//                      was all pixels.
//   --files-file PATH  newline-separated repo-relative paths; `-` reads stdin.
//                      A relative PATH is read from inside --repo.
//
// Output (stdout): zero or more ABSOLUTE directory paths, one per line, sorted
// in byte order (LC_ALL=C) and deduped. Absolute because /qa takes a target
// directory, not a repo-relative path.
//
// Exit:
//   0  the list is complete (zero paths is a complete list)
//   2  caller error, OR the detector crashed / is missing
//
// A DETECTOR CRASH IS A HALT, NOT "NOT WEB". detect-app.ts exits 3 for a target
// it cannot classify, and that 3 legitimately means "not a web app". Any OTHER
// non-zero is the detector failing, and reading a failure as "no UI here" is how
// a UI ships with no QA and a green run — the one outcome this script exists to
// make impossible. So 3 is data and everything else is exit 2.
//
// WEB, is whatever detect-app.ts's TYPE says:
// astro-cf, astro, next, vite, static, node-server, and email (an app that sends
// a designed email, whose QA is a delivered copy). cli / render / unknown are
// not targets — there are no pixels in a CLI's stdout, and a render target's
// PNGs are already its own deliverable.
//
// SHARED PACKAGES FAN OUT. A file in `packages/ui/` is not itself a web app, so
// the walk-up finds nothing and the naive answer is "no UI changed" — while two
// apps that import it just changed what they render. So for any changed file
// that resolved to no web target of its own, this finds the files that IMPORT
// it and walks up from THOSE. That is the same import matching
// blast-radius.ts documents, and it is why one edit to a shared component still
// sends both consumers through /qa.
//
// QA_DETECT_APP overrides the detector (the tests' seam): a `.ts` path runs
// under this Node, anything else is executed directly.
//
// peers:
//   .agents/skills/qa/scripts/detect-app.ts
//   .agents/skills/qa/scripts/import-map.ts
//   .agents/skills/qa/scripts/tests/qa-targets.test.ts
//   .agents/skills/implement/scripts/validate.ts
//   .agents/skills/review/blast-radius.ts
//
// Boundary inputs:
//   - 0 changed files:            no output, exit 0
//   - 1 file, not in any app:     no output, exit 0
//   - N files in one app:         that app once
//   - nested apps/<domain>/<app>: the APP dir, not the domain dir
//   - the worktree root is web:   the root is a target
//   - shared package, 2 consumers: both consumers
//   - deleted file:               kept; its app is still a target if it survives
//   - a test file:                none, unless a page imports it, directly or
//     through others; then its importers' apps
//   - an app's root AGENTS/CLAUDE/DESIGN/README.md, or a Markdown record in
//     its decisions/ folder, alone: no target, unless
//     a page imports it; then its importers' apps
//   - a document outside any web app (packages/docs/README.md): its
//     importers' apps, like a shared module; none when nothing imports it
//   - detect-app.ts missing:      exit 2
//   - detect-app.ts exit 2 / >3:  exit 2

import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, matchesGlob, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dropCodeExt, dropQuery, importEdges } from "./import-map.ts";
import { qaServedByPath } from "./lib.ts";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";

async function main(): Promise<void> {
  const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
  const DETECT = process.env.QA_DETECT_APP || join(SCRIPT_DIR, "detect-app.ts");

  const err = (line: string): void => {
    process.stderr.write(`${line}\n`);
  };
  function halt(...lines: string[]): never {
    for (const line of lines) err(line);
    exit(2);
  }

  const isFile = (p: string): boolean => existsSync(p) && statSync(p).isFile();
  const isDir = (p: string): boolean => existsSync(p) && statSync(p).isDirectory();

  /** Byte order — `sort` under LC_ALL=C. */
  const sortC = (list: Iterable<string>): string[] =>
    [...list].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));

  let REPO = "";
  let BASE = "";
  let FILES_FILE = "";
  const ARG_FILES: string[] = [];

  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = (what: string): string => {
      if (i + 1 >= argv.length) halt(`qa-targets: ${a} needs ${what}`);
      return argv[++i];
    };
    if (a === "--repo") REPO = value("a directory");
    else if (a === "--base") BASE = value("a revision");
    else if (a === "--files-file") FILES_FILE = value("a path");
    else if (a === "-h" || a === "--help") {
      // The header comment above, from its Usage line to the exit codes.
      const header = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");
      const from = header.findIndex((l) => l === "// Usage:");
      const to = header.findIndex((l) => l.startsWith("//   2  caller error"));
      process.stderr.write(`${header.slice(from, to + 1).join("\n")}\n`);
      exit(0);
    } else if (a.startsWith("--")) halt(`qa-targets: unknown flag: ${a}`);
    else ARG_FILES.push(a);
  }

  if (!REPO || !isDir(REPO)) halt(`qa-targets: --repo must name a directory (got '${REPO}')`);
  REPO = resolve(REPO);

  if (!isFile(DETECT)) {
    halt(
      `qa-targets: no detector at ${DETECT} — cannot tell a web app from a CLI.`,
      "This is a HALT, not 'no UI changed': a missing detector must never read",
      "as a clean skip of /qa.",
    );
  }

  // Every relative path below — git's reads, a relative --files-file — is the
  // worktree's.
  process.chdir(REPO);

  // ── The changed-file list ─────────────────────────────────────────────

  const git = (...args: string[]): SpawnSyncReturns<string> =>
    spawnSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const indent = (text: string): string[] =>
    text
      .replace(/\n$/, "")
      .split("\n")
      .filter((_, i, all) => all.length > 1 || all[0] !== "")
      .map((l) => `  ${l}`);

  // gitRead <what> <args...> — run a git read, and HALT (exit 2) when it fails. A
  // git read that fails prints nothing, and an empty changed set or an empty
  // importer list reads exactly like "no web app changed" — the one answer this
  // script must never give by accident. So a failure is never swallowed.
  function gitRead(what: string, ...args: string[]): string {
    const run = git(...args);
    if (run.status !== 0) {
      halt(
        `qa-targets: ${what} failed — refusing to report 'no UI changed' on a git error:`,
        ...indent(run.stderr ?? ""),
      );
    }
    return run.stdout;
  }

  // Two input formats, kept apart until they are paths. Every git read runs with
  // -z and is split on NUL: without it git C-quotes `café.astro` as
  // `"caf\303\251.astro"`, the walk-up starts from a directory named `"apps`, and
  // a UI change whose only file had an accent skipped /qa. A --files-file and the
  // argv list are a person's or a caller's, one path per line, and stay so.
  let raw = "";
  let gitOut = "";
  if (FILES_FILE) {
    if (FILES_FILE === "-") raw = readFileSync(0, "utf8");
    else if (isFile(FILES_FILE)) raw = readFileSync(FILES_FILE, "utf8");
    else halt(`qa-targets: --files-file not found: ${FILES_FILE}`);
  } else if (ARG_FILES.length === 0) {
    // Exactly the population code-review.ts reviews: the committed range when a
    // base is given, the working-tree edits, and the untracked files git diff
    // cannot see.
    if (BASE) {
      // --no-renames: a page renamed to a test file is the page's removal, and
      // git's rename detection would name only the test file it became.
      const diff = git("diff", "-z", "--name-only", "--no-renames", BASE);
      if (diff.status !== 0) {
        halt(
          `qa-targets: --base '${BASE}' does not resolve in this worktree.`,
          "Refusing to enumerate from a partial changed set — a UI change that",
          "is already committed would silently read as 'no UI changed'.",
        );
      }
      gitOut += diff.stdout;
    } else {
      // `rev-parse --verify -q HEAD` exits 1 for "no commit yet" and 128 for a
      // git error. Only the first is an unborn repo; reading the second as one
      // would scan the staged set alone and miss an unstaged UI edit.
      const head = git("rev-parse", "--verify", "-q", "HEAD");
      if (head.status === 0) {
        gitOut += gitRead("git diff --name-only HEAD", "diff", "-z", "--name-only", "--no-renames", "HEAD");
      } else if (head.status === 1) {
        // Unborn: prove the repository itself reads, then take the staged set
        // (against the empty tree) and the unstaged edits on top of it; the
        // untracked files follow below.
        gitRead("git rev-parse --git-dir", "rev-parse", "--git-dir");
        gitOut += gitRead("git diff --cached --name-only", "diff", "-z", "--cached", "--name-only", "--no-renames");
        gitOut += gitRead("git diff --name-only", "diff", "-z", "--name-only", "--no-renames");
      } else {
        halt(
          `qa-targets: git rev-parse --verify HEAD failed (exit ${head.status ?? "?"}) — refusing to report 'no UI changed' on a git error:`,
          ...indent(head.stderr ?? ""),
        );
      }
    }
    gitOut += gitRead("git ls-files --others", "ls-files", "-z", "--others", "--exclude-standard");
  }
  if (ARG_FILES.length > 0) raw += `${ARG_FILES.join("\n")}\n`;

  // A DELETED path is kept. Removing a page, a component or a stylesheet changes
  // what the app renders as surely as editing one does, and the walk-up only needs
  // the file's DIRECTORY chain — which normally survives the deletion. Dropping
  // them meant a deletion-only UI change enumerated zero targets and skipped /qa
  // entirely. `webTargetFor` walks up from the path either way and simply finds
  // nothing when the whole tree is gone.
  const CHANGED = sortC(
    new Set([...raw.split("\n").filter((l) => !/^\s*$/.test(l)), ...gitOut.split("\0").filter((p) => p !== "")]),
  );
  if (CHANGED.length === 0) exit(0);

  // ── Classification ────────────────────────────────────────────────────

  const WEB_TYPES = new Set(["astro-cf", "astro", "next", "vite", "static", "node-server", "email"]);
  const TYPE_CACHE = new Map<string, boolean>();
  const TYPE_NAME = new Map<string, string>();

  // isWeb <abs-dir> — true or false. Exits the SCRIPT with 2 on a detector
  // failure, which is the point: there is no third answer a caller could safely
  // ignore.
  function isWeb(dir: string): boolean {
    const cached = TYPE_CACHE.get(dir);
    if (cached !== undefined) return cached;
    const run = DETECT.endsWith(".ts")
      ? spawnSync(process.execPath, ["--experimental-strip-types", DETECT, dir], { encoding: "utf8" })
      : spawnSync(DETECT, [dir], { encoding: "utf8" });
    const rc = run.status ?? "?";
    if (rc === 3) {
      TYPE_CACHE.set(dir, false);
      return false;
    }
    if (rc !== 0) {
      halt(
        `qa-targets: the detector failed on ${dir} (exit ${rc}).`,
        "Refusing to report 'no UI changed' on a detector failure — re-run",
        "detect-app.ts on that directory and fix it before /implement closes.",
      );
    }
    const type = /^TYPE=(.*)$/m.exec(run.stdout)?.[1] ?? "";
    const web = WEB_TYPES.has(type);
    TYPE_CACHE.set(dir, web);
    TYPE_NAME.set(dir, type);
    return web;
  }

  // parentDir PATH — everything before the last `/`, or "." when there is none.
  const parentDir = (p: string): string => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");

  // webTargetFor <repo-rel-file> — the nearest ancestor directory that owns a
  // package.json AND is web; an absolute path, or "" for none.
  //
  // Walking to the nearest package.json (rather than to apps/<first-segment>) is
  // what makes apps/<domain>/<app>/ resolve to the APP: the domain folder holds
  // shared config at most, and no manifest of its own.
  //
  // Answered once per DIRECTORY (TARGET_CACHE): the fan-out asks this for every
  // importer it reaches, hundreds of them for a shared module.
  const TARGET_CACHE = new Map<string, string>();
  function webTargetFor(file: string): string {
    const start = parentDir(file);
    const cached = TARGET_CACHE.get(start);
    if (cached !== undefined) return cached;
    let target = "";
    for (let dir = start; ; dir = parentDir(dir)) {
      if (dir === ".") {
        if (isFile(`${REPO}/package.json`) && isWeb(REPO)) target = REPO;
        break;
      }
      if (isFile(`${REPO}/${dir}/package.json`) && isWeb(`${REPO}/${dir}`)) {
        target = `${REPO}/${dir}`;
        break;
      }
    }
    TARGET_CACHE.set(start, target);
    return target;
  }

  // An app's own instruction docs — AGENTS.md, CLAUDE.md, DESIGN.md, README.md
  // sitting beside its package.json — are read by agents and people and never
  // served as a page, so a change to one alone puts no pixels in front of anyone.
  // Counting each one made its app a target: a change that added an AGENTS.md to
  // three sites and a section to another's DESIGN.md was asked for four full /qa
  // passes over pages nothing changed.
  // A markdown PAGE lives under src/ and is not in this set. A doc a page
  // IMPORTS is rendered content too (an Astro page rendering its README.md): it
  // is walked to its importers' apps below, like a shared module, and only a doc
  // nothing imports is left out.
  const APP_DOCS = new Set(["AGENTS.md", "CLAUDE.md", "DESIGN.md", "README.md"]);
  const isAppDoc = (file: string, target: string): boolean =>
    APP_DOCS.has(file.slice(file.lastIndexOf("/") + 1)) && resolve(REPO, parentDir(file)) === target;

  // A Markdown record in the app's own `decisions/` folder is the same kind of
  // document: read by agents and people, served by no page unless one imports or
  // loads it. It is left out only when that is plain: no quoted path in the app's
  // code has a `decisions` folder in it, and no quoted wildcard reaches the
  // record. Anything else keeps the app, even where the code loads some other
  // record or only links to a page of that name, because an extra /qa costs time
  // and a missed one ships unreviewed.
  const isDecisionRecord = (file: string, target: string): boolean =>
    file.endsWith(".md") && resolve(REPO, parentDir(file)) === join(target, "decisions") && !mayLoad(file, target);

  function mayLoad(file: string, target: string): boolean {
    const record = relative(target, resolve(REPO, file));
    const ls = git("-C", target, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
    if (ls.status !== 0) halt(`qa-targets: git could not list ${target}: ${ls.stderr.trim()}`);
    return ls.stdout
      .split("\0")
      .filter((f) => /\.(?:[cm]?[jt]sx?|astro|mdx|vue|svelte)$/.test(f) && isFile(join(target, f)))
      .filter((f) => !onlyTested(relative(REPO, join(target, f))))
      .some((f) => {
        // Whole-line comments load nothing; an import of one whole relative path,
        // on one line, is the import map's, asked below for this very record. The
        // map reads no alias and no path joined from parts, so those stay. Read as
        // written, and again with each `${…}` standing for some name, so neither a
        // path built around one nor a path inside one is missed.
        const text = readFileSync(join(target, f), "utf8")
          .replace(/^\s*(?:\/\/|\*\s).*$/gm, "")
          .replace(/\b(?:from|import)[ \t]*(["'])\.\.?\/[^"'\n]*\1/g, "")
          .replace(/\bimport[ \t]*\([ \t]*(["'])\.\.?\/[^"'\n]*\1(?=\s*[,)])/g, "");
        return reaches(text, f, record) || reaches(text.replace(/\$\{[^}]*\}/g, "x"), f, record);
      });
  }

  /** Whether a quoted path in <text>, the code of <f>, names the decisions folder or reaches <record> by wildcard. */
  function reaches(text: string, f: string, record: string): boolean {
    return [...text.matchAll(/(["'`])([^"'`\s]+)\1/g)].some((m) => {
      const path = m[2] as string;
      if (path.split("/").includes("decisions")) return true;
      // `*/*` is an HTTP Accept header's "any type", not a path.
      if (!path.includes("*") || path === "*/*") return false;
      // From the app's root when written `/`. import.meta.glob reads from its
      // own file; any other call from the `base` beside its pattern, or the
      // app's root, or, through a URL, its own file.
      if (path.startsWith("/")) return matchesGlob(record, path.slice(1));
      const open = text.lastIndexOf("(", m.index);
      const close = text.indexOf(")", m.index);
      const call = text.slice(open + 1, close < 0 ? undefined : close);
      const base = /\bbase\s*:\s*["'`]([^"'`\s]+)/.exec(call)?.[1] ?? ".";
      const viteGlob = /\bimport\.meta\.glob\s*(?:<[^()]*>)?\s*$/.test(text.slice(0, Math.max(open, 0)));
      return (viteGlob ? [parentDir(f)] : [base, parentDir(f)]).some((root) => matchesGlob(record, join(root, path)));
    });
  }

  // ── Shared-package fan-out ────────────────────────────────────────────
  //
  // Only for files that reached no web target of their own — every one of them,
  // whatever its extension. A page imports documents as surely as code (an
  // Astro page rendering packages/docs/README.md, a ?raw text file), and a walk
  // admitting only code extensions sent no app to /qa for a change to that
  // README (Contextium v9.2.0 review). A changed file nothing imports has no
  // importers and produces nothing, which is correct.

  // The reverse-import map, built ONCE per run by import-map.ts, which carries
  // the resolution rules. An importer lookup that ran a repo-wide `git grep` per
  // file the walk reached, plus a `realpath` per import, took about 15 minutes on
  // a diff touching one widely imported library file.
  // Built only when a changed file needs the fan-out at all.
  let IMPORT_MAP: Map<string, string[]> | undefined;
  function importersOf(file: string): string[] {
    if (!IMPORT_MAP) {
      IMPORT_MAP = new Map();
      let edges: Array<[string, string]>;
      try {
        edges = importEdges(REPO);
      } catch (e) {
        halt(
          `import-map: ${e instanceof Error ? e.message : String(e)}`,
          `qa-targets: the import map could not be built on ${REPO}.`,
          "Refusing to report 'no UI changed' without the import graph.",
        );
      }
      for (const [target, importer] of edges) {
        if (!target || !importer) continue;
        // import-map.ts already dropped the code extension from each target;
        // dropping it twice indexed `button.js.ts` under `button` while its
        // own lookup asks for `button.js` (Contextium v9.2.0 review).
        const key = dropQuery(target);
        const list = IMPORT_MAP.get(key) ?? [];
        list.push(importer);
        IMPORT_MAP.set(key, list);
      }
    }
    // Both sides through dropQuery: a doc imported as `./README.md?raw` was
    // indexed under that whole spec, and its own lookup, `README.md`, found
    // no importer (Contextium v9.2.0 review).
    return IMPORT_MAP.get(dropCodeExt(dropQuery(file))) ?? [];
  }

  // A test file — `*.test.*` or `*.spec.*` — is run by a test runner and never
  // bundled into a page, so a change to one alone puts no pixels in front of
  // anyone, as with an app doc. Without this, a change to test files only would
  // name its app for a full /qa pass over pages nothing had changed. One the framework serves because of
  // where it sits (`src/pages/demo.test.ts`) is a page, whatever its name.
  const isTestFile = (file: string): boolean =>
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) && !qaServedByPath(resolve(REPO, file));

  /** Whether `file` is a test file that nothing but test files imports: one a page imports ships with the page. */
  const onlyTested = (file: string, seen = new Set<string>()): boolean => {
    if (!isTestFile(file)) return false;
    seen.add(file);
    return importersOf(file).every((i) => seen.has(i) || onlyTested(i, seen));
  };

  // Classified here, below the import map, which an app doc's check reads.
  const TARGETS: string[] = [];
  const ORPHANS: string[] = [];
  const IMPORTED_DOCS: string[] = [];
  for (const f of CHANGED) {
    // Renders nothing itself; the walk finds the page that imports it, if one does.
    if (isTestFile(f)) {
      ORPHANS.push(f);
      continue;
    }
    const t = webTargetFor(f);
    if (t && (isAppDoc(f, t) || isDecisionRecord(f, t))) {
      if (importersOf(f).length > 0) IMPORTED_DOCS.push(f);
      continue;
    }
    if (t) TARGETS.push(t);
    else ORPHANS.push(f);
  }

  // ── The fan-out walk ──────────────────────────────────────────────────
  //
  // BFS, not one hop. `button.ts` is usually not imported by the app directly —
  // it goes through `packages/ui/index.ts`, and a single-hop walk stops at that
  // barrel, finds it is not web, and reports no target.
  //
  // NO DEPTH CAP, and that is the correction rather than the omission. The first
  // version stopped after six hops, which meant a seven-hop graph returned success
  // with unexplored importers still queued — a silent "no UI changed" for a change
  // that had one, which is the single outcome this script exists to prevent. A cap
  // can only ever turn a slow answer into a wrong one.
  //
  // Termination does not need it. VISITED admits each file at most once and the
  // repo is finite, so every iteration either shrinks the frontier or consumes a
  // file that can never be queued again; a circular import graph terminates for
  // the same reason. The bound is the number of source files, which is also the
  // bound on how wrong the answer could be without it.
  const VISITED = new Set<string>(IMPORTED_DOCS);
  let frontier: string[] = [...IMPORTED_DOCS];
  for (const f of ORPHANS) {
    frontier.push(f);
    VISITED.add(f);
  }

  while (frontier.length > 0) {
    const next: string[] = [];
    for (const f of frontier) {
      for (const importer of importersOf(f)) {
        if (!importer || VISITED.has(importer)) continue;
        VISITED.add(importer);
        // A test file puts nothing on screen itself: keep walking through it too.
        const t = isTestFile(importer) ? "" : webTargetFor(importer);
        if (t) TARGETS.push(t);
        // Not in a web app itself — a barrel, or another shared module. Keep
        // walking through it.
        else next.push(importer);
      }
    }
    frontier = next;
  }

  // ── An email is checked only when it comes out different ──
  // A change to shared code a client email also uses asks for the user's
  // check of a delivered copy only when the email itself comes out different:
  // asking for a newsletter check over a database change the email never
  // shows costs the user a look at nothing. An email app declares `qa:email-render` (`node --experimental-strip-types
  // <file>`), a program printing its email for a fixed sample; it is run at
  // --base, in a detached worktree outside the repo, and in this tree, and
  // identical output drops the target. No --base, no render script on either
  // side, or a render that fails keeps the target.
  const renderEmail = (root: string, rel: string): string | null => {
    const dir = join(root, rel);
    let script = "";
    try {
      script = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).scripts ?? {})["qa:email-render"] ?? "";
    } catch {
      return null;
    }
    const file = /^node --experimental-strip-types (\S+)$/.exec(script)?.[1];
    if (!file) return null;
    const r = spawnSync(process.execPath, ["--experimental-strip-types", file], {
      cwd: dir,
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return r.status === 0 ? r.stdout : null;
  };
  let KEPT = sortC(new Set(TARGETS));
  const emails = KEPT.filter((t) => TYPE_NAME.get(t) === "email");
  if (BASE && emails.length > 0) {
    const baseTree = mkdtempSync(join(tmpdir(), "qa-email-base-"));
    const added = git("worktree", "add", "--detach", "-q", baseTree, BASE).status === 0;
    try {
      for (const t of emails) {
        const rel = relative(REPO, t);
        const now = renderEmail(REPO, rel);
        const before = added ? renderEmail(baseTree, rel) : null;
        if (now !== null && before !== null && now === before) {
          KEPT = KEPT.filter((k) => k !== t);
          err(
            `qa-targets: ${rel}: the email comes out the same before and after this change; no delivered copy to check`,
          );
        } else if (now !== null && before !== null) err(`qa-targets: ${rel}: the email comes out different`);
      }
    } finally {
      if (added) git("worktree", "remove", "--force", baseTree);
      rmSync(baseTree, { recursive: true, force: true });
    }
  }

  if (KEPT.length === 0) exit(0);
  process.stdout.write(`${KEPT.join("\n")}\n`);
}

await runToExit(main);

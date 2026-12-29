#!/usr/bin/env -S node --experimental-strip-types
// detect-stage.ts
//
// Detect the stage of an existing project from filesystem + frontmatter.
// Deterministic — no AI judgment. Routes /project to the right next action.
//
// Stages:
//   needs-planning     → status:active + a ROADMAP.md with no rows yet, or a
//                        ready row whose Sub-spec is `—`, missing on disk, or
//                        carries an open NEEDS CLARIFICATION marker
//   manual-steps       → status:active + every ready row is a manual step
//   all-specs-reported → status:active + no ready row owed spec work
//   ready-to-implement → status:active + a ready row whose spec is owed work
//   ready-to-close     → status:active + a ready row's spec is reported complete
//                        while the row is not yet `done` — a close that did not
//                        finish; /close flips the row
//   taken              → status:active + every ready row owed work is held
//                        by another open T3 thread (`taken:` names each)
//   monitor            → status:monitor
//   blocked            → status:blocked
//   completed          → status:completed
//   unknown            → anything else, or an active project whose rows cannot
//                        be read (`roadmap-error:`, `spec-state-error:`)
//
// "no spec owed work" is TWO different situations and this script used to
// collapse them into one. A project with a row nobody has specced needs
// planning. A project whose every ready row is reported may be about to start
// its next chunk OR may simply be finished — the remaining item can be a watch
// window rather than a build. Returning needs-planning for that second case
// points /project at a think flow that invents scope for a project that may be
// done. It is its own stage, and the caller reads the remaining-work counts
// before deciding.
//
// AN ACTIVE PROJECT IS STAGED FROM ITS ROADMAP.md rows, read through
// close/scripts/roadmap.ts — the one parser — and the README template's Ready
// rule (project/references/templates/README.md), in this order:
//   1. a table with no rows → needs-planning: nothing has been planned yet
//   2. a ready row whose spec is reported complete → ready-to-close, ahead of new
//      work, because the row the close flips may be what unblocks the next one
//   3. the first ready row (in-progress before planned, table order) whose spec
//      is none/partial and carries no open NEEDS CLARIFICATION → ready-to-implement
//   4. else a ready row with Sub-spec `—`, a spec missing on disk, or open
//      clarifications → needs-planning
//   5. else a ready row with Sub-spec `manual` → manual-steps
//   6. else, when a ready row was skipped as held → taken
//   7. else → all-specs-reported
// A row another open T3 thread holds — a build, a hands-on step or a planning
// row, marked in-progress in that thread's own worktree, read by
// close/scripts/rows-taken.ts — is skipped by every rule above and printed as
// `taken:`: without it, two threads asking at the same time are both sent to
// the same row and build it twice.
// A rows-taken.ts that crashes is a `rows-taken-error:` on stderr and routes
// as without it: the check only narrows a choice that is right without it.
// A `manual` row is work no spec is written for — a message, a call, a decision,
// a console click. It is still open and still ready, but planning it would only
// write a spec for something nobody builds.
// A missing or malformed ROADMAP.md is `stage: unknown` plus `roadmap-error:`.
// Loose `*.spec.md` / `*-report.md` files are not read: that older layout is
// retired, and staging from it could offer work from stale data.
//
// The status is read from the README's frontmatter only: a body line that
// starts `status:` is prose, not the field.
//
// CONTEXTIUM_CLOSE_SCRIPTS points the four close/ helpers (roadmap.ts,
// spec-state.ts, open-clarifications.ts, rows-taken.ts) at another copy, and
// DETECT_STAGE_ROWS_TAKEN points rows-taken.ts alone at one; the tests use both.
//
// Usage:
//   detect-stage.ts <project-path>
//
// Output (multi-line to stdout):
//   stage: <stage-name>
//   status: <frontmatter status>
//   specs: <count>      (specs/*/spec.md)
//   reports: <count>    (specs/*/report.md)
//   active-spec: <path or empty>
//   next-row: <ID or empty>       (a ROADMAP.md project, or an active one)
//   plan-row: <ID or empty>       the first free ready row owed planning, even
//                                 when a row to build comes before it: what
//                                 opens a plan lane
//   plan-rows: <IDs or empty>     every free open row owed planning, ready or
//                                 still behind its Depends on, space-separated,
//                                 in-progress first then planned, each in table
//                                 order: what the plan lane, once open, designs
//                                 — a row behind an
//                                 unbuilt one is designed now unless its design
//                                 needs that row's result, and only its build
//                                 waits
//   manual-row: <ID or empty>     the first free ready `manual` row, likewise
//                                 (/project works these while a row to
//                                 build waits for its own `/implement`
//                                 session)
//   taken: <ID> by "<title>" (<worktree>)
//                                 (one per holder of a ready row another open
//                                  T3 thread holds; any stage)
//   roadmap-error: <message>      (only when ROADMAP.md is missing or malformed)
//   spec-state-error: <message>   (only when spec-state.ts crashed; stage unknown)
//   behind-main: <message>        (only when origin/main changed this project
//                                  after this worktree was cut)
//
// BEHIND MAIN. Everything above is read from the thread's worktree, which is cut
// when the thread opens and not updated until its close; a project that landed
// a change since then is staged from its old files — a project blocked on main
// hours ago still reads active here. The stage is still printed, since it is right for
// this tree, but `behind-main:` tells the caller to merge origin/main and ask
// again before acting on it. No fetch: every worktree shares one set of refs,
// and each landing's push moves origin/main for all of them. The check is the
// exported behindMain().
//
// Exit code: 0 always (1 when no path is given or the write root cannot be
// resolved).
//
// peers:
//   .agents/skills/project/scripts/detect-stage.test.ts
//   .agents/skills/close/scripts/roadmap.ts
//   .agents/skills/close/scripts/spec-state.ts
//   .agents/skills/close/scripts/open-clarifications.ts
//   .agents/skills/close/scripts/rows-taken.ts

import { spawnSync } from "node:child_process";
import { type Dirent, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CLOSE_SCRIPTS = process.env.CONTEXTIUM_CLOSE_SCRIPTS || join(SCRIPT_DIR, "../../close/scripts");

/**
 * THE WRITE ROOT. This script reads projects and journals with repo-relative
 * paths, so it runs FROM the root the session resolves — the thread's worktree,
 * else the checkout it lives in — never from whichever cwd invoked it, because a
 * wrong cwd here reports "no projects" rather than failing.
 */
function enterWriteRoot(): void {
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", join(SCRIPT_DIR, "../../implement/scripts/session-write-root.ts"), "--no-create"],
    { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] },
  );
  if (r.status !== 0) exit(1);
  const root = (r.stdout ?? "").replace(/\n+$/, "");
  if (root === "") return; // `cd ""` is a no-op in bash
  try {
    process.chdir(root);
  } catch {
    process.stderr.write(`detect-stage: cd: ${root}: No such file or directory\n`);
    exit(1);
  }
}

/**
 * How many files origin/main changed in `folder` after `cwd`'s HEAD was cut: 0
 * when it is current. A folder this checkout lacks but origin/main has counts
 * as behind (its files are all changes). A failing git call reads 0, as it
 * always has here. -z, counted as NUL records: one changed file is one record
 * whatever its name. Exported for the suite, which checks the count itself.
 */
export function behindMain(folder: string, cwd: string = process.cwd()): number {
  const behind = spawnSync("git", ["diff", "-z", "--name-only", "HEAD...refs/remotes/origin/main", "--", folder], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return behind.status === 0 ? behind.stdout.split("\0").filter((s) => s !== "").length : 0;
}

/** Run another loop script with node; stdout and stderr captured apart. */
function runTs(script: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

const entries = (dir: string): Dirent[] => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** `find <dir> -maxdepth 1 -type f` names, joined the way find prints them. */
const child = (dir: string, name: string): string => (dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`);

/** `find <dir> -mindepth 3 -maxdepth 3 -path <re> -type f`, sorted. */
function depth3(dir: string, pathRe: RegExp): string[] {
  const out: string[] = [];
  for (const a of entries(dir)) {
    if (!a.isDirectory()) continue;
    const pa = child(dir, a.name);
    for (const b of entries(pa)) {
      if (!b.isDirectory()) continue;
      const pb = `${pa}/${b.name}`;
      for (const c of entries(pb)) {
        const pc = `${pb}/${c.name}`;
        if (c.isFile() && pathRe.test(pc)) out.push(pc);
      }
    }
  }
  return out.sort();
}

const base = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
/** Lines of `printf '%s\n' "$X"` — an empty X is one empty line. */
const linesOf = (s: string): string[] => s.split("\n");
/** `$(…)`: trailing newlines dropped. */
const chomp = (s: string): string => s.replace(/\n+$/, "");

async function main(): Promise<void> {
  enterWriteRoot();

  let PROJECT_PATH = process.argv[2] ?? "";
  if (PROJECT_PATH === "") {
    process.stderr.write(`${process.argv[1]}: 1: project path required\n`);
    exit(1);
  }
  PROJECT_PATH = PROJECT_PATH.replace(/\/$/, "");
  const README = `${PROJECT_PATH}/README.md`;

  if (!isFile(README)) {
    process.stdout.write("stage: unknown\nstatus: missing-readme\nspecs: 0\nreports: 0\nactive-spec:\n");
    return;
  }

  // Frontmatter only: a body line starting `status:` is prose, not the field.
  // The first `status:` line between a first line of exactly `---` and the next
  // `---`, its second blank-separated field.
  let STATUS = "";
  const readmeLines = readFileSync(README, "utf8").split("\n");
  for (const line of readmeLines[0] === "---" ? readmeLines.slice(1) : []) {
    if (line === "---") break;
    if (line.startsWith("status:")) {
      STATUS = line.replace(/^[ \t]+/, "").split(/[ \t]+/)[1] ?? "";
      break;
    }
  }
  if (STATUS === "") STATUS = "unknown";

  // One folder per spec, `specs/NNN-name/{spec,report}.md`.
  const FOLDER_SPECS = depth3(PROJECT_PATH, /^.*\/specs\/.*\/spec\.md$/s);
  const FOLDER_REPORTS = depth3(PROJECT_PATH, /^.*\/specs\/.*\/report\.md$/s);
  const SPEC_COUNT = FOLDER_SPECS.length;
  const REPORT_COUNT = FOLDER_REPORTS.length;

  // Which specs are still owed work. `spec-state.ts` owns what "still owed"
  // means for every reader; it is not a filename question.
  const SPEC_STATE_TS = join(CLOSE_SCRIPTS, "spec-state.ts");
  let ACTIVE_SPEC = "";
  let SPEC_STATE_ERR = "";
  let SPEC_STATES = "";
  let PENDING = "";
  if (SPEC_COUNT > 0) {
    // A helper that CRASHES — or is missing — is not a helper that found nothing
    // owed: read as silence, every spec would look missing or finished and the
    // router would send an already specified row back to planning. It is
    // recorded, and the stage becomes `unknown` below.
    const ss = runTs(SPEC_STATE_TS, [PROJECT_PATH]);
    SPEC_STATES = chomp(ss.stdout);
    if (ss.status !== 0) SPEC_STATE_ERR = `spec-state.ts exited ${ss.status}`;
    PENDING = chomp(
      linesOf(SPEC_STATES)
        .map((l) => l.split("\t"))
        .filter((f) => f[1] === "none" || f[1] === "partial")
        .map((f) => `${f[0]}\n`)
        .join(""),
    );
  }

  const hasRoadmap = isFile(`${PROJECT_PATH}/ROADMAP.md`);

  // A spec still owed work on a project that is not active: its rows order
  // nothing (they are read for active projects only), and without this a
  // finished project would lose its active-spec.
  if (PENDING !== "" && STATUS !== "active") {
    const pending = linesOf(PENDING);
    for (const specPath of FOLDER_SPECS) {
      const name = `specs/${base(dirname(specPath))}`;
      if (pending.includes(name)) ACTIVE_SPEC = specPath;
    }
  }

  // ── ROADMAP.md: the rows decide ──────────────────────────────────────────
  let HAS_ROADMAP = false;
  let NEXT_ROW = "";
  let ROADMAP_ERR = "";
  let ROADMAP_STAGE = "";
  let PLAN_ROW = "";
  let PLAN_ROWS = "";
  let MANUAL_ROW = "";
  const TAKEN: string[] = [];
  const specStateOf = (n: string): string =>
    linesOf(SPEC_STATES)
      .map((l) => l.split("\t"))
      .find((f) => f[0] === n)?.[1] ?? "";
  if (!hasRoadmap && STATUS === "active") {
    HAS_ROADMAP = true;
    ROADMAP_ERR = "no ROADMAP.md";
    ROADMAP_STAGE = "unknown";
  } else if (hasRoadmap && STATUS === "active") {
    HAS_ROADMAP = true;
    const rm = runTs(join(CLOSE_SCRIPTS, "roadmap.ts"), [PROJECT_PATH]);
    if (rm.status !== 0) {
      const errs = chomp(rm.stderr)
        .split("\n")
        .filter((l) => l.startsWith("roadmap: "))
        .map((l) => l.slice("roadmap: ".length));
      ROADMAP_ERR = errs[errs.length - 1] ?? "";
      if (ROADMAP_ERR === "") ROADMAP_ERR = `roadmap.ts exited ${rm.status}`;
      ROADMAP_STAGE = "unknown";
    } else {
      process.stderr.write(rm.stderr);
      const ROWS = linesOf(chomp(rm.stdout)).map((l) => l.split("\t"));
      let manualRow = "";
      let closeRow = "";
      // Open rows, in-progress first then planned, each in table order; READY
      // is those whose every dependency is finished.
      const open = (st: string) => ROWS.filter((f) => (f[1] ?? "").toLowerCase() === st);
      const OPEN = [...open("in-progress"), ...open("planned")].map((f) =>
        // `IFS=$'\t' read` collapsed empty fields; the row is read the same.
        f
          .join("\t")
          .replace(/^\t+|\t+$/g, "")
          .split(/\t+/),
      );
      const READY = OPEN.filter((f) => f[2] === "yes");
      // Rows another open thread holds (marked in-progress in its own worktree).
      // DETECT_STAGE_ROWS_TAKEN points at
      // another copy of the helper (a test seam).
      const heldBy = new Map<string, string[]>();
      if (OPEN.length > 0) {
        const rt = runTs(process.env.DETECT_STAGE_ROWS_TAKEN || join(CLOSE_SCRIPTS, "rows-taken.ts"), [PROJECT_PATH]);
        process.stderr.write(rt.stderr);
        if (rt.status !== 0) process.stderr.write(`rows-taken-error: rows-taken.ts exited ${rt.status}\n`);
        else
          for (const [id = "", title = "", , wt = ""] of linesOf(chomp(rt.stdout)).map((l) => l.split("\t"))) {
            if (id !== "") heldBy.set(id, [...(heldBy.get(id) ?? []), `${id} by "${title}" (${wt})`]);
          }
      }
      // Every held ready row is printed, before the loop below stops at the first free one.
      for (const [id = ""] of READY) TAKEN.push(...(heldBy.get(id) ?? []));
      // The walk goes on past the first row to build, so plan-row and
      // manual-row name the first ready row of each kind whatever comes before
      // them, and plan-rows every open row owed planning, ready or not.
      const planRows: string[] = [];
      let planRow = "";
      let buildRow = "";
      for (const [id = "", , readyCell = "", sub = ""] of OPEN) {
        if (id === "" || heldBy.has(id)) continue;
        const isReady = readyCell === "yes";
        if (sub === "—") {
          planRows.push(id);
          if (isReady && planRow === "") planRow = id;
          continue;
        }
        if (sub === "manual") {
          if (isReady && manualRow === "") manualRow = id;
          continue;
        }
        const st = specStateOf(sub);
        if (st !== "none" && st !== "partial" && st !== "complete") {
          // The row names a spec that is not on disk: nothing to build.
          planRows.push(id);
          if (isReady && planRow === "") planRow = id;
          continue;
        }
        const marked = runTs(join(CLOSE_SCRIPTS, "open-clarifications.ts"), [`${PROJECT_PATH}/${sub}`]).status;
        // An open question sends the row back to planning, even past a
        // complete report: a row reworded after its build carries one. A spec
        // owed work whose markers cannot be read is planned too; a complete
        // one still goes to its close.
        if (marked === 1 || (marked !== 0 && st !== "complete")) {
          planRows.push(id);
          if (isReady && planRow === "") planRow = id;
          continue;
        }
        if (st === "complete") {
          // Reported complete, row not yet done: the close did not finish.
          if (isReady && closeRow === "") closeRow = id;
          continue;
        }
        if (!isReady || buildRow !== "") continue;
        buildRow = id;
        ACTIVE_SPEC = `${PROJECT_PATH}/${sub}/spec.md`;
        NEXT_ROW = id;
        ROADMAP_STAGE = "ready-to-implement";
      }
      PLAN_ROW = planRow;
      PLAN_ROWS = planRows.join(" ");
      MANUAL_ROW = manualRow;
      if (chomp(rm.stdout) === "") {
        // A table with no rows: nothing has been planned yet.
        ROADMAP_STAGE = "needs-planning";
      } else if (closeRow !== "") {
        NEXT_ROW = closeRow;
        ROADMAP_STAGE = "ready-to-close";
        ACTIVE_SPEC = "";
      } else if (ROADMAP_STAGE === "") {
        if (planRow !== "") {
          NEXT_ROW = planRow;
          ROADMAP_STAGE = "needs-planning";
        } else if (manualRow !== "") {
          NEXT_ROW = manualRow;
          ROADMAP_STAGE = "manual-steps";
        } else if (TAKEN.length > 0) ROADMAP_STAGE = "taken";
        else ROADMAP_STAGE = "all-specs-reported";
      }
    }
  } else if (hasRoadmap) {
    HAS_ROADMAP = true;
  }

  // Stage from status first (monitor / blocked / completed override the rows)
  let STAGE: string;
  switch (STATUS) {
    case "monitor":
    case "blocked":
    case "completed":
      STAGE = STATUS;
      break;
    case "active":
      STAGE = SPEC_STATE_ERR !== "" ? "unknown" : ROADMAP_STAGE;
      break;
    default:
      STAGE = "unknown";
  }

  let out =
    `stage: ${STAGE}\nstatus: ${STATUS}\nspecs: ${SPEC_COUNT}\nreports: ${REPORT_COUNT}\n` +
    `active-spec: ${ACTIVE_SPEC}\n`;
  if (SPEC_STATE_ERR !== "") out += `spec-state-error: ${SPEC_STATE_ERR}\n`;
  if (HAS_ROADMAP) {
    out += `next-row: ${NEXT_ROW}\nplan-row: ${PLAN_ROW}\nplan-rows: ${PLAN_ROWS}\nmanual-row: ${MANUAL_ROW}\n`;
    for (const t of TAKEN) out += `taken: ${t}\n`;
    if (ROADMAP_ERR !== "") out += `roadmap-error: ${ROADMAP_ERR}\n`;
  }
  const files = behindMain(PROJECT_PATH);
  if (files > 0) {
    out += `behind-main: origin/main changed ${files} file(s) in this project after this worktree was cut; merge origin/main and re-run\n`;
  }
  process.stdout.write(out);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  await runToExit(main);
}

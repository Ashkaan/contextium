#!/usr/bin/env -S node --experimental-strip-types
// thread.ts — which session (thread) is this shell in?
//
// A session is a thread: in T3 Code, a T3 thread; in any other harness, the
// harness's own session. Everything the close does — which worktrees this
// session owns, where its journal file goes, what the user actually typed —
// hangs off that thread id. T3 Code's id is read from T3's own record, never
// invented; outside T3 the harness's session id is used, and when the harness
// exports none, one is generated once and remembered for this tree.
//
// WHY NOT AN ENVIRONMENT VARIABLE. `CLAUDE_CODE_SESSION_ID` exists and would be
// one line, but it is Claude-only and the point of this close is that Codex,
// Grok Build and Antigravity run it unchanged. T3 0.0.40 exported no thread
// variable (its bundle set `T3CODE_HOME`, `T3_BOOT_SERVICE_UNIT` and
// `T3_SERVICE_LAUNCHER_CONTEXT`, nothing else); 0.1.15 sets `T3CODE_THREAD_ID`
// for Claude, Codex, Pi, Muse and ACP sessions, unverified for Grok, and a
// delegated child's names the child's own thread. What every harness
// DOES share is the directory it was started in, and T3's db maps that
// directory to the thread, so the cwd stays the answer when the variable is
// absent. When it is present it is checked, never trusted: it answers only
// when T3 records that thread on this worktree or its ledger claims this one.
// That is what tells apart the threads of a worktree several share (a
// delegated child runs in its parent's), where the cwd names any of them.
//
// THREE PLACES THE ANSWER CAN COME FROM, in order:
//
//   0. T3CODE_THREAD_ID, as checked above.
//   1. The T3 database, keyed on the toplevel of the current directory. When
//      several threads share it, the top-level one answers first: a delegated
//      child runs in its parent's worktree and never closes. This is
//      the normal case: the shell stands in the thread's own worktree.
//      When a long /implement row was handed to a fresh thread on the same
//      worktree, the thread it retired (settled, or titled with RETIRED_MARK)
//      no longer counts, so the fresh thread is the answer.
//   2. The ledger, keyed the same way. Once a session has written to a SECOND
//      repo it has a satellite worktree, and a shell standing in that satellite
//      is in no T3 worktree at all — the db has never heard of the path. The
//      ledger that recorded the satellite knows which thread owns it.
//   3. Outside T3: the harness's session id (harness.sh — CONTEXTIUM_SESSION,
//      CLAUDE_CODE_SESSION_ID), else a generated `session-<date>-<random>` kept
//      in ~/.cache/workbench/sessions/ for the tree the shell stands in (the
//      main checkout, or the linked worktree the session started in) until a
//      close of it lands. Two id-less sessions in one checkout at once share
//      that id; in two worktrees of their own (T3 Code, `claude -w`, …) they
//      get two.
//      The thread's start is recorded the first time the id is seen.
//
// Exactly one ledger may claim a path. Two claiming it is a corrupted cache
// rather than a question to answer by picking one, so it exits 2.
//
// WHY THE FULL ID AND NOT A PREFIX. The worktrees write-root.sh makes for other
// repos are named by the whole uuid (T3's own `t3code-<8 hex>` folders are not
// derived from the id at all). An 8-character prefix reads better and two threads can share one; the
// collision would land one session's commits in another's ledger.
//
// Usage:
//   thread.ts                  — the thread id
//   thread.ts --id             — same
//   thread.ts --keep           — with any mode: an id-less session's id as this
//                                tree names it now, even when its close has
//                                landed, rather than a new one — for the
//                                end-of-turn check, which asks about the
//                                session that just closed
//   thread.ts --require-unique — refuse a cwd shared by several tasks; a review
//                                caller supplies its own WORKBENCH_THREAD_ID
//                                (.agents/skills/review/SKILL.md § Where things are found)
//   thread.ts --branch         — the branch T3 gave the thread's worktree
//   thread.ts --source         — `t3` when the thread is a T3 thread (its row is
//                                in T3's database), `harness` for a native session
//   thread.ts --worktree       — the thread's own worktree path (T3's, or the
//                                linked worktree a harness started it in)
//   thread.ts --started        — thread creation time, ISO 8601 as stored
//   thread.ts --started --local      — the same instant as HHMM, local time
//   thread.ts --started --local-day  — the same instant as YYYY-MM-DD, local time
//                                (`--la` is accepted as the old name of --local)
//
// Env:
//   WORKBENCH_THREAD_ID — override. For a plain terminal, the test suites,
//                         and a T3 thread's review commands and close, which
//                         pass their own T3CODE_THREAD_ID. With it
//                         set, `--id` answers from it alone, and the other
//                         modes still need the database row.
//   T3CODE_HOME         — T3's data root. Defaults to ~/.t3; T3 exports it to
//                         the providers it runs.
//   CONTEXTIUM_SESSION, CLAUDE_CODE_SESSION_ID — a non-T3 session's id
//                         (harness.sh reads them).
//
// peers:
//   .agents/skills/close/scripts/thread.test.ts
//   .agents/skills/close/scripts/write-root.sh   (the ledger's writer)
//   .agents/skills/close/scripts/harness.sh      (the harness's session id)
//
// Exit: 0 ok (answer on stdout) · 2 no thread, or an unreadable database

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";
import { RETIRED_MARK } from "./retired-title.ts";
import { notOwners, readNote } from "../../implement/scripts/handoff-note.ts";
import { isV2, t3Database, threadsSource } from "./t3-db.ts";
import { isDir, isFile } from "./trunk.ts";

function fail(msg: string): never {
  process.stderr.write(`thread: ${msg}\n`);
  return exit(2);
}

// The child that reads the database. It is a separate `node` — the one on PATH,
// as the bash original ran it — rather than node:sqlite loaded in this process:
// Node 22 warns on stderr when node:sqlite loads, and callers capture this
// script's stderr with its answer (`$(node … thread.ts --id 2>&1)`). The child
// runs with `--disable-warning=ExperimentalWarning`, a flag that exists on every
// Node that has node:sqlite (22.5+); this process cannot turn its own warning
// off after it has started. And with `--experimental-sqlite`: Node 22.5–22.12
// load node:sqlite only behind it, and every later Node accepts it as a no-op.
const DB_CHILD = `
import { DatabaseSync } from "node:sqlite";
const [exitModule, dbPath, sql, ...params] = process.argv.slice(1);
const { drainThenExit } = await import(exitModule);
function main() {
let db;
try {
  db = new DatabaseSync(dbPath, { readOnly: true });
} catch (e) {
  process.stderr.write(e.message + "\\n");
  return drainThenExit(3);
}
const row = db.prepare(sql).get(...params);
if (!row) return drainThenExit(4);
process.stdout.write(
  Object.values(row).map((v) => (v === null ? "" : String(v))).join("\\x1f"),
);
}
main();
`;

// One query, one row, fields joined by \x1f — or status 4 for "no such row" so the
// caller can tell an empty result from a broken database (3) or a query that
// failed (any other status: a schema T3 changed, a corrupt file). Read-only is not
// politeness: T3 is usually running and writing, and an accidental write lock
// here would stall the UI.
function dbRow(db: string, sql: string, ...params: string[]): { status: number; row: string } {
  const exitModule = new URL("../../../packages/cli-exit/cli-exit.ts", import.meta.url).href;
  const r = spawnSync(
    "node",
    [
      "--experimental-sqlite",
      "--disable-warning=ExperimentalWarning",
      "--experimental-strip-types",
      "--input-type=module",
      "-e",
      DB_CHILD,
      "--",
      exitModule,
      db,
      sql,
      ...params,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 },
  );
  // A command substitution drops trailing newlines; the row has none of its own.
  return { status: r.status ?? 1, row: (r.stdout ?? "").replace(/\n+$/, "") };
}

// A lookup's answer: the row, or "" for exit 4 and only exit 4. Every other
// failure refuses — read as "no row", a query error handed a T3 thread a
// harness session id, and the close then saw none of the thread's satellites.
function rowOrNone(db: string, r: { status: number; row: string }): string {
  if (r.status === 0) return r.row;
  if (r.status === 4) return "";
  if (r.status === 3) fail(`cannot read ${db}`);
  return fail(`cannot query ${db} (exit ${r.status})`);
}

// The row's columns, split on the unit separator, empty ones kept: a null
// column is printed as an empty field, and collapsing a run of whitespace
// separators around it shifted every later column one to the left.
function fields(row: string): string[] {
  return row.split("\x1f");
}

const pad = (n: number): string => String(n).padStart(2, "0");

// An ISO 8601 instant in local time (the process's TZ): HHMM, or YYYY-MM-DD.
// A JS Date parse, not `date -d`: GNU and BSD date disagree on how to read an
// ISO string, and Node reads it the same on both.
function localFmt(iso: string, day: boolean): string | null {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return null;
  return day
    ? `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`
    : `${pad(t.getHours())}${pad(t.getMinutes())}`;
}

function git(args: string[], cwd?: string): string {
  const r = spawnSync("git", args, { encoding: "utf8", cwd, stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 ? (r.stdout ?? "").replace(/\n+$/, "") : "";
}

function readTrim(p: string): string {
  try {
    return readFileSync(p, "utf8").replace(/\n+$/, "");
  } catch {
    return "";
  }
}

// The harness's own session id, asked of harness.sh — the one place a harness's
// variables are named; setup-worktree.sh and write-root.sh source it too.
function harnessSessionId(): string {
  const lib = join(dirname(fileURLToPath(import.meta.url)), "harness.sh");
  const r = spawnSync("bash", ["-c", '. "$0"; harness_session_id', lib], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  return r.status === 0 ? (r.stdout ?? "").trim() : "";
}

// ── Outside T3: the harness's session ──────────────────────────────────────
// The id is the harness's own (harness.sh), else one generated for this
// checkout and kept until a close of it lands. Its start is recorded the first
// time it is seen, and its own worktree is the linked worktree it started in —
// the harness made that one — recorded the same way.
function harnessSession(SESSIONS_HOME: string, LEDGER_HOME: string, keep: boolean): string | null {
  let sid = harnessSessionId();
  if (sid !== "") return sid;
  // Keyed on the tree the shell stands in: the main checkout, or a linked
  // worktree the session started in. Two id-less sessions in two worktrees
  // are two sessions; keyed on the main checkout they shared one id, and the
  // second's close landed the first's tree as its own.
  const top = git(["rev-parse", "--show-toplevel"]);
  if (top === "") return null;
  let main: string;
  try {
    main = realpathSync(top);
  } catch {
    return null;
  }
  // POSIX cksum of the path, as the key has always been spelled, so a session
  // file an earlier install wrote is still found.
  const ck = spawnSync("cksum", [], { input: main, encoding: "utf8" });
  const key = (ck.stdout ?? "").split(" ")[0] ?? "";
  if (ck.status !== 0 || key === "") return null;
  const file = join(SESSIONS_HOME, key);
  sid = readTrim(file);
  // A landed close starts the next session's id — except for --keep: the
  // end-of-turn check runs right after that close, and a new id there read an
  // empty state and let a reply without the close's proof through
  // (Contextium v9.2.0 review).
  if (sid === "" || (!keep && existsSync(join(LEDGER_HOME, sid, "closed")))) {
    const n = new Date();
    const stamp = `${n.getFullYear()}${pad(n.getMonth() + 1)}${pad(n.getDate())}-${pad(n.getHours())}${pad(n.getMinutes())}${pad(n.getSeconds())}`;
    sid = `session-${stamp}-${randomBytes(3).toString("hex")}`;
    mkdirSync(SESSIONS_HOME, { recursive: true });
    writeFileSync(file, `${sid}\n`);
  }
  return sid;
}

// The row for a non-T3 thread: id, branch, own worktree, start.
function harnessRow(LEDGER_HOME: string, tid: string, fresh: boolean): string {
  const state = join(LEDGER_HOME, tid);
  mkdirSync(state, { recursive: true });
  const startedFile = join(state, "started");
  if (!existsSync(startedFile)) writeFileSync(startedFile, `${new Date().toISOString().replace(/\.\d{3}Z$/, "Z")}\n`);
  let own = readTrim(join(state, "own"));
  if (own === "" && fresh) {
    const top = git(["rev-parse", "--show-toplevel"]);
    const common = git(["rev-parse", "--git-common-dir"]);
    if (top !== "" && common !== "") {
      try {
        const t = realpathSync(top);
        if (t !== realpathSync(join(resolve(common), ".."))) {
          own = t;
          writeFileSync(join(state, "own"), `${own}\n`);
        }
      } catch {
        // an unresolvable path is no own worktree
      }
    }
  }
  const branch = own === "" ? "" : git(["-C", own, "rev-parse", "--abbrev-ref", "HEAD"]);
  return [tid, branch, own, readTrim(startedFile)].join("\x1f");
}

/** Whether two paths name one directory (a stored path may be a symlinked alias). */
function samePath(a: string, real: string): boolean {
  if (a === "") return false;
  try {
    return realpathSync(a) === real;
  } catch {
    return false;
  }
}

/** Whether a thread's ledger lists this toplevel as one of its worktrees. */
function ledgerClaims(file: string, top: string): boolean {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .some((line) => line.split("\t")[0] === top);
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const HOME = process.env.HOME ?? "";
  const T3_HOME = process.env.T3CODE_HOME || `${HOME}/.t3`;
  // statev2.sqlite since T3 0.0.46; t3-db.ts says why and what moved.
  const DB = t3Database(T3_HOME);
  const THREADS = threadsSource(DB);
  const LEDGER_HOME = `${HOME}/.cache/workbench/threads`;
  const SESSIONS_HOME = `${HOME}/.cache/workbench/sessions`;
  /** The undeleted threads on <path> that <where> keeps, compared by real path. */
  const threadsOn = (path: string, where: string, ...params: string[]): string[] => {
    const listed = rowOrNone(
      DB,
      dbRow(
        DB,
        `select group_concat(thread_id || char(9) || worktree_path, char(10)) from ${THREADS} t where worktree_path is not null and deleted_at is null and ${where}`,
        ...params,
      ),
    );
    let real = path;
    try {
      real = realpathSync(path);
    } catch {
      // A worktree that is gone is compared as it is spelled.
    }
    return listed
      .split("\n")
      .map((l) => l.split("\t"))
      .flatMap(([id, p]) => (id && p && (p === path || samePath(p, real)) ? [id] : []));
  };

  let MODE = "id";
  let LOCAL: "" | "time" | "day" = "";
  let requireUnique = false;
  let keep = false;
  for (const arg of process.argv.slice(2)) {
    switch (arg) {
      case "--id":
        MODE = "id";
        break;
      case "--branch":
        MODE = "branch";
        break;
      case "--worktree":
        MODE = "worktree";
        break;
      case "--started":
        MODE = "started";
        break;
      case "--source":
        MODE = "source";
        break;
      case "--local":
      case "--la":
        LOCAL = "time";
        break;
      case "--local-day":
        LOCAL = "day";
        break;
      case "--require-unique":
        requireUnique = true;
        break;
      case "--keep":
        keep = true;
        break;
      default:
        fail("usage: thread.ts [--id | --branch | --worktree | --source | --started [--local | --local-day]] [--require-unique] [--keep]");
    }
  }

  const COLUMNS = "thread_id, branch, worktree_path, created_at";
  // A top-level thread that is no longer live: settled by either field and not
  // reopened by hand (T3 keeps the time it settled; the override wins, as in
  // t3-db.ts), archived, or titled with
  // RETIRED_MARK once it handed its row on.
  const RETIRED = `(coalesce((select (json_extract(p.payload_json, '$.settledAt') is not null and coalesce(json_extract(p.payload_json, '$.settledOverride'), '') <> 'active') or json_extract(p.payload_json, '$.archivedAt') is not null or json_extract(p.payload_json, '$.settledOverride') = 'settled' from main.orchestration_v2_projection_threads p where p.thread_id = t.thread_id and json_valid(p.payload_json)), 0) or substr(coalesce(t.title, ''), 1, ${RETIRED_MARK.length}) = '${RETIRED_MARK.replaceAll("'", "''")}')`;
  // A delegated child: lineage.parentThreadId set, or a `thread:` child id.
  const CHILD = `(thread_id like 'thread:%' or coalesce((select json_extract(json_extract(p.payload_json, '$.lineage'), '$.parentThreadId') from main.orchestration_v2_projection_threads p where p.thread_id = t.thread_id and json_valid(json_extract(p.payload_json, '$.lineage'))), '') <> '')`;

  let row = "";
  // Whether `row` is T3's own thread row (not a harness session's): only a T3
  // row can share its worktree with another task, which --require-unique refuses.
  let t3Row = false;
  let fromEnv = false;
  const override = process.env.WORKBENCH_THREAD_ID ?? "";
  if (override !== "") {
    // The override names the thread. Everything except `--id` still needs the row,
    // and a missing database is reported rather than papered over — a caller that
    // asked for the branch must not be handed an empty string.
    if (MODE === "id") {
      process.stdout.write(`${override}\n`);
      exit(0);
    }
    if (isFile(DB)) {
      const r = dbRow(
        DB,
        `select ${COLUMNS} from ${THREADS} where thread_id = ? and deleted_at is null`,
        override,
      );
      row = rowOrNone(DB, r);
      if (row === "") fail(`no thread ${override} in ${DB}`);
      t3Row = true;
    } else {
      // No T3 at all: the override names a harness session.
      row = harnessRow(LEDGER_HOME, override, true);
    }
  } else {
    // The toplevel, not the cwd: a shell three directories deep in the worktree is
    // still in the thread, and the db stores the worktree root.
    const g = spawnSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    let TOP = g.status === 0 ? (g.stdout ?? "").replace(/\n+$/, "") : "";
    if (TOP === "") fail(`not in a thread: ${process.cwd()} is not a git worktree`);
    TOP = realpathSync(TOP);

    // The thread T3 says is running this shell, when T3 records it on this
    // worktree or its ledger claims this one: in a worktree several threads
    // share, the cwd alone names any of them, and only this names the caller.
    const ENV_ID = process.env.T3CODE_THREAD_ID ?? "";
    if (ENV_ID !== "" && isFile(DB)) {
      const r = rowOrNone(
        DB,
        dbRow(DB, `select ${COLUMNS} from ${THREADS} where thread_id = ? and deleted_at is null`, ENV_ID),
      );
      if (
        r !== "" &&
        (samePath(fields(r)[2] ?? "", TOP) || ledgerClaims(`${LEDGER_HOME}/${ENV_ID}/worktrees`, TOP))
      ) {
        row = r;
        fromEnv = true;
        t3Row = true;
      }
    }

    if (row === "" && isFile(DB)) {
      // A delegated child runs in its parent's worktree and never closes, so
      // when several threads share this one, the top-level thread answers
      // first (lineage.parentThreadId is unset and the id is not a `thread:`
      // child id). Two top-level threads leave nothing to choose between, and
      // a guess would close one as the other, so that refuses. Only the v2
      // file records lineage; the legacy table keeps its row order.
      //
      // A long /implement row hands its worktree to a fresh top-level thread
      // when a tool of the user's own does so (implement/scripts/handoff-note.ts).
      // The thread it retired is settled, or its title carries RETIRED_MARK,
      // and is no longer one of the threads that may be running here: T3's own
      // records say so, so no handoff note or path comparison is consulted,
      // and any other live top-level thread still makes this refuse.
      if (isV2(DB)) {
        // The live top-level threads, compared by real path: one T3 recorded
        // through a symlink to this checkout is on it too.
        const here = threadsOn(TOP, `not ${CHILD} and not ${RETIRED}`);
        if (here.length > 1)
          fail(
            `ambiguous: ${TOP} belongs to ${here.length} top-level threads; pass WORKBENCH_THREAD_ID, or run where T3 exports T3CODE_THREAD_ID`,
          );
        if (here.length === 1)
          row = rowOrNone(
            DB,
            dbRow(DB, `select ${COLUMNS} from ${THREADS} where thread_id = ? and deleted_at is null`, here[0] ?? ""),
          );
      }
      if (row === "") {
        const order = isV2(DB) ? ` order by ${CHILD}, ${RETIRED}` : "";
        const r = dbRow(
          DB,
          `select ${COLUMNS} from ${THREADS} t where worktree_path = ? and deleted_at is null${order}`,
          TOP,
        );
        row = rowOrNone(DB, r);
      }
      t3Row = row !== "";
    }

    if (row === "") {
      // Not a T3 worktree. It may still be a satellite this session created, and
      // the ledger is the only record of that — `git worktree list` knows the
      // branch but not which thread the branch belongs to.
      const hits = new Set<string>();
      if (isDir(LEDGER_HOME)) {
        for (const name of readdirSync(LEDGER_HOME).sort()) {
          const file = `${LEDGER_HOME}/${name}/worktrees`;
          if (!existsSync(file)) continue;
          let text: string;
          try {
            text = readFileSync(file, "utf8");
          } catch {
            continue;
          }
          for (const line of text.split("\n")) {
            if (line.split("\t")[0] === TOP) hits.add(file);
          }
        }
      }
      const found = [...hits].sort();
      const count = found.length;
      if (count === 0) {
        // Not T3, and no ledger claims this tree: the harness's own session.
        const TID = harnessSession(SESSIONS_HOME, LEDGER_HOME, keep);
        if (TID === null) fail(`cannot name a session for ${TOP}`);
        row = harnessRow(LEDGER_HOME, TID, true);
      } else {
        if (count > 1) fail(`ambiguous: ${TOP} is claimed by ${count} ledgers`);
        const TID = basename(dirname(found[0] ?? ""));
        if (MODE === "id" && !requireUnique) {
          process.stdout.write(`${TID}\n`);
          exit(0);
        }
        // A T3 thread's satellite reads T3's row; any other session's, its own.
        if (isFile(DB)) {
          const r = dbRow(DB, `select ${COLUMNS} from ${THREADS} where thread_id = ? and deleted_at is null`, TID);
          row = rowOrNone(DB, r);
          t3Row = row !== "";
        }
        if (row === "") row = harnessRow(LEDGER_HOME, TID, false);
      }
    }
  }

  const [F_ID = "", F_BRANCH = "", F_WORKTREE = "", F_CREATED = ""] = fields(row);
  if (requireUnique && override === "" && t3Row && !fromEnv) {
    if (!F_WORKTREE) fail("ambiguous review identity: thread has no primary worktree");
    // The handed-on threads the note names are retired, not rival executors —
    // whether this shell stands in the primary worktree or in a satellite the
    // owner adopted (its note lives with the primary worktree).
    const read = readNote(F_WORKTREE);
    const retired = "note" in read && read.note && read.note.owner === F_ID ? notOwners(read.note) : [];
    // T3's own record of retirement (settled, or RETIRED_MARK) counts too, so
    // an unreadable note cannot make the successor ambiguous.
    const count = threadsOn(
      F_WORKTREE,
      `thread_id not in (select value from json_each(?))${isV2(DB) ? ` and not ${RETIRED}` : ""}`,
      JSON.stringify(retired),
    ).length;
    if (count > 1)
      fail(
        `ambiguous: ${F_WORKTREE} belongs to ${count} threads; pass WORKBENCH_THREAD_ID from the executing task's T3 context`,
      );
  }

  switch (MODE) {
    case "id":
      process.stdout.write(`${F_ID}\n`);
      break;
    case "source":
      process.stdout.write(`${t3Row ? "t3" : "harness"}\n`);
      break;
    case "branch":
      if (F_BRANCH === "") fail(`thread ${F_ID} has no branch recorded`);
      process.stdout.write(`${F_BRANCH}\n`);
      break;
    case "worktree":
      if (F_WORKTREE === "") fail(`thread ${F_ID} has no worktree recorded`);
      process.stdout.write(`${F_WORKTREE}\n`);
      break;
    case "started": {
      if (F_CREATED === "") fail(`thread ${F_ID} has no created_at`);
      if (LOCAL !== "") {
        // The journal files by the session's START, in local time, never by the
        // close time: a session that closes after midnight would otherwise file
        // under a day it did not happen on.
        const out = localFmt(F_CREATED, LOCAL === "day");
        if (out === null) fail(`cannot parse created_at: ${F_CREATED}`);
        process.stdout.write(`${out}\n`);
      } else {
        process.stdout.write(`${F_CREATED}\n`);
      }
      break;
    }
  }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  await runToExit(main);
}

// t3-db.ts — which file is T3's state database, and how the close reads a thread from it.
//
// T3 0.0.46 moved its state from `userdata/state.sqlite` to `userdata/statev2.sqlite`.
// The new file carries a copy of the old `projection_*` tables, but T3 stopped writing
// them at the cutover; every thread since exists only in the `orchestration_v2_*`
// tables. Read the old file, or the old tables, and a thread started after the cutover
// is "not in a T3 thread", so every close refuses.
//
// What the v2 file holds:
//   - `orchestration_v2_projection_threads` holds every legacy thread with the same
//     branch, worktree path, created_at and deleted state. Branch and worktree path are
//     in `payload_json` (`$.branch`, `$.worktreePath`).
//   - `orchestration_v2_projection_messages` holds every legacy user message (the union
//     of both is the v2 count) but only part of the assistant history, so messages are
//     read from both and de-duplicated.
//   - Question prompts (`user-input.*`) were recorded on `projection_thread_activities`;
//     their v2 home, `orchestration_v2_projection_runtime_requests`, had no rows when
//     this was written, so its payload shape is unknown and an answer given after the
//     cutover is not read.
//
// peers:
//   .agents/skills/close/scripts/thread.ts        (the thread row)
//   .agents/skills/close/scripts/corrections.ts   (what the user typed)
//   .agents/skills/close/scripts/session.ts       (the whole session, re-read at close)
//   .agents/skills/close/scripts/rows-taken.ts    (the open threads)
//   .agents/skills/close/scripts/t3-db.test.ts

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isInstant } from "../../../packages/calendar-day/calendar-day.ts";
import { isFile } from "./trunk.ts";

const THREAD = join(dirname(fileURLToPath(import.meta.url)), "thread.ts");

/**
 * This shell's thread id, from `thread.ts --id`, or thread.ts's own refusal without
 * its `thread: ` prefix. The id is stdout alone: a Node 22.x writes a type-stripping
 * warning to stderr on every run, and merged in it named a thread that does not
 * exist. stderr is read only for the refusal.
 */
export function currentThread(requireUnique = false): { id: string } | { error: string } {
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", THREAD, "--id", ...(requireUnique ? ["--require-unique"] : [])],
    {
      encoding: "utf8",
      stdio: ["inherit", "pipe", "pipe"],
    },
  );
  if (r.status !== 0) {
    const err = (r.stderr ?? "").split("\n").filter((l) => l !== "");
    const why = err.filter((l) => l.startsWith("thread: ")).pop() ?? err.pop() ?? `thread.ts exited ${r.status}`;
    return { error: why.replace(/^thread: /, "") };
  }
  return { id: (r.stdout ?? "").replace(/\n+$/, "") };
}

/** Review guards need the executing task, not an arbitrary owner of its cwd.
 * Ambiguous worktrees provide no cache key until the caller supplies its
 * actual WORKBENCH_THREAD_ID. Code review separately requires a stable audit
 * owner rather than disabling its counter. Outside T3, thread.ts names the
 * harness's own session (its native id, or one generated per tree), so that
 * keys the review the same way; the native ids below are the fallback when
 * thread.ts itself cannot answer. */
export function reviewSessionId(): string {
  const thread = currentThread(true);
  if ("id" in thread) return `t3-${createHash("sha256").update(thread.id).digest("hex")}`;
  if (/ambiguous|cannot (?:read|query)/.test(thread.error)) return "";
  return process.env.CLAUDE_CODE_SESSION_ID || process.env.CLAUDE_SESSION_ID || "";
}

/** A cwd/explicit executor belonging to T3 requires explicit review roles.
 * An unreadable or shared T3 context is not permission to disable guards. */
export function inT3ReviewContext(): boolean {
  if (!isFile(t3Database(process.env.T3CODE_HOME || `${process.env.HOME}/.t3`))) return false;
  const thread = currentThread(true);
  if (!("id" in thread)) return !/not in a T3 thread|in no ledger/.test(thread.error);
  // A named session is T3's only when its row is T3's: a native harness session
  // on a machine that also runs T3 owes no T3 writing thread. A lookup that
  // fails keeps the guard (v9.2.0 review).
  const s = spawnSync(process.execPath, ["--experimental-strip-types", THREAD, "--source"], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  });
  return s.status !== 0 || (s.stdout ?? "").trim() === "t3";
}

/** Drivers that run other companies' models: the run's model names the writer. */
const HOST_DRIVER = /^(?:cursor|opencode)(?:[-_].*)?$/;

/** The company a provider or driver name belongs to, or null for a host driver or an unknown name. */
function companyOfProvider(provider: string): string | null {
  const name = provider.toLowerCase();
  if (/^claude(?:agent|[-_].*)?$/.test(name)) return "claude";
  if (/^codex(?:[-_].*)?$/.test(name)) return "codex";
  if (/^grok(?:build|[-_].*)?$/.test(name)) return "grok";
  if (/^(?:antigravity|gemini)(?:[-_].*)?$/.test(name)) return "gemini";
  return null;
}

/** The company whose model a run named (`grok-4.7`, `local-qwen/qwen3.8:27b`), or null. */
function companyOfModel(model: string): string | null {
  const name = model.toLowerCase().replace(/^[^/]*\//, "");
  if (/^grok-/.test(name)) return "grok";
  if (/^claude-/.test(name)) return "claude";
  if (/^gpt-/.test(name)) return "codex";
  if (/^gemini-/.test(name)) return "gemini";
  if (/^qwen/.test(name)) return "qwen";
  return null;
}

/** Conservative provenance: providers recorded for the ORIGINAL writing
 * thread, including run history when transient session records are absent.
 * The thread running the review passes that thread explicitly; its own
 * provider is not the author unless it wrote or fixed the artifact. This records participants, not byte-level authorship. */
export function recordedReviewAuthors(authorThreadId?: string): { vendors: string[] } | { error: string } {
  const dbPath = t3Database(process.env.T3CODE_HOME || `${process.env.HOME}/.t3`);
  if (!isFile(dbPath)) return authorThreadId ? { error: "writing-thread database unavailable" } : { vendors: [] };
  const id = authorThreadId;
  if (!id)
    return inT3ReviewContext()
      ? { error: "POLICY_CHAIN_AUTHOR_THREAD_ID is required in T3; the executing task is not inferred as the writer" }
      : { vendors: [] };
  const child = spawnSync(
    process.execPath,
    [
      "--experimental-sqlite",
      "--disable-warning=ExperimentalWarning",
      "--input-type=module",
      "-e",
      `
    import {DatabaseSync} from 'node:sqlite';
    const [file,id,v2]=process.argv.slice(1); const db=new DatabaseSync(file,{readOnly:true});
    const tables=v2==='true'
      ? ['orchestration_v2_projection_provider_sessions','orchestration_v2_projection_provider_threads','orchestration_v2_projection_runs']
      : ['projection_thread_sessions'];
    const rows=[];
    for (const table of tables) {
      const cols=db.prepare('pragma table_info('+table+')').all().map(c=>c.name);
      if (cols.length===0) continue;
      const raw=v2==='true'?'provider':'provider_name';
      const threads=table==='orchestration_v2_projection_provider_threads';
      const column=threads?"nullif(driver,'')"
        : v2==='true'&&cols.includes('driver')?"coalesce(nullif(driver,''),provider)":raw;
      const instance=cols.includes('provider_instance_id')?"coalesce(nullif(provider_instance_id,''),"+raw+")":raw;
      const model=cols.includes('model')?'model'
        : cols.includes('payload_json')?"case when json_valid(payload_json) then json_extract(payload_json,'$.modelSelection.model') end":'null';
      const source=table==='orchestration_v2_projection_runs'?"'run'":threads?"'thread'":"'session'";
      rows.push(...db.prepare('select distinct '+column+' as provider, '+instance+' as instance, '+model+' as model, '+source+' as source from '+table+' where thread_id=?').all(id));
    }
    console.log(JSON.stringify(rows));
    db.close();
  `,
      dbPath,
      id,
      String(isV2(dbPath)),
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (child.status !== 0) return { error: "cannot read writing-thread provider records" };
  const parsed = jsonRows(child.stdout);
  if (parsed === null) return { error: "cannot read writing-thread provider records: the query answered no JSON rows" };
  const rows = parsed as {
    provider: string | null;
    instance: string | null;
    model: unknown;
    source: "run" | "session" | "thread";
  }[];
  // A provider-thread row only names the driver behind a recorded run; on its
  // own it is not a record that anyone wrote.
  const threadDrivers = rows.filter((row) => row.source === "thread");
  const writers = rows.filter((row) => row.source !== "thread");
  if (writers.length === 0) return { error: "no provider recorded for original writing thread" };
  const vendors = new Set<string>();
  // A row that names its model is that model's company, whatever its instance
  // is called: a host driver (Cursor, OpenCode) runs other companies' models,
  // and an instance name is chosen by hand. A row with no model goes by its
  // instance's recorded driver (a session row's, else a provider-thread row's
  // non-empty driver), else by its own name. A host driver's session row with
  // no model is settled only by a run of the same instance that names one; a
  // host run that names none is refused, so one known run cannot hide an
  // unknown one.
  const driverOf = new Map<string, string>();
  for (const row of [...writers.filter((r) => r.source === "session"), ...threadDrivers]) {
    if (typeof row.provider !== "string" || row.provider.trim() === "") continue;
    const instance = typeof row.instance === "string" && row.instance !== "" ? row.instance : row.provider;
    if (!driverOf.has(instance)) driverOf.set(instance, row.provider);
  }
  const unknown = (name: string) =>
    HOST_DRIVER.test(name.toLowerCase())
      ? { error: `writing provider ${name} records no model, so its company is unknown` }
      : { error: `unrecognized writing provider ${name}` };
  const modelled = new Set<string>();
  const unmodelled: { name: string; instance: string }[] = [];
  for (const row of writers) {
    if (typeof row.provider !== "string" || row.provider.trim() === "")
      return { error: "empty writing provider record" };
    const instance = typeof row.instance === "string" && row.instance !== "" ? row.instance : row.provider;
    if (typeof row.model === "string" && row.model.trim() !== "") {
      const byModel = companyOfModel(row.model);
      if (!byModel) return { error: `unrecognized writing provider ${row.provider} running model ${row.model}` };
      vendors.add(byModel);
      modelled.add(instance);
      continue;
    }
    const name = driverOf.get(instance) ?? row.provider;
    if (HOST_DRIVER.test(name.toLowerCase())) {
      if (row.source === "session") unmodelled.push({ name, instance });
      else return { error: `writing provider ${row.provider} records no model, so its company is unknown` };
      continue;
    }
    const byName = companyOfProvider(name);
    if (!byName) return unknown(row.provider);
    vendors.add(byName);
  }
  for (const row of unmodelled) if (!modelled.has(row.instance)) return unknown(row.name);
  return { vendors: [...vendors] };
}

/**
 * Rows of one read-only query against T3's v2 database, run in a child `node` so
 * that a caller started as `node x.ts` prints no SQLite warning (the pattern
 * `recordedReviewAuthors` uses). `missing` when there is no v2 file to read.
 * A child still running after `timeoutMs` is killed and reads as an error.
 * T3_DB_TEST_STALL_MS (suites only) holds the child that long before it reads.
 */
function queryV2(
  timeoutMs: number,
  sql: string,
  ...params: string[]
): { rows: Record<string, unknown>[] } | "missing" | { error: string } {
  const dbPath = t3Database(process.env.T3CODE_HOME || `${process.env.HOME}/.t3`);
  if (!isFile(dbPath)) return "missing";
  if (!isV2(dbPath)) return { rows: [] };
  const child = spawnSync(
    process.execPath,
    [
      "--disable-warning=ExperimentalWarning",
      "--input-type=module",
      "-e",
      `
    import {DatabaseSync} from 'node:sqlite';
    const stall=Number(process.env.T3_DB_TEST_STALL_MS||0);
    if (stall>0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,stall);
    const [file,sql,...params]=process.argv.slice(1); const db=new DatabaseSync(file,{readOnly:true});
    console.log(JSON.stringify(db.prepare(sql).all(...params)));
    db.close();
  `,
      dbPath,
      sql,
      ...params,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs },
  );
  if (child.error || child.signal) return { error: `cannot read ${dbPath}: no answer within ${timeoutMs} ms` };
  if (child.status !== 0) {
    const why = (child.stderr ?? "").split("\n").find((l) => /Error/.test(l)) ?? `exit ${child.status}`;
    return { error: `cannot read ${dbPath}: ${why.trim()}` };
  }
  const rows = jsonRows(child.stdout);
  if (rows === null) return { error: `cannot read ${dbPath}: the query answered no JSON rows` };
  return { rows: rows as Record<string, unknown>[] };
}

/**
 * The rows a query child printed, or null when its stdout is not a JSON array.
 * A child can exit 0 with nothing usable on stdout (a preload that exits early,
 * a sandbox that drops output), and a bare
 * JSON.parse there threw past every caller's error shape.
 */
function jsonRows(stdout: string | null | undefined): unknown[] | null {
  try {
    const rows: unknown = JSON.parse(stdout ?? "");
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

/** A payload_json field, NULL for a malformed payload rather than failing the query. */
const payloadField = (path: string): string =>
  `(case when json_valid(payload_json) then json_extract(payload_json, '${path}') end)`;

/**
 * The session lookup's budget. It runs inside the end-of-turn hook, which
 * the wrapper stops at 10 s, after thread.ts has had up to 5 s; a stalled
 * lookup must leave time for the check it falls back to.
 */
export const SESSION_LOOKUP_MS = 2_000;

/** T3 assigns one run per user turn. A harness session spans many turns. */
export function activeRunId(threadId: string): string {
  const r = queryV2(
    SESSION_LOOKUP_MS,
    `select run_id from main.orchestration_v2_projection_runs
     where thread_id = ? and status in ('running','waiting') limit 2`,
    threadId,
  );
  if (r === "missing") throw new Error("no T3 database");
  if ("error" in r) throw new Error(r.error);
  const id = r.rows[0]?.run_id;
  if (r.rows.length !== 1 || typeof id !== "string" || !id) throw new Error("cannot identify one active T3 run");
  return id;
}

/** Run statuses that are over. */
const OVER = "('completed','interrupted','failed','cancelled','rolled_back')";

/**
 * Whether the thread stands between two turns: T3 lists its turns and every
 * one is over. Null when T3 lists none (the legacy database, or no database),
 * and an error when the database cannot be read.
 */
export function betweenTurns(threadId: string): boolean | null | { error: string } {
  const r = queryV2(
    SESSION_LOOKUP_MS,
    `select count(*) as turns, coalesce(sum(status not in ${OVER}), 0) as live
     from main.orchestration_v2_projection_runs where thread_id = ?`,
    threadId,
  );
  if (r === "missing") return null;
  if ("error" in r) return r;
  const { turns, live } = r.rows[0] ?? {};
  return Number(turns) === 0 ? null : Number(live) === 0;
}

/**
 * The T3 thread a harness session belongs to: T3
 * records the harness's own session id — the Stop payload's `session_id` /
 * `sessionId` — as `nativeThreadRef.nativeId` on the provider thread of the T3
 * thread it runs (read live 2026-11-04 for Claude Code and Codex). Null for an
 * empty or unknown id, no database, or the legacy file; an error for a database
 * it cannot read or an id two threads claim.
 */
export function sessionThread(nativeId: string): string | null | { error: string } {
  if (!nativeId) return null;
  const r = queryV2(
    SESSION_LOOKUP_MS,
    `select distinct thread_id from main.orchestration_v2_projection_provider_threads
     where ${payloadField("$.nativeThreadRef.nativeId")} = ? order by thread_id`,
    nativeId,
  );
  if (r === "missing") return null;
  if ("error" in r) return r;
  const ids = r.rows.map((row) => String(row.thread_id));
  if (ids.length > 1) return { error: `session ${nativeId} is recorded on ${ids.length} threads: ${ids.join(", ")}` };
  return ids[0] ?? null;
}

export interface Helper {
  title: string;
  status: string;
  delivery: string | null;
  origin: string;
}

/** Statuses after which a helper does no more work. */
const HELPER_DONE = new Set(["completed", "failed", "cancelled", "interrupted"]);
/** Delivery states in which its result has reached the parent. */
const HELPER_DELIVERED = new Set(["delivered", "acknowledged", "disposed"]);
/**
 * A parent turn holds a result handed to it once it has started — its
 * `startedAt` is set, whatever status it is in now (running, waiting, ended)
 * — except a turn rolled back, which may have taken the result with it. A
 * turn cancelled, failed or interrupted before it started never read it; a queued one has no `startedAt` yet.
 */
const UNDONE_TURN = new Set(["rolled_back"]);

/**
 * The helpers of a thread whose result has not reached it yet, oldest first
 * — what a landing waits for. A helper is a T3
 * child of the thread: delegated through T3 (`app_owned`) or started by the
 * harness's own subagent tool (`provider_native`). It has reported back once
 * its status is done AND its delivery state, when T3 sets one, is delivered;
 * a native subagent has none, because T3 does not deliver it. A status or
 * delivery state not named here counts as not reported back, so one T3 adds
 * later cannot slip a close past a live helper.
 *
 * `claimed` is a result T3 has attached to a parent turn that has not ended:
 * the message that starts that turn names the helper in
 * `delegatedCompletion.taskIds`, and the state moves on only when the turn
 * ends. The result can be in the parent's context while its state still reads
 * `claimed`, as long as the handing turn is running or queued. So a
 * `claimed` result counts as reported back once its handing turn has started
 * (a `startedAt`, and not rolled back — UNDONE_TURN): refusing it would refuse the close of the very turn that
 * read the result, and nothing would prompt a second close. One whose turn is
 * still queued, or with no handing message, has not reached the parent.
 * Empty on the legacy file; an error for no database or one it cannot read.
 */
export function unfinishedHelpers(threadId: string): { helpers: Helper[] } | { error: string } {
  const r = queryV2(
    10_000,
    `select ${payloadField("$.title")} as title, s.status, s.completion_delivery_state as delivery, s.origin,
       (select case when json_valid(r.payload_json) and json_extract(r.payload_json, '$.startedAt') is not null
                    then r.status end
          from main.orchestration_v2_projection_messages m
          join main.orchestration_v2_projection_runs r on r.run_id = m.run_id,
          json_each(case when json_valid(m.payload_json) then m.payload_json else '{}' end,
                    '$.delegatedCompletion.taskIds') j
        where m.thread_id = s.thread_id and j.value = s.subagent_id
        order by m.created_at desc limit 1) as handed
     from main.orchestration_v2_projection_subagents s where s.thread_id = ? order by s.started_at, s.subagent_id`,
    threadId,
  );
  if (r === "missing") return { error: "no T3 database" };
  if ("error" in r) return r;
  const helpers: Helper[] = [];
  for (const row of r.rows) {
    const status = String(row.status ?? "");
    const delivery = row.delivery == null ? null : String(row.delivery);
    const reached =
      delivery === null ||
      HELPER_DELIVERED.has(delivery) ||
      (delivery === "claimed" && typeof row.handed === "string" && !UNDONE_TURN.has(row.handed));
    if (HELPER_DONE.has(status) && reached) continue;
    helpers.push({
      title: row.title == null ? "" : String(row.title),
      status,
      delivery,
      origin: String(row.origin ?? ""),
    });
  }
  return { helpers };
}

/** The context size past which a long thread is worth handing to a fresh one. */
export const CONTEXT_LIMIT = 400_000;

/**
 * A thread's context size now: `tokenUsage.usedTokens`
 * of its LATEST provider turn, running or ended. That field is the context the
 * provider holds, distinct from the turn's billable input and output.
 *
 * Latest is by run ordinal, then attempt, then provider-turn ordinal: a
 * provider ordinal counts within one provider thread only, so after an account
 * switch the newer run's first turn has a LOWER ordinal than the old run's
 * last. Missing, malformed or non-numeric on that
 * latest turn is `none` — never a fall back to an older reading, which would
 * hand off a thread that has just compacted. An unreadable database is an error.
 */
export function latestContext(
  threadId: string,
): { used: number; status: string } | { none: string } | { error: string } {
  const r = queryV2(
    10_000,
    `select pt.status as status,
       case when json_valid(pt.payload_json) then json_type(pt.payload_json, '$.tokenUsage.usedTokens') end as kind,
       case when json_valid(pt.payload_json) then json_extract(pt.payload_json, '$.tokenUsage.usedTokens') end as used
     from main.orchestration_v2_projection_provider_turns pt
     left join main.orchestration_v2_projection_run_attempts a on a.attempt_id = pt.run_attempt_id
     left join main.orchestration_v2_projection_runs r on r.run_id = a.run_id
     where pt.thread_id = ?
     order by r.ordinal is null, r.ordinal desc, a.attempt_ordinal desc, pt.ordinal desc
     limit 1`,
    threadId,
  );
  if (r === "missing") return { error: "no T3 database" };
  if ("error" in r) return r;
  const row = r.rows[0];
  if (!row) return { none: "no provider turn recorded" };
  const status = String(row.status ?? "");
  if (row.kind == null) return { none: `the latest provider turn (${status}) has no usedTokens` };
  const used = row.used;
  if ((row.kind !== "integer" && row.kind !== "real") || typeof used !== "number" || !Number.isFinite(used) || used < 0)
    return { none: `the latest provider turn's usedTokens is not a token count: ${JSON.stringify(used)}` };
  return { used, status };
}

/** What the handoff reads about one thread. `payload` is the thread's payload_json. */
export interface ThreadFacts {
  id: string;
  title: string;
  createdAt: string;
  deleted: boolean;
  payload: Record<string, unknown>;
  /** The first message someone or a script typed (not an agent's notice), or null. */
  firstTyped: string | null;
  /** The latest run's provider (`claudeAgent`, `codex`), or null before a run. */
  provider: string | null;
}

/** One thread's record, first typed message and provider; null when T3 has no such thread. */
export function threadFacts(threadId: string): ThreadFacts | null | { error: string } {
  const t = queryV2(
    10_000,
    `select thread_id, title, created_at, deleted_at, payload_json from main.orchestration_v2_projection_threads where thread_id = ?`,
    threadId,
  );
  if (t === "missing") return { error: "no T3 database" };
  if ("error" in t) return t;
  const row = t.rows[0];
  if (!row) return null;
  let payload: Record<string, unknown>;
  try {
    const p = JSON.parse(String(row.payload_json ?? ""));
    if (p === null || typeof p !== "object") throw new Error("not an object");
    payload = p;
  } catch {
    return { error: `thread ${threadId}: payload_json is not a JSON object` };
  }
  const m = queryV2(
    10_000,
    `select ${payloadField("$.text")} as text from main.orchestration_v2_projection_messages
     where thread_id = ? and role = 'user' and coalesce(${payloadField("$.createdBy")}, 'user') <> 'agent'
     order by created_at limit 1`,
    threadId,
  );
  if (m === "missing" || "error" in m) return m === "missing" ? { error: "no T3 database" } : m;
  const run = queryV2(
    10_000,
    `select provider from main.orchestration_v2_projection_runs where thread_id = ? order by ordinal desc limit 1`,
    threadId,
  );
  if (run === "missing" || "error" in run) return run === "missing" ? { error: "no T3 database" } : run;
  const first = m.rows[0]?.text;
  const provider = run.rows[0]?.provider;
  return {
    id: String(row.thread_id),
    title: String(row.title ?? ""),
    createdAt: String(row.created_at ?? ""),
    deleted: row.deleted_at != null || payload.deletedAt != null,
    payload,
    firstTyped: typeof first === "string" ? first : null,
    provider: typeof provider === "string" && provider !== "" ? provider : null,
  };
}

/**
 * Node 22 and 24 print `ExperimentalWarning: SQLite is an experimental feature` on
 * stderr when node:sqlite loads, and callers read these programs as `2>&1` — a
 * reader may parse corrections.ts's window mode as JSON. A program
 * started as `node x.ts` cannot pass itself `--disable-warning=ExperimentalWarning`,
 * so node:sqlite is loaded only after this filter drops that one warning and hands
 * every other warning to the listeners Node installed.
 */
export function silenceSqliteWarning(): void {
  const listeners = process.listeners("warning");
  process.removeAllListeners("warning");
  process.on("warning", (w) => {
    if (w.name === "ExperimentalWarning" && /\bSQLite\b/.test(w.message)) return;
    for (const l of listeners) l.call(process, w);
  });
}

/**
 * node:sqlite, loaded in this process, warning silenced. Node 22.5–22.12 have it
 * only behind --experimental-sqlite, which a program started as `node x.ts`
 * cannot pass itself; there the program `script` (the caller's own file) runs
 * once more with the flag, same arguments, same environment, and this process
 * exits as that run does. Every later Node loads it unflagged, so this is the
 * only path on them.
 */
export async function loadSqlite(script: string): Promise<typeof import("node:sqlite")> {
  silenceSqliteWarning();
  try {
    return await import("node:sqlite");
  } catch (e) {
    if (process.execArgv.includes("--experimental-sqlite")) throw e;
    const r = spawnSync(
      process.execPath,
      ["--experimental-sqlite", "--disable-warning=ExperimentalWarning", ...process.execArgv, script, ...process.argv.slice(2)],
      { stdio: "inherit" },
    );
    process.exit(r.status ?? 2);
  }
}

/** The database T3 is writing now: statev2.sqlite when it exists, else the legacy file. */
export function t3Database(t3Home: string): string {
  const v2 = `${t3Home}/userdata/statev2.sqlite`;
  return isFile(v2) ? v2 : `${t3Home}/userdata/state.sqlite`;
}

/** Whether `dbPath` is the v2 file, whose live thread tables are `orchestration_v2_*`. */
export function isV2(dbPath: string): boolean {
  return dbPath.endsWith("/statev2.sqlite");
}

/**
 * A FROM source with the legacy `projection_threads` columns the close reads —
 * thread_id, title, branch, worktree_path, created_at, deleted_at — for either file.
 */
export function threadsSource(dbPath: string): string {
  if (!isV2(dbPath)) return "projection_threads";
  return `(select thread_id, title,
    json_extract(payload_json, '$.branch') as branch,
    json_extract(payload_json, '$.worktreePath') as worktree_path,
    created_at, deleted_at
    from main.orchestration_v2_projection_threads)`;
}

export interface OpenThread {
  id: string;
  title: string;
  worktreePath: string;
}

/** An open top-level session, with or without a worktree. */
export interface OpenSession {
  id: string;
  title: string;
  worktreePath: string | null;
  branch: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A settled top-level session. `settledAt` is
 *  null on one settled by an override alone. */
export interface SettledSession extends OpenSession {
  settledAt: string | null;
}

/**
 * Every top-level session that is not deleted or archived (all in
 * `payload_json`; `deleted_at` is also a column), and not a child task, with
 * whether it is settled — `settledAt` or a `settled` override, as T3 itself
 * counts it, unless an `active` override says the user unsettled it, as
 * `threadSettled` reads it. `openSessions` and `settledSessions` split it.
 *
 * A child task shares its parent's worktree and is never settled, so children can
 * be nearly every unsettled thread with a worktree. T3 marks one with
 * `lineage.parentThreadId` (`lineage` is itself a JSON string); a child also
 * has a `thread:` id, which is the test for a row with no lineage.
 * Parsed here rather than with json_extract: one malformed payload would fail
 * the whole query, and it should cost only its own row, through `warn`.
 */
function topLevelSessions(
  db: { prepare(sql: string): { all(): unknown[] } },
  warn: (msg: string) => void,
): (SettledSession & { settled: boolean })[] {
  const rows = db
    .prepare(
      `select thread_id, title, created_at, payload_json from main.orchestration_v2_projection_threads
       where deleted_at is null order by created_at, thread_id`,
    )
    .all() as { thread_id: string; title: string | null; created_at: string | null; payload_json: string | null }[];
  const out: (SettledSession & { settled: boolean })[] = [];
  for (const r of rows) {
    let p: Record<string, unknown>;
    try {
      p = JSON.parse(r.payload_json ?? "");
      if (p === null || typeof p !== "object") throw new Error("not an object");
    } catch {
      warn(`thread ${r.thread_id}: payload_json is not a JSON object — skipped`);
      continue;
    }
    if (p.deletedAt != null || p.archivedAt != null) continue;
    let lineage: unknown = p.lineage;
    if (typeof lineage === "string") {
      try {
        lineage = JSON.parse(lineage);
      } catch {
        lineage = undefined;
      }
    }
    const isChild =
      lineage !== null && typeof lineage === "object"
        ? (lineage as { parentThreadId?: unknown }).parentThreadId != null
        : r.thread_id.startsWith("thread:");
    if (isChild) continue;
    const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
    out.push({
      id: r.thread_id,
      title: r.title ?? "",
      worktreePath: str(p.worktreePath),
      branch: str(p.branch),
      createdAt: str(p.createdAt) ?? r.created_at ?? "",
      updatedAt: str(p.updatedAt) ?? str(p.createdAt) ?? r.created_at ?? "",
      settledAt: str(p.settledAt),
      // Settled as threadSettled reads it, on the raw values: a settledAt of
      // any type counts, as the filter before settledSessions counted it.
      settled: p.settledOverride !== "active" && (p.settledAt != null || p.settledOverride === "settled"),
    });
  }
  return out;
}

/**
 * Every session the user has open: `topLevelSessions` that are not settled. With
 * or without a worktree — `openThreads` narrows to those with one.
 */
export function openSessions(
  db: { prepare(sql: string): { all(): unknown[] } },
  warn: (msg: string) => void = () => {},
): OpenSession[] {
  return sessionsBySettlement(db, warn).open;
}

/**
 * Every session the user settled that is not archived or deleted, newest settled
 * first (`settledAt`, else its last update for one settled by an override
 * alone).
 */
export function settledSessions(
  db: { prepare(sql: string): { all(): unknown[] } },
  warn: (msg: string) => void = () => {},
): SettledSession[] {
  return sessionsBySettlement(db, warn).settled;
}

/**
 * `openSessions` and `settledSessions` from ONE query, so a session that
 * settles or comes back while they are read is in exactly one of them: two
 * reads a moment apart could miss it, or count it twice.
 */
export function sessionsBySettlement(
  db: { prepare(sql: string): { all(): unknown[] } },
  warn: (msg: string) => void = () => {},
): { open: OpenSession[]; settled: SettledSession[] } {
  const all = topLevelSessions(db, warn);
  const when = (s: SettledSession): string => s.settledAt ?? s.updatedAt;
  return {
    open: all.flatMap(({ settled, settledAt: _at, ...s }) => (settled ? [] : [s])),
    settled: all.flatMap(({ settled, ...s }) => (settled ? [s] : [])).sort((a, b) => when(b).localeCompare(when(a))),
  };
}

/**
 * The threads the user has open with a worktree: `openSessions` narrowed to
 * those with one. Read by rows-taken.ts, which asks each one's worktree what
 * it is building.
 */
export function openThreads(
  db: { prepare(sql: string): { all(): unknown[] } },
  warn: (msg: string) => void = () => {},
): OpenThread[] {
  return openSessions(db, warn).flatMap((s) =>
    s.worktreePath === null ? [] : [{ id: s.id, title: s.title, worktreePath: s.worktreePath }],
  );
}

/** A thread that names a worktree, deleted or not, with what a cleanup decides on. */
export interface WorktreeThread {
  id: string;
  title: string;
  projectId: string | null;
  worktreePath: string;
  branch: string | null;
  createdAt: string;
  updatedAt: string;
  settledAt: string | null;
  /** T3's hand override: "settled", "active" (unsettled by hand), or null. */
  settledOverride: string | null;
  archivedAt: string | null;
  /** The `deleted_at` column, else the payload's `deletedAt`. */
  deletedAt: string | null;
  /** `lineage.parentThreadId`: set on a child task, null on a top-level thread. */
  parentThreadId: string | null;
}

/** Settled the way T3 counts it — `settledAt` or a `settled` override — unless
 *  unsettled again by hand (`settledOverride: "active"`). Archived is not settled. */
export function threadSettled(t: Pick<WorktreeThread, "settledAt" | "settledOverride">): boolean {
  if (t.settledOverride === "active") return false;
  return t.settledAt !== null || t.settledOverride === "settled";
}

/**
 * Every thread with a worktree, deleted ones included, oldest first, for the
 * rule a cleanup of leftover copies needs: a copy is removable only when EVERY
 * thread naming it — successors a handoff
 * opened on the same copy, and child tasks, which name their parent's copy —
 * is settled or deleted. A row whose payload, worktree path or lineage cannot
 * be read is left out through `warn`; leaving it out could hide an open thread
 * from that rule, so a caller that removes anything must stop on any warning.
 */
export function worktreeThreads(
  db: { prepare(sql: string): { all(): unknown[] } },
  warn: (msg: string) => void = () => {},
): WorktreeThread[] {
  const rows = db
    .prepare(
      `select thread_id, project_id, title, created_at, deleted_at, payload_json
       from main.orchestration_v2_projection_threads order by created_at, thread_id`,
    )
    .all() as {
    thread_id: string;
    project_id: string | null;
    title: string | null;
    created_at: string | null;
    deleted_at: string | null;
    payload_json: string | null;
  }[];
  const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
  const out: WorktreeThread[] = [];
  for (const r of rows) {
    let p: Record<string, unknown>;
    try {
      p = JSON.parse(r.payload_json ?? "");
      if (p === null || typeof p !== "object") throw new Error("not an object");
    } catch {
      warn(`thread ${r.thread_id}: payload_json is not a JSON object — skipped`);
      continue;
    }
    if (p.worktreePath === null || p.worktreePath === undefined) continue;
    const worktreePath = str(p.worktreePath);
    if (worktreePath === null) {
      warn(`thread ${r.thread_id}: worktreePath is not a path (${JSON.stringify(p.worktreePath)}) — skipped`);
      continue;
    }
    let lineage: unknown = p.lineage;
    if (typeof lineage === "string") {
      try {
        lineage = JSON.parse(lineage);
      } catch {
        warn(`thread ${r.thread_id}: lineage is not JSON — skipped`);
        continue;
      }
    }
    const parentThreadId =
      lineage !== null && typeof lineage === "object"
        ? str((lineage as { parentThreadId?: unknown }).parentThreadId)
        : null;
    // Every time a cleanup decides on must be a real instant, checked on the
    // value as stored: a number, an empty string or "2026-02-30" (which
    // Date.parse reads as March 2) makes the row malformed, never "no time".
    // Absent or null means not set.
    const raw: Record<string, unknown> = {
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      settledAt: p.settledAt,
      archivedAt: p.archivedAt,
      deletedAt: p.deletedAt,
      deleted_at: r.deleted_at,
    };
    const bad = Object.entries(raw).filter(([, v]) => v !== undefined && v !== null && !isInstant(v));
    if (bad.length > 0) {
      warn(
        `thread ${r.thread_id}: ${bad.map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(", ")} is not a time — skipped`,
      );
      continue;
    }
    const times = {
      createdAt: str(p.createdAt) ?? r.created_at ?? "",
      updatedAt: str(p.updatedAt) ?? str(p.createdAt) ?? r.created_at ?? "",
      settledAt: str(p.settledAt),
      archivedAt: str(p.archivedAt),
      deletedAt: str(r.deleted_at) ?? str(p.deletedAt),
    };
    // The times a fallback supplied (the created_at column) are checked as well.
    const unset = (["createdAt", "updatedAt"] as const).filter((k) => !isInstant(times[k]));
    if (unset.length > 0) {
      warn(
        `thread ${r.thread_id}: ${unset.map((k) => `${k} ${JSON.stringify(times[k])}`).join(", ")} is not a time — skipped`,
      );
      continue;
    }
    out.push({
      id: r.thread_id,
      title: r.title ?? "",
      projectId: str(r.project_id) ?? str(p.projectId),
      worktreePath,
      branch: str(p.branch),
      createdAt: times.createdAt,
      updatedAt: times.updatedAt,
      settledAt: times.settledAt,
      settledOverride: str(p.settledOverride),
      archivedAt: times.archivedAt,
      deletedAt: times.deletedAt,
      parentThreadId,
    });
  }
  return out;
}

/**
 * The `orchestration_v2_projection_turn_items` types that are tool calls. T3 writes no
 * `projection_thread_activities` row after the cutover; from then on a tool call is a
 * turn item instead, and no turn item predates the cutover, so the two sources never
 * overlap. Its payload is the turn item's own shape — `input`, `output`,
 * `toolName`, `fileName`, `diffStr` — not the legacy `itemType`/`data` one, so a reader
 * tells them apart by `$.type`.
 */
const V2_TOOL_TYPES = "'command_execution', 'dynamic_tool', 'file_change', 'web_search', 'subagent'";

/** The table names in a database's `main` schema — what `legacyViews` may union. */
export function mainTables(db: { prepare(sql: string): { all(): unknown[] } }): Set<string> {
  const rows = db.prepare("select name from main.sqlite_master where type = 'table'").all();
  return new Set(rows.map((r) => String((r as { name: unknown }).name)));
}

/**
 * On the v2 file, TEMP views that shadow the legacy table names with live data, so a
 * reader's queries stay as written. SQLite resolves an unqualified name in `temp`
 * before `main`, and a read-only connection may still create temp objects.
 * Empty on the legacy file.
 *
 * A frozen legacy table is unioned only when `tables` (from `mainTables`) still holds
 * it. T3 0.1.1-nightly.20261018 dropped `projection_thread_activities`, and a view
 * naming a missing table fails when it is read: every close's corrections step died
 * with "no such table" that night. `tables` is required so no caller can skip the check.
 * A role-user v2 message an agent created (`createdBy: "agent"` — T3's restart notice,
 * a background-task notice, a subagent's prompt) is not something anyone typed, and is
 * left out. Assistant messages are `createdBy: "agent"` too, and stay: they are what a
 * turn answers (`reply_to`).
 * `source` is the message's `creationSource`: "web" or "mobile" for what the user typed in the
 * app, "server" for what our own scripts sent (T3 stamps those `createdBy: "user"` too),
 * null on the legacy file. Only the corrections reader filters on it; a thread
 * transcript keeps a script's opening prompt, because it is what the thread answered.
 * Every live select names its columns, because with the legacy branch gone it is the
 * first select of its union, and the view takes its column names from it.
 */
export function legacyViews(dbPath: string, tables: ReadonlySet<string>): string {
  if (!isV2(dbPath)) return "";
  const legacy = (name: string, select: string): string[] => (tables.has(name) ? [`${select} from main.${name}`] : []);
  const view = (name: string, parts: string[], joiner: string): string =>
    `create temp view ${name} as\n  ${parts.join(`\n  ${joiner}\n  `)};`;
  // The question answers before the cutover were on the legacy activities table. When
  // T3 has dropped the v2 file's copy, they are still in the frozen `state.sqlite`
  // beside it, attached read-only (the connection's own flags) and read from there.
  const frozen = `${dirname(dbPath)}/state.sqlite`;
  const attachFrozen = !tables.has("projection_thread_activities") && isFile(frozen);
  const activities = attachFrozen
    ? ["select thread_id, kind, payload_json, created_at from t3_legacy.projection_thread_activities"]
    : legacy("projection_thread_activities", "select thread_id, kind, payload_json, created_at");
  return `${attachFrozen ? `\nattach database '${frozen.replaceAll("'", "''")}' as t3_legacy;` : ""}
create temp view projection_threads as select * from ${threadsSource(dbPath)};
${view(
  "projection_thread_messages",
  [
    ...legacy("projection_thread_messages", "select thread_id, role, text, created_at, null as source"),
    "select thread_id, role, json_extract(payload_json, '$.text') as text, created_at, json_extract(payload_json, '$.creationSource') as source\n  from main.orchestration_v2_projection_messages\n  where not (role = 'user' and coalesce(json_extract(payload_json, '$.createdBy'), 'user') = 'agent')",
  ],
  "union",
)}
${view(
  "projection_thread_sessions",
  [
    ...legacy("projection_thread_sessions", "select thread_id, provider_name"),
    ...legacy("orchestration_v2_projection_provider_sessions", "select thread_id, provider as provider_name"),
    ...legacy("orchestration_v2_projection_runs", "select thread_id, provider as provider_name"),
  ],
  "union",
)}
${view(
  "projection_thread_activities",
  [
    ...activities,
    `select thread_id, 'tool.completed' as kind, payload_json,
    coalesce(json_extract(payload_json, '$.startedAt'), updated_at) as created_at
  from main.orchestration_v2_projection_turn_items
  where type in (${V2_TOOL_TYPES}) and status in ('completed', 'failed')`,
  ],
  "union all",
)}
`;
}

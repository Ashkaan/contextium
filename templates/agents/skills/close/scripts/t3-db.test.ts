// t3-db.test.ts — which T3 database file is chosen, and what the v2 views return.
//
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/t3-db.test.ts
//
// The programs that use this module are tested as programs in thread.test.ts and
// corrections.test.ts; this covers the module's own edges on a throwaway T3 home.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// node:sqlite through a child Node that has it (tests/sqlite-child.ts): on
// Node 22.5–22.12 it loads only behind a flag this suite cannot give itself.
import { DatabaseSync } from "./tests/sqlite-child.ts";
import { after, test } from "node:test";
import {
  legacyViews,
  mainTables,
  openSessions,
  openThreads,
  sessionsBySettlement,
  settledSessions,
  t3Database,
  threadsSource,
  reviewSessionId,
  recordedReviewAuthors,
  inT3ReviewContext,
  latestContext,
  activeRunId,
  sessionThread,
  threadFacts,
  unfinishedHelpers,
  threadSettled,
  worktreeThreads,
} from "./t3-db.ts";

const TMP = mkdtempSync(join(tmpdir(), "t3-db-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

test("review ids prefer resolved T3 context, isolate explicit children and refuse ambiguous cwd identity", () => {
  const t3 = join(TMP, "review-ids");
  mkdirSync(join(t3, "userdata"), { recursive: true });
  const db = new DatabaseSync(join(t3, "userdata/state.sqlite"));
  db.exec(
    "create table projection_threads(thread_id text,branch text,worktree_path text,created_at text,deleted_at text)",
  );
  const env = { HOME: TMP, T3CODE_HOME: t3, WORKBENCH_THREAD_ID: "", CLAUDE_CODE_SESSION_ID: "native-id" };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  try {
    Object.assign(process.env, env);
    // Outside T3, thread.ts names the harness's own session (harness.sh reads
    // its native id), so that id keys the review, hashed like a T3 thread's.
    assert.equal(
      reviewSessionId(),
      `t3-${createHash("sha256").update("native-id").digest("hex")}`,
      "no T3 context keys on the harness's native session id",
    );
    // …and that native session is not a T3 thread: a T3 database on the machine
    // does not make a native review owe a T3 writing thread (v9.2.0 review).
    assert.equal(inT3ReviewContext(), false, "a native session beside a T3 database is not T3");
    assert.deepEqual(recordedReviewAuthors(), { vendors: [] }, "…so no T3 writing thread is demanded");
    const insert = db.prepare("insert into projection_threads values (?,null,?,null,null)");
    insert.run("root", process.cwd());
    const rootKey = reviewSessionId();
    assert.match(rootKey, /^t3-[a-f0-9]{64}$/);
    assert.equal(inT3ReviewContext(), true, "the cwd's own T3 thread is T3");
    insert.run("thread:child", process.cwd());
    assert.equal(reviewSessionId(), "", "a leaked native id cannot certify two T3 tasks");
    process.env.WORKBENCH_THREAD_ID = "thread:child";
    const childKey = reviewSessionId();
    assert.match(childKey, /^t3-[a-f0-9]{64}$/);
    assert.notEqual(childKey, rootKey);
  } finally {
    db.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("with neither file, the legacy path is named so the error says where it looked", () => {
  assert.equal(t3Database(join(TMP, "none")), join(TMP, "none/userdata/state.sqlite"));
});

test("with only the legacy file, it is chosen and read as-is", () => {
  const home = join(TMP, "legacy");
  mkdirSync(join(home, "userdata"), { recursive: true });
  writeFileSync(join(home, "userdata/state.sqlite"), "");
  const db = t3Database(home);
  assert.equal(db, join(home, "userdata/state.sqlite"));
  assert.equal(threadsSource(db), "projection_threads");
  assert.equal(legacyViews(db, new Set()), "");
});

test("with statev2.sqlite beside the legacy file, statev2 wins", () => {
  const home = join(TMP, "both");
  mkdirSync(join(home, "userdata"), { recursive: true });
  writeFileSync(join(home, "userdata/state.sqlite"), "");
  writeFileSync(join(home, "userdata/statev2.sqlite"), "");
  assert.equal(t3Database(home), join(home, "userdata/statev2.sqlite"));
});

test("a directory named statev2.sqlite is not a database", () => {
  const home = join(TMP, "dir");
  mkdirSync(join(home, "userdata/statev2.sqlite"), { recursive: true });
  assert.equal(t3Database(home), join(home, "userdata/state.sqlite"));
});

test("the v2 views shadow the legacy names with live rows on a read-only connection", () => {
  const path = join(TMP, "v2.sqlite").replace(/v2\.sqlite$/, "statev2.sqlite");
  const w = new DatabaseSync(path);
  w.exec(`
    create table projection_thread_messages (thread_id TEXT, role TEXT, text TEXT, created_at TEXT);
    create table projection_thread_sessions (thread_id TEXT, provider_name TEXT);
    create table orchestration_v2_projection_threads (thread_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);
    create table orchestration_v2_projection_messages (thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT);
    create table orchestration_v2_projection_provider_sessions (thread_id TEXT, provider TEXT);
    insert into projection_thread_messages values ('t', 'user', 'old', '1');
    insert into orchestration_v2_projection_messages values ('t', 'user', '1', '{"text":"old"}');
    insert into orchestration_v2_projection_messages values ('t', 'user', '2', '{"text":"new"}');
    insert into orchestration_v2_projection_threads values ('t', 'T', '0', null, '{"branch":"b","worktreePath":"/w"}');
    insert into orchestration_v2_projection_provider_sessions values ('t', 'codex');
  `);
  w.close();

  const db = new DatabaseSync(path, { readOnly: true });
  db.exec(legacyViews(path, mainTables(db)));
  const texts = db.prepare("select text from projection_thread_messages order by created_at").all();
  assert.deepEqual(
    texts.map((r) => r.text),
    ["old", "new"],
  );
  const row = db.prepare("select branch, worktree_path, title from projection_threads where thread_id = 't'").get();
  assert.deepEqual({ ...row }, { branch: "b", worktree_path: "/w", title: "T" });
  const s = db.prepare("select provider_name from projection_thread_sessions").get();
  assert.equal(s?.provider_name, "codex");
});

test("the v2 activities view reads tool calls from the legacy table and from v2 turn items", () => {
  const path = join(TMP, "acts", "statev2.sqlite");
  mkdirSync(join(TMP, "acts"), { recursive: true });
  const w = new DatabaseSync(path);
  w.exec(`
    create table projection_thread_messages (thread_id TEXT, role TEXT, text TEXT, created_at TEXT);
    create table projection_thread_sessions (thread_id TEXT, provider_name TEXT);
    create table projection_thread_activities (activity_id TEXT, thread_id TEXT, turn_id TEXT, tone TEXT, kind TEXT, summary TEXT, payload_json TEXT, created_at TEXT);
    create table orchestration_v2_projection_threads (thread_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);
    create table orchestration_v2_projection_messages (thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT);
    create table orchestration_v2_projection_provider_sessions (thread_id TEXT, provider TEXT);
    create table orchestration_v2_projection_turn_items (turn_item_id TEXT, thread_id TEXT, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT);
    insert into projection_thread_activities values ('a1', 't', null, 'tool', 'tool.completed', 'Ran', '{"itemType":"command_execution"}', '2026-10-01T00:00:00Z');
    insert into projection_thread_activities values ('a2', 't', null, 'info', 'context-window.updated', '', '{}', '2026-10-01T00:00:01Z');
    insert into orchestration_v2_projection_turn_items values ('i1', 't', 'command_execution', 'completed', '2026-10-05T00:00:09Z', '{"type":"command_execution","startedAt":"2026-10-05T00:00:00Z","input":"ls"}');
    insert into orchestration_v2_projection_turn_items values ('i2', 't', 'dynamic_tool', 'failed', '2026-10-05T00:00:10Z', '{"type":"dynamic_tool","toolName":"Read"}');
    insert into orchestration_v2_projection_turn_items values ('i3', 't', 'command_execution', 'running', '2026-10-05T00:00:11Z', '{"type":"command_execution"}');
    insert into orchestration_v2_projection_turn_items values ('i4', 't', 'assistant_message', 'completed', '2026-10-05T00:00:12Z', '{"type":"assistant_message"}');
  `);
  w.close();

  const db = new DatabaseSync(path, { readOnly: true });
  db.exec(legacyViews(path, mainTables(db)));
  const rows = db
    .prepare(
      "select thread_id, kind, created_at, json_extract(payload_json, '$.type') as t from projection_thread_activities where kind = 'tool.completed' order by created_at",
    )
    .all()
    .map((r) => ({ ...r }));
  assert.deepEqual(rows, [
    { thread_id: "t", kind: "tool.completed", created_at: "2026-10-01T00:00:00Z", t: null },
    { thread_id: "t", kind: "tool.completed", created_at: "2026-10-05T00:00:00Z", t: "command_execution" },
    { thread_id: "t", kind: "tool.completed", created_at: "2026-10-05T00:00:10Z", t: "dynamic_tool" },
  ]);
});

// With the legacy activities gone from v2, the question answers before the cutover are
// still in the frozen `state.sqlite` beside it; that file is attached read-only.
test("with the legacy activities gone from v2, the answers before the cutover are read from state.sqlite", () => {
  const home = join(TMP, "attach", "userdata");
  mkdirSync(home, { recursive: true });
  const old = new DatabaseSync(join(home, "state.sqlite"));
  old.exec(`
    create table projection_thread_activities (thread_id TEXT, kind TEXT, payload_json TEXT, created_at TEXT);
    insert into projection_thread_activities values ('t', 'user-input.resolved', '{"requestId":"r"}', '2026-09-20T00:00:00Z');
  `);
  old.close();
  const path = join(home, "statev2.sqlite");
  const w = new DatabaseSync(path);
  w.exec(`
    create table orchestration_v2_projection_threads (thread_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);
    create table orchestration_v2_projection_messages (thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT);
    create table orchestration_v2_projection_provider_sessions (thread_id TEXT, provider TEXT);
    create table orchestration_v2_projection_turn_items (turn_item_id TEXT, thread_id TEXT, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT);
  `);
  w.close();

  const db = new DatabaseSync(path, { readOnly: true });
  db.exec(legacyViews(path, mainTables(db)));
  const rows = db
    .prepare("select kind, created_at from projection_thread_activities")
    .all()
    .map((r) => ({ ...r }));
  assert.deepEqual(rows, [{ kind: "user-input.resolved", created_at: "2026-09-20T00:00:00Z" }]);
});

// openThreads is what rows-taken.ts reads: a thread the user has not deleted, archived
// or settled, with a worktree, that is not a child task. A child is marked by
// T3's lineage (a parentThreadId), and by the `thread:` id prefix when an older
// row has no lineage at all. One malformed payload costs that row, not the read.
test("openThreads keeps open top-level threads with a worktree and drops the rest", () => {
  const path = join(TMP, "open", "statev2.sqlite");
  mkdirSync(join(TMP, "open"), { recursive: true });
  const w = new DatabaseSync(path);
  w.exec(
    "create table orchestration_v2_projection_threads (thread_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);",
  );
  const ins = w.prepare("insert into orchestration_v2_projection_threads values (?, ?, ?, ?, ?)");
  const top = JSON.stringify({ parentThreadId: null, relationshipToParent: null, rootThreadId: "x" });
  const child = JSON.stringify({ parentThreadId: "open", relationshipToParent: "subagent", rootThreadId: "open" });
  const p = (o: Record<string, unknown>): string =>
    JSON.stringify({ archivedAt: null, settledAt: null, deletedAt: null, worktreePath: "/w/open", lineage: top, ...o });
  ins.run("open", "Open", "01", null, p({}));
  ins.run("deleted", "D", "02", "2026-10-01", p({ worktreePath: "/w/d" }));
  ins.run("archived", "A", "03", null, p({ archivedAt: "2026-10-01", worktreePath: "/w/a" }));
  ins.run("settled", "S", "04", null, p({ settledAt: "2026-10-01", worktreePath: "/w/s" }));
  ins.run("no-worktree", "N", "05", null, p({ worktreePath: null }));
  ins.run("child", "C", "06", null, p({ lineage: child, worktreePath: "/w/c" }));
  ins.run("thread:old-child", "OC", "07", null, p({ lineage: undefined, worktreePath: "/w/oc" }));
  ins.run("no-lineage", "NL", "08", null, p({ lineage: undefined, worktreePath: "/w/nl" }));
  ins.run("broken", "B", "09", null, "{not json");
  ins.run("untitled", null, "10", null, p({ worktreePath: "/w/u" }));
  w.close();

  const db = new DatabaseSync(path, { readOnly: true });
  const warnings: string[] = [];
  const got = openThreads(db, (m) => warnings.push(m));
  assert.deepEqual(got, [
    { id: "open", title: "Open", worktreePath: "/w/open" },
    { id: "no-lineage", title: "NL", worktreePath: "/w/nl" },
    { id: "untitled", title: "", worktreePath: "/w/u" },
  ]);
  assert.equal(warnings.length, 1, "one warning, for the malformed payload");
  assert.match(warnings[0] ?? "", /broken/, "the warning names the thread");
});

// worktreeThreads is what a cleanup of leftover copies reads: every thread with a worktree, deleted ones
// included, with the fields T3's own cleanup decides on. A copy is shared when
// two top-level threads name it (a row handed to a fresh thread), and a child
// task names its parent's copy. One malformed payload costs its row, through
// `warn`, and the caller decides what that means.
test("worktreeThreads lists every thread with a worktree, deleted, shared and children included", () => {
  const path = join(TMP, "wt-threads", "statev2.sqlite");
  mkdirSync(join(TMP, "wt-threads"), { recursive: true });
  const w = new DatabaseSync(path);
  w.exec(
    "create table orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);",
  );
  const ins = w.prepare("insert into orchestration_v2_projection_threads values (?, ?, ?, ?, ?, ?)");
  const top = JSON.stringify({ parentThreadId: null, relationshipToParent: null, rootThreadId: "x" });
  const kidOf = (id: string) =>
    JSON.stringify({ parentThreadId: id, relationshipToParent: "subagent", rootThreadId: id });
  const p = (o: Record<string, unknown>): string =>
    JSON.stringify({
      archivedAt: null,
      settledAt: null,
      settledOverride: null,
      deletedAt: null,
      branch: "t3/a",
      worktreePath: "/w/shared",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-02T00:00:00Z",
      lineage: top,
      ...o,
    });
  // Two top-level threads on one copy: the first settled, its successor settled later.
  ins.run("first", "P1", "First", "01", null, p({ settledAt: "2026-12-02T00:00:00Z", settledOverride: "settled" }));
  ins.run(
    "second",
    "P1",
    "Second",
    "02",
    null,
    p({ settledAt: "2026-12-03T00:00:00Z", updatedAt: "2026-12-03T01:00:00Z" }),
  );
  // A finished child (settled) and a running child (not settled), on the parent's copy.
  ins.run("kid-done", "P1", "Done", "03", null, p({ lineage: kidOf("second"), settledAt: "2026-12-02T12:00:00Z" }));
  ins.run("kid-live", "P1", "Live", "04", null, p({ lineage: kidOf("open"), worktreePath: "/w/open" }));
  ins.run("open", "P1", "Open", "05", null, p({ worktreePath: "/w/open" }));
  // Deleted by the column alone, and by the payload alone.
  ins.run("gone-col", "P1", "GC", "06", "2026-11-03T00:00:00Z", p({ worktreePath: "/w/gc" }));
  ins.run("gone-pay", "P1", "GP", "07", null, p({ worktreePath: "/w/gp", deletedAt: "2026-11-04T00:00:00Z" }));
  // Archived, not settled; unsettled again by hand.
  ins.run("arch", "P1", "Arch", "08", null, p({ worktreePath: "/w/arch", archivedAt: "2026-12-01T00:00:00Z" }));
  ins.run(
    "back",
    "P1",
    "Back",
    "09",
    null,
    p({ worktreePath: "/w/back", settledAt: "2026-12-01T00:00:00Z", settledOverride: "active" }),
  );
  // No worktree: not listed. Malformed: warned, not listed.
  ins.run("chat", "P1", "Chat", "10", null, p({ worktreePath: null }));
  ins.run("broken", "P1", "Broken", "11", null, "{not json");
  ins.run("bad-path", "P1", "BadPath", "12", null, p({ worktreePath: 42 }));
  ins.run("bad-lineage", "P1", "BadLineage", "13", null, p({ worktreePath: "/w/bl", lineage: "{oops" }));
  // A lifecycle time that is not a real instant is malformed.
  ins.run("bad-delete", "P1", "BadDelete", "14", null, p({ worktreePath: "/w/bd", deletedAt: "invalid" }));
  ins.run(
    "no-such-day",
    "P1",
    "NoSuchDay",
    "15",
    null,
    p({ worktreePath: "/w/nd", settledAt: "2026-02-30T00:00:00Z" }),
  );
  ins.run("bad-column", "P1", "BadColumn", "16", "2026-02-30T00:00:00Z", p({ worktreePath: "/w/bc" }));
  // Stored as something other than a string: never read as "not set".
  ins.run("number-delete", "P1", "NumberDelete", "17", null, p({ worktreePath: "/w/nu", deletedAt: 42 }));
  ins.run("empty-settle", "P1", "EmptySettle", "18", null, p({ worktreePath: "/w/es", settledAt: "" }));
  // No createdAt in the payload and a created_at column that is not a time (closing round 1).
  ins.run(
    "bad-fallback",
    "P1",
    "BadFallback",
    "invalid",
    null,
    JSON.stringify({ worktreePath: "/w/bf", settledAt: "2026-11-01T00:00:00Z", lineage: top }),
  );
  w.close();

  const db = new DatabaseSync(path, { readOnly: true });
  const warnings: string[] = [];
  const got = worktreeThreads(db, (m) => warnings.push(m));
  const byId = new Map(got.map((t) => [t.id, t]));
  assert.deepEqual(
    got.map((t) => [t.id, t.worktreePath]),
    [
      ["first", "/w/shared"],
      ["second", "/w/shared"],
      ["kid-done", "/w/shared"],
      ["kid-live", "/w/open"],
      ["open", "/w/open"],
      ["gone-col", "/w/gc"],
      ["gone-pay", "/w/gp"],
      ["arch", "/w/arch"],
      ["back", "/w/back"],
    ],
  );
  assert.deepEqual(byId.get("second"), {
    id: "second",
    title: "Second",
    projectId: "P1",
    worktreePath: "/w/shared",
    branch: "t3/a",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-03T01:00:00Z",
    settledAt: "2026-12-03T00:00:00Z",
    settledOverride: null,
    archivedAt: null,
    deletedAt: null,
    parentThreadId: null,
  });
  assert.equal(byId.get("kid-done")?.parentThreadId, "second", "a child names its parent");
  assert.equal(byId.get("kid-live")?.parentThreadId, "open");
  assert.equal(byId.get("gone-col")?.deletedAt, "2026-11-03T00:00:00Z", "deleted by the column");
  assert.equal(byId.get("gone-pay")?.deletedAt, "2026-11-04T00:00:00Z", "deleted by the payload");
  assert.equal(byId.get("arch")?.archivedAt, "2026-12-01T00:00:00Z");
  assert.equal(byId.get("back")?.settledOverride, "active");

  assert.equal(threadSettled(byId.get("first")!), true, "settledAt and a settled override");
  assert.equal(threadSettled(byId.get("second")!), true, "settledAt alone");
  assert.equal(threadSettled(byId.get("kid-done")!), true);
  assert.equal(threadSettled(byId.get("kid-live")!), false, "a running child is not settled");
  assert.equal(threadSettled(byId.get("arch")!), false, "archived is not settled");
  assert.equal(threadSettled(byId.get("back")!), false, "an active override wins over a stale settledAt");
  assert.equal(threadSettled({ ...byId.get("open")!, settledOverride: "settled" }), true, "an override with no time");

  assert.equal(warnings.length, 9, `nine malformed rows warned: ${warnings.join(" | ")}`);
  assert.match(warnings.join("\n"), /bad-delete: deletedAt "invalid" is not a time/);
  assert.match(warnings.join("\n"), /no-such-day: settledAt "2026-02-30T00:00:00Z" is not a time/);
  assert.match(warnings.join("\n"), /bad-column: deleted_at "2026-02-30T00:00:00Z" is not a time/);
  assert.match(warnings.join("\n"), /number-delete: deletedAt 42 is not a time/);
  assert.match(warnings.join("\n"), /empty-settle: settledAt "" is not a time/);
  assert.match(warnings.join("\n"), /bad-fallback: createdAt "invalid", updatedAt "invalid" is not a time/);
  assert.match(warnings.join("\n"), /broken/);
  assert.match(warnings.join("\n"), /bad-path/);
  assert.match(warnings.join("\n"), /bad-lineage/);
});

test("worktreeThreads on an empty table lists nothing and warns nothing", () => {
  const path = join(TMP, "wt-empty", "statev2.sqlite");
  mkdirSync(join(TMP, "wt-empty"), { recursive: true });
  const w = new DatabaseSync(path);
  w.exec(
    "create table orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);",
  );
  w.close();
  const warnings: string[] = [];
  assert.deepEqual(
    worktreeThreads(new DatabaseSync(path, { readOnly: true }), (m) => warnings.push(m)),
    [],
  );
  assert.deepEqual(warnings, []);
});

// openSessions lists the sessions still open: the same filters,
// with or without a worktree, and settled the way T3 counts it — `settledAt`
// or a `settled` override.
test("openSessions keeps open top-level sessions with or without a worktree and drops the rest", () => {
  const path = join(TMP, "sessions", "statev2.sqlite");
  mkdirSync(join(TMP, "sessions"), { recursive: true });
  const w = new DatabaseSync(path);
  w.exec(
    "create table orchestration_v2_projection_threads (thread_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);",
  );
  const ins = w.prepare("insert into orchestration_v2_projection_threads values (?, ?, ?, ?, ?)");
  const top = JSON.stringify({ parentThreadId: null });
  const p = (o: Record<string, unknown>): string =>
    JSON.stringify({ archivedAt: null, settledAt: null, deletedAt: null, lineage: top, ...o });
  ins.run(
    "wt",
    "With worktree",
    "01",
    null,
    p({ worktreePath: "/w/a", branch: "t3/a", updatedAt: "2026-12-17T01:00:00Z" }),
  );
  ins.run("chat", "No worktree", "02", null, p({ worktreePath: null, createdAt: "2026-12-16T00:00:00Z" }));
  ins.run("hand", "Settled by hand", "03", null, p({ settledOverride: "settled" }));
  ins.run("back", "Unsettled again", "04", null, p({ settledOverride: "active" }));
  ins.run(
    "stale",
    "Unsettled, settledAt kept",
    "04b",
    null,
    p({ settledOverride: "active", settledAt: "2026-12-19T10:10:00Z" }),
  );
  ins.run("old", "Settled, no override", "04c", null, p({ settledAt: "2026-12-19T10:10:00Z" }));
  ins.run("kid", "Child", "05", null, p({ lineage: JSON.stringify({ parentThreadId: "wt" }) }));
  w.close();
  const db = new DatabaseSync(path, { readOnly: true });
  const got = openSessions(db);
  assert.deepEqual(
    got.map((s) => [s.id, s.worktreePath, s.branch]),
    [
      ["wt", "/w/a", "t3/a"],
      ["chat", null, null],
      ["back", null, null],
      ["stale", null, null],
    ],
  );
  assert.equal(got[0]?.updatedAt, "2026-12-17T01:00:00Z");
  assert.equal(got[1]?.createdAt, "2026-12-16T00:00:00Z");
  assert.deepEqual(
    openThreads(db).map((t) => t.id),
    ["wt"],
    "openThreads is the same list narrowed to a worktree",
  );
});

// settledSessions:
// the same deletion, archive and lineage rules as openSessions, settled by
// threadSettled's rule, newest settled first.
test("settledSessions keeps settled top-level sessions, newest settled first, and drops the rest", () => {
  const path = join(TMP, "settled", "statev2.sqlite");
  mkdirSync(join(TMP, "settled"), { recursive: true });
  const w = new DatabaseSync(path);
  w.exec(
    "create table orchestration_v2_projection_threads (thread_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);",
  );
  const ins = w.prepare("insert into orchestration_v2_projection_threads values (?, ?, ?, ?, ?)");
  const top = JSON.stringify({ parentThreadId: null });
  const p = (o: Record<string, unknown>): string =>
    JSON.stringify({ archivedAt: null, settledAt: null, deletedAt: null, lineage: top, ...o });
  ins.run("open", "Still open", "01", null, p({}));
  ins.run(
    "older",
    "Settled first",
    "02",
    null,
    p({ settledAt: "2026-12-18T10:00:00Z", worktreePath: "/w/o", branch: "t3/o" }),
  );
  ins.run("newer", "Settled later", "03", null, p({ settledAt: "2026-12-19T10:00:00Z" }));
  ins.run("hand", "Settled by hand", "04", null, p({ settledOverride: "settled", updatedAt: "2026-12-18T12:00:00Z" }));
  ins.run(
    "back",
    "Unsettled, settledAt kept",
    "05",
    null,
    p({ settledOverride: "active", settledAt: "2026-12-19T11:00:00Z" }),
  );
  ins.run("gone", "Deleted", "06", "2026-12-19", p({ settledAt: "2026-12-19T12:00:00Z" }));
  ins.run("del", "Deleted in payload", "07", null, p({ settledAt: "2026-12-19T12:00:00Z", deletedAt: "2026-12-19" }));
  ins.run("arch", "Archived", "08", null, p({ settledAt: "2026-12-19T12:00:00Z", archivedAt: "2026-12-19T13:00:00Z" }));
  ins.run(
    "kid",
    "Child",
    "09",
    null,
    p({ settledAt: "2026-12-19T12:00:00Z", lineage: JSON.stringify({ parentThreadId: "newer" }) }),
  );
  ins.run("thread:old", "Old child", "10", null, p({ settledAt: "2026-12-19T12:00:00Z", lineage: undefined }));
  ins.run("bad", "Unreadable", "11", null, "{not json");
  w.close();
  const warnings: string[] = [];
  const got = settledSessions(new DatabaseSync(path, { readOnly: true }), (m) => warnings.push(m));
  assert.deepEqual(
    got.map((s) => [s.id, s.settledAt]),
    [
      ["newer", "2026-12-19T10:00:00Z"],
      ["hand", null],
      ["older", "2026-12-18T10:00:00Z"],
    ],
  );
  assert.deepEqual([got[2]?.worktreePath, got[2]?.branch], ["/w/o", "t3/o"]);
  assert.deepEqual(warnings, ["thread bad: payload_json is not a JSON object — skipped"]);
});

// Both lists come from one query, so a session that changes between two reads
// is in exactly one of them.
test("sessionsBySettlement splits one read into the open and the settled lists", () => {
  const path = join(TMP, "split", "statev2.sqlite");
  mkdirSync(join(TMP, "split"), { recursive: true });
  const w = new DatabaseSync(path);
  w.exec(
    "create table orchestration_v2_projection_threads (thread_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);",
  );
  const ins = w.prepare("insert into orchestration_v2_projection_threads values (?, ?, ?, ?, ?)");
  const top = JSON.stringify({ parentThreadId: null });
  ins.run("o", "Open", "01", null, JSON.stringify({ lineage: top }));
  ins.run("s1", "Settled earlier", "02", null, JSON.stringify({ lineage: top, settledAt: "2026-12-18T00:00:00Z" }));
  ins.run("s2", "Settled later", "03", null, JSON.stringify({ lineage: top, settledAt: "2026-12-19T00:00:00Z" }));
  w.close();
  const db = new DatabaseSync(path, { readOnly: true });
  const got = sessionsBySettlement(db);
  assert.deepEqual(
    got.open.map((s) => s.id),
    ["o"],
  );
  assert.deepEqual(
    got.settled.map((s) => s.id),
    ["s2", "s1"],
  );
  assert.deepEqual(got.open, openSessions(db));
  assert.deepEqual(got.settled, settledSessions(db));
});

// Review round 1: a settledAt that is not a string still counts as settled, as
// the filter before settledSessions counted it.
test("a settledAt that is not a string still reads as settled", () => {
  const path = join(TMP, "odd-settled", "statev2.sqlite");
  mkdirSync(join(TMP, "odd-settled"), { recursive: true });
  const w = new DatabaseSync(path);
  w.exec(
    "create table orchestration_v2_projection_threads (thread_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);",
  );
  w.prepare("insert into orchestration_v2_projection_threads values (?, ?, ?, ?, ?)").run(
    "odd",
    "Numeric settledAt",
    "01",
    null,
    JSON.stringify({ settledAt: 123, worktreePath: "/w/odd", lineage: JSON.stringify({ parentThreadId: null }) }),
  );
  w.close();
  const db = new DatabaseSync(path, { readOnly: true });
  assert.deepEqual(openThreads(db), []);
  assert.deepEqual(
    settledSessions(db).map((s) => s.id),
    ["odd"],
  );
});

test("review provenance includes run history when session rows disappear and keeps every recorded vendor", () => {
  const home = join(TMP, "author-runs");
  mkdirSync(join(home, "userdata"), { recursive: true });
  const db = new DatabaseSync(join(home, "userdata/statev2.sqlite"));
  db.exec(
    "create table orchestration_v2_projection_provider_sessions(thread_id text,provider text,driver text);" +
      "create table orchestration_v2_projection_runs(thread_id text,provider text);",
  );
  db.prepare("insert into orchestration_v2_projection_runs values (?,?)").run("run-only", "codex_example");
  db.prepare("insert into orchestration_v2_projection_runs values (?,?)").run("run-only", "codex_example");
  db.prepare("insert into orchestration_v2_projection_provider_sessions values (?,?,?)").run(
    "mixed",
    "codex_example",
    "codex",
  );
  db.prepare("insert into orchestration_v2_projection_runs values (?,?)").run("mixed", "claude-example");
  db.prepare("insert into orchestration_v2_projection_runs values (?,?)").run("unknown", "unsupported");
  db.prepare("insert into orchestration_v2_projection_runs values (?,?)").run("empty", null);
  const saved = process.env.T3CODE_HOME;
  process.env.T3CODE_HOME = home;
  try {
    assert.deepEqual(
      recordedReviewAuthors("run-only"),
      { vendors: ["codex"] },
      "completed runs retain Codex provenance after session rows disappear",
    );
    const mixed = recordedReviewAuthors("mixed");
    assert.ok("vendors" in mixed);
    assert.deepEqual(
      new Set(mixed.vendors),
      new Set(["codex", "claude"]),
      "run history cannot omit a past writer when a current session exists",
    );
    assert.deepEqual(recordedReviewAuthors("unknown"), { error: "unrecognized writing provider unsupported" });
    assert.ok(
      "error" in recordedReviewAuthors("empty"),
      "null provenance must fail closed rather than certify no authors",
    );
    assert.ok("error" in recordedReviewAuthors("missing"), "no records still refuse");
    db.exec("drop table orchestration_v2_projection_provider_sessions");
    assert.deepEqual(
      recordedReviewAuthors("run-only"),
      { vendors: ["codex"] },
      "run records work without a session table",
    );
  } finally {
    db.close();
    if (saved === undefined) delete process.env.T3CODE_HOME;
    else process.env.T3CODE_HOME = saved;
  }
});

test("a writer behind Cursor or OpenCode counts as its run's model's company; no or unknown model still refuses", () => {
  // The real shape: a Cursor session row names only the driver, with no model;
  // each run names its model. Read by the driver alone, a Grok thread run
  // through Cursor is refused as "unrecognized writing provider cursor".
  const home = join(TMP, "hosted-authors");
  mkdirSync(join(home, "userdata"), { recursive: true });
  const db = new DatabaseSync(join(home, "userdata/statev2.sqlite"));
  db.exec(
    "create table orchestration_v2_projection_provider_sessions(thread_id text,provider text,driver text,model text,provider_instance_id text);" +
      "create table orchestration_v2_projection_runs(thread_id text,provider text,payload_json text,provider_instance_id text);",
  );
  const session = db.prepare("insert into orchestration_v2_projection_provider_sessions values (?,?,?,null,?)");
  const run = db.prepare("insert into orchestration_v2_projection_runs values (?,?,?,?)");
  const ran = (model: string | null) => JSON.stringify({ modelSelection: { instanceId: "x", model } });
  session.run("cursor-grok", "cursor_personal", "cursor", "cursor_personal");
  run.run("cursor-grok", "cursor_personal", ran("grok-4.7"), "cursor_personal");
  run.run("cursor-grok", "cursor_personal", ran("grok-4.7"), "cursor_personal");
  session.run("cursor-mixed", "cursor_personal", "cursor", "cursor_personal");
  run.run("cursor-mixed", "cursor_personal", ran("grok-4.7"), "cursor_personal");
  run.run("cursor-mixed", "cursor_personal", ran("claude-opus-5-5"), "cursor_personal");
  session.run("cursor-no-run", "cursor_personal", "cursor", "cursor_personal");
  session.run("cursor-unknown", "cursor_personal", "cursor", "cursor_personal");
  run.run("cursor-unknown", "cursor_personal", ran("composer-2"), "cursor_personal");
  session.run("cursor-null-model", "cursor_personal", "cursor", "cursor_personal");
  run.run("cursor-null-model", "cursor_personal", ran(null), "cursor_personal");
  session.run("opencode-qwen", "local-qwen", "opencode", "local-qwen");
  run.run("opencode-qwen", "local-qwen", ran("local-qwen/qwen3.8:27b"), "local-qwen");
  // A hand-named instance whose session row is gone: the run's model decides.
  run.run("misnamed", "codex-cursor", ran("grok-4.7"), "codex-cursor");
  // One run names Grok, another names nothing: the unknown one is not hidden.
  session.run("half-known", "cursor_personal", "cursor", "cursor_personal");
  run.run("half-known", "cursor_personal", ran("grok-4.7"), "cursor_personal");
  run.run("half-known", "cursor_personal", ran(null), "cursor_personal");
  // A model-less run goes by its instance's recorded driver, not its name.
  session.run("grok-named-cursor", "grok-cursor", "cursor", "grok-cursor");
  run.run("grok-named-cursor", "grok-cursor", ran("grok-4.7"), "grok-cursor");
  run.run("grok-named-cursor", "grok-cursor", ran(null), "grok-cursor");
  session.run("work-account", "work-account", "codex", "work-account");
  run.run("work-account", "work-account", ran("gpt-6.1-sol"), "work-account");
  run.run("work-account", "work-account", ran(null), "work-account");
  // With the session row gone, the provider thread still records the driver.
  db.exec(
    "create table orchestration_v2_projection_provider_threads(thread_id text,provider text,driver text,payload_json text,provider_instance_id text)",
  );
  db.prepare("insert into orchestration_v2_projection_provider_threads values (?,?,?,?,?)").run(
    "sessionless-cursor",
    "grok-cursor",
    "cursor",
    "{}",
    "grok-cursor",
  );
  run.run("sessionless-cursor", "grok-cursor", ran("grok-4.7"), "grok-cursor");
  run.run("sessionless-cursor", "grok-cursor", ran(null), "grok-cursor");
  // A provider-thread row with no driver cannot override the session's driver.
  session.run("blank-thread-driver", "grok-cursor", "cursor", "grok-cursor");
  db.prepare("insert into orchestration_v2_projection_provider_threads values (?,?,?,?,?)").run(
    "blank-thread-driver",
    "grok-cursor",
    null,
    "{}",
    "grok-cursor",
  );
  run.run("blank-thread-driver", "grok-cursor", ran("grok-4.7"), "grok-cursor");
  run.run("blank-thread-driver", "grok-cursor", ran(null), "grok-cursor");
  // A provider thread with no run, session or message is no writing record.
  db.prepare("insert into orchestration_v2_projection_provider_threads values (?,?,?,?,?)").run(
    "thread-only",
    "codex",
    "codex",
    "{}",
    "codex",
  );
  // A run whose record is not JSON still goes by its provider's name.
  run.run("bad-json", "codex_example", "{not json", "codex_example");
  const saved = process.env.T3CODE_HOME;
  process.env.T3CODE_HOME = home;
  try {
    assert.deepEqual(recordedReviewAuthors("cursor-grok"), { vendors: ["grok"] }, "Grok through Cursor is Grok");
    const mixed = recordedReviewAuthors("cursor-mixed");
    assert.ok("vendors" in mixed, JSON.stringify(mixed));
    assert.deepEqual(new Set(mixed.vendors), new Set(["grok", "claude"]), "every model a Cursor thread ran counts");
    assert.deepEqual(recordedReviewAuthors("opencode-qwen"), { vendors: ["qwen"] }, "Qwen through OpenCode is Qwen");
    assert.deepEqual(
      recordedReviewAuthors("cursor-no-run"),
      { error: "writing provider cursor records no model, so its company is unknown" },
      "a Cursor session with no run cannot be attributed",
    );
    assert.deepEqual(
      recordedReviewAuthors("cursor-unknown"),
      { error: "unrecognized writing provider cursor_personal running model composer-2" },
      "a model of no known company still refuses",
    );
    assert.ok("error" in recordedReviewAuthors("cursor-null-model"), "a run with no model still refuses");
    assert.deepEqual(
      recordedReviewAuthors("grok-named-cursor"),
      { error: "writing provider grok-cursor records no model, so its company is unknown" },
      "a Cursor instance named like a company cannot cover a run with no model",
    );
    assert.deepEqual(
      recordedReviewAuthors("sessionless-cursor"),
      { error: "writing provider grok-cursor records no model, so its company is unknown" },
      "the provider thread's driver stands in for a missing session row",
    );
    assert.deepEqual(
      recordedReviewAuthors("blank-thread-driver"),
      { error: "writing provider grok-cursor records no model, so its company is unknown" },
      "a blank provider-thread driver leaves the session's driver in place",
    );
    assert.deepEqual(
      recordedReviewAuthors("thread-only"),
      { error: "no provider recorded for original writing thread" },
      "a provider thread alone certifies no writer",
    );
    assert.deepEqual(recordedReviewAuthors("work-account"), { vendors: ["codex"] }, "a model-less Codex run is Codex");
    assert.deepEqual(
      recordedReviewAuthors("misnamed"),
      { vendors: ["grok"] },
      "an instance name cannot hide its model",
    );
    assert.deepEqual(
      recordedReviewAuthors("half-known"),
      { error: "writing provider cursor_personal records no model, so its company is unknown" },
      "a known run cannot cover a run with no model",
    );
    assert.deepEqual(
      recordedReviewAuthors("bad-json"),
      { vendors: ["codex"] },
      "unreadable run JSON falls back to the name",
    );
  } finally {
    db.close();
    if (saved === undefined) delete process.env.T3CODE_HOME;
    else process.env.T3CODE_HOME = saved;
  }
});

test("v2 session compatibility view retains run-only provider history", () => {
  const path = join(TMP, "run-view", "statev2.sqlite");
  mkdirSync(join(TMP, "run-view"), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(
    "create table orchestration_v2_projection_runs(thread_id text,provider text); insert into orchestration_v2_projection_runs values ('run-only','codex_example');",
  );
  try {
    db.exec(legacyViews(path, mainTables(db)));
    const rows = db
      .prepare("select thread_id,provider_name from projection_thread_sessions")
      .all()
      .map((row) => ({ ...row }));
    assert.deepEqual(
      rows,
      [{ thread_id: "run-only", provider_name: "codex_example" }],
      "message/history readers retain the provider after session rows disappear",
    );
  } finally {
    db.close();
  }
});

// ── whose turn it is, and which helpers a close waits for ───────────

/** Run `fn` with T3CODE_HOME pointed at `home`, restoring it after. */
function withT3<T>(home: string, fn: () => T): T {
  const saved = process.env.T3CODE_HOME;
  process.env.T3CODE_HOME = home;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.T3CODE_HOME;
    else process.env.T3CODE_HOME = saved;
  }
}

/** A fake statev2.sqlite holding only the tables (and columns) the helper rule reads. */
function r140Home(
  name: string,
  tables: { providerThreads?: boolean; subagents?: boolean } = {},
): { home: string; db: DatabaseSync } {
  const home = join(TMP, name);
  mkdirSync(join(home, "userdata"), { recursive: true });
  const db = new DatabaseSync(join(home, "userdata/statev2.sqlite"));
  if (tables.providerThreads !== false)
    db.exec("create table orchestration_v2_projection_provider_threads(thread_id text, payload_json text)");
  if (tables.subagents !== false)
    db.exec(
      "create table orchestration_v2_projection_subagents(subagent_id text, thread_id text, origin text, status text, started_at text, payload_json text, completion_delivery_state text)",
    );
  // The turn a finished helper's result was handed to: the message that starts
  // it names the helper in delegatedCompletion.taskIds (read live 2026-11-05).
  db.exec(
    "create table orchestration_v2_projection_messages(message_id text, thread_id text, run_id text, created_at text, payload_json text);" +
      "create table orchestration_v2_projection_runs(run_id text, thread_id text, status text, payload_json text);",
  );
  return { home, db };
}

test("sessionThread maps a harness session id to the T3 thread that recorded it", () => {
  const { home, db } = r140Home("session-thread");
  const ins = db.prepare("insert into orchestration_v2_projection_provider_threads values (?, ?)");
  ins.run("parent", JSON.stringify({ nativeThreadRef: { driver: "claudeAgent", nativeId: "sess-parent" } }));
  ins.run("thread:delegated-task:x", JSON.stringify({ nativeThreadRef: { driver: "codex", nativeId: "sess-helper" } }));
  ins.run("no-ref", JSON.stringify({ nativeThreadRef: null }));
  ins.run("broken", "{not json");
  db.close();
  withT3(home, () => {
    assert.equal(sessionThread("sess-parent"), "parent");
    assert.equal(sessionThread("sess-helper"), "thread:delegated-task:x");
    assert.equal(sessionThread("sess-unknown"), null, "an id T3 has no record of");
    assert.equal(sessionThread(""), null, "an empty id");
  });
  withT3(join(TMP, "session-thread-none"), () => {
    assert.equal(sessionThread("sess-parent"), null, "no database at all");
  });
});

test("sessionThread errors on a database it cannot read, and on an id two threads claim", () => {
  const { home, db } = r140Home("session-thread-bad", { providerThreads: false });
  db.close();
  withT3(home, () => {
    const r = sessionThread("sess");
    assert.ok(r !== null && typeof r === "object" && "error" in r, `a missing table is an error, got ${r}`);
  });
  const two = r140Home("session-thread-two");
  const ins = two.db.prepare("insert into orchestration_v2_projection_provider_threads values (?, ?)");
  ins.run("a", JSON.stringify({ nativeThreadRef: { nativeId: "dup" } }));
  ins.run("b", JSON.stringify({ nativeThreadRef: { nativeId: "dup" } }));
  ins.run("a", JSON.stringify({ nativeThreadRef: { nativeId: "same" } }));
  ins.run("a", JSON.stringify({ nativeThreadRef: { nativeId: "same" } }));
  two.db.close();
  withT3(two.home, () => {
    const r = sessionThread("dup");
    assert.ok(r !== null && typeof r === "object" && /a, b/.test(r.error), "two threads is an error naming both");
    assert.equal(sessionThread("same"), "a", "two rows of one thread are that thread");
  });
});

test("sessionThread and unfinishedHelpers read nothing from the legacy file", () => {
  const home = join(TMP, "r140-legacy");
  mkdirSync(join(home, "userdata"), { recursive: true });
  new DatabaseSync(join(home, "userdata/state.sqlite")).close();
  withT3(home, () => {
    assert.equal(sessionThread("sess"), null);
    assert.deepEqual(unfinishedHelpers("parent"), { helpers: [] });
  });
});

test("unfinishedHelpers lists every child whose result has not reached the parent, oldest first", () => {
  const { home, db } = r140Home("helpers");
  const ins = db.prepare("insert into orchestration_v2_projection_subagents values (?, ?, ?, ?, ?, ?, ?)");
  const p = (title: string) => JSON.stringify({ title });
  // Listed: still working, a status or delivery state T3 may add, a finished
  // one T3 is still handing over.
  ins.run("s1", "parent", "app_owned", "running", "2026-11-04T10:00:03Z", p("review round 2"), null);
  ins.run("s2", "parent", "app_owned", "queued", "2026-11-04T10:00:01Z", p("queued one"), null);
  ins.run("s3", "parent", "app_owned", "completed", "2026-11-04T10:00:02Z", p("handing over"), "claimed");
  ins.run("s4", "parent", "app_owned", "completed", "2026-11-04T10:00:04Z", p("odd delivery"), "parked");
  ins.run("s5", "parent", "provider_native", "running", "2026-11-04T10:00:05Z", "{not json", null);
  // Claimed for a wake turn that is only queued: the parent has not seen it.
  ins.run("s6", "parent", "app_owned", "completed", "2026-11-04T10:00:06Z", p("queued wake"), "claimed");
  // Claimed for a turn cancelled before it started, or one rolled back: not read.
  ins.run("s7", "parent", "app_owned", "completed", "2026-11-04T10:00:07Z", p("cancelled unstarted"), "claimed");
  ins.run("s8", "parent", "app_owned", "completed", "2026-11-04T10:00:08Z", p("rolled back"), "claimed");
  // Claimed for the turn now running, or one that has ended: it reached the
  // parent, which is reading it (this row's own live walk).
  ins.run("d5", "parent", "app_owned", "completed", "2026-11-04T09:00:05Z", p("in this turn"), "claimed");
  ins.run("d6", "parent", "app_owned", "failed", "2026-11-04T09:00:06Z", p("in an ended turn"), "claimed");
  // A started turn in a status not named anywhere (waiting on an approval) holds it too.
  ins.run("d7", "parent", "app_owned", "completed", "2026-11-04T09:00:07Z", p("in a waiting turn"), "claimed");
  const msg = db.prepare("insert into orchestration_v2_projection_messages values (?, ?, ?, ?, ?)");
  const runs = db.prepare("insert into orchestration_v2_projection_runs values (?, ?, ?, ?)");
  const run = (id: string, thread: string, status: string, started = true) =>
    runs.run(id, thread, status, JSON.stringify({ startedAt: started ? "2026-11-04T10:00:00Z" : null }));
  const wake = (id: string, runId: string, ...taskIds: string[]) =>
    msg.run(id, "parent", runId, id, JSON.stringify({ delegatedCompletion: { taskIds } }));
  run("r1", "parent", "completed");
  run("r2", "parent", "running");
  run("r3", "parent", "queued", false);
  run("r4", "parent", "cancelled", false);
  run("r5", "parent", "rolled_back");
  run("r6", "parent", "waiting");
  wake("m1", "r1", "d6");
  wake("m2", "r2", "d5", "x");
  wake("m3", "r3", "s6");
  wake("m5", "r4", "s7");
  wake("m6", "r5", "s8");
  wake("m7", "r6", "d7");
  msg.run("m4", "parent", "r2", "m4", "{not json");
  // Another thread's message naming s3 does not hand s3 to this one.
  run("r9", "other", "running");
  msg.run("m9", "other", "r9", "m9", JSON.stringify({ delegatedCompletion: { taskIds: ["s3"] } }));
  // Not listed: finished and delivered, acknowledged, disposed, or never delivered
  // by T3 (a native subagent); another thread's helper.
  ins.run("d1", "parent", "app_owned", "completed", "2026-11-04T09:00:00Z", p("done"), "delivered");
  ins.run("d2", "parent", "app_owned", "failed", "2026-11-04T09:00:01Z", p("failed"), "acknowledged");
  ins.run("d3", "parent", "app_owned", "interrupted", "2026-11-04T09:00:02Z", p("stopped"), "disposed");
  ins.run("d4", "parent", "provider_native", "cancelled", "2026-11-04T09:00:03Z", p("native"), null);
  ins.run("o1", "other", "app_owned", "running", "2026-11-04T09:00:04Z", p("another thread's"), null);
  db.close();
  withT3(home, () => {
    assert.deepEqual(unfinishedHelpers("parent"), {
      helpers: [
        { title: "queued one", status: "queued", delivery: null, origin: "app_owned" },
        { title: "handing over", status: "completed", delivery: "claimed", origin: "app_owned" },
        { title: "review round 2", status: "running", delivery: null, origin: "app_owned" },
        { title: "odd delivery", status: "completed", delivery: "parked", origin: "app_owned" },
        { title: "", status: "running", delivery: null, origin: "provider_native" },
        { title: "queued wake", status: "completed", delivery: "claimed", origin: "app_owned" },
        { title: "cancelled unstarted", status: "completed", delivery: "claimed", origin: "app_owned" },
        { title: "rolled back", status: "completed", delivery: "claimed", origin: "app_owned" },
      ],
    });
    assert.deepEqual(unfinishedHelpers("nobody"), { helpers: [] }, "a thread with no children");
  });
});

test("unfinishedHelpers errors when it cannot read T3's database", () => {
  const { home, db } = r140Home("helpers-bad", { subagents: false });
  db.close();
  withT3(home, () => assert.ok("error" in unfinishedHelpers("parent"), "a missing table is an error"));
  withT3(join(TMP, "helpers-none"), () =>
    assert.ok("error" in unfinishedHelpers("parent"), "a missing database is an error"),
  );
});

// ── Context size and thread facts ──────────────────

/** A v2 home with the tables the handoff reads; `fill` adds the rows. */
function contextHome(name: string, fill: (db: DatabaseSync) => void): string {
  const home = join(TMP, name);
  mkdirSync(join(home, "userdata"), { recursive: true });
  const db = new DatabaseSync(join(home, "userdata/statev2.sqlite"));
  db.exec(`
    create table orchestration_v2_projection_threads (thread_id TEXT, title TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);
    create table orchestration_v2_projection_messages (thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT);
    create table orchestration_v2_projection_runs (run_id TEXT, thread_id TEXT, ordinal INTEGER, provider TEXT, provider_instance_id TEXT, status TEXT, payload_json TEXT);
    create table orchestration_v2_projection_run_attempts (attempt_id TEXT, thread_id TEXT, run_id TEXT, attempt_ordinal INTEGER);
    create table orchestration_v2_projection_provider_turns (provider_turn_id TEXT, thread_id TEXT, provider_thread_id TEXT, run_attempt_id TEXT, ordinal INTEGER, status TEXT, payload_json TEXT);`);
  fill(db);
  db.close();
  return home;
}

/** One provider turn of thread T on run `run`, attempt `attempt`, provider ordinal `ord`. */
function turn(db: DatabaseSync, run: number, attempt: number, ord: number, payload: string, status = "completed") {
  const runId = `run-${run}`;
  const att = `${runId}-a${attempt}`;
  db.prepare("insert into orchestration_v2_projection_runs values (?,?,?,?,?,?,?)").run(
    runId,
    "T",
    run,
    "claudeAgent",
    "claudeAgent",
    status,
    "{}",
  );
  db.prepare("insert into orchestration_v2_projection_run_attempts values (?,?,?,?)").run(att, "T", runId, attempt);
  db.prepare("insert into orchestration_v2_projection_provider_turns values (?,?,?,?,?,?,?)").run(
    `${att}-t${ord}`,
    "T",
    `pt-${run}`,
    att,
    ord,
    status,
    payload,
  );
}
const used = (n: unknown) => JSON.stringify({ tokenUsage: { usedTokens: n, maxTokens: 1_000_000 } });

function withHome<T>(home: string, fn: () => T): T {
  const old = process.env.T3CODE_HOME;
  process.env.T3CODE_HOME = home;
  try {
    return fn();
  } finally {
    process.env.T3CODE_HOME = old;
  }
}

test("a question belongs to one active T3 run, never an older or ambiguous run", () => {
  const home = contextHome("question", (db) => {
    turn(db, 1, 1, 1, used(200));
    turn(db, 2, 1, 1, used(100), "running");
  });
  withHome(home, () => {
    assert.equal(activeRunId("T"), "run-2");
    assert.throws(() => activeRunId("missing"), /active T3 run/);
    const db = new DatabaseSync(t3Database(home));
    db.exec("update orchestration_v2_projection_runs set status='waiting'");
    db.close();
    assert.throws(() => activeRunId("T"), /active T3 run/);
  });
  withHome(join(TMP, "absent"), () => assert.throws(() => activeRunId("T"), /no T3 database/));
  writeFileSync(t3Database(home), "broken");
  withHome(home, () => assert.throws(() => activeRunId("T"), /cannot read/));
});

test("context is the latest provider turn's usedTokens, running turn included", () => {
  const home = contextHome("ctx-running", (db) => {
    turn(db, 1, 1, 1, used(120_000));
    turn(db, 2, 1, 2, used(401_000), "running");
  });
  assert.deepEqual(
    withHome(home, () => latestContext("T")),
    { used: 401_000, status: "running" },
  );
});

test("a newer run wins over a higher provider ordinal from an earlier account", () => {
  const home = contextHome("ctx-switch", (db) => {
    turn(db, 1, 1, 9, used(390_000));
    turn(db, 2, 1, 1, used(410_000));
  });
  assert.deepEqual(
    withHome(home, () => latestContext("T")),
    { used: 410_000, status: "completed" },
  );
});

test("a later attempt of the same run wins", () => {
  const home = contextHome("ctx-attempt", (db) => {
    turn(db, 1, 1, 1, used(450_000));
    db.prepare("insert into orchestration_v2_projection_run_attempts values (?,?,?,?)").run(
      "run-1-a2",
      "T",
      "run-1",
      2,
    );
    db.prepare("insert into orchestration_v2_projection_provider_turns values (?,?,?,?,?,?,?)").run(
      "run-1-a2-t1",
      "T",
      "pt-x",
      "run-1-a2",
      1,
      "completed",
      used(12_000),
    );
  });
  assert.deepEqual(
    withHome(home, () => latestContext("T")),
    { used: 12_000, status: "completed" },
  );
});

test("after compaction the lower reading is the context", () => {
  const home = contextHome("ctx-compact", (db) => {
    turn(db, 1, 1, 1, used(430_000));
    turn(db, 2, 1, 2, used(90_000));
  });
  assert.deepEqual(
    withHome(home, () => latestContext("T")),
    { used: 90_000, status: "completed" },
  );
});

test("a missing or malformed latest reading never falls back to an older high one", () => {
  const missing = contextHome("ctx-missing", (db) => {
    turn(db, 1, 1, 1, used(900_000));
    turn(db, 2, 1, 2, JSON.stringify({ tokenUsage: null }));
  });
  assert.match(String((withHome(missing, () => latestContext("T")) as { none: string }).none), /no usedTokens/);
  const bad = contextHome("ctx-bad", (db) => {
    turn(db, 1, 1, 1, used(900_000));
    turn(db, 2, 1, 2, "{not json");
  });
  assert.match(String((withHome(bad, () => latestContext("T")) as { none: string }).none), /no usedTokens/);
  const neg = contextHome("ctx-neg", (db) => turn(db, 1, 1, 1, used(-5)));
  assert.match(String((withHome(neg, () => latestContext("T")) as { none: string }).none), /not a token count/);
  const str = contextHome("ctx-str", (db) => turn(db, 1, 1, 1, used("400000")));
  assert.match(String((withHome(str, () => latestContext("T")) as { none: string }).none), /not a token count/);
  const empty = contextHome("ctx-empty", () => {});
  assert.deepEqual(
    withHome(empty, () => latestContext("T")),
    { none: "no provider turn recorded" },
  );
});

test("an unreadable database is an error, never a reading", () => {
  const home = join(TMP, "ctx-nodb");
  mkdirSync(join(home, "userdata"), { recursive: true });
  assert.deepEqual(
    withHome(home, () => latestContext("T")),
    { error: "no T3 database" },
  );
  const broken = join(TMP, "ctx-broken");
  mkdirSync(join(broken, "userdata"), { recursive: true });
  new DatabaseSync(join(broken, "userdata/statev2.sqlite")).close();
  assert.match(String((withHome(broken, () => latestContext("T")) as { error: string }).error), /cannot read/);
});

test("thread facts: payload, first typed message and the latest run's provider", () => {
  const home = contextHome("facts", (db) => {
    db.prepare("insert into orchestration_v2_projection_threads values (?,?,?,?,?)").run(
      "T",
      "demo R2 — x",
      "2026-12-11T00:00:00Z",
      null,
      JSON.stringify({
        projectId: "P",
        worktreePath: "/w",
        branch: "t3/x",
        runtimeMode: "full-access",
        creationSource: "server",
        modelSelection: {
          instanceId: "claudeAgent",
          model: "claude-opus-5-5",
          options: [{ id: "effort", value: "high" }],
        },
        lineage: { parentThreadId: null },
      }),
    );
    const msg = db.prepare("insert into orchestration_v2_projection_messages values (?,?,?,?)");
    msg.run("T", "user", "2026-12-11T00:00:00Z", JSON.stringify({ text: "restart notice", createdBy: "agent" }));
    msg.run("T", "user", "2026-12-11T00:00:01Z", JSON.stringify({ text: "/implement demo r2", createdBy: "user" }));
    msg.run("T", "user", "2026-12-11T00:00:02Z", JSON.stringify({ text: "later", createdBy: "user" }));
    turn(db, 1, 1, 1, used(1));
    db.prepare("insert into orchestration_v2_projection_runs values (?,?,?,?,?,?,?)").run(
      "run-2",
      "T",
      2,
      "codex",
      "codex",
      "running",
      "{}",
    );
  });
  const facts = withHome(home, () => threadFacts("T"));
  assert.ok(facts && !("error" in facts));
  assert.equal(facts.firstTyped, "/implement demo r2");
  assert.equal(facts.provider, "codex");
  assert.equal(facts.payload.worktreePath, "/w");
  assert.equal(facts.title, "demo R2 — x");
  assert.equal(
    withHome(home, () => threadFacts("nope")),
    null,
  );
});

test("a query child that answers 0 with no JSON reads as an error, never a throw", () => {
  const home = contextHome("ctx-silent", (db) => turn(db, 1, 1, 1, used(410_000)));
  for (const [name, body] of [
    ["silent", ""],
    ["garbage", "process.stdout.write('not json\\n');"],
  ] as const) {
    // Only queryV2's `--input-type=module` child takes the early exit.
    const preload = join(TMP, `${name}-child.cjs`);
    writeFileSync(preload, `if (process.execArgv.includes("--input-type=module")) { ${body} process.exit(0); }\n`);
    const old = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = `--require ${preload}`;
    try {
      const ctx = withHome(home, () => latestContext("T"));
      assert.ok("error" in ctx, JSON.stringify(ctx));
      assert.match(ctx.error, /cannot read .*statev2\.sqlite: the query answered no JSON rows/);
      const facts = withHome(home, () => threadFacts("T"));
      assert.ok(facts !== null && "error" in facts, JSON.stringify(facts));
      assert.match(facts.error, /the query answered no JSON rows/);
      assert.deepEqual(
        withHome(home, () => recordedReviewAuthors("T")),
        { error: "cannot read writing-thread provider records: the query answered no JSON rows" },
      );
    } finally {
      if (old === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = old;
    }
  }
});

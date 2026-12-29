// handoff-note.test.ts — the handoff note's shape, where it lives, its lock and
// the readers the close and the review receipt use.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  auditOwnerFor,
  authorThreads,
  type HandoffNote,
  newNote,
  noteOwnerOf,
  notOwners,
  notePath,
  parseNote,
  readNote,
  rowAuditOwner,
  withNoteLock,
  writeNote,
} from "./handoff-note.ts";

const root = mkdtempSync(join(tmpdir(), "handoff-note-"));
after(() => rmSync(root, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** A repo with one commit and a linked worktree, the shape T3 gives a thread. */
function linked(name: string): { main: string; wt: string } {
  const main = join(root, `${name}-main`);
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  git(main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  const wt = join(root, `${name}-wt`);
  git(main, "worktree", "add", "-q", "-b", `t3/${name}`, wt);
  return { main, wt };
}

const note = (over: Partial<HandoffNote> = {}): HandoffNote => ({
  ...newNote({
    project: "projects/web/2026-01-10_demo",
    row: "R2",
    worktree: "/w",
    branch: "t3/demo",
    owner: "A",
    now: "2026-12-11T00:00:00.000Z",
  }),
  ...over,
});

test("the note lives in the worktree's private git dir, never in its tree", () => {
  const { wt } = linked("place");
  const path = notePath(wt);
  assert.ok(path);
  assert.match(path, /\.git\/worktrees\/place-wt\/workbench-handoff\.json$/);
  writeNote(wt, note({ worktree: wt }));
  assert.equal(git(wt, "status", "--porcelain", "--untracked-files=all"), "");
  const read = readNote(wt);
  assert.ok("note" in read && read.note);
  assert.equal(read.note.owner, "A");
  // An atomic write leaves no temporary file beside it.
  const dir = path.replace(/\/[^/]+$/, "");
  assert.deepEqual(
    readdirSync(dir).filter((f) => f.startsWith("workbench-handoff")),
    ["workbench-handoff.json"],
  );
});

test("no note is null; a path outside git has no note path", () => {
  const { wt } = linked("none");
  assert.deepEqual(readNote(wt), { note: null });
  const plain = join(root, "plain");
  mkdirSync(plain);
  assert.equal(notePath(plain), null);
  assert.deepEqual(readNote(plain), { note: null });
});

test("a malformed or foreign note is an error, never a note", () => {
  assert.match(String(parseNote("{")), /not JSON/);
  assert.match(String(parseNote("[]")), /not an object/);
  assert.match(String(parseNote(JSON.stringify({ ...note(), version: 2 }))), /version/);
  assert.match(String(parseNote(JSON.stringify({ ...note(), owner: "" }))), /owner/);
  assert.match(String(parseNote(JSON.stringify({ ...note(), lineage: "A" }))), /lineage/);
  assert.match(
    String(parseNote(JSON.stringify({ ...note(), attempt: { id: "B", state: "maybe", at: "x" } }))),
    /attempt/,
  );
  // The held close's marks: absent is a note from before them; anything else malformed is refused.
  assert.match(String(parseNote(JSON.stringify({ ...note(), holdAdopted: "yes" }))), /holdAdopted is malformed/);
  assert.match(String(parseNote(JSON.stringify({ ...note(), holdAbsorbed: "A" }))), /holdAbsorbed is not a list/);
  assert.match(String(parseNote(JSON.stringify({ ...note(), holdAbsorbed: [""] }))), /holdAbsorbed is not a list/);
  const marked = parseNote(JSON.stringify({ ...note(), holdAdopted: true, holdAbsorbed: ["A"] }));
  assert.ok(typeof marked !== "string" && marked.holdAdopted === true && marked.holdAbsorbed?.[0] === "A");
  const { wt } = linked("bad");
  const path = notePath(wt) as string;
  writeFileSync(path, "{not json");
  const read = readNote(wt);
  assert.ok("error" in read);
  assert.match(read.error, /not JSON/);
});

test("who is not the owner: retired predecessors, revoked and pending candidates", () => {
  const n = note({ owner: "C", lineage: ["A", "B"], revoked: ["X"], attempt: { id: "D", state: "starting", at: "t" } });
  assert.deepEqual(notOwners(n).sort(), ["A", "B", "D", "X"]);
  assert.deepEqual(notOwners(note()), []);
  // A transferred attempt names the owner itself.
  assert.deepEqual(
    notOwners(note({ owner: "B", lineage: ["A"], attempt: { id: "B", state: "transferred", at: "t" } })),
    ["A"],
  );
  assert.deepEqual(authorThreads(n), ["A", "B", "C"]);
});

test("the audit owner follows the row through every successor", () => {
  const { wt } = linked("owner");
  // No note: the closing thread is its own audit owner.
  assert.equal(auditOwnerFor("Z", wt), "Z");
  writeNote(wt, note({ worktree: wt, owner: "C", lineage: ["A", "B"], auditOwner: "A" }));
  assert.equal(auditOwnerFor("C", wt), "A");
  assert.equal(noteOwnerOf(wt), "C");
  // A thread the note does not name as owner keeps its own id.
  assert.equal(auditOwnerFor("B", wt), "B");
  assert.equal(auditOwnerFor("Q", join(root, "missing")), "Q");
});

test("the lock admits one writer and breaks a stale lock", () => {
  const { wt } = linked("lock");
  const lock = `${notePath(wt)}.lock`;
  assert.equal(
    withNoteLock(wt, () => {
      assert.ok(existsSync(lock));
      assert.throws(() => withNoteLock(wt, () => 1, 200), /lock/);
      return 7;
    }),
    7,
  );
  assert.ok(!existsSync(lock));
  // A lock left by a process that died long ago is broken, not waited on forever.
  writeFileSync(lock, "dead");
  const old = new Date(Date.now() - 120_000);
  utimesSync(lock, old, old);
  assert.equal(
    withNoteLock(wt, () => 3, 500),
    3,
  );
});

test("a close's audit owner is the row's, found in whichever ledger worktree holds the note", () => {
  const { wt } = linked("row-owner");
  const sat = join(root, "plain-sat");
  mkdirSync(sat);
  assert.equal(rowAuditOwner("C", [sat, wt]), "C");
  writeNote(wt, note({ worktree: wt, owner: "C", lineage: ["A", "B"], auditOwner: "A" }));
  // The satellite has no note; the row's primary worktree decides for every repo.
  assert.equal(rowAuditOwner("C", [sat, wt]), "A");
  assert.equal(rowAuditOwner("B", [sat, wt]), "B");
  assert.equal(rowAuditOwner("C", []), "C");
});

test("a worktree git cannot read is an error, never 'no note'", async () => {
  const { chmodSync } = await import("node:fs");
  const { wt } = linked("denied");
  writeNote(wt, note({ worktree: wt }));
  chmodSync(wt, 0o000);
  try {
    const r = readNote(wt);
    assert.ok("error" in r, JSON.stringify(r));
    assert.match(r.error, /cannot find the git dir/);
  } finally {
    chmodSync(wt, 0o755);
  }
  // A path that is gone has no note.
  assert.deepEqual(readNote(join(root, "gone-worktree")), { note: null });
});

test("a worktree behind an unreadable parent is an error, never 'no note'", async () => {
  const { chmodSync } = await import("node:fs");
  const { wt } = linked("behind");
  writeNote(wt, note({ worktree: wt }));
  const parent = join(root, "locked-parent");
  mkdirSync(parent);
  const inside = join(parent, "wt");
  const { symlinkSync } = await import("node:fs");
  symlinkSync(wt, inside);
  chmodSync(parent, 0o000);
  try {
    const r = readNote(inside);
    assert.ok("error" in r, JSON.stringify(r));
    assert.match(r.error, /cannot reach .*EACCES/);
  } finally {
    chmodSync(parent, 0o755);
  }
});

test("only a committed transfer chain qualifies a predecessor, legacy pending and changed owners stay visible", async () => {
  const { transferFor } = await import("./handoff-note.ts");
  const n = note({
    owner: "B",
    lineage: ["A"],
    attempt: { id: "B", state: "transferred", at: "2026-12-11T00:00:00Z" },
    settle: { A: { state: "pending", tries: 0 } },
  });
  assert.equal(transferFor(n, "A"), null);
  n.settle.A.transfer = { successor: "B", readyAt: "2026-12-11T00:00:00Z", at: "2026-12-11T00:00:01Z", retired: true };
  assert.equal(transferFor(n, "A")?.successor, "B");
  assert.equal(transferFor({ ...n, owner: "C" }, "A"), null);
  assert.equal(transferFor({ ...n, revoked: ["B"] }, "A"), null);
  assert.equal(transferFor({ ...n, auditOwner: "B" }, "A"), null);
  n.settle.A.transfer.retired = false;
  assert.equal(transferFor(n, "A"), null);
});

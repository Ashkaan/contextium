#!/usr/bin/env -S node --experimental-strip-types --test
// end-of-turn.test.ts — the end-of-turn check, run as a program.
//
// Each case gets its own thread id under a throwaway HOME, so its state folder
// (~/.cache/workbench/threads/<id>/) starts empty; WORKBENCH_THREAD_ID names
// the thread, as thread.ts allows a suite to. The payloads are the ones the
// harnesses sent in a measured run (tests/fixtures/end-of-turn/),
// with their cwd and reply replaced. A ledger worktree is a clone of a local
// bare repo, so "landed" means pushed to that origin.
//
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/end-of-turn.test.ts

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { newNote, writeNote } from "../../implement/scripts/handoff-note.ts";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { CHILD_LIMIT_MS, waitUntil } from "../../../packages/test-limits/test-limits.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "end-of-turn.ts");
const FIX = join(HERE, "tests", "fixtures", "end-of-turn");
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "end-of-turn-test-")));
const HOME = join(ROOT, "home");
const CWD = join(ROOT, "cwd");
mkdirSync(CWD, { recursive: true });
after(() => rmSync(ROOT, { recursive: true, force: true }));

const PROOF = "origin/main is at 0123456789abcdef0123456789abcdef01234567 — closing this tab loses nothing.";
const REPORT = `**Shipped:** a thing\n\n**Journal:** [x.md](<x.md>)\n\n${PROOF}\n`;

type H = "claude" | "codex" | "grok";
const fixture = (name: string): Record<string, unknown> => JSON.parse(readFileSync(join(FIX, `${name}.json`), "utf8"));

/** A payload as harness `h` sends it, from the captured fixtures. */
function payload(
  h: H,
  reply: string | null,
  second = false,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  if (h === "grok") {
    const p = { ...fixture("grok-stop"), cwd: CWD, stopHookActive: second, stop_hook_active: second };
    return reply === null ? { ...p, ...extra } : { ...p, lastAssistantMessage: reply, ...extra };
  }
  return {
    ...fixture(`${h}-${second ? "second" : "first"}-stop`),
    cwd: CWD,
    stop_hook_active: second,
    last_assistant_message: reply,
    ...extra,
  };
}

interface Thread {
  tid: string;
  state: string;
  file: (name: string) => string;
  put: (name: string, body?: string) => void;
  /** End a turn: run the check on a payload. */
  end: (
    p: unknown,
    opts?: { harness?: string | null; covered?: string; tid?: string | null; slot?: string; t3?: string },
  ) => Run;
  pause: (q: string) => Run;
}
interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function thread(): Thread {
  const tid = randomUUID();
  const state = join(HOME, ".cache", "workbench", "threads", tid);
  mkdirSync(state, { recursive: true });
  const env = (o: { covered?: string; tid?: string | null; slot?: string; t3?: string } = {}) => {
    // T3CODE_HOME is a throwaway too, never the live ~/.t3: the fixtures carry
    // real session ids (the helper rule looks each one up).
    const e: NodeJS.ProcessEnv = { ...process.env, HOME, T3CODE_HOME: o.t3 ?? join(ROOT, "no-t3") };
    if (o.slot !== undefined) e.WORKBENCH_REVIEW_SLOT = o.slot;
    else delete e.WORKBENCH_REVIEW_SLOT;
    if (o.tid !== null) e.WORKBENCH_THREAD_ID = o.tid ?? tid;
    else delete e.WORKBENCH_THREAD_ID;
    if (o.covered !== undefined) e.END_OF_TURN_TEST_COVERED = o.covered;
    else delete e.END_OF_TURN_TEST_COVERED;
    return e;
  };
  const exec = (
    args: string[],
    input: string,
    o: { covered?: string; tid?: string | null; slot?: string; t3?: string } = {},
  ): Run => {
    const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], {
      input,
      encoding: "utf8",
      cwd: CWD,
      env: env(o),
    });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  return {
    tid,
    state,
    file: (n) => join(state, n),
    put: (n, body = "") => writeFileSync(join(state, n), body),
    end: (p, o = {}) =>
      exec(
        o.harness === null ? [] : ["--harness", o.harness ?? "claude"],
        typeof p === "string" ? p : JSON.stringify(p),
        o,
      ),
    pause: (q) => exec(["--pause", q], ""),
  };
}

const closed = (t: Thread, report = REPORT): void => {
  t.put("closed");
  t.put("report", report);
};
const stateLog = (t: Thread): string =>
  existsSync(t.file("end-of-turn.log")) ? readFileSync(t.file("end-of-turn.log"), "utf8") : "";
const globalLog = (): string => {
  const f = join(HOME, ".cache", "workbench", "end-of-turn.log");
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};

// ── A ledger worktree: a clone of a bare origin ───────────────────────────

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function worktree(): string {
  const d = mkdtempSync(join(ROOT, "repo-"));
  git(d, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(d, "clone", "-q", join(d, "origin.git"), "wt");
  const wt = join(d, "wt");
  writeFileSync(join(wt, "a.txt"), "a\n");
  git(wt, "add", "a.txt");
  git(wt, "commit", "-q", "-m", "a");
  git(wt, "push", "-q", "origin", "HEAD:main");
  git(wt, "remote", "set-head", "origin", "main");
  return wt;
}
const land = (wt: string): void => {
  git(wt, "add", "-A");
  if (git(wt, "status", "--porcelain").trim()) git(wt, "commit", "-q", "-m", "work");
  git(wt, "push", "-q", "origin", "HEAD:main");
};
const ledger = (t: Thread, ...wts: string[]): void =>
  t.put("worktrees", wts.map((w) => `${w}\t${w}\tbranch\n`).join(""));

const PASTE =
  /Paste the close report \(saved at .*\/report\) verbatim, ending with its last line:\n\n\*\*Shipped:\*\* a thing\n[\s\S]*\norigin\/main is at 0123[^\n]*\n\n/;
const UNLANDED = /This thread closed earlier and has work not landed: run \/close\./;
const PAUSE = /--pause "<question>"/;

// ── The proof line reaches the user ───────────────────────────────────────

test("no state folder for the thread: allowed, nothing written", () => {
  const t = thread();
  rmSync(t.state, { recursive: true });
  assert.equal(t.end(payload("claude", "Hi")).code, 0);
  assert.ok(!existsSync(t.state));
});

test("a report not delivered: refused every first stop until a reply carries its last line; the second stop passes", () => {
  const t = thread();
  closed(t);
  const first = t.end(payload("claude", "Done, all landed."));
  assert.equal(first.code, 2, first.stderr);
  assert.match(first.stderr, PASTE);
  assert.match(first.stderr, PAUSE, "the refusal says how to ask the user something");
  const second = t.end(payload("claude", "Done.", true));
  assert.equal(second.code, 0, "the second stop of the turn passes");
  assert.ok(!existsSync(t.file("report-delivered")), "…without marking the report delivered");
  assert.equal(t.end(payload("claude", "Anything else?")).code, 2, "the next turn's first stop is refused again");
  const carried = t.end(payload("claude", `**Shipped:** a thing\n\n${PROOF}`));
  assert.equal(carried.code, 0, carried.stderr);
  assert.ok(existsSync(t.file("report-delivered")), "a reply carrying the line marks it delivered");
  assert.equal(t.end(payload("claude", "Later chat.")).code, 0, "once delivered, later turns are not checked");
});

test("Codex's payload is read the same way, and a rewrapped line still counts", () => {
  const t = thread();
  closed(t);
  assert.equal(t.end(payload("codex", "Closed."), { harness: "codex" }).code, 2);
  const wrapped = PROOF.replace(" is at ", "\n is   at ");
  assert.equal(t.end(payload("codex", wrapped), { harness: "codex" }).code, 0);
  assert.ok(existsSync(t.file("report-delivered")));
});

test("a corrected reply on the second stop that carries the line marks it delivered; the next ordinary turn passes", () => {
  const t = thread();
  closed(t);
  assert.equal(t.end(payload("claude", "Done.")).code, 2);
  assert.equal(t.end(payload("claude", PROOF, true)).code, 0);
  assert.ok(existsSync(t.file("report-delivered")));
  assert.equal(t.end(payload("claude", "Hello again.")).code, 0);
});

test("an empty reply lacks the line; an empty report is allowed and logged", () => {
  const t = thread();
  closed(t);
  assert.equal(t.end(payload("claude", "")).code, 2, "an empty reply is refused");
  const e = thread();
  closed(e, "\n\n");
  assert.equal(e.end(payload("claude", "Hi")).code, 0);
  assert.match(stateLog(e), /report is empty/);
});

test("held: allowed, even with an older report undelivered", () => {
  const t = thread();
  closed(t);
  t.put("held", "subject\n");
  assert.equal(t.end(payload("claude", "Running the live checks.")).code, 0);
});

// ── a thread that closed closes again ────────────────────────────────

test("closed with a dirty worktree: refused every turn until a new close lands it; two cycles", () => {
  const t = thread();
  const wt = worktree();
  ledger(t, wt);
  closed(t);
  t.put("report-delivered");
  assert.equal(t.end(payload("claude", "Hi")).code, 0, "clean after the close");
  writeFileSync(join(wt, "later.txt"), "later\n");
  const r = t.end(payload("claude", "I changed a file."));
  assert.equal(r.code, 2);
  assert.match(r.stderr, UNLANDED);
  assert.match(r.stderr, PAUSE);
  assert.equal(t.end(payload("claude", "Ok.", true)).code, 0, "the second stop passes");
  assert.equal(t.end(payload("claude", "Next turn.")).code, 2, "the next turn is refused again");
  land(wt);
  assert.equal(t.end(payload("claude", "Landed.")).code, 0, "a new close landed it");
  writeFileSync(join(wt, "again.txt"), "again\n");
  assert.equal(t.end(payload("claude", "More work.")).code, 2, "the second cycle is refused too");
  land(wt);
  assert.equal(t.end(payload("claude", "Landed again.")).code, 0);
});

test("a review-chain vendor running in a closed thread's worktree is allowed and logged, never told to close", () => {
  const t = thread();
  const wt = worktree();
  ledger(t, wt);
  closed(t);
  t.put("report-delivered");
  writeFileSync(join(wt, "spec.md"), "a spec under review\n");
  assert.equal(t.end(payload("codex", "F1: the spec misses a case.")).code, 2, "a session turn is still refused");
  const r = t.end(payload("codex", "F1: the spec misses a case."), { harness: "codex", slot: "codex" });
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stderr, UNLANDED);
  assert.match(stateLog(t) + globalLog(), /review-chain codex subprocess/);
});

test("closed with a commit not pushed: refused", () => {
  const t = thread();
  const wt = worktree();
  ledger(t, wt);
  closed(t);
  t.put("report-delivered");
  writeFileSync(join(wt, "c.txt"), "c\n");
  git(wt, "add", "c.txt");
  git(wt, "commit", "-q", "-m", "c");
  assert.match(t.end(payload("claude", "Committed.")).stderr, UNLANDED);
});

test("one worktree unreadable and another unlanded, in either order: refused; unreadable alone: allowed and logged", () => {
  const broken = mkdtempSync(join(ROOT, "not-git-"));
  for (const order of ["broken first", "broken last"]) {
    const t = thread();
    const wt = worktree();
    writeFileSync(join(wt, "dirty.txt"), "d\n");
    if (order === "broken first") ledger(t, broken, wt);
    else ledger(t, wt, broken);
    closed(t);
    t.put("report-delivered");
    assert.equal(t.end(payload("claude", "Hi")).code, 2, order);
  }
  const t = thread();
  ledger(t, broken);
  closed(t);
  t.put("report-delivered");
  assert.equal(t.end(payload("claude", "Hi")).code, 0);
  assert.match(stateLog(t), /could not be read; not refused/);
});

// ── Errors allow ──────────────────────────────────────────────────────────

test("a field of the wrong type, no message this turn, or a payload that is not JSON: allowed and logged", () => {
  const t = thread();
  closed(t);
  assert.equal(t.end(payload("claude", "Hi", false, { stop_hook_active: "no" })).code, 0);
  assert.match(globalLog(), /payload field stop_hook_active is string/);
  assert.equal(t.end(payload("codex", null), { harness: "codex" }).code, 0, "Codex sends null when the turn has none");
  assert.match(globalLog(), /payload field last_assistant_message is null/);
  assert.equal(t.end("not json").code, 0);
  assert.match(globalLog(), /the payload is not JSON/);
});

test("a thread that cannot be resolved: allowed and logged", () => {
  const t = thread();
  const r = t.end(payload("claude", "Hi"), { tid: null });
  assert.equal(r.code, 0, r.stderr);
  assert.match(globalLog(), /no thread for /);
});

test("an error inside the check (an unreadable report): allowed and logged", () => {
  const t = thread();
  closed(t);
  chmodSync(t.file("report"), 0o000);
  try {
    assert.equal(t.end(payload("claude", "Hi")).code, 0);
    assert.match(stateLog(t), /EACCES/);
  } finally {
    chmodSync(t.file("report"), 0o644);
  }
});

// ── only a covered harness is checked ─────────────────────────────

test("an uncovered harness, no --harness, and Grok through the Claude settings file are all allowed", () => {
  const t = thread();
  closed(t);
  assert.equal(t.end(payload("claude", "Hi"), { harness: null }).code, 0, "no --harness");
  assert.equal(
    t.end(payload("grok", "Hi"), { harness: "grok", covered: "claude,codex" }).code,
    0,
    "Grok when it is not covered",
  );
  assert.equal(
    t.end(payload("grok", "Hi"), { harness: "claude", covered: "claude,codex" }).code,
    0,
    "a Grok payload through the Claude manifest when Grok is not covered",
  );
  assert.equal(
    t.end(payload("grok", "Hi", false, { last_assistant_message: "Hi" }), { harness: "codex", covered: "claude,codex" }).code,
    0,
    "a Grok payload through the manifest Codex reads, which Grok's hooks file links to, even with Codex's field, when Grok is not covered",
  );
  assert.equal(t.end(payload("codex", "Hi"), { harness: "codex" }).code, 2, "Codex itself is still checked");
  assert.equal(
    t.end(payload("claude", "Hi"), { covered: "codex", harness: "claude" }).code,
    0,
    "Claude when only Codex is",
  );
  assert.equal(t.end(payload("claude", "Hi")).code, 2, "Claude itself is still checked");
});

test("Grok, when covered: the reply is this turn's agent chunks from its transcript, never an earlier turn's", () => {
  const t = thread();
  closed(t);
  const transcript = join(ROOT, `updates-${t.tid}.jsonl`);
  const row = (kind: string, text: string) =>
    JSON.stringify({
      method: "session/update",
      params: { update: { sessionUpdate: kind, content: { type: "text", text } } },
    });
  writeFileSync(
    transcript,
    [
      row("user_message_chunk", "close it"),
      row("agent_message_chunk", PROOF),
      row("user_message_chunk", "thanks"),
      row("agent_message_chunk", "You're "),
      row("agent_message_chunk", "welcome."),
      "junk",
    ].join("\n"),
  );
  const p = payload("grok", null, false, { transcriptPath: transcript });
  const r = t.end(p, { harness: "grok", covered: "claude,codex,grok" });
  assert.equal(r.code, 2, "the earlier turn's line does not count for this turn");
  writeFileSync(
    transcript,
    [
      row("user_message_chunk", "close it"),
      row("agent_message_chunk", "Shipped. "),
      row("agent_message_chunk", PROOF),
    ].join("\n"),
  );
  assert.equal(t.end(p, { harness: "grok", covered: "claude,codex,grok" }).code, 0);
  assert.ok(existsSync(t.file("report-delivered")));
  const none = payload("grok", null, false, { transcriptPath: join(ROOT, "absent.jsonl") });
  assert.equal(
    t.end(none, { harness: "grok", covered: "claude,codex,grok" }).code,
    0,
    "an unreadable transcript allows",
  );
});

// ── Grok on the real covered list, from a captured run ───────────────────────
//
// The captures keep `<cwd>`, `<transcript>` and `<session>` in place of the
// run's paths and session id. No case here sets `covered`, so these read
// COVERED.

/** A captured Grok payload, its placeholders filled. */
function grokCapture(name: string, transcript: string): Record<string, unknown> {
  const raw = readFileSync(join(FIX, `${name}.json`), "utf8")
    .replaceAll("<cwd>", CWD)
    .replaceAll("<transcript>", transcript)
    .replaceAll("<session>", `grok-test-${randomUUID()}`);
  return JSON.parse(raw);
}

test("Grok, covered: its captured first stop is refused while the report is undelivered, and its second stop passes", () => {
  const t = thread();
  closed(t);
  const transcript = join(FIX, "grok-transcript.jsonl");
  const first = t.end(grokCapture("grok-first-stop", transcript), { harness: "claude" });
  assert.equal(first.code, 2, "the first stop of a Grok turn through the Claude manifest");
  assert.match(first.stderr, /Paste the close report/);
  assert.ok(!existsSync(t.file("report-delivered")));
  assert.equal(
    t.end(grokCapture("grok-first-stop", transcript), { harness: "grok" }).code,
    2,
    "through --harness grok",
  );
  assert.equal(
    t.end(grokCapture("grok-second-stop", transcript), { harness: "claude" }).code,
    0,
    "the second stop always passes",
  );
});

test("Grok, covered: delivery is found in its real transcript when the payload carries no reply", () => {
  const t = thread();
  closed(t);
  // Grok's shutdown stop carries no `lastAssistantMessage`, so the reply comes
  // from the transcript.
  const bare = (transcript: string) => {
    const p = grokCapture("grok-first-stop", transcript);
    delete p.lastAssistantMessage;
    delete p.last_assistant_message;
    return p;
  };
  const real = readFileSync(join(FIX, "grok-transcript.jsonl"), "utf8");
  const undelivered = join(ROOT, `grok-real-${t.tid}.jsonl`);
  writeFileSync(undelivered, real);
  assert.equal(t.end(bare(undelivered), { harness: "claude" }).code, 2, "the real transcript lacks the line");
  const chunk = JSON.stringify({
    method: "session/update",
    params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `\n\n${PROOF}` } } },
  });
  const delivered = join(ROOT, `grok-delivered-${t.tid}.jsonl`);
  writeFileSync(delivered, `${real.trimEnd()}\n${chunk}\n`);
  assert.equal(t.end(bare(delivered), { harness: "claude" }).code, 0);
  assert.ok(existsSync(t.file("report-delivered")), "report-delivered written from the transcript");
});

// ── US5: a question after a close pauses it ───────────────────────────────

const Q = "Which plan should I keep?";

test("--pause refuses an empty question; records both markers otherwise, before any close too", () => {
  const t = thread();
  assert.equal(t.pause("  ").code, 2);
  const early = thread();
  // No close yet (a session asking mid-way): recorded, and the asking reply is checked.
  assert.equal(early.pause(Q).code, 0, "a question before any close is recorded");
  assert.ok(existsSync(early.file("reopened")));
  assert.equal(early.end(payload("claude", "Still working on it.")).code, 2, "a reply without it is refused");
  assert.ok(!existsSync(early.file("asked")), "a question never asked is not recorded as asked");
  closed(t);
  const r = t.pause(Q);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(t.file("paused"), "utf8").trim(), Q);
  assert.ok(existsSync(t.file("reopened")));
  t.pause("Second question?");
  assert.equal(readFileSync(t.file("paused"), "utf8").trim(), "Second question?", "a second pause replaces the first");
});

test("a held close's question is checked like any other: refused without it, recorded as asked with it", () => {
  const t = thread();
  t.put("held", "subject\n");
  const r = t.pause(Q);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(readFileSync(t.file("paused"), "utf8").trim(), Q);
  const omit = t.end(payload("claude", "Still checking."));
  assert.equal(omit.code, 2, "the hold no longer lets a reply skip the recorded question");
  assert.match(omit.stderr, /Ask it in these words/);
  assert.ok(!existsSync(t.file("asked")));
  assert.ok(existsSync(t.file("paused")), "the question is kept for the retry");
  // The retry, with no second --pause: the second stop that asks it marks it asked.
  assert.equal(t.end(payload("claude", `Live check failed:\n${Q}`, true)).code, 0);
  assert.ok(existsSync(t.file("asked")), "asked is written when the retry carries the question");
  assert.ok(!existsSync(t.file("paused")));
  assert.equal(t.end(payload("claude", "Waiting on the user.")).code, 0, "held still allows later turns");
});

test("a new --pause clears the earlier question's asked mark until its own reply asks it", () => {
  const t = thread();
  closed(t);
  t.pause(Q);
  assert.equal(t.end(payload("claude", Q)).code, 0);
  assert.ok(existsSync(t.file("asked")));
  t.pause("A second question?");
  assert.ok(!existsSync(t.file("asked")), "the second question has not reached the user yet");
  assert.equal(t.end(payload("claude", "A second question?")).code, 0);
  assert.ok(existsSync(t.file("asked")));
});

// A question asked without --pause first was refused after the client had shown
// it, and the user saw it twice. A reply that asks in the numbered form is its
// own record.
test("a reply asking a numbered question with lettered choices, with no --pause, is recorded as asked and passes", () => {
  const ask =
    "Row 4 of 4\n\nThe claim is true.\n\n1. Should I fix this?\n\n   a. Fix it now (recommended)\n\n   b. Close it as rejected\n";
  // Report not delivered (rule 6): the same pass --pause would have given.
  const t = thread();
  closed(t);
  const r = t.end(payload("claude", ask));
  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(t.file("asked")), "asked is written");
  assert.ok(existsSync(t.file("reopened")), "the close is paused for the answer");
  assert.ok(!existsSync(t.file("paused")));
  assert.equal(t.end(payload("claude", "The answer handled.")).code, 2, "a later turn without a new close is refused");
  // Already paused for an earlier answer (rule 5): the next question passes too.
  const u = thread();
  closed(u);
  u.put("report-delivered");
  u.put("reopened");
  const next = u.end(payload("claude", ask));
  assert.equal(next.code, 0, next.stderr);
  assert.ok(existsSync(u.file("asked")));
  // An earlier --pause asked in other words: the numbered question settles it.
  const v = thread();
  closed(v);
  v.pause(Q);
  assert.equal(v.end(payload("claude", ask)).code, 0);
  assert.ok(!existsSync(v.file("paused")), "the recorded question is consumed");
  assert.ok(existsSync(v.file("asked")));
  // Prose with no lettered choices is not a question in the form.
  const w = thread();
  closed(w);
  w.put("report-delivered");
  w.put("reopened");
  for (const list of [
    "1. Fixed the guide.\n2. Ruled the issue.",
    "1. Tests passed\n   a. Unit tests passed\n   b. End to end passed",
    "Ready?\n\n1. Tests passed\n\n   a. Unit tests passed",
    "1. Is it live? Yes.\n\n2. Tests passed\n\n   a. Unit tests passed",
    "1. Tests passed\n\nThe FAQ now says What changed?\n\na. Unit tests passed",
    "1. Is it live? Yes.\n\nTests passed\n\na. Unit tests passed",
    "1. Is it live? Yes.\n\nTests passed\n\na. Unit tests passed\n\nb. End to end passed",
    "1. Is it live? It is.\n\nTests passed\n\na. Unit tests passed",
  ])
    assert.equal(w.end(payload("claude", list)).code, 2, list);
  assert.ok(!existsSync(w.file("asked")));
  // What explains a question stands between it and its choices.
  for (const explained of [
    "1. **Publish now?**\n\nThe tests passed and the review is done.\n\na. Publish\n\nb. Wait",
    "1. Publish now? The tests passed.\n\na. Publish\n\nb. Wait",
    "1. Publish now? No rush.\n\n   The tests passed.\n\n   a. Publish\n\n   b. Wait",
    "1. Publish now?\n   a. Publish\n   b. Wait",
    "1. Publish now? No, really, it’s your call.\n\na. Publish\n\nb. Wait",
    "1. Publish now? No rush.\n\nThe tests passed and the review is done.\n\na. Publish\n\nb. Wait",
  ]) {
    const x = thread();
    closed(x);
    assert.equal(x.end(payload("claude", explained)).code, 0, explained);
    assert.ok(existsSync(x.file("asked")), explained);
  }
});

test("the asking turn passes when the reply carries the question; every later turn is refused until a new close", () => {
  const t = thread();
  closed(t);
  assert.equal(t.pause(Q).code, 0);
  const ask = t.end(payload("claude", `Before I go on:\n${Q}`));
  assert.equal(ask.code, 0, ask.stderr);
  assert.ok(!existsSync(t.file("paused")), "the pause is consumed");
  for (const reply of ["Keep plan A, done.", PROOF, "No files changed."]) {
    const r = t.end(payload("claude", reply));
    assert.equal(r.code, 2, reply);
    assert.match(r.stderr, /This close is paused for the user's answer: deal with it and close again/);
  }
  assert.equal(t.end(payload("claude", "ok", true)).code, 0, "its second stop passes");
  rmSync(t.file("reopened")); // what land.ts does when a new close completes (land-cases Case 8)
  assert.equal(t.end(payload("claude", "Closed again.")).code, 0);
});

// The remote advances in its own clone. The build cannot see that
// change through origin/main until the command actually fetches.
const CHOICES = "1. Which plan?\n\na. A\n\nb. B";
const RULE = ".agents/skills/implement-audit/SKILL.md";
const BEFORE = "The unattended loop stops here.\n";
const AFTER = "After the final review: closing rounds, up to three, and nobody is asked.\n";
const ACCOUNT = '{"round":3,"final":true,"closing":0}';

function build() {
  const t = thread();
  const wt = worktree();
  const prod = worktree();
  const edit = (repo: string, file: string, body: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), body);
  };
  edit(wt, ".agents/skills/close/scripts/land.ts", "// Workbench");
  edit(wt, RULE, BEFORE);
  land(wt);
  const head = git(wt, "rev-parse", "HEAD").trim();
  const upstream = join(dirname(wt), "publisher");
  git(wt, "clone", "-q", join(dirname(wt), "origin.git"), upstream);
  const publish = (file = RULE, body = AFTER) => {
    edit(upstream, file, body);
    land(upstream);
    return git(upstream, "rev-parse", "HEAD").trim();
  };
  t.put("review.json", ACCOUNT);
  ledger(t, prod, wt);
  const t3 = t3Home({ native: t.tid, helper: HELPER });
  const db = new DatabaseSync(join(t3, "userdata/statev2.sqlite"));
  db.exec("create table orchestration_v2_projection_runs (thread_id text, run_id text, status text)");
  db.prepare("insert into orchestration_v2_projection_runs values (?,?,?)").run(t.tid, "first", "running");
  db.close();
  const env = {
    ...process.env,
    HOME,
    T3CODE_HOME: t3,
    WORKBENCH_THREAD_ID: t.tid,
    WORKBENCH_REVIEW_SLOT: "",
    GIT_TRACE: t.file("git.log"),
  };
  const cli = (args: string[], cwd = wt, extra: NodeJS.ProcessEnv = {}, script = SCRIPT, input = ""): Run => {
    const r = spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], {
      encoding: "utf8",
      cwd,
      env: { ...env, ...extra },
      input,
    });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const before = (cwd = wt, extra: NodeJS.ProcessEnv = {}, script = SCRIPT) =>
    cli(["--before-ask"], cwd, extra, script);
  const stop = (reply = CHOICES, second = false, session = "native") =>
    t.end(payload("claude", reply, second, { cwd: prod, session_id: session }), { t3 });
  const receipt = t.file("before-ask.json");
  const fetches = () => readFileSync(t.file("git.log"), "utf8").match(/built-in: git fetch /g)?.length ?? 0;
  return { t, wt, prod, head, publish, edit, t3, cli, before, stop, receipt, fetches };
}

function result(r: Run, code: number, line: string) {
  assert.deepEqual(r, { code, stdout: line + "\n", stderr: "" });
}

test("preflight skips nonbuilds and helpers, refuses wrong roots, and a silent old CLI supplies no proof", () => {
  const b = build();
  const { t, wt, prod, before, cli, receipt } = b;
  result(before(wt, { WORKBENCH_REVIEW_SLOT: "codex" }), 0, "SKIPPED helper");
  result(before(wt, { WORKBENCH_THREAD_ID: HELPER }), 0, "SKIPPED helper");
  const old = join(wt, "old.ts");
  writeFileSync(old, "// --before-ask was unknown\n");
  assert.deepEqual(before(wt, {}, old), { code: 0, stdout: "", stderr: "" });
  assert.equal(cli(["--check-ask"]).code, 1);
  assert.equal(cli(["--pause", Q]).code, 2);
  assert.ok(!existsSync(t.file("paused")));
  result(before(prod), 1, "UNAVAILABLE run from the ledger's Workbench root");
  result(before(CWD), 1, "UNAVAILABLE run from the ledger's Workbench root");
  rmSync(t.file("review.json"));
  result(before(), 0, "SKIPPED no review");
  assert.ok(!existsSync(receipt));
  assert.equal(b.stop().code, 0);
});

test("a predecessor with a transferred ledger can use the question CLI without the successor's build proof", () => {
  const b = build();
  const note = newNote({ worktree: b.wt, branch: "main", owner: b.t.tid, project: "p", row: "R1", now: "now" });
  b.t.put("worktrees");
  writeNote(b.wt, note);
  result(b.before(), 1, "UNAVAILABLE missing worktree ledger for handoff");
  note.owner = "successor";
  writeNote(b.wt, note);
  result(b.before(), 1, "UNAVAILABLE missing worktree ledger for handoff");
  note.lineage = [b.t.tid];
  writeNote(b.wt, note);
  result(b.before(), 0, "SKIPPED no review");
  result(b.cli(["--check-ask", "--user-only"]), 0, "SKIPPED no review");
  assert.equal(b.cli(["--pause", Q]).code, 0);
  assert.ok(!existsSync(b.receipt));
  assert.equal(b.fetches(), 0);
  rmSync(b.t.file("worktrees"));
  result(b.before(), 1, "UNAVAILABLE missing worktree ledger for handoff");
});

test("the Stop hook records a predecessor's question without requiring build proof", () => {
  const b = build();
  const note = newNote({ worktree: b.wt, branch: "main", owner: b.t.tid, project: "p", row: "R1", now: "now" });
  writeNote(b.wt, { ...note, owner: "successor", lineage: [b.t.tid] });
  b.t.put("worktrees");
  const stopped = b.t.end(payload("claude", CHOICES, false, { cwd: join(b.wt, ".agents/skills"), session_id: "native" }), {
    t3: b.t3,
  });
  assert.deepEqual(stopped, { code: 0, stdout: "", stderr: "" });
  assert.ok(existsSync(b.t.file("asked")));
});

test("the Stop hook accepts a predecessor's follow-up after a question reopened the close", () => {
  const b = build();
  const note = newNote({ worktree: b.wt, branch: "main", owner: b.t.tid, project: "p", row: "R1", now: "now" });
  b.t.put("worktrees");
  b.t.put("reopened");
  const stop = () =>
    b.t.end(payload("claude", "The build continues in the successor.", false, { cwd: b.wt, session_id: "native" }), {
      t3: b.t3,
    });
  writeNote(b.wt, { ...note, owner: "successor" });
  assert.match(stop().stderr, /close is paused/);
  writeNote(b.wt, { ...note, owner: "next-successor", lineage: [b.t.tid, "successor"] });
  assert.deepEqual(stop(), { code: 0, stdout: "", stderr: "" });
  closed(b.t);
  assert.match(stop().stderr, PASTE, "an undelivered report still needs to be carried");
});

test("a predecessor can follow up when Git reports a symlink to the handoff worktree", () => {
  const b = build();
  const note = newNote({ worktree: b.wt, branch: "main", owner: b.t.tid, project: "p", row: "R1", now: "now" });

  const alias = join(dirname(b.wt), "worktree-alias");
  symlinkSync(b.wt, alias, "dir");
  const bin = join(dirname(b.wt), "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
if (args.join(" ") === "rev-parse --show-toplevel") console.log(${JSON.stringify(alias)});
else process.exitCode = spawnSync("git", args, {
  stdio: "inherit",
  env: { ...process.env, PATH: ${JSON.stringify(process.env.PATH)} },
}).status ?? 1;
`,
    { mode: 0o755 },
  );
  const env = { PATH: `${bin}:${process.env.PATH}` };
  writeNote(b.wt, note);
  result(b.before(alias, env), 0, `CURRENT ${b.head}`);

  writeNote(b.wt, { ...note, owner: "successor", lineage: [b.t.tid] });
  b.t.put("worktrees");
  b.t.put("reopened");
  result(b.before(alias, env), 0, "SKIPPED no review");
});

test("a reopened close stays paused when the ledger is missing or unreadable", () => {
  const b = build();
  const note = newNote({ worktree: b.wt, branch: "main", owner: b.t.tid, project: "p", row: "R1", now: "now" });
  writeNote(b.wt, { ...note, owner: "successor", lineage: [b.t.tid] });
  b.t.put("reopened");
  rmSync(b.t.file("worktrees"));
  const stop = () => b.t.end(payload("claude", "Follow-up.", false, { cwd: b.wt, session_id: "native" }), { t3: b.t3 });
  assert.match(stop().stderr, /close is paused/);
  ledger(b.t, b.wt);
  chmodSync(b.t.file("worktrees"), 0);
  assert.match(stop().stderr, /close is paused/);
});

for (const skill of ["review", "implement", "implement-audit", "close"]) {
  test(`preflight detects a remote change in .agents/skills/${skill} before the local tracking ref moves`, () => {
    const b = build();
    const path = `.agents/skills/${skill}/rule with spaces.md`;
    const pin = b.publish(path);
    assert.equal(git(b.wt, "rev-parse", "origin/main").trim(), b.head);
    result(b.before(), 3, `CHANGED ${pin}`);
    assert.deepEqual(JSON.parse(readFileSync(b.receipt, "utf8")).paths, [path]);
    assert.equal(b.fetches(), 1);
    assert.equal(git(b.wt, "rev-parse", "HEAD").trim(), b.head);
  });
}

test("preflight compares net content, preserving product and unrelated dirty edits", () => {
  const b = build();
  b.edit(b.wt, "a.txt", "dirty");
  b.edit(b.prod, "a.txt", "dirty product");
  result(b.before(), 0, `CURRENT ${b.head}`);
  b.publish();
  b.publish(RULE, BEFORE);
  const pin = b.publish("journal/entry.md");
  result(b.before(), 0, `CURRENT ${pin}`);
  assert.equal(readFileSync(join(b.wt, "a.txt"), "utf8"), "dirty");
  assert.equal(readFileSync(join(b.prod, "a.txt"), "utf8"), "dirty product");
  const newer = b.publish();
  b.edit(b.wt, RULE, AFTER);
  result(b.before(), 0, `CURRENT ${newer}`);
  assert.equal(b.fetches(), 3);
});

test("a successor reevaluates a review limit from the pinned file, without replaying completed work", () => {
  const b = build();
  const owner = thread();
  owner.put("review.json", ACCOUNT);
  rmSync(b.t.file("review.json"));
  const note = newNote({ worktree: b.wt, branch: "main", owner: owner.tid, project: "p", row: "R1", now: "now" });
  writeNote(b.wt, { ...note, owner: b.t.tid, lineage: [owner.tid] });
  const pin = b.publish();
  const sent = b.t.file("sent");
  writeFileSync(sent, "once");
  const visible: string[] = [];
  const blocked = (rules: string) => !rules.includes("closing rounds");
  assert.ok(blocked(readFileSync(join(b.wt, RULE), "utf8")));
  const check = b.before();
  result(check, 3, `CHANGED ${pin}`);
  const receipt = JSON.parse(readFileSync(b.receipt, "utf8"));
  assert.deepEqual(
    [receipt.thread, receipt.owner, receipt.turn, receipt.head, receipt.pin, receipt.result],
    [b.t.tid, owner.tid, "first", b.head, pin, "CHANGED"],
  );
  assert.ok(!existsSync(owner.file("before-ask.json")));
  const rules = git(b.wt, "show", `${receipt.pin}:${receipt.paths[0]}`);
  if (blocked(rules)) visible.push("One more review?");
  assert.deepEqual(visible, []);
  assert.ok(!existsSync(b.t.file("paused")));
  assert.equal(b.cli(["--pause", Q]).code, 2, "changed guidance needs acknowledgement");
  assert.equal(b.cli(["--check-ask", "--reevaluated", b.head]).code, 1);
  result(b.cli(["--check-ask", "--reevaluated", pin]), 0, `READY ${pin}`);
  assert.equal(b.cli(["--pause", Q]).code, 0);
  visible.push(Q);
  assert.equal(b.stop(Q).code, 0);
  assert.deepEqual(visible, [Q]);
  assert.ok(!existsSync(b.receipt));
  assert.ok(existsSync(b.t.file("asked")));
  assert.equal(b.stop().code, 2, "the successor still needs proof for another question");
  assert.equal(readFileSync(owner.file("review.json"), "utf8"), ACCOUNT);
  assert.equal(readFileSync(sent, "utf8"), "once");
  assert.equal(readFileSync(join(b.wt, RULE), "utf8"), BEFORE);
  assert.equal(b.fetches(), 1);
});

test("preflight stops on a second relevant update, without retrying the fetch", () => {
  const b = build();
  const pin = b.publish();
  result(b.before(), 3, `CHANGED ${pin}`);
  b.publish(RULE, "again");
  git(b.wt, "fetch", "-q", "origin");
  result(b.cli(["--check-ask", "--reevaluated", pin]), 1, "UNAVAILABLE upstream build rules changed again");
  assert.equal(b.fetches(), 1);
  assert.equal(b.stop().code, 2);
  assert.ok(existsSync(b.t.file("asked")));
});

test("preflight names overlapping edits, an unfinished merge and invalid or conflicting handoffs", () => {
  const b = build();
  b.publish();
  b.edit(b.wt, RULE, "local");
  result(b.before(), 1, `UNAVAILABLE reconcile local edits to ${RULE}`);
  assert.equal(readFileSync(join(b.wt, RULE), "utf8"), "local");
  b.edit(b.wt, ".git/MERGE_HEAD", b.head + "\n");
  result(b.before(), 1, "UNAVAILABLE merge in progress");
  rmSync(join(b.wt, ".git/MERGE_HEAD"));
  b.edit(b.wt, ".git/workbench-handoff.json", "bad");
  assert.match(b.before().stdout, /^UNAVAILABLE .*handoff note is not JSON/);
  const note = newNote({ worktree: b.wt, branch: "main", owner: b.t.tid, project: "p", row: "R1", now: "now" });
  writeNote(b.wt, { ...note, owner: "different" });
  result(b.before(), 1, "UNAVAILABLE conflicting handoff owner");
  writeNote(b.wt, { ...note, auditOwner: "../unsafe" });
  result(b.before(), 1, "UNAVAILABLE conflicting handoff owner");
  writeNote(b.wt, note);
  writeNote(b.prod, { ...note, worktree: b.prod, auditOwner: "other", lineage: ["other"] });
  result(b.before(), 1, "UNAVAILABLE conflicting handoff owner");
});

test("a vanished or malformed ledger and an unreadable review marker never count as no review", () => {
  const b = build();
  rmSync(b.t.file("review.json"));
  mkdirSync(b.t.file("review.json"));
  assert.match(b.before().stdout, /^UNAVAILABLE .*review.json/);
  rmSync(b.t.file("review.json"), { recursive: true });
  const owner = thread();
  owner.put("review.json", ACCOUNT);
  const note = newNote({ worktree: b.wt, branch: "main", owner: owner.tid, project: "p", row: "R1", now: "now" });
  writeNote(b.wt, { ...note, owner: b.t.tid, lineage: [owner.tid] });
  b.t.put("worktrees", "malformed");
  assert.match(b.before().stdout, /^UNAVAILABLE .*ledger/);
  rmSync(b.t.file("worktrees"));
  assert.match(b.before().stdout, /^UNAVAILABLE .*ledger/);
});

test("a second rule change leaves the independent question visible without asking twice", () => {
  const b = build();
  result(b.before(), 0, `CURRENT ${b.head}`);
  b.publish();
  git(b.wt, "fetch", "-q", "origin");
  assert.equal(b.cli(["--check-ask"]).code, 1);
  result(b.cli(["--check-ask", "--user-only"]), 0, "READY user-only");
  assert.equal(b.stop().code, 0);
  assert.equal(b.fetches(), 1);
});

test("untracked additions with identical bytes are current, different bytes block", () => {
  const b = build();
  const file = ".agents/skills/close/new rule.md";
  const pin = b.publish(file, AFTER);
  b.edit(b.wt, file, AFTER);
  result(b.before(), 0, `CURRENT ${pin}`);
  b.edit(b.wt, file, "local");
  result(b.before(), 1, `UNAVAILABLE reconcile local edits to ${file}`);
});

test("a failed fetch cannot waive policy but a user-only decision still passes once", () => {
  const b = build();
  git(b.wt, "remote", "remove", "origin");
  result(b.before(), 1, "UNAVAILABLE git fetch origin/main failed");
  assert.equal(b.cli(["--check-ask"]).code, 1);
  assert.equal(b.cli(["--pause", Q]).code, 2);
  result(b.cli(["--check-ask", "--user-only"]), 0, "READY user-only");
  assert.equal(b.stop().code, 0);
  assert.ok(!existsSync(b.receipt));
  assert.equal(b.stop().code, 2);
});

test("preflight distinguishes timeouts, missing upstream and unrelated histories from current", () => {
  const b = build();
  const stub = join(b.wt, "git");
  const real = spawnSync("which", ["git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(
    stub,
    `#!/usr/bin/env node
const args=process.argv.slice(2);
if (args.includes("fetch")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);
process.exit(require("node:child_process").spawnSync(${JSON.stringify(real)},args,{stdio:"inherit"}).status);
`,
    { mode: 0o755 },
  );
  result(
    b.before(b.wt, { PATH: b.wt + ":" + process.env.PATH, END_OF_TURN_TEST_FETCH_MS: "150" }),
    1,
    "UNAVAILABLE git fetch origin/main timed out",
  );
  git(b.wt, "remote", "set-url", "origin", join(ROOT, "absent"));
  result(b.before(), 1, "UNAVAILABLE git fetch origin/main failed");
  const foreign = worktree();
  git(foreign, "checkout", "--orphan", "other");
  git(foreign, "commit", "-qm", "other");
  git(b.wt, "remote", "set-url", "origin", foreign);
  git(foreign, "branch", "-f", "main", "HEAD");
  result(b.before(), 1, "UNAVAILABLE git merge-base failed");
});

test("normal numbered question consumes the proof once, helpers leave it alone, a new turn needs its own", () => {
  const b = build();
  result(b.before(), 0, `CURRENT ${b.head}`);
  result(b.cli(["--check-ask"]), 0, `READY ${b.head}`);
  assert.equal(b.stop(CHOICES, false, "helper").code, 0);
  assert.ok(existsSync(b.receipt));
  assert.ok(!existsSync(b.t.file("asked")));
  assert.equal(b.stop().code, 0);
  assert.ok(!existsSync(b.receipt));
  assert.equal(b.stop("Done.").code, 2, "the visible question reopened the work");
  assert.equal(b.stop().code, 2);
  assert.equal(b.stop(CHOICES, true).code, 0);
  result(b.before(), 0, `CURRENT ${b.head}`);
  const db = new DatabaseSync(join(b.t3, "userdata/statev2.sqlite"));
  db.exec("update orchestration_v2_projection_runs set run_id='second'");
  db.close();
  assert.equal(b.stop().code, 2, "a receipt cannot cross turns");
  result(b.before(), 0, `CURRENT ${b.head}`);
  assert.equal(b.stop().code, 0);
  assert.equal(b.fetches(), 3);
});

test("the local hook detects post-check drift and a missing or corrupted receipt for either question form", () => {
  const b = build();
  result(b.before(), 0, `CURRENT ${b.head}`);
  assert.equal(b.cli(["--pause", Q]).code, 0);
  b.publish();
  git(b.wt, "fetch", "-q", "origin");
  const stale = b.stop(Q);
  assert.equal(stale.code, 2);
  assert.match(stale.stderr, /--before-ask/);
  assert.ok(existsSync(b.t.file("asked")));
  assert.ok(!existsSync(b.t.file("paused")));
  assert.equal(b.stop("Checking.", true).code, 0);
  for (const field of ["thread", "owner", "head", "result"]) {
    result(b.before(), 3, `CHANGED ${git(b.wt, "rev-parse", "origin/main").trim()}`);
    const data = JSON.parse(readFileSync(b.receipt, "utf8"));
    b.t.put("before-ask.json", JSON.stringify({ ...data, [field]: "wrong" }));
    assert.equal(b.stop().code, 2, field);
    assert.ok(!existsSync(b.receipt));
  }
  b.t.put("before-ask.json", "bad");
  assert.equal(b.stop().code, 2);
  assert.equal(b.fetches(), 5, "the hook never fetches");
});

test("a question recorded as a numbered list passes when the reply prints it as that list", () => {
  // Choices go one per line so the reply shows a real list (recorded
  // on one line, they came out as a paragraph); line breaks are collapsed.
  const t = thread();
  closed(t);
  t.pause("Row 9, finance snapshot alert:\n1. Close it as already fixed (recommended).\n2. Keep it open.");
  const reply =
    "Already handled.\n\nRow 9, finance snapshot alert:\n\n1. Close it as already fixed (recommended).\n2. Keep it open.\n";
  assert.equal(t.end(payload("claude", reply)).code, 0);
});

test("a reply that does not ask the recorded question is refused naming it; the question is kept for the retry", () => {
  const t = thread();
  closed(t);
  t.pause(Q);
  const r = t.end(payload("claude", "Which one do you want?"));
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Ask it in these words: "Which plan should I keep\?"/);
  assert.ok(existsSync(t.file("paused")), "kept, so the retry is checked");
  assert.ok(existsSync(t.file("reopened")), "the close stays paused");
  // A first-stop retry that asks it passes and marks it asked.
  assert.equal(t.end(payload("claude", `Sorry: ${Q}`)).code, 0);
  assert.ok(!existsSync(t.file("paused")));
  assert.ok(existsSync(t.file("asked")));
});

test("the second stop of an asking turn passes and consumes the pause; an interrupted asking turn's pause is consumed next", () => {
  const t = thread();
  closed(t);
  t.pause(Q);
  assert.equal(t.end(payload("claude", "no question", true)).code, 0);
  assert.ok(!existsSync(t.file("paused")));
  assert.ok(!existsSync(t.file("asked")), "a second stop that never asked it leaves it unasked");
  assert.equal(t.end(payload("claude", "Next turn.")).code, 2, "reopened still holds the close paused");

  const u = thread();
  closed(u);
  u.pause(Q);
  // The asking turn was interrupted: no turn end ran. The next one consumes it.
  assert.equal(u.end(payload("claude", `Asking again: ${Q}`)).code, 0);
  assert.ok(!existsSync(u.file("paused")));
  assert.equal(u.end(payload("claude", "The answer handled.")).code, 2);
});

test("a refused second close (closed cleared, closed-once kept) still refuses work not landed", () => {
  const t = thread();
  const wt = worktree();
  ledger(t, wt);
  t.put("closed-once");
  writeFileSync(join(wt, "after.txt"), "after\n");
  const r = t.end(payload("claude", "Still working."));
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, UNLANDED);
  land(wt);
  assert.equal(t.end(payload("claude", "Landed.")).code, 0);
});

test("--pause after a refused second close (closed-once only) records the pause", () => {
  const t = thread();
  t.put("closed-once");
  const r = t.pause(Q);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(t.file("paused")) && existsSync(t.file("reopened")));
});

// Every case above names its thread with WORKBENCH_THREAD_ID. A session whose
// harness exports no id gets one thread.ts generates for its checkout, and a
// new one once that id's close has landed — so the hook that ran right after
// the close asked thread.ts, got the new id, read its empty state and let a
// reply without the saved proof through (Contextium v9.2.0 review). The hook
// and --pause ask for the id the checkout names now, without starting a new
// one; any other caller still starts a new session after a close.
test("an id-less session's close is checked by the hook that follows it, with no WORKBENCH_THREAD_ID", () => {
  const home = join(ROOT, "native-home");
  const repo = join(ROOT, "native-repo");
  mkdirSync(repo, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main", repo]);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, T3CODE_HOME: join(home, "no-t3") };
  for (const k of ["WORKBENCH_THREAD_ID", "CONTEXTIUM_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_SESSION_ID", "WORKBENCH_REVIEW_SLOT", "END_OF_TURN_TEST_COVERED"])
    delete env[k];
  const node = (script: string, args: string[], input = "") =>
    spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], { cwd: repo, env, input, encoding: "utf8" });
  const first = node(join(HERE, "thread.ts"), ["--id"]);
  assert.equal(first.status, 0, first.stderr);
  const sid = first.stdout.trim();
  assert.match(sid, /^session-/);
  const state = join(home, ".cache", "workbench", "threads", sid);
  writeFileSync(join(state, "closed"), "");
  writeFileSync(join(state, "report"), REPORT);
  const p = JSON.stringify({ ...payload("claude", "Done."), cwd: repo });
  const r = node(SCRIPT, ["--harness", "claude"], p);
  assert.equal(r.status, 2, `the reply without the proof is refused: ${r.stderr}`);
  assert.match(r.stderr, /does not carry its close report/);
  const ok = node(SCRIPT, ["--harness", "claude"], JSON.stringify({ ...payload("claude", `Closed.\n\n${PROOF}`), cwd: repo }));
  assert.equal(ok.status, 0, ok.stderr);
  const asked = node(SCRIPT, ["--pause", "Ship the copy as is?"]);
  assert.equal(asked.status, 0, `--pause reaches the session that closed: ${asked.stderr}`);
  assert.ok(existsSync(join(state, "reopened")));
  const next = node(join(HERE, "thread.ts"), ["--id"]);
  assert.notEqual(next.stdout.trim(), sid, "any other caller still starts a new session after the close");
});

// ── a helper's turn in the session's folder is the helper's ─────────────
//
// T3 records each harness session id as `nativeThreadRef.nativeId` on the
// provider thread of the T3 thread it runs. A delegated helper shares the
// parent's worktree, so the folder names the parent; the session id names
// the helper.

const HELPER = "thread:delegated-task:command%3Amcp%3Ahelper";

/** A fake T3 home whose database maps each session id to a thread. */
function t3Home(map: Record<string, string>): string {
  const home = mkdtempSync(join(ROOT, "t3-"));
  mkdirSync(join(home, "userdata"));
  const r = spawnSync(
    process.execPath,
    [
      "--disable-warning=ExperimentalWarning",
      "--experimental-sqlite",
      "--input-type=module",
      "-e",
      `import {DatabaseSync} from 'node:sqlite';
       const [file, map] = process.argv.slice(1); const db = new DatabaseSync(file);
       db.exec('create table orchestration_v2_projection_provider_threads(thread_id text, payload_json text)');
       const ins = db.prepare('insert into orchestration_v2_projection_provider_threads values (?, ?)');
       for (const [sid, tid] of Object.entries(JSON.parse(map))) ins.run(tid, JSON.stringify({ nativeThreadRef: { nativeId: sid } }));`,
      join(home, "userdata", "statev2.sqlite"),
      JSON.stringify(map),
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  return home;
}

/** A closed thread whose ledger worktree has work not landed. */
function closedUnlanded(): Thread {
  const t = thread();
  const wt = worktree();
  ledger(t, wt);
  closed(t);
  t.put("report-delivered");
  writeFileSync(join(wt, "later.txt"), "later\n");
  return t;
}

/** Every file in the state folder but the log, with its contents. */
const snapshot = (t: Thread): string =>
  spawnSync("sh", ["-c", 'for f in $(ls -A | grep -v \'^end-of-turn.log$\'); do echo "== $f"; cat "$f"; done'], {
    cwd: t.state,
    encoding: "utf8",
  }).stdout;

/** Each covered payload form, with the session id set as that harness sends it. */
const FORMS: { name: string; harness: H; covered?: string; withId: (sid: string | null) => Record<string, unknown> }[] =
  [
    {
      name: "Claude Code",
      harness: "claude",
      withId: (sid) => {
        const p = payload("claude", "Hi");
        if (sid === null) delete p.session_id;
        else p.session_id = sid;
        return p;
      },
    },
    {
      name: "Codex",
      harness: "codex",
      withId: (sid) => {
        const p = payload("codex", "Hi");
        if (sid === null) delete p.session_id;
        else p.session_id = sid;
        return p;
      },
    },
    {
      // Grok's own camelCase id, with the snake_case copy it also sends removed.
      name: "Grok",
      harness: "grok",
      covered: "claude,codex,grok",
      withId: (sid) => {
        const p = payload("grok", "Hi");
        delete p.session_id;
        if (sid === null) delete p.sessionId;
        else p.sessionId = sid;
        return p;
      },
    },
  ];

for (const form of FORMS) {
  test(`${form.name}: a helper's turn on a closed thread with work not landed is allowed and logged in the thread's own log`, () => {
    const t = closedUnlanded();
    const t3 = t3Home({ "sess-helper": HELPER, "sess-own": t.tid });
    const before = snapshot(t);
    const r = t.end(form.withId("sess-helper"), { harness: form.harness, covered: form.covered, t3 });
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stderr, UNLANDED);
    assert.match(
      stateLog(t),
      new RegExp(`a helper's turn \\(${HELPER.replace(/[%:]/g, ".")}\\), not thread ${t.tid}'s`),
    );
    assert.doesNotMatch(globalLog(), new RegExp(t.tid), "the line is in the thread's own log, not the global one");
    assert.equal(snapshot(t), before, "no marker is created, removed or changed");
  });

  test(`${form.name}: the session's own turn, an unknown session id and no session id are each refused as today`, () => {
    const t = closedUnlanded();
    const t3 = t3Home({ "sess-helper": HELPER, "sess-own": t.tid });
    for (const [what, sid] of [
      ["its own thread", "sess-own"],
      ["an id T3 has no record of", "sess-unknown"],
      ["no session id", null],
    ] as const) {
      const r = t.end(form.withId(sid), { harness: form.harness, covered: form.covered, t3 });
      assert.equal(r.code, 2, `${what}: ${r.stderr}`);
      assert.match(r.stderr, UNLANDED, what);
    }
    assert.doesNotMatch(stateLog(t), /helper's turn/);
  });
}

test("a session id T3's database cannot be read for is checked as today, and the error logged", () => {
  const t = closedUnlanded();
  const t3 = mkdtempSync(join(ROOT, "t3-bad-"));
  mkdirSync(join(t3, "userdata"));
  writeFileSync(join(t3, "userdata", "statev2.sqlite"), "not a database");
  const r = t.end(FORMS[0]?.withId("sess-helper"), { t3 });
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, UNLANDED);
  assert.match(stateLog(t), /session id not looked up: cannot read/);
});

test("a thread with no state folder exits before T3's database is read", () => {
  const t = thread();
  rmSync(t.state, { recursive: true });
  const t3 = mkdtempSync(join(ROOT, "t3-junk-"));
  mkdirSync(join(t3, "userdata"));
  writeFileSync(join(t3, "userdata", "statev2.sqlite"), "not a database");
  const before = globalLog();
  assert.equal(t.end(FORMS[0]?.withId("sess-helper"), { t3 }).code, 0);
  assert.equal(globalLog(), before, "nothing logged: the database was never opened");
  assert.ok(!existsSync(t.state));
});

test("a session lookup that stalls gives up in time for today's check, through the hook wrapper", () => {
  const t = closedUnlanded();
  const t3 = t3Home({ "sess-helper": HELPER });
  const wrapper = join(HERE, "..", "..", "..", "hooks", "check-close-reached.sh");
  const started = Date.now();
  // Not a review-chain subprocess, even when the suite runs inside one (it
  // sets WORKBENCH_REVIEW_SLOT, and the hook allows that before any lookup).
  const { WORKBENCH_REVIEW_SLOT: _slot, ...outer } = process.env;
  const r = spawnSync("bash", [wrapper, "--harness", "claude"], {
    input: JSON.stringify(FORMS[0]?.withId("sess-helper")),
    encoding: "utf8",
    cwd: CWD,
    env: {
      ...outer,
      HOME,
      T3CODE_HOME: t3,
      WORKBENCH_THREAD_ID: t.tid,
      T3_DB_TEST_STALL_MS: "9000",
      END_OF_TURN_TEST_COVERED: "claude",
    },
  });
  assert.equal(r.status, 2, `the check still ran and refused: ${r.stderr}`);
  assert.match(r.stderr, UNLANDED);
  assert.doesNotMatch(r.stderr, /stopped after/, "the wrapper did not have to stop it");
  assert.match(stateLog(t), /session id not looked up: .*no answer within 2000 ms/);
  assert.ok(Date.now() - started < 9_000, "it did not wait for the stalled lookup");
});

// ── Rule 0c: a turn does not end while its landing runs ───────────────────
// land.ts holds `landing.lock` for its whole life; a holder here stands in
// for it (the real landing is land-cases.ts Case 33).

/** A process holding the thread's landing lock until stop(). */
async function landing(t: Thread, signal: NodeJS.Signals = "SIGTERM"): Promise<{ stop: () => Promise<void> }> {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--experimental-strip-types",
      "-e",
      `import { holdLock } from ${JSON.stringify(join(HERE, "../../../packages/file-lock/file-lock.ts"))};
       holdLock(process.argv[1]); process.stdout.write("held"); setInterval(() => {}, 1000);`,
      t.file("landing.lock"),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const gone = new Promise<void>((done) => child.on("exit", () => done()));
  let said = "";
  child.stdout.on("data", (b: Buffer) => {
    said += b.toString();
  });
  await waitUntil(() => said === "held", "the stand-in landing holds the lock");
  return {
    stop: async () => {
      child.kill(signal);
      await gone;
    },
  };
}
const RUNNING = /landing is still running/;

test("0c: while the thread's landing runs no stop ends the turn, first or second, on every covered harness", async () => {
  const t = thread();
  const l = await landing(t);
  try {
    for (const h of ["claude", "codex", "grok"] as const)
      for (const second of [false, true]) {
        const r = t.end(payload(h, "I will pick up when it finishes.", second), { harness: h });
        assert.equal(r.code, 2, `${h}, second=${second}: ${r.stderr}`);
        assert.match(r.stderr, RUNNING);
        assert.match(r.stderr, /--wait-landing/);
      }
  } finally {
    await l.stop();
  }
  assert.equal(t.end(payload("claude", "Done.")).code, 0, "once it has ended the turn ends");
});

test("0c: a landing killed outright holds nothing", async () => {
  const t = thread();
  const l = await landing(t, "SIGKILL");
  await l.stop();
  assert.ok(existsSync(t.file("landing.lock")), "its lock file is left behind");
  assert.equal(t.end(payload("claude", "Done.")).code, 0);
});

test("0c: a reply refused for a running landing records nothing: no question asked, no report delivered, the pause kept", async () => {
  const t = thread();
  closed(t);
  t.put("paused", "Which one?\n");
  const l = await landing(t);
  try {
    assert.equal(t.end(payload("claude", `1. Which one?\n\na. This\n\n${PROOF}`)).code, 2);
  } finally {
    await l.stop();
  }
  for (const f of ["asked", "report-delivered"]) assert.ok(!existsSync(t.file(f)), `${f} was written`);
  assert.ok(existsSync(t.file("paused")));
});

test("0c: a helper's turn is not held by its parent's landing", async () => {
  const t = thread();
  const t3 = t3Home({ "sess-helper": HELPER });
  const l = await landing(t);
  try {
    const r = t.end(payload("claude", "My answer.", false, { session_id: "sess-helper" }), { t3 });
    assert.equal(r.code, 0, r.stderr);
  } finally {
    await l.stop();
  }
});

test("0c: a lock file that cannot be tried allows the reply and logs why", () => {
  const t = thread();
  mkdirSync(t.file("landing.lock"));
  assert.equal(t.end(payload("claude", "Done.")).code, 0);
  assert.match(stateLog(t), /landing\.lock/);
});

test("--wait-landing: nothing running answers at once; a running one is waited for, then exits 3 at the limit", async () => {
  const t = thread();
  const wait = (...args: string[]) =>
    spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, "--wait-landing", ...args], {
      cwd: CWD,
      encoding: "utf8",
      env: { ...process.env, HOME, T3CODE_HOME: join(ROOT, "no-t3"), WORKBENCH_THREAD_ID: t.tid },
      timeout: CHILD_LIMIT_MS,
    });
  let r = wait();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no landing is running/);
  const l = await landing(t);
  try {
    r = wait("1");
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.match(r.stdout, /still running/);
  } finally {
    await l.stop();
  }
  r = wait("1");
  assert.equal(r.status, 0, r.stderr);
  for (const bad of ["0", "x", "-1", "9999"]) assert.equal(wait(bad).status, 2, bad);
});

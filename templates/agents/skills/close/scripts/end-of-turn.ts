#!/usr/bin/env -S node --experimental-strip-types
// end-of-turn.ts — at the end of every turn, did the close reach the user, and
// has a thread that closed closed again?
//
// WHY. Two close failures happen after /close has finished, where no step of
// it can see them:
//   - the reply leaves out the proof line land.ts printed, so the user cannot
//     tell whether the session closed, and
//   - the thread keeps working after its close and never closes again, so its
//     later work sits unlanded.
// Both are visible only when a turn ends, so this runs as each harness's
// end-of-turn (Stop) hook, through .agents/hooks/check-close-reached.sh.
//
// THE COST, ACCEPTED. A refused reply makes the model write a second one, and
// a chat client shows both. It refuses at every turn end until the problem is
// fixed; the second stop of a turn passes unless its landing still runs
// (rule 0c), so no turn loops, and this never judges a reply's style.
//
// THE RULES, in order:
//   0. A harness not in COVERED, or a missing --harness: allow.
//   0a. A review-chain vendor subprocess (WORKBENCH_REVIEW_SLOT): allow.
//   0b. A helper's turn: the payload's session id (`session_id`, else Grok's
//      `sessionId`) is one T3 records on a thread other than the folder's
//      (t3-db.ts sessionThread). A delegated helper works in its parent's
//      worktree, so the folder names the parent; refusing it would turn a
//      helper's answer into "run /close". Allowed and logged in the thread's
//      own log, no marker touched. Looked up only once the thread has a state
//      folder; an absent, unknown or own-thread id, or a failed read (logged),
//      leaves rules 1–7 as they are.
//   0c. The thread's landing still runs (land.ts holds `landing.lock` for its
//      whole life) → refuse every stop, the second included, and record
//      nothing the reply says: a landing left to finish after its turn has no
//      reply to report it. It cannot
//      trap a thread: the lock goes when the landing ends or dies.
//      --wait-landing is the wait the refusal names.
//   1. The reply carries the saved report's last line → `report-delivered`.
//   2. A recorded pause needs its words or a numbered question with
//      lettered choices. A first stop without either keeps the pause and
//      refuses. A second stop without either clears it unasked.
//   2a. Either form writes asked and reopened before checking freshness.
//      T3 can already have displayed even a refused first reply.
//   2b. A reviewed build must have checked the rules before drafting.
//      Consume its one-use proof. At the first stop, warn on a missing,
//      stale or unacknowledged result. Never fetch from the hook.
//   3. The second stop of a turn → allow (rule 0c alone comes before it).
//   4. `held` (a close waiting on its live checks) → allow.
//   5. `reopened` (a session paused for the user's answer) → refuse until the ledger
//      moves to a confirmed successor or land.ts clears it on a new close.
//   6. `report` saved and not delivered → refuse: paste it.
//   7. `closed` (or `closed-once`, which a refused later landing keeps) and
//      ledger work not landed (land.ts unlandedWork) → refuse:
//      run /close.
// Anything that goes wrong allows the reply and logs a line: a broken check
// must not trap every reply. A refusal says how to ask the user a question.
//
// A QUESTION FOR THE USER. The AI may need to ask the user something; the
// question pauses the close until it is answered and dealt with. One in the
// numbered form with lettered choices records itself (rule 2a). Otherwise
//   end-of-turn.ts --pause "<question>"
// records the question (`paused`) and pauses the session (`reopened`), at
// any point: after a close, while one is held, or before any. The turn that
// asks it records delivery when the reply carries the words. Only then is `asked`
// written: the record that a question reached the user, and when, which a
// per-session monitor can read.
// A later turn end is refused until a new close lands or the AI pauses again,
// unless the worktree ledger has moved to a confirmed successor.
//
// STATE, under ~/.cache/workbench/threads/<thread id>/ (land.ts writes the
// first three): `report` (the close's final block), `closed`, `held`,
// the ledger `worktrees`; this script's own `report-delivered`, `paused`,
// `reopened`, `asked`, `before-ask.json` and `end-of-turn.log`. Errors with no thread go to
// ~/.cache/workbench/end-of-turn.log.
//
// Usage:
//   end-of-turn.ts --before-ask   (0 current/skipped, 3 changed, 1 unavailable)
//   end-of-turn.ts --check-ask [--reevaluated <pin> | --user-only]
//   end-of-turn.ts --harness <claude|codex|grok|antigravity>   (payload on stdin)
//   end-of-turn.ts --pause "<question>"
//   end-of-turn.ts --wait-landing [seconds]   waits for this thread's landing,
//                                 540 s unless told (0 ended, 3 still running)
//
// Env:
//   WORKBENCH_THREAD_ID — read by thread.ts (the suites set it).
//   END_OF_TURN_TEST_COVERED — the suite's covered list (comma-separated);
//                              nothing in a real session sets it.
//
// peers:
//   .agents/skills/close/scripts/end-of-turn.test.ts   (the suite, run as a program)
//   .agents/hooks/check-close-reached.sh       (the hook wrapper the manifests name)
//   .agents/skills/close/scripts/land.ts       (writes the state; unlandedWork)
//   .agents/skills/close/scripts/thread.ts     (the thread from the payload's cwd)
//   .agents/checks/check-harness-config-links.ts (asserts the wiring)
//
// Exit: 0 allow (or a pause recorded) · 2 refuse (or a --pause refused) · 3 --wait-landing: still running

import { Exit, exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readStdinText } from "../../../packages/stdin-text/stdin-text.ts";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isFile } from "./trunk.ts";
import { withLock } from "../../../packages/file-lock/file-lock.ts";
import { landingRuns } from "./completion.ts";

import { type HandoffNote, readNote, rowAuditOwner } from "../../implement/scripts/handoff-note.ts";
import { activeRunId } from "./t3-db.ts";



const SCRIPT = fileURLToPath(import.meta.url);
const THREAD = join(dirname(SCRIPT), "thread.ts");
const CACHE = join(process.env.HOME ?? "", ".cache", "workbench");

const HARNESSES = ["claude", "codex", "grok", "antigravity"] as const;
type Harness = (typeof HARNESSES)[number];

/** The harnesses whose end-of-turn hook was measured blocking a reply and
 *  passing its second stop, in three of three runs each: Claude Code, Codex,
 *  and Grok Build, whose Stop payload `senderOf` tells apart from the handler
 *  it runs (Claude Code's or Codex's), so no handler of Grok's own is added.
 *  Not covered: Antigravity (its workspace asks to trust its hooks first).
 *  The harness comes from --harness, which each manifest passes — Claude Code
 *  and Codex send the same fields. */
export const COVERED: readonly Harness[] = ["claude", "codex", "grok"];

const covered = (): readonly string[] =>
  process.env.END_OF_TURN_TEST_COVERED === undefined
    ? COVERED
    : process.env.END_OF_TURN_TEST_COVERED.split(",").filter(Boolean);

class Allow extends Error {}

const PAUSE_HINT = `Before drafting a build question follow /close's --before-ask procedure. Ask the user using a numbered question with lettered choices, which records itself, or run \`node --experimental-strip-types ${SCRIPT} --pause "<question>"\` and ask it.`;

function logTo(file: string, line: string): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${new Date().toISOString()}\t${line}\n`);
  } catch {
    // Nowhere to say it; the reply is allowed either way.
  }
}

/** Collapse whitespace, so a reply that rewraps a line still carries it. */
const flat = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The thread a directory belongs to, or an Allow naming why not. `--keep`: a
 *  session whose harness exports no id is named by its checkout, and once its
 *  close lands the next thread.ts call starts a new id — this check, and a
 *  --pause after the close, are about the session that closed, so they ask
 *  for the id the checkout names now. A new id read an empty state, and a
 *  reply without the close's proof passed. */
function threadOf(cwd: string): string {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", THREAD, "--id", "--keep"], {
    cwd,
    encoding: "utf8",
    timeout: 5_000,
  });
  const id = (r.stdout ?? "").trim();
  if (r.status !== 0 || !id) {
    const why = (r.stderr ?? "").split("\n").find((l) => l.startsWith("thread: ")) ?? `thread.ts exited ${r.status}`;
    throw new Allow(`no thread for ${cwd}: ${why}`);
  }
  return id;
}

// ── The payload ────────────────────────────────────────────────────────────

interface Turn {
  cwd: string;
  second: boolean;
  reply: string;
  /** The harness's own session id, or "" when the payload carries none. */
  session: string;

}

/** `session_id` (Claude Code, Codex, and Grok's copy), else Grok's `sessionId`. */
const sessionOf = (o: Record<string, unknown>): string =>
  typeof o.session_id === "string" && o.session_id ? o.session_id : typeof o.sessionId === "string" ? o.sessionId : "";

const str = (o: Record<string, unknown>, k: string): string => {
  if (typeof o[k] !== "string") throw new Allow(`payload field ${k} is ${o[k] === null ? "null" : typeof o[k]}`);
  return o[k] as string;
};
const bool = (o: Record<string, unknown>, k: string): boolean => {
  if (typeof o[k] !== "boolean") throw new Allow(`payload field ${k} is ${typeof o[k]}`);
  return o[k] as boolean;
};

/** Grok's reply when its payload carries no text (a Stop payload with
 *  only `transcriptPath`): the `agent_message_chunk` texts after
 *  the turn's last `user_message_chunk` in its ACP update log. Only this
 *  turn's: no user prompt in the file is no reply. */
export function grokTranscriptReply(text: string): string {
  const rows: { kind: string; text: string }[] = [];
  for (const line of text.split("\n")) {
    let j: unknown;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    const u = (j as { params?: { update?: { sessionUpdate?: unknown; content?: { text?: unknown } } } })?.params
      ?.update;
    if (typeof u?.sessionUpdate !== "string") continue;
    rows.push({ kind: u.sessionUpdate, text: typeof u.content?.text === "string" ? u.content.text : "" });
  }
  const start = rows.map((r) => r.kind).lastIndexOf("user_message_chunk");
  if (start < 0) throw new Allow("the transcript holds no user prompt for this turn");
  const reply = rows
    .slice(start + 1)
    .filter((r) => r.kind === "agent_message_chunk")
    .map((r) => r.text)
    .join("");
  if (!reply.trim()) throw new Allow("the transcript holds no assistant message for this turn");
  return reply;
}

function parse(raw: string): Record<string, unknown> {
  let p: unknown;
  try {
    p = JSON.parse(raw);
  } catch {
    throw new Allow("the payload is not JSON");
  }
  if (typeof p !== "object" || p === null || Array.isArray(p)) throw new Allow("the payload is not an object");
  return p as Record<string, unknown>;
}

/** The harness that sent a payload. Grok Build runs the hooks in Claude
 *  Code's settings file (`--harness claude`) and in the manifest Codex reads,
 *  which ~/.grok/hooks/contextium.json links to (`--harness codex`), so a
 *  payload through either is Grok's when it carries Grok's own camelCase
 *  fields (`hookEventName`, `stopHookActive`; it sends the snake_case ones as
 *  well). */
export function senderOf(arg: Harness, o: Record<string, unknown>): Harness {
  return (arg === "claude" || arg === "codex") && ("hookEventName" in o || "stopHookActive" in o) ? "grok" : arg;
}

function readTurn(h: Harness, o: Record<string, unknown>): Turn {
  if (h === "grok") {
    const second = bool(o, "stopHookActive");
    const cwd = str(o, "cwd");
    const session = sessionOf(o);
    if (typeof o.lastAssistantMessage === "string") return { cwd, second, reply: o.lastAssistantMessage, session };
    const path = str(o, "transcriptPath");
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (e) {
      throw new Allow(`transcript unreadable: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { cwd, second, reply: grokTranscriptReply(text), session };
  }
  if (h === "antigravity") throw new Allow("no reading of Antigravity's end-of-turn payload is measured");
  // Claude Code and Codex: `last_assistant_message` is null on Codex when the
  // turn has no assistant message — no reply of this turn to read.
  return {
    cwd: str(o, "cwd"),
    second: bool(o, "stop_hook_active"),
    reply: str(o, "last_assistant_message"),
    session: sessionOf(o),
  };
}

// ── The decision ───────────────────────────────────────────────────────────

/** A numbered question with lettered choices, as in root AGENTS.md: a `?` in the
 *  numbered item its `a.` belongs to, before any paragraph back at the margin.
 *  The `?` ends its line, or no such paragraph stands before `a.`, or there are
 *  two choices and the `?` is not answered yes or no on the spot. So a list of
 *  results with lettered parts is no question. */
const ITEM = "\\n\\s*\\d+\\.\\s";
const MARGIN = "\\n[ \\t]*\\n(?!a\\.\\s)\\S";
const ANSWERED = "\\W*(?:yes|no)\\b\\s*(?:[.,;:!]|$)";
const REST = `(?:(?!${ITEM})[\\s\\S])*?`;
const CHOICE = (letter: string): string => `\\n\\s*${letter}\\.\\s+\\S`;
const QUESTION = new RegExp(
  `^\\s*\\d+\\.\\s+\\S(?:(?!${ITEM}|${MARGIN})[^?])*\\?` +
    `(?:(?:[^\\w\\n]*(?=\\n)${REST}|(?:(?!${ITEM}|${MARGIN})[\\s\\S])*?)${CHOICE("a")}` +
    `|(?!${ANSWERED})${REST}${CHOICE("a")}${REST}${CHOICE("b")})`,
  "im",
);

// A build can ask to exceed a limit that newer rules on the trunk have
// already settled. Only --before-ask fetches. The landed Stop hook can see
// an old checkout, and must never trust a missed call or a silent old CLI.
const TOOLS = [".agents/skills/review", ".agents/skills/implement-audit", ".agents/skills/implement", ".agents/skills/close"];

const RECEIPT = "before-ask.json";
const why = (e: unknown) => flat(e instanceof Error ? e.message : String(e));

function localGit(root: string, ...args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 3000,
  });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed`);
  return r.stdout.replace(/\n+$/, "");
}

/** The repo's trunk, asked of trunk.ts as every close script asks it. */
function trunkOf(root: string): string {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", join(dirname(SCRIPT), "trunk.ts"), root], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  // One trunk.ts cannot name is asked for as `main`, so the fetch says what is wrong.
  return (r.status === 0 && r.stdout.trim()) || "main";
}

function fetchPin({ root, shared }: Build): string {
  const trunk = trunkOf(root);
  // The per-repo lock land.ts and write-root.sh take. No evaluation or human
  // decision holds up another build's landing.
  return withLock(
    `/tmp/${basename(shared)}-git.lock`,
    () => {
      const r = spawnSync("git", ["fetch", "-q", "origin", trunk], {
        cwd: root,
        stdio: "ignore",
        killSignal: "SIGKILL",
        timeout: Math.min(Number(process.env.END_OF_TURN_TEST_FETCH_MS) || 30_000, 30_000),
      });
      if (r.status !== 0)
        throw new Error(
          `git fetch origin/${trunk} ${(r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" ? "timed out" : "failed"}`,
        );
      const pin = localGit(root, "rev-parse", "--verify", `refs/remotes/origin/${trunk}`);
      if (pin !== localGit(root, "rev-parse", "--verify", "FETCH_HEAD"))
        throw new Error(`origin/${trunk} does not match the fetch`);
      return pin;
    },
    { waitSeconds: 120 },
  );
}

/** Only files which changed upstream AND differ here matter. No rename
 * folding: check both sides. git diff omits untracked files, including an
 * untracked replacement for a file deleted upstream. */
function changedTools(root: string, head: string, pin: string): string[] {
  if (isFile(resolve(root, localGit(root, "rev-parse", "--git-path", "MERGE_HEAD"))))
    throw new Error("merge in progress");
  const base = localGit(root, "merge-base", head, pin);
  const diff = (...refs: string[]) =>
    new Set(
      localGit(root, "diff", "--no-renames", "--name-only", "-z", ...refs, "--", ...TOOLS)
        .split("\0")
        .filter(Boolean),
    );
  const upstream = diff(base, pin);
  if (!upstream.size) return [];
  const missing = diff(pin);
  const ours = diff(base);
  const untracked = new Set(localGit(root, "ls-files", "--others", "-z", "--", ...TOOLS).split("\0"));
  const paths = [];
  for (const path of upstream) {
    if (untracked.has(path)) {
      const stat = lstatSync(join(root, path));
      if (stat.isFile()) {
        const mode = stat.mode & 0o111 ? "100755" : "100644";
        const hash = localGit(root, "hash-object", "--no-filters", "--", path);
        if (localGit(root, "ls-tree", "-z", pin, "--", path) === `${mode} blob ${hash}\t${path}\0`) continue;
      }
      throw new Error(`reconcile local edits to ${path}`);
    }
    if (missing.has(path) && ours.has(path)) throw new Error(`reconcile local edits to ${path}`);
    if (missing.has(path)) paths.push(path);
  }
  return paths;
}

interface Build {
  thread: string;
  owner: string;
  root: string;
  /** The checkout <root> is a worktree of. */
  shared: string;
  turn: string;
  head: string;
}
interface Proof extends Build {
  pin: string;
  paths: string[];
  result: "CURRENT" | "CHANGED" | "UNAVAILABLE";
  reevaluated?: boolean;
  userOnly?: boolean;
}

function transferredFrom(note: HandoffNote | null, cwd: string, thread: string): boolean {
  return (
    !!note &&
    note.owner !== thread &&
    note.lineage.includes(thread) &&
    !note.revoked.includes(thread) &&
    note.worktree === realpathSync(localGit(cwd, "rev-parse", "--show-toplevel"))
  );
}

function hasTransferredLedger(state: string, cwd: string): boolean {
  try {
    if (readFileSync(join(state, "worktrees"), "utf8") !== "") return false;
    const here = readNote(cwd);
    return "note" in here && transferredFrom(here.note, cwd, basename(state));
  } catch {
    // A missing or unreadable ledger cannot prove that the ledger moved.
    return false;
  }
}

/** The hook may run in a product repo. Only the executor's ledger selects
 * Workbench. rowAuditOwner alone falls back to the executor on a bad note. */
function reviewedBuild(state: string, cwd: string, fromRoot: boolean): Build | null {
  const thread = basename(state);
  const ledger = join(state, "worktrees");
  const contents = isFile(ledger) ? readFileSync(ledger, "utf8") : null;
  const roots =
    contents !== null
      ? contents
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const [wt, shared, branch] = line.split("\t");
            if (!wt?.startsWith("/") || !shared || !branch) throw new Error("invalid worktree ledger");
            return wt;
          })
      : [];
  if (!roots.length) {
    const here = readNote(cwd);
    if ("error" in here) throw new Error("missing worktree ledger for handoff");
    if (contents === "" && transferredFrom(here.note, cwd, thread)) return null;
    if (here.note) throw new Error("missing worktree ledger for handoff");
  }
  const owners = new Set<string>();
  for (const wt of roots) {
    const read = readNote(wt);
    if ("error" in read) throw new Error(read.error);
    const n = read.note;
    if (!n) continue;
    if (
      n.owner !== thread ||
      n.worktree !== wt ||
      n.auditOwner !== (n.lineage[0] ?? thread) ||
      /[/\\\s]|^\.{1,2}$/.test(n.auditOwner)
    )
      throw new Error("conflicting handoff owner");
    owners.add(n.auditOwner);
  }
  const owner = rowAuditOwner(thread, roots);
  if (owners.size && (owners.size !== 1 || !owners.has(owner))) throw new Error("conflicting handoff owner");
  const review = statSync(join(CACHE, "threads", owner, "review.json"), { throwIfNoEntry: false });
  if (!review) return null;
  if (!review.isFile()) throw new Error("invalid review.json");
  const copies = roots.filter((wt) => wt && isFile(join(wt, ".agents/skills/close/scripts/land.ts")));
  const root = copies[0];
  if (
    !root ||
    copies.length !== 1 ||
    (fromRoot && realpathSync(root) !== realpathSync(cwd)) ||
    realpathSync(localGit(root, "rev-parse", "--show-toplevel")) !== realpathSync(root)
  )
    throw new Error("run from the ledger's Workbench root");
  const shared = dirname(resolve(root, localGit(root, "rev-parse", "--git-common-dir")));
  const head = localGit(root, "rev-parse", "HEAD");
  return { thread, owner, root, shared, turn: activeRunId(thread), head };
}

function checkRevision(b: Build, pin: string) {
  const current = localGit(b.root, "rev-parse", "--verify", `refs/remotes/origin/${trunkOf(b.root)}`);
  if (current !== pin && localGit(b.root, "diff", "--name-only", "-z", pin, current, "--", ...TOOLS))
    throw new Error("upstream build rules changed again");
  if (localGit(b.root, "rev-parse", "HEAD") !== b.head) throw new Error("HEAD changed during the check");
}

function refresh(b: Build, file: string): Proof {
  const proof: Proof = { ...b, pin: "", paths: [], result: "UNAVAILABLE" };
  try {
    proof.pin = fetchPin(b);
    proof.paths = changedTools(b.root, b.head, proof.pin);
    checkRevision(b, proof.pin);
    proof.result = proof.paths.length ? "CHANGED" : "CURRENT";
    return proof;
  } finally {
    writeFileSync(file, JSON.stringify(proof));
  }
}

/** Same local check before drafting, at --pause and on delivery. A changed
 * decision needs an explicit acknowledgement of the exact pin. An outage
 * can carry a separate user decision, never a policy exception. */
function checkProof(b: Build, file: string, ack?: string, userOnly = false): string {
  if (!isFile(file)) throw new Error("missing preflight");
  const p: Proof = JSON.parse(readFileSync(file, "utf8"));
  if (p.thread !== b.thread || p.owner !== b.owner || p.turn !== b.turn || p.root !== b.root || p.head !== b.head)
    throw new Error("preflight identity or HEAD changed");
  if (p.result === "UNAVAILABLE") {
    if (userOnly) writeFileSync(file, JSON.stringify({ ...p, userOnly: true }));
    else if (p.userOnly !== true) throw new Error("build rules unavailable");
    return "user-only";
  }
  if (!/^[a-f0-9]{40}$/.test(p.pin)) throw new Error("invalid preflight pin");
  try {
    const paths = changedTools(b.root, b.head, p.pin);
    if (p.result !== (paths.length ? "CHANGED" : "CURRENT") || JSON.stringify(paths) !== JSON.stringify(p.paths))
      throw new Error("local build rules changed");
    checkRevision(b, p.pin);
  } catch (e) {
    writeFileSync(file, JSON.stringify({ ...p, result: "UNAVAILABLE" }));
    throw e;
  }
  if (p.result === "CHANGED") {
    if (ack === p.pin) writeFileSync(file, JSON.stringify({ ...p, reevaluated: true }));
    else if (p.reevaluated !== true) throw new Error("reevaluate the changed rules first");
  }
  return p.pin;
}

function askCommand(fetch: boolean, ack?: string, userOnly = false): never {
  try {
    const tid = threadOf(process.cwd());
    if (process.env.WORKBENCH_REVIEW_SLOT || tid.startsWith("thread:")) {
      process.stdout.write("SKIPPED helper\n");
      exit(0);
    }
    const state = join(CACHE, "threads", tid);
    const file = join(state, RECEIPT);
    if (fetch) rmSync(file, { force: true });
    const b = reviewedBuild(state, process.cwd(), true);
    if (!b) {
      process.stdout.write("SKIPPED no review\n");
      exit(0);
    }
    if (fetch) {
      const p = refresh(b, file);
      process.stdout.write(`${p.result} ${p.pin}\n`);
      exit(p.result === "CURRENT" ? 0 : 3);
    }
    process.stdout.write(`READY ${checkProof(b, file, ack, userOnly)}\n`);
    exit(0);
  } catch (e) {
    if (e instanceof Exit) throw e;
    process.stdout.write(`UNAVAILABLE ${why(e)}\n`);
    exit(1);
  }
}

/** The first reply may already be visible. Keep it recorded even if we
 * warn. Never request another copy of the same question. */
function staleBuild(state: string, turn: Turn): string | null {
  const file = join(state, RECEIPT);
  try {
    if (turn.second) return null;
    const b = reviewedBuild(state, turn.cwd, false);
    if (b) checkProof(b, file);
    return null;
  } catch (e) {
    return `Build question without current proof (${why(e)}). Reevaluate using /close's --before-ask procedure. The question may already be visible. Do not repeat it.`;
  } finally {
    rmSync(file, { force: true });
  }
}


/** Why to refuse, or null to allow. Writes the markers as it goes. */
async function decide(state: string, turn: Turn, log: (l: string) => void): Promise<string | null> {
  // 0c. Before anything reads or records the reply.
  if (landingRuns(state, 0))
    return `This thread's landing is still running, and its close must finish in the turn that reports it. Do not end the turn. Run \`node --experimental-strip-types ${SCRIPT} --wait-landing\` with a 10-minute timeout, again each time it exits 3. Then read the landing's output and reply, carrying anything the user must see, answer or do.`;
  return rules(state, turn, log);
}

async function rules(state: string, turn: Turn, log: (l: string) => void): Promise<string | null> {
  const report = join(state, "report");
  const delivered = join(state, "report-delivered");
  const paused = join(state, "paused");
  let block = "";
  let proof = "";
  if (isFile(report)) {
    block = readFileSync(report, "utf8").trim();
    proof =
      block
        .split("\n")
        .filter((l) => l.trim())
        .at(-1) ?? "";
  }
  // 1. A reply carrying the line delivers it, whichever stop it is.
  const carries = !!proof && flat(turn.reply).includes(flat(proof));
  const reopenedFile = join(state, "reopened");
  const reopened = isFile(reopenedFile) && !hasTransferredLedger(state, turn.cwd);
  if (carries && !isFile(delivered)) writeFileSync(delivered, "");

  // Record delivery before the backstop, even if the first stop warns.
  const question = isFile(paused) ? readFileSync(paused, "utf8").trim() : "";
  if (QUESTION.test(turn.reply) || (question && flat(turn.reply).includes(flat(question)))) {
    writeFileSync(join(state, "reopened"), "");
    writeFileSync(join(state, "asked"), "");
    rmSync(paused, { force: true });
    return staleBuild(state, turn);
  }
  if (isFile(paused)) {
    if (turn.second) {
      rmSync(paused, { force: true });
      return null;
    }
    return `You recorded a question for the user with --pause, but this reply does not ask it. Ask it in these words: "${question}"`;
  }
  // 3.
  if (turn.second) return null;
  // 4.
  if (isFile(join(state, "held"))) return null;
  const ledger = join(state, "worktrees");
  // 5.
  if (reopened)
    return `This close is paused for the user's answer: deal with it and close again (/close), or follow /close's --before-ask procedure and ask another question as a numbered question with lettered choices (or run \`node --experimental-strip-types ${SCRIPT} --pause "<question>"\` and ask it).`;
  // 6.
  if (isFile(report) && !isFile(delivered) && !carries) {
    if (!proof) {
      log(`${report} is empty: nothing to compare the reply with`);
      return null;
    }
    // The block itself, not only its path: a session without file access
    // could not read it.
    return `This thread closed, and your reply does not carry its close report. Paste the close report (saved at ${report}) verbatim, ending with its last line:\n\n${block}\n\n${PAUSE_HINT}`;
  }
  // 7.
  // `closed-once` too: a later landing removes `closed` when it starts, and
  // one that is then refused must not switch this check off.
  if ((isFile(join(state, "closed")) || isFile(join(state, "closed-once"))) && isFile(ledger)) {
    // Loaded here, not at the top: the manifest check imports COVERED from
    // this file and must not pull in land.ts and everything it imports.
    const { unlandedWork } = await import("./land.ts");
    const landed = unlandedWork(ledger);
    if (landed === "unlanded") return `This thread closed earlier and has work not landed: run /close.\n${PAUSE_HINT}`;

    if (landed === "unreadable") log("a ledger worktree could not be read; not refused");
  }
  return null;
}

function refuse(h: Harness, why: string): never {
  if (h === "antigravity") {
    process.stdout.write(`${JSON.stringify({ decision: "continue", reason: why })}\n`);
    exit(0);
  }
  process.stderr.write(`${why}\n`);
  exit(2);
}

async function hook(h: string | undefined): Promise<void> {
  // Only a covered harness reads anything; Grok through the Claude or Codex
  // manifest arrives as `claude` or `codex` and is told apart from its payload below.
  if (!h || !(HARNESSES as readonly string[]).includes(h) || !covered().includes(h)) exit(0);
  let harness = h as Harness;
  let state = "";
  const log = (l: string) => logTo(state ? join(state, "end-of-turn.log") : join(CACHE, "end-of-turn.log"), l);
  try {
    const o = parse(readStdinText());
    harness = senderOf(harness, o);
    if (!covered().includes(harness)) exit(0);
    // A reviewer the review chain spawned (.agents/skills/review/policy-chain.ts sets
    // WORKBENCH_REVIEW_SLOT) runs in the session's worktree but is not the
    // session's turn: refusing it turned a SPEC audit's answer into "run
    // /close".
    if (process.env.WORKBENCH_REVIEW_SLOT) {
      throw new Allow(`a review-chain ${process.env.WORKBENCH_REVIEW_SLOT} subprocess, not a session turn`);
    }
    const turn = readTurn(harness, o);
    if (!existsSync(turn.cwd)) throw new Allow(`cwd ${turn.cwd} does not exist`);
    const tid = threadOf(turn.cwd);
    const dir = join(CACHE, "threads", tid);
    if (!existsSync(dir)) exit(0); // a thread that never closed or held
    state = dir;
    // 0b. A helper's turn. Loaded here, not at the top, for the same
    // reason as land.ts below; and only now, so a thread with no state folder
    // never opens T3's database.
    if (turn.session) {
      const { sessionThread } = await import("./t3-db.ts");
      const owner = sessionThread(turn.session);
      if (typeof owner === "string" && owner !== tid)
        throw new Allow(`a helper's turn (${owner}), not thread ${tid}'s`);
      if (owner !== null && typeof owner === "object") log(`session id not looked up: ${owner.error}`);
    }
    const why = await decide(state, turn, log);
    if (why) refuse(harness, why);
  } catch (e) {
    if (e instanceof Exit) throw e;
    log(
      `${harness}: allowed — ${e instanceof Allow ? e.message : e instanceof Error ? (e.stack ?? e.message) : String(e)}`,
    );
  }
  exit(0);
}

function pause(question: string | undefined): void {
  if (!question?.trim()) {
    process.stderr.write('end-of-turn: --pause needs the question you will ask: --pause "<question>"\n');
    exit(2);
  }
  let tid: string;
  try {
    tid = threadOf(process.cwd());
  } catch (e) {
    process.stderr.write(`end-of-turn: ${e instanceof Error ? e.message : String(e)}\n`);
    exit(2);
  }
  const state = join(CACHE, "threads", tid);
  try {
    const b = reviewedBuild(state, process.cwd(), true);
    if (b) checkProof(b, join(state, RECEIPT));
  } catch (e) {
    process.stderr.write(`end-of-turn: ${why(e)}. Follow /close's --before-ask procedure first.\n`);
    exit(2);
  }
  // At any point in the session: the state folder this makes is what has the
  // hook check the asking reply. A new question is not asked until its reply
  // passes, so an earlier question's `asked` goes.
  mkdirSync(state, { recursive: true });
  rmSync(join(state, "asked"), { force: true });
  writeFileSync(join(state, "paused"), `${question.trim()}\n`);
  writeFileSync(join(state, "reopened"), "");
  process.stdout.write("paused: ask the question in this reply, in the words you recorded.\n");
  if (!hasTransferredLedger(state, process.cwd()))
    process.stdout.write("Close again after the answer or record the next question with --pause.\n");
  exit(0);
}

/** --wait-landing: hold the turn open until this thread's landing ends. */
function waitLanding(seconds: string | undefined): never {
  // Under the ten minutes a harness gives one foreground command.
  const wait = seconds === undefined ? 540 : Number(seconds);
  if (!Number.isInteger(wait) || wait < 1 || wait > 3600) {
    process.stderr.write("end-of-turn: --wait-landing takes whole seconds, 1 to 3600\n");
    exit(2);
  }
  let ran: boolean;
  try {
    const state = join(CACHE, "threads", threadOf(process.cwd()));
    ran = landingRuns(state, 0);
    if (ran && landingRuns(state, wait)) {
      process.stdout.write(`the landing is still running after ${wait} s: run this again\n`);
      exit(3);
    }
  } catch (e) {
    if (e instanceof Exit) throw e;
    process.stderr.write(`end-of-turn: ${e instanceof Error ? e.message : String(e)}\n`);
    exit(2);
  }
  process.stdout.write(ran ? "the landing has ended: read its output\n" : "no landing is running\n");
  exit(0);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(SCRIPT)) {
  const argv = process.argv.slice(2);
  const at = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  await runToExit(async () => {
    if (argv.includes("--before-ask")) askCommand(true);
    else if (argv.includes("--check-ask")) askCommand(false, at("--reevaluated"), argv.includes("--user-only"));
    else if (argv.includes("--wait-landing")) waitLanding(at("--wait-landing"));
    else if (argv.includes("--pause")) pause(at("--pause"));
    else await hook(at("--harness"));
  });
}

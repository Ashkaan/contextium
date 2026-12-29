#!/usr/bin/env -S node --experimental-strip-types
// policy-chain.ts — walk a policy row's chain until a vendor answers.
//
// THE script-side executor of the policy table, `policy.json` beside this file.
// Every script caller that wants an AI answer declares a TASK-KIND and imports
// this file; none of them names a vendor. It was extracted from
// policy-review.ts's inlined walk, which was the only copy — so the two review
// scripts each hardcoded one `codex exec` and a Codex outage took them both down
// with nothing to fall back to. The three callers — code-review.ts,
// policy-review.ts, spec-audit.ts — import it.
//
// THE AUTHOR LEAVES THE REVIEW CHAINS. A reviewer of the same model as the
// author shares the blind spots that produced the mistake, so for the
// `adversarial-review` and `judgment` rows the caller names every ORIGINAL author in
// POLICY_CHAIN_AUTHOR_VENDORS and each slot whose vendor is one of them is
// excluded. The executor running the review is not necessarily the author, so
// nothing here guesses it: missing or unknown provenance is a caller error
// (return 2) before any vendor call. In T3 Code the writing thread's recorded
// providers must all be named too (POLICY_CHAIN_AUTHOR_THREAD_ID). A `.voices`
// row (a panel) and the other rows keep every seat.
//
// Usage (import, then call):
//   import { policyRunChain } from "./policy-chain.ts";
//   const rc = policyRunChain("adversarial-review", promptFile, { out: rawOut });
//
// The walk is synchronous (spawnSync throughout), so a caller never interleaves
// its own output with a walk in flight.
//
//   answer: the answering vendor's raw output, and NOTHING else — written to
//           `opts.out` (a file, truncated first, as a `> "$OUT"` redirect did),
//           or to stdout when no `out` is given.
//   stderr: every diagnostic — one line per slot tried, with vendor + reason.
//   return 0:   a slot answered
//   return 1:   chain exhausted (every slot absent or failed; a slot whose
//               scratch files vanished mid-run is a failed slot)
//   return 2:   caller error (unknown row, policy.json missing, empty prompt,
//               unrunnable validator)
//   return 3:   a non-adversarial row reached a Claude slot for caller dispatch
//               — or, on a row marked `"fallback": "fresh-context"`, every
//               vendor in it was unavailable: the caller runs a fresh-context
//               review of its own and records it as NOT independent
//   return 124: chain exhausted and the LAST failure was a timeout
//   return 125: chain exhausted, and AT LEAST ONE slot was alive, answered, and
//               was rejected for its SHAPE. Not "the last failure was" — any
//               such slot earns this code, because a caller's re-ask re-walks
//               the WHOLE chain, so a primary that answered wrongly is still
//               recoverable when the backup behind it was dead. Distinct from 1
//               so a caller with its own re-ask can tell "ask again, differently"
//               from "there is nobody left to ask", and spend a second walk only
//               on the first. A timeout still outranks it: 124 is checked first,
//               because callers map that to their own fatal message.
//
// Sets process.env.POLICY_CHAIN_VENDOR / POLICY_CHAIN_MODEL — who answered.
//
// Those are visible to the importing process only. A caller in a SEPARATE
// process (`node code-review.ts`) cannot see them at all, so the same fact is
// written to stderr as one `answered: <vendor>/<model>` line; that line is the
// durable channel and is what the tests assert on.
//
// Environment:
//   POLICY_JSON                  path to policy.json (default: the one beside
//                                this script)
//   CODEX_BIN / GROK_BIN / CLAUDE_BIN  per-vendor binary override; load-bearing for
//                                stub-driven failure tests, which must never
//                                depend on a live vendor's quota or auth
//   POLICY_CHAIN_RESOLVER        command that prints the model a slot's
//                                `tracks` resolves to, given `<vendor> <tracks>`
//                                (default: `tracks` itself, verbatim — there is
//                                no model catalog here, so a `{v}` family cannot
//                                resolve; an empty `tracks` runs the CLI's own
//                                default model); a test seam
//   POLICY_CHAIN_SLOT_TIMEOUT_S  per-slot wall clock override
//   POLICY_CHAIN_VALIDATOR       optional shape test, as a command — see below
//   POLICY_CHAIN_AUTHOR_VENDORS  required for adversarial-review and judgment: comma-separated
//                                ORIGINAL artifact authors (claude, codex, grok,
//                                gemini, qwen, human), verified by the caller from its
//                                writing session or delegation trace. These
//                                vendors are excluded from the policy chain.
//                                The reviewer executor is not the author.
//   POLICY_CHAIN_AUTHOR_THREAD_ID original T3 writing thread; recorded providers
//                                must be included. Required when cwd is ambiguous.
//
// THE SHAPE TEST (opts.validator, or POLICY_CHAIN_VALIDATOR)
//
// A slot used to be banked on `rc == 0` alone, so a vendor that answered with
// prose instead of the review the caller asked for spent the WHOLE chain: both
// callers here parse afterwards, outside the walk, where a rejection can no
// longer reach the backup sitting untried.
//
// Pass `opts.validator` — a function of the slot's output file, the shape both
// real callers use, or a command name — or set POLICY_CHAIN_VALIDATOR to a
// command, and the walk runs it on the slot's output file before banking.
// Non-zero = this slot did not answer, and the walk keeps going exactly as it
// does for a timeout. Neither set → today's behavior. The test reads the file
// and never changes it: the walk reads the answer once, before the test, and
// banks those bytes. A slot whose scratch files (its prompt copy, its answer)
// vanished mid-run — the shared temp folder emptied under it — is neither a
// pass nor a wrong shape: it is a failed slot, and the next one is asked. The
// walk tells by checking its own files after a missing-file error, not by the
// error's path; a missing file while all of them are still in place, or any
// other throw, still propagates.
//
//   const wantsFinding = (f: string) => ({ rc: /^FINDING/m.test(readFileSync(f, "utf8")) ? 0 : 1, stderr: "" });
//   const rc = policyRunChain("adversarial-review", promptFile, { out, validator: wantsFinding });
//
// Four properties of it are load-bearing, not stylistic:
//
//   1. A command validator's stdout goes to /dev/null, enforced HERE rather than
//      by convention at the call site. This helper's answer stream is what a
//      caller parses; one stray echo from a validator would land inside the
//      review and corrupt it. A function validator reports through its return
//      value and has no stream to leak.
//   2. Its stderr (last 500B) is the rejection reason, quoted into the
//      diagnostic — mirroring how a failed slot's vendor stderr is surfaced.
//   3. POLICY_CHAIN_VALIDATOR is removed from process.env for the walk, so it
//      never reaches the environment of a vendor CLI subprocess the walk spawns
//      or of any nested call.
//   4. An UNRUNNABLE validator (a command name that resolves to nothing on PATH
//      and no executable path) is a caller error — return 2, before any vendor
//      is invoked. Defaulting it to "accept" would silently reinstate the exact
//      hole it was set to close, and finding that out costs a whole chain's
//      spend.
//
// `policyRunChain` DELETES POLICY_CHAIN_VALIDATOR on return, so one gate's shape
// test cannot bleed into another's run in the same process. Callers therefore
// pass it per call, never once at the top of the script.
//
// Per-slot timeout, not a total one. A timed-out slot FALLS THROUGH to the next:
// a hang is the failure class this file exists to survive, and the old hard
// `exit 124` with no fallthrough left the most common outage uncovered.
// Worst-case wall clock is therefore slots x slot-timeout. See "Review
// deadlines" under "Where things are found" in SKILL.md. Each slot runs under
// spawnCapped (below), which KILLs a slot that ignores TERM and whatever it
// started; a slot it stops reports 124, the coreutils convention, so a slot's
// 124 means the same thing on every host.
//
// The prompt arrives as a FILE and is piped on stdin, never on argv. A large
// diff on argv dies `Argument list too long` (exit 126) on exactly the changes
// that most need reviewing. The walk reads that file once and runs each slot on
// its own copy in the scratch folder, so a backup still has the prompt when the
// caller's file has been removed.
//
// Diagnostics are stderr-ONLY. code-review.ts's stdout is a triage-line stream
// that /implement-audit's fix loop parses, so a banner there corrupts it.
//
// The policy is read with JSON.parse, where the bash walk shelled out to jq —
// so jq is no longer a requirement and "jq absent" is no longer a caller error.
//
// This file is the one place a review vendor's CLI is invoked from a script.

import { type SpawnSyncOptions, type SpawnSyncReturns, spawnSync } from "node:child_process";
import {
  accessSync,
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { recordedReviewAuthors } from "../close/scripts/t3-db.ts";

export const DEFAULT_REVIEW_SLOT_TIMEOUT_S = "2700";

// Read-only is the tightest sandbox that still lets Codex read the repo. Every
// script caller of this helper reviews an artifact:
// it reads and reports, it never writes, so it should not be able to.
const POLICY_CHAIN_CODEX_SANDBOX = "--sandbox=read-only";

// There is no Grok DENYLIST here: both chain-driven shapes are allowlists, and
// both run under a mode that ignores `--disallowed-tools` outright, so the flag
// would assert a protection that does not apply.
// What it used to withhold must still be unreachable: Grok's default set includes
// `run_terminal_command`, `write`, `search_replace` and `spawn_subagent`, the
// prompts on this path carry untrusted text (diffs, SPEC bodies, fetched pages),
// and an unscoped call is a prompt-injection path to a shell on the reviewing
// machine. The two allowlists in the scope block below are the only thing
// keeping it unreachable, which is why neither may be empty.
// If a denylist ever returns on a `dontAsk` shape, do NOT put a `scheduler_*`
// tool in it: `scheduler_list` declares a requirement on them, so denying one
// fails session creation outright.

// The system prompt exists to stop the Grok CLI planning instead of answering.
// Override by exporting POLICY_CHAIN_GROK_SYSTEM_PROMPT before calling.
// TWO prompts, picked by the same condition that picks the tool scope below.
// The allowlist path (POLICY_CHAIN_GROK_TOOLS, used by code-review.ts and
// spec-audit.ts with read_file,list_dir,grep) exists precisely so the model CAN
// read repo artifacts — telling it not to would forbid the only tools that path
// grants, and the review would come back thin or empty. The other path is
// prompt-in/answer-out and needs no local reads at all.
function grokSystemPrompt(): string {
  const override = process.env.POLICY_CHAIN_GROK_SYSTEM_PROMPT ?? "";
  if (override !== "") return override;
  let sp = "You are a review service. Answer the message directly. ";
  sp += "Do NOT plan. Do NOT announce or describe what you are ";
  sp += "about to do. Your entire reply must BE the answer itself, ";
  sp += "with no preamble and nothing after it. ";
  if ((process.env.POLICY_CHAIN_GROK_TOOLS ?? "") !== "") {
    sp += "Read whatever repo files you need in order to answer.";
  } else {
    sp += "Answer from the message alone; do not read local files.";
  }
  return sp;
}

// The prompt-in/answer-out path's ALLOWLIST, and the mode welded to it. Measured:
// `dontAsk` cancels a share of runs that call no tool at all (2/8 against a real
// 30k-char prompt, 0/8 under bypassPermissions), and `bypassPermissions`
// ignores --disallowed-tools, so the scoping has to flip to an allowlist in the same change. It must be NON-EMPTY:
// `--tools ''` granted a file write and a shell command, 2/2. This path reads
// nothing, so list_dir is the least-capable non-empty value, not a capability.
const POLICY_CHAIN_GROK_PLAIN_TOOLS = "list_dir";

/**
 * One review answer line, with a triage marker or sentinel an agent CLI glued
 * onto its own narration cut free. Grok does this on nearly every call
 * ("Reading the engine paths...[must-fix] engine.ts:1: ..."), and a reader that
 * anchors at the line start throws the finding away. Cuts at the LEFTMOST
 * marker: narration holding an earlier "[" would stop a "strip the non-bracket
 * prefix" short, and when two findings share a line the first marker owns the
 * text that follows it. Markers win over the sentinel, so a finding that merely
 * mentions it is not read as a clean pass, and the sentinel itself is salvaged
 * only from the end of a line, glued after punctuation. `sentinel` null: the round has no
 * clean-pass shape. Shared by code-review.ts and spec-audit.ts, so the shape
 * gate, the count and stdout of both read the same line.
 */
export function salvageTriageLine(
  line: string,
  markers: readonly string[],
  sentinel: string | null,
): { line: string; salvaged: "marker" | "sentinel" | null } {
  if (markers.some((m) => line.startsWith(m)) || line === sentinel) return { line, salvaged: null };
  let at = -1;
  for (const m of markers) {
    const i = line.indexOf(m);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at >= 0) return { line: line.slice(at), salvaged: "marker" };
  // The sentinel is salvaged only when glued to the END of narration after a
  // punctuation mark ("Done reading.NO_FINDINGS"). A sentence that merely names
  // it ("cannot return NO_FINDINGS") is not a verdict, and reading it as one
  // turned a failed audit into a clean pass.
  if (sentinel !== null && line.endsWith(sentinel) && /[^\sA-Za-z0-9_]$/.test(line.slice(0, -sentinel.length))) {
    return { line: sentinel, salvaged: "sentinel" };
  }
  return { line, salvaged: null };
}

/** What a shape test reports: its exit status, and the stderr that is quoted as the reason. */
export interface ValidatorResult {
  rc: number;
  stderr: string;
}

/** A shape test: a function of the slot's output file, or the name of a command run on it. */
export type Validator = string | ((outFile: string) => ValidatorResult);

/** Where a walk writes: the answer stream and the diagnostic stream. */
export interface ChainSink {
  out: (chunk: string | Buffer) => void;
  err: (line: string) => void;
}

export interface ChainOptions {
  /** File the answer is written to (truncated first). Unset → stdout. */
  out?: string;
  /** The shape test. Unset → POLICY_CHAIN_VALIDATOR from the environment, if any. */
  validator?: Validator;
  /** Run only this eligible vendor on an adversarial review. */
  reviewer?: string;
  /** Override where the streams go (tests). */
  sink?: Partial<ChainSink>;
}

const defaultSink: ChainSink = {
  out: (chunk) => {
    process.stdout.write(chunk);
  },
  err: (line) => {
    process.stderr.write(`${line}\n`);
  },
};

// Is `p` an executable file (`[[ -x ]]`)?
function isExecutable(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// `command -v NAME` for an external command: a name with a slash is checked
// where it points; a bare name is looked up on PATH, as the shell would.
export function commandOnPath(name: string): boolean {
  if (name === "") return false;
  if (name.includes("/")) return isExecutable(name) && !statSync(name).isDirectory();
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir === "" ? "." : dir, name);
    try {
      if (statSync(p).isFile() && isExecutable(p)) return true;
    } catch {
      // not in this PATH entry
    }
  }
  return false;
}

// Is the caller's validator something this process can actually call? A
// function always is (the shape both real callers use); a name must be a
// command on PATH or an executable path.
function validatorRunnable(v: Validator): boolean {
  if (typeof v === "function") return true;
  return commandOnPath(v) || isExecutable(v);
}

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Where policy.json lives. An explicit POLICY_JSON wins; otherwise it is the
 * table shipped beside this script. The sink parameter is kept for callers
 * that pass one; this lookup has no failure to report.
 */
export function policyChainPolicyPath(_sink: Partial<ChainSink> = {}): string | null {
  const explicit = process.env.POLICY_JSON ?? "";
  if (explicit !== "") return explicit;
  return join(HERE, "policy.json");
}

// The exact model a slot's `tracks` names. There is no model catalog here, so
// the default rule is the identity: an exact id is passed through, and a `{v}`
// family — which only a catalog could resolve — fails the slot rather than
// guessing. `bin` is kept in the signature for a resolver that asks the CLI.
// Returns the pin (trailing newlines stripped, as `$(...)` did) and the
// resolver's stderr.
function resolveModel(vendor: string, tracks: string, _bin: string): { ok: boolean; pin: string; stderr: string } {
  const override = process.env.POLICY_CHAIN_RESOLVER ?? "";
  if (override === "") {
    if (tracks.includes("{v}")) {
      return {
        ok: false,
        pin: "",
        stderr: `a model family (${tracks}) needs a resolver; name an exact model or leave tracks empty\n`,
      };
    }
    return { ok: true, pin: tracks, stderr: "" };
  }
  // A command line, split on whitespace on purpose.
  const words = override.split(/[ \t\n]+/).filter((w) => w !== "");
  const cmd = words[0] ?? "";
  const args = [...words.slice(1), vendor, tracks];
  const res = spawnSync(cmd, args, { encoding: "utf8", stdio: ["inherit", "pipe", "pipe"], maxBuffer: 1 << 26 });
  if (res.error) {
    return { ok: false, pin: "", stderr: `${cmd}: ${res.error.message}\n` };
  }
  return { ok: res.status === 0, pin: (res.stdout ?? "").replace(/\n+$/, ""), stderr: res.stderr ?? "" };
}

// The last `n` bytes of a file, as `tail -c n` reads them; "" when absent.
function tailBytes(file: string, n: number): Buffer {
  try {
    const b = readFileSync(file);
    return b.subarray(Math.max(0, b.length - n));
  } catch {
    return Buffer.alloc(0);
  }
}

function nonEmpty(file: string): boolean {
  try {
    return statSync(file).size > 0;
  } catch {
    return false;
  }
}

// A slot's captured answer, with a trailing newline guaranteed on a nonempty
// one. A vendor that ends without one would otherwise have its LAST line
// silently dropped by every caller's line-by-line parse — losing the final
// finding of a review rather than failing loudly. An empty answer stays empty.
function terminated(b: Buffer): Buffer {
  return b.length > 0 && b[b.length - 1] !== 0x0a ? Buffer.concat([b, Buffer.from("\n")]) : b;
}

function isMissing(x: unknown): boolean {
  const c = (x as NodeJS.ErrnoException | undefined)?.code;
  return c === "ENOENT" || c === "ENOTDIR";
}

// ── The per-command wall clock ─────────────────────────────────────────
//
// spawnCapped runs `<bin> <args…>` under a wall clock: at the cap, TERM to the
// command's process group; once the group is empty, or CAP_KILL_GRACE_MS later,
// KILL to whatever is left of it; status 124, the coreutils convention. It is a
// small watchdog in a Node child, where coreutils `timeout` and spawnSync's own
// `timeout` both fall short: macOS ships no `timeout`, the implementations
// disagree on the status after a KILL (124 or 137), `timeout` without -k and
// spawnSync both wait forever on a command that ignores TERM, and neither
// reaches what the command started. A command that cannot be started is 127
// (not found) or 126 (not runnable) with the reason on stderr, what a shell
// reports. The watchdog forwards TERM, INT and HUP to the group, so a caller
// that is itself stopped stops the command too. code-review.ts caps its packer
// with it as well.
//
// The cap holds until the captured streams close, not only until the command
// exits: spawnSync returns when its pipes reach EOF, and anything the command
// started holds them. So the leader's exit ends the run only once its group is
// empty and its output has closed; a descendant still running at the cap is
// stopped with the group and the run is 124, not the leader's status. The
// output is relayed through the watchdog's own pipes, so a descendant that left
// the group holds only those: the caller's end closes when the watchdog exits,
// at the cap at the latest. spawnSync's own timeout, past the cap and the grace,
// is the backstop for a watchdog that itself never ends.
const CAP_KILL_GRACE_MS = 3000;
const CAP_BACKSTOP_MS = 2000;
const CAP_WATCHDOG = `
import { spawn } from "node:child_process";
import { constants } from "node:os";
const [exitModule, capMs, graceMs, stopBy, bin, ...args] = process.argv.slice(1);
const { drainThenExit } = await import(exitModule);
// The command's output comes through pipes of the watchdog's own and is relayed
// to the caller's, so the caller's end closes when THIS process exits: a
// descendant that left the group can hold only the watchdog's pipe.
const child = spawn(bin, args, { stdio: ["inherit", "pipe", "pipe"], detached: true });
let open = 2;
for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
  from.on("data", (d) => { if (!leaving) to.write(d); });
  from.on("error", () => {});
  from.on("close", () => {
    open--;
    settle();
  });
}
process.stdout.on("error", () => {});
process.stderr.on("error", () => {});
const group = (sig) => {
  try {
    process.kill(-child.pid, sig);
    return true;
  } catch {
    return false;
  }
};
let leaving = false;
// Quiesce the watchdog once its status is decided. Its caller still uses the
// same stop time even when the watchdog's own reader falls behind.
const leave = (status) => {
  if (leaving) return;
  leaving = true;
  clearInterval(drain);
  clearTimeout(cap);
  drainThenExit(status, Math.max(0, Number(stopBy) - Date.now()));
};
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => group(sig));
let timedOut = false;
let status = null;
child.on("error", (e) => {
  process.stderr.write(bin + ": " + e.message + "\\n");
  leave(e.code === "ENOENT" ? 127 : 126);
});
// The run ends when the command has exited, nothing is left in its group, and
// its output has closed — or at the cap, whichever is first.
const drain = setInterval(() => settle(), 20);
function settle() {
  if (leaving || timedOut || status === null || open > 0 || group(0)) return;
  leave(status);
}
child.on("exit", (code, signal) => {
  status = code ?? 128 + (constants.signals[signal] ?? 0);
  settle();
});
const cap = setTimeout(() => {
  timedOut = true;
  clearInterval(drain);
  group("SIGTERM");
  const t0 = Date.now();
  const poll = setInterval(() => {
    if (group(0) && Date.now() - t0 < Number(graceMs)) return;
    clearInterval(poll);
    group("SIGKILL");
    leave(124);
  }, 50);
}, Number(capMs));
`;

export function spawnCapped(
  capMs: number,
  bin: string,
  args: string[],
  opts: SpawnSyncOptions = {},
): SpawnSyncReturns<string | Buffer> {
  const timeout = capMs + CAP_KILL_GRACE_MS + CAP_BACKSTOP_MS;
  const exitModule = new URL("../../packages/cli-exit/cli-exit.ts", import.meta.url).href;
  const r = spawnSync(
    process.execPath,
    [
      "--disable-warning=ExperimentalWarning",
      "--experimental-strip-types",
      "--input-type=module",
      "-e",
      CAP_WATCHDOG,
      "--",
      exitModule,
      String(capMs),
      String(CAP_KILL_GRACE_MS),
      String(Date.now() + timeout),
      bin,
      ...args,
    ],
    { timeout, ...opts },
  );
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ETIMEDOUT" ? { ...r, status: 124, signal: null, error: undefined } : r;
}

// `<bin> …` under a per-slot wall clock (spawnCapped), stdin/stdout/stderr
// wired to files. The exit status is the one coreutils would report: the
// child's, or 124 when the clock ran out.
function runTimed(
  secs: string,
  bin: string,
  args: string[],
  stdin: number | "inherit",
  stdoutFile: string,
  stderrFile: string,
): number {
  const outFd = openSync(stdoutFile, "w");
  const errFd = openSync(stderrFile, "w");
  try {
    const ms = slotTimeoutMs(secs);
    const r = spawnCapped(ms, bin, args, { stdio: [stdin, outFd, errFd] });
    if (r.error) {
      writeSync(errFd, `${bin}: ${r.error.message}\n`);
      return 126;
    }
    if (r.status !== null) return r.status;
    return 128 + (r.signal === "SIGKILL" ? 9 : 15);
  } finally {
    closeSync(outFd);
    closeSync(errFd);
  }
}

function slotTimeoutMs(secs: string): number {
  const ms = Math.round(Number(secs) * 1000);
  return Number.isFinite(ms) && ms > 0 ? ms : Number(DEFAULT_REVIEW_SLOT_TIMEOUT_S) * 1000;
}

function runCodex(bin: string, promptFile: string, out: string, secs: string, pin: string, tmp: string): number {
  const inFd = openSync(promptFile, "r");
  try {
    // An empty pin runs the CLI's own default model: no -m at all.
    const model = pin !== "" ? ["-m", pin] : [];
    return runTimed(secs, bin, ["exec", ...model, POLICY_CHAIN_CODEX_SANDBOX, "-"], inFd, out, `${tmp}/slot.err`);
  } finally {
    closeSync(inFd);
  }
}

/** Run the same read-only Claude shape for a policy slot and a named override. */
export function runClaudeReview(
  promptFile: string,
  out: string,
  opts: { bin: string; model: string; timeoutS: string; cwd?: string },
  sink: Pick<ChainSink, "err"> = defaultSink,
): number {
  const inFd = openSync(promptFile, "r");
  try {
    const r = spawnCapped(slotTimeoutMs(opts.timeoutS), opts.bin, buildClaudeAgentArgs(opts.model), {
      cwd: opts.cwd,
      stdio: [inFd, "pipe", "pipe"],
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status === 124) return 124;
    const stdout = String(r.stdout ?? "").trim();
    if (r.error || r.status !== 0) {
      // Claude reports some CLI and account failures on stdout, including
      // result envelopes with a nonzero exit. Empty stderr must not hide them.
      const detail = r.error?.message || String(r.stderr ?? "").trim() || stdout;
      sink.err(`Claude did not answer (exit ${r.status}): ${detail.slice(-500)}`);
      return 1;
    }
    let answer: { type?: unknown; is_error?: unknown; subtype?: unknown; result?: unknown } | null;
    try {
      answer = JSON.parse(stdout);
    } catch {
      sink.err("Claude did not answer (invalid result envelope)");
      return 1;
    }
    if (
      answer?.type !== "result" ||
      answer.is_error === true ||
      typeof answer.result !== "string" ||
      !answer.result.trim()
    ) {
      sink.err(`Claude did not answer (${typeof answer?.subtype === "string" ? answer.subtype : "no result"})`);
      return 1;
    }
    writeFileSync(out, `${answer.result.trimEnd()}\n`);
    return 0;
  } finally {
    closeSync(inFd);
  }
}

function runGrok(
  bin: string,
  promptFile: string,
  out: string,
  secs: string,
  pin: string,
  tmp: string,
  sink: ChainSink,
): number {
  const raw = `${out}.grok-raw`;
  // Two shapes, each a permission MODE plus an allowlist — never a mode alone.
  // Neither carries a denylist.
  //
  // POLICY_CHAIN_GROK_TOOLS set → an agentic read-only run (code review, SPEC
  // audit) that must actually reach repo files. `dontAsk` cancels repo-reading
  // agent runs, and runs that call no tool at all, so no Grok path keeps it:
  // this branch takes bypassPermissions + the caller's allowlist. The allowlist
  // is the only scoping that mode enforces, so the caller's list must be
  // non-empty and read-only — code-review.ts and spec-audit.ts both pass
  // read_file,list_dir,grep. No web hop either: a review reads the repo.
  //
  // Unset → prompt-in/answer-out, no local reads, and no `dontAsk` either: that
  // mode also cancels runs which call NO tool, so this branch takes
  // bypassPermissions + a non-empty allowlist. `--disable-web-search` joins it —
  // this branch answers from the message alone, and a mode that cannot cancel is
  // not a reason to leave a web hop reachable.
  const tools = process.env.POLICY_CHAIN_GROK_TOOLS ?? "";
  const scope =
    tools !== ""
      ? ["--permission-mode", "bypassPermissions", "--tools", tools, "--disable-web-search"]
      : ["--permission-mode", "bypassPermissions", "--tools", POLICY_CHAIN_GROK_PLAIN_TOOLS, "--disable-web-search"];
  // `--verbatim` because without it the CLI TRUNCATES a large --prompt-file and
  // offloads the rest to a file the model is told to read, forcing an agent loop
  // whose narration lands in `.text`. The prompts on this path are review diffs
  // and SPEC audits — routinely large enough to trip it — and a review that comes
  // back as first-turn narration with no findings is indistinguishable from a
  // clean pass. Tool denial (the cancelled branch below) is one cause of
  // narration-instead-of-answer; this is the other.
  //
  // The other two flags travel with it: verbatim ALONE still self-cancelled 8/8
  // on a real 27k-char prompt, because the CLI's default system prompt makes it a
  // planning agent and its default effort resolves to xhigh. Two measurements
  // disagreed, so the union ships.
  const sysprompt = grokSystemPrompt();
  // --no-plan is the CLI's own switch for the planning behaviour the flags
  // above fight indirectly.
  // An empty pin runs the CLI's own default model: no -m at all.
  const model = pin !== "" ? ["-m", pin] : [];
  const rc = runTimed(
    secs,
    bin,
    [
      "--prompt-file",
      promptFile,
      ...model,
      "--output-format",
      "json",
      "--verbatim",
      "--no-plan",
      "--reasoning-effort",
      "high",
      "--system-prompt-override",
      sysprompt,
      ...scope,
    ],
    "inherit",
    raw,
    `${tmp}/slot.err`,
  );
  if (rc !== 0) {
    rmSync(raw, { force: true });
    return rc;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(raw, "utf8"));
  } catch {
    parsed = undefined;
  }
  const obj =
    parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  // A cancelled run exits 0 and still carries `.text`, but that text is the
  // narration the model emitted before it was cut off — NOT an answer. Returning
  // it would hand the caller a confident-looking partial as if it were the whole
  // review, so fail the slot and say why.
  if (obj?.stopReason === "cancelled") {
    sink.err(
      "policy-chain: grok run was CANCELLED mid-agent-loop (stopReason=cancelled); output is partial narration, not an answer",
    );
    sink.err("policy-chain: grok: a cancel most often means the permission mode regressed to dontAsk");
    rmSync(raw, { force: true });
    return 1;
  }
  // `--output-format json` emits one object carrying `.text`. When the payload
  // is not that shape, fall back to the raw stdout so a CLI format change
  // surfaces the model's output instead of an empty "success".
  const t = obj?.text;
  const text =
    t === undefined || t === null || t === false
      ? ""
      : (typeof t === "string" ? t : JSON.stringify(t)).replace(/\n+$/, "");
  if (text !== "") {
    writeFileSync(out, `${text}\n`);
  } else {
    renameSync(raw, out);
    return 0;
  }
  rmSync(raw, { force: true });
  return 0;
}

// jq's string interpolation of a field: a string as is, null/absent as "null",
// anything else as its JSON.
function jqField(v: unknown): string {
  if (v === undefined || v === null) return "null";
  return typeof v === "string" ? v : JSON.stringify(v);
}

// An install has no model router or Claude Code runner of its own, so the
// pieces of them this walk needs live here.
type Vendor = "codex" | "claude" | "grok";
type Slot = { vendor: Vendor; model: string; tracks: string };
const AGENT_VENDORS = ["codex", "grok", "claude"] as const;

/** Whether this vendor has a runner in this walk. */
function isAgentVendor(vendor: string): vendor is Vendor {
  return (AGENT_VENDORS as readonly string[]).includes(vendor);
}

/** Who takes an excluded author's place, in order: the first neither excluded
 *  nor already on the chain, at its CLI's own default model. */
const STAND_INS: readonly Slot[] = [
  { vendor: "claude", model: "opus", tracks: "" },
  { vendor: "codex", model: "codex", tracks: "" },
  { vendor: "grok", model: "grok", tracks: "" },
];

/** The chain with every excluded vendor's slots removed and, when any was, one
 *  stand-in added, so excluding the author never shortens the chain to nothing. */
function filterChainForExclusions(slots: Slot[], exclude: readonly string[] | undefined): Slot[] {
  if (exclude === undefined || exclude.length === 0) return slots;
  const out = new Set(exclude.map((v) => v.toLowerCase()));
  const kept = slots.filter((slot) => !out.has(slot.vendor));
  if (kept.length === slots.length) return kept;
  const onChain = new Set(kept.map((s) => s.vendor));
  const standIn = STAND_INS.find((s) => !out.has(s.vendor) && !onChain.has(s.vendor));
  return standIn ? [...kept, standIn] : kept;
}

/** A read-only, one-answer Claude Code run; an empty model runs its default. */
function buildClaudeAgentArgs(model: string): string[] {
  return [
    "--print",
    ...(model !== "" ? ["--model", model] : []),
    "--output-format",
    "json",
    "--safe-mode",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--tools",
    "Read,Grep,Glob",
    "--permission-mode",
    "bypassPermissions",
  ];
}

// The row's slots, `chain` or (a panel row) `voices`; null when the file does
// not parse or names no such row.
function readSlots(
  policy: string,
  taskKind: string,
): { slots: Array<Omit<Slot, "vendor"> & { vendor: string }>; known: string; fallback?: string } {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(policy, "utf8"));
  } catch {
    return { slots: [], known: "" };
  }
  const rows =
    doc !== null && typeof doc === "object" && !Array.isArray(doc) ? (doc as Record<string, unknown>).rows : undefined;
  if (rows === null || typeof rows !== "object" || Array.isArray(rows)) return { slots: [], known: "" };
  const rowMap = rows as Record<string, unknown>;
  const known = Object.keys(rowMap).sort().join(", ");
  const row = Object.hasOwn(rowMap, taskKind) ? rowMap[taskKind] : undefined;
  if (row === undefined || row === null || row === false || typeof row !== "object") return { slots: [], known };
  const r = row as Record<string, unknown>;
  const list = r.chain ?? r.voices ?? [];
  if (!Array.isArray(list)) return { slots: [], known };
  const slots: Array<Omit<Slot, "vendor"> & { vendor: string }> = [];
  for (const s of list) {
    const o = s !== null && typeof s === "object" ? (s as Record<string, unknown>) : {};
    const tr = o.tracks;
    slots.push({
      vendor: jqField(o.vendor),
      model: jqField(o.model),
      tracks: tr === undefined || tr === null || tr === false ? "" : jqField(tr),
    });
  }
  const fallback = typeof r.fallback === "string" ? r.fallback : "";
  return { slots, known, fallback };
}

/** Shared preflight: code-review checks this before spending its round budget. */
export function reviewAuthorVendors(): { authors: string[] } | { error: string } {
  const authors = (process.env.POLICY_CHAIN_AUTHOR_VENDORS ?? "").split(",").map((author) => author.trim());
  if (authors.some((author) => !["claude", "codex", "grok", "gemini", "qwen", "human"].includes(author))) {
    return {
      error:
        "POLICY_CHAIN_AUTHOR_VENDORS must name original artifact authors (claude,codex,grok,gemini,qwen,human); refusing without original-author provenance",
    };
  }
  const recorded = recordedReviewAuthors(process.env.POLICY_CHAIN_AUTHOR_THREAD_ID || undefined);
  if ("error" in recorded) return { error: `original-author provenance: ${recorded.error}` };
  const omitted = recorded.vendors.filter((vendor) => !authors.includes(vendor));
  if (omitted.length) return { error: `declared authors omit recorded writing providers: ${omitted.join(",")}` };
  return { authors };
}

function walk(
  taskKind: string,
  promptFile: string,
  validator: Validator | undefined,
  outPath: string,
  tmp: string,
  sink: ChainSink,
  reviewer: string | undefined,
): number {
  const e = (msg: string) => sink.err(`policy-chain: ${msg}`);
  let lastWasTimeout = false;
  let anySchemaReject = false;

  if (taskKind === "" || promptFile === "") {
    e("usage: policyRunChain <task-kind> <prompt-file>");
    return 2;
  }

  const policy = policyChainPolicyPath(sink) ?? "";
  if (!existsSync(policy) || !statSync(policy).isFile()) {
    e(`policy.json not found at ${policy}`);
    e("it ships beside policy-chain.ts; reinstall, or point POLICY_JSON at a copy");
    return 2;
  }

  // The prompt is read ONCE, here, and every slot runs on its own copy in the
  // scratch folder: the caller's file sits in the shared temp folder, and a
  // backup that opened it after a wipe of that folder would crash too. Checked
  // as a regular file first, so a named pipe is never opened.
  let promptBytes: Buffer;
  try {
    if (!statSync(promptFile).isFile()) throw Object.assign(new Error("not a file"), { code: "ENOENT" });
    promptBytes = readFileSync(promptFile);
  } catch (x) {
    if (!isMissing(x)) throw x;
    e(`prompt file not found: ${promptFile}`);
    return 2;
  }
  // Never burn an agent run on an empty prompt: the vendor would answer
  // something, and that answer would be indistinguishable from a real one.
  if (promptBytes.length === 0) {
    e(`prompt file is empty: ${promptFile} — refusing to invoke any vendor`);
    return 2;
  }

  // Checked BEFORE the first vendor is invoked, not at the moment of use: an
  // unrunnable shape test discovered after a slot answered has already cost the
  // slot, and the walk would then have to choose between accepting an unchecked
  // answer and throwing away a good one. Neither is right, so it is a caller
  // error up here where nothing has been spent yet.
  if (validator !== undefined && !validatorRunnable(validator)) {
    const name = typeof validator === "string" ? validator : "(function)";
    e(`POLICY_CHAIN_VALIDATOR '${name}' is not a function, command, or executable`);
    e(
      "refusing to run the chain: an unrunnable shape test that defaulted to accept would silently reinstate the hole it was set to close",
    );
    return 2;
  }

  // The policy is the SSOT for which vendor does which work-type. An unknown
  // task-kind is an error, never a silent default — same contract as the router,
  // where an unknown TaskKind is a compile error.
  const row = readSlots(policy, taskKind);
  const fallback = row.fallback ?? "";
  if (row.slots.length === 0) {
    e(`no policy row for task-kind '${taskKind}'`);
    e(`known rows: ${row.known}`);
    return 2;
  }

  let slots: Slot[] = [];
  for (const slot of row.slots) {
    if (isAgentVendor(slot.vendor)) slots.push({ ...slot, vendor: slot.vendor });
    else e(`unsupported vendor '${slot.vendor}' in the '${taskKind}' chain`);
  }
  // Both rows judge someone's artifact: neither runs on its writer's vendor.
  if (taskKind === "adversarial-review" || taskKind === "judgment") {
    const provenance = reviewAuthorVendors();
    if ("error" in provenance) {
      e(provenance.error);
      return 2;
    }
    const authors = provenance.authors;
    for (const slot of slots) {
      if (authors.includes(slot.vendor)) e(`excluded ${slot.vendor}/${slot.model}: artifact author`);
    }
    slots = filterChainForExclusions(slots, authors);
    if (slots.length === 0) {
      e("no eligible reviewer remains after excluding artifact authors");
      // Contextium: the row's fresh-context fallback, as for a chain whose
      // vendors are all unavailable (below).
      if (fallback === "fresh-context") {
        e(`no independent vendor for '${taskKind}' — fall back to a fresh-context review, NOT independent (the row's fallback)`);
        return 3;
      }
      return 1;
    }
  }

  if (reviewer !== undefined) {
    const requested = taskKind === "adversarial-review" ? slots.filter((slot) => slot.vendor === reviewer) : [];
    if (requested.length === 0) {
      e(`requested reviewer ${JSON.stringify(reviewer)} is not eligible for '${taskKind}'`);
      return 2;
    }
    slots = requested;
  }

  const secs = process.env.POLICY_CHAIN_SLOT_TIMEOUT_S || DEFAULT_REVIEW_SLOT_TIMEOUT_S;
  const out = `${tmp}/slot.out`;
  const slotPrompt = `${tmp}/prompt`;

  // The whole chain is read up front rather than streamed. The walk has to know
  // whether a NEXT slot exists before it names a failure: promising "trying next
  // slot" on a one-slot row is a diagnostic that lies about what happens next.
  for (let i = 0; i < slots.length; i++) {
    const { vendor, model, tracks } = slots[i];
    const next = i + 1 < slots.length ? " — trying next slot" : "";

    if (vendor === "claude" && taskKind !== "adversarial-review") {
      // The SPEC fidelity check uses judgment and owns its Claude dispatch.
      e(`chain for '${taskKind}' reached the claude slot (${model}) — dispatch the Claude agent instead`);
      return 3;
    }

    let bin: string;
    if (vendor === "codex") bin = process.env.CODEX_BIN || "codex";
    else if (vendor === "grok") bin = process.env.GROK_BIN || "grok";
    else bin = process.env.CLAUDE_BIN || "claude";

    // A slot's `tracks` names the exact model it runs. An EMPTY tracks runs the
    // CLI's own default model — the shipped table leaves it empty, so each
    // vendor runs whatever its user configured. A family that does not resolve
    // is refused rather than run as something else.

    if (!commandOnPath(bin) && !isExecutable(bin)) {
      e(`${vendor} CLI absent (${bin})${next}`);
      lastWasTimeout = false;
      continue;
    }

    // One guarded region per slot, from its scratch setup through banking. The
    // scratch folder, the slot's prompt copy and its answer all sit in the
    // shared temp folder, which another process can empty mid-run (a test that
    // removes its temp folder's parent takes every sibling with it). A
    // missing-file error raised while any of the walk's own files for this
    // slot is gone is a lost slot — a failed slot, and the next reviewer is
    // asked. The walk asks the filesystem about the files it made, never the
    // error's path, since a path can be spelled many ways (`..`, a symlink,
    // `./`, a relative TMPDIR). A missing file while every one of them is
    // still in place is someone else's, and propagates, as any other error.
    const own: string[] = [tmp, slotPrompt];
    let banked: Buffer | undefined;
    try {
      mkdirSync(tmp, { recursive: true });
      writeFileSync(slotPrompt, promptBytes);

      const res = tracks === "" ? { ok: true, pin: "", stderr: "" } : resolveModel(vendor, tracks, bin);
      if (tracks !== "" && (!res.ok || res.pin === "")) {
        const why = Buffer.from(res.stderr).subarray(-300).toString("utf8").replace(/\n+$/, "");
        e(`${vendor} slot (${model}) could not resolve ${tracks}: ${why} — refusing to run the CLI default${next}`);
        lastWasTimeout = false;
        continue;
      }
      const pin = res.pin;

      writeFileSync(out, "");
      writeFileSync(`${tmp}/slot.err`, "");
      own.push(out, `${tmp}/slot.err`);
      // The vendor CLI runs its harness's end-of-turn hooks in the caller's
      // worktree; this marker tells .agents/skills/close/scripts/end-of-turn.ts the turn
      // is a reviewer's, not the session's (otherwise a SPEC audit's answer
      // comes back as "run /close"). Set for the slot only, restored after it.
      const priorSlot = process.env.WORKBENCH_REVIEW_SLOT;
      process.env.WORKBENCH_REVIEW_SLOT = vendor;
      let rc: number;
      try {
        if (vendor === "codex") rc = runCodex(bin, slotPrompt, out, secs, pin, tmp);
        else if (vendor === "grok") {
          // Grok's raw output is the walk's own file while runGrok reads it;
          // runGrok renames or removes it before it returns.
          own.push(`${out}.grok-raw`);
          rc = runGrok(bin, slotPrompt, out, secs, pin, tmp, sink);
          own.pop();
        } else rc = runClaudeReview(slotPrompt, out, { bin, model: pin, timeoutS: secs }, { err: e });
      } finally {
        if (priorSlot === undefined) delete process.env.WORKBENCH_REVIEW_SLOT;
        else process.env.WORKBENCH_REVIEW_SLOT = priorSlot;
      }
      // Once the vendor has run, only the folder and the answer still matter.
      own.splice(0, own.length, tmp, out);

      if (rc === 0) {
        // Read once: the bytes the shape test passes are the bytes banked.
        const answer = readFileSync(out);
        // The shape test, between "the CLI exited 0" and "this slot answered" —
        // the only place a rejection still has a backup to fall through to.
        if (validator !== undefined) {
          const shapeTest = (): number => {
            if (typeof validator === "function") {
              const v = validator(out);
              writeFileSync(`${tmp}/validator.err`, v.stderr);
              return v.rc;
            }
            // stdout to /dev/null: this walk's answer stream is what the caller
            // parses, and a chatty validator would be read as findings.
            const errFd = openSync(`${tmp}/validator.err`, "w");
            try {
              const r = spawnSync(validator, [out], { stdio: ["inherit", "ignore", errFd] });
              return r.error ? 127 : (r.status ?? 128 + (r.signal === "SIGKILL" ? 9 : 15));
            } finally {
              closeSync(errFd);
            }
          };
          let vrc: number;
          try {
            vrc = shapeTest();
          } catch (x) {
            // A missing file under the shape test while the answer file is
            // gone may be the answer, or the test's own. The bytes were read
            // above, so put them back and run the test once more, only to tell
            // which: a missing file with the answer in place is the test's own,
            // and propagates; a test that now runs means the answer vanished
            // under it, a lost slot, and the next reviewer is asked.
            if ((x as NodeJS.ErrnoException)?.code !== "ENOENT" || existsSync(out)) throw x;
            mkdirSync(tmp, { recursive: true });
            writeFileSync(out, answer);
            shapeTest();
            e(`${vendor}'s working files were removed mid-run (${(x as NodeJS.ErrnoException).path})${next}`);
            lastWasTimeout = false;
            continue;
          }
          if (vrc !== 0) {
            let vreason = "";
            if (nonEmpty(`${tmp}/validator.err`)) {
              vreason = `: ${tailBytes(`${tmp}/validator.err`, 500).toString("utf8").replace(/\n/g, " ")}`;
            }
            e(`${vendor} answered in the wrong shape (validator exit ${vrc})${vreason}${next}`);
            lastWasTimeout = false;
            anySchemaReject = true;
            continue;
          }
        }
        banked = terminated(answer);
      } else {
        if (rc === 124) {
          e(`${vendor} timed out after ${secs}s${next}`);
          lastWasTimeout = true;
        } else {
          e(`${vendor} failed (exit ${rc})${next}`);
          lastWasTimeout = false;
        }
        // The vendor's own last words. Without this a quota lockout, an expired
        // auth, or a bad flag all read as a bare exit code, which takes a session
        // to diagnose.
        if (nonEmpty(`${tmp}/slot.err`)) {
          e(`${vendor} stderr (last 500B): ${tailBytes(`${tmp}/slot.err`, 500).toString("utf8").replace(/\n/g, " ")}`);
        }
      }
    } catch (x) {
      const lost = x as NodeJS.ErrnoException;
      if (lost?.code !== "ENOENT" || own.every((p) => existsSync(p))) throw x;
      e(`${vendor}'s working files were removed mid-run (${lost.path})${next}`);
      lastWasTimeout = false;
    }
    if (banked === undefined) continue;
    // Delivered outside the guard, and first, then claimed: the caller's output
    // is not the walk's file, so a failed delivery is never a lost slot, and it
    // must not leave an "answered:" line or POLICY_CHAIN_VENDOR behind it.
    if (outPath === "") sink.out(banked);
    else appendFileSync(outPath, banked);
    process.env.POLICY_CHAIN_VENDOR = vendor;
    process.env.POLICY_CHAIN_MODEL = model;
    e(`answered: ${vendor}/${model} (row '${taskKind}')`);
    return 0;
  }

  // A one-slot row prints no "trying next slot" line above, so this sentence is
  // the whole story for it. Named `or was unavailable` because an absent CLI and
  // a crashed one are both exhaustion from the caller's side.
  e(`every vendor in the '${taskKind}' chain failed or was unavailable (${slots.length} slot(s) tried)`);
  // Contextium: a review row marked `"fallback": "fresh-context"` does not end
  // in "unavailable" when no vendor could answer — most installs have one model
  // CLI, and no review at all is worse than a weaker one said plainly. It returns
  // 3, the code callers already treat as "dispatch your own fresh-context agent".
  // Vendors that were ALIVE but answered in the wrong shape (125, below) are not
  // unavailable, so they keep the re-ask path instead.
  if (!lastWasTimeout && !anySchemaReject && fallback === "fresh-context") {
    e(
      `no independent vendor for '${taskKind}' — fall back to a fresh-context review, NOT independent (the row's fallback)`,
    );
    return 3;
  }
  if (lastWasTimeout) return 124;
  // At least one slot was ALIVE and answered, and what it said was the wrong
  // shape. ANY such slot earns this code, not merely the last one: a caller's
  // re-ask re-walks the WHOLE chain, so a primary that narrated is recoverable
  // even when the backup behind it was dead. Keying on the last slot would have
  // withheld the re-ask in exactly that case — primary narrates, backup down —
  // which is the compound outage the re-ask is most needed for.
  if (anySchemaReject) return 125;
  return 1;
}

/**
 * Public entry point. Walks `taskKind`'s chain on `promptFile` and returns the
 * status in the header's table. The per-call scratch dir is removed on every
 * return path, and POLICY_CHAIN_VALIDATOR is gone from the environment
 * afterwards whatever happened.
 */
export function policyRunChain(taskKind: string, promptFile: string, opts: ChainOptions = {}): number {
  const sink: ChainSink = { ...defaultSink, ...opts.sink };
  // Strip the environment's validator while keeping its value. Left in
  // process.env it would reach every vendor CLI this walk spawns, and any
  // nested chain call.
  const envValidator = process.env.POLICY_CHAIN_VALIDATOR ?? "";
  delete process.env.POLICY_CHAIN_VALIDATOR;
  const validator: Validator | undefined = opts.validator ?? (envValidator !== "" ? envValidator : undefined);
  const outPath = opts.out ?? "";
  if (outPath !== "") writeFileSync(outPath, "");
  let tmp: string;
  try {
    tmp = mkdtempSync(join(tmpdir(), "policy-chain-"));
  } catch {
    sink.err("policy-chain: cannot create a scratch dir");
    return 2;
  }
  try {
    const rc = walk(taskKind, promptFile, validator, outPath, tmp, sink, opts.reviewer);
    // The caller's output file, emptied above, sits in the same temp folder a
    // wipe empties; a caller reads it on a failed walk too (spec-audit.ts's 125
    // diagnostic), so it is put back, empty, rather than left to crash that read.
    if (rc !== 0 && outPath !== "" && !existsSync(outPath)) {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, "");
    }
    return rc;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    // One gate's shape test must not survive into the next gate's run in the
    // same process — it would silently apply the wrong contract to the wrong
    // answer, which is harder to spot than no test at all.
    delete process.env.POLICY_CHAIN_VALIDATOR;
  }
}

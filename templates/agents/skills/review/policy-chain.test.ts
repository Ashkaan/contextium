// policy-chain.test.ts — one case per boundary row of the chain walker.
//
// Every case is driven by STUBS, never a live vendor, so the result never
// depends on anyone's quota or auth state — which is the whole point of testing
// a fallback path.
//
// Rows 13 (max diff), 15 (--fixture) and 16 (CODEX_REVIEW_REPO) are properties
// of the CALLER, not the walker — the helper never resolves a repo or budgets a
// diff. They are exercised through code-review.ts at the bottom of this file.
//
// policy-chain.ts is a LIBRARY, so this suite imports it (the library
// carve-out in check-scripts), exactly as its three callers do. The walk takes
// a sink for its two streams; the suite collects them instead of monkeypatching
// process.stdout. code-review.ts, a program, is spawned.
//
// The vendor stubs are small bash files: they stand in for the codex and grok
// CLIs, which are external binaries, not scripts of this repo.
//
// Run: node --test --experimental-strip-types .agents/skills/review/policy-chain.test.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
// node:sqlite through a child Node that has it (tests/sqlite-child.ts): on
// Node 22.5–22.12 it loads only behind a flag this suite cannot give itself.
import { DatabaseSync } from "../close/scripts/tests/sqlite-child.ts";
import { policyRunChain, spawnCapped, type Validator } from "./policy-chain.ts";
import { CHILD_LIMIT_MS } from "../../packages/test-limits/test-limits.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = spawnSync("git", ["-C", SCRIPT_DIR, "rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).stdout.replace(/\n+$/, "");

// The vendor stubs and the planted-bug fixture live beside this suite, under
// tests/. A missing folder does not resolve, and the fixture-backed cases FAIL
// loudly — which is correct. A silent skip would report a green suite for
// assertions that never ran.
const STUBS = `${SCRIPT_DIR}/tests/stubs`;

const TMP = mkdtempSync(join(tmpdir(), "policy-chain-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

// ── Fixtures ──────────────────────────────────────────────────────────
//
// A stand-in policy, so no case depends on the live table drifting.

const POLICY = `${TMP}/policy.json`;
writeFileSync(
  POLICY,
  `{
  "rows": {
    "adversarial-review": {
      "mode": "single",
      "chain": [{ "vendor": "codex", "model": "codex", "tracks": "gpt-{v}-sol" }, { "vendor": "grok", "model": "grok", "tracks": "grok-{v}" }]
    },
    "one-slot": {
      "mode": "no-backup",
      "chain": [{ "vendor": "grok", "model": "grok", "tracks": "grok-{v}" }]
    },
    "claude-tail": {
      "mode": "single",
      "chain": [{ "vendor": "codex", "model": "codex", "tracks": "gpt-{v}-sol" }, { "vendor": "claude", "model": "opus", "tracks": "opus[1m]" }]
    },
    "bogus-vendor": {
      "mode": "single",
      "chain": [{ "vendor": "nosuchvendor", "model": "x", "tracks": "x" }]
    },
    "unpinned": {
      "mode": "single",
      "chain": [{ "vendor": "codex", "model": "codex" }, { "vendor": "grok", "model": "grok", "tracks": "grok-{v}" }]
    },
    "unresolvable": {
      "mode": "single",
      "chain": [{ "vendor": "codex", "model": "codex", "tracks": "unresolvable-{v}" }, { "vendor": "grok", "model": "grok", "tracks": "grok-{v}" }]
    },
    "panel": {
      "mode": "panel",
      "voices": [{ "vendor": "codex", "model": "codex", "tracks": "gpt-{v}-sol" }, { "vendor": "grok", "model": "grok", "tracks": "grok-{v}" }]
    }
  }
}
`,
);

const PROMPT = `${TMP}/prompt.txt`;

function exe(path: string, body: string): void {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

// Model resolution reads a vendor's live catalog; these cases stub the vendor,
// so they stub the resolver too (POLICY_CHAIN_RESOLVER, policy-chain.ts). It
// resolves the fixture families the way a real catalog would and fails a
// family named `unresolvable-{v}`.
exe(
  `${TMP}/resolve-model.sh`,
  `#!/usr/bin/env bash
case "$2" in
  "gpt-{v}-sol") echo gpt-6-sol ;;
  "grok-{v}") echo grok-4.7 ;;
  unresolvable-*) echo "no $2 in the $1 catalog" >&2; exit 1 ;;
  *) echo "$2" ;;
esac
`,
);
process.env.POLICY_CHAIN_RESOLVER = `${TMP}/resolve-model.sh`;
writeFileSync(PROMPT, "review this artifact\n");

const EMPTY_PROMPT = `${TMP}/empty.txt`;
writeFileSync(EMPTY_PROMPT, "");

// Stubs the shared set does not cover: one that names itself so a stream can be
// attributed to a slot, one that records its argv, one that emits an
// unterminated final line.
function mkstub(path: string, body: string): void {
  exe(path, `#!/usr/bin/env bash\nset -uo pipefail\n${body}\n`);
}
// A path as one bash word, whatever the temp folder's name holds (a space, an
// apostrophe): every path a stub's source names goes through this.
function shq(s: string): string {
  return `'${s.replaceAll("'", "'\\''")}'`;
}
mkstub(`${TMP}/say-codex.sh`, 'echo "[must-fix] from codex"');
mkstub(`${TMP}/say-grok.sh`, 'printf "{\\"text\\":\\"[must-fix] from grok\\"}\\n"');
mkstub(
  `${TMP}/say-claude.sh`,
  `printf '%s\\n' "$@" > ${shq(`${TMP}/claude-argv.txt`)}; cat > ${shq(`${TMP}/claude-stdin.txt`)}; echo '{"type":"result","is_error":false,"result":"[must-fix] from claude"}'`,
);
mkstub(`${TMP}/record-args.sh`, `printf '%s\\n' "$@" > ${shq(`${TMP}/argv.txt`)}; echo '{"text":"ok"}'`);
mkstub(`${TMP}/no-trailing-newline.sh`, 'printf "[nit] last line with no newline"');
mkstub(`${TMP}/say-slot.sh`, 'echo "[must-fix] slot=$WORKBENCH_REVIEW_SLOT"');
mkstub(`${TMP}/echo-prompt-bytes.sh`, "wc -c < /dev/stdin");

process.env.POLICY_JSON = POLICY;
process.env.POLICY_CHAIN_SLOT_TIMEOUT_S = "5";
// Existing fixtures describe Claude-authored artifacts. Individual provenance
// cases below override or remove this explicitly.
process.env.POLICY_CHAIN_AUTHOR_VENDORS = "claude";
process.env.CLAUDE_BIN = `${TMP}/absent-claude`;
process.env.T3CODE_HOME = TMP;
process.env.HOME = TMP;
delete process.env.WORKBENCH_THREAD_ID;
delete process.env.POLICY_CHAIN_AUTHOR_THREAD_ID;

// run — calls the walk with `env` overlaid on process.env for the call only,
// and collects stdout and stderr separately so the "stdout carries vendor output
// ONLY" contract is assertable. Both are read the way `$(...)` read them in the
// bash suite: trailing newlines dropped.
interface Run {
  rc: number;
  out: string;
  err: string;
}
function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
function run(kind: string, prompt: string, env: Record<string, string | undefined> = {}, validator?: Validator): Run {
  const out: Buffer[] = [];
  const err: string[] = [];
  const rc = withEnv(env, () =>
    policyRunChain(kind, prompt, {
      validator,
      sink: {
        out: (c) => {
          out.push(Buffer.from(c));
        },
        err: (l) => {
          err.push(`${l}\n`);
        },
      },
    }),
  );
  return {
    rc,
    out: Buffer.concat(out).toString("utf8").replace(/\n+$/, ""),
    err: err.join("").replace(/\n+$/, ""),
  };
}

const count = (hay: string, needle: string): number => hay.split("\n").filter((l) => l.includes(needle)).length;

test("review excludes each artifact author, including a primary or backup author", () => {
  for (const [authors, answer] of [
    ["codex", "grok"],
    ["grok", "codex"],
    ["claude, codex", "grok"],
    ["gemini", "codex"],
    ["qwen", "codex"],
    ["human", "codex"],
  ]) {
    const r = run("adversarial-review", PROMPT, {
      POLICY_CHAIN_AUTHOR_VENDORS: authors,
      CODEX_BIN: `${TMP}/say-codex.sh`,
      GROK_BIN: `${TMP}/say-grok.sh`,
    });
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out, `[must-fix] from ${answer}`, `authors: ${authors}`);
  }
});

test("the review router replaces its excluded Codex author with read-only Claude after Grok fails", () => {
  const r = run(
    "adversarial-review",
    PROMPT,
    {
      POLICY_CHAIN_AUTHOR_VENDORS: "codex",
      CODEX_BIN: `${TMP}/say-codex.sh`,
      GROK_BIN: `${STUBS}/stub-fail.ts`,
      CLAUDE_BIN: `${TMP}/say-claude.sh`,
    },
    wantsFinding,
  );
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "[must-fix] from claude");
  assert.match(r.err, /excluded codex\/codex: artifact author/);
  assert.match(r.err, /grok failed.*trying next slot/);
  assert.match(r.err, /answered: claude\/opus/);
  // The stand-in pins no model: Claude Code runs the user's own default.
  assert.doesNotMatch(readFileSync(`${TMP}/claude-argv.txt`, "utf8"), /--model/);
  assert.match(readFileSync(`${TMP}/claude-argv.txt`, "utf8"), /--tools\nRead,Grep,Glob/);
  assert.equal(readFileSync(`${TMP}/claude-stdin.txt`, "utf8"), readFileSync(PROMPT, "utf8"));
});

test("review refuses missing, empty or unknown original-author provenance before invoking a vendor", () => {
  for (const authors of [undefined, "", " ", "openai", "claude,,codex", "claude,unknown"]) {
    const r = run("adversarial-review", PROMPT, {
      POLICY_CHAIN_AUTHOR_VENDORS: authors,
      CODEX_BIN: `${TMP}/say-codex.sh`,
      GROK_BIN: `${TMP}/say-grok.sh`,
    });
    assert.equal(r.rc, 2, `authors ${String(authors)}: ${r.err}`);
    assert.equal(r.out, "");
    assert.match(r.err, /POLICY_CHAIN_AUTHOR_VENDORS/);
    assert.doesNotMatch(r.err, /answered:/);
  }
});

test("exhausting eligible reviewers never falls back to an artifact author", () => {
  for (const authors of ["codex,claude", "codex,grok,claude"]) {
    const r = run("adversarial-review", PROMPT, {
      POLICY_CHAIN_AUTHOR_VENDORS: authors,
      CODEX_BIN: `${TMP}/say-codex.sh`,
      GROK_BIN: `${STUBS}/stub-fail.ts`,
      CLAUDE_BIN: `${TMP}/say-claude.sh`,
    });
    assert.equal(r.rc, 1, r.err);
    assert.equal(r.out, "");
    assert.match(r.err, /excluded.*author/);
    assert.doesNotMatch(r.err, /answered:/);
  }
});

test("non-review policy rows need no author metadata", () => {
  const r = run("one-slot", PROMPT, {
    POLICY_CHAIN_AUTHOR_VENDORS: undefined,
    GROK_BIN: `${TMP}/say-grok.sh`,
  });
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "[must-fix] from grok");
});

test("declared authors cannot omit the writing thread's recorded providers or relabel a model as human", () => {
  const t3 = join(TMP, "author-trace");
  mkdirSync(join(t3, "userdata"), { recursive: true });
  const db = new DatabaseSync(join(t3, "userdata/statev2.sqlite"));
  db.exec("create table orchestration_v2_projection_provider_sessions(thread_id text,provider text,driver text)");
  const insert = db.prepare("insert into orchestration_v2_projection_provider_sessions values (?,?,?)");
  insert.run("codex-writer", "codex_work", "codex");
  insert.run("claude-writer", "claude-work", null);
  insert.run("claude-writer", "claudeAgent", null);
  insert.run("mixed-writer", "codex", null);
  insert.run("mixed-writer", "grok", null);
  insert.run("unknown-writer", "unrecognized-model", null);
  db.exec("create table orchestration_v2_projection_runs(thread_id text,provider text,payload_json text)");
  db.prepare("insert into orchestration_v2_projection_runs values (?,?,?)").run(
    "qwen-writer",
    "local-qwen",
    JSON.stringify({ modelSelection: { model: "local-qwen/qwen3.8:27b" } }),
  );
  db.close();
  const base = { T3CODE_HOME: t3, CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` };
  for (const authors of ["human", "claude"]) {
    const r = run("adversarial-review", PROMPT, {
      ...base,
      POLICY_CHAIN_AUTHOR_THREAD_ID: "codex-writer",
      POLICY_CHAIN_AUTHOR_VENDORS: authors,
    });
    assert.equal(r.rc, 2, "a recorded Codex writer cannot be omitted");
    assert.match(r.err, /recorded.*codex/);
    assert.equal(r.out, "");
  }
  const codex = run("adversarial-review", PROMPT, {
    ...base,
    POLICY_CHAIN_AUTHOR_THREAD_ID: "codex-writer",
    POLICY_CHAIN_AUTHOR_VENDORS: "codex",
  });
  assert.equal(codex.rc, 0, codex.err);
  assert.equal(codex.out, "[must-fix] from grok");
  const claude = run("adversarial-review", PROMPT, {
    ...base,
    POLICY_CHAIN_AUTHOR_THREAD_ID: "claude-writer",
    POLICY_CHAIN_AUTHOR_VENDORS: "claude",
  });
  assert.equal(claude.rc, 0, claude.err);
  const mixed = run("adversarial-review", PROMPT, {
    ...base,
    POLICY_CHAIN_AUTHOR_THREAD_ID: "mixed-writer",
    POLICY_CHAIN_AUTHOR_VENDORS: "codex,grok",
    CLAUDE_BIN: `${TMP}/say-claude.sh`,
  });
  assert.equal(mixed.rc, 0, mixed.err);
  assert.equal(mixed.out, "[must-fix] from claude");
  const qwenAsHuman = run("adversarial-review", PROMPT, {
    ...base,
    POLICY_CHAIN_AUTHOR_THREAD_ID: "qwen-writer",
    POLICY_CHAIN_AUTHOR_VENDORS: "human",
  });
  assert.equal(qwenAsHuman.rc, 2, "a recorded Qwen writer cannot be relabelled human");
  assert.match(qwenAsHuman.err, /recorded.*qwen/);
  const qwen = run("adversarial-review", PROMPT, {
    ...base,
    POLICY_CHAIN_AUTHOR_THREAD_ID: "qwen-writer",
    POLICY_CHAIN_AUTHOR_VENDORS: "qwen",
  });
  assert.equal(qwen.rc, 0, qwen.err);
  assert.equal(qwen.out, "[must-fix] from codex");
  for (const id of ["unknown-writer", "missing-writer"]) {
    const bad = run("adversarial-review", PROMPT, {
      ...base,
      POLICY_CHAIN_AUTHOR_THREAD_ID: id,
      POLICY_CHAIN_AUTHOR_VENDORS: "claude",
    });
    assert.equal(bad.rc, 2, id);
    assert.equal(bad.out, "");
  }
});
const read = (p: string): string => (existsSync(p) ? readFileSync(p, "utf8").replace(/\n+$/, "") : "");
// The line just before / after an exact line — `grep -B1 -x` / `grep -A1 -x`.
function lineBefore(hay: string, exact: string): string {
  const lines = hay.split("\n");
  const i = lines.indexOf(exact);
  return i < 0 ? "" : i === 0 ? exact : (lines[i - 1] ?? "");
}
function lineAfter(hay: string, exact: string): string {
  const lines = hay.split("\n");
  const i = lines.indexOf(exact);
  return i < 0 ? "" : (lines[i + 1] ?? exact);
}
function has(name: string, needle: string, hay: string): void {
  assert.ok(hay.includes(needle), `${name} — missing '${needle}' in: ${hay}`);
}
function lacks(name: string, needle: string, hay: string): void {
  assert.ok(!hay.includes(needle), `${name} — unexpected '${needle}' in: ${hay}`);
}
function rcIs(name: string, expect: number, got: number | null): void {
  assert.equal(got, expect, `${name} — expected rc=${expect}, got rc=${got}`);
}
function eq(name: string, expect: string | number, got: string | number): void {
  assert.equal(got, expect, `${name} — expected '${expect}', got '${got}'`);
}

// Is `dir` outside every git checkout? The no-repo cases only mean something there.
function outsideAnyRepo(dir: string): boolean {
  return spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, stdio: "ignore" }).status !== 0;
}

test("1a — unknown task-kind", () => {
  const r = run("no-such-kind", PROMPT, { CODEX_BIN: `${TMP}/say-codex.sh` });
  rcIs("1a unknown task-kind", 2, r.rc);
  has("1a names the row", "no-such-kind", r.err);
  has("1a lists known rows", "known rows:", r.err);
});

test("2 — a one-slot row exhausts with no 'trying next slot'", () => {
  const r = run("one-slot", PROMPT, { GROK_BIN: `${STUBS}/stub-fail.ts` });
  rcIs("2 one-slot exhaustion", 1, r.rc);
  lacks("2 no next-slot line on a one-slot row", "trying next slot", r.err);
  has("2 exhaustion is named", "every vendor in the 'one-slot' chain failed", r.err);
});

test("the vendor CLI runs with WORKBENCH_REVIEW_SLOT naming it, so the session's end-of-turn hook lets its reply through", () => {
  const r = run("adversarial-review", PROMPT, { CODEX_BIN: `${TMP}/say-slot.sh`, WORKBENCH_REVIEW_SLOT: "" });
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "[must-fix] slot=codex");
});

test("3 — empty prompt file, before any vendor is invoked", () => {
  rmSync(`${TMP}/argv.txt`, { force: true });
  const r = run("adversarial-review", EMPTY_PROMPT, { CODEX_BIN: `${TMP}/record-args.sh` });
  rcIs("3 empty prompt", 2, r.rc);
  assert.ok(!existsSync(`${TMP}/argv.txt`), "3 a vendor was invoked on an empty prompt");
  // A prompt file that does not exist at all is the same class of caller error.
  const r2 = run("adversarial-review", `${TMP}/does-not-exist.txt`);
  rcIs("3b missing prompt file", 2, r2.rc);
});

test("4 — every slot fails; one stderr line per slot", () => {
  const r = run("adversarial-review", PROMPT, {
    CODEX_BIN: `${STUBS}/stub-fail.ts`,
    GROK_BIN: `${STUBS}/stub-fail.ts`,
  });
  rcIs("4 total exhaustion", 1, r.rc);
  eq("4 nothing on stdout", "", r.out);
  eq("4 one failure line per slot", 2, count(r.err, "failed (exit"));
  has("4 names codex", "codex failed", r.err);
  has("4 names grok", "grok failed", r.err);
  // Only the non-final slot promises a next one. A "trying next slot" on the LAST
  // slot is a diagnostic that lies about what happens next.
  eq("4 only the non-final slot promises a next", 1, count(r.err, "trying next slot"));
});

test("5 — first slot's CLI absent; the walk continues", () => {
  const r = run("adversarial-review", PROMPT, {
    CODEX_BIN: `${TMP}/nonexistent-binary`,
    GROK_BIN: `${TMP}/say-grok.sh`,
  });
  rcIs("5 absent primary falls through", 0, r.rc);
  has("5 absence is named", "codex CLI absent", r.err);
  has("5 grok answered", "answered: grok/grok", r.err);
  eq("5 grok's text reaches stdout", "[must-fix] from grok", r.out);
});

test("6 — first slot exits non-zero; the walk continues", () => {
  const r = run("adversarial-review", PROMPT, { CODEX_BIN: `${STUBS}/stub-fail.ts`, GROK_BIN: `${TMP}/say-grok.sh` });
  rcIs("6 failed primary falls through", 0, r.rc);
  has("6 failure reason carries the exit code", "codex failed (exit 3)", r.err);
});

test("7 — a timed-out slot falls through; all-timeout returns 124", () => {
  const a = run("adversarial-review", PROMPT, { CODEX_BIN: `${STUBS}/stub-hang.ts`, GROK_BIN: `${TMP}/say-grok.sh` });
  rcIs("7a hung primary falls through", 0, a.rc);
  has("7a timeout is named as a timeout", "codex timed out after 5s", a.err);

  const b = run("adversarial-review", PROMPT, {
    CODEX_BIN: `${STUBS}/stub-hang.ts`,
    GROK_BIN: `${STUBS}/stub-hang.ts`,
  });
  rcIs("7b every slot timed out", 124, b.rc);

  // A timeout followed by a plain failure is NOT 124 — the code reports the LAST
  // failure, so a caller cannot mistake a dead vendor for a slow one.
  const c = run("adversarial-review", PROMPT, {
    CODEX_BIN: `${STUBS}/stub-hang.ts`,
    GROK_BIN: `${STUBS}/stub-fail.ts`,
  });
  rcIs("7c timeout then failure is 1, not 124", 1, c.rc);
});

// The slot's wall clock holds against a vendor that ignores TERM, and against
// anything the vendor started: after the grace period both are KILLed, as a
// process group. TERM alone left the walk waiting on the first for as long as
// it chose to run, and the second running after the walk had moved on.
test("7d — a slot that ignores TERM is KILLed at the cap, with what it started", () => {
  const pidFile = `${TMP}/term-child.pid`;
  mkstub(
    `${TMP}/ignore-term.sh`,
    `bash -c 'trap "" TERM; printf "%s" $$ > "$1"; exec sleep 30' _ ${shq(pidFile)} &\ntrap '' TERM\nsleep 8`,
  );
  const start = Date.now();
  const r = run("adversarial-review", PROMPT, {
    CODEX_BIN: `${TMP}/ignore-term.sh`,
    GROK_BIN: `${TMP}/ignore-term.sh`,
    POLICY_CHAIN_SLOT_TIMEOUT_S: "1",
  });
  const elapsed = (Date.now() - start) / 1000;
  rcIs("7d every slot timed out", 124, r.rc);
  assert.ok(elapsed < 12, `a TERM-ignoring slot held the walk ${elapsed}s past two 1s caps`);
  const pid = Number(read(pidFile));
  let alive = true;
  try {
    process.kill(pid, 0);
  } catch {
    alive = false;
  }
  if (alive) process.kill(pid, "SIGKILL");
  assert.equal(alive, false, `a TERM-ignoring child of the slot (pid ${pid}) outlived the walk`);
});

// The cap holds until the captured streams close, not only until the command
// it started exits. A command that backgrounds a descendant and exits leaves
// that descendant holding the caller's pipe, and spawnSync waits for the pipe:
// the watchdog stood down on the leader's exit, so `sleep 3 &` held the caller
// three seconds and came back as a success, and a descendant that never exits
// held it forever.
// A descendant that LEFT the group (a new session) is out of the watchdog's reach, and
// it can hold the captured pipe after the group is empty. The call then returns
// only when that descendant lets go — past the cap — and it must still read as
// the timeout it was, never as the leader's exit 0.
test("7f — a descendant that left the group and held the pipe past the cap reads as 124", () => {
  const start = Date.now();
  // A detached child is a new session on Linux and macOS alike (there is no
  // setsid(1) on macOS); it inherits the pipes and exits after a second.
  // Held 300 ms past a 100 ms cap: an overrun too short for any start-up
  // allowance to hide, which is what an earlier fix measured by.
  const detach = "require('node:child_process').spawn('sleep', ['0.4'], { detached: true, stdio: 'inherit' }).unref()";
  const r = spawnCapped(100, process.execPath, ["-e", detach], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ms = Date.now() - start;
  assert.equal(r.status, 124, `a 100ms cap returned status ${r.status} after ${ms}ms`);
  assert.ok(ms < 1500, `the caller waited ${ms}ms on a pipe the watchdog no longer owns`);
});

test("7e — the cap outlives the leader: a descendant holding the stream is stopped at it", () => {
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const captured = { encoding: "utf8" as const, stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"] };

  const pidFile = `${TMP}/bg-sleep.pid`;
  let start = Date.now();
  const r = spawnCapped(100, "sh", ["-c", `sleep 3 & printf %s $! > ${shq(pidFile)}; exit 0`], captured);
  let ms = Date.now() - start;
  const pid = Number(read(pidFile));
  const left = alive(pid);
  if (left) process.kill(pid, "SIGKILL");
  assert.equal(r.status, 124, `a descendant outliving its leader past the cap: status ${r.status}, ${ms}ms`);
  assert.ok(ms < 2000, `a 100ms cap held the caller ${ms}ms`);
  assert.equal(left, false, `the backgrounded descendant (pid ${pid}) outlived the cap`);

  // Inside the cap nothing changes: the leader's own status, once what it
  // started has finished too.
  start = Date.now();
  const ok = spawnCapped(5000, "sh", ["-c", "sleep 0.2 & exit 3"], captured);
  ms = Date.now() - start;
  assert.equal(ok.status, 3, `a descendant finishing inside the cap changed the status to ${ok.status}`);
  assert.ok(ms < 2000, `a command done in 0.2s held the caller ${ms}ms`);

  // A descendant that left the process group is out of the watchdog's reach,
  // but not out of the caller's: the pipe it holds is closed at the backstop.
  const escPidFile = `${TMP}/escaped.pid`;
  const escaper = [
    `const c = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "inherit" });`,
    `require("node:fs").writeFileSync(${JSON.stringify(escPidFile)}, String(c.pid));`,
    "c.unref();",
  ].join("\n");
  start = Date.now();
  const esc = spawnCapped(100, process.execPath, ["-e", escaper], captured);
  ms = Date.now() - start;
  const escPid = Number(read(escPidFile));
  if (escPid > 0 && alive(escPid)) process.kill(escPid, "SIGKILL");
  assert.equal(esc.status, 124, `a descendant in its own group held the stream: status ${esc.status}, ${ms}ms`);
  assert.ok(ms < 10_000, `a descendant in its own group held the caller ${ms}ms`);
});

test("8 — the walk stops on first success; streams never concatenate", () => {
  const r = run("adversarial-review", PROMPT, { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` });
  rcIs("8 first slot answers", 0, r.rc);
  eq("8 only the first slot's output", "[must-fix] from codex", r.out);
  lacks("8 the second slot never ran", "from grok", r.out);
  has("8 answered line names codex", "answered: codex/codex", r.err);
});

test("9 — a slot exits 0 with an empty body: success here; the CALLER decides", () => {
  const r = run("adversarial-review", PROMPT, { CODEX_BIN: `${STUBS}/stub-empty.ts` });
  rcIs("9 empty-but-zero is not chain fallthrough", 0, r.rc);
  eq("9 stdout is empty", "", r.out);
});

test("10 — policy.json missing", () => {
  const r = run("adversarial-review", PROMPT, { POLICY_JSON: `${TMP}/absent.json` });
  rcIs("10 missing policy", 2, r.rc);
  has("10 says where the table ships", "it ships beside policy-chain.ts", r.err);
});

test("11 — the policy is read at CALL time, never cached", () => {
  // A stale policy.json is a real hazard (nothing regenerates it but a hand-run
  // regen-policy-json.ts --write), so the helper must never memoize the table: the
  // same process, asked twice, must see an edit made in between.
  const STALE = `${TMP}/stale.json`;
  writeFileSync(
    STALE,
    '{ "rows": { "adversarial-review": { "mode": "single", "chain": [{ "vendor": "codex", "model": "codex", "tracks": "gpt-{v}-sol" }] } } }\n',
  );
  const a = run("adversarial-review", PROMPT, { POLICY_JSON: STALE, CODEX_BIN: `${TMP}/say-codex.sh` });
  has("11 reads the row before the edit", "answered: codex/codex", a.err);
  writeFileSync(
    STALE,
    '{ "rows": { "adversarial-review": { "mode": "single", "chain": [{ "vendor": "grok", "model": "grok", "tracks": "grok-{v}" }] } } }\n',
  );
  const b = run("adversarial-review", PROMPT, { POLICY_JSON: STALE, GROK_BIN: `${TMP}/say-grok.sh` });
  has("11 sees the edited row in the same process", "answered: grok/grok", b.err);
});

test("12 — the chain reaches a claude slot", () => {
  const r = run("claude-tail", PROMPT, { CODEX_BIN: `${STUBS}/stub-fail.ts` });
  rcIs("12 claude slot returns 3", 3, r.rc);
  has("12 tells the caller to dispatch its agent", "dispatch the Claude agent instead", r.err);
});

test("a Claude CLI error envelope or a rejected review never approves the change", () => {
  const errorClaude = `${TMP}/error-claude.sh`;
  mkstub(errorClaude, `echo '{"type":"result","is_error":true,"subtype":"error_max_turns","result":"NO_FINDINGS"}'`);
  const env = { POLICY_CHAIN_AUTHOR_VENDORS: "codex,grok", CLAUDE_BIN: errorClaude };
  const errored = run("adversarial-review", PROMPT, env, wantsFinding);
  assert.equal(errored.rc, 1, errored.err);
  assert.equal(errored.out, "");
  assert.match(errored.err, /Claude did not answer \(error_max_turns\)/);

  mkstub(errorClaude, `echo '{"type":"result","is_error":true,"result":"Provider limit reached"}'; exit 1`);
  const nonzero = run("adversarial-review", PROMPT, env, wantsFinding);
  assert.equal(nonzero.rc, 1, nonzero.err);
  assert.equal(nonzero.out, "");
  assert.match(nonzero.err, /Provider limit reached/);

  const rejected = run("adversarial-review", PROMPT, { ...env, CLAUDE_BIN: `${TMP}/say-claude.sh` }, rejectAll);
  assert.equal(rejected.rc, 125, rejected.err);
  assert.equal(rejected.out, "");
  assert.match(rejected.err, /claude answered in the wrong shape/);
});

test("14 — a large prompt is piped, never placed on argv", () => {
  // ~256 KB, well past the point where argv dies "Argument list too long"
  // (exit 126).
  const BIG = `${TMP}/big-prompt.txt`;
  writeFileSync(BIG, randomBytes(262144).toString("base64").slice(0, 262144));
  const r = run("adversarial-review", BIG, { CODEX_BIN: `${TMP}/echo-prompt-bytes.sh` });
  rcIs("14 a 256KB prompt runs", 0, r.rc);
  assert.ok(Number(r.out.replace(/\s/g, "")) >= 262144, `14 the whole prompt did not reach the vendor: ${r.out}`);
});

test("16 — the helper resolves no repo of its own", (t) => {
  // Run with cwd outside any git checkout. A helper that shelled out to
  // `git rev-parse` for its policy path would die here; repo resolution stays
  // caller-owned.
  if (!outsideAnyRepo(TMP)) {
    t.skip(`${TMP} is inside a git checkout; skipping the no-repo case`);
    return;
  }
  const cwd = process.cwd();
  process.chdir(TMP);
  let r: Run;
  try {
    r = run("adversarial-review", PROMPT, { CODEX_BIN: `${TMP}/say-codex.sh` });
  } finally {
    process.chdir(cwd);
  }
  rcIs("16 works outside a git repo", 0, r.rc);
});

test("16b/16c — the table is the one shipped beside the script", () => {
  // No POLICY_JSON: the helper reads policy.json from its own folder, whatever
  // the caller's cwd, inside a repo or not. Run in a fresh node so nothing the
  // copy does can reach this suite.
  mkdirSync(`${TMP}/copy/a/b`, { recursive: true });
  mkdirSync(`${TMP}/copy/a/close/scripts`, { recursive: true });
  copyFileSync(join(SCRIPT_DIR, "policy-chain.ts"), `${TMP}/copy/a/b/policy-chain.ts`);
  // Its sibling imports, where they resolve from the copy.
  for (const f of ["t3-db.ts", "trunk.ts"])
    copyFileSync(join(SCRIPT_DIR, "../close/scripts", f), `${TMP}/copy/a/close/scripts/${f}`);
  mkdirSync(`${TMP}/copy/packages/cli-exit`, { recursive: true });
  copyFileSync(join(SCRIPT_DIR, "../../packages/cli-exit/cli-exit.ts"), `${TMP}/copy/packages/cli-exit/cli-exit.ts`);
  // t3-db.ts reads its thread times through the shared calendar check.
  mkdirSync(`${TMP}/copy/packages/calendar-day`, { recursive: true });
  copyFileSync(
    join(SCRIPT_DIR, "../../packages/calendar-day/calendar-day.ts"),
    `${TMP}/copy/packages/calendar-day/calendar-day.ts`,
  );
  const code = `const m = await import(${JSON.stringify(`${TMP}/copy/a/b/policy-chain.ts`)}); const p = m.policyChainPolicyPath(); if (p === null) process.exit(2); process.stdout.write(p + "\\n");`;
  const env = { ...process.env };
  delete env.POLICY_JSON;
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", code],
    {
      cwd: "/",
      env,
      encoding: "utf8",
    },
  );
  rcIs("16b resolves with no repo and no POLICY_JSON", 0, r.status);
  eq("16b the policy.json beside the script", `${TMP}/copy/a/b/policy.json`, r.stdout.replace(/\n+$/, ""));

  // The shipped table carries the rows every caller names, pins no model, and
  // keeps the panel as voices.
  const shipped = JSON.parse(readFileSync(join(SCRIPT_DIR, "policy.json"), "utf8")) as {
    rows: Record<string, { chain?: { tracks: string }[]; voices?: { tracks: string }[] }>;
  };
  eq(
    "16c shipped rows",
    "adversarial-review judgment panel repo-investigation",
    Object.keys(shipped.rows).sort().join(" "),
  );
  eq(
    "16c the shipped table pins no model",
    "",
    Object.values(shipped.rows)
      .flatMap((row) => row.chain ?? row.voices ?? [])
      .map((slot) => slot.tracks)
      .filter((t) => t !== "")
      .join(","),
  );
  eq(
    "16c the panel is voices, the reviews are chains",
    "voices chain chain chain",
    ["panel", "adversarial-review", "judgment", "repo-investigation"]
      .map((k) => (shipped.rows[k]?.voices ? "voices" : "chain"))
      .join(" "),
  );
});

test("17 — every vendor down at once: no false green anywhere", () => {
  const r = run("adversarial-review", PROMPT, {
    CODEX_BIN: `${TMP}/nonexistent-binary`,
    GROK_BIN: `${TMP}/nonexistent-binary`,
  });
  rcIs("17 all vendors absent", 1, r.rc);
  eq("17 nothing on stdout", "", r.out);
});

test("an unsupported vendor exhausts cleanly; a panel row reads through voices", () => {
  const r = run("bogus-vendor", PROMPT);
  rcIs("unsupported vendor exhausts", 1, r.rc);
  has("unsupported vendor is named", "unsupported vendor", r.err);
  const p = run("panel", PROMPT, { CODEX_BIN: `${TMP}/say-codex.sh` });
  rcIs("panel row resolves through voices", 0, p.rc);
});

// ── § 9 failure mode: the answer-only Grok invocation is allowlist-scoped ──
//
// It used to be denylist-scoped, and these rows used to assert the four denied
// names were present. They now assert the opposite, because the protection
// changed shape: this path runs under `bypassPermissions`, which
// ignores `--disallowed-tools` entirely, so a denied name appearing on the
// command line would be a claim of safety that is not enforced. What holds now
// is the allowlist, and it holds only while it is NON-EMPTY — `--tools ''` was
// measured granting a file write and a shell command, 2/2.
test("§ 9 — the answer-only grok invocation", () => {
  rmSync(`${TMP}/argv.txt`, { force: true });
  const r = run("one-slot", PROMPT, { GROK_BIN: `${TMP}/record-args.sh` });
  rcIs("answer-only case ran", 0, r.rc);
  const ARGV = read(`${TMP}/argv.txt`);
  has("grok answer-only run is allowlist-scoped", "--tools", ARGV);
  has("grok answer-only allowlist is non-empty", "list_dir", ARGV);
  lacks("grok answer-only run carries no unenforced denylist", "--disallowed-tools", ARGV);
  lacks("grok answer-only run does not allowlist a shell", "run_terminal_command", ARGV);
  lacks("grok answer-only run does not allowlist search_replace", "search_replace", ARGV);
  lacks("grok answer-only run does not allowlist spawn_subagent", "spawn_subagent", ARGV);
  // The mode is half the protection and half the fix; asserting the allowlist
  // without it would pass against a `dontAsk` run that cancels a quarter of the
  // time and enforces the allowlist not at all.
  has("grok answer-only run uses bypassPermissions", "bypassPermissions", ARGV);
  lacks("grok answer-only run never uses dontAsk", "dontAsk", ARGV);
  has("grok answer-only run takes no web hop", "--disable-web-search", ARGV);
  has("grok prompt arrives as a file, not argv", "--prompt-file", ARGV);
  // Grok CLI 1.0.0 truncates a large prompt and offloads it to a session file
  // unless told not to. Review and SPEC-audit prompts are exactly the large ones,
  // and a half-delivered prompt comes back as narration this script then reports
  // as a dead slot — so the flag is a correctness requirement, not a nicety.
  has("grok prompt is sent verbatim (1.0.0 truncates large prompts)", "--verbatim", ARGV);
  // When the table names a model, the CLI is told it.
  has("grok is told the slot's pinned model", "grok-4.7", ARGV);
  eq("and told it as -m", "-m", lineBefore(ARGV, "grok-4.7"));

  // --verbatim alone is not enough: 1.0.0's default system prompt makes it a
  // planning agent and its default effort resolves to xhigh, both of which
  // self-cancel on a large prompt (8/8). All three or none.
  has("grok run pins reasoning effort (default xhigh self-cancels)", "--reasoning-effort", ARGV);
  has("grok run overrides the agent system prompt", "--system-prompt-override", ARGV);
  lacks("grok prompt text is not on argv", "review this artifact", ARGV);
  // Without --verbatim the CLI truncates a large --prompt-file and offloads the
  // remainder to a file, forcing an agent loop whose narration lands in `.text`.
  // On this path that means a review returning first-turn narration and no
  // findings, which reads exactly like a clean pass.
  has("grok run sends the prompt verbatim", "--verbatim", ARGV);
  // Planning off on every grok call: the CLI's own --no-plan.
  has("grok run disables plan mode", "--no-plan", ARGV);
});

// ── The repo-reading Grok invocation (code review, SPEC audit) ─────────
//
// Off `dontAsk` too: that mode cancels repo-reading agent runs, and runs that
// call no tool at all, so no Grok path keeps it. The allowlist is the caller's and must
// arrive intact — under bypassPermissions it is the only scoping enforced.
test("the repo-reading grok invocation, and the pinned models", () => {
  rmSync(`${TMP}/argv.txt`, { force: true });
  const r = run("one-slot", PROMPT, {
    POLICY_CHAIN_GROK_TOOLS: "read_file,list_dir,grep",
    GROK_BIN: `${TMP}/record-args.sh`,
  });
  rcIs("repo-reading case ran", 0, r.rc);
  let ARGV = read(`${TMP}/argv.txt`);
  has("grok repo-reading run uses bypassPermissions", "bypassPermissions", ARGV);
  lacks("grok repo-reading run never uses dontAsk", "dontAsk", ARGV);
  eq("grok repo-reading run carries the caller's allowlist", "read_file,list_dir,grep", lineAfter(ARGV, "--tools"));
  lacks("grok repo-reading run carries no unenforced denylist", "--disallowed-tools", ARGV);
  has("grok repo-reading run takes no web hop", "--disable-web-search", ARGV);

  rmSync(`${TMP}/argv.txt`, { force: true });
  run("adversarial-review", PROMPT, { CODEX_BIN: `${TMP}/record-args.sh` });
  ARGV = read(`${TMP}/argv.txt`);
  eq("codex is told the slot's pinned model as -m", "-m", lineBefore(ARGV, "gpt-6-sol"));
});

test("an unpinned slot runs the CLI default; an unresolvable one is refused", () => {
  // A slot with no pin runs the CLI's own default model: no -m at all.
  rmSync(`${TMP}/argv.txt`, { force: true });
  const a = run("unpinned", PROMPT, { CODEX_BIN: `${TMP}/record-args.sh`, GROK_BIN: `${TMP}/say-grok.sh` });
  rcIs("an unpinned slot runs", 0, a.rc);
  const ARGV = read(`${TMP}/argv.txt`);
  has("the unpinned codex slot ran", "exec", ARGV);
  lacks("and was given no model flag", "-m", ARGV);

  // A family that does not resolve is refused: named, not run, and the chain
  // walks on.
  rmSync(`${TMP}/argv.txt`, { force: true });
  const b = run("unresolvable", PROMPT, { CODEX_BIN: `${TMP}/record-args.sh`, GROK_BIN: `${TMP}/say-grok.sh` });
  rcIs("an unresolvable family does not end the chain", 0, b.rc);
  has("the unresolvable family is named", "could not resolve unresolvable-{v}", b.err);
  eq("its backup answered", "[must-fix] from grok", b.out);
  assert.ok(!existsSync(`${TMP}/argv.txt`), "the unresolvable codex slot was run anyway");
});

test("the DEFAULT resolver has no catalog: an exact id passes, a family is refused", () => {
  const EXACT = `${TMP}/exact.json`;
  writeFileSync(
    EXACT,
    `{ "rows": {
  "exact": { "mode": "single", "chain": [{ "vendor": "codex", "model": "codex", "tracks": "gpt-6-sol" }] },
  "family": { "mode": "single", "chain": [{ "vendor": "codex", "model": "codex", "tracks": "gpt-{v}-sol" }, { "vendor": "grok", "model": "grok", "tracks": "" }] }
} }
`,
  );
  rmSync(`${TMP}/argv.txt`, { force: true });
  run("exact", PROMPT, { POLICY_JSON: EXACT, POLICY_CHAIN_RESOLVER: "", CODEX_BIN: `${TMP}/record-args.sh` });
  eq("the default resolver passes an exact id as -m", "-m", lineBefore(read(`${TMP}/argv.txt`), "gpt-6-sol"));
  rmSync(`${TMP}/argv.txt`, { force: true });
  const r = run("family", PROMPT, {
    POLICY_JSON: EXACT,
    POLICY_CHAIN_RESOLVER: "",
    CODEX_BIN: `${TMP}/record-args.sh`,
    GROK_BIN: `${TMP}/say-grok.sh`,
  });
  has("the default resolver refuses a family", "needs a resolver", r.err);
  eq("and the chain walks on", "[must-fix] from grok", r.out);
  assert.ok(!existsSync(`${TMP}/argv.txt`), "the family codex slot was run anyway");
});

test("Contextium: excluding every author on a fallback row falls back, NOT independent", () => {
  // The row's fresh-context fallback covers a chain the author exclusion
  // emptied, exactly as it covers one whose vendors are all unavailable; a row
  // without the mark keeps the plain exhaustion the case above asserts.
  const FB = `${TMP}/fallback-authors.json`;
  writeFileSync(
    FB,
    `{ "rows": {
  "adversarial-review": { "mode": "single", "fallback": "fresh-context", "chain": [{ "vendor": "codex", "model": "codex", "tracks": "" }, { "vendor": "grok", "model": "grok", "tracks": "" }] }
} }
`,
  );
  const r = run("adversarial-review", PROMPT, {
    POLICY_JSON: FB,
    POLICY_CHAIN_AUTHOR_VENDORS: "codex,grok",
    CODEX_BIN: `${TMP}/say-codex.sh`,
    GROK_BIN: `${TMP}/say-grok.sh`,
  });
  rcIs("every slot an author, fallback row: 3", 3, r.rc);
  eq("…and no author answered", "", r.out);
  has("…and it says the review is NOT independent", "fresh-context review, NOT independent", r.err);
  const one = run("adversarial-review", PROMPT, {
    POLICY_JSON: FB,
    POLICY_CHAIN_AUTHOR_VENDORS: "codex",
    CODEX_BIN: `${TMP}/say-codex.sh`,
    GROK_BIN: `${TMP}/say-grok.sh`,
  });
  eq("one author excluded: the other vendor reviews", "[must-fix] from grok", one.out);
});

test("Contextium: a review row with every vendor unavailable falls back", () => {
  // A row marked `"fallback": "fresh-context"` returns 3 — the caller dispatches
  // a fresh-context agent of its own and records it as NOT independent — instead
  // of the plain exhaustion a row without the mark keeps.
  const FB = `${TMP}/fallback.json`;
  writeFileSync(
    FB,
    `{ "rows": {
  "fb": { "mode": "single", "fallback": "fresh-context", "chain": [{ "vendor": "codex", "model": "codex", "tracks": "" }, { "vendor": "grok", "model": "grok", "tracks": "" }] },
  "nofb": { "mode": "single", "chain": [{ "vendor": "codex", "model": "codex", "tracks": "" }] }
} }
`,
  );
  let r = run("fb", PROMPT, {
    POLICY_JSON: FB,
    CODEX_BIN: `${TMP}/nonexistent-binary`,
    GROK_BIN: `${TMP}/nonexistent-binary`,
  });
  rcIs("fallback row, every vendor absent: 3", 3, r.rc);
  has("…and it says the review is NOT independent", "fresh-context review, NOT independent", r.err);
  r = run("fb", PROMPT, { POLICY_JSON: FB, CODEX_BIN: `${STUBS}/stub-fail.ts`, GROK_BIN: `${STUBS}/stub-fail.ts` });
  rcIs("fallback row, every vendor failing: 3", 3, r.rc);
  r = run("fb", PROMPT, { POLICY_JSON: FB, CODEX_BIN: `${STUBS}/stub-hang.ts`, GROK_BIN: `${STUBS}/stub-hang.ts` });
  rcIs("fallback row, every vendor timing out preserves 124", 124, r.rc);
  r = run(
    "fb",
    PROMPT,
    { POLICY_JSON: FB, CODEX_BIN: `${TMP}/say-prose.sh`, GROK_BIN: `${TMP}/say-prose.sh` },
    wantsFinding,
  );
  rcIs("fallback row, vendors alive but wrong-shaped: still 125", 125, r.rc);
  r = run("fb", PROMPT, { POLICY_JSON: FB, CODEX_BIN: `${TMP}/say-codex.sh` });
  rcIs("fallback row, a vendor answers: 0", 0, r.rc);
  r = run("nofb", PROMPT, { POLICY_JSON: FB, CODEX_BIN: `${TMP}/nonexistent-binary` });
  rcIs("a row without the mark keeps plain exhaustion", 1, r.rc);
  const shipped = JSON.parse(readFileSync(join(SCRIPT_DIR, "policy.json"), "utf8")) as {
    rows: Record<string, { fallback?: string }>;
  };
  eq(
    "the shipped review rows carry the mark; panel and investigation do not",
    "adversarial-review judgment",
    Object.entries(shipped.rows)
      .filter(([, row]) => row.fallback === "fresh-context")
      .map(([k]) => k)
      .join(" "),
  );
});

test("a slot is capped even with no `timeout` on PATH (stock macOS)", () => {
  // The walk's clock is its own, so a PATH holding no coreutils `timeout` still
  // ends a hang in 124. PATH keeps only what the stubs need to start.
  const NOTIMEOUT = `${TMP}/notimeout`;
  mkdirSync(NOTIMEOUT, { recursive: true });
  for (const b of ["bash", "env", "cat", "sleep"]) {
    const w = spawnSync("bash", ["-c", `command -v ${b}`], { encoding: "utf8" }).stdout.trim();
    if (w.startsWith("/") && !existsSync(`${NOTIMEOUT}/${b}`)) symlinkSync(w, `${NOTIMEOUT}/${b}`);
  }
  symlinkSync(process.execPath, `${NOTIMEOUT}/node`);
  const r = run("adversarial-review", PROMPT, {
    PATH: NOTIMEOUT,
    POLICY_CHAIN_SLOT_TIMEOUT_S: "2",
    CODEX_BIN: `${STUBS}/stub-hang.ts`,
    GROK_BIN: `${STUBS}/stub-hang.ts`,
  });
  rcIs("no timeout binary: a hang still ends in 124", 124, r.rc);
  has("no timeout binary: the hang is named as a timeout", "codex timed out after 2s", r.err);
});

test("a vendor's unterminated final line still reaches the caller", () => {
  // Every caller parses stdout line by line, and a `while read` parse drops a
  // final line that has no newline — silently losing the last finding of a
  // review. Read the raw stream here, not the trimmed one, and take the last
  // COMPLETE line.
  const chunks: Buffer[] = [];
  withEnv({ CODEX_BIN: `${TMP}/no-trailing-newline.sh` }, () =>
    policyRunChain("adversarial-review", PROMPT, {
      sink: { out: (c) => chunks.push(Buffer.from(c)), err: () => {} },
    }),
  );
  const complete = Buffer.concat(chunks).toString("utf8").split("\n");
  complete.pop();
  eq(
    "an unterminated last line survives a read loop",
    "[nit] last line with no newline",
    complete[complete.length - 1] ?? "",
  );
});

// ── The shape test: a wrong-shaped answer is a FAILED slot ────────────
//
// A slot used to be banked on `rc == 0` alone, so a vendor that answered with
// prose instead of the findings the caller asked for spent the whole chain —
// both callers parse afterwards, outside the walk, where a rejection can no
// longer reach the untried backup.

// Accepts only output carrying a finding line, which is the shape both reviewer
// gates actually need. Written as a FUNCTION because that is the shape the real
// callers use.
const wantsFinding: Validator = (f) => ({ rc: /^\[/m.test(readFileSync(f, "utf8")) ? 0 : 1, stderr: "" });
const rejectAll: Validator = () => ({ rc: 1, stderr: "nothing here looks like a review\n" });
// A command validator that prints to stdout, both verdicts: the walk must
// throw that stream away.
exe(`${TMP}/chatty-reject.sh`, "#!/usr/bin/env bash\necho STDOUT-FROM-VALIDATOR\nexit 1\n");
exe(`${TMP}/chatty-accept.sh`, "#!/usr/bin/env bash\necho STDOUT-FROM-VALIDATOR\nexit 0\n");
mkstub(`${TMP}/say-prose.sh`, 'echo "Sure, I can help you review that."');

test("the shape test", () => {
  // Unset → today's behavior, byte for byte.
  let r = run("adversarial-review", PROMPT, { CODEX_BIN: `${TMP}/say-codex.sh` });
  rcIs("validator unset changes nothing", 0, r.rc);
  eq("validator unset returns the answer", "[must-fix] from codex", r.out);

  // Slot 1 answers in the wrong shape → the chain walks to slot 2.
  r = run(
    "adversarial-review",
    PROMPT,
    { CODEX_BIN: `${TMP}/say-prose.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
    wantsFinding,
  );
  rcIs("a wrong-shaped primary falls through", 0, r.rc);
  has("the rejection is named", "codex answered in the wrong shape", r.err);
  has("the backup answered", "answered: grok/grok", r.err);
  eq("the backup's answer reaches stdout", "[must-fix] from grok", r.out);

  // Every slot wrong-shaped → exhaustion, and 125 rather than a bare 1: every
  // vendor was alive and answered, so a caller with its own re-ask should spend
  // it here. A dead chain (rc 1) has nobody left to ask and must not be re-walked.
  r = run(
    "adversarial-review",
    PROMPT,
    { CODEX_BIN: `${TMP}/say-prose.sh`, GROK_BIN: `${TMP}/say-prose.sh` },
    wantsFinding,
  );
  rcIs("every slot wrong-shaped exhausts as 125, not 1", 125, r.rc);
  eq("an exhausted-on-shape chain emits nothing", "", r.out);
  eq("one rejection line per slot", 2, count(r.err, "answered in the wrong shape"));
  has("exhaustion is still named", "every vendor in the 'adversarial-review' chain failed", r.err);

  // ...and a chain that exhausted for a NON-shape reason still returns 1, so the
  // two are actually distinguishable rather than both collapsing to "exhausted".
  r = run(
    "adversarial-review",
    PROMPT,
    { CODEX_BIN: `${STUBS}/stub-fail.ts`, GROK_BIN: `${STUBS}/stub-fail.ts` },
    wantsFinding,
  );
  rcIs("a dead chain is still a plain exhaustion", 1, r.rc);

  // A primary rejected on shape with a DEAD backup behind it still earns 125.
  // The re-ask re-walks the whole chain, so the narrating primary is recoverable
  // — and this compound case (primary narrates, backup down) is the one where the
  // re-ask matters most. Keying on the LAST slot would have withheld it here.
  r = run(
    "adversarial-review",
    PROMPT,
    { CODEX_BIN: `${TMP}/say-prose.sh`, GROK_BIN: `${STUBS}/stub-fail.ts` },
    wantsFinding,
  );
  rcIs("shape-then-dead still earns the re-ask", 125, r.rc);

  // A timeout still wins the classification: callers map 124 to its own fatal
  // message, and that must not change because a shape test is now in play.
  r = run(
    "adversarial-review",
    PROMPT,
    { CODEX_BIN: `${TMP}/say-prose.sh`, GROK_BIN: `${STUBS}/stub-hang.ts` },
    wantsFinding,
  );
  rcIs("a timeout still classifies as 124", 124, r.rc);

  // The validator's stderr is the reason, quoted into the diagnostic.
  r = run(
    "adversarial-review",
    PROMPT,
    { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
    rejectAll,
  );
  has("the validator's stderr becomes the reason", "nothing here looks like a review", r.err);

  // THE contract that protects the answer stream: a validator's stdout must never
  // reach the caller's, which is parsed as findings. Asserted on both verdicts —
  // an accepting validator is the sneakier of the two, because its noise would be
  // prepended to a REAL review rather than to nothing.
  r = run(
    "adversarial-review",
    PROMPT,
    { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
    `${TMP}/chatty-reject.sh`,
  );
  lacks("a rejecting validator's stdout stays out of the answer", "STDOUT-FROM-VALIDATOR", r.out);
  r = run("adversarial-review", PROMPT, { CODEX_BIN: `${TMP}/say-codex.sh` }, `${TMP}/chatty-accept.sh`);
  eq("an accepting validator's stdout stays out of the answer", "[must-fix] from codex", r.out);

  // An UNRUNNABLE validator is a caller error, and it is caught before any vendor
  // is invoked. Defaulting it to "accept" would silently reinstate the hole.
  rmSync(`${TMP}/argv.txt`, { force: true });
  r = run("adversarial-review", PROMPT, { CODEX_BIN: `${TMP}/record-args.sh` }, "_no_such_validator_anywhere");
  rcIs("an unrunnable validator is a caller error", 2, r.rc);
  has("it names the validator", "_no_such_validator_anywhere", r.err);
  assert.ok(!existsSync(`${TMP}/argv.txt`), "a vendor was invoked before the unrunnable validator was caught");
});

test("the environment's validator never survives the call, and never reaches a vendor", () => {
  // It must not bleed into the NEXT call in the same process — one gate's
  // contract applied to another gate's answer is worse than no contract at all.
  exe(`${TMP}/reject-all.sh`, '#!/usr/bin/env bash\necho "nothing here looks like a review" >&2\nexit 1\n');
  process.env.POLICY_CHAIN_VALIDATOR = `${TMP}/reject-all.sh`;
  withEnv({ CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` }, () =>
    policyRunChain("adversarial-review", PROMPT, { out: `${TMP}/bleed.out`, sink: { err: () => {} } }),
  );
  eq("the validator does not survive the call", "", process.env.POLICY_CHAIN_VALIDATOR ?? "");

  // ...so the next call is unvalidated, which is what "opt-in" means.
  const r = run("adversarial-review", PROMPT, { CODEX_BIN: `${TMP}/say-codex.sh` });
  rcIs("the next call runs unvalidated", 0, r.rc);
  eq("and returns its answer", "[must-fix] from codex", r.out);

  // Never passed on: a name left in the environment lands in the environment of
  // every vendor CLI the walk spawns, and in any nested call. Stripped even when
  // the CALLER exported it, because documenting "do not export this" does not
  // stop anyone.
  mkstub(`${TMP}/record-env.sh`, `env > ${shq(`${TMP}/env.txt`)}; printf '{"text":"[must-fix] ok"}\\n'`);
  exe(`${TMP}/wants-finding.sh`, "#!/usr/bin/env bash\ngrep -q '^\\[' \"$1\"\n");
  rmSync(`${TMP}/env.txt`, { force: true });
  process.env.POLICY_CHAIN_VALIDATOR = `${TMP}/wants-finding.sh`;
  const errs: string[] = [];
  withEnv({ GROK_BIN: `${TMP}/record-env.sh` }, () =>
    policyRunChain("one-slot", PROMPT, { out: `${TMP}/env-case.out`, sink: { err: (l) => errs.push(l) } }),
  );
  has("an exported validator still runs", "answered: grok/grok", errs.join("\n"));
  lacks("it is stripped from the vendor's environment", "POLICY_CHAIN_VALIDATOR", read(`${TMP}/env.txt`));
  eq("and it is gone afterwards", "", process.env.POLICY_CHAIN_VALIDATOR ?? "");

  // Belt and braces: nothing below this line may inherit a shape test. The
  // code-review.ts cases run it as a SUBPROCESS, which would see one.
  delete process.env.POLICY_CHAIN_VALIDATOR;
});

// ── A slot whose working files vanish mid-run ─────────────────────────
//
// A process that empties the shared temp folder while a reviewer runs (a test
// that removes its temp folder's parent, for one) used to make the walk throw
// ENOENT reading the answer — no verdict, though another reviewer stood behind it.
// Each case runs the walk with TMPDIR pointed at a fresh folder of its own, so
// the walk's scratch folder, the caller's prompt and (where named) the caller's
// output all live where a stub can wipe them. The wipe refuses any TMPDIR that
// is not one of these folders.

let lostSeq = 0;
const LOST_PROMPT = `review this artifact ${randomBytes(6).toString("hex")}\n`;
const WIPE = `case "$TMPDIR" in ${shq(TMP)}/lost-*) rm -rf "$TMPDIR"/* || exit 98 ;; *) echo "refusing to wipe $TMPDIR" >&2; exit 99 ;; esac`;
const GROK_REC = `${TMP}/grok-prompt.rec`;
const CLAUDE_REC = `${TMP}/claude-prompt.rec`;
const RAN = `${TMP}/lost-stub-ran`;
mkstub(`${TMP}/wipe-codex.sh`, `${WIPE}\necho "[must-fix] from codex"`);
mkstub(`${TMP}/wipe-grok.sh`, `${WIPE}\nprintf '{"text":"[must-fix] from grok"}\\n'`);
mkstub(
  `${TMP}/record-grok.sh`,
  `while [ $# -gt 0 ]; do [ "$1" = --prompt-file ] && cp "$2" ${shq(GROK_REC)}; shift; done\nprintf '{"text":"[must-fix] from grok"}\\n'`,
);
mkstub(
  `${TMP}/record-claude.sh`,
  `cat > ${shq(CLAUDE_REC)}\necho '{"type":"result","is_error":false,"result":"[must-fix] from claude"}'`,
);
mkstub(
  `${TMP}/wipe-resolver.sh`,
  `[ "$1" = codex ] && { ${WIPE}; }\ncase "$2" in "gpt-{v}-sol") echo gpt-6-sol ;; "grok-{v}") echo grok-4.7 ;; *) echo "$2" ;; esac`,
);
mkstub(
  `${TMP}/wipe-dir-codex.sh`,
  `case "$WIPE_DIR" in ${shq(TMP)}/own-out-*) rm -rf -- "$WIPE_DIR" || exit 98 ;; *) exit 99 ;; esac\necho "[must-fix] from codex"`,
);
mkstub(`${TMP}/mark-ran.sh`, `touch ${shq(RAN)}\necho "[must-fix] from codex"`);

interface LostRun {
  rc: number | undefined;
  thrown: NodeJS.ErrnoException | undefined;
  out: string;
  chunks: Buffer;
  err: string;
  outFile: string | undefined;
}
function runLost(
  kind: string,
  env: Record<string, string | undefined>,
  opts: { validator?: Validator; outFile?: string | true; removePrompt?: boolean; relativeTmp?: boolean } = {},
): LostRun {
  const dir = `${TMP}/lost-${++lostSeq}`;
  mkdirSync(dir);
  const prompt = `${dir}/prompt.txt`;
  writeFileSync(prompt, LOST_PROMPT);
  if (opts.removePrompt) rmSync(prompt);
  const outFile = opts.outFile === true ? `${dir}/raw-out.txt` : opts.outFile;
  const chunks: Buffer[] = [];
  const err: string[] = [];
  let rc: number | undefined;
  let thrown: NodeJS.ErrnoException | undefined;
  try {
    rc = withEnv({ ...env, TMPDIR: opts.relativeTmp ? relative(process.cwd(), dir) : dir }, () =>
      policyRunChain(kind, prompt, {
        validator: opts.validator,
        out: outFile,
        sink: { out: (c) => chunks.push(Buffer.from(c)), err: (l) => err.push(`${l}\n`) },
      }),
    );
  } catch (x) {
    thrown = x as NodeJS.ErrnoException;
  }
  const raw = Buffer.concat(chunks);
  return {
    rc,
    thrown,
    out: raw.toString("utf8").replace(/\n+$/, ""),
    chunks: raw,
    err: err.join("").replace(/\n+$/, ""),
    outFile,
  };
}
const lostLines = (err: string): string[] => err.split("\n").filter((l) => l.includes("removed mid-run"));

test("lost files (a) — Codex's answer is wiped mid-run; Grok answers on the original prompt (function validator)", () => {
  rmSync(GROK_REC, { force: true });
  const r = runLost(
    "adversarial-review",
    { CODEX_BIN: `${TMP}/wipe-codex.sh`, GROK_BIN: `${TMP}/record-grok.sh` },
    { validator: wantsFinding },
  );
  assert.equal(r.thrown, undefined, String(r.thrown?.stack));
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "[must-fix] from grok");
  assert.equal(existsSync(GROK_REC) ? readFileSync(GROK_REC, "utf8") : "<grok got no prompt>", LOST_PROMPT);
  const lost = lostLines(r.err);
  assert.equal(lost.length, 1, r.err);
  assert.match(lost[0], /codex's working files were removed mid-run \(.*\) — trying next slot$/);
  assert.match(r.err, /answered: grok\/grok/);
});

test("lost files (b) — the same with no validator: banking no longer throws", () => {
  rmSync(GROK_REC, { force: true });
  const r = runLost("adversarial-review", { CODEX_BIN: `${TMP}/wipe-codex.sh`, GROK_BIN: `${TMP}/record-grok.sh` });
  assert.equal(r.thrown, undefined, String(r.thrown?.stack));
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "[must-fix] from grok");
  assert.equal(existsSync(GROK_REC) ? readFileSync(GROK_REC, "utf8") : "<grok got no prompt>", LOST_PROMPT);
  assert.equal(lostLines(r.err).length, 1, r.err);
});

test("lost files (c) — Grok first wipes its raw answer; Claude answers on the original prompt", () => {
  rmSync(CLAUDE_REC, { force: true });
  const r = runLost(
    "adversarial-review",
    {
      POLICY_CHAIN_AUTHOR_VENDORS: "codex",
      CODEX_BIN: `${TMP}/say-codex.sh`,
      GROK_BIN: `${TMP}/wipe-grok.sh`,
      CLAUDE_BIN: `${TMP}/record-claude.sh`,
    },
    { validator: wantsFinding },
  );
  assert.equal(r.thrown, undefined, String(r.thrown?.stack));
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "[must-fix] from claude");
  assert.equal(existsSync(CLAUDE_REC) ? readFileSync(CLAUDE_REC, "utf8") : "<claude got no prompt>", LOST_PROMPT);
  const lost = lostLines(r.err);
  assert.equal(lost.length, 1, r.err);
  assert.match(lost[0], /grok's working files were removed mid-run .* — trying next slot$/);
});

test("lost files (d) — the scratch folder is wiped while Codex's model resolves; Grok answers", () => {
  const r = runLost("adversarial-review", {
    POLICY_CHAIN_RESOLVER: `${TMP}/wipe-resolver.sh`,
    CODEX_BIN: `${TMP}/say-codex.sh`,
    GROK_BIN: `${TMP}/say-grok.sh`,
  });
  assert.equal(r.thrown, undefined, String(r.thrown?.stack));
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "[must-fix] from grok");
  const lost = lostLines(r.err);
  assert.equal(lost.length, 1, r.err);
  assert.match(lost[0], /codex's working files were removed mid-run/);
});

test("lost files (e) — the only eligible slot loses its files: exhaustion, return 1, no throw", () => {
  const r = runLost("adversarial-review", {
    POLICY_CHAIN_AUTHOR_VENDORS: "grok,claude",
    CODEX_BIN: `${TMP}/wipe-codex.sh`,
  });
  assert.equal(r.thrown, undefined, String(r.thrown?.stack));
  assert.equal(r.rc, 1, r.err);
  assert.equal(r.out, "");
  const lost = lostLines(r.err);
  assert.equal(lost.length, 1, r.err);
  assert.doesNotMatch(lost[0], /trying next slot/);
  assert.match(r.err, /every vendor in the 'adversarial-review' chain failed or was unavailable/);
});

test("lost files (f) — a shape rejection, then a lost slot: 125, and the caller's output file exists, empty", () => {
  const r = runLost(
    "adversarial-review",
    { CODEX_BIN: `${STUBS}/stub-prose.ts`, GROK_BIN: `${TMP}/wipe-grok.sh` },
    { validator: wantsFinding, outFile: true },
  );
  assert.equal(r.thrown, undefined, String(r.thrown?.stack));
  assert.equal(r.rc, 125, r.err);
  assert.equal(lostLines(r.err).length, 1, r.err);
  assert.ok(r.outFile !== undefined && existsSync(r.outFile), "the caller's output file was recreated");
  assert.equal(readFileSync(r.outFile ?? "", "utf8"), "");
});

test("lost files (g) — the prompt is gone before the walk reads it: return 2, no vendor runs", () => {
  rmSync(RAN, { force: true });
  const r = runLost("adversarial-review", { CODEX_BIN: `${TMP}/mark-ran.sh` }, { removePrompt: true });
  assert.equal(r.thrown, undefined, String(r.thrown?.stack));
  assert.equal(r.rc, 2, r.err);
  assert.match(r.err, /prompt file not found/);
  assert.equal(existsSync(RAN), false, "no stub ran");
});

test("lost files (h) — a validator's own bug still throws out of the walk", () => {
  const r = runLost(
    "adversarial-review",
    { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
    {
      validator: () => {
        throw new Error("boom");
      },
    },
  );
  assert.equal(r.thrown?.message, "boom");
  assert.equal(lostLines(r.err).length, 0);
});

test("lost files (i) — a validator's own missing dependency (outside the scratch folder) still throws", () => {
  const dep = `${TMP}/no-such-validator-dependency.json`;
  const r = runLost(
    "adversarial-review",
    { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
    { validator: () => ({ rc: readFileSync(dep, "utf8") === "" ? 1 : 0, stderr: "" }) },
  );
  assert.equal(r.thrown?.code, "ENOENT");
  assert.equal(r.thrown?.path, dep);
  assert.equal(lostLines(r.err).length, 0);
  // The same dependency named through the scratch folder (`<scratch>/../x`) is
  // still outside it: the path is judged where it points, not how it is spelled.
  let viaScratch = "";
  const dotted = runLost(
    "adversarial-review",
    { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
    {
      validator: (f) => {
        viaScratch = `${dirname(f)}/../no-such-validator-dependency.json`;
        return { rc: readFileSync(viaScratch, "utf8") === "" ? 1 : 0, stderr: "" };
      },
    },
  );
  assert.equal(dotted.thrown?.code, "ENOENT", dotted.err);
  assert.equal(dotted.thrown?.path, viaScratch);
  assert.equal(lostLines(dotted.err).length, 0);
  // A `..` after a symlink: the path reads as inside the scratch folder once
  // normalised on paper, but the system follows the link first and looks
  // somewhere else. Still the validator's own missing file, never a lost slot.
  mkdirSync(`${TMP}/far/deep`, { recursive: true });
  if (!existsSync(`${TMP}/hop`)) symlinkSync(`${TMP}/far/deep`, `${TMP}/hop`);
  let viaLink = "";
  const linked = runLost(
    "adversarial-review",
    { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
    {
      validator: (f) => {
        const scratch = dirname(f);
        viaLink = `${TMP}/hop/../${basename(dirname(scratch))}/${basename(scratch)}/missing.json`;
        return { rc: readFileSync(viaLink, "utf8") === "" ? 1 : 0, stderr: "" };
      },
    },
  );
  assert.equal(linked.thrown?.code, "ENOENT", linked.err);
  assert.equal(linked.thrown?.path, viaLink);
  assert.equal(lostLines(linked.err).length, 0);
  // A link INSIDE the scratch folder that points outside it: a missing file
  // reached through it is not one of the walk's own files either.
  let throughLink = "";
  const inner = runLost(
    "adversarial-review",
    { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
    {
      validator: (f) => {
        const link = `${dirname(f)}/link`;
        if (!existsSync(link)) symlinkSync(`${TMP}/far/deep`, link);
        throughLink = `${link}/missing.json`;
        return { rc: readFileSync(throughLink, "utf8") === "" ? 1 : 0, stderr: "" };
      },
    },
  );
  assert.equal(inner.thrown?.code, "ENOENT", inner.err);
  assert.equal(inner.thrown?.path, throughLink);
  assert.equal(lostLines(inner.err).length, 0);
});

test("lost files (n) — the answer vanishes AND a failure of the caller's own: the caller's failure still throws", () => {
  // The validator's own missing dependency, while the answer file was also
  // removed under it: the walk puts the answer back and asks the validator
  // again, and the dependency's error, with the answer in place, is the
  // validator's own.
  const dep = `${TMP}/no-such-validator-dependency.json`;
  let wiped = false;
  const a = runLost(
    "adversarial-review",
    { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
    {
      validator: (f) => {
        if (!wiped) {
          wiped = true;
          rmSync(f);
        }
        return { rc: readFileSync(dep, "utf8") === "" ? 1 : 0, stderr: "" };
      },
    },
  );
  assert.equal(a.thrown?.code, "ENOENT", a.err);
  assert.equal(a.thrown?.path, dep);
  assert.equal(lostLines(a.err).length, 0);
  // Delivery to the caller's own output folder, removed while the answer
  // file was also gone: delivery is never a lost slot.
  const own = `${TMP}/own-out-${++lostSeq}`;
  mkdirSync(own);
  let gone = false;
  const b = runLost(
    "adversarial-review",
    { CODEX_BIN: `${TMP}/wipe-dir-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh`, WIPE_DIR: own },
    {
      outFile: `${own}/raw.txt`,
      validator: (f) => {
        if (!gone) {
          gone = true;
          rmSync(f);
        }
        return { rc: 0, stderr: "" };
      },
    },
  );
  assert.equal(b.thrown?.code, "ENOENT", b.err);
  assert.equal(b.thrown?.path, `${own}/raw.txt`);
  assert.doesNotMatch(b.err, /answered:/);
  assert.equal(lostLines(b.err).length, 0);
});

test("lost files (o) — the answer vanishes once, just before the validator opens it: a lost slot, and the backup answers", () => {
  let first = true;
  const r = runLost(
    "adversarial-review",
    { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
    {
      validator: (f) => {
        if (first) {
          first = false;
          rmSync(f);
        }
        return { rc: /^\[/m.test(readFileSync(f, "utf8")) ? 0 : 1, stderr: "" };
      },
    },
  );
  assert.equal(r.thrown, undefined, String(r.thrown?.stack));
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "[must-fix] from grok");
  const lost = lostLines(r.err);
  assert.equal(lost.length, 1, r.err);
  assert.match(lost[0], /codex's working files were removed mid-run/);
});

test("lost files (l) — the answer vanishes and the validator names it as <scratch>/./slot.out: still a lost slot", () => {
  const r = runLost(
    "adversarial-review",
    { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
    {
      validator: (f) => {
        if (/say-codex/.test(process.env.CODEX_BIN ?? "") && readFileSync(f, "utf8").includes("from codex")) {
          rmSync(f);
          readFileSync(`${dirname(f)}/./${basename(f)}`, "utf8");
        }
        return { rc: 0, stderr: "" };
      },
    },
  );
  assert.equal(r.thrown, undefined, String(r.thrown?.stack));
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "[must-fix] from grok");
  const lost = lostLines(r.err);
  assert.equal(lost.length, 1, r.err);
  assert.match(lost[0], /codex's working files were removed mid-run/);
});

test("lost files (m) — a relative temp folder: the walk's own vanished answer is a lost slot, however it is spelled", () => {
  // The answer is removed and then opened as the walk named it, and again
  // through its absolute spelling: either way the walk's own file is gone.
  for (const reopen of [(f: string) => f, (f: string) => resolve(f)]) {
    const r = runLost(
      "adversarial-review",
      { CODEX_BIN: `${TMP}/say-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh` },
      {
        relativeTmp: true,
        validator: (f) => {
          assert.ok(!isAbsolute(f), `the walk's scratch path is relative here: ${f}`);
          if (readFileSync(f, "utf8").includes("from codex")) {
            rmSync(f);
            readFileSync(reopen(f), "utf8");
          }
          return { rc: 0, stderr: "" };
        },
      },
    );
    assert.equal(r.thrown, undefined, String(r.thrown?.stack));
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out, "[must-fix] from grok");
    const lost = lostLines(r.err);
    assert.equal(lost.length, 1, r.err);
    assert.match(lost[0], /codex's working files were removed mid-run/);
  }
});

test("lost files (j) — the caller's own output folder removed: delivery throws, and nothing claims an answer", () => {
  const own = `${TMP}/own-out-${++lostSeq}`;
  mkdirSync(own);
  const r = runLost(
    "adversarial-review",
    { CODEX_BIN: `${TMP}/wipe-dir-codex.sh`, GROK_BIN: `${TMP}/say-grok.sh`, WIPE_DIR: own },
    { outFile: `${own}/raw.txt` },
  );
  assert.equal(r.thrown?.code, "ENOENT", r.err);
  assert.equal(r.thrown?.path, `${own}/raw.txt`);
  assert.doesNotMatch(r.err, /answered:/);
  assert.equal(lostLines(r.err).length, 0);
});

test("lost files (k) — the banked bytes keep the final-newline rule on both delivery paths", () => {
  const unterminated = "[nit] last line with no newline";
  const toSink = runLost("adversarial-review", { CODEX_BIN: `${TMP}/no-trailing-newline.sh` });
  assert.equal(toSink.rc, 0, toSink.err);
  assert.equal(toSink.chunks.toString("utf8"), `${unterminated}\n`);
  const toFile = runLost("adversarial-review", { CODEX_BIN: `${TMP}/no-trailing-newline.sh` }, { outFile: true });
  assert.equal(toFile.rc, 0, toFile.err);
  assert.equal(readFileSync(toFile.outFile ?? "", "utf8"), `${unterminated}\n`);
  const emptySink = runLost("adversarial-review", { CODEX_BIN: `${STUBS}/stub-empty.ts` });
  assert.equal(emptySink.rc, 0, emptySink.err);
  assert.equal(emptySink.chunks.length, 0);
  const emptyFile = runLost("adversarial-review", { CODEX_BIN: `${STUBS}/stub-empty.ts` }, { outFile: true });
  assert.equal(emptyFile.rc, 0, emptyFile.err);
  assert.equal(readFileSync(emptyFile.outFile ?? "", "utf8"), "");
});

test("Contextium: a fallback row whose every slot loses its files falls back", () => {
  // A lost slot is a failed slot, so a fresh-context row whose every reviewer
  // lost its working files ends in the row's fallback, not a stack trace. Each
  // slot is named lost first, so a stub that never ran cannot pass this.
  const FB = `${TMP}/fallback-lost.json`;
  writeFileSync(
    FB,
    `{ "rows": { "fb": { "mode": "single", "fallback": "fresh-context", "chain": [{ "vendor": "codex", "model": "codex", "tracks": "" }, { "vendor": "grok", "model": "grok", "tracks": "" }] } } }\n`,
  );
  const r = runLost("fb", { POLICY_JSON: FB, CODEX_BIN: `${TMP}/wipe-codex.sh`, GROK_BIN: `${TMP}/wipe-grok.sh` });
  assert.equal(r.thrown, undefined, String(r.thrown?.stack));
  const lost = lostLines(r.err);
  assert.equal(lost.length, 2, r.err);
  assert.match(lost[0], /codex's working files were removed mid-run/);
  assert.match(lost[1], /grok's working files were removed mid-run/);
  assert.equal(r.rc, 3, r.err);
  assert.match(r.err, /fresh-context review, NOT independent/);
});

// ── Caller-scoped rows, through code-review.ts ────────────────────────
//
// 13 (max diff refused, never truncated), 15 (--fixture), plus the § 5
// acceptance behaviors: fall-through on a dead primary, on a hung primary, and
// a hard failure on exhaustion. BOTH bins are stubbed in every case — overriding
// only CODEX_BIN would send the backup hop to a live grok, which is the opposite
// of deterministic.

const REVIEW = join(SCRIPT_DIR, "code-review.ts");
const FIXTURE = `${SCRIPT_DIR}/tests/fixtures/planted-bugs`;

function review(args: string[], env: Record<string, string> = {}): { rc: number | null; out: string; err: string } {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", REVIEW, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: CHILD_LIMIT_MS,
    maxBuffer: 1 << 26,
  });
  return { rc: r.status, out: r.stdout.replace(/\n+$/, ""), err: r.stderr };
}

test("code-review.ts: caller-scoped rows", () => {
  // 15 + acceptance 2 — dead primary, backup answers, fixture mode intact.
  let r = review(["--fixture", FIXTURE], { CODEX_BIN: `${STUBS}/stub-fail.ts`, GROK_BIN: `${STUBS}/stub-clean.ts` });
  rcIs("cr: dead primary falls through to the backup", 0, r.rc);
  has("cr: the fall-through is named on stderr", "trying next slot", r.err);
  has("cr: the answering vendor is named on stderr", "answered: grok", r.err);
  eq("cr: a clean review prints no findings", "", r.out);

  r = review(["--fixture", FIXTURE], {
    POLICY_CHAIN_AUTHOR_VENDORS: "codex",
    CODEX_BIN: `${TMP}/say-codex.sh`,
    GROK_BIN: `${STUBS}/stub-fail.ts`,
    CLAUDE_BIN: `${TMP}/say-claude.sh`,
  });
  rcIs("cr: an unavailable Grok backs up to Claude for Codex-authored work", 0, r.rc);
  has("cr: the Claude review's finding is returned", "[must-fix] from claude", r.out);
  has("cr: the Claude reviewer is attributed", "answered: claude/opus", r.err);

  // acceptance 3 — hung primary falls through (this used to be a hard 124).
  r = review(["--fixture", FIXTURE], {
    CODEX_BIN: `${STUBS}/stub-hang.ts`,
    GROK_BIN: `${STUBS}/stub-clean.ts`,
    POLICY_CHAIN_SLOT_TIMEOUT_S: "5",
  });
  rcIs("cr: hung primary falls through", 0, r.rc);

  // acceptance 4 — exhaustion is a failure, never a pass.
  r = review(["--fixture", FIXTURE], { CODEX_BIN: `${STUBS}/stub-fail.ts`, GROK_BIN: `${STUBS}/stub-fail.ts` });
  rcIs("cr: exhaustion fails", 1, r.rc);
  has("cr: exhaustion names the row", "every vendor in the 'adversarial-review' chain failed", r.err);

  // 9 — a slot that exits 0 with an empty body is NOT a clean review.
  r = review(["--fixture", FIXTURE], { CODEX_BIN: `${STUBS}/stub-empty.ts`, GROK_BIN: `${STUBS}/stub-empty.ts` });
  rcIs("cr: empty output with no sentinel is a FAILED review", 1, r.rc);

  // 9b — narration-only is RE-ASKED, not failed. A slot that exits 0 saying
  // only "I'll review the diff..." looks like success to the chain, so the walk
  // stops and the backup never runs; without the re-ask the caller gets a FAILED
  // review for work the vendor was willing to do.
  r = review(["--fixture", FIXTURE], {
    STUB_NARRATE_STATE: `${TMP}/narrate-state`,
    CODEX_BIN: `${STUBS}/stub-narrate-then-answer.ts`,
    GROK_BIN: `${STUBS}/stub-fail.ts`,
  });
  rcIs("cr: narration-only is re-asked, not failed", 0, r.rc);
  has("cr: the re-ask's findings reach stdout", "a real finding on the re-ask", r.out);
  has("cr: the re-ask is announced on stderr", "re-asking once", r.err);

  // 9c — the re-ask is ONE re-ask. A vendor that narrates twice is a failed
  // review, not an infinite retry loop on a vendor that will never answer.
  r = review(["--fixture", FIXTURE], { CODEX_BIN: `${STUBS}/stub-prose.ts`, GROK_BIN: `${STUBS}/stub-prose.ts` });
  rcIs("cr: narration on both attempts is a FAILED review", 1, r.rc);
  has("cr: the failure says both attempts were spent", "on two attempts", r.err);

  // 13 — a diff over the byte budget is REFUSED, not truncated.
  //
  // The range is SEARCHED, not spelled `HEAD~1 HEAD`. That spelling asserted
  // something about the repo's history rather than about the code: a session
  // whose last commit was empty — a trailer-only commit, say — got "the diff is
  // empty, nothing was reviewed" and this case failed for a reason with nothing
  // to do with the byte budget.
  const git = (...a: string[]) =>
    spawnSync("git", ["-C", REPO_ROOT, ...a], { encoding: "utf8" }).stdout.replace(/\n+$/, "");
  const head = git("rev-parse", "HEAD");
  let base = head;
  for (const c of git("rev-list", "--max-count=20", "HEAD").split("\n")) {
    if (git("diff", "--name-only", c, head) !== "") {
      base = c;
      break;
    }
  }
  r = review([base, head], {
    CODEX_BIN: `${STUBS}/stub-clean.ts`,
    GROK_BIN: `${STUBS}/stub-clean.ts`,
    CODEX_REVIEW_MAX_DIFF_BYTES: "10",
  });
  rcIs("cr: an over-budget diff is refused", 1, r.rc);
  has("cr: refusal says why", "Refusing rather than reviewing a truncated slice", r.err);

  // Contextium: every vendor unavailable on a fallback-marked row is exit 3,
  // and the message names the fresh-context reviewer and the line to record.
  const FBR = `${TMP}/fallback-review.json`;
  writeFileSync(
    FBR,
    '{ "rows": { "adversarial-review": { "mode": "single", "fallback": "fresh-context", "chain": [{ "vendor": "codex", "model": "codex", "tracks": "" }, { "vendor": "grok", "model": "grok", "tracks": "" }] } } }\n',
  );
  r = review(["--fixture", FIXTURE], {
    POLICY_JSON: FBR,
    CODEX_BIN: `${TMP}/nonexistent-binary`,
    GROK_BIN: `${TMP}/nonexistent-binary`,
  });
  rcIs("cr: no vendor available on a fallback row is exit 3", 3, r.rc);
  has("cr: it names the fresh-context reviewer", "implement-audit-reviewer", r.err);
  has("cr: it names the line to record", "claude-fallback (fresh context, NOT independent)", r.err);

  // 2 (caller-error half) — bad arity stays a caller error.
  r = review([]);
  rcIs("cr: bad arity is a caller error", 2, r.rc);
});

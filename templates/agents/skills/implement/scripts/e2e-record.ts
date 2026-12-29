#!/usr/bin/env -S node --experimental-strip-types
// e2e-record.ts — run one step of a spec's E2E walk, or record its capture,
// and keep what came back where validate.ts --phase report can read it.
// Done means proven: a walk nobody recorded is a walk nobody can check.
//
// WHY. /implement called the walk a hard gate, but nothing recorded it: a build
// that skipped the walk closed the same as one that ran it. This script runs
// each declared step and keeps what it printed, keyed on the exact source it
// ran against; validate.ts --phase report refuses a build whose declared steps
// lack a current passing record. Nothing here judges a step's outcome — it
// records what the command returned, or what the session said a capture shows.
//
// THE FORM — this file is its one owner; the tasks template points here. One
// fenced block whose info string is `e2e-walk`, in the spec folder's tasks.md,
// one step per line, split on its first two `|`:
//
//   ```e2e-walk
//   <id> | command | <shell command>        run in --repo under `set -euo pipefail`
//   <id> | evidence | <what it must show>   a file the session captured, judged by eye
//   ```
//
// <id> is [a-z0-9-]+, unique in the block. A second block, a block that never
// closes, or a command that pipes into a reader that stops early (grep -q,
// grep -m, head — live-checks.ts's rule, imported) is refused at parse.
//
// THE RECORD — <spec>/evidence/e2e/<id>.json; an evidence step also has
// <id>.start.json and its file at <id>.capture.<ext> (never the receipt's name).
// `tree` is `git write-tree` of --repo's working tree through a temporary
// index: read-tree HEAD, the spec folder's entries removed from that index,
// then the whole tree staged with the spec folder and git's own merge scratch
// files excluded (close/scripts/git-scratch.ts) — so writing or committing the
// records and the report never moves it, and any edit outside it does.
//
// An evidence capture is tied to its tree in two steps, the shape of the
// close's --live-start / --live-pass: `start` declares the path the capture
// will be written to (it must not exist yet) and records the tree and time;
// `capture` takes only that path, modified after the start, on an unmoved
// tree. A file copied into the declared path after the start still passes —
// what a capture shows is the session's word, recorded as its --saw.
//
// Usage:
//   e2e-record.ts run     --spec <dir> --repo <dir> <id> [--timeout <s>]   (default 600)
//   e2e-record.ts start   --spec <dir> --repo <dir> <id> --file <path>    (evidence: before capturing)
//   e2e-record.ts capture --spec <dir> --repo <dir> <id> --file <path> --saw "<what it shows>"
//   e2e-record.ts check   --spec <dir> --repo <dir>
//   e2e-record.ts tree    --spec <dir> --repo <dir>
// Exit: run → the step's own exit, the record written either way (124 timed out);
//       start/capture/tree → 0; check → 0 every step current and passed, 1 not;
//       2 usage, unknown id, wrong kind for the mode, malformed block, not a git
//       work tree, a start path that already exists or lies in the spec folder,
//       capture with no start or of another path, a file older than its start,
//       or a tree that moved since it.
//
// peers:
//   .agents/skills/implement/scripts/validate.ts            (--phase report runs `check`)
//   .agents/skills/implement/scripts/e2e-record.test.ts
//   .agents/skills/spec/references/templates/tasks.md       (points at the form)
//   .agents/skills/close/scripts/live-checks.ts             (the sibling form; liveCheckArgv, stopsEarly)
//   .agents/skills/review/code-review.ts                    (the temporary-index snapshot this mirrors)

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import { extname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";
import { stageAll } from "../../close/scripts/git-scratch.ts";
import { LIVE_CHECK_GRACE_S, liveCheckArgv, stopsEarly } from "../../close/scripts/live-checks.ts";

const OUTPUT_CAP = 64 * 1024;
const ID = /^[a-z0-9-]+$/;
const FORM = ".agents/skills/implement/scripts/e2e-record.ts";

export type Step = { id: string; kind: "command" | "evidence"; body: string; line: number };
export type Walk = { steps: Step[]; errors: string[]; found: boolean };

/** The one `e2e-walk` block of a tasks.md; `errors` carry `<line>: <why>`. */
export function parseWalk(text: string): Walk {
  const out: Walk = { steps: [], errors: [], found: false };
  const lines = text.split("\n");
  let inBlock = false;
  let blockStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const n = i + 1;
    if (!inBlock) {
      if (/^\s*```e2e-walk\s*$/.test(raw)) {
        if (out.found) out.errors.push(`${n}: a second e2e-walk block — a spec declares one walk`);
        out.found = true;
        inBlock = true;
        blockStart = n;
      }
      continue;
    }
    if (/^\s*```\s*$/.test(raw)) {
      inBlock = false;
      continue;
    }
    if (raw.trim() === "") continue;
    const a = raw.indexOf("|");
    const b = a < 0 ? -1 : raw.indexOf("|", a + 1);
    if (b < 0) {
      out.errors.push(`${n}: fewer than three fields — <id> | <kind> | <body>`);
      continue;
    }
    const id = raw.slice(0, a).trim();
    const kind = raw.slice(a + 1, b).trim();
    const body = raw.slice(b + 1).trim();
    if (!id || !kind || !body) {
      out.errors.push(`${n}: a blank field — <id> | <kind> | <body>`);
      continue;
    }
    if (!ID.test(id)) {
      out.errors.push(`${n}: id "${id}" is not [a-z0-9-]+`);
      continue;
    }
    if (kind !== "command" && kind !== "evidence") {
      out.errors.push(`${n}: unknown kind "${kind}" — command or evidence`);
      continue;
    }
    if (kind === "command" && stopsEarly(body)) {
      out.errors.push(
        `${n}: id "${id}" pipes into a reader that stops early (grep -q, grep -m, head), which fails under pipefail when the writer is still writing — capture first: P=$(…) && grep -q … <<<"$P"`,
      );
      continue;
    }
    if (out.steps.some((s) => s.id === id)) {
      out.errors.push(`${n}: id "${id}" is declared twice`);
      continue;
    }
    out.steps.push({ id, kind, body, line: n });
  }
  if (inBlock) out.errors.push(`${blockStart}: an e2e-walk block that never closes`);
  return out;
}

function gitIn(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** A folder of the repo in a message. */
const where = (dir: string): string => dir || "the repo root";

/** The repo's top level, real path, or null when --repo is not a git work tree. */
function topLevel(repo: string): string | null {
  const r = gitIn(repo, ["rev-parse", "--show-toplevel"]);
  if (r.error || r.status !== 0) return null;
  const top = r.stdout.trim();
  return top ? realpathSync(top) : null;
}

/** The folder a record's step ran in, from its repo's top. A record from before
 *  that was kept names only a full path, read while its repo is still there. */
function ranIn(r: Record<string, unknown>): string | null {
  if (typeof r.dir === "string") return r.dir;
  if (typeof r.cwd !== "string" || !existsSync(r.cwd)) return null;
  const top = topLevel(r.cwd);
  return top === null ? null : relative(top, realpathSync(r.cwd));
}

/** The repo's working tree as a tree SHA, the spec folder left out when it is inside. */
export function sourceTree(top: string, spec: string): string | null {
  const dir = mkdtempSync(join(tmpdir(), "e2e-tree-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
  const git = (args: string[]) => gitIn(top, args, env);
  try {
    if (git(["read-tree", "HEAD"]).status !== 0 && git(["read-tree", "--empty"]).status !== 0) return null;
    const rel = relative(top, spec);
    const inside = rel !== "" && within(top, spec);
    if (inside) {
      // read-tree HEAD put the spec folder's committed files in the index, and an
      // excluded add leaves them there: drop them, or committing the report
      // would move the key.
      if (git(["rm", "-r", "--cached", "--quiet", "--ignore-unmatch", "--", `:(literal)${rel}`]).status !== 0)
        return null;
    }
    const exclude = inside ? [`:(top,exclude,literal)${rel}`] : [];
    if (!stageAll(top, { index: env.GIT_INDEX_FILE, exclude })) return null;
    const w = git(["write-tree"]);
    return w.status === 0 ? w.stdout.trim() : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The capture a record names is a file still holding the bytes it was recorded with. */
function captureIntact(spec: string, r: Record<string, unknown>): boolean {
  if (typeof r.file !== "string" || !r.file || typeof r.sha !== "string") return false;
  const p = join(spec, r.file);
  try {
    if (!statSync(p).isFile()) return false;
    return createHash("sha256").update(readFileSync(p)).digest("hex") === r.sha;
  } catch {
    return false;
  }
}

/**
 * Run one step's `bash -c` as the leader of a process group of its own, so at
 * the limit the whole group is signalled — a server or sleep the step started
 * dies with it and the output pipes close — then KILLed LIVE_CHECK_GRACE_S
 * later (live-checks.ts's grace). No timeout(1): stock macOS has none.
 *
 * The step's stderr is joined to its stdout inside the shell (`exec 2>&1`), so
 * the record is one stream in the order it was written; a `$(…)` in the step
 * still captures stdout alone. Only the last OUTPUT_CAP bytes are held, however
 * much the step prints; the whole stream is echoed as it comes, as fast as it is read.
 */
export function runStep(
  script: string,
  cwd: string,
  timeoutS: number,
): Promise<{ code: number; timedOut: boolean; output: string; truncated: boolean }> {
  return new Promise((done) => {
    let held: Buffer[] = [];
    let heldBytes = 0;
    let seen = 0;
    const keep = (b: Buffer): void => {
      seen += b.length;
      held.push(b);
      heldBytes += b.length;
      if (heldBytes > 2 * OUTPUT_CAP) {
        const tail = Buffer.concat(held).subarray(-OUTPUT_CAP);
        held = [tail];
        heldBytes = tail.length;
      }
    };
    const tail = (): { output: string; truncated: boolean } => ({
      output: Buffer.concat(held).subarray(-OUTPUT_CAP).toString("utf8"),
      truncated: seen > OUTPUT_CAP,
    });
    const child = spawn("bash", ["-c", `exec 2>&1\n${script}`], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const group = (sig: NodeJS.Signals): void => {
      try {
        if (child.pid) process.kill(-child.pid, sig);
      } catch {
        // the group is already gone
      }
    };
    // Echo as it comes, but no faster than the reader takes it: a reader that
    // stops holds the step back rather than piling its output up in memory.
    const relay = (from: NodeJS.ReadableStream, to: NodeJS.WriteStream) => (b: Buffer) => {
      keep(b);
      if (!to.write(b)) {
        from.pause();
        to.once("drain", () => from.resume());
      }
    };
    child.stdout.on("data", relay(child.stdout, process.stdout));
    child.stderr.on("data", relay(child.stderr, process.stderr));
    // Timed out means the step, or a process it left in the background, was
    // still running at the limit; output still draining to a slow reader after
    // both ended is not the step's time.
    let timedOut = false;
    let exited = false;
    let kill: NodeJS.Timeout | undefined;
    child.on("exit", () => {
      exited = true;
    });
    const groupAlive = (): boolean => {
      try {
        return child.pid !== undefined && process.kill(-child.pid, 0);
      } catch {
        return false;
      }
    };
    const limit = setTimeout(() => {
      if (exited && !groupAlive()) return;
      timedOut = true;
      group("SIGTERM");
      kill = setTimeout(() => group("SIGKILL"), LIVE_CHECK_GRACE_S * 1000);
    }, timeoutS * 1000);
    child.on("error", (e) => {
      clearTimeout(limit);
      keep(Buffer.from(`${e.message}\n`));
      done({ code: 127, timedOut: false, ...tail() });
    });
    child.on("close", (code, signal) => {
      clearTimeout(limit);
      if (kill) clearTimeout(kill);
      if (timedOut) group("SIGKILL");
      // A signal is reported the way a shell reports it: 128 + its number.
      const bySignal = signal ? 128 + (osConstants.signals[signal] ?? 0) : 1;
      done({ code: code ?? bySignal, timedOut, ...tail() });
    });
  });
}

function readJson(p: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(readFileSync(p, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function writeJson(p: string, v: unknown): void {
  writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`);
}

function fail(msg: string): never {
  process.stderr.write(`e2e-record: ${msg}\n`);
  exit(2);
}

/** Is `p` the folder `dir` or inside it? */
function within(dir: string, p: string): boolean {
  const rel = relative(dir, p);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith("/"));
}

/** Resolve a path through its nearest existing ancestor, so a symlinked tmp dir compares equal. */
function realish(p: string): string {
  const abs = resolve(p);
  let head = abs;
  const tail: string[] = [];
  while (!existsSync(head)) {
    const up = resolve(head, "..");
    if (up === head) return abs;
    tail.unshift(head.slice(up.length).replace(/^\//, ""));
    head = up;
  }
  return join(realpathSync(head), ...tail);
}

async function main(): Promise<void> {
  const [mode = "", ...rest] = process.argv.slice(2);
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        spec: { type: "string" },
        repo: { type: "string" },
        file: { type: "string" },
        saw: { type: "string" },
        timeout: { type: "string" },
      },
    });
  } catch (e) {
    fail(`${e instanceof Error ? e.message : String(e)}`);
  }
  const values = parsed.values as Record<string, string | undefined>;
  const positionals = parsed.positionals;
  if (!["run", "start", "capture", "check", "tree"].includes(mode) || !values.spec || !values.repo) {
    process.stderr.write("usage: e2e-record.ts run|start|capture|check|tree --spec <dir> --repo <dir> [<id>] …\n");
    exit(2);
  }
  const repo = resolve(values.repo);
  if (!existsSync(repo)) fail(`--repo does not exist: ${repo}`);
  const top = topLevel(repo);
  if (top === null) fail(`--repo is not a git work tree: ${repo}`);
  // The folder a step runs in, from the repo's top: the tree is the whole repo's
  // from any of them.
  const dir = relative(top, realpathSync(repo));
  const spec = realish(values.spec);
  const tree = sourceTree(top, spec);
  if (tree === null) fail(`cannot read the source tree of ${repo}`);
  if (mode === "tree") {
    process.stdout.write(`${tree}\n`);
    exit(0);
  }

  const tasks = join(spec, "tasks.md");
  const walk = parseWalk(existsSync(tasks) ? readFileSync(tasks, "utf8") : "");
  if (walk.errors.length) {
    for (const e of walk.errors) process.stderr.write(`e2e-record: ${tasks}:${e}\n`);
    exit(2);
  }
  const outDir = join(spec, "evidence", "e2e");

  if (mode === "check") {
    if (!walk.found) {
      process.stdout.write(
        `FAIL: e2e (no e2e-walk block in ${tasks} — write one from the spec's test tasks; the form is ${FORM})\n`,
      );
      exit(1);
    }
    if (walk.steps.length === 0) {
      process.stdout.write("FAIL: e2e (the e2e-walk block declares no steps)\n");
      exit(1);
    }
    let bad = 0;
    for (const s of walk.steps) {
      const r = readJson(join(outDir, `${s.id}.json`));
      const st = s.kind === "evidence" ? readJson(join(outDir, `${s.id}.start.json`)) : null;
      const why =
        r === null
          ? "no record"
          : r.kind !== s.kind || r.body !== s.body
            ? "recorded a different step than the spec declares"
            : r.tree !== tree
              ? `recorded on ${String(r.tree).slice(0, 12)}, the tree is now ${tree.slice(0, 12)}`
              : s.kind === "command" && r.exit !== 0
                ? `last run exited ${String(r.exit)}`
                : s.kind === "command" && ranIn(r) === null
                  ? "recorded without the folder it ran in — run it again"
                  : s.kind === "command" && ranIn(r) !== dir
                    ? `last run in ${where(ranIn(r) ?? "")}, not in ${where(dir)}`
                    : st !== null && st.at !== r.startedAt
                      ? "started again and never captured"
                      : s.kind === "evidence" && (!String(r.saw ?? "").trim() || !captureIntact(spec, r))
                        ? "capture or its saw line is missing"
                        : "";
      if (why) {
        bad++;
        process.stdout.write(`FAIL: e2e ${s.id} (${why})\n`);
      }
    }
    if (bad === 0) process.stdout.write(`PASS: e2e (${walk.steps.length} step(s) recorded on ${tree.slice(0, 12)})\n`);
    exit(bad === 0 ? 0 : 1);
  }

  const id = positionals[0] ?? "";
  const step = walk.steps.find((s) => s.id === id);
  if (!step) fail(`no step "${id}" in the e2e-walk block of ${tasks}`);

  if (mode === "start" || mode === "capture") {
    if (step.kind !== "evidence") fail(`${id} is a command step — use run`);
    if (!values.file) fail(`${mode} needs --file <path>`);
    const file = realish(values.file);
    const startPath = join(outDir, `${id}.start.json`);
    if (mode === "start") {
      if (within(spec, file)) fail(`--file ${file} is inside the spec folder — capture somewhere else first`);
      if (existsSync(file)) fail(`--file ${file} already exists — the capture must be written after the start`);
      mkdirSync(outDir, { recursive: true });
      writeJson(startPath, { id, body: step.body, tree, at: new Date().toISOString(), file });
      process.stdout.write(`e2e: ${id} started on ${tree.slice(0, 12)} — capture to ${file}\n`);
      exit(0);
    }
    const saw = (values.saw ?? "").trim();
    if (!saw) fail("capture needs --saw <what the capture shows>");
    const st = readJson(startPath);
    if (st === null) fail(`no start record for ${id} — run \`start ${id} --file <path>\` before capturing`);
    if (st.file !== file) fail(`--file ${file} is not the path started (${String(st.file)})`);
    if (st.body !== step.body) fail(`${id}'s wording changed since the start — start and capture again`);
    if (!existsSync(file)) fail(`--file ${file} does not exist`);
    const startMs = Date.parse(String(st.at));
    if (!Number.isFinite(startMs) || statSync(file).mtimeMs < startMs)
      fail(`--file ${file} was last modified before the start at ${String(st.at)} — capture it again`);
    if (st.tree !== tree)
      fail(
        `the tree moved since the start (${String(st.tree).slice(0, 12)} → ${tree.slice(0, 12)}) — start and capture again`,
      );
    const ext = extname(file);
    const rel = `evidence/e2e/${id}.capture${ext}`;
    copyFileSync(file, join(spec, rel));
    const sha = createHash("sha256").update(readFileSync(file)).digest("hex");
    writeJson(join(outDir, `${id}.json`), {
      id,
      kind: step.kind,
      body: step.body,
      file: rel,
      saw,
      sha,
      tree,
      startedAt: st.at,
      at: new Date().toISOString(),
    });
    process.stdout.write(`e2e: ${id} captured on ${tree.slice(0, 12)}\n`);
    exit(0);
  }

  // run
  if (step.kind !== "command") fail(`${id} is an evidence step — use start, then capture`);
  const timeoutS = Number(values.timeout ?? 600);
  // A day at most: a longer wait is no walk step, and Node's timer overflows past 24.8 days.
  if (!Number.isInteger(timeoutS) || timeoutS <= 0 || timeoutS > 86_400)
    fail(`--timeout must be a whole number of seconds from 1 to 86400`);
  mkdirSync(outDir, { recursive: true });
  const startedAt = new Date().toISOString();
  // The same `set -euo pipefail` script a live check runs (live-checks.ts).
  const r = await runStep(liveCheckArgv(timeoutS, step.body).at(-1) ?? "", repo, timeoutS);
  const timedOut = r.timedOut;
  const code = timedOut ? 124 : r.code;
  writeJson(join(outDir, `${id}.json`), {
    id,
    kind: step.kind,
    body: step.body,
    cwd: repo,
    dir,
    exit: code,
    timedOut,
    startedAt,
    finishedAt: new Date().toISOString(),
    tree,
    output: r.output,
    truncated: r.truncated,
  });
  process.stdout.write(`e2e: ${id} exited ${code} on ${tree.slice(0, 12)}\n`);
  exit(code);
}

await runToExit(main);

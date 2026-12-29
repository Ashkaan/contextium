// audit-dedupe-fixtures.ts — what the audit-dedupe suites share: the script run as
// a program in its own HOME, git fixture repos, review results, review pieces
// and the demo paths. Not a suite itself; audit-dedupe.test.ts and
// audit-dedupe.loop.test.ts import it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS } from "../../../../packages/test-limits/test-limits.ts";
import { snapshotOf } from "../audit-dedupe.ts";

export const SUT = join(dirname(fileURLToPath(import.meta.url)), "../audit-dedupe.ts");
export const TMP = mkdtempSync(join(tmpdir(), "audit-dedupe-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
export const HOME = join(TMP, "home");
// These fixtures run outside any session: thread.ts names an id-less one by a
// file under this folder, so a plain file in its place leaves none to name, and
// the close's checks a last proof waits for read as unknown. A case about those
// checks names its thread with WORKBENCH_THREAD_ID.
mkdirSync(join(HOME, ".cache/workbench"), { recursive: true });
writeFileSync(join(HOME, ".cache/workbench/sessions"), "");

export const baseEnv: NodeJS.ProcessEnv = { ...process.env, HOME, T3CODE_HOME: join(TMP, "absent-t3") };
delete baseEnv.CLAUDE_CODE_SESSION_ID;
delete baseEnv.CLAUDE_SESSION_ID;
delete baseEnv.WORKBENCH_THREAD_ID;
delete baseEnv.CODE_REVIEW_LOOP_ID;
delete baseEnv.CODE_REVIEW_ROUND_STATE_DIR;
delete baseEnv.POLICY_CHAIN_AUTHOR_VENDORS;
delete baseEnv.POLICY_CHAIN_AUTHOR_THREAD_ID;

export interface R {
  out: string;
  err: string;
  rc: number | null;
}
export function run(env: NodeJS.ProcessEnv, ...args: string[]): R {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SUT, ...args], {
    encoding: "utf8",
    env: { ...baseEnv, ...env },
    timeout: CHILD_LIMIT_MS,
  });
  if (r.error) throw r.error;
  return { out: r.stdout.replace(/\n+$/, ""), err: r.stderr.replace(/\n+$/, ""), rc: r.status };
}
export const git = (dir: string, ...a: string[]): string =>
  spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" }).stdout.replace(/\n+$/, "");
export function repo(name: string): string {
  const d = join(TMP, name);
  mkdirSync(join(d, ".agents/skills/demo"), { recursive: true });
  mkdirSync(join(d, "projects"), { recursive: true });
  git(d, "init", "-q", "-b", "main", ".");
  git(d, "config", "user.email", "t@t");
  git(d, "config", "user.name", "t");
  writeFileSync(join(d, ".agents/skills/demo/a.ts"), "export const a = 1;\n");
  writeFileSync(join(d, ".agents/skills/demo/b.ts"), "export const b = 1;\n");
  git(d, "add", "-A");
  git(d, "commit", "-qm", "init");
  return d;
}
/** The snapshot a review takes: the working tree as a git tree, HEAD and index untouched. */
export function snap(dir: string): string {
  const t = snapshotOf(dir);
  assert.ok(t, `${dir} could not be snapshotted`);
  return t;
}
export function result(name: string, findings: string[], coverage: unknown[] = [], vendor = "grok/grok-4"): string {
  const f = join(TMP, `${name}.json`);
  writeFileSync(f, JSON.stringify({ vendor, findings, coverage }));
  return f;
}
/** A finding's id as audit-dedupe.ts findingId gives it: F and six hex digits of the normalised line. */
export const fid = (line: string): string =>
  `F${createHash("sha256").update(line.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 6)}`;
/**
 * A follow-up round's result as code-review.ts writes it: <shown> is the open
 * findings its prompt listed, each with a verdict — open when the round
 * re-reports it, else <left> (fixed unless a case says otherwise).
 */
export function shownResult(
  name: string,
  findings: string[],
  shown: string[],
  left: "fixed" | "disproved" | "open" | null = "fixed",
  extra: Record<string, unknown> = {},
): string {
  const f = join(TMP, `${name}.json`);
  const again = new Set(findings.map((l) => l.replace(/\s+/g, " ").trim()));
  const verdicts = shown.flatMap((b) => {
    const v = again.has(b.replace(/\s+/g, " ").trim()) ? "open" : left;
    return v === null ? [] : [{ id: fid(b), verdict: v, evidence: "read the repair" }];
  });
  writeFileSync(f, JSON.stringify({ vendor: "grok/grok-4", findings, coverage: [], shown, verdicts, ...extra }));
  return f;
}
export const owner = (id: string): NodeJS.ProcessEnv => ({
  CODE_REVIEW_LOOP_ID: id,
  CODE_REVIEW_ROUND_STATE_DIR: join(TMP, `rounds-${id}`),
});
export function begin(env: NodeJS.ProcessEnv, dir: string, mode = "range", extra: string[] = []): R {
  return run(
    env,
    "begin",
    "--repo",
    dir,
    "--tree",
    snap(dir),
    "--mode",
    mode,
    "--bucket",
    "build",
    "--base",
    "HEAD",
    "--scope",
    ".agents/skills/demo",
    ...extra,
  );
}
export function approve(env: NodeJS.ProcessEnv, dir: string, findings: string[] = []): R {
  const b = begin(env, dir);
  assert.equal(b.rc, 0, b.err);
  assert.match(b.out, /RECEIPT=review/);
  return run(env, "finish", "--repo", dir, "--rc", "0", "--result", result(`r-${Math.random()}`, findings));
}

export function pieceFile(paths: string[]): string {
  const f = join(TMP, `piece-${Math.random()}`);
  writeFileSync(f, paths.map((p) => `${p}\0`).join(""));
  return f;
}
export interface PieceOpts {
  base?: string;
  head?: string;
  scope?: string;
  report?: string;
}
export function beginPiece(env: NodeJS.ProcessEnv, dir: string, paths: string[], o: PieceOpts = {}): R {
  return run(
    env,
    "begin",
    "--repo",
    dir,
    "--tree",
    snap(dir),
    "--mode",
    "range",
    "--bucket",
    "build",
    "--base",
    o.base ?? "HEAD",
    "--head",
    o.head ?? "HEAD",
    "--scope",
    o.scope ?? ".agents/skills/demo",
    "--slice",
    pieceFile(paths),
    ...(o.report ? ["--report", o.report] : []),
  );
}
export function piece(
  env: NodeJS.ProcessEnv,
  dir: string,
  paths: string[],
  findings: string[] = [],
  o: PieceOpts & { coverage?: unknown[]; vendor?: string; expectedItems?: string[] } = {},
): R {
  const b = beginPiece(env, dir, paths, o);
  assert.equal(b.rc, 0, b.err);
  assert.match(b.out, /RECEIPT=review/, b.err);
  if (o.expectedItems) {
    const file = b.out.match(/^ITEMS_FILE=(.*)$/m)![1];
    const { items } = JSON.parse(readFileSync(file, "utf8")) as { items: { id: string }[] };
    assert.deepEqual(
      items.map((item) => item.id),
      o.expectedItems,
      "send only relevant, outstanding checks to this piece",
    );
  }
  return run(
    env,
    "finish",
    "--repo",
    dir,
    "--rc",
    "0",
    "--result",
    result(`p-${Math.random()}`, findings, o.coverage ?? [], o.vendor),
  );
}
export const stateBytes = (id: string): string => {
  const f = join(HOME, ".cache/workbench/threads", id, "review.json");
  return existsSync(f) ? readFileSync(f, "utf8") : "";
};
export function edit(d: string, files: string[], v = 2): void {
  for (const f of files) {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    writeFileSync(join(d, f), `export const x = ${v};\n`);
  }
}
export const A = ".agents/skills/demo/a.ts";
export const B = ".agents/skills/demo/b.ts";
export const C = ".agents/skills/demo/c.ts";
export const D = ".agents/skills/demo/d.ts";
export const REPORT = "projects/p/specs/001-x/report.md";
export const declared = (scope: string): string =>
  `<!-- review-coverage:v1 -->\n${JSON.stringify({ base: "HEAD", scope, entryPoints: [], dependencies: [], claims: [] })}\n<!-- /review-coverage -->\n`;

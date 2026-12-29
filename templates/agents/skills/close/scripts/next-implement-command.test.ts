// next-implement-command.test.ts — covers the status branches and the ROADMAP.md
// rows: one command per ready row, the project slug never a spec name.
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/next-implement-command.test.ts
//
// The generator calls spec-state.ts, roadmap.ts and open-clarifications.ts
// beside it, so these cases exercise the real ones. Every fixture is written by
// the test itself into a temporary folder; the generator is spawned with
// --no-warnings so Node 22's type-stripping warning stays out of the output.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS } from "../../../packages/test-limits/test-limits.ts";

const GEN = join(dirname(fileURLToPath(import.meta.url)), "next-implement-command.ts");
const TMP = mkdtempSync(join(tmpdir(), "next-implement-command-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

// No real T3 database: which rows other open threads hold comes from
// the NEXT_IMPLEMENT_ROWS_TAKEN stub below, never from this machine's threads.
const ENV: Record<string, string | undefined> = { ...process.env, T3CODE_HOME: join(TMP, "no-t3") };
delete ENV.NEXT_IMPLEMENT_ROWS_TAKEN;

/** The generator's stdout, `$(…)`-trimmed. */
function gen(d: string, env: Record<string, string> = {}): string {
  const r = spawnSync(process.execPath, ["--no-warnings", "--experimental-strip-types", GEN, d], {
    encoding: "utf8",
    env: { ...ENV, ...env },
    timeout: CHILD_LIMIT_MS,
  });
  return r.stdout.replace(/\n+$/, "");
}
const touch = (p: string, body = ""): void => writeFileSync(p, body);

function mkproj(folder: string, status: string, blockedOn = ""): string {
  const dir = join(TMP, "projects/web", folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "README.md"),
    `---\nstatus: ${status}\n${blockedOn !== "" ? `blocked-on: ${blockedOn}\n` : ""}---\n# project\n`,
  );
  return dir;
}

// 1. An active project with no ROADMAP.md needs planning: loose spec files are
//    not read, so they never become an /implement.
test("no-roadmap-is-project", () => {
  const d = mkproj("2026-05-05_checkout-flow", "active");
  touch(join(d, "guest-checkout.spec.md"));
  touch(join(d, "saved-cards.spec.md"));
  appendFileSync(
    join(d, "README.md"),
    "## Shard Status\n| Shard | SPEC | Report | State |\n|---|---|---|---|\n| a | — | — | in-flight |\n",
  );
  assert.equal(gen(d), "/project checkout-flow");
});

// 4. completed → says so, quoting the project's own ## Outcome first line.
test("completed-outcome", () => {
  const d = mkproj("2026-03-03_finished", "completed");
  appendFileSync(
    join(d, "README.md"),
    "\n## Outcome\n\n- Every order confirmation now arrives within a minute.\n",
  );
  assert.equal(gen(d), "# finished — project complete: Every order confirmation now arrives within a minute.");
});

// 4b. completed with no ## Outcome → still says complete, names the gap.
test("completed-no-outcome", () => {
  const d = mkproj("2026-03-04_finished-bare", "completed");
  assert.equal(gen(d), "# finished-bare — project complete (no ## Outcome section written)");
});

// 5. blocked → comment with blocked-on, no command.
test("blocked-comment", () => {
  const d = mkproj("2026-04-04_waiting", "blocked", "vendor API access");
  assert.equal(gen(d), "# waiting is blocked — waiting on: vendor API access");
});

// 5b. blocked-on as roadmap.ts derives it, quoted → printed without the quotes.
test("blocked-comment-quoted", () => {
  const d = mkproj("2026-04-05_waiting-quoted", "blocked", '"R12: the owner grants access"');
  assert.equal(gen(d), "# waiting-quoted is blocked — waiting on: R12: the owner grants access");
});

// 6. monitor with a reason on monitoring-until → date AND what is being watched.
test("monitor-with-reason", () => {
  const d = mkproj("2026-05-05_observe", "monitor");
  appendFileSync(
    join(d, "README.md"),
    "monitoring-until: 2026-08-15 — first scheduled run must post a non-empty digest\n",
  );
  assert.equal(
    gen(d),
    "# observe — work complete, monitoring until 2026-08-15: first scheduled run must post a non-empty digest",
  );
});

// 6b. monitor with a bare date → date only, still says the build finished.
test("monitor-bare-date", () => {
  const d = mkproj("2026-05-06_observe-bare", "monitor");
  appendFileSync(join(d, "README.md"), "monitoring-until: 2026-08-20\n");
  assert.equal(
    gen(d),
    "# observe-bare — work complete, monitoring until 2026-08-20 (no command — passive observation)",
  );
});

// 6c. monitor with no monitoring-until → names the missing field, never silent.
test("monitor-no-date", () => {
  const d = mkproj("2026-05-07_observe-nodate", "monitor");
  assert.equal(gen(d), "# observe-nodate — work complete, monitor window open (monitoring-until not set)");
});

// 6d. monitor with planned rows waiting behind the watch → never "work complete"
//     (a project with planned rows behind a meeting would read as closed).
test("monitor-with-waiting-rows", () => {
  const d = mkproj("2026-05-08_observe-waiting", "monitor");
  appendFileSync(join(d, "README.md"), "monitoring-until: 2026-10-30 — R2: the meeting\n");
  writeFileSync(
    join(d, "ROADMAP.md"),
    "# Roadmap: t\n\n| ID | Sub-feature | Intent | Scope boundary | Depends on | Status | Sub-spec |\n|----|-------------|--------|----------------|-----------|--------|----------|\n| R1 | a | i | s | R2 | planned | manual |\n| R2 | the meeting | i | s | — | blocked: 2026-10-30 the meeting | — |\n| R3 | c | i | s | R2 | planned | manual |\n",
  );
  assert.equal(
    gen(d),
    "# observe-waiting — 2 planned rows wait on the watch, monitoring until 2026-10-30: R2: the meeting",
  );
});

// ── ROADMAP.md projects ─────────────────────────────────────────────
const RM_HDR = `| ID | Sub-feature | Intent | Scope boundary | Depends on | Status | Sub-spec |
|----|-------------|--------|----------------|-----------|--------|----------|`;
const mkroadmap = (d: string, ...rows: string[]): void =>
  writeFileSync(join(d, "ROADMAP.md"), `# Roadmap: t\n\n${RM_HDR}\n${rows.map((r) => `${r}\n`).join("")}`);
function spec(d: string, name: string, body = "# spec"): void {
  mkdirSync(join(d, "specs", name), { recursive: true });
  writeFileSync(join(d, "specs", name, "spec.md"), `${body}\n`);
}

test("rm-header-only", () => {
  const d = mkproj("2026-09-01_rm-empty", "active");
  mkroadmap(d);
  assert.equal(gen(d), "/project rm-empty");
});

test("rm-row-needs-planning", () => {
  const d = mkproj("2026-09-02_rm-plan", "active");
  mkroadmap(d, "| R1 | a | i | s | — | planned | — |");
  assert.equal(gen(d), "/project rm-plan");
});


// A reworded row whose build already reported carries an open question: planned again.
test("rm-reworded-complete-spec-needs-planning", () => {
  const d = mkproj("2026-09-02_rm-reworded", "active");
  mkroadmap(
    d,
    "| R1 | a | i | s | — | in-progress | `specs/001-a/` |",
    "| R2 | b | i | s | — | planned | `specs/002-b/` |",
  );
  spec(d, "001-a");
  spec(d, "002-b");
  writeFileSync(join(d, "specs/001-a/spec.md"), "# spec\n\n[NEEDS CLARIFICATION: R1 was reworded after its build.]\n");
  writeFileSync(join(d, "specs/001-a/report.md"), "---\nspec: 001-a\nspec-status: complete\n---\n");
  assert.equal(gen(d), "/implement rm-reworded r2\n/project rm-reworded");
});

// A manual row has no command: it is named, and never sends the close to /project.
test("rm-manual-rows-named-not-planned", () => {
  const d = mkproj("2026-09-02_rm-manual", "active");
  mkroadmap(
    d,
    "| R1 | reply to the vendor | i | s | — | planned | manual |",
    "| R2 | b | i | s | — | planned | `specs/002-b/` |",
  );
  spec(d, "002-b");
  assert.equal(gen(d), "/implement rm-manual r2\n# rm-manual R1 is a manual step: reply to the vendor");
  mkroadmap(d, "| R1 | reply to the vendor | i | s | — | planned | manual |");
  assert.equal(gen(d), "# rm-manual R1 is a manual step: reply to the vendor", "manual rows alone print no command");
});

test("rm-row-with-spec, then complete awaiting done", () => {
  const d = mkproj("2026-09-03_rm-impl", "active");
  mkroadmap(d, "| R1 | a | i | s | — | planned | `specs/001-a/` |");
  spec(d, "001-a");
  assert.equal(gen(d), "/implement rm-impl r1", "rm-row-with-spec");
  writeFileSync(join(d, "specs/001-a/report.md"), "---\nspec: 001-a\nspec-status: complete\n---\n");
  // A complete spec whose row is not yet `done` is /close's to flip — said so,
  // rather than a `/project` for a row whose work is finished.
  assert.equal(
    gen(d),
    "# rm-impl R1's spec is complete — run /close to flip the row to done",
    "rm-complete-awaiting-done",
  );
});

// Several ready rows: one /implement per row with a pending spec, plus ONE
// /project for every row that needs planning; blocked rows named, in that order.
test("rm-parallel-set", () => {
  const d = mkproj("2026-09-04_rm-par", "active");
  mkroadmap(
    d,
    "| R1 | a | i | s | — | done | — |",
    "| R2 | b | i | s | R1 | planned | `specs/002-b/` |",
    "| R3 | c | i | s | R1 | planned | `specs/003-c/` |",
    "| R4 | d | i | s | — | planned | — |",
    "| R5 | e | i | s | — | planned | — |",
    "| R6 | f | i | s | — | blocked: vendor reply | — |",
    "| R7 | g | i | s | R6 | planned | `specs/007-g/` |",
    "| R8 | h | i | s | — | closed: never built | — |",
  );
  spec(d, "002-b");
  spec(d, "003-c");
  spec(d, "007-g");
  assert.equal(
    gen(d),
    "/implement rm-par r2\n/implement rm-par r3\n/project rm-par\n# rm-par R6 is blocked: vendor reply",
  );
});

// An open clarification sends the row to planning instead of /implement.
test("rm-clarification-routes-to-project", () => {
  const d = mkproj("2026-09-05_rm-clar", "active");
  mkroadmap(
    d,
    "| R1 | a | i | s | — | planned | `specs/001-a/` |",
    "| R2 | b | i | s | — | planned | `specs/002-b/` |",
  );
  spec(d, "001-a", "[NEEDS CLARIFICATION: which store?]");
  spec(d, "002-b");
  assert.equal(gen(d), "/implement rm-clar r2\n/project rm-clar");
});

// in-progress before planned
test("rm-in-progress-first", () => {
  const d = mkproj("2026-09-06_rm-order", "active");
  mkroadmap(
    d,
    "| R1 | a | i | s | — | planned | `specs/001-a/` |",
    "| R2 | b | i | s | — | in-progress | `specs/002-b/` |",
  );
  spec(d, "001-a");
  spec(d, "002-b");
  assert.equal(gen(d), "/implement rm-order r2\n/implement rm-order r1");
});

// Status outside the vocabulary, and only blocked rows left
test("rm-unknown-status-named", () => {
  const d = mkproj("2026-09-08_rm-blk", "active");
  mkroadmap(d, "| R1 | a | i | s | — | done | — |", "| R16 | f | i | s | — | waiting on the vendor | — |");
  assert.equal(gen(d), "# rm-blk R16 has a Status outside the vocabulary: waiting on the vendor");
});

// Malformed: only the comment, exit 0
test("rm-malformed", () => {
  const d = mkproj("2026-09-09_rm-bad", "active");
  writeFileSync(join(d, "ROADMAP.md"), "# Roadmap: t\n\n| ID | Sub-feature |\n|---|---|\n| R1 | a |\n");
  assert.equal(gen(d), "# rm-bad ROADMAP.md is malformed: no table under `# Roadmap` with ID and Status columns");
});

// A README shard table is not read: the rows decide
test("rm-ignores-shard-table", () => {
  const d = mkproj("2026-09-10_rm-shards", "active");
  appendFileSync(
    join(d, "README.md"),
    "## Shard Status\n| Shard | SPEC | Report | State |\n|---|---|---|---|\n| alpha | — | — | in-flight |\n",
  );
  touch(join(d, "alpha.spec.md"));
  mkroadmap(d, "| R1 | a | i | s | — | planned | — |");
  assert.equal(gen(d), "/project rm-shards");
});

// monitor still wins over rows
test("rm-status-first", () => {
  const d = mkproj("2026-09-11_rm-mon", "monitor");
  mkroadmap(d, "| R1 | a | i | s | — | planned | — |");
  assert.equal(gen(d), "# rm-mon — 1 planned row waits on the watch, monitor window open (monitoring-until not set)");
});

// ── A row another open thread holds ───────────────────────────────────────
// Pasting a printed /implement line for a row a live thread already builds would
// start it twice; the line is replaced by one naming that thread.
function takenStub(name: string, lines: string[], code = 0): Record<string, string> {
  const path = join(TMP, `rows-taken-${name}.ts`);
  writeFileSync(
    path,
    `process.stdout.write(${JSON.stringify(lines.map((l) => `${l}\n`).join(""))});\nprocess.exit(${code});\n`,
  );
  return { NEXT_IMPLEMENT_ROWS_TAKEN: path };
}

test("rm-held-rows-are-named-not-printed", () => {
  const d = mkproj("2026-09-12_rm-held", "active");
  mkroadmap(
    d,
    "| R2 | b | i | s | — | planned | `specs/002-b/` |",
    "| R3 | c | i | s | — | planned | `specs/003-c/` |",
  );
  spec(d, "002-b");
  spec(d, "003-c");
  assert.equal(
    gen(d, takenStub("mixed", ["R2\tBuilding R2\tt-1\t/w/1"])),
    '/implement rm-held r3\n# R2 is being built in thread "Building R2"',
    "mixed: the free row's command, the held row named",
  );
  assert.equal(
    gen(d, takenStub("all", ["R2\tFirst\tt-1\t/w/1", "R2\tSecond\tt-2\t/w/2", "R3\tThird\tt-3\t/w/3"])),
    '# R2 is being built in thread "First"\n# R2 is being built in thread "Second"\n# R3 is being built in thread "Third"',
    "held only: no command, and no /project either",
  );
  assert.equal(
    gen(d, takenStub("crash", ["R2\tBuilding R2\tt-1\t/w/1"], 4)),
    "/implement rm-held r2\n/implement rm-held r3",
    "a crashed helper prints as without the check",
  );
});

// A hands-on thread marks its `manual` row in-progress to keep a second one off
// it; nothing builds that row, so its holder is named as working it.
test("rm-held-row-label-follows-its-kind", () => {
  const d = mkproj("2026-09-12_rm-kind", "active");
  mkroadmap(
    d,
    "| R1 | a | i | s | — | planned | manual |",
    "| R2 | b | i | s | — | planned | — |",
    "| R3 | c | i | s | — | planned | `specs/003-c/` |",
  );
  spec(d, "003-c");
  const held = takenStub("kinds", [
    "R1\tVendor call\tt-1\t/w/1",
    "R2\tSketching\tt-2\t/w/2",
    "R3\tBuilding\tt-3\t/w/3",
  ]);
  // Every ready row is held, so the whole output is the three holder lines: no
  // command, no `/project` for the held planning row, no old label.
  assert.equal(
    gen(d, held),
    [
      '# R1 is being worked in thread "Vendor call"',
      '# R2 is being worked in thread "Sketching"',
      '# R3 is being built in thread "Building"',
    ].join("\n"),
  );
});

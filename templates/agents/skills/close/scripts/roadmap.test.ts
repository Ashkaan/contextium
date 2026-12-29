// roadmap.test.ts — peer of roadmap.ts.
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/roadmap.test.ts
//
// Each case builds a project folder in a temp dir and spawns roadmap.ts on it.
// The `--set` and `--sync-next` cases run in order on one folder each, as the
// bash suite's did: each step reads what the one before it wrote.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS } from "../../../packages/test-limits/test-limits.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUT = join(HERE, "roadmap.ts");
const TEMPLATE = join(HERE, "../../project/references/templates/ROADMAP.md");
const tmp = mkdtempSync(join(tmpdir(), "roadmap-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const HDR = `| ID | Sub-feature | Intent | Scope boundary | Depends on | Status | Sub-spec |
|----|-------------|--------|----------------|-----------|--------|----------|`;

/** A project with a README and a ROADMAP holding those rows. */
function mk(name: string, ...rows: string[]): string {
  const d = join(tmp, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "README.md"), "---\nproject: x\nstatus: active\ndescription: A thing\n---\n\n# Project\n");
  writeFileSync(
    join(d, "ROADMAP.md"),
    `# Roadmap: test\n\nIntro.\n\n**Status legend**: planned · in-progress · done\n\n${HDR}\n${rows.map((r) => `${r}\n`).join("")}\nTrailing prose.\n`,
  );
  return d;
}

const NODE_ARGS = ["--no-warnings", "--experimental-strip-types", SUT];
function sut(...args: string[]): { rc: number | null; stdout: string; stderr: string } {
  return sutEnv({}, ...args);
}
function sutEnv(env: Record<string, string>, ...args: string[]): { rc: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [...NODE_ARGS, ...args], {
    encoding: "utf8",
    timeout: CHILD_LIMIT_MS,
    env: { ...process.env, ...env },
  });
  return { rc: r.status, stdout: r.stdout, stderr: r.stderr };
}
/** `$(…)`: trailing newlines dropped. */
const cs = (s: string): string => s.replace(/\n+$/, "");
const list = (d: string): string => cs(sut(d).stdout);
const rcOf = (...args: string[]): number | null => sut(...args).rc;
const errs = (...args: string[]): string => cs(sut(...args).stderr);
/** Field `f` (1-based) of the TSV row whose ID is `id`. */
const field = (d: string, id: string, f: number): string =>
  list(d)
    .split("\n")
    .filter((l) => l.split("\t")[0] === id)
    .map((l) => l.split("\t")[f - 1] ?? "")
    .join("\n");
const read = (p: string): string => readFileSync(p, "utf8");
const grepLines = (text: string, re: RegExp, keep: boolean): string[] =>
  text
    .replace(/\n$/, "")
    .split("\n")
    .filter((l) => re.test(l) === keep);

// 0 rows: header only
test("header only", () => {
  const d = mk("empty");
  assert.equal(list(d), "", "header-only prints nothing");
  assert.equal(rcOf(d), 0, "header-only exits 0");
  assert.equal(cs(sut(d, "--next").stdout), "", "header-only has no next");
  assert.equal(cs(sut(d, "--ready").stdout), "", "header-only has no ready rows");
});

// 1 row
test("one row", () => {
  const d = mk("one", "| R1 | alpha | i | s | — | planned | — |");
  assert.equal(list(d), "R1\tplanned\tyes\t—\talpha", "one row TSV");
  assert.equal(cs(sut(d, "--next").stdout), '"R1: alpha"', "one row next");
});

// The unfilled template: placeholder rows are a malformed table, not three rows
test("unfilled template", () => {
  const d = join(tmp, "tpl");
  mkdirSync(d, { recursive: true });
  copyFileSync(TEMPLATE, join(d, "ROADMAP.md"));
  assert.equal(rcOf(d), 1, "unfilled template exits 1");
  assert.equal(
    errs(d),
    "roadmap: placeholder row R1 — the template was never filled in",
    "unfilled template names the placeholder",
  );
});

// Wrong cell count
test("short row", () => {
  const d = mk("cells", "| R1 | alpha | i | s | — | planned |");
  assert.equal(rcOf(d), 1, "short row exits 1");
  assert.ok(errs(d).includes("has 6 cells, the header has 7"), `short row message: ${errs(d)}`);
});

// blocked: with spaces; absorbed by satisfies a dependency
test("blocked and absorbed", () => {
  const d = mk(
    "blk",
    "| R1 | alpha | i | s | — | blocked: vendor reply | — |",
    "| R2 | beta | i | s | — | absorbed by R3 | — |",
    "| R3 | gamma | i | s | R2 | planned | — |",
    "| R4 | delta | i | s | R1 | planned | — |",
  );
  assert.equal(field(d, "R1", 2), "blocked: vendor reply", "blocked keeps its spaces");
  assert.equal(field(d, "R1", 3), "no", "blocked is never ready");
  assert.equal(field(d, "R2", 3), "no", "absorbed is never ready");
  assert.equal(field(d, "R3", 3), "yes", "absorbed by satisfies a dependency");
  assert.equal(field(d, "R4", 3), "no", "a blocked dependency is unsatisfied");
});

// Unknown dependency: not ready, warned, exit 0
test("unknown dependency", () => {
  const d = mk("unk", "| R5 | eps | i | s | R99 | planned | — |");
  assert.equal(field(d, "R5", 3), "no", "unknown dep not ready");
  assert.equal(errs(d), "roadmap: R5 depends on unknown R99", "unknown dep warns");
  assert.equal(rcOf(d), 0, "unknown dep exits 0");
});

// Unknown status: warned, not ready
test("unknown status", () => {
  const d = mk("ust", "| R16 | fut | i | s | — | waiting on the vendor | — |");
  assert.equal(errs(d), "roadmap: R16 has unknown status", "unknown status warns");
  assert.equal(field(d, "R16", 3), "no", "unknown status not ready");
});

// Depends on: several IDs, whitespace trimmed, all must be satisfied
test("several dependencies", () => {
  const d = mk(
    "deps",
    "| R1 | a | i | s | — | done | — |",
    "| R2 | b | i | s | — | planned | — |",
    "| R3 | c | i | s | R1 ,  R2 | planned | — |",
    "| R4 | d | i | s | R1,R1 | planned | — |",
  );
  assert.equal(field(d, "R3", 3), "no", "one unsatisfied among several");
  assert.equal(field(d, "R4", 3), "yes", "all satisfied");
  assert.equal(field(d, "R1", 3), "no", "done is never ready");
});

// in-progress beats an EARLIER planned row for --next and --ready
test("in-progress beats earlier planned", () => {
  const d = mk(
    "ord",
    "| R1 | first planned | i | s | — | planned | — |",
    "| R2 | the one moving | i | s | — | in-progress | — |",
    "| R3 | finished | i | s | — | done | — |",
  );
  assert.equal(cs(sut(d, "--next").stdout), '"R2: the one moving"', "in-progress beats earlier planned");
  assert.equal(
    cs(sut(d, "--ready").stdout)
      .split("\n")
      .map((l) => l.split("\t")[0])
      .join(" "),
    "R2 R1",
    "--ready lists in-progress then planned, never done",
  );
  assert.equal(
    cs(sut(d, "--ready").stdout).split("\n")[0],
    "R2\tin-progress\tyes\t—\tthe one moving",
    "--ready prints the same TSV as the list",
  );
});

// A 70-character Sub-feature is cut at a whole word with an ellipsis
test("long next is cut at a word", () => {
  const long = "loop skills adopt the shape and every reader follows along with them ok";
  const d = mk("long", `| R3 | ${long} | i | s | — | planned | — |`);
  const nxt = cs(sut(d, "--next").stdout);
  assert.equal(nxt, '"R3: loop skills adopt the shape and every reader follows…"', "long next is cut at a word");
  const v = nxt.replace(/^"/, "").replace(/"$/, "");
  assert.ok(Array.from(v).length <= 60, "cut value is at most 60 characters");
});

// Multi-byte characters count once each
test("multi-byte next is cut by characters", () => {
  const d = mk(
    "utf",
    "| R4 | café señor — naïve résumé über straße déjà vu façade coöp élan ok |  i | s | — | planned | — |",
  );
  assert.equal(
    cs(sut(d, "--next").stdout),
    '"R4: café señor — naïve résumé über straße déjà vu façade…"',
    "multi-byte next is cut by characters",
  );
});

// Sub-spec forms: `—` or `specs/NNN-name/`, ticked or not, and nothing else
test("Sub-spec forms", () => {
  const d = mk(
    "subs",
    "| R1 | a | i | s | — | done | — |",
    "| R2 | b | i | s | — | planned | `specs/004-mech/` |",
    "| R3 | c | i | s | — | planned | specs/005-bare/ |",
  );
  assert.equal(field(d, "R1", 4), "—", "— gives —");
  assert.equal(field(d, "R2", 4), "specs/004-mech", "folder Sub-spec gives specs/NNN-name");
  assert.equal(field(d, "R3", 4), "specs/005-bare", "unticked folder Sub-spec");
});

// The legacy backticked form, and anything else, is a malformed table
test("a Sub-spec that is not —, manual or specs/NNN-name/ is refused", () => {
  for (const cell of ["`a.spec.md` → `a-report.md`", "`a-report.md`", "specs/1-a/", "-", "see R2"]) {
    const d = mk(
      `bad-${cell.replace(/[^a-z0-9]/gi, "")}`,
      "| R1 | a | i | s | — | done | — |",
      `| R4 | b | i | s | — | done | ${cell} |`,
    );
    const r = sut(d);
    assert.equal(r.rc, 1, `${cell} exits 1`);
    assert.equal(
      cs(r.stderr),
      `roadmap: R4: Sub-spec "${cell}" is not —, manual or specs/NNN-name/`,
      `${cell} names row and cell`,
    );
  }
});

// --set --sub-spec takes the same rule, and writes nothing when it fails
test("--set --sub-spec refuses a path that is not specs/NNN-name/", () => {
  const d = mk("set-sub", "| R1 | a | i | s | — | planned | — |");
  const rm = join(d, "ROADMAP.md");
  const before = read(rm);
  for (const bad of ["a.spec.md", "specs/1-a/", ""]) {
    const r = sut(d, "--set", "R1", "done", "--sub-spec", bad);
    assert.equal(r.rc, 2, `--sub-spec "${bad}" exits 2`);
    assert.match(r.stderr, /is not specs\/NNN-name\//, `--sub-spec "${bad}" says why`);
    assert.equal(read(rm), before, `--sub-spec "${bad}" leaves ROADMAP.md byte-identical`);
  }
  assert.equal(rcOf(d, "--set", "R1", "done", "--sub-spec", "specs/001-a/"), 0, "--sub-spec specs/001-a/ is written");
  assert.match(read(rm), /\| R1 \| a \| i \| s \| — \| done \| `specs\/001-a\/` \|/);
});

// --set changes only the target row's Status and Sub-spec cells
test("--set", () => {
  const d = mk(
    "set",
    "| R1 | a | i | s | — | planned | — |",
    "| R2 |   b spaced   | i | s | R1 | planned | — |",
    "| R3 | c | i | s | — | planned | — |",
  );
  const rm = join(d, "ROADMAP.md");
  const before = read(rm);
  assert.equal(rcOf(d, "--set", "r2", "in-progress", "--sub-spec", "specs/001-b/"), 0, "--set exits 0");
  assert.equal(
    grepLines(read(rm), /^\| R2/, true).join("\n"),
    "| R2 |   b spaced   | i | s | R1 | in-progress | `specs/001-b/` |",
    "--set rewrote the row",
  );
  assert.deepEqual(
    grepLines(read(rm), /^\| R2/, false),
    grepLines(before, /^\| R2/, false),
    "--set left every other line alone",
  );
  assert.equal(read(rm).split("\n").length, before.split("\n").length, "--set line count unchanged");
  assert.equal(rcOf(d, "--set", "R9", "done"), 1, "--set missing row exits 1");
  assert.equal(
    errs(d, "--set", "R9", "done"),
    "roadmap: no row R9 in ROADMAP.md (rows: R1, R2, R3)",
    "--set missing row lists the IDs",
  );
  assert.equal(rcOf(d, "--set", "R1", "finished"), 2, "--set bad status is usage");
  assert.equal(rcOf(d, "--set", "R1", "closed: "), 2, "--set closed needs a reason");
  sut(d, "--set", "R1", "blocked: 2026-10-02");
  assert.equal(
    grepLines(read(rm), /^\| R1/, true).join("\n"),
    "| R1 | a | i | s | — | blocked: 2026-10-02 | — |",
    "--set status only leaves Sub-spec",
  );
  // A file with no final newline keeps having none.
  writeFileSync(rm, read(rm).replace(/\n+$/, ""));
  sut(d, "--set", "R3", "done");
  assert.equal(read(rm).slice(-1), ".", "--set keeps a missing final newline missing");
  assert.equal(
    grepLines(read(rm), /^\| R3/, true).join("\n"),
    "| R3 | c | i | s | — | done | — |",
    "--set on a no-newline file still rewrote",
  );
  sut(d, "--set", "R3", "planned", "--sub-spec", "manual");
  assert.equal(
    grepLines(read(rm), /^\| R3/, true).join("\n"),
    "| R3 | c | i | s | — | planned | manual |",
    "--set writes the manual marker bare, not as a path",
  );
  assert.equal(
    sut(d)
      .stdout.split("\n")
      .find((l) => l.startsWith("R3\t")),
    "R3\tplanned\tyes\tmanual\tc",
    "a manual row lists its Sub-spec as manual",
  );
});

// --set --sub-spec — returns a manual row to planning
test("--set --sub-spec — writes the bare dash, so a manual row is planned again", () => {
  const d = mk(
    "set-dash",
    "| R1 | a | i | s | — | planned | manual |",
    "| R2 | b | i | s | — | done | `specs/001-b/` |",
  );
  const rm = join(d, "ROADMAP.md");
  const before = read(rm);
  assert.equal(rcOf(d, "--set", "R1", "planned", "--sub-spec", "—"), 0, "--sub-spec — exits 0");
  assert.equal(
    grepLines(read(rm), /^\| R1/, true).join("\n"),
    "| R1 | a | i | s | — | planned | — |",
    "--sub-spec — writes a bare dash, not a backticked path",
  );
  assert.deepEqual(
    grepLines(read(rm), /^\| R1/, false),
    grepLines(before, /^\| R1/, false),
    "every other line is left alone",
  );
  assert.equal(
    sut(d)
      .stdout.split("\n")
      .find((l) => l.startsWith("R1\t")),
    "R1\tplanned\tyes\t—\ta",
    "the row lists as a row to plan",
  );
  for (const bad of ["-", "--", "– "]) {
    const r = sut(d, "--set", "R1", "planned", "--sub-spec", bad);
    assert.equal(r.rc, 2, `--sub-spec "${bad}" exits 2`);
    assert.match(r.stderr, /is not specs\/NNN-name\/, manual or —/, `--sub-spec "${bad}" says why`);
  }
});

// --sync-next: insert after description, replace, remove
test("--sync-next", () => {
  const d = mk("sync", "| R1 | alpha | i | s | — | planned | — |");
  const readme = join(d, "README.md");
  const linesOf = (from: number, to: number): string =>
    read(readme)
      .split("\n")
      .slice(from - 1, to)
      .join("\n");
  sut(d, "--sync-next");
  assert.equal(linesOf(4, 5), 'description: A thing\nnext: "R1: alpha"', "--sync-next inserts after description");
  sut(d, "--set", "R1", "in-progress");
  const rm = join(d, "ROADMAP.md");
  writeFileSync(rm, read(rm).replace("| alpha |", "| alpha renamed |"));
  sut(d, "--sync-next");
  assert.equal(linesOf(5, 5), 'next: "R1: alpha renamed"', "--sync-next replaces in place");
  assert.equal(grepLines(read(readme), /^next:/, true).length, 1, "--sync-next leaves one next line");
  const before = read(readme);
  sut(d, "--set", "R1", "done");
  sut(d, "--sync-next");
  assert.equal(grepLines(read(readme), /^next:/, true).length, 0, "--sync-next removes when none ready");
  assert.equal(
    `${grepLines(before, /^next:/, false)
      .join("\n")
      .replace("status: active", "status: completed")}\n`,
    read(readme),
    "--sync-next removal changes nothing but next and status",
  );

  const d2 = mk("nodesc", "| R1 | alpha | i | s | — | planned | — |");
  writeFileSync(join(d2, "README.md"), "---\nproject: x\nstatus: active\n---\n\n# P\n");
  sut(d2, "--sync-next");
  assert.equal(
    read(join(d2, "README.md")).split("\n").slice(3, 5).join("\n"),
    'next: "R1: alpha"\n---',
    "--sync-next with no description goes before ---",
  );
  rmSync(join(d2, "README.md"));
  assert.equal(rcOf(d2, "--sync-next"), 1, "--sync-next with no README exits 1");
});

// Columns are found by header name
test("reordered columns read by name", () => {
  const d = join(tmp, "reorder");
  mkdirSync(d, { recursive: true });
  writeFileSync(
    join(d, "ROADMAP.md"),
    "# Roadmap: r\n\n| Status | Sub-spec | ID | Depends on | Sub-feature |\n|---|---|---|---|---|\n| done | — | R1 | — | a |\n| planned | `specs/002-b/` | R2 | R1 | b |\n",
  );
  assert.equal(list(d).split("\n")[1], "R2\tplanned\tyes\tspecs/002-b\tb");
});

// Malformed: no Status column / no heading / no file
test("malformed tables", () => {
  const d = join(tmp, "nostatus");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "ROADMAP.md"), "# Roadmap: r\n\n| ID | Sub-feature |\n|---|---|\n| R1 | a |\n");
  assert.equal(rcOf(d), 1, "no Status column exits 1");
  assert.equal(errs(d), "roadmap: no table under `# Roadmap` with ID and Status columns", "no Status column message");
  const nohead = join(tmp, "nohead");
  mkdirSync(nohead, { recursive: true });
  writeFileSync(join(nohead, "ROADMAP.md"), "| ID | Status |\n|---|---|\n| R1 | planned |\n");
  assert.equal(rcOf(nohead), 1, "no heading exits 1");
  const nofile = join(tmp, "nofile");
  mkdirSync(nofile, { recursive: true });
  assert.equal(rcOf(nofile), 1, "no ROADMAP.md exits 1");
  assert.equal(rcOf(nofile, "--bogus"), 2, "usage exits 2");
  const dup = mk("dup", "| R1 | a | i | s | — | planned | — |", "| R1 | b | i | s | — | planned | — |");
  assert.equal(rcOf(dup), 1, "duplicate ID exits 1");
});

// Not in the bash suite: the bytes the rewrite does not compose are the bytes
// it read. The TypeScript holds lines as latin1 to keep this true; a UTF-8
// round trip would turn an invalid byte into U+FFFD on every --set.
test("--set keeps the bytes of every other line, and a missing final newline", () => {
  const d = mk("bytes", "| R1 | a | i | s | — | planned | — |");
  const rm = join(d, "ROADMAP.md");
  const raw = Buffer.concat([readFileSync(rm), Buffer.from([0xff, 0xfe, 0x0a]), Buffer.from("tail without newline")]);
  writeFileSync(rm, raw);
  assert.equal(rcOf(d, "--set", "R1", "done"), 0);
  const after = readFileSync(rm);
  const want = Buffer.from(raw.toString("latin1").replace("| planned |", "| done |"), "latin1");
  assert.ok(after.equals(want), "bytes outside the Status cell changed");
});

// --derive: status from the rows, by the README template's rule
const derive = (d: string): string => cs(sut(d, "--derive").stdout);
test("--derive", () => {
  assert.equal(
    derive(mk("dv-ready", "| R1 | alpha | i | s | — | done | — |", "| R2 | beta | i | s | R1 | planned | — |")),
    'status: active\nnext: "R2: beta"',
    "a ready row is active",
  );
  assert.equal(derive(mk("dv-empty")), "status: completed", "no rows is nothing open, so completed");
  assert.equal(
    derive(
      mk(
        "dv-blocked",
        "| R1 | watch | i | s | — | blocked: 2026-10-20 | — |",
        "| R2 | access | i | s | — | blocked: the owner grants access | — |",
        "| R3 | after | i | s | R2 | planned | — |",
      ),
    ),
    'status: blocked\nblocked-on: "R2: the owner grants access"',
    "a row waiting on something that is not a date is blocked, ahead of any watch",
  );
  assert.equal(
    derive(
      mk(
        "dv-monitor",
        "| R1 | late watch | i | Verification only | — | blocked: 2026-11-30 | — |",
        "| R2 | early watch | i | Verification only: the first run | — | blocked: 2026-10-20 — the first run | — |",
        "| R3 | gone | i | s | — | absorbed by R1 | — |",
      ),
    ),
    'status: monitor\nmonitoring-until: "2026-10-20 — R2: early watch"',
    "only dated verification checks is monitor, until the earliest",
  );
  // Work still open behind a date is blocked; monitor is only checks on done work.
  assert.equal(
    derive(
      mk(
        "dv-dated-result",
        "| R1 | check | i | Verification only | — | blocked: 2026-10-10 | — |",
        "| R2 | late reply | i | s | — | blocked: 2026-11-30 the vendor replies | — |",
        "| R3 | reply | i | s | — | blocked: 2026-10-20 the seller answers | — |",
        "| R4 | act on it | i | s | R3 | planned | — |",
      ),
    ),
    'status: blocked\nblocked-on: "R3: 2026-10-20 the seller answers"',
    "a dated result still needed is blocked on the earliest such row, never on the earlier check",
  );
  assert.equal(
    derive(
      mk(
        "dv-behind-check",
        "| R1 | check | i | Verification only | — | blocked: 2026-10-10 the first run | — |",
        "| R2 | follow-up | i | s | R1 | planned | — |",
      ),
    ),
    'status: blocked\nblocked-on: "R1: 2026-10-10 the first run"',
    "work queued behind a verification check is work left: blocked, on the check it waits for",
  );
  assert.equal(
    derive(
      mk(
        "dv-behind-later-check",
        "| R1 | digest | i | Verification only | — | blocked: 2026-12-10 an unrelated digest | — |",
        "| R2 | pilot | i | Verification only | — | blocked: 2026-12-20 the pilot holds | — |",
        "| R3 | rollout | i | s | R2 | planned | — |",
      ),
    ),
    'status: blocked\nblocked-on: "R2: 2026-12-20 the pilot holds"',
    "blocked names the check the work waits on, not an earlier unrelated one",
  );
  assert.equal(
    derive(mk("dv-unmarked", "| R1 | watch | i | s | — | blocked: 2026-10-20 | — |")),
    'status: blocked\nblocked-on: "R1: 2026-10-20"',
    "a dated row not marked Verification only is a result still needed",
  );
  assert.equal(
    derive(
      mk(
        "dv-done",
        "| R1 | a | i | s | — | done | — |",
        "| R2 | b | i | s | — | absorbed by R1 | — |",
        "| R3 | c | i | s | — | closed: superseded by another project | — |",
      ),
    ),
    "status: completed",
    "nothing open is completed",
  );
  assert.equal(
    derive(mk("dv-long", `| R12 | x | i | s | — | blocked: ${"word ".repeat(20).trim()} | — |`)),
    `status: blocked\nblocked-on: "R12: ${"word ".repeat(11).trim()}…"`,
    "blocked-on is cut to 60 characters at a word",
  );
  // A watch date is a real calendar day with no digit after it; anything else
  // is a wait with no date, which is blocked rather than monitor.
  assert.equal(
    derive(mk("dv-not-a-day", "| R1 | a | i | s | — | blocked: 2099-99-99 x | — |")),
    'status: blocked\nblocked-on: "R1: 2099-99-99 x"',
    "a date that is not a calendar day is no watch",
  );
  assert.equal(
    derive(mk("dv-long-digits", "| R1 | a | i | s | — | blocked: 2099-01-010 x | — |")),
    'status: blocked\nblocked-on: "R1: 2099-01-010 x"',
    "a date followed by another digit is no watch",
  );
  assert.equal(
    derive(
      mk(
        "dv-after-closed",
        "| R1 | a | i | s | — | closed: never built | — |",
        "| R2 | b | i | s | R1 | planned | — |",
      ),
    ),
    'status: active\nnext: "R2: b"',
    "a closed dependency is satisfied",
  );
  const stuck = mk("dv-stuck", "| R1 | a | i | s | — | waiting | — |");
  assert.equal(rcOf(stuck, "--derive"), 1, "an open row that is neither ready nor blocked cannot be derived");
  assert.match(errs(stuck, "--derive"), /cannot derive status: R1 open, none ready or blocked/);
  // A planned row waiting on a dated watch is work left, so blocked on the
  // watch; a row that can never be ready (a cycle, an unknown status or
  // dependency) is refused rather than hidden behind the watch.
  assert.equal(
    derive(
      mk(
        "dv-waits-on-watch",
        "| R1 | watch | i | s | — | blocked: 2026-10-20 | — |",
        "| R2 | after | i | s | R1 | planned | — |",
      ),
    ),
    'status: blocked\nblocked-on: "R1: 2026-10-20"',
    "a planned row waiting on the watch is blocked on it",
  );
  const cycle = mk(
    "dv-cycle-watch",
    "| R1 | watch | i | s | — | blocked: 2026-10-20 | — |",
    "| R2 | b | i | s | R3, R1 | planned | — |",
    "| R3 | c | i | s | R2 | planned | — |",
  );
  assert.equal(rcOf(cycle, "--derive"), 1, "a dependency cycle beside a dated watch cannot be derived");
  assert.match(errs(cycle, "--derive"), /cannot derive status: R2, R3 open and never ready/);
  const unknownBeside = mk(
    "dv-unknown-watch",
    "| R1 | watch | i | s | — | blocked: 2026-10-20 | — |",
    "| R2 | b | i | s | — | waiting | — |",
    "| R3 | c | i | s | R99 | planned | — |",
  );
  assert.equal(rcOf(unknownBeside, "--derive"), 1, "an unknown status or dependency beside a watch cannot be derived");
  assert.match(errs(unknownBeside, "--derive"), /cannot derive status: R2, R3 open and never ready/);
});

// --sync-next writes status and its companion, removing the ones it no longer carries
test("--sync-next writes status", () => {
  const d = mk(
    "sync-status",
    "| R1 | built | i | s | — | done | — |",
    "| R2 | access | i | s | — | blocked: the owner grants access | — |",
    "| R3 | seen live | i | Verification only | R1 | blocked: 2026-10-20 | — |",
  );
  const readme = join(d, "README.md");
  writeFileSync(
    readme,
    '---\nproject: x\nstatus: monitor\nmonitoring-until: "R2: waiting on the vendor;\n  R3: the first send"\npriority: high\ndescription: A thing\n---\n\n# P\nmonitoring-until: body text is left alone\n',
  );
  sut(d, "--sync-next");
  assert.equal(
    read(readme),
    '---\nproject: x\nstatus: blocked\npriority: high\ndescription: A thing\nblocked-on: "R2: the owner grants access"\n---\n\n# P\nmonitoring-until: body text is left alone\n',
    "monitor waiting on a person becomes blocked; the stale window and its continuation go",
  );
  sut(d, "--set", "R2", "done");
  sut(d, "--sync-next");
  assert.equal(
    read(readme),
    '---\nproject: x\nstatus: monitor\npriority: high\ndescription: A thing\nmonitoring-until: "2026-10-20 — R3: seen live"\n---\n\n# P\nmonitoring-until: body text is left alone\n',
    "with only a dated verification check left it is monitor, the window where blocked-on stood",
  );
  sut(d, "--set", "R3", "done");
  sut(d, "--sync-next");
  assert.equal(
    read(readme),
    "---\nproject: x\nstatus: completed\npriority: high\ndescription: A thing\n---\n\n# P\nmonitoring-until: body text is left alone\n",
    "every row done is completed, with no companion field",
  );
  // A cycle beside a ready row is refused whether or not another row is ready.
  const cyc = mk(
    "sync-cycle-beside-ready",
    "| R1 | ready | i | s | — | planned | — |",
    "| R2 | b | i | s | R3 | planned | — |",
    "| R3 | c | i | s | R1, R2 | planned | — |",
  );
  const cycBefore = read(join(cyc, "README.md"));
  const cr = sut(cyc, "--sync-next");
  assert.equal(cr.rc, 1, "--sync-next refuses a dependency cycle even beside a ready row");
  assert.match(cr.stderr, /R2, R3 .*dependency cycle/, "and names the rows in it");
  assert.equal(read(join(cyc, "README.md")), cycBefore, "and leaves the README alone");
  const doneCycle = mk(
    "sync-cycle-closed",
    "| R1 | ready | i | s | — | planned | — |",
    "| R2 | b | i | s | R3 | done | — |",
    "| R3 | c | i | s | R2 | done | — |",
  );
  assert.equal(rcOf(doneCycle, "--sync-next"), 0, "a cycle among finished rows holds nothing up");
  const stuck = mk("sync-stuck", "| R1 | a | i | s | — | waiting | — |");
  const before = read(join(stuck, "README.md"));
  assert.equal(rcOf(stuck, "--sync-next"), 1, "--sync-next refuses a table it cannot derive");
  assert.equal(read(join(stuck, "README.md")), before, "and leaves the README alone");
});

// listRows is the list mode in-process, for rows-taken.ts: the same rows the
// program prints, and a failure returned as messages rather than written out.
test("listRows returns the list mode's rows and keeps its messages", async () => {
  const { listRows } = await import("./roadmap.ts");
  const d = mk(
    "list-rows",
    "| R1 | a | i | s | — | in-progress | `specs/001-a/` |",
    "| R2 | b | i | s | R1 | planned | — |",
  );
  const program = sut(d).stdout;
  const got = listRows(join(d, "ROADMAP.md"));
  assert.equal(got.ok, true);
  assert.deepEqual(got.messages, []);
  assert.equal(got.rows.map((r) => `${r.join("\t")}\n`).join(""), program, "the same rows the program prints");

  const bad = mk("list-rows-bad", "| R1 | a | i | s | — | in-progress | specs/001-a |");
  const b = listRows(join(bad, "ROADMAP.md"));
  assert.equal(b.ok, false);
  assert.deepEqual(b.rows, []);
  assert.match(b.messages.join("\n"), /R1/, "the message names the row");

  const given = listRows(
    join(d, "ROADMAP.md"),
    Buffer.from(`# Roadmap: t\n\n${HDR}\n| R9 | z | i | s | — | done | — |\n`),
  );
  assert.deepEqual(given.rows, [["R9", "done", "no", "—", "z"]], "given bytes are parsed instead of the file");

  const missing = listRows(join(tmp, "no-such", "ROADMAP.md"));
  assert.equal(missing.ok, false, "a missing file is a failure, not an empty table");
  assert.equal(missing.messages.length, 1);
});

// Each row's Intent comes beside its list fields, which stay as they were.
test("listRows returns each row's Intent beside its rows, which are unchanged", async () => {
  const { listRows } = await import("./roadmap.ts");
  const d = mk(
    "list-intent",
    '| R1 | a | a near-match check. The user said: "yes" | s | — | planned | — |',
    "| R2 | b | their words | s | R1 | planned | — |",
  );
  const got = listRows(join(d, "ROADMAP.md"));
  assert.equal(got.ok, true);
  assert.deepEqual(got.intent, ['a near-match check. The user said: "yes"', "their words"]);
  assert.equal(got.rows.map((r) => `${r.join("\t")}\n`).join(""), sut(d).stdout, "the list output is unchanged");
  const bare = listRows(
    join(d, "ROADMAP.md"),
    Buffer.from("# Roadmap: t\n\n| ID | Status |\n|---|---|\n| R1 | planned |\n"),
  );
  assert.deepEqual(bare.intent, [""], "a table with no Intent column gives each row an empty one");
  const missing = listRows(join(tmp, "no-such", "ROADMAP.md"));
  assert.deepEqual(missing.intent, [], "a failure has no Intent");
});

// A wait with an end date: `blocked: until <date>` is a wait like any other —
// blocked, never a watch, so the project reads blocked rather than monitor —
// and releaseDate() names the day it ends (/project triage lists it from then).
test("blocked: until <date> is a wait that names its release day", async () => {
  const { releaseDate } = await import("./roadmap.ts");
  assert.equal(releaseDate("blocked: until 2026-11-10 the quarter closes"), "2026-11-10");
  assert.equal(releaseDate("blocked: until 2026-11-10"), "2026-11-10", "no reason is still a release day");
  assert.equal(releaseDate("Blocked:  Until 2026-11-10, the quarter"), "2026-11-10", "case and spacing do not matter");
  assert.equal(releaseDate("blocked: 2026-11-10 the quarter closes"), "", "a watch is not a release");
  assert.equal(releaseDate("blocked: until the quarter closes"), "", "no date is no release");
  assert.equal(releaseDate("blocked: until 2026-02-30"), "", "a day that is not on the calendar is no release");
  assert.equal(releaseDate("blocked: until 2026-11-100"), "", "a date followed by a digit is no release");
  assert.equal(releaseDate("planned"), "", "only a blocked row is released");
  assert.equal(releaseDate(""), "");

  assert.equal(
    derive(
      mk(
        "dv-until",
        "| R1 | watch | i | s | — | blocked: 2026-10-20 | — |",
        "| R2 | resume | i | s | — | blocked: until 2026-11-10 the quarter closes | `specs/001-a/` |",
      ),
    ),
    'status: blocked\nblocked-on: "R2: until 2026-11-10 the quarter closes"',
    "a wait with an end date is blocked, ahead of a watch",
  );
  assert.equal(
    derive(
      mk(
        "dv-until-earliest",
        "| R1 | access | i | s | — | blocked: the vendor approving API access | manual |",
        "| R2 | later | i | s | — | blocked: until 2026-11-06 the code freeze ends | manual |",
        "| R3 | sooner | i | s | — | blocked: until 2026-10-29 the release window | manual |",
      ),
    ),
    'status: blocked\nblocked-on: "R3: until 2026-10-29 the release window"',
    "blocked-on names the wait that ends first, over an undated one above it",
  );
});

// ── Another project's row in Depends on ──────────────────────────────────────

/** A project at `<root>/projects/<domain>/<folder>` with a README and these rows. */
function proj(root: string, rel: string, ...rows: string[]): string {
  const d = join(root, rel);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "README.md"), "---\nproject: x\nstatus: active\ndescription: A thing\n---\n\n# Project\n");
  writeFileSync(join(d, "ROADMAP.md"), `# Roadmap: t\n\n${HDR}\n${rows.map((r) => `${r}\n`).join("")}`);
  return d;
}
/** A tree holding other-proj (R2 at `status`) and a waiting project whose R1 depends on `dep`. */
function pair(name: string, status: string, dep = "other-proj R2"): string {
  const root = join(tmp, name);
  proj(
    root,
    "projects/ops/2026-01-02_other-proj",
    "| R1 | first | i | s | — | done | — |",
    `| R2 | the decision | i | s | — | ${status} | manual |`,
  );
  return proj(root, "projects/web/2026-01-01_waiting", `| R1 | migrate | i | s | ${dep} | planned | manual |`);
}

test("another project's open row: not ready, blocked, waits on it", () => {
  const d = pair("fx-open", "planned");
  assert.equal(field(d, "R1", 3), "no", "an open foreign row is not ready");
  assert.equal(errs(d), "", "a resolved foreign row warns nothing");
  assert.equal(derive(d), 'status: blocked\nblocked-on: "R1: waits on other-proj R2"');
  assert.equal(rcOf(d, "--sync-next"), 0);
  const readme = read(join(d, "README.md"));
  assert.match(readme, /^status: blocked$/m);
  assert.match(readme, /^blocked-on: "R1: waits on other-proj R2"$/m);
  assert.doesNotMatch(readme, /^next:/m, "a wait has no next");
});

test("another project's row done, closed or absorbed: ready and active", () => {
  for (const [name, status] of [
    ["fx-done", "done"],
    ["fx-closed", "closed: x"],
    ["fx-absorbed", "absorbed by R1"],
  ] as const) {
    const d = pair(name, status);
    assert.equal(field(d, "R1", 3), "yes", `${status} satisfies`);
    assert.equal(derive(d), 'status: active\nnext: "R1: migrate"', `${status} reads active`);
  }
});

test("a mixed cell is ready only when both are satisfied", () => {
  const root = join(tmp, "fx-mixed");
  proj(root, "projects/ops/2026-01-02_other-proj", "| R2 | d | i | s | — | done | — |");
  const d = proj(
    root,
    "projects/web/2026-01-01_waiting",
    "| R4 | local | i | s | — | planned | — |",
    "| R5 | both | i | s | R4, other-proj R2 | planned | — |",
  );
  assert.equal(field(d, "R5", 3), "no", "the local row is open");
  sut(d, "--set", "R4", "done");
  assert.equal(field(d, "R5", 3), "yes", "both satisfied");
});

test("the domain form and backticks resolve", () => {
  const d = pair("fx-domain", "planned", "`ops/other-proj R2`");
  assert.equal(errs(d), "");
  assert.equal(derive(d), 'status: blocked\nblocked-on: "R1: waits on ops/other-proj R2"');
});

test("an entry that names nothing is an error naming the cell, never a wait", () => {
  const cases: Array<[string, string, RegExp]> = [
    ["fx-unknown-slug", "nobody R2", /^roadmap: R1 depends on nobody R2: no project nobody under projects\/$/],
    ["fx-unknown-id", "other-proj R9", /^roadmap: R1 depends on other-proj R9: other-proj has no row R9$/],
    ["fx-wrong-domain", "data/other-proj R2", /^roadmap: R1 depends on data\/other-proj R2: no project data\/other-proj/],
  ];
  for (const [name, dep, want] of cases) {
    const d = pair(name, "planned", dep);
    assert.equal(field(d, "R1", 3), "no", `${dep} is not ready`);
    assert.match(errs(d), want, `${dep} names the cell`);
    assert.equal(rcOf(d), 0, `${dep} list exits 0, as an unknown local row does`);
    const before = read(join(d, "README.md"));
    assert.equal(rcOf(d, "--sync-next"), 1, `${dep}: --sync-next refuses`);
    assert.equal(read(join(d, "README.md")), before, `${dep}: README.md is byte-unchanged`);
  }
});

test("a foreign table that does not read is an error naming it", () => {
  const d = pair("fx-malformed", "planned");
  writeFileSync(join(tmp, "fx-malformed/projects/ops/2026-01-02_other-proj/ROADMAP.md"), "no table here\n");
  assert.match(
    errs(d),
    /^roadmap: R1 depends on other-proj R2: projects\/ops\/2026-01-02_other-proj\/ROADMAP\.md does not read \(no `# Roadmap` heading in ROADMAP\.md\)$/,
  );
  assert.equal(rcOf(d, "--sync-next"), 1);
});

test("an ambiguous slug names both folders; the domain form settles it", () => {
  const d = pair("fx-ambiguous", "planned");
  proj(join(tmp, "fx-ambiguous"), "projects/web/2026-03-03_other-proj", "| R2 | x | i | s | — | done | — |");
  assert.match(
    errs(d),
    /other-proj names more than one project \(projects\/ops\/2026-01-02_other-proj, projects\/web\/2026-03-03_other-proj\) — write <domain>\/other-proj/,
  );
  const settled = proj(
    join(tmp, "fx-ambiguous"),
    "projects/web/2026-01-05_settled",
    "| R1 | c | i | s | web/other-proj R2 | planned | — |",
  );
  assert.equal(field(settled, "R1", 3), "yes", "web's R2 is done");
});

test("no projects root: unresolved; --projects-root finds a scratch copy's projects", () => {
  const scratch = join(tmp, "fx-noroot");
  mkdirSync(scratch, { recursive: true });
  writeFileSync(
    join(scratch, "ROADMAP.md"),
    `# Roadmap: t\n\n${HDR}\n| R1 | c | i | s | other-proj R2 | planned | — |\n`,
  );
  assert.match(errs(scratch), /R1 depends on other-proj R2: no projects\/ folder above this table/);
  assert.equal(field(scratch, "R1", 3), "no");
  const root = join(tmp, "fx-root");
  proj(root, "projects/ops/2026-01-02_other-proj", "| R2 | d | i | s | — | done | — |");
  const r = sut(scratch, "--projects-root", root);
  assert.equal(r.stderr, "");
  assert.equal(cs(r.stdout), "R1\tplanned\tyes\t—\tc", "--projects-root resolves");
  assert.equal(rcOf(scratch, "--projects-root", join(tmp, "no-such")), 2, "a missing root is usage");
});

test("a self-reference reads the same table", () => {
  const root = join(tmp, "fx-self");
  const d = proj(
    root,
    "projects/ops/2026-01-02_self",
    "| R1 | a | i | s | — | planned | — |",
    "| R2 | b | i | s | self R1 | planned | — |",
  );
  assert.equal(field(d, "R2", 3), "no");
  sut(d, "--set", "R1", "done");
  assert.equal(field(d, "R2", 3), "yes");
});

// A cycle through a qualified entry —
// one naming this same project, or another project's row — beside a ready row.
test("a local entry naming a row whose status does not read is unresolved, as a qualified one is", async () => {
  const d = mk("fx-local-unknown", "| R1 | a | i | s | — | don | — |", "| R2 | b | i | s | R1 | planned | — |");
  const { listRows } = await import(SUT);
  const listed = listRows(join(d, "ROADMAP.md"));
  assert.equal(listed.deps[1][0].state, "unresolved");
});

test("a cycle through a qualified entry or another project is refused beside a ready row", () => {
  const selfRoot = join(tmp, "fx-cycle-self");
  const self = proj(
    selfRoot,
    "projects/ops/2026-01-02_loop",
    "| R1 | ready | i | s | — | planned | — |",
    "| R2 | b | i | s | ops/loop R3 | planned | — |",
    "| R3 | c | i | s | R2 | planned | — |",
  );
  const sr = sut(self, "--sync-next");
  assert.equal(sr.rc, 1, "a cycle through a self-qualified entry is refused");
  assert.match(sr.stderr, /R2, R3 open and never ready \(a dependency cycle\)/);

  const root = join(tmp, "fx-cycle-cross");
  proj(root, "projects/ops/2026-01-02_beta", "| R1 | b1 | i | s | alpha R2 | planned | — |");
  const alpha = proj(
    root,
    "projects/ops/2026-01-01_alpha",
    "| R1 | ready | i | s | — | planned | — |",
    "| R2 | a2 | i | s | beta R1 | planned | — |",
  );
  const before = read(join(alpha, "README.md"));
  const cr = sut(alpha, "--sync-next");
  assert.equal(cr.rc, 1, "a cycle through another project's row is refused");
  assert.match(cr.stderr, /R2, beta R1 open and never ready \(a dependency cycle\)/);
  assert.equal(read(join(alpha, "README.md")), before);

  const okRoot = join(tmp, "fx-cycle-none");
  proj(okRoot, "projects/ops/2026-01-02_beta", "| R1 | b1 | i | s | alpha R1 | planned | — |");
  const fine = proj(
    okRoot,
    "projects/ops/2026-01-01_alpha",
    "| R1 | ready | i | s | — | planned | — |",
    "| R2 | a2 | i | s | beta R1 | planned | — |",
  );
  assert.equal(rcOf(fine, "--sync-next"), 0, "a chain through another project that does not return is no cycle");
});

test("an open foreign entry beside an unknown one: refused, README unchanged", () => {
  const d = pair("fx-hidden-typo", "planned", "other-proj R2, nobody R1");
  const before = read(join(d, "README.md"));
  const r = sut(d, "--sync-next");
  assert.equal(r.rc, 1, "never a wait while an entry is unresolved");
  assert.match(r.stderr, /cannot derive status: R1 open, none ready or blocked/);
  assert.equal(read(join(d, "README.md")), before);
});

test("a waiting row beside a dated watch still reads blocked", () => {
  const root = join(tmp, "fx-watch");
  proj(root, "projects/ops/2026-01-02_other-proj", "| R2 | d | i | s | — | planned | — |");
  const d = proj(
    root,
    "projects/web/2026-01-01_waiting",
    "| R1 | watch | i | s | — | blocked: 2026-10-20 | — |",
    "| R2 | migrate | i | s | other-proj R2 | planned | manual |",
  );
  assert.equal(derive(d), 'status: blocked\nblocked-on: "R2: waits on other-proj R2"');
});

test("listRows returns each row's dependency results; the list output is unchanged", async () => {
  const { listRows } = await import("./roadmap.ts");
  const root = join(tmp, "fx-listrows");
  proj(root, "projects/ops/2026-01-02_other-proj", "| R2 | the decision | i | s | — | planned | — |");
  const d = proj(
    root,
    "projects/web/2026-01-01_waiting",
    "| R1 | a | i | s | — | done | — |",
    "| R3 | c | i | s | R1, other-proj R2, nobody R4 | planned | — |",
  );
  const got = listRows(join(d, "ROADMAP.md"));
  assert.equal(got.rows.map((r) => `${r.join("\t")}\n`).join(""), sut(d).stdout, "byte-identical to the program");
  assert.deepEqual(got.dependsOn, ["—", "R1, other-proj R2, nobody R4"]);
  assert.deepEqual(got.deps[0], []);
  assert.deepEqual(
    got.deps[1]?.map((x) => [x.project, x.id, x.state, x.feature]),
    [
      ["", "R1", "satisfied", ""],
      ["other-proj", "R2", "open", "the decision"],
      ["nobody", "R4", "unresolved", ""],
    ],
  );
  const none = listRows(join(d, "ROADMAP.md"), undefined, { projectsRoot: null });
  assert.equal(none.deps[1]?.[1]?.state, "unresolved", "projectsRoot null resolves nothing");
});

test("the list output of an existing table is byte-identical", () => {
  const d = mk(
    "fx-bytes",
    "| R1 | a | i | s | — | done | — |",
    "| R2 | b | i | s | R1, R3 | planned | `specs/002-b/` |",
    "| R3 | c | i | s | — | blocked: vendor | manual |",
  );
  assert.equal(
    sut(d).stdout,
    "R1\tdone\tno\t—\ta\nR2\tplanned\tno\tspecs/002-b\tb\nR3\tblocked: vendor\tno\tmanual\tc\n",
  );
});

test("matchProject: exact folder names, any date, ambiguity reported", async () => {
  const { matchProject } = await import("./roadmap.ts");
  const rels = [
    "projects/a/2026-01-01_x",
    "projects/b/2026-02-02_x",
    "projects/a/2026-01-01_xy",
    "projects/a/2026-01-01_y",
  ];
  assert.deepEqual(matchProject(rels, "y"), { rel: "projects/a/2026-01-01_y" });
  assert.deepEqual(matchProject(rels, "x", "b"), { rel: "projects/b/2026-02-02_x" });
  assert.match(String((matchProject(rels, "x") as { error: string }).error), /more than one/);
  assert.match(String((matchProject(rels, "z") as { error: string }).error), /no project z/);
  assert.match(String((matchProject([], "x") as { error: string }).error), /no project x/);
});

test("another project's row with an unknown status is unresolved, never silently open", () => {
  const d = pair("fx-typo-status", "don");
  assert.equal(errs(d), "roadmap: R1 depends on other-proj R2: other-proj R2 has unknown status");
  assert.equal(field(d, "R1", 3), "no");
  assert.equal(rcOf(d, "--sync-next"), 1, "never a wait on a row whose status does not read");
});

test("a same-named folder holding no ROADMAP.md is no candidate", () => {
  const d = pair("fx-stray", "done");
  mkdirSync(join(tmp, "fx-stray/projects/web/2026-05-05_other-proj"), { recursive: true });
  assert.equal(errs(d), "", "a stray folder makes nothing ambiguous");
  assert.equal(field(d, "R1", 3), "yes");
});

// --check: an explicit row may be built only when it is ready, names a spec,
// and that spec is on disk and still owed work; every reason is named
test("--check", () => {
  const d = mk(
    "chk",
    "| R1 | a | i | s | — | done | — |",
    "| R2 | b | i | s | — | planned | — |",
    "| R3 | c | i | s | R1, R2 | planned | `specs/003-c/` |",
    "| R4 | d | i | s | R1 | planned | `specs/004-d/` |",
    "| R5 | e | i | s | R1 | planned | — |",
    "| R6 | f | i | s | — | blocked: vendor reply | `specs/006-f/` |",
    "| R7 | g | i | s | R1 | in-progress | `specs/007-g/` |",
    "| R8 | h | i | s | R1 | planned | `specs/008-h/` |",
  );
  for (const n of ["003-c", "004-d", "006-f", "007-g"]) {
    mkdirSync(join(d, "specs", n), { recursive: true });
    writeFileSync(join(d, "specs", n, "spec.md"), "# spec\n");
  }
  writeFileSync(join(d, "specs/007-g/report.md"), "---\nspec: 007-g\nspec-status: complete\n---\n");
  assert.equal(cs(sut(d, "--check", "r4").stdout), "specs/004-d", "--check a ready row prints its Sub-spec");
  assert.equal(rcOf(d, "--check", "R4"), 0, "--check a ready row exits 0");
  assert.equal(
    errs(d, "--check", "R3"),
    "roadmap: R3 not ready: depends on R2, which is `planned`",
    "--check names the unmet dependency",
  );
  assert.equal(rcOf(d, "--check", "R6"), 1, "--check a blocked row exits 1");
  assert.equal(
    errs(d, "--check", "R6"),
    "roadmap: R6 not ready: its Status is `blocked: vendor reply`",
    "--check a blocked row says why",
  );
  assert.equal(
    errs(d, "--check", "R1"),
    "roadmap: R1 not ready: its Status is `done`\nroadmap: R1 not ready: no spec yet (Sub-spec is —) — run /project",
    "--check a done row says why",
  );
  assert.equal(
    errs(d, "--check", "R5"),
    "roadmap: R5 not ready: no spec yet (Sub-spec is —) — run /project",
    "--check a row with no spec",
  );
  assert.equal(
    errs(d, "--check", "R7"),
    "roadmap: R7 not ready: its spec specs/007-g is already complete — /close flips the row to done",
    "--check a spec already complete",
  );
  assert.equal(
    errs(d, "--check", "R8"),
    "roadmap: R8 not ready: its Sub-spec specs/008-h is not on disk — run /project",
    "--check a Sub-spec not on disk",
  );
  assert.equal(rcOf(d, "--check", "R99"), 1, "--check a missing row exits 1");
  assert.equal(rcOf(d, "--check"), 2, "--check with no ID is usage");
});

// Writers lock the project: a live holder makes --set wait, then give up
// without writing; a dead holder's lock is taken over; the mode survives
test("writers lock the project", async () => {
  const d = mk("lock", "| R1 | a | i | s | — | planned | — |", "| R2 | b | i | s | — | planned | — |");
  const rm = join(d, "ROADMAP.md");
  const lock = join(d, ".roadmap.lock");
  chmodSync(rm, 0o640);
  const live = spawn("sleep", ["30"], { stdio: "ignore" });
  const gone = new Promise((res) => live.once("exit", res));
  try {
    symlinkSync(String(live.pid), lock);
    const before = readFileSync(rm);
    assert.equal(
      sutEnv({ ROADMAP_LOCK_WAIT: "1" }, d, "--set", "R1", "done").rc,
      1,
      "--set waits out a live lock, then exits 1",
    );
    assert.ok(readFileSync(rm).equals(before), "…having written nothing");
    assert.match(
      sutEnv({ ROADMAP_LOCK_WAIT: "1" }, d, "--sync-next").stderr,
      /another session is writing this project/,
      "--sync-next honours the lock too",
    );
  } finally {
    live.kill();
    await gone;
  }
  assert.equal(sutEnv({ ROADMAP_LOCK_WAIT: "5" }, d, "--set", "R1", "done").rc, 0, "a dead holder's lock is taken over");
  let held = true;
  try {
    lstatSync(lock);
  } catch {
    held = false;
  }
  assert.equal(held, false, "…and released after");
  assert.equal(existsSync(`${lock}.takeover`), false, "…and the takeover guard is gone");
  assert.equal(statSync(rm).mode & 0o777, 0o640, "…and the file mode is kept");
  assert.deepEqual(
    readdirSync(d).filter((n) => n.startsWith("ROADMAP.md.")),
    [],
    "…and no temp file is left",
  );
});

// Many writers at once: every row's update survives
test("parallel --set loses no row", async () => {
  const rows: string[] = [];
  for (let i = 1; i <= 12; i++) rows.push(`| R${i} | f${i} | i | s | — | planned | — |`);
  const d = mk("par", ...rows);
  const codes = await Promise.all(
    rows.map(
      (_, i) =>
        new Promise<number | null>((res) => {
          const c = spawn(process.execPath, [...NODE_ARGS, d, "--set", `R${i + 1}`, "in-progress"], {
            stdio: "ignore",
          });
          c.once("exit", (code) => res(code));
        }),
    ),
  );
  assert.deepEqual(codes, Array(12).fill(0), "every writer exits 0");
  assert.equal(grepLines(read(join(d, "ROADMAP.md")), /\| in-progress \|/, true).length, 12, "parallel --set loses no row");
});

// ── Which projects name these ───────────────

/** A repo root holding `projects/<domain>/<folder>/ROADMAP.md` for each entry. */
function world(name: string, tables: Record<string, string[] | string>): string {
  const root = join(tmp, name);
  for (const [rel, rows] of Object.entries(tables)) {
    mkdirSync(join(root, rel), { recursive: true });
    const body = typeof rows === "string" ? rows : `# Roadmap: t\n\n${HDR}\n${rows.map((r) => `${r}\n`).join("")}`;
    writeFileSync(join(root, rel, "ROADMAP.md"), body);
  }
  return root;
}
const P = "projects/demo/2026-01-02_other-proj";
const Q = "projects/fin/2026-01-01_waiting";
const U = "projects/fin/2026-01-03_unrelated";
const dep = (on: string, status = "planned") => `| R1 | convert | i | s | ${on} | ${status} | — |`;

test("projectFolders: every projects/<domain>/<folder> holding a ROADMAP.md", async () => {
  const { projectFolders } = await import("./roadmap.ts");
  const root = world("fx-folders", { [P]: [dep("—")], [Q]: [dep("—")] });
  mkdirSync(join(root, "projects/fin/2026-02-02_no-table"), { recursive: true });
  assert.deepEqual(projectFolders(root).sort(), [P, Q]);
  assert.deepEqual(projectFolders(join(tmp, "fx-no-projects-here")), []);
});

test("projectsNaming: land's resync set — any entry naming a dir, resolved or not", async () => {
  const { projectsNaming } = await import("./roadmap.ts");
  const root = world("fx-naming", {
    [P]: [dep("—")],
    [Q]: [dep("other-proj R9")],
    [U]: [dep("demo/other-proj R2")],
    "projects/fin/2026-01-04_unnamed": [dep("—")],
    "projects/ops/2026-01-05_ambig": [dep("other-proj R1")],
    "projects/other/2026-02-01_other-proj": [dep("—")],
    "projects/fin/2026-01-06_broken": "no table here\n",
  });
  assert.deepEqual(
    projectsNaming(root, [P]).sort(),
    ["projects/fin/2026-01-01_waiting", "projects/fin/2026-01-03_unrelated", "projects/ops/2026-01-05_ambig"],
    "any row, by slug or domain/slug; an entry ambiguous across two domains still counts",
  );
  assert.deepEqual(projectsNaming(root, ["apps/x/y", "projects/demo/not-dated"]), [], "outside the dated shape");
  assert.deepEqual(projectsNaming(root, []), []);
});

test("rowsFinished: rows done or closed after and not before", async () => {
  const { rowsFinished } = await import("./roadmap.ts");
  const t = (...rows: string[]) => Buffer.from(`# Roadmap: t\n\n${HDR}\n${rows.map((r) => `${r}\n`).join("")}`);
  const row = (id: string, status: string) => `| ${id} | f | i | s | — | ${status} | — |`;
  const before = t(
    row("R1", "planned"),
    row("R2", "in-progress"),
    row("R3", "planned"),
    row("R4", "done"),
    row("R5", "planned"),
  );
  const after = t(
    row("R1", "done"),
    row("R2", "closed: dropped"),
    row("R3", "absorbed by R2"),
    row("R4", "done"),
    row("R5", "blocked: until 2026-12-01 a hold"),
    row("R6", "done"),
  );
  assert.deepEqual(rowsFinished(before, after), ["R1", "R2", "R3", "R6"]);
  assert.deepEqual(rowsFinished(null, after), ["R1", "R2", "R3", "R4", "R6"], "no table before: every finished row");
  assert.deepEqual(rowsFinished(after, after), []);
  const bad = rowsFinished(before, Buffer.from("no heading\n"));
  assert.match(String((bad as { error: string }).error), /no `# Roadmap` heading/);
  assert.match(String((rowsFinished(Buffer.from("x\n"), after) as { error: string }).error), /no `# Roadmap` heading/);
});

test("projectsWaitingOn: only an entry resolving to a finished row", async () => {
  const { projectsWaitingOn } = await import("./roadmap.ts");
  const root = world("fx-waiting", {
    [P]: [dep("—")],
    [Q]: [dep("other-proj R4")],
    [U]: [dep("other-proj R9")],
    "projects/fin/2026-01-04_by-domain": [dep("demo/other-proj r4")],
    "projects/fin/2026-01-05_local": [dep("R4")],
    "projects/fin/2026-01-06_missing-row": [dep("other-proj R7")],
    "projects/fin/2026-01-07_broken": "no table here\n",
  });
  const finished = new Map([[P, new Set(["R4"])]]);
  const got = projectsWaitingOn(root, finished);
  assert.deepEqual(got.rels.sort(), ["projects/fin/2026-01-01_waiting", "projects/fin/2026-01-04_by-domain"]);
  assert.deepEqual(got.unreadable, [
    { rel: "projects/fin/2026-01-07_broken", why: "no `# Roadmap` heading in ROADMAP.md" },
  ]);
  assert.deepEqual(projectsWaitingOn(join(tmp, "fx-nothing-at-all"), new Map()), { rels: [], unreadable: [] });
  assert.deepEqual(projectsWaitingOn(root, new Map([[P, new Set<string>()]])), { rels: [], unreadable: [] });

  // A second other-proj in another domain makes the bare entry ambiguous: it resolves to nothing.
  const amb = world("fx-waiting-amb", {
    [P]: [dep("—")],
    "projects/other/2026-02-01_other-proj": [dep("—")],
    [Q]: [dep("other-proj R4")],
  });
  assert.deepEqual(projectsWaitingOn(amb, finished).rels, []);
});

test("waitingOn: the same answer over any reader of the tables", async () => {
  const { waitingOn } = await import("./roadmap.ts");
  const t = (...rows: string[]) => Buffer.from(`# Roadmap: t\n\n${HDR}\n${rows.map((r) => `${r}\n`).join("")}`);
  const tables = new Map<string, Buffer>([
    [P, t(dep("—"))],
    [Q, t(dep("other-proj R4"))],
    [U, t(dep("other-proj R9"))],
    ["projects/fin/2026-01-07_broken", Buffer.from("no table here\n")],
  ]);
  const got = waitingOn([...tables.keys()], (rel) => tables.get(rel) as Buffer, new Map([[P, new Set(["R4"])]]));
  assert.deepEqual(got.rels, [Q]);
  assert.deepEqual(got.unreadable, [
    { rel: "projects/fin/2026-01-07_broken", why: "no `# Roadmap` heading in ROADMAP.md" },
  ]);
  let reads = 0;
  waitingOn(
    [...tables.keys()],
    () => {
      reads++;
      return Buffer.from("");
    },
    new Map(),
  );
  assert.equal(reads, 0, "nothing finished reads no table");
});

test("projectsWaitingOn: a table it cannot read is unreadable, and the rest still answer", async () => {
  const { projectsWaitingOn } = await import("./roadmap.ts");
  const { chmodSync } = await import("node:fs");
  const root = world("fx-waiting-eacces", {
    [P]: [dep("—")],
    [Q]: [dep("other-proj R4")],
    "projects/fin/2026-01-08_locked": [dep("other-proj R4")],
  });
  const locked = join(root, "projects/fin/2026-01-08_locked/ROADMAP.md");
  chmodSync(locked, 0o000);
  try {
    const got = projectsWaitingOn(root, new Map([[P, new Set(["R4"])]]));
    assert.deepEqual(got.rels, [Q]);
    assert.equal(got.unreadable.length, 1);
    assert.equal(got.unreadable[0]?.rel, "projects/fin/2026-01-08_locked");
    assert.match(String(got.unreadable[0]?.why), /EACCES/);
  } finally {
    chmodSync(locked, 0o644);
  }
});

test("waitingOn: a reader's own exit propagates; only a read error is the table's", async () => {
  const { waitingOn } = await import("./roadmap.ts");
  const exit = { code: 1 }; // what cli-exit throws: not an Error
  assert.throws(
    () =>
      waitingOn(
        [P, Q],
        () => {
          throw exit;
        },
        new Map([[P, new Set(["R4"])]]),
      ),
    (e: unknown) => e === exit,
  );
});

test("a tab inside a cell never adds a field: each row lists as exactly five tab fields", () => {
  const d = mk("tab-in-cell", "| R1 | Call\tbroker | i | s | — | planned | manual |");
  const lines = list(d).split("\n");
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0]?.split("\t"), ["R1", "planned", "yes", "manual", "Call broker"]);
});

// check-scripts.test.ts — boundary rows for check-scripts.ts: all five parts,
// the script definition, the six pairing shapes, the library carve-out with its
// specifier resolution, the bash tier part (c) derives, the no-args / --since
// scans land.ts actually calls, --all, explicit paths, caller errors and
// Contextium's shipped-script rule.
//
// Run: node --test --experimental-strip-types .agents/checks/check-scripts.test.ts
//
// Every fixture lives in a real `git init`-ed repo, because the incremental
// modes read `git diff` and `git ls-files --others`; a bare scratch directory
// cannot reach them. The program is SPAWNED, never imported. HOME points into
// the scratch folder, so nothing it runs can reach a real home.
//
// Part (c) refuses bash outside its tier under .agents/, so the (a)/(b) rows
// plant TypeScript programs (`prog`), and the rows that are about how a shell
// `source` resolves make their bash files tier 1 the way a workbench does — a
// hook command in a harness's hook config, here `.agents/hooks/claude-hooks.json`
// (`tier`).

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "check-scripts.ts");
const TMP = mkdtempSync(join(tmpdir(), "check-scripts-test-"));
const HOME = join(TMP, "home");
mkdirSync(HOME);
after(() => rmSync(TMP, { recursive: true, force: true }));

interface Run {
  out: string;
  err: string;
  rc: number;
}

function git(repo: string, ...args: string[]): void {
  execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
}

/** A fresh repo with one baseline commit. */
let n = 0;
function newrepo(): string {
  n += 1;
  const repo = join(TMP, `repo${n}`);
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "tester");
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  commitAll(repo, "seed");
  return repo;
}

function commitAll(repo: string, msg: string): void {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", msg);
}

/** A file under the repo, folders made; `printf '%s\n'` of the content. */
function f(repo: string, rel: string, content = "# a file"): void {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), `${content}\n`);
}

/** Runs the check from `cwd`; stdout and stderr lose their trailing newlines,
 *  as `$(…)` did. */
function run(cwd: string, ...args: string[]): Run {
  const res = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, HOME },
  });
  return {
    out: (res.stdout ?? "").replace(/\n+$/, ""),
    err: (res.stderr ?? "").replace(/\n+$/, ""),
    rc: res.status ?? -1,
  };
}

const SHEBANG = "#!/usr/bin/env -S node --experimental-strip-types";

/** A TypeScript program: a shebang makes it a script wherever it sits. */
function prog(repo: string, rel: string, body = "process.argv;"): void {
  f(repo, rel, `${SHEBANG}\n${body}`);
}

/** Every `.sh` in the fixture named by a hook command in
 *  `.agents/hooks/claude-hooks.json`, so part (c) puts it in the tier and the row tests
 *  only what it was written for. Called again after the fixture changes. */
function tier(repo: string): void {
  const out = execFileSync("git", ["-C", repo, "ls-files", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  });
  const shs = out.split("\n").filter((p) => p.endsWith(".sh") && !p.includes("node_modules/"));
  const hooks = shs.map((p) => ({ type: "command", command: `bash "$CLAUDE_PROJECT_DIR/${p}"` }));
  f(repo, ".agents/hooks/claude-hooks.json", JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks }] } }));
}

/** The stderr lines of one part. */
function part(err: string, letter: string): string[] {
  return err.split("\n").filter((l) => l.includes(`: (${letter}) `));
}

function lines(s: string): number {
  return s === "" ? 0 : s.split("\n").length;
}

// ── (1)(2) Part (a): a script with no test, then with one ────────────────

test("part (a): a script with no test, then with one", async (t) => {
  const repo = newrepo();
  prog(repo, ".agents/skills/x/scripts/a.ts");
  let r = run(repo, "--all");
  await t.test("an uncovered script fails", () => assert.equal(r.rc, 1));
  await t.test("…with the one-line FAIL summary", () =>
    assert.equal(r.out, "FAIL — 1 script(s) checked, 1 violation(s)"),
  );
  await t.test("…and the (a) line naming the six shapes", () =>
    assert.equal(
      r.err,
      ".agents/skills/x/scripts/a.ts: (a) no test — expected a.test.ts beside it, or tests/a.test.ts in its folder or parent",
    ),
  );

  f(repo, ".agents/skills/x/scripts/a.test.ts", 'spawnSync("node", ["a.ts"]);');
  r = run(repo, "--all");
  await t.test("a sibling .test.ts covers it", () => assert.equal(r.rc, 0));
  await t.test("…and the summary counts one", () => assert.equal(r.out, "OK — 1 script(s) checked"));
  await t.test("…with nothing on stderr", () => assert.equal(r.err, ""));
});

// ── (3)(4) Pairing shapes: cross-extension, tests/, ../tests/ ────────────

test("pairing shapes", async (t) => {
  const repo = newrepo();
  f(repo, ".agents/skills/x/scripts/a.sh");
  f(repo, ".agents/skills/x/scripts/a.test.ts", 'spawnSync("bash", ["a.sh"])');
  f(repo, ".agents/skills/x/scripts/b.ts", "process.argv");
  f(repo, ".agents/skills/x/scripts/tests/b.test.sh", "bash ../b.ts");
  f(repo, ".agents/skills/x/scripts/c.ts", "process.argv");
  f(repo, ".agents/skills/x/tests/c.test.ts", "spawnSync");
  f(repo, ".agents/skills/y/scripts/d.sh");
  f(repo, ".agents/skills/y/tests/d.test.ts", "spawnSync");
  tier(repo);
  const r = run(repo, "--all");
  await t.test(".test.ts pairs a .sh, tests/ and ../tests/ pair", () => assert.equal(r.rc, 0));
  await t.test("…four scripts counted (the tests are not scripts)", () =>
    assert.equal(r.out, "OK — 4 script(s) checked"),
  );
});

// ── (5)(6)(6b)(6c) Part (b): a program's test imports it; then it is a library ─

test("part (b): program versus library", async (t) => {
  let repo = newrepo();
  f(repo, ".agents/skills/x/scripts/b.ts", "export const f = 1;");
  f(repo, ".agents/skills/x/scripts/b.test.ts", 'import { f } from "./b.ts";');
  let r = run(repo, "--all");
  await t.test("a program test that imports its subject fails", () => assert.equal(r.rc, 1));
  await t.test("…one violation", () => assert.equal(r.out, "FAIL — 1 script(s) checked, 1 violation(s)"));
  await t.test("…naming the test and the subject", () =>
    assert.equal(
      r.err,
      ".agents/skills/x/scripts/b.test.ts: (b) imports its subject .agents/skills/x/scripts/b.ts — run it as a subprocess",
    ),
  );

  f(repo, ".agents/skills/x/scripts/c.ts", 'import { f } from "./b.ts";');
  f(repo, ".agents/skills/x/scripts/c.test.ts", 'spawnSync("node", ["c.ts"]);');
  r = run(repo, "--all");
  await t.test("once a non-test file imports it, b.ts is a library and its import test passes", () =>
    assert.equal(r.rc, 0),
  );
  await t.test("…two scripts counted", () => assert.equal(r.out, "OK — 2 script(s) checked"));

  // (6b) Another file with the same stem, imported from a different folder.
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/b.ts", "export const f = 1;");
  f(repo, ".agents/skills/x/scripts/b.test.ts", 'import { f } from "./b.ts";');
  f(repo, ".agents/skills/y/scripts/b.ts", "export const g = 2;");
  f(repo, ".agents/skills/y/scripts/b.test.ts", 'spawnSync("node", ["b.ts"]);');
  f(repo, ".agents/skills/y/scripts/c.ts", 'import { g } from "./b.ts";');
  f(repo, ".agents/skills/y/scripts/c.test.ts", 'spawnSync("node", ["c.ts"]);');
  r = run(repo, "--all");
  await t.test("an import of a same-stem file elsewhere does not make this one a library", () => assert.equal(r.rc, 1));
  await t.test("…the x one is still a program", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/b.test.ts: (b) imports its subject .agents/skills/x/scripts/b.ts"), r.err),
  );
  await t.test("…the y one is a library", () => assert.ok(!r.err.includes(".agents/skills/y/scripts/b.test.ts"), r.err));

  // (6c) The only importer is deleted in a worktree: --since catches it
  // although neither the subject nor its test changed.
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/b.ts", "export const f = 1;");
  f(repo, ".agents/skills/x/scripts/b.test.ts", 'import { f } from "./b.ts";');
  f(repo, ".agents/skills/x/scripts/c.ts", 'import { f } from "./b.ts";');
  f(repo, ".agents/skills/x/scripts/c.test.ts", 'spawnSync("node", ["c.ts"]);');
  commitAll(repo, "library and importer");
  r = run(repo, "--since", "main");
  await t.test("clean at the trunk", () => assert.equal(r.rc, 0));
  git(repo, "checkout", "-q", "-b", "work");
  git(repo, "rm", "-q", ".agents/skills/x/scripts/c.ts", ".agents/skills/x/scripts/c.test.ts");
  git(repo, "commit", "-q", "-m", "drop the importer");
  r = run(repo, "--since", "main");
  await t.test("deleting the only importer turns the import test into a (b) violation", () => assert.equal(r.rc, 1));
  await t.test("…naming b.test.ts", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/b.test.ts: (b) imports its subject .agents/skills/x/scripts/b.ts"), r.err),
  );
  await t.test("…while the deleted script is skipped and nothing else changed", () =>
    assert.equal(r.out, "FAIL — 0 script(s) checked, 1 violation(s)"),
  );
});

// ── (7) Shell source, sibling-library import, comments ───────────────────

test("shell source, sibling libraries, comments", async (t) => {
  let repo = newrepo();
  f(repo, ".agents/skills/x/scripts/p.sh", "echo program");
  f(repo, ".agents/skills/x/scripts/p.test.sh", 'source "$(dirname "$0")/p.sh"');
  tier(repo);
  let r = run(repo, "--all");
  await t.test("a test that sources a program .sh fails (b)", () => assert.equal(r.rc, 1));
  await t.test("…naming it", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/p.test.sh: (b) imports its subject .agents/skills/x/scripts/p.sh"), r.err),
  );

  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/lib.sh", "helper() { :; }");
  f(repo, ".agents/skills/x/scripts/lib.test.sh", 'source "$(dirname "$0")/lib.sh"; helper');
  f(repo, ".agents/skills/x/scripts/p.sh", 'source "$(dirname "$0")/lib.sh"; helper');
  f(repo, ".agents/skills/x/scripts/p.test.sh", '. "$(dirname "$0")/lib.sh"\nbash "$(dirname "$0")/p.sh"');
  tier(repo);
  r = run(repo, "--all");
  await t.test("a test that spawns its subject and sources a sibling library passes", () => assert.equal(r.rc, 0));
  await t.test("…two scripts", () => assert.equal(r.out, "OK — 2 script(s) checked"));

  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/p.sh", "echo program");
  f(
    repo,
    ".agents/skills/x/scripts/p.test.sh",
    '# see p.sh for the contract; source p.sh is NOT what we do\nbash "$(dirname "$0")/p.sh"',
  );
  f(repo, ".agents/skills/x/scripts/q.ts", "process.argv");
  f(
    repo,
    ".agents/skills/x/scripts/q.test.ts",
    '// this test used to `import { x } from "./q.ts"` — it spawns now\nspawnSync("node", ["q.ts"]);',
  );
  tier(repo);
  r = run(repo, "--all");
  await t.test("a comment mentioning the file is not an import", () => assert.equal(r.rc, 0));

  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/q.ts", "process.argv");
  f(repo, ".agents/skills/x/scripts/q.test.ts", 'import { x } from "./q.ts";\nspawnSync("node", ["q.ts"]);');
  tier(repo);
  r = run(repo, "--all");
  await t.test("a test that both imports and spawns its subject is still (b)", () => assert.equal(r.rc, 1));

  // A tests/ subfolder test importing ../subject resolves to the subject.
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/r.ts", "process.argv");
  f(repo, ".agents/skills/x/scripts/tests/r.test.ts", 'import { r } from "../r.ts";');
  tier(repo);
  r = run(repo, "--all");
  await t.test("tests/<stem>.test.ts importing ../<stem>.ts is (b)", () => assert.equal(r.rc, 1));
  await t.test("…naming the tests/ path", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/tests/r.test.ts: (b) imports its subject .agents/skills/x/scripts/r.ts"), r.err),
  );

  // A library source built at run time from a tests/ folder: `$HERE/../lib.sh`.
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/lib.sh", "helper() { :; }");
  f(repo, ".agents/skills/x/scripts/tests/lib.test.sh", 'DIR="$(dirname "$0")"\nsource "$DIR/../lib.sh"');
  f(repo, ".agents/skills/x/scripts/user.sh", 'SCRIPT_DIR="$(dirname "$0")"\nsource "$SCRIPT_DIR/lib.sh"');
  f(repo, ".agents/skills/x/scripts/tests/user.test.sh", "bash ../user.sh");
  tier(repo);
  r = run(repo, "--all");
  await t.test("a run-time-built source from a sibling makes lib.sh a library", () => assert.equal(r.rc, 0));

  // A run-time-built source from a tests/ folder up to its program: still (b).
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/p.sh", "echo program");
  f(repo, ".agents/skills/x/scripts/tests/p.test.sh", 'source "$(dirname "$0")/../p.sh"');
  tier(repo);
  r = run(repo, "--all");
  await t.test("tests/<stem>.test.sh sourcing ../<stem>.sh at run time is (b)", () => assert.equal(r.rc, 1));
  await t.test("…naming the tests/ path", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/tests/p.test.sh: (b) imports its subject .agents/skills/x/scripts/p.sh"), r.err),
  );

  // Two paired tests: the clean one does not excuse the importing one.
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/q.ts", "process.argv");
  f(repo, ".agents/skills/x/scripts/q.test.sh", 'bash "$(dirname "$0")/../../run.sh" x/scripts/q.ts');
  f(repo, ".agents/skills/x/scripts/q.test.ts", 'import { q } from "./q.ts";');
  tier(repo);
  r = run(repo, "--all");
  await t.test("a clean .test.sh beside an importing .test.ts is still (b)", () => assert.equal(r.rc, 1));
  await t.test("…naming the importing one", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/q.test.ts: (b) imports its subject .agents/skills/x/scripts/q.ts"), r.err),
  );
});

// ── (8)(9) The script definition ─────────────────────────────────────────

test("the script definition", async (t) => {
  let repo = newrepo();
  prog(repo, ".agents/skills/x/references/x.ts");
  prog(repo, ".agents/skills/x/scripts/x.template.ts");
  prog(repo, ".agents/skills/x/scripts/x.test.ts");
  prog(repo, ".agents/skills/x/scripts/tests/helper.ts");
  prog(repo, ".agents/skills/x/templates/t.ts");
  f(repo, ".agents/skills/x/node_modules/m/bin.sh");
  let r = run(repo, "--all");
  await t.test("references/, templates, tests, node_modules and .test. are not scripts", () => assert.equal(r.rc, 0));
  await t.test("…zero counted", () => assert.equal(r.out, "OK — 0 script(s) checked"));

  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/a.py", "#!/usr/bin/env python3");
  f(repo, ".agents/skills/x/scripts/b.mjs", "#!/usr/bin/env node");
  f(repo, ".agents/skills/x/scripts/c.ts", "process.argv");
  f(repo, ".agents/skills/x/lib/d.ts", "export const d = 1;");
  f(repo, ".agents/skills/x/e.py", "#!/usr/bin/env python3");
  f(repo, ".agents/skills/x/g.js", "module.exports = 1;");
  f(repo, ".agents/checks/h.ts", "process.argv");
  f(repo, ".agents/hooks/i.ts", "process.argv");
  f(repo, ".agents/generators/j.ts", "process.argv");
  f(repo, ".agents/skills/x/hooks/k.ts", "process.argv");
  prog(repo, "apps/other/scripts/outside.ts");
  r = run(repo, "--all");
  const a = part(r.err, "a").join("\n");
  await t.test("shebang or scripts-folder files are scripts; lib/ and shebang-less root files are not", () =>
    assert.equal(r.rc, 1),
  );
  await t.test("…eight scripts counted, none outside the roots; (c) adds the four non-TypeScript files", () =>
    assert.equal(r.out, "FAIL — 8 script(s) checked, 12 violation(s)"),
  );
  await t.test("…eight (a) lines", () => assert.equal(part(r.err, "a").length, 8, r.err));
  await t.test("…lib/d.ts is not a script", () => assert.ok(!r.err.includes("lib/d.ts"), r.err));
  await t.test("…g.js without a shebang outside a scripts folder is not a script", () =>
    assert.ok(!a.includes("g.js"), r.err),
  );
  await t.test("…apps/other is outside the universe", () => assert.ok(!r.err.includes("apps/other"), r.err));
  await t.test("…e.py with a shebang at the skill root is one", () =>
    assert.ok(r.err.includes(".agents/skills/x/e.py: (a)"), r.err),
  );
  await t.test("…hooks/ is a scripts folder", () => assert.ok(r.err.includes(".agents/skills/x/hooks/k.ts: (a)"), r.err));
});

// ── Review round: sibling tests/, unreadable tests, run-time paths, absolute paths ─

test("sibling tests/, unreadable tests, run-time paths, absolute paths", async (t) => {
  // A test in <skill>/tests/ pairs a script in any sibling folder of it
  // (findTests' `../tests/` shape), so deleting that only test selects the script.
  let repo = newrepo();
  f(repo, ".agents/skills/x/scripts/c.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/tests/c.test.sh", "bash ../scripts/c.sh");
  tier(repo);
  commitAll(repo, "c with its test in the skill's tests/");
  git(repo, "rm", "-q", ".agents/skills/x/tests/c.test.sh");
  let r = run(repo);
  await t.test("deleting a script's only ../tests/ test fails (a)", () => assert.equal(r.rc, 1));
  await t.test("…naming the script in the sibling folder", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/c.sh: (a)"), r.err),
  );

  // A test that cannot be read is an error, never a clean scan.
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/u.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/scripts/u.test.sh", "bash u.sh");
  chmodSync(join(repo, ".agents/skills/x/scripts/u.test.sh"), 0o000);
  tier(repo);
  r = run(repo, "--all");
  chmodSync(join(repo, ".agents/skills/x/scripts/u.test.sh"), 0o644);
  await t.test("an unreadable paired test is rc 2", () => assert.equal(r.rc, 2));
  await t.test("…naming it", () => assert.ok(r.err.includes("cannot read .agents/skills/x/scripts/u.test.sh"), r.err));

  // A <skill>/tests/ test sourcing its program through $HERE/../scripts/ is (b).
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/p.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/tests/p.test.sh", 'source "$HERE/../scripts/p.sh"');
  tier(repo);
  r = run(repo, "--all");
  await t.test("a ../tests/ test sourcing ../scripts/<stem>.sh at run time is (b)", () => assert.equal(r.rc, 1));
  await t.test("…naming it", () =>
    assert.ok(r.err.includes(".agents/skills/x/tests/p.test.sh: (b) imports its subject .agents/skills/x/scripts/p.sh"), r.err),
  );

  // A run-time path names its folder: sourcing ../other/c.sh is not ../scripts/c.sh.
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/c.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/other/c.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/tests/c.test.sh", 'source "$HERE/../other/c.sh"');
  tier(repo);
  r = run(repo, "--all");
  await t.test("a ../tests/ test sourcing ../other/<stem>.sh does not import scripts/<stem>.sh", () =>
    assert.ok(!r.err.includes("imports its subject .agents/skills/x/scripts/c.sh"), r.err),
  );
  await t.test("…it imports other/<stem>.sh, which it names", () =>
    assert.ok(r.err.includes("imports its subject .agents/skills/x/other/c.sh"), r.err),
  );

  // The usual spelling nests one substitution in another; its tail is `/p.sh`.
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/p.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/scripts/p.test.sh", 'source "$(dirname "${BASH_SOURCE[0]}")/p.sh"');
  tier(repo);
  r = run(repo, "--all");
  await t.test('a test sourcing $(dirname "${BASH_SOURCE[0]}")/<stem>.sh is (b)', () => assert.equal(r.rc, 1));
  await t.test("…naming it", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/p.test.sh: (b) imports its subject .agents/skills/x/scripts/p.sh"), r.err),
  );

  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/q.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/scripts/tests/q.test.sh", 'source "$(dirname "${BASH_SOURCE[0]}")/../q.sh"');
  tier(repo);
  r = run(repo, "--all");
  await t.test("…and from tests/ through ../<stem>.sh", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/tests/q.test.sh: (b) imports its subject .agents/skills/x/scripts/q.sh"), r.err),
  );

  // A `)` in a literal folder name is part of the path, not the end of a
  // substitution: `../other)/p.sh` is not `scripts/p.sh`.
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/p.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/other)/p.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/tests/p.test.sh", 'source "$HERE/../other)/p.sh"');
  tier(repo);
  r = run(repo, "--all");
  await t.test("a literal ) in a folder name is kept in the path", () =>
    assert.ok(!r.err.includes("imports its subject .agents/skills/x/scripts/p.sh"), r.err),
  );

  // A quoted ) inside a substitution does not close it.
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/p.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/tests/p.test.sh", 'source "$(dirname "$0" | tr -d ")")/../scripts/p.sh"');
  tier(repo);
  r = run(repo, "--all");
  await t.test("a quoted ) inside $( ) does not end it", () =>
    assert.ok(r.err.includes(".agents/skills/x/tests/p.test.sh: (b) imports its subject .agents/skills/x/scripts/p.sh"), r.err),
  );

  // A substitution nested inside a double-quoted one, with quoted parens of its own.
  repo = newrepo();
  f(repo, ".agents/skills/x/scripts/p.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/tests/p.test.sh", 'source "$(dirname "$(echo "$0" | tr -d ")(")")/../scripts/p.sh"');
  tier(repo);
  r = run(repo, "--all");
  await t.test("a nested, quoted substitution is skipped whole", () =>
    assert.ok(r.err.includes(".agents/skills/x/tests/p.test.sh: (b) imports its subject .agents/skills/x/scripts/p.sh"), r.err),
  );

  // An explicit path given absolute is the same file as its relative form.
  repo = newrepo();
  f(repo, ".agents/skills/y/scripts/b.sh");
  tier(repo);
  r = run(repo, join(repo, ".agents/skills/y/scripts/b.sh"));
  await t.test("an absolute explicit path is checked", () => assert.equal(r.rc, 1));
  await t.test("…and counted", () => assert.equal(r.out, "FAIL — 1 script(s) checked, 1 violation(s)"));
});

// ── (15) Empty test file passes both parts ───────────────────────────────

test("an empty test file", async (t) => {
  const repo = newrepo();
  prog(repo, ".agents/skills/x/scripts/a.ts");
  writeFileSync(join(repo, ".agents/skills/x/scripts/a.test.ts"), "");
  const r = run(repo, "--all");
  await t.test("an empty test file passes (a) and (b)", () => assert.equal(r.rc, 0));
});

// ── (10) No-args mode ────────────────────────────────────────────────────

test("no-args mode", async (t) => {
  let repo = newrepo();
  prog(repo, ".agents/skills/x/scripts/old.ts");
  f(repo, ".agents/skills/x/scripts/old.test.ts", "spawnSync");
  prog(repo, ".agents/skills/x/scripts/gone.ts");
  f(repo, ".agents/skills/x/scripts/gone.test.ts", "spawnSync");
  prog(repo, ".agents/skills/x/scripts/orphan.ts");
  f(repo, ".agents/skills/x/scripts/orphan.test.ts", "spawnSync");
  prog(repo, ".agents/skills/x/scripts/untested.ts");
  commitAll(repo, "baseline with an untested script");
  let r = run(repo);
  await t.test("no-args with nothing changed is clean", () => assert.equal(r.rc, 0));
  await t.test("…and counts nothing (the untested committed script is not selected)", () =>
    assert.equal(r.out, "OK — 0 script(s) checked"),
  );

  prog(repo, ".agents/skills/x/scripts/new.ts"); // untracked, no test
  rmSync(join(repo, ".agents/skills/x/scripts/gone.ts")); // script deleted, test stays
  rmSync(join(repo, ".agents/skills/x/scripts/orphan.test.ts")); // test deleted, script stays
  writeFileSync(join(repo, ".agents/skills/x/scripts/old.ts"), `${SHEBANG}\n// touched\n`); // changed, covered
  r = run(repo);
  await t.test("no-args: untracked and orphaned scripts fail", () => assert.equal(r.rc, 1));
  await t.test("…three selected: new, orphan and old (gone is skipped)", () =>
    assert.equal(r.out, "FAIL — 3 script(s) checked, 2 violation(s)"),
  );
  await t.test("…the untracked one", () => assert.ok(r.err.includes(".agents/skills/x/scripts/new.ts: (a)"), r.err));
  await t.test("…the one whose test was deleted", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/orphan.ts: (a)"), r.err),
  );
  await t.test("…not the deleted script", () => assert.ok(!r.err.includes("gone.ts"), r.err));
  await t.test("…not the covered change", () => assert.ok(!r.err.includes("old.ts"), r.err));
  await t.test("…not the untested script nothing touched", () => assert.ok(!r.err.includes("untested.ts"), r.err));

  // A script whose only test lives under tests/ — deleting that test must
  // select the script, although tests/ is an excluded segment for SCRIPTS.
  repo = newrepo();
  prog(repo, ".agents/skills/x/scripts/deep.ts");
  f(repo, ".agents/skills/x/scripts/tests/deep.test.ts", "spawnSync");
  commitAll(repo, "a script tested from tests/");
  rmSync(join(repo, ".agents/skills/x/scripts/tests/deep.test.ts"));
  r = run(repo);
  await t.test("no-args: deleting a script's only test under tests/ fails (a)", () => assert.equal(r.rc, 1));
  await t.test("…naming the script", () => assert.ok(r.err.includes(".agents/skills/x/scripts/deep.ts: (a)"), r.err));

  // The change listing failing is a caller error, never an empty change set.
  r = run(repo, "--since", "no-such-ref");
  await t.test("--since a ref git cannot resolve is rc 2", () => assert.equal(r.rc, 2));

  // A universe listing that cannot be completed is rc 2, never a shorter OK:
  // a folder find cannot enter makes find fail, and every mode reads the universe.
  repo = newrepo();
  prog(repo, ".agents/skills/x/scripts/p.ts");
  f(repo, ".agents/skills/x/scripts/p.test.ts", "spawnSync");
  const locked = join(repo, ".agents/skills/y/scripts/locked");
  mkdirSync(locked, { recursive: true });
  chmodSync(locked, 0o000);
  r = run(repo, "--all");
  chmodSync(locked, 0o755);
  await t.test("--all with an unreadable folder under a root is rc 2", () => assert.equal(r.rc, 2));
  await t.test("…naming find", () => assert.ok(r.err.includes("check-scripts: find failed under .agents"), r.err));
  await t.test("…and prints no OK", () => assert.ok(!r.out.includes("OK"), r.out));
  chmodSync(locked, 0o000);
  r = run(repo);
  chmodSync(locked, 0o755);
  await t.test("no-args mode reads the universe for part (b), so it is rc 2 too", () => assert.equal(r.rc, 2));
});

// ── (11) --since ─────────────────────────────────────────────────────────

test("--since", async (t) => {
  const repo = newrepo();
  prog(repo, ".agents/skills/x/scripts/a.ts");
  f(repo, ".agents/skills/x/scripts/a.test.ts", "spawnSync");
  commitAll(repo, "trunk");
  git(repo, "checkout", "-q", "-b", "work");
  prog(repo, ".agents/skills/x/scripts/b.ts");
  commitAll(repo, "committed on the branch, no test");
  let r = run(repo);
  await t.test("no-args misses a change already committed", () => assert.equal(r.rc, 0));
  r = run(repo, "--since", "main");
  await t.test("--since main sees it", () => assert.equal(r.rc, 1));
  await t.test("…naming it", () => assert.ok(r.err.includes(".agents/skills/x/scripts/b.ts: (a)"), r.err));
  await t.test("…one selected", () => assert.equal(r.out, "FAIL — 1 script(s) checked, 1 violation(s)"));

  git(repo, "checkout", "-q", "--orphan", "lonely");
  git(repo, "rm", "-rqf", ".");
  writeFileSync(join(repo, "alone.txt"), "alone\n");
  commitAll(repo, "no shared history");
  r = run(repo, "--since", "main");
  await t.test("--since a ref with no merge base is a caller error", () => assert.equal(r.rc, 2));
  await t.test("…and says so", () => assert.ok(r.err.includes("cannot find where HEAD left main"), r.err));
  git(repo, "checkout", "-q", "-f", "work");
});

// ── (12)(13) --all counts everything; explicit paths; caller errors ──────

test("--all, explicit paths, caller errors", async (t) => {
  const repo = newrepo();
  prog(repo, ".agents/skills/x/scripts/a.ts");
  f(repo, ".agents/skills/x/scripts/a.test.ts", "spawnSync");
  prog(repo, ".agents/skills/y/scripts/b.ts");
  prog(repo, ".agents/checks/c.ts");
  prog(repo, ".agents/hooks/d.ts");
  prog(repo, ".agents/generators/e.ts");
  f(repo, ".agents/generators/g.ts", "process.argv");
  f(repo, "apps/web/src/h.ts", "process.argv");
  f(repo, "apps/web/scripts/outside.sh");
  commitAll(repo, "the roots");
  let r = run(repo, "--all");
  await t.test("--all walks all of .agents/", () => assert.equal(r.rc, 1));
  await t.test("…six scripts, five violations", () =>
    assert.equal(r.out, "FAIL — 6 script(s) checked, 5 violation(s)"),
  );
  await t.test("…an app's src/ is outside the universe", () => assert.ok(!r.err.includes("src/h.ts"), r.err));
  await t.test("…and so is an app's scripts/", () => assert.ok(!r.err.includes("apps/web/scripts"), r.err));

  r = run(repo, ".agents/skills/x/scripts/a.ts");
  await t.test("an explicit covered file", () => assert.equal(r.rc, 0));
  await t.test("…counts one", () => assert.equal(r.out, "OK — 1 script(s) checked"));
  r = run(repo, ".agents/skills/y/scripts/b.ts", ".agents/hooks/d.ts");
  await t.test("explicit uncovered files", () => assert.equal(r.rc, 1));
  await t.test("…count two", () => assert.equal(r.out, "FAIL — 2 script(s) checked, 2 violation(s)"));
  r = run(repo, ".agents/checks");
  await t.test("a directory argument walks it for scripts", () => assert.equal(r.rc, 1));
  await t.test("…one script beneath it", () => assert.equal(r.out, "FAIL — 1 script(s) checked, 1 violation(s)"));
  r = run(repo, ".agents/skills/x/scripts/a.test.ts");
  await t.test("an explicit path that is not a script counts nothing", () => assert.equal(r.rc, 0));
  await t.test("…zero", () => assert.equal(r.out, "OK — 0 script(s) checked"));

  r = run(repo, "--all", ".agents/skills/x/scripts/a.ts");
  await t.test("--all with paths is a caller error", () => assert.equal(r.rc, 2));
  r = run(repo, "--bogus");
  await t.test("an unknown flag is a caller error", () => assert.equal(r.rc, 2));
  r = run(repo, "--since");
  await t.test("--since with no ref is a caller error", () => assert.equal(r.rc, 2));
  r = run(repo, "--since", "main", ".agents");
  await t.test("--since with paths is a caller error", () => assert.equal(r.rc, 2));
  r = run(repo, ".agents/skills/no-such-file.sh");
  await t.test("an explicit path that does not exist is a caller error", () => assert.equal(r.rc, 2));
  await t.test("…naming it", () =>
    assert.equal(r.err, "check-scripts: no such file or directory: .agents/skills/no-such-file.sh"),
  );

  const outside = join(TMP, "not-a-repo");
  mkdirSync(outside, { recursive: true });
  r = run(outside);
  await t.test("no-args outside a git work tree", () => assert.equal(r.rc, 2));
});

// ── (14) stdout is exactly one line in every mode ────────────────────────

test("stdout is exactly one line in every mode", async (t) => {
  const repo = newrepo();
  prog(repo, ".agents/skills/x/scripts/a.ts");
  f(repo, ".agents/skills/y/scripts/b.ts", "export const b = 1;");
  f(repo, ".agents/skills/y/scripts/b.test.ts", 'import { b } from "./b.ts";');
  let r = run(repo, "--all");
  await t.test("--all: one stdout line", () => assert.equal(lines(r.out), 1));
  r = run(repo);
  await t.test("no-args: one stdout line", () => assert.equal(lines(r.out), 1));
  r = run(repo, ".agents/skills/x/scripts/a.ts");
  await t.test("paths: one stdout line", () => assert.equal(lines(r.out), 1));
  commitAll(repo, "all");
  r = run(repo, "--since", "main");
  await t.test("--since: one stdout line", () => assert.equal(lines(r.out), 1));
});

// ── Part (c): the language and the bash tier ─────────────────────────────
//
// Part (c) judges the files under .agents/ only — the rest of the worktree is
// the owner's own work, read for the tier alone — so these rows plant their
// files there. A bash file under .agents/ is a part-(a) script as well, so a
// row about the tier reads part (c)'s lines (`cErr`), not all of stderr.

/** A `.agents/hooks/claude-hooks.json` whose hooks run these commands, in the real
 *  file's shape: the path sits inside a longer shell string. */
function settings(repo: string, ...paths: string[]): void {
  const hooks = paths.map((p) => ({
    type: "command",
    command: `d="\${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null)}"; h="$d/${p}"; [ -f "$h" ] || exit 0; exec bash "$h"`,
  }));
  f(repo, ".agents/hooks/claude-hooks.json", JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks }] } }));
}

const BASH_OUT = "bash outside the hook/bootstrap tier — AGENTS.md § Standards → Scripts are TypeScript";

/** Part (c)'s stderr lines, joined. */
function cErr(r: Run): string {
  return part(r.err, "c").join("\n");
}

test("part (c): a hook, its sourced library, a worktree maker, and a stray", async (t) => {
  const repo = newrepo();
  settings(repo, ".agents/hooks/h.sh");
  f(repo, ".agents/hooks/h.sh", 'LIB="$(dirname "$0")/lib/l.sh"; . "$LIB"\nhelper');
  f(repo, ".agents/hooks/lib/l.sh", "helper() { :; }");
  f(repo, ".agents/w.sh", 'repo="$1"\ngit -C "$repo" worktree add "$2" 2>&1');
  f(repo, ".agents/s.sh", "echo stray");
  commitAll(repo, "tier fixture");
  let r = run(repo, "--all");
  await t.test("(c1) the stray is the one (c) violation", () => assert.equal(cErr(r), `.agents/s.sh: (c) ${BASH_OUT}`));
  await t.test("…the four bash files are part-(a) scripts; (c) adds one violation to their four", () =>
    assert.equal(r.out, "FAIL — 4 script(s) checked, 5 violation(s)"),
  );
  await t.test("(c2)(c3)(c4) the hook, its library through a variable, and the worktree maker are tier 1", () =>
    assert.ok(!cErr(r).includes("h.sh") && !cErr(r).includes("l.sh") && !cErr(r).includes("w.sh"), r.err),
  );

  // (c9) The settings entry deleted, nothing else changed: incremental mode
  // re-derives the tier and the hook and its library fall out of it.
  f(repo, ".agents/hooks/claude-hooks.json", JSON.stringify({ hooks: {} }));
  r = run(repo);
  await t.test("(c9) incremental: deleting the hook entry puts the hook in (c)", () =>
    assert.ok(cErr(r).includes(`.agents/hooks/h.sh: (c) ${BASH_OUT}`), r.err),
  );
  await t.test("…and the library it sourced", () =>
    assert.ok(cErr(r).includes(`.agents/hooks/lib/l.sh: (c) ${BASH_OUT}`), r.err),
  );
  git(repo, "checkout", "-q", "--", ".agents/hooks/claude-hooks.json");

  f(repo, ".agents/w.sh", 'repo="$1"\n# git -C "$repo" worktree add "$2" — moved to w2.ts');
  r = run(repo);
  await t.test("(c9) incremental: deleting the worktree line puts the file in (c)", () =>
    assert.ok(cErr(r).includes(`.agents/w.sh: (c) ${BASH_OUT}`), r.err),
  );
  git(repo, "checkout", "-q", "--", ".agents/w.sh");

  f(repo, ".agents/hooks/h.sh", "helper");
  r = run(repo);
  await t.test("(c9) incremental: deleting the source line puts the library in (c)", () =>
    assert.ok(cErr(r).includes(`.agents/hooks/lib/l.sh: (c) ${BASH_OUT}`), r.err),
  );
  await t.test("…not the hook", () => assert.ok(!cErr(r).includes(".agents/hooks/h.sh:"), r.err));
});

// land.ts waits on the push checks GitHub runs and calls no deploy poller, so
// a bash file under .agents/deploy/ earns no tier by its name.
test("part (c): a bash file named like the old deploy poller has no tier", async (t) => {
  const repo = newrepo();
  f(repo, ".agents/deploy/await-deploy-run.sh", 'echo "polling $1"');
  commitAll(repo, "poller fixture");
  const r = run(repo, "--all");
  await t.test("it is a (c) violation like any other bash file", () =>
    assert.equal(cErr(r), `.agents/deploy/await-deploy-run.sh: (c) ${BASH_OUT}`),
  );
});

test("part (c): a file outside .agents/ is the owner's own, never judged", async (t) => {
  const repo = newrepo();
  f(repo, "a.js", "module.exports = 1;");
  f(repo, "apps/web/tool.py", "print(1)");
  f(repo, "scripts/run.sh", "echo run");
  f(repo, "tools/bad.ts", "#!/usr/bin/env node --experimental-strip-types\nprocess.argv;");
  const r = run(repo, "--all");
  await t.test("JavaScript, Python, untiered bash and a flagged shebang outside .agents/ pass", () =>
    assert.equal(r.rc, 0, r.err),
  );
  await t.test("…and count no script", () => assert.equal(r.out, "OK — 0 script(s) checked"));
});

test("part (c): the tier's shapes", async (t) => {
  let repo = newrepo();
  f(repo, ".agents/comment.sh", "# git worktree add /tmp/x");
  f(repo, ".agents/string.sh", 'echo "run: git -C repo worktree add /tmp/x"');
  f(repo, ".agents/single.sh", "echo 'git clone https://x/y.git'");
  f(repo, ".agents/heredoc.sh", "cat <<'EOF'\ngit worktree add /tmp/x\nEOF");
  f(repo, ".agents/clone.sh", 'git clone --depth 1 "$url" "$dir"');
  f(repo, ".agents/subst.sh", 'out="$(git -C "$repo" worktree add "$@" 2>&1)"');
  f(repo, ".agents/continued.sh", 'git -C "$repo" \\\n  worktree add "$dir"');
  let r = run(repo, "--all");
  await t.test("(c3) a worktree line only in a comment is not tier 1", () =>
    assert.ok(cErr(r).includes(`.agents/comment.sh: (c) ${BASH_OUT}`), r.err),
  );
  await t.test("…nor only in a double-quoted string", () =>
    assert.ok(cErr(r).includes(`.agents/string.sh: (c) ${BASH_OUT}`), r.err),
  );
  await t.test("…nor only in a single-quoted string", () =>
    assert.ok(cErr(r).includes(`.agents/single.sh: (c) ${BASH_OUT}`), r.err),
  );
  await t.test("…nor only in a heredoc body", () =>
    assert.ok(cErr(r).includes(`.agents/heredoc.sh: (c) ${BASH_OUT}`), r.err),
  );
  await t.test("(c3b) git clone with options is tier 1", () => assert.ok(!cErr(r).includes("clone.sh"), r.err));
  await t.test("…and so is a worktree add inside a quoted $( )", () => assert.ok(!cErr(r).includes("subst.sh"), r.err));
  await t.test("…and one continued over a backslash-newline", () =>
    assert.ok(!cErr(r).includes("continued.sh"), r.err),
  );

  // Another tree's `reset --hard`, not this one's.
  repo = newrepo();
  f(repo, ".agents/deploy.sh", 'git -C "$IDLE" reset --quiet --hard "origin/$TRUNK" || die "could not reset"');
  f(repo, ".agents/local.sh", "git reset --hard HEAD");
  r = run(repo, "--all");
  await t.test("(c3c) git -C <tree> reset --hard is tier 1", () => assert.ok(!cErr(r).includes("deploy.sh"), r.err));
  await t.test("…a reset of the tree it runs in is not", () =>
    assert.equal(cErr(r), `.agents/local.sh: (c) ${BASH_OUT}`),
  );

  // (c13) The README's curl | bash installer.
  repo = newrepo();
  f(repo, ".agents/install.sh", "echo installing");
  f(repo, ".agents/other.sh", "echo other");
  f(repo, "README.md", "# x\n\n```bash\ncurl -sSL example.com/.agents/install.sh | bash\n```");
  r = run(repo, "--all");
  await t.test("(c13) the script a README curl | bash line names is tier 1", () =>
    assert.equal(cErr(r), `.agents/other.sh: (c) ${BASH_OUT}`),
  );
  f(repo, "README.md", "# x");
  r = run(repo, "--all");
  await t.test("…and is not once the line is gone", () =>
    assert.ok(cErr(r).includes(`.agents/install.sh: (c) ${BASH_OUT}`), r.err),
  );

  // (c14) Provisioning a stock host: apt-get install, run over ssh.
  repo = newrepo();
  f(repo, ".agents/provision.sh", `ssh "$HOST" 'sudo apt-get install -y nodejs git'`);
  f(repo, ".agents/apt.sh", "sudo apt-get install -y jq");
  r = run(repo, "--all");
  await t.test("(c14) apt-get install sent over ssh is tier 1", () =>
    assert.equal(cErr(r), `.agents/apt.sh: (c) ${BASH_OUT}`),
  );

  // Hook configs other than .agents/hooks/claude-hooks.json: a path relative to the
  // config's folder, and an installed layout matched by its last two parts.
  repo = newrepo();
  f(
    repo,
    ".agents/hooks.json",
    JSON.stringify({ g: { PreToolUse: [{ hooks: [{ type: "command", command: "bash hooks/x.sh" }] }] } }),
  );
  f(repo, ".agents/hooks/x.sh", "echo x");
  f(repo, ".agents/hooks/x.test.ts", 'spawnSync("bash", ["x.sh"]);');
  f(
    repo,
    ".agents/templates/agents/hooks/claude-hooks.json",
    JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: "command", command: 'h="$d/.agents/hooks/y.sh"; bash "$h"' }] }] },
    }),
  );
  f(repo, ".agents/templates/agents/hooks/y.sh", "echo y");
  r = run(repo, "--all");
  await t.test("a hook named relative to its config's folder, or by its installed path, is tier 1", () =>
    assert.equal(r.rc, 0, r.err),
  );
});

test("part (c): sourcing", async (t) => {
  let repo = newrepo();
  settings(repo, ".agents/h.sh");
  f(repo, ".agents/h.sh", 'X="$(dirname "$0")/x.ts"\n. "$X"');
  f(repo, ".agents/x.ts", "export {};");
  let r = run(repo, "--all");
  await t.test("(c5) a tier file sourcing a .ts through a variable", () =>
    assert.equal(cErr(r), '.agents/h.sh: (c) tier-1 bash sources a TypeScript file — line 2: "$X"'),
  );

  repo = newrepo();
  settings(repo, ".agents/h.sh");
  f(repo, ".agents/h.sh", '[ -n "$1" ] && . "$NOPE"');
  r = run(repo, "--all");
  await t.test("(c4) a source line whose variable is never assigned is reported, never silently tier 1", () =>
    assert.equal(cErr(r), '.agents/h.sh: (c) unresolvable source line — line 1: "$NOPE"'),
  );

  repo = newrepo();
  settings(repo, ".agents/hooks/h.sh");
  f(
    repo,
    ".agents/hooks/h.sh",
    'HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"\nLIB_DIR="$HERE/../lib"\nsource "${LIB_DIR}/a.sh"',
  );
  f(repo, ".agents/lib/a.sh", 'if true; then . "$(dirname "$0")/b.sh"; fi');
  f(repo, ".agents/lib/b.sh", "b() { :; }");
  f(repo, ".agents/lib/c.sh", "c() { :; }");
  f(repo, ".agents/lib/d.sh", 'echo ". ./c.sh is not a source line"');
  r = run(repo, "--all");
  await t.test("(c4) the closure follows a chain of variables, then a source after `then`", () =>
    assert.ok(!cErr(r).includes(".agents/lib/a.sh") && !cErr(r).includes(".agents/lib/b.sh"), r.err),
  );
  await t.test("…a library nothing in the tier sources is (c)", () =>
    assert.ok(cErr(r).includes(`.agents/lib/c.sh: (c) ${BASH_OUT}`), r.err),
  );
  await t.test("…a `. x` inside a string is not a source", () =>
    assert.ok(cErr(r).includes(`.agents/lib/d.sh: (c) ${BASH_OUT}`), r.err),
  );

  // An executed file is not sourced: the closure is over `source` only.
  repo = newrepo();
  settings(repo, ".agents/h.sh");
  f(repo, ".agents/h.sh", 'bash "$(dirname "$0")/run.sh"');
  f(repo, ".agents/run.sh", "echo run");
  r = run(repo, "--all");
  await t.test("a file a tier script merely executes is not in the tier", () =>
    assert.equal(cErr(r), `.agents/run.sh: (c) ${BASH_OUT}`),
  );
});

test("part (c): JavaScript, Python, the listing, the shebang", async (t) => {
  let repo = newrepo();
  f(repo, ".agents/a.js", "module.exports = 1;");
  f(repo, ".agents/site/b.mjs", "export default 1;");
  f(repo, ".agents/c.cjs", "module.exports = 1;");
  f(repo, ".agents/tools/d.py", "print(1)");
  f(repo, ".agents/node_modules/m/x.js", "module.exports = 1;");
  f(repo, ".agents/site/node_modules/m/y.py", "print(1)");
  f(repo, ".agents/skills/s/vendor/v.js", "module.exports = 1;");
  let r = run(repo, "--all");
  await t.test("(c6) every .js, .mjs, .cjs and .py is (c)", () =>
    assert.deepEqual(r.err.split("\n"), [
      ".agents/a.js: (c) JavaScript — TypeScript everywhere",
      ".agents/c.cjs: (c) JavaScript — TypeScript everywhere",
      ".agents/site/b.mjs: (c) JavaScript — TypeScript everywhere",
      ".agents/skills/s/vendor/v.js: (c) JavaScript — TypeScript everywhere",
      ".agents/tools/d.py: (c) Python — TypeScript everywhere",
    ]),
  );
  await t.test("(c7) …node_modules/ is not read; vendor/ is", () => assert.ok(!r.err.includes("node_modules"), r.err));

  repo = newrepo();
  r = run(repo, "--all");
  await t.test("(c8) a repo with no scripts", () => assert.equal(r.out, "OK — 0 script(s) checked"));
  await t.test("…exits 0", () => assert.equal(r.rc, 0));

  // (c10) A hand run before the commit: an untracked file counts.
  f(repo, ".gitignore", "ignored/");
  commitAll(repo, "ignore");
  f(repo, ".agents/x/new.js", "module.exports = 1;");
  f(repo, ".agents/ignored/built.js", "module.exports = 1;");
  r = run(repo);
  await t.test("(c10) an untracked .js is refused before any git add", () =>
    assert.equal(r.err, ".agents/x/new.js: (c) JavaScript — TypeScript everywhere"),
  );
  await t.test("…an ignored one is not read", () => assert.ok(!r.err.includes("ignored/"), r.err));
  rmSync(join(repo, ".agents/x/new.js"));

  // A tracked file deleted in the worktree is not on disk, so not judged.
  repo = newrepo();
  f(repo, ".agents/old.js", "module.exports = 1;");
  commitAll(repo, "legacy");
  rmSync(join(repo, ".agents/old.js"));
  r = run(repo);
  await t.test("a tracked file deleted in the worktree is not judged", () => assert.equal(r.rc, 0, r.err));

  // (c11) env passes everything after the program as ONE argument without -S.
  repo = newrepo();
  f(repo, ".agents/tools/bad.ts", "#!/usr/bin/env node --experimental-strip-types\nprocess.argv;");
  f(repo, ".agents/tools/good.ts", "#!/usr/bin/env -S node --experimental-strip-types\nprocess.argv;");
  f(repo, ".agents/tools/plain.ts", "#!/usr/bin/env node\nprocess.argv;");
  f(repo, ".agents/tools/lib.ts", "export {};");
  r = run(repo, "--all");
  await t.test("(c11) a flagged shebang without -S is (c)", () =>
    assert.equal(
      cErr(r),
      ".agents/tools/bad.ts: (c) shebang needs env -S — `#!/usr/bin/env -S node --experimental-strip-types`",
    ),
  );
});

test("part (c): resolution and matching edges", async (t) => {
  // A literal relative source is read from the working directory (the repo
  // root a hook runs in) before the file's own folder.
  let repo = newrepo();
  settings(repo, ".agents/hooks/h.sh");
  // The root's lib/ sits outside .agents/: it is read for the tier, never judged.
  f(repo, ".agents/hooks/h.sh", ". lib/l.sh");
  f(repo, "lib/l.sh", "l() { :; }");
  f(repo, ".agents/hooks/lib/l.sh", "decoy() { :; }");
  let r = run(repo, "--all");
  await t.test("a literal source path resolves from the repo root first", () =>
    assert.equal(cErr(r), `.agents/hooks/lib/l.sh: (c) ${BASH_OUT}`),
  );

  // A variable the file never assigns is unresolvable even when its tail
  // happens to name a file beside the script.
  repo = newrepo();
  settings(repo, ".agents/hooks/h.sh");
  f(repo, ".agents/hooks/h.sh", '. "$NOPE/l.sh"');
  f(repo, ".agents/hooks/l.sh", "l() { :; }");
  r = run(repo, "--all");
  await t.test("an unassigned prefix is unresolvable, not its tail's file", () =>
    assert.ok(cErr(r).includes('.agents/hooks/h.sh: (c) unresolvable source line — line 1: "$NOPE/l.sh"'), r.err),
  );

  // The assignment that wins is the last one BEFORE the source, on its own
  // line or after a `;` on the source's line.
  repo = newrepo();
  settings(repo, ".agents/hooks/h.sh");
  f(repo, ".agents/hooks/h.sh", 'LIB="$(dirname "$0")/a.sh"\nX=1; LIB="$(dirname "$0")/b.sh"; . "$LIB"');
  f(repo, ".agents/hooks/a.sh", "a() { :; }");
  f(repo, ".agents/hooks/b.sh", "b() { :; }");
  r = run(repo, "--all");
  await t.test("an assignment after `;` on the source's own line wins", () =>
    assert.equal(cErr(r), `.agents/hooks/a.sh: (c) ${BASH_OUT}`),
  );

  // A variable inside an assignment takes its value where THAT assignment
  // stands, as the shell expands it: reassigning it later does not move a path
  // already built from it.
  repo = newrepo();
  settings(repo, ".agents/hooks/h.sh");
  f(repo, ".agents/hooks/h.sh", 'BASE="$(dirname "$0")/a"\nLIB="$BASE/lib.sh"\nBASE="$(dirname "$0")/b"\n. "$LIB"');
  f(repo, ".agents/hooks/a/lib.sh", "a() { :; }");
  f(repo, ".agents/hooks/b/lib.sh", "b() { :; }");
  r = run(repo, "--all");
  await t.test("a nested variable expands at its alias's assignment, not at the source", () =>
    assert.equal(cErr(r), `.agents/hooks/b/lib.sh: (c) ${BASH_OUT}`),
  );

  // A path a hook command only prints is not a hook.
  repo = newrepo();
  f(
    repo,
    ".agents/hooks/claude-hooks.json",
    JSON.stringify({
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: 'echo ".agents/old.sh migrated"; bash .agents/hooks/h.sh' }] }],
      },
    }),
  );
  f(repo, ".agents/hooks/h.sh", "echo h");
  f(repo, ".agents/old.sh", "echo old");
  r = run(repo, "--all");
  await t.test("a .sh named only by an echo in a hook command is not tier 1", () =>
    assert.equal(cErr(r), `.agents/old.sh: (c) ${BASH_OUT}`),
  );

  // …nor one printed after a control keyword; but a substitution an echo
  // carries does run.
  repo = newrepo();
  f(
    repo,
    ".agents/hooks/claude-hooks.json",
    JSON.stringify({
      hooks: {
        Stop: [
          {
            hooks: [
              { type: "command", command: 'if true; then echo ".agents/old.sh migrated"; fi' },
              { type: "command", command: 'echo "$(bash .agents/hooks/h.sh)"' },
            ],
          },
        ],
      },
    }),
  );
  f(repo, ".agents/hooks/h.sh", "echo h");
  f(repo, ".agents/old.sh", "echo old");
  r = run(repo, "--all");
  await t.test("a .sh printed after `then` is not tier 1; one run inside an echo's $( ) is", () =>
    assert.equal(cErr(r), `.agents/old.sh: (c) ${BASH_OUT}`),
  );

  // What an echo carries runs only where the shell would run it.
  const cmds: [string, string][] = [
    ["echo '$(bash .agents/old.sh)'", "a $( ) in single quotes"],
    ["echo \\$(bash .agents/old.sh)", "an escaped $("],
    ['echo "$(bash .agents/hooks/h.sh; true)"', "a $( ) holding a ;"],
    ['if true; then echo "`bash .agents/hooks/h.sh`"; fi', "a backtick after `then`"],
  ];
  for (const [command, what] of cmds) {
    repo = newrepo();
    f(
      repo,
      ".agents/hooks/claude-hooks.json",
      JSON.stringify({
        hooks: {
          Stop: [
            {
              hooks: [
                { type: "command", command },
                { type: "command", command: "bash .agents/hooks/h.sh" },
              ],
            },
          ],
        },
      }),
    );
    f(repo, ".agents/hooks/h.sh", "echo h");
    f(repo, ".agents/old.sh", "echo old");
    r = run(repo, "--all");
    await t.test(`${what}: only what runs is a hook`, () => assert.equal(cErr(r), `.agents/old.sh: (c) ${BASH_OUT}`));
  }
  //   A comment is not code, and an echo inside a kept command's substitution
  //   still only prints.
  for (const [command, what] of [
    ["echo ok # ; bash .agents/old.sh\nbash .agents/hooks/h.sh", "a ; inside a comment"],
    ["x=$(true; echo .agents/old.sh); bash .agents/hooks/h.sh", "an echo inside an assignment's $( )"],
  ] as [string, string][]) {
    repo = newrepo();
    f(repo, ".agents/hooks/claude-hooks.json", JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command }] }] } }));
    f(repo, ".agents/hooks/h.sh", "echo h");
    f(repo, ".agents/old.sh", "echo old");
    r = run(repo, "--all");
    await t.test(`${what}: only what runs is a hook`, () => assert.equal(cErr(r), `.agents/old.sh: (c) ${BASH_OUT}`));
  }
  repo = newrepo();
  f(
    repo,
    ".agents/hooks/claude-hooks.json",
    JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: "command", command: 'echo ok # "\nbash .agents/hooks/h.sh' }] }] },
    }),
  );
  f(repo, ".agents/hooks/h.sh", "echo h");
  r = run(repo, "--all");
  await t.test("a quote inside a comment does not swallow the next line's hook", () =>
    assert.deepEqual(part(r.err, "c"), [], r.err),
  );

  //   …and the same shapes with ONLY the echo naming the hook.
  for (const command of [
    'echo "$(bash .agents/hooks/h.sh; true)"',
    'if true; then echo "`bash .agents/hooks/h.sh`"; fi',
  ]) {
    repo = newrepo();
    f(repo, ".agents/hooks/claude-hooks.json", JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command }] }] } }));
    f(repo, ".agents/hooks/h.sh", "echo h");
    r = run(repo, "--all");
    await t.test(`a hook run inside an echo — ${command}`, () => assert.deepEqual(part(r.err, "c"), [], r.err));
  }

  // A direct interpreter takes the rest of the line as one argument: one flag
  // works, two do not.
  repo = newrepo();
  f(repo, ".agents/tools/one.ts", "#!/usr/bin/node --experimental-strip-types\nprocess.argv;");
  f(repo, ".agents/tools/two.ts", "#!/usr/bin/node --experimental-strip-types --test\nprocess.argv;");
  r = run(repo, "--all");
  await t.test("a direct interpreter with one flag passes, with two is (c)", () =>
    assert.equal(
      cErr(r),
      ".agents/tools/two.ts: (c) shebang needs env -S — `#!/usr/bin/env -S node --experimental-strip-types`",
    ),
  );
});

test("part (c): a tier-1 hook answers to part (a), not (c)", async (t) => {
  const repo = newrepo();
  settings(repo, ".agents/hooks/g.sh");
  f(repo, ".agents/hooks/g.sh", "echo guard");
  let r = run(repo, "--all");
  await t.test("(c12) a hook with no test is (a), and not (c)", () =>
    assert.equal(
      r.err,
      ".agents/hooks/g.sh: (a) no test — expected g.test.ts beside it, or tests/g.test.ts in its folder or parent",
    ),
  );
  await t.test("…counted as a script", () => assert.equal(r.out, "FAIL — 1 script(s) checked, 1 violation(s)"));
  f(repo, ".agents/hooks/g.test.ts", 'spawnSync("bash", ["g.sh"]);');
  r = run(repo, "--all");
  await t.test("…and passes with its test", () => assert.equal(r.out, "OK — 1 script(s) checked"));
});

// An installed hook manifest names the workbench by an absolute path (the
// installer fills in __WORKBENCH__), so the tier must find a guard by that
// spelling too — the guard with no test is (a), never (c).
test("part (c): a guard named at an installed workbench's .agents/hooks/ is in the tier", async (t) => {
  const repo = newrepo();
  f(
    repo,
    ".agents/hooks/claude-hooks.json",
    JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command:
                  'h="/opt/workbench/.agents/hooks/g.sh"; [ -f "$h" ] || exit 0; exec bash "$h"',
              },
            ],
          },
        ],
      },
    }),
  );
  f(repo, ".agents/hooks/g.sh", "echo guard");
  const r = run(repo, "--all");
  await t.test("the guard is (a) for want of a test, not (c)", () =>
    assert.equal(
      r.err,
      ".agents/hooks/g.sh: (a) no test — expected g.test.ts beside it, or tests/g.test.ts in its folder or parent",
    ),
  );
});

// ── Contextium's own scripts: tested in its repo, until edited here ──────

/** `cksum <file | awk '{print $1, $2}'`, the form the installer records. */
function cksumOf(file: string): string {
  const out = execFileSync("cksum", { input: readFileSync(file), encoding: "utf8" });
  return out.trim().split(/\s+/).slice(0, 2).join(" ");
}

test("a script Contextium shipped", async (t) => {
  const repo = newrepo();
  f(repo, ".agents/skills/x/scripts/ours.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/skills/x/scripts/mine.sh", "#!/usr/bin/env bash");
  f(repo, ".agents/checks/gate.ts", "#!/usr/bin/env -S node --experimental-strip-types\nprocess.argv");
  f(repo, ".agents/hooks/guard.sh", "#!/usr/bin/env bash");
  tier(repo);
  writeFileSync(
    join(repo, ".agents/skills/.contextium-manifest"),
    `# Written by the Contextium installer\n.agents/skills/x/scripts/ours.sh\t${cksumOf(join(repo, ".agents/skills/x/scripts/ours.sh"))}\n`,
  );
  writeFileSync(
    join(repo, ".agents/checks/.contextium-manifest"),
    `.agents/checks/gate.ts\t${cksumOf(join(repo, ".agents/checks/gate.ts"))}\n`,
  );
  // the hooks manifest lists guard.sh with a checksum it does not have
  writeFileSync(join(repo, ".agents/hooks/.contextium-manifest"), ".agents/hooks/guard.sh\t1 2\n");
  let r = run(repo, "--all");
  await t.test("a shipped script, unchanged, needs no test here", () => assert.equal(r.rc, 1));
  await t.test("…ours.sh passes (a)", () => assert.ok(!r.err.includes("ours.sh"), r.err));
  await t.test("…and so does a shipped .ts, by the same checksum", () => assert.ok(!r.err.includes("gate.ts"), r.err));
  await t.test("…a script the manifest does not list is yours", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/mine.sh: (a)"), r.err),
  );
  await t.test("…and one that no longer matches its checksum is yours too", () =>
    assert.ok(r.err.includes(".agents/hooks/guard.sh: (a)"), r.err),
  );
  appendFileSync(join(repo, ".agents/skills/x/scripts/ours.sh"), "# my edit\n");
  r = run(repo, "--all");
  await t.test("an edited shipped script is yours, test included", () =>
    assert.ok(r.err.includes(".agents/skills/x/scripts/ours.sh: (a)"), r.err),
  );
});

// ── The bash hooks pair their .test.ts suites ────────────────────────────

test("a changed bash hook selects and pairs its .test.ts", async (t) => {
  const repo = newrepo();
  f(repo, ".agents/hooks/lib/paths.sh", "paths_root() { :; }");
  f(repo, ".agents/hooks/lib/paths.test.ts", 'spawnSync("bash", ["-c", "paths_root"]);');
  f(repo, ".agents/hooks/check-shared-checkout-write.sh", '#!/usr/bin/env bash\nsource "$(dirname "$0")/lib/paths.sh"');
  f(repo, ".agents/hooks/check-shared-checkout-write.test.ts", 'spawnSync("bash", [HOOK]);');
  f(repo, ".agents/skills/close/scripts/lock.sh", "lock_repo() { :; }");
  tier(repo);
  commitAll(repo, "hooks with their suites");
  appendFileSync(join(repo, ".agents/hooks/lib/paths.sh"), "# touched\n");
  appendFileSync(join(repo, ".agents/hooks/check-shared-checkout-write.sh"), "# touched\n");
  appendFileSync(join(repo, ".agents/skills/close/scripts/lock.sh"), "# touched\n");
  const r = run(repo);
  await t.test("the changed hook and its library are covered by their .test.ts", () =>
    assert.ok(!r.err.includes(".agents/hooks/"), r.err),
  );
  await t.test("…a changed lock.sh with no suite is not", () =>
    assert.equal(
      r.err,
      ".agents/skills/close/scripts/lock.sh: (a) no test — expected lock.test.ts beside it, or tests/lock.test.ts in its folder or parent",
    ),
  );
  await t.test("…three selected", () => assert.equal(r.out, "FAIL — 3 script(s) checked, 1 violation(s)"));
});

// ── Part (d): a git file listing without -z ──────────────────────────────
// Without `-z`, git C-quotes a name holding a non-ASCII byte, a tab or a
// newline, and a reader splitting on newlines gets a path that is not on disk:
// a scan of `café.md` silently never sees it. (d) refuses such a listing.

test("part (d): a git file listing without -z", async (t) => {
  const repo = newrepo();
  /** A TypeScript program at .agents/skills/d/scripts/<name>.ts with a test, so only (d) speaks. */
  const ts = (name: string, body: string): void => {
    prog(repo, `.agents/skills/d/scripts/${name}.ts`, body);
    f(repo, `.agents/skills/d/scripts/${name}.test.ts`, "spawnSync");
  };
  const sh = (name: string, body: string): void => {
    f(repo, `.agents/skills/d/scripts/${name}.sh`, `#!/usr/bin/env bash\n${body}`);
    f(repo, `.agents/skills/d/scripts/${name}.test.ts`, "spawnSync");
  };
  ts("array", 'spawnSync("git", ["diff", "--name-only", base]);');
  ts("array-z", 'spawnSync("git", ["diff", "-z", "--name-only", base]);');
  ts("array-lines", 'spawnSync("git", [\n  "diff",\n  "--name-only",\n  base,\n  "-z",\n]);');
  ts("dash-c", 'execFileSync("git", ["-C", dir, "ls-tree", "--name-only", "HEAD"]);');
  ts("grep-l", 'spawnSync("git", ["grep", "-l", "foo"]);');
  ts("exec", "execSync(`git diff --name-only ${b}`);");
  ts("exec-z", "execSync(`git -C ${d} diff -z --name-only ${b}`);");
  ts(
    "wrapper",
    'function git(...a: string[]): string {\n  return String(spawnSync("git", a).stdout);\n}\nconst hits = git("grep", "-nE", "x");',
  );
  ts(
    "wrapper-lz",
    'function git(...a: string[]): string {\n  return String(spawnSync("git", a).stdout);\n}\nconst hits = git("grep", "-lz", "x");',
  );
  ts(
    "wrapper-array",
    'const gitRead = (root: string, args: string[]) =>\n  spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });\nconst x = 1;\ngitRead(r, ["ls-files", "--others"]);',
  );
  ts(
    "wrapper-single",
    "function git(args: string[]): string {\n  return String(spawnSync('git', args).stdout);\n}\ngit(['ls-files', '--others']);",
  );
  ts(
    "wrapper-fixed-z",
    'function gitPaths(...a: string[]): string[] {\n  return String(spawnSync("git", [...a, "-z"]).stdout).split("\\0");\n}\ngitPaths("ls-files", "--others");',
  );
  ts(
    "wrapper-fixed-list",
    'function lsFiles(...a: string[]): string {\n  return String(spawnSync("git", ["ls-files", ...a]).stdout);\n}\nlsFiles("--others");',
  );
  ts(
    "wrapper-two-calls",
    'function w(...a: string[]): string {\n  spawnSync("git", ["grep", "-lz", "m"]);\n  return String(spawnSync("git", a).stdout);\n}\nw("ls-files");',
  );
  ts(
    "wrapper-options",
    'const ROOT = ".";\nfunction w(...a: string[]): string {\n  spawnSync("git", ["-C", ROOT, "status", "--porcelain"], { encoding: "utf8" });\n  return String(spawnSync("git", [...a, "-z"], { encoding: "utf8" }).stdout);\n}\nw("ls-files");',
  );
  ts(
    "wrapper-spread",
    'function listed(wt: string): string[] {\n  const read = (args: string[]): string[] => {\n    return String(spawnSync("git", ["-C", wt, ...args]).stdout).split("\\0");\n  };\n  return [...read(["ls-files", "--others"]), ...read(["ls-files", "-z"])];\n}\nconst o = { read: (a: string[]) => a };\no.read(["ls-files"]);',
  );
  ts(
    "runner",
    'function run(cmd: string, args: string[]): string {\n  return String(spawnSync(cmd, args).stdout);\n}\nfunction git(dir: string, args: string[]): string {\n  return run("git", ["-C", dir, ...args]);\n}\ngit(d, ["ls-tree", "--name-only", "HEAD"]);\ngit(d, ["ls-tree", "-z", "--name-only", "HEAD"]);\nrun("ls", ["--name-only"]);',
  );
  ts(
    "for-of",
    'for (const args of [\n  ["diff", "-z", "--name-only"],\n  ["ls-files", "--others"],\n]) {\n  spawnSync("git", args);\n}\nfor (const w of [["ls-files"]]) console.log(w);',
  );
  ts(
    "multiline-params",
    'function run(\n  cmd: string,\n  args: string[],\n): string {\n  const o = { encoding: "utf8" };\n  return String(spawnSync(cmd, args, o).stdout);\n}\nrun("git", ["ls-files", "--others"]);',
  );
  ts(
    "alias",
    'function git(...a: string[]): string {\n  const args = a;\n  return String(spawnSync("git", args).stdout);\n}\ngit("ls-files");',
  );
  ts(
    "runner-z",
    'function run(cmd: string, args: string[]): string {\n  return String(spawnSync(cmd, [...args, "-z"]).stdout);\n}\nrun("git", ["ls-files"]);',
  );
  ts(
    "loop-scope",
    'for (const a of [["status"]]) spawnSync("git", a);\nfor (const a of [["ls-files"]]) {\n  console.log(a);\n}',
  );
  ts("label", 'const labels = ["ls-files", "--name-only"];\nconsole.log(labels);');
  ts(
    "comment",
    '// spawnSync("git", ["diff", "--name-only"])\n/* execSync(`git ls-files`) */\nconst re = /"/;\nconst s = "git diff --name-only";',
  );
  ts("status", 'spawnSync("git", ["status", "--porcelain"]);');
  sh("listing", 'r=.\nfiles=$(git -C "$r" ls-files --others)');
  sh("unmatch", 'p=x\ngit ls-files --error-unmatch -- "$p" >/dev/null 2>&1');
  sh("grep", "git grep -l foo");
  sh("shell-comment", "# git diff --name-only\nexit 0");
  sh("shell-status", "git status --porcelain");
  tier(repo);
  let r = run(repo, "--all");
  const d = part(r.err, "d");
  const named = (name: string): string[] => d.filter((l) => l.startsWith(`.agents/skills/d/scripts/${name}.`));
  await t.test("(d1) a TS array without -z is (d), naming the line", () =>
    assert.deepEqual(named("array"), [".agents/skills/d/scripts/array.ts: (d) git file listing without -z at line 2"]),
  );
  await t.test("(d2) the same with -z is clean", () => assert.deepEqual(named("array-z"), []));
  await t.test("(d3) -z on another line of the same array is clean", () => assert.deepEqual(named("array-lines"), []));
  await t.test("(d4) -C <dir> before the verb, ls-tree", () => assert.equal(named("dash-c").length, 1, r.err));
  await t.test("(d5) git grep -l", () => assert.equal(named("grep-l").length, 1, r.err));
  await t.test("(d6) a shell string handed to execSync", () => assert.equal(named("exec").length, 1, r.err));
  await t.test("(d7) …and with -z", () => assert.deepEqual(named("exec-z"), []));
  await t.test("(d8) a local wrapper, bundled -nE", () =>
    assert.deepEqual(named("wrapper"), [".agents/skills/d/scripts/wrapper.ts: (d) git file listing without -z at line 5"]),
  );
  await t.test("(d9) …bundled -lz is clean", () => assert.deepEqual(named("wrapper-lz"), []));
  await t.test("(d10) an arrow wrapper taking an array", () =>
    assert.deepEqual(named("wrapper-array"), [
      ".agents/skills/d/scripts/wrapper-array.ts: (d) git file listing without -z at line 5",
    ]),
  );
  await t.test("(d10a) a wrapper spawning a single-quoted 'git'", () =>
    assert.deepEqual(named("wrapper-single"), [
      ".agents/skills/d/scripts/wrapper-single.ts: (d) git file listing without -z at line 5",
    ]),
  );
  await t.test("(d10b) a wrapper that adds a literal -z itself is clean", () =>
    assert.deepEqual(named("wrapper-fixed-z"), []),
  );
  await t.test("(d10c) a wrapper whose own arguments make the listing", () =>
    assert.deepEqual(named("wrapper-fixed-list"), [
      ".agents/skills/d/scripts/wrapper-fixed-list.ts: (d) git file listing without -z at line 3",
      ".agents/skills/d/scripts/wrapper-fixed-list.ts: (d) git file listing without -z at line 5",
    ]),
  );
  await t.test("(d10d) another git call in the wrapper lends it no -z", () =>
    assert.deepEqual(named("wrapper-two-calls"), [
      ".agents/skills/d/scripts/wrapper-two-calls.ts: (d) git file listing without -z at line 6",
    ]),
  );
  await t.test("(d10e) spawn options and outer variables are not the caller's arguments", () =>
    assert.deepEqual(named("wrapper-options"), []),
  );
  await t.test("(d10f) a wrapper called inside a spread; a method of the same name is not it", () =>
    assert.deepEqual(named("wrapper-spread"), [
      ".agents/skills/d/scripts/wrapper-spread.ts: (d) git file listing without -z at line 6",
    ]),
  );
  await t.test('(d10g) a runner handed "git" as its program, through a wrapper', () =>
    assert.deepEqual(named("runner"), [".agents/skills/d/scripts/runner.ts: (d) git file listing without -z at line 8"]),
  );
  await t.test("(d10h) each array a for-of hands a git spawn", () =>
    assert.deepEqual(named("for-of"), [".agents/skills/d/scripts/for-of.ts: (d) git file listing without -z at line 4"]),
  );
  await t.test("(d10i) a runner whose parameters span lines", () =>
    assert.deepEqual(named("multiline-params"), [
      ".agents/skills/d/scripts/multiline-params.ts: (d) git file listing without -z at line 9",
    ]),
  );
  await t.test("(d10j) a wrapper that renames its parameter", () =>
    assert.deepEqual(named("alias"), [".agents/skills/d/scripts/alias.ts: (d) git file listing without -z at line 6"]),
  );
  await t.test("(d10k) a runner that adds -z itself is clean", () => assert.deepEqual(named("runner-z"), []));
  await t.test("(d10l) a for-of array is git's only inside the loop that spawns it", () =>
    assert.deepEqual(named("loop-scope"), []),
  );
  await t.test("(d11) an array never passed to git", () => assert.deepEqual(named("label"), []));
  await t.test("(d12) comments, a regex and a plain string", () => assert.deepEqual(named("comment"), []));
  await t.test("(d13) status --porcelain is outside (d)", () => assert.deepEqual(named("status"), []));
  await t.test("(d14) bash ls-files --others", () =>
    assert.deepEqual(named("listing"), [".agents/skills/d/scripts/listing.sh: (d) git file listing without -z at line 3"]),
  );
  await t.test("(d15) bash --error-unmatch is clean", () => assert.deepEqual(named("unmatch"), []));
  await t.test("(d16) bash git grep -l", () => assert.equal(named("grep").length, 1, r.err));
  await t.test("(d17) a bash comment", () => assert.deepEqual(named("shell-comment"), []));
  await t.test("(d18) bash status --porcelain", () => assert.deepEqual(named("shell-status"), []));
  await t.test("(d19) nothing but (d) speaks", () => assert.equal(d.length, lines(r.err), r.err));
  await t.test("(d20) and it fails the run", () => assert.equal(r.rc, 1));

  // The close's own mode: a changed script is held to (d) too.
  commitAll(repo, "fixtures");
  r = run(repo);
  await t.test("(d21) no-args with nothing changed says nothing", () => assert.deepEqual(part(r.err, "d"), []));
  ts("array-z", 'spawnSync("git", ["diff", "--name-only", base]);');
  r = run(repo);
  await t.test("(d22) no-args: a listing reverted to no -z is named", () =>
    assert.deepEqual(part(r.err, "d"), [".agents/skills/d/scripts/array-z.ts: (d) git file listing without -z at line 2"]),
  );
});

// ── Part (e): a test's own fixed time limit ──────────────────────────────
// A test that gives a program it started its own number of milliseconds fails
// when a busy machine makes that program slow.
// Tests use .agents/packages/test-limits' CHILD_LIMIT_MS; a literal stays
// only with a `// not a hang limit: <why>` on its line or the line above.

/** A repo that holds the shared limit, as an install does. */
function wbrepo(): string {
  const repo = newrepo();
  f(repo, ".agents/packages/test-limits/test-limits.ts", "export const CHILD_LIMIT_MS = 300_000;");
  commitAll(repo, "the shared limit");
  return repo;
}

/** One test file holding <body>, uncommitted, then the no-argument run. */
function partE(body: string, rel = ".agents/x/a.test.ts"): Run {
  const repo = wbrepo();
  f(repo, rel, body);
  return run(repo);
}

test("part (e): a test's own fixed time limit", async (t) => {
  let r = partE('spawnSync("node", ["a.ts"], { timeout: 30_000 });');
  await t.test("(e-a) a literal spawn timeout in a changed test fails", () => assert.equal(r.rc, 1));
  await t.test("(e-a) …naming the file, the line and the shared limit's package", () =>
    assert.deepEqual(part(r.err, "e"), [
      ".agents/x/a.test.ts:1: (e) fixed time limit 30_000 — use CHILD_LIMIT_MS from .agents/packages/test-limits/test-limits.ts, or mark the line `// not a hang limit: <why>`",
    ]),
  );

  r = partE(
    'import { CHILD_LIMIT_MS } from "../packages/test-limits/test-limits.ts";\nspawnSync("node", ["a.ts"], { timeout: CHILD_LIMIT_MS });',
  );
  await t.test("(e-b) timeout: CHILD_LIMIT_MS passes", () => assert.equal(r.rc, 0, r.err));
  r = partE('spawnSync("node", ["a.ts"], { timeout: 2 * CHILD_LIMIT_MS });');
  await t.test("(e-b) a multiple of CHILD_LIMIT_MS passes", () => assert.equal(r.rc, 0, r.err));

  r = partE('run(["--timeout"], { timeout: 5 }); // not a hang limit: the script\'s own timeout under test');
  await t.test("(e-c) a why-comment on the same line passes", () => assert.equal(r.rc, 0, r.err));
  r = partE('// not a hang limit: the script\'s own timeout under test\nrun(["--timeout"], { timeout: 5 });');
  await t.test("(e-c) a why-comment on the line above passes", () => assert.equal(r.rc, 0, r.err));
  r = partE('// not a hang limit:\nrun(["--timeout"], { timeout: 5 });');
  await t.test("(e-c) a why-comment with no why does not", () => assert.equal(r.rc, 1));

  r = partE("const deadline = Date.now() + 60_000;");
  await t.test("(e-d) Date.now() + 60_000 fails", () =>
    assert.deepEqual(
      part(r.err, "e").map((l) => l.split(" — ")[0]),
      [".agents/x/a.test.ts:1: (e) fixed time limit 60_000"],
    ),
  );

  r = partE('test("slow", { timeout: 60_000 }, () => {});');
  await t.test("(e-e) a node:test { timeout: 60_000 } fails", () => assert.equal(part(r.err, "e").length, 1, r.err));

  r = partE('const p = new Promise((_, reject) => {\n  setTimeout(() => reject(new Error("hung")), 30_000);\n});');
  await t.test("(e-f) a setTimeout guard that rejects fails at its line", () =>
    assert.deepEqual(
      part(r.err, "e").map((l) => l.split(" — ")[0]),
      [".agents/x/a.test.ts:2: (e) fixed time limit 30_000"],
    ),
  );
  r = partE('const timer = setTimeout(() => {\n  child.kill("SIGKILL");\n}, 30_000);');
  await t.test("(e-f) a setTimeout guard that kills fails", () => assert.equal(part(r.err, "e").length, 1, r.err));
  r = partE("setTimeout(() => caller.abort(), 5);");
  await t.test("(e-f) an abort the test fires at the code under test is not a guard", () =>
    assert.equal(r.rc, 0, r.err),
  );
  r = partE("await new Promise((r) => setTimeout(r, 100));");
  await t.test("(e-f) a plain sleep is not a guard", () => assert.equal(r.rc, 0, r.err));

  r = partE('const LIMIT = 60_000;\nspawnSync("node", ["a.ts"], { timeout: LIMIT });');
  await t.test("(e-g) a limit held in a variable fails at its declaration", () =>
    assert.deepEqual(
      part(r.err, "e").map((l) => l.split(" — ")[0]),
      [".agents/x/a.test.ts:1: (e) fixed time limit 60_000"],
    ),
  );
  r = partE("const WAIT_MS = 10_000;\nconst until = Date.now() + WAIT_MS;");
  await t.test("(e-g) …and when named in a Date.now() deadline", () => assert.equal(part(r.err, "e").length, 1, r.err));
  r = partE("const N = 10_000;\nconst list = Array.from({ length: N });");
  await t.test("(e-g) a numeric constant that is no limit passes", () => assert.equal(r.rc, 0, r.err));

  {
    const repo = newrepo();
    f(repo, ".agents/x/a.test.ts", 'spawnSync("node", ["a.ts"], { timeout: 30_000 });');
    r = run(repo);
    await t.test("(e-h) a repo without the shared limit is outside part (e)", () => assert.equal(r.rc, 0, r.err));
    r = partE('spawnSync("node", ["a.ts"], { timeout: 30_000 });', "apps/x/a.test.ts");
    await t.test("(e-h) …and so is a test outside .agents/", () => assert.equal(r.rc, 0, r.err));
  }

  r = partE('// spawnSync("node", [], { timeout: 30_000 })\nconst s = "timeout: 30_000 and Date.now() + 5000";');
  await t.test("(e-i) a literal in a comment or a string passes", () => assert.equal(r.rc, 0, r.err));

  {
    const repo = wbrepo();
    f(repo, ".agents/x/old.test.ts", 'spawnSync("node", ["a.ts"], { timeout: 30_000 });');
    commitAll(repo, "an old fixed limit");
    r = run(repo);
    await t.test("(e-j) the no-argument run skips an unchanged test", () => assert.equal(r.rc, 0, r.err));
    r = run(repo, "--all");
    await t.test("(e-j) --all covers every tracked test file", () =>
      assert.equal(part(r.err, "e")[0]?.split(" — ")[0], ".agents/x/old.test.ts:1: (e) fixed time limit 30_000"),
    );
    r = run(repo, ".agents/x/old.test.ts");
    await t.test("(e-j) an explicit path is checked", () => assert.equal(part(r.err, "e").length, 1, r.err));
    r = run(repo, ".agents/x");
    await t.test("(e-j) a directory argument checks the tests under it", () =>
      assert.equal(part(r.err, "e").length, 1, r.err),
    );
  }

  r = partE("for (let i = 0; i < 50 && !ok; i++) await wait(100);");
  await t.test("(e-k) a one-line count-bounded poll fails", () =>
    assert.equal(part(r.err, "e")[0]?.split(" — ")[0], ".agents/x/a.test.ts:1: (e) fixed time limit 50"),
  );
  r = partE("for (let i = 0; i < 3; i++) await h.run();");
  await t.test("(e-k) a loop that repeats an action, awaiting no delay, is no poll", () =>
    assert.equal(r.rc, 0, r.err),
  );
  r = partE("for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 10));");
  await t.test("(e-k) a one-line poll on setTimeout fails", () => assert.equal(part(r.err, "e").length, 1, r.err));
  r = partE("for (let i = 0; i < rows.length; i++) await save(rows[i]);");
  await t.test("(e-k) a loop bounded by a length is no limit", () => assert.equal(r.rc, 0, r.err));

  r = partE('spawnSync("node", [], { timeout: opts.timeout ?? 120_000 });');
  await t.test("(e-m) a number given as a fallback limit fails", () =>
    assert.equal(part(r.err, "e")[0]?.split(" — ")[0], ".agents/x/a.test.ts:1: (e) fixed time limit 120_000"),
  );
  r = partE(
    'function run(args: string[], timeout: number = 60_000) {\n  return spawnSync("node", args, { timeout });\n}',
  );
  await t.test("(e-n) a timeout parameter's numeric default fails", () =>
    assert.equal(part(r.err, "e").length, 1, r.err),
  );
  r = partE("if (opts.timeout === 5) skip();\na.filters.timeout = 5; // not a hang limit: the alert filter under test");
  await t.test("(e-n) a comparison or an excused property write passes", () => assert.equal(r.rc, 0, r.err));
  r = partE('spawnSync("node", ["a.ts"], { timeout: 30_000 });', ".agents/skills/x/scripts/tests/cases.ts");
  await t.test("(e-l) a .ts under a tests/ segment is a test file", () =>
    assert.equal(part(r.err, "e").length, 1, r.err),
  );
  r = partE('spawnSync("node", ["a.ts"], { timeout: 30_000 });', ".agents/x/src/run.ts");
  await t.test("(e-l) a non-test file is outside part (e)", () => assert.equal(part(r.err, "e").length, 0, r.err));
  {
    const repo = wbrepo();
    git(repo, "checkout", "-q", "-b", "work");
    f(repo, ".agents/x/a.test.ts", "const deadline = Date.now() + 60_000;");
    commitAll(repo, "commit a fixed limit");
    r = run(repo);
    await t.test("(e-l) committed, the no-argument run no longer sees it", () => assert.equal(r.rc, 0, r.err));
    r = run(repo, "--since", "main");
    await t.test("(e-l) --since <base>, as land.ts runs it, refuses the committed change", () =>
      assert.equal(part(r.err, "e")[0]?.split(" — ")[0], ".agents/x/a.test.ts:1: (e) fixed time limit 60_000"),
    );
  }

  const heads = (x: Run): string[] => part(x.err, "e").map((l) => l.split(" — ")[0] ?? "");
  r = partE('spawnSync("node", ["a.ts"], {\n  timeout:\n    30_000,\n});');
  await t.test("(e-o) a limit on the line after timeout: fails at its line", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:3: (e) fixed time limit 30_000"]),
  );
  r = partE('spawnSync("node", ["a.ts"], { timeout: 3e4 });');
  await t.test("(e-o) a limit in exponent form fails", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:1: (e) fixed time limit 3e4"]),
  );

  r = partE('const p = new Promise((_, no) => setTimeout(() => no(new Error("hung")), 30_000));');
  await t.test("(e-p) a guard whose reject has another name fails", () =>
    assert.equal(part(r.err, "e").length, 1, r.err),
  );
  r = partE('const p = new Promise((ok, no) => {\n  setTimeout(() => no("hung"), 30_000);\n});');
  await t.test("(e-p) …even when it rejects with no Error", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:2: (e) fixed time limit 30_000"]),
  );
  r = partE('setTimeout(() => console.log("reject(", "kill("), 30_000);');
  await t.test("(e-p) reject( or kill( inside a string is no guard", () => assert.equal(r.rc, 0, r.err));

  r = partE('const note = "// not a hang limit: fixture";\nspawnSync("node", [], { timeout: 30000 });');
  await t.test("(e-q) a why-comment inside a string on the line above excuses nothing", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:2: (e) fixed time limit 30000"]),
  );
  r = partE('spawnSync("node", ["// not a hang limit: x"], { timeout: 30000 });');
  await t.test("(e-q) …nor one inside a string on the same line", () =>
    assert.equal(part(r.err, "e").length, 1, r.err),
  );

  r = partE(
    'const LIMIT = 30_000;\nspawnSync("node", [], { timeout: LIMIT });\nfunction inner() {\n  // not a hang limit: the code under test\'s own setting\n  const LIMIT = 5;\n  return LIMIT;\n}',
  );
  await t.test("(e-r) a later declaration of the same name does not hide the one the limit uses", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:1: (e) fixed time limit 30_000"]),
  );

  r = partE(
    'async function waitFor(cond: () => boolean, ms = 10_000): Promise<void> {\n  const end = Date.now() + ms;\n  while (!cond()) {\n    if (Date.now() > end) throw new Error("late");\n    await new Promise((r) => setTimeout(r, 50));\n  }\n}',
  );
  await t.test("(e-s) a wait helper's numeric default limit fails at the default", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:1: (e) fixed time limit 10_000"]),
  );
  r = partE(
    'const until = async (ok: () => boolean, ms = 10_000) => {\n  const end = Date.now() + ms;\n  while (!ok()) {\n    if (Date.now() > end) throw new Error("late");\n    await new Promise((r) => setTimeout(r, 50));\n  }\n};',
  );
  await t.test("(e-s) …in an arrow helper too", () => assert.equal(part(r.err, "e").length, 1, r.err));
  r = partE(
    'async function until(what: string, ok: () => boolean, ms: number): Promise<void> {\n  const end = Date.now() + ms;\n  while (!ok()) {\n    if (Date.now() > end) throw new Error(what);\n    await new Promise((r) => setTimeout(r, 50));\n  }\n}\nawait until("a", () => true, CHILD_LIMIT_MS);\nawait until("b", () => true, 10_000);',
  );
  await t.test("(e-t) a number passed as a wait helper's limit fails at the call", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:9: (e) fixed time limit 10_000"]),
  );
  r = partE(
    'function run(args: string[], ms: number) {\n  return spawnSync("node", args, { timeout: ms });\n}\nrun(["a"], 20_000);',
  );
  await t.test("(e-t) …and a number passed to a helper that hands it to a spawn", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:4: (e) fixed time limit 20_000"]),
  );
  r = partE(
    "const later = (ms: number) => Date.now() + ms;\nrun(later(90_000));\nconst at = (ms = 60_000) => new Date(Date.now() + ms);",
  );
  await t.test("(e-t) a date helper that adds its parameter to Date.now(), waiting for nothing, is no limit", () =>
    assert.equal(r.rc, 0, r.err),
  );
  r = partE(
    'function within<T>(p: Promise<T>, ms: number) {\n  return Promise.race([p, new Promise<"timed out">((r) => setTimeout(() => r("timed out"), ms))]);\n}\nawait within(exited, 5_000);',
  );
  await t.test("(e-p) a timer raced against the work is a guard, whatever it resolves", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:4: (e) fixed time limit 5_000"]),
  );
  r = partE('setTimeout(() => stop.abort(new Error("deadline")), 20);');
  await t.test("(e-p) an abort the test fires with an Error is no guard", () => assert.equal(r.rc, 0, r.err));
  r = partE("function rows(n = 10_000) {\n  return Array.from({ length: n });\n}\nrows(5_000);");
  await t.test("(e-t) a numeric parameter that is no limit passes", () => assert.equal(r.rc, 0, r.err));

  {
    const repo = wbrepo();
    f(
      repo,
      "packages/test-pids/pids.ts",
      "export async function waitGone(pid: number, ms: number): Promise<boolean> {\n  const end = Date.now() + ms;\n  while (Date.now() < end) {\n    if (!alive(pid)) return true;\n    await new Promise((r) => setTimeout(r, 50));\n  }\n  return !alive(pid);\n}\nexport const at = (ms: number) => Date.now() + ms;",
    );
    f(
      repo,
      ".agents/x/a.test.ts",
      'import { at, waitGone as gone } from "../../packages/test-pids/pids.ts";\nawait gone(1, 2_000);\nawait gone(1, 0);\nawait gone(1, CHILD_LIMIT_MS);\nrun(at(90_000));',
    );
    r = run(repo);
    await t.test("(e-v) a number passed as an imported wait helper's limit fails at the call", () =>
      assert.deepEqual(heads(r), [".agents/x/a.test.ts:2: (e) fixed time limit 2_000"]),
    );
  }
  {
    const repo = wbrepo();
    f(
      repo,
      ".agents/x/src/poll.ts",
      "export async function poll(ms: number) {\n  const end = Date.now() + ms;\n  while (Date.now() < end) await new Promise((r) => setTimeout(r, 50));\n}",
    );
    f(repo, ".agents/x/a.test.ts", 'import { poll } from "../x/src/poll.ts";\nawait poll(2_000);');
    r = run(repo);
    await t.test("(e-v) a number passed to the code under test is its own setting, not the test's limit", () =>
      assert.equal(r.rc, 0, r.err),
    );
  }
  r = partE(
    "async function gone(pid: number, ms: number) {\n  const end = Date.now() + ms;\n  while (Date.now() < end) await sleep(50);\n}\nawait gone(1, 0);",
  );
  await t.test("(e-v) a zero limit, which looks once, is no hang limit", () => assert.equal(r.rc, 0, r.err));
  r = partE(
    'function runProgram(body: string, killAfterMs = 20_000): Promise<{ code: number; stdout: string }> {\n  return new Promise((done) => {\n    const c = spawn("node", [body]);\n    const t = setTimeout(() => c.kill("SIGKILL"), killAfterMs);\n    c.on("exit", (code) => {\n      clearTimeout(t);\n      done({ code: code ?? 1, stdout: "" });\n    });\n  });\n}',
  );
  await t.test("(e-w) a helper whose return type holds an object still has its default read", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:1: (e) fixed time limit 20_000"]),
  );
  r = partE("const late = new Promise((resolve) => setTimeout(resolve, 30000));\nawait Promise.race([work, late]);");
  await t.test("(e-x) a timer promise raced by its name is a guard", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:1: (e) fixed time limit 30000"]),
  );
  r = partE("const late = new Promise(resolve => setTimeout(resolve, 30000)); await Promise.race([work, late]);");
  await t.test("(e-x) …its executor's parameter written without parentheses", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:1: (e) fixed time limit 30000"]),
  );
  r = partE("const nap = new Promise((resolve) => setTimeout(resolve, 100));\nawait nap;");
  await t.test("(e-x) a timer promise only awaited is a sleep, not a guard", () => assert.equal(r.rc, 0, r.err));
  r = partE(
    'spawnSync("node", [], { timeout: 0x7530 });\nfor (let i = 0; i < 3e2; i++) await sleep(100);\nspawnSync("node", [], { timeout: 0e0 });',
  );
  await t.test("(e-y) a hex limit and an exponent bound fail; a zero in exponent form passes", () =>
    assert.deepEqual(heads(r), [
      ".agents/x/a.test.ts:1: (e) fixed time limit 0x7530",
      ".agents/x/a.test.ts:2: (e) fixed time limit 3e2",
    ]),
  );
  r = partE(
    'const h = {\n  async until(check: () => boolean, ms = CHILD_LIMIT_MS) {\n    const end = Date.now() + ms;\n    while (!check()) {\n      if (Date.now() > end) throw new Error("late");\n      await sleep(50);\n    }\n  },\n  poll: async (check: () => boolean, ms: number) => {\n    const end = Date.now() + ms;\n    while (!check() && Date.now() < end) await sleep(50);\n  },\n};\nawait h.until(() => true, 20000);\nawait h.poll(() => true, 5000);',
  );
  await t.test("(e-z) a number passed to a method or property helper's limit fails at the call", () =>
    assert.deepEqual(heads(r), [
      ".agents/x/a.test.ts:14: (e) fixed time limit 20000",
      ".agents/x/a.test.ts:15: (e) fixed time limit 5000",
    ]),
  );
  r = partE('for (let i = 0; i < 3e0_2; i++) await sleep(100);\nspawnSync("node", [], { timeout: 1.5e1_0 });');
  await t.test("(e-y) a separator inside a fraction or exponent is still a number", () =>
    assert.deepEqual(heads(r), [
      ".agents/x/a.test.ts:1: (e) fixed time limit 3e0_2",
      ".agents/x/a.test.ts:2: (e) fixed time limit 1.5e1_0",
    ]),
  );
  r = partE(
    "function run(ms = 20_000): Map<string, number> {\n  setTimeout(() => fail(), ms);\n  return new Map();\n}",
  );
  await t.test("(e-w) a comma inside a generic return type does not end the function", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:1: (e) fixed time limit 20_000"]),
  );
  r = partE(
    'test("a", async () => {\n  const late = new Promise((r) => setTimeout(r, 100));\n  await late;\n});\ntest("b", async () => {\n  const late = work();\n  await Promise.race([late, other]);\n});',
  );
  await t.test("(e-x) a same-named promise raced in another test does not make a sleep a guard", () =>
    assert.equal(r.rc, 0, r.err),
  );
  r = partE(
    "const h = {\n  async until(check: () => boolean, ms: number) {\n    const end = Date.now() + ms;\n    while (!check() && Date.now() < end) await sleep(50);\n  },\n};\nconst other = { until: (check: () => boolean, count: number) => count };\nother.until(() => true, 2);\nawait h.until(() => true, 9000);",
  );
  await t.test("(e-z) a member call on another object of the same method name is not the helper", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:9: (e) fixed time limit 9000"]),
  );
  r = partE(
    'const ms = .5e5;\nspawnSync("node", [], { timeout: ms });\nconst n = 0b111;\nspawnSync("node", [], { timeout: n });',
  );
  await t.test("(e-y) a declared limit in any number form fails at its declaration", () =>
    assert.deepEqual(heads(r), [
      ".agents/x/a.test.ts:1: (e) fixed time limit .5e5",
      ".agents/x/a.test.ts:3: (e) fixed time limit 0b111",
    ]),
  );
  r = partE(
    'test("outer", async (t) => {\n  const late = new Promise((r) => setTimeout(r, 100));\n  await late;\n  await t.test("inner", async () => {\n    const late = work();\n    await Promise.race([late, other]);\n  });\n});',
  );
  await t.test("(e-x) a same-named promise raced in a nested test does not make the outer sleep a guard", () =>
    assert.equal(r.rc, 0, r.err),
  );
  r = partE(
    "function race() {\n  return Promise.race([work, late]);\n}\nconst late = new Promise((r) => setTimeout(r, 30000));\nawait race();",
  );
  await t.test("(e-x) a promise raced by a function written above its declaration is raced", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:4: (e) fixed time limit 30000"]),
  );
  r = partE(
    "const h = {\n  run(ms: number) {\n    setTimeout(() => fail(), ms);\n  },\n};\nconst o = {\n  run(n: number) {\n    return n;\n  },\n  go() {\n    return this.run(2);\n  },\n};\nh.run(CHILD_LIMIT_MS);",
  );
  await t.test("(e-z) this.<name>( in another object is not the helper", () => assert.equal(r.rc, 0, r.err));
  r = partE(
    "const a = {\n  run(ms: number) {\n    setTimeout(() => fail(), ms);\n  },\n};\nconst b = {\n  run(ms: number) {\n    setTimeout(() => fail(), ms);\n  },\n};\na.run(1000);\nb.run(2000);",
  );
  await t.test("(e-z) two objects' same-named helpers each have their callers read", () =>
    assert.deepEqual(heads(r), [
      ".agents/x/a.test.ts:11: (e) fixed time limit 1000",
      ".agents/x/a.test.ts:12: (e) fixed time limit 2000",
    ]),
  );
  r = partE("class Runner {\n  static run(ms: number) {\n    setTimeout(() => fail(), ms);\n  }\n}\nRunner.run(5000);");
  await t.test("(e-z) a class's static helper called on the class fails at the call", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:6: (e) fixed time limit 5000"]),
  );
  r = partE('spawnSync("node", [], { timeout: 0x1e+3 });');
  await t.test("(e-y) a hex number followed by + is that number, not one token", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:1: (e) fixed time limit 0x1e"]),
  );
  r = partE('for (let i = 0; i < 3e+2; i++) await sleep(100);\nspawnSync("node", [], { timeout: 0e+3 });');
  await t.test("(e-y) an exponent with a sign is one number", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:1: (e) fixed time limit 3e+2"]),
  );
  r = partE(
    "for (let i = 0; i < 300; i++) {\n  if (ready()) break;\n  await new Promise((r) => setTimeout(r, 100));\n}",
  );
  await t.test("(e-u) a count-bounded poll over several lines fails at its bound", () =>
    assert.deepEqual(heads(r), [".agents/x/a.test.ts:1: (e) fixed time limit 300"]),
  );
  r = partE("for (let i = 0; i < 3; i++) {\n  await h.run(i);\n}");
  await t.test("(e-u) a several-line loop that awaits no delay is no poll", () => assert.equal(r.rc, 0, r.err));

  // <line>: (e) … of each violation, whatever file the case is in.
  const at = (x: Run): string[] => heads(x).map((h) => h.slice(h.indexOf(":") + 1));
  r = partE(
    "function a(){const ms = 12;return ms;}\nfunction b(){const ms = CHILD_LIMIT_MS; spawnSync(cmd,[],{timeout:ms});}",
  );
  await t.test("(e-aa) a same-named number in another function is not the limit", () => assert.equal(r.rc, 0, r.err));
  r = partE(
    "const ms = 12;\nfunction run(ms: number) {\n  spawnSync(cmd, [], { timeout: ms });\n}\nrun(CHILD_LIMIT_MS);",
  );
  await t.test("(e-aa) …nor is an outer number a parameter shadows", () => assert.equal(r.rc, 0, r.err));
  r = partE("const ms = 12;\nfunction run() {\n  const { ms } = opts;\n  spawnSync(cmd, [], { timeout: ms });\n}");
  await t.test("(e-aa) …or one a destructured name shadows", () => assert.equal(r.rc, 0, r.err));
  r = partE("const ms = 30_000;\nfunction run() {\n  if (slow) {\n    spawnSync(cmd, [], { timeout: ms });\n  }\n}");
  await t.test("(e-aa) an outer number read from a nested block is still the limit", () =>
    assert.deepEqual(at(r), ["1: (e) fixed time limit 30_000"]),
  );
  r = partE("const ms = 30_000;\nfor (let ms = 5; ms < 9; ms++) step(ms);\nspawnSync(cmd, [], { timeout: ms });");
  await t.test("(e-aa) a loop's own counter does not reach past the loop", () =>
    assert.deepEqual(at(r), ["1: (e) fixed time limit 30_000"]),
  );
  for (const pattern of ["{ delay = ms }", "{ a: { b: delay = ms } }", "[delay = ms]", "{ ms: delay }"]) {
    r = partE(
      `const ms = 30000;\nfunction run() {\n  const ${pattern} = opts;\n  spawnSync(cmd, [], { timeout: ms });\n}`,
    );
    await t.test(`(e-aa) …while ${pattern} declares no ms, so the outer number is the limit`, () =>
      assert.deepEqual(at(r), ["1: (e) fixed time limit 30000"]),
    );
  }
  for (const pattern of ["{ ms = 5 }", "{ a: { ms } }", "[first, ms]", "{ delay: ms = other }", "{ a, ...ms }"]) {
    r = partE(
      `const ms = 30000;\nfunction run() {\n  const ${pattern} = opts;\n  spawnSync(cmd, [], { timeout: ms });\n}`,
    );
    await t.test(`(e-aa) …and ${pattern} does declare it`, () => assert.equal(r.rc, 0, r.err));
  }
  r = partE("spawnSync(cmd, [], {timeout: (opts.timeout) ?? 30000});");
  await t.test("(e-ab) a fallback after a parenthesized expression fails", () =>
    assert.deepEqual(at(r), ["1: (e) fixed time limit 30000"]),
  );
  r = partE("spawnSync(cmd, [], { timeout: limitOf(opts, env[KEY]) ?? 30000 });");
  await t.test("(e-ab) …and one after a call with arguments of its own", () =>
    assert.deepEqual(at(r), ["1: (e) fixed time limit 30000"]),
  );
  r = partE("spawnSync(cmd, [], {\n  timeout: opts.timeout\n    ?? 30000,\n});");
  await t.test("(e-ab) …and one carried onto the next line", () =>
    assert.deepEqual(at(r), ["3: (e) fixed time limit 30000"]),
  );
  r = partE("spawnSync(cmd, [], { timeout: Math.min(ms, 30000) });");
  await t.test("(e-ab) …and one given to Math.min", () => assert.deepEqual(at(r), ["1: (e) fixed time limit 30000"]));
  r = partE('const timeout = start("job", "", {}, 124);\nspawnSync(cmd, [], { timeout: budget(ms, 3) });');
  await t.test("(e-ab) a call's later arguments are not its limit", () => assert.equal(r.rc, 0, r.err));
  for (const grouped of ["(budget(ms, 3))", "((budget(ms, 3)))", "Math.max(budget(ms, 3), LIMIT)"]) {
    r = partE(`spawnSync(cmd, [], { timeout: ${grouped} });`);
    await t.test(`(e-ab) …nor inside grouping: ${grouped}`, () => assert.equal(r.rc, 0, r.err));
  }
  for (const grouped of ["(budget(ms, 3) ?? 30000)", "Math.max(budget(ms, 3), 30000)", "((30000))"]) {
    r = partE(`spawnSync(cmd, [], { timeout: ${grouped} });`);
    await t.test(`(e-ab) …while a number of the group's own is: ${grouped}`, () =>
      assert.deepEqual(at(r), ["1: (e) fixed time limit 30000"]),
    );
  }
  r = partE("run({ timeout: () => AbortSignal.timeout(20) });");
  await t.test("(e-ab) a function handed to the code under test is not a limit", () => assert.equal(r.rc, 0, r.err));
  r = partE("const end = Date.now() + (LIMIT)\nconst n = 5\nconst late = Date.now() + (opts.ms ?? CHILD_LIMIT_MS)");
  await t.test("(e-ab) an expression ends with its line when the next one starts a statement", () =>
    assert.equal(r.rc, 0, r.err),
  );

  /** Each [what, test file, violations as "<line>: <number>"], one subtest a case. */
  const cases = async (rows: [string, string, string[]][]): Promise<void> => {
    for (const [what, body, want] of rows) {
      const x = partE(body);
      await t.test(what, () =>
        assert.deepEqual(
          at(x).map((l) => l.replace("(e) fixed time limit ", "")),
          want,
          body,
        ),
      );
    }
  };
  const HELPER = "function run(ms) { spawnSync(cmd, [], { timeout: ms }); }";
  await cases([
    [
      "(e-ac) a same-named function in a sibling scope is not the helper",
      "test('a',()=>{function run(ms){spawnSync(cmd,[],{timeout:ms})} run(CHILD_LIMIT_MS)}); test('b',()=>{function run(n){return n} run(2)});",
      [],
    ],
    [
      "(e-ac) …nor is an arrow, a parameter or a destructured name that shadows it",
      `${HELPER}\ntest('b', () => { const run = (n) => n; run(2); });\ntest('c', (run) => { run(3); });\ntest('d', run => run(4));\ntest('e', () => { const { run } = lib; run(5); });\ntest('f', ({ run }) => { run(6); });`,
      [],
    ],
    [
      "(e-ac) …while a call from a nested scope that declares no other is",
      `${HELPER}\ntest('b', () => {\n  if (slow) { run(2000); }\n});`,
      ["3: 2000"],
    ],
    [
      "(e-ac) …and one handed an arrow whose parameter has no parentheses",
      "function until(ok, ms) { setTimeout(() => fail(ok), ms); }\nuntil(x => x, 5000);",
      ["2: 5000"],
    ],
    [
      "(e-ac) …and one whose arrow body holds a semicolon in a type",
      "const run = (ms) =>\n  new Promise<{ code: number; out: string }>((ok) => spawn(cmd, { timeout: ms }, ok));\nrun(5000);",
      ["3: 5000"],
    ],
    [
      "(e-ac) two scopes' same-named helpers each have their own callers read",
      `test('a', () => { ${HELPER} run(1000); });\ntest('b', () => { ${HELPER} run(2000); });`,
      ["1: 1000", "2: 2000"],
    ],
    [
      "(e-ac) a method called on a same-named object of another scope is not the helper",
      "test('a', () => {\n  const h = {\n    run(ms) { spawnSync(cmd, [], { timeout: ms }); },\n  };\n  h.run(CHILD_LIMIT_MS);\n});\ntest('b', () => {\n  const h = lib();\n  h.run(2);\n});",
      [],
    ],
    [
      "(e-ac) a callback's parameter shadows an outer number",
      "const ms = 12;\neach((ms) => spawnSync(cmd, [], { timeout: ms }));\neach(({ ms }) => { spawnSync(cmd, [], { timeout: ms }); });",
      [],
    ],
    [
      "(e-ac) …but the parameter of a function type does not",
      "function run(cb: (ms: number) => void, ms = 30000) {\n  spawnSync(cmd, [], { timeout: ms });\n}",
      ["1: 30000"],
    ],
  ]);
  await cases([
    [
      "(e-ad) a fixed cap beside CHILD_LIMIT_MS fails",
      "spawnSync(cmd, [], {timeout: Math.min(30000, CHILD_LIMIT_MS)})",
      ["1: 30000"],
    ],
    [
      "(e-ad) …as does each fixed side of a choice",
      "spawnSync(cmd, [], { timeout: slow ? CHILD_LIMIT_MS : 5000 });\nspawnSync(cmd, [], { timeout: n > 3 ? 6000 : 7000 });",
      ["1: 5000", "2: 6000", "2: 7000"],
    ],
    [
      "(e-ad) …and one in a declaration or a parameter's default",
      "const ms = Math.min(30000, CHILD_LIMIT_MS);\nspawnSync(cmd, [], { timeout: ms });\nfunction run(limit = Math.min(4000, CHILD_LIMIT_MS)) {\n  spawnSync(cmd, [], { timeout: limit });\n}",
      ["1: 30000", "3: 4000"],
    ],
    [
      "(e-ad) …and a named one",
      "const cap = 30000;\nspawnSync(cmd, [], { timeout: Math.min(cap, CHILD_LIMIT_MS) });",
      ["1: 30000"],
    ],
    ...[
      "3 * CHILD_LIMIT_MS",
      "CHILD_LIMIT_MS * n + 5_000",
      "2 * (opts.ms ?? CHILD_LIMIT_MS)",
      "Math.min(ms, 2 * CHILD_LIMIT_MS)",
      "Math.max(30_000, CHILD_LIMIT_MS)",
      "argv.length > 2 ? CHILD_LIMIT_MS : 2 * CHILD_LIMIT_MS",
    ].map((ok): [string, string, string[]] => [
      `(e-ad) ${ok} passes`,
      `spawnSync(cmd, [], { timeout: ${ok} });\nfunction run(ms = ${ok}) {\n  spawnSync(cmd, [], { timeout: ms });\n}`,
      [],
    ]),
    [
      "(e-ad) a deadline compared in a condition is still read",
      "const late = Date.now() + 60000 > end ? 1 : 2;",
      ["1: 60000"],
    ],
  ]);
  await cases(
    ["ms", "(ms)", "((ms))", "(ms as number)", "opts.ms ?? (ms)"].map((form) => [
      `(e-ae) a number named as ${form} fails at its declaration`,
      `const ms = 30000;\nspawnSync(cmd, [], {timeout: ${form}});`,
      ["1: 30000"],
    ]),
  );
  await cases([
    ["(e-ae) …and so does a grouped number", "const ms = (30000);\nspawnSync(cmd, [], { timeout: ms });", ["1: 30000"]],
  ]);
  await cases([
    [
      "(e-af) a promise's reject passed straight to setTimeout is a guard",
      "new Promise((ok, no) => setTimeout(no, 30000))",
      ["1: 30000"],
    ],
    [
      "(e-af) …in a function executor, and with an argument bound",
      "new Promise(function (ok, no) { setTimeout(no, 30000); });\nnew Promise((ok, no) => setTimeout(no.bind(null, late), 20000));",
      ["1: 30000", "2: 20000"],
    ],
    [
      "(e-af) …and one taken from elsewhere by the name reject",
      "const d = Promise.withResolvers();\nsetTimeout(d.reject, 30000);",
      ["2: 30000"],
    ],
    [
      "(e-af) a promise's resolve passed straight is a sleep",
      "await new Promise((no, bad) => setTimeout(no, 100));\nawait new Promise((ok, no) => { each((no) => setTimeout(no, 100)); });",
      [],
    ],
  ]);
  await cases([
    [
      "(e-ah) a var is read from its whole function, whatever block it sits in",
      "function a(){if(ok){var ms=30000;}spawnSync(cmd,[],{timeout:ms})}\nfunction b(){spawnSync(cmd,[],{timeout:ms})}",
      ["1: 30000"],
    ],
    [
      "(e-ah) a caught name shadows the outer number, in its own block alone",
      "const ms=10;try{}catch(ms){spawnSync(cmd,[],{timeout:ms})}",
      [],
    ],
    [
      "(e-ah) …and past that block the outer number is the limit",
      "const ms=10;try{}catch(ms){}\nspawnSync(cmd,[],{timeout:ms})",
      ["1: 10"],
    ],
    [
      "(e-ah) …while a call of a method named catch binds nothing",
      "const ms=10;p.catch(ms);\nspawnSync(cmd,[],{timeout:ms})",
      ["1: 10"],
    ],
  ]);
  await cases([
    [
      "(e-ag) a why-comment after one statement does not excuse the next line",
      "run({timeout: 5}); // not a hang limit: fixture\nspawnSync(cmd, [], {timeout: 5000});",
      ["2: 5000"],
    ],
    [
      "(e-ag) …while one alone on its line, indented, does",
      "  // not a hang limit: fixture\n  spawnSync(cmd, [], {timeout: 5000});",
      [],
    ],
  ]);
});

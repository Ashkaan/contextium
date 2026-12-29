// check-skills.test.ts — the boundary rows of check-skills.ts: the validator
// relayed, the three local rules (metadata, a folder without SKILL.md, the
// state/ convention), the scan modes land.ts calls, and the two caller errors.
//
// Run: node --test --experimental-strip-types templates/agents/checks/check-skills.test.ts
//      VALIDATOR=<path to agentskills> node --test … to run the rows against the
//      published validator instead of the built-in reading (the default here,
//      because it is what a machine without Python runs).
//
// Fixtures are throwaway skill trees under a temp dir; the scan-mode rows use
// a real `git init`-ed tree, because those modes read `git diff` and
// `git ls-files --others`. The script is spawned as a program, never imported.
// The rows assert the validator's own wording, so they hold for either one.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS } from "../packages/test-limits/test-limits.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK = join(HERE, "check-skills.ts");
const VALIDATOR = process.env.VALIDATOR || "builtin";
const TMP = mkdtempSync(join(tmpdir(), "check-skills-test-"));
/** The Markdown parser rule (h) reads with, where this machine has one. */
const MD_PARSER = [
  process.env.CHECK_SKILLS_MD_PARSER ?? "",
  join(HERE, "../../../node_modules/mdast-util-from-markdown/index.js"),
  join((spawnSync("npm", ["root", "-g"], { encoding: "utf8" }).stdout ?? "").trim(), "mdast-util-from-markdown/index.js"),
  join(dirname(dirname(process.execPath)), "lib/node_modules/mdast-util-from-markdown/index.js"),
].find((p) => p !== "" && existsSync(p));
/** Options for a row that needs it. */
const PARSED = {
  skip: MD_PARSER === undefined && "needs mdast-util-from-markdown (npm i -g mdast-util-from-markdown)",
};
after(() => rmSync(TMP, { recursive: true, force: true }));

// Under .agents/, as an install lays it out: metadata.peers resolve from TMP.
const SKILLS = join(TMP, ".agents", "skills");
let ROOT = SKILLS;
mkdirSync(ROOT, { recursive: true });

/** make_skill <name> <frontmatter-body> [body-text] — writes $ROOT/<name>/SKILL.md */
function makeSkill(name: string, fm: string, body = `# ${name}`): void {
  mkdirSync(join(ROOT, name), { recursive: true });
  writeFileSync(join(ROOT, name, "SKILL.md"), `---\n${fm}\n---\n${body}\n`);
}

function runCheck(args: string[], env: NodeJS.ProcessEnv = {}) {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", CHECK, ...args], {
    cwd: ROOT,
    env: { ...process.env, HOME: join(TMP, "home"), SKILLS_ROOT: ROOT, SKILLS_REF_BIN: VALIDATOR, CHECK_SKILLS_MD_PARSER: MD_PARSER, ...env },
    encoding: "utf8",
    timeout: CHILD_LIMIT_MS,
  });
  return { stdout: r.stdout, stderr: r.stderr, out: `${r.stdout}${r.stderr}`.replace(/\n+$/, ""), rc: r.status };
}

/**
 * expect <ok|violation|caller-error> <needle-or-empty> <args…> — runs the check
 * with SKILLS_ROOT=ROOT, asserts the exit code (0 / 1 / 2) and, when a needle
 * is given, that the combined output mentions it.
 */
function expect(want: "ok" | "violation" | "caller-error", needle: string, ...args: string[]): void {
  const { out, rc } = runCheck(args);
  const got = rc === 0 ? "ok" : rc === 1 ? "violation" : rc === 2 ? "caller-error" : `exit ${rc}`;
  assert.equal(got, want, `expected ${want}, got ${got}: ${out}`);
  if (needle !== "") assert.ok(out.includes(needle), `output lacks "${needle}": ${out}`);
}

const MINIMAL = "name: alpha\ndescription: Does one thing, and is used when that thing is asked for.";

// 1. A minimal valid skill.
test("minimal valid skill", () => {
  makeSkill("alpha", MINIMAL);
  expect("ok", "OK — 1 skill(s) checked", "alpha");
});

// 2. A retired key is relayed from the validator.
test("argument-hint is an unexpected field", () => {
  makeSkill("alpha", `${MINIMAL}\nargument-hint: "[x]"`);
  expect("violation", "alpha/SKILL.md: Unexpected fields in frontmatter: argument-hint", "alpha");
});

// 3. name ≠ folder, relayed.
test("name must equal the folder name", () => {
  makeSkill("alpha", "name: beta\ndescription: Does one thing.");
  expect("violation", "alpha/SKILL.md:", "alpha");
});

// 3b. The validator's own rules, one row each, in its wording — what the
//     built-in reading must reproduce where the published validator is absent.
function rowsSkill(name: string, fm: string, want: "ok" | "violation", needle: string): void {
  rmSync(join(ROOT, name), { recursive: true, force: true });
  makeSkill(name, fm);
  try {
    expect(want, needle, name);
  } finally {
    rmSync(join(ROOT, name), { recursive: true, force: true });
  }
}
const LONG = "a".repeat(65);
// 1,024 characters is inside the validator's limit, so the one violation is the
// local cap of 120.
const AT_1024 =
  "FAIL — 1 skill(s) checked, 1 violation(s)\nalpha/SKILL.md: description is 1024 characters; at most 120";
const ROWS: [string, string, string, "ok" | "violation", string][] = [
  ["an uppercase name", "Alpha", "name: Alpha\ndescription: x", "violation", "must be lowercase"],
  ["a doubled hyphen", "a--b", "name: a--b\ndescription: x", "violation", "consecutive hyphens"],
  ["a trailing hyphen", "ab-", "name: ab-\ndescription: x", "violation", "cannot start or end with a hyphen"],
  ["an underscore", "a_b", "name: a_b\ndescription: x", "violation", "contains invalid characters"],
  ["a 65-character name", LONG, `name: ${LONG}\ndescription: x`, "violation", "exceeds 64 character limit (65 chars)"],
  ["no description", "alpha", "name: alpha", "violation", "Missing required field in frontmatter: description"],
  ["no name", "alpha", "description: x", "violation", "Missing required field in frontmatter: name"],
  ["an empty description", "alpha", 'name: alpha\ndescription: ""', "violation", "Field 'description' must be a non-empty string"],
  [
    "a 1025-character description",
    "alpha",
    `name: alpha\ndescription: ${"x".repeat(1025)}`,
    "violation",
    "Description exceeds 1024 character limit (1025 chars)",
  ],
  ["a 1024-character description", "alpha", `name: alpha\ndescription: ${"x".repeat(1024)}`, "violation", AT_1024],
  [
    "a 501-character compatibility",
    "alpha",
    `name: alpha\ndescription: x\ncompatibility: ${"x".repeat(501)}`,
    "violation",
    "Compatibility exceeds 500 character limit (501 chars)",
  ],
  ["an unclosed quote", "alpha", 'name: alpha\ndescription: "unclosed', "violation", "Invalid YAML in frontmatter"],
  [
    "an unclosed quote in a metadata value",
    "alpha",
    'name: alpha\ndescription: x\nmetadata:\n  peers: "unclosed',
    "violation",
    "Invalid YAML in frontmatter",
  ],
  [
    "text after a metadata value's closing quote",
    "alpha",
    'name: alpha\ndescription: x\nmetadata:\n  peers: "a b" trailing',
    "violation",
    "Invalid YAML in frontmatter",
  ],
  [
    "allowed-tools as a block list",
    "alpha",
    "name: alpha\ndescription: x\nallowed-tools:\n  - Bash\n  - Read",
    "ok",
    "OK — 1 skill(s) checked",
  ],
  // YAML shapes: a key's value is a scalar, a list or a map, and only a
  // scalar is a name, a description or a compatibility.
  ["a description that is a map", "alpha", "name: alpha\ndescription:\n  a: b", "violation", "Field 'description' must be a non-empty string"],
  ["a name that is a map", "alpha", "name:\n  a: b\ndescription: x", "violation", "Field 'name' must be a non-empty string"],
  ["a compatibility that is a list", "alpha", "name: alpha\ndescription: x\ncompatibility:\n  - a\n  - b", "violation", "Field 'compatibility' must be a string"],
  ["a compatibility that is a map", "alpha", "name: alpha\ndescription: x\ncompatibility:\n  node: 22", "violation", "Field 'compatibility' must be a string"],
  // A plain scalar cannot hold `: ` — YAML reads it as a nested mapping.
  ["a plain value holding ': '", "alpha", "name: alpha\ndescription: foo: bar", "violation", "Invalid YAML in frontmatter: mapping values are not allowed here"],
  ["a plain continuation line holding ': '", "alpha", "name: alpha\ndescription: foo\n  bar: baz", "violation", "Invalid YAML in frontmatter: mapping values are not allowed here"],
  ["a quoted value holding ': '", "alpha", 'name: alpha\ndescription: "foo: bar"', "ok", "OK — 1 skill(s) checked"],
  ["a colon without a space in a plain value", "alpha", "name: alpha\ndescription: see http://x.y/z and a:b # note: c", "ok", "OK — 1 skill(s) checked"],
  ["a '- ' continuation of a plain value is text, not a list", "alpha", "name: alpha\ndescription: foo\n  - bar", "ok", "OK — 1 skill(s) checked"],
  // Block scalars: a header may carry a comment, and the chomping indicator
  // decides the final newline the validator counts.
  [
    "a block header with a comment is still a block",
    "alpha",
    `name: alpha\ndescription: >- # why\n  ${"x".repeat(1025)}`,
    "violation",
    "Description exceeds 1024 character limit (1025 chars)",
  ],
  [
    "a clipped > block counts its final newline",
    "alpha",
    `name: alpha\ndescription: > # why\n  ${"x".repeat(1024)}`,
    "violation",
    "Description exceeds 1024 character limit (1025 chars)",
  ],
  ["a stripped >- block of 1024 characters", "alpha", `name: alpha\ndescription: >-\n  ${"x".repeat(1024)}`, "violation", AT_1024],
  // An indentation indicator fixes the indent, in either order with the
  // chomping indicator: spaces past it are text the length counts.
  [
    "a >2- block keeps the spaces past its indent",
    "alpha",
    `name: alpha\ndescription: >2-\n    ${"x".repeat(1023)}`,
    "violation",
    "Description exceeds 1024 character limit (1025 chars)",
  ],
  [
    "a |4 block keeps the spaces past its indent and clips",
    "alpha",
    `name: alpha\ndescription: |4\n      ${"x".repeat(1022)}`,
    "violation",
    "Description exceeds 1024 character limit (1025 chars)",
  ],
  // The two spaces past the indent count for the validator, not for the cap, which trims the ends.
  ["a >-2 block of 1024 characters with its spaces", "alpha", `name: alpha\ndescription: >-2\n    ${"x".repeat(1022)}`, "violation", AT_1024.replace("is 1024", "is 1022")],
  [
    "a whitespace line past the indent is text",
    "alpha",
    `name: alpha\ndescription: |2-\n  ${"x".repeat(1022)}\n    `,
    "violation",
    "Description exceeds 1024 character limit (1025 chars)",
  ],
  // A tab past the indent is text; one before the indent is reached is not
  // indentation YAML allows (strictyaml: ScannerError).
  [
    "a tab past a block's indent is text the length counts",
    "alpha",
    `name: alpha\ndescription: |2-\n  ${"x".repeat(1022)}\n    \t`,
    "violation",
    "Description exceeds 1024 character limit (1026 chars)",
  ],
  ["a tab before a block's indent is invalid YAML", "alpha", "name: alpha\ndescription: |2-\n  xxxxxxxxxx\n \t\n  y", "violation", "Invalid YAML in frontmatter"],
  // With no indicator the indent is found from the first line holding more than
  // spaces, and a tab is more than spaces: it is that first text line.
  [
    "a tab line opening an implicit-indent block is its first text",
    "alpha",
    `name: alpha\ndescription: |-\n  \t\n  ${"x".repeat(1023)}`,
    "violation",
    "Description exceeds 1024 character limit (1025 chars)",
  ],
  ["a tab at column 0 opening a block is invalid YAML", "alpha", "name: alpha\ndescription: |-\n\t\n  xxx", "violation", "Invalid YAML in frontmatter"],
  ["a line under the block's indent is invalid YAML", "alpha", "name: alpha\ndescription: >\n    aaa\n  bbb", "violation", "Invalid YAML in frontmatter"],
  ["a line under an indentation indicator is invalid YAML", "alpha", "name: alpha\ndescription: >4\n  text", "violation", "Invalid YAML in frontmatter"],
  // Names are Unicode letters and digits, NFKC-normalized, as the validator reads them.
  ["a Unicode lowercase name", "café", "name: café\ndescription: x", "ok", "OK — 1 skill(s) checked"],
  ["a Unicode uppercase name", "Café", "name: Café\ndescription: x", "violation", "must be lowercase"],
  ["a name equal to its folder after NFKC", "file", "name: \ufb01le\ndescription: x", "ok", "OK — 1 skill(s) checked"],
  ["a Unicode symbol in a name", "a\u2605b", "name: a\u2605b\ndescription: x", "violation", "contains invalid characters"],
];
for (const [label, name, fm, want, needle] of ROWS) {
  test(label, () => rowsSkill(name, fm, want, needle));
}
// The validator reports every name rule a name breaks, not the first.
test("a name breaking several rules reports each", () => {
  rmSync(join(ROOT, "alpha"), { recursive: true, force: true });
  makeSkill("alpha", "name: -Bad--x-\ndescription: x");
  try {
    const { out, rc } = runCheck(["alpha"]);
    assert.equal(rc, 1, out);
    for (const needle of ["must be lowercase", "cannot start or end with a hyphen", "consecutive hyphens", "Directory name 'alpha'"])
      assert.ok(out.includes(needle), `output lacks "${needle}": ${out}`);
  } finally {
    rmSync(join(ROOT, "alpha"), { recursive: true, force: true });
  }
});
test("no frontmatter", () => {
  mkdirSync(join(ROOT, "alpha"), { recursive: true });
  writeFileSync(join(ROOT, "alpha/SKILL.md"), "# no frontmatter\n");
  expect("violation", "must start with YAML frontmatter", "alpha");
});
test("frontmatter never closed", () => {
  writeFileSync(join(ROOT, "alpha/SKILL.md"), "---\nname: alpha\ndescription: x\n");
  expect("violation", "not properly closed", "alpha");
  rmSync(join(ROOT, "alpha"), { recursive: true, force: true });
});

// 4. metadata.peers as a string is fine.
test("metadata.peers string", () => {
  mkdirSync(join(TMP, "a"), { recursive: true });
  mkdirSync(join(TMP, "c"), { recursive: true });
  writeFileSync(join(TMP, "a/b.ts"), "export {};\n");
  writeFileSync(join(TMP, "c/d.md"), "Peer record.\n");
  makeSkill("alpha", `${MINIMAL}\nmetadata:\n  peers: "a/b.ts c/d.md c"`);
  expect("ok", "OK — 1 skill(s) checked", "alpha");
});

test("metadata.peers must resolve from the repo root, not the skill folder", () => {
  mkdirSync(join(ROOT, "alpha/scripts"), { recursive: true });
  writeFileSync(join(ROOT, "alpha/scripts/local.ts"), "export {};\n");
  makeSkill("alpha", `${MINIMAL}\nmetadata:\n  peers: "scripts/local.ts"`);
  expect("violation", "metadata.peers path does not exist from the repo root: scripts/local.ts", "alpha");
  makeSkill("alpha", `${MINIMAL}\nmetadata:\n  peers: ".agents/skills/alpha/scripts/local.ts"`);
  expect("ok", "OK — 1 skill(s) checked", "alpha");
});

// Contextium's own source keeps the layer at templates/agents/, which installs
// as .agents/: a peer written .agents/… is read beneath templates/agents/, as is
// AGENTS.md (an install links it to .agents/AGENTS.md), and any other peer from
// the repo that holds templates/.
test("metadata.peers in the template layout: .agents/… is read beneath templates/agents/", () => {
  const repo = join(TMP, "contextium-src");
  const skills = join(repo, "templates", "agents", "skills");
  mkdirSync(join(skills, "beta", "scripts"), { recursive: true });
  mkdirSync(join(repo, "templates", "agents", "agents"), { recursive: true });
  mkdirSync(join(repo, "docs"), { recursive: true });
  writeFileSync(join(skills, "beta", "scripts", "run.ts"), "export {};\n");
  writeFileSync(join(repo, "templates", "agents", "agents", "reviewer.md"), "A reviewer.\n");
  writeFileSync(join(repo, "docs", "guide.md"), "A guide.\n");
  writeFileSync(join(repo, "templates", "agents", "AGENTS.md"), "# AGENTS.md\n");
  const fm = "name: beta\ndescription: Does one thing, and is used when that thing is asked for.";
  const write = (peers: string): void =>
    writeFileSync(join(skills, "beta", "SKILL.md"), "---\n" + fm + "\nmetadata:\n  peers: \"" + peers + "\"\n---\n# beta\n");
  const check = () => {
    const r = spawnSync(process.execPath, ["--experimental-strip-types", CHECK, join(skills, "beta")], {
      cwd: repo,
      env: { ...process.env, SKILLS_ROOT: skills, SKILLS_REF_BIN: VALIDATOR },
      encoding: "utf8",
      timeout: CHILD_LIMIT_MS,
    });
    return { rc: r.status, out: r.stdout + r.stderr };
  };
  write(".agents/skills/beta/scripts/run.ts .agents/agents/reviewer.md docs/guide.md AGENTS.md");
  const ok = check();
  assert.equal(ok.rc, 0, ok.out);
  write(".agents/skills/beta/scripts/gone.ts");
  const missing = check();
  assert.equal(missing.rc, 1, missing.out);
  assert.ok(missing.out.includes("does not exist from the repo root: .agents/skills/beta/scripts/gone.ts"), missing.out);
  write(".agents/../../../outside.ts");
  assert.equal(check().rc, 1);
  // Installed, .agents/../../docs/guide.md climbs out of the repo; remapped
  // onto templates/agents/ first, it landed on this repo's docs/guide.md and
  // was accepted (Contextium v9.2.0 review). The peer as written is checked
  // against the install before it is remapped.
  write(".agents/../../docs/guide.md");
  const climbs = check();
  assert.equal(climbs.rc, 1, climbs.out);
  assert.ok(climbs.out.includes("must stay relative to the repo root: .agents/../../docs/guide.md"), climbs.out);
});

test("metadata.peers refuses missing, absolute and escaping paths", () => {
  for (const peer of ["retired/missing.ts", join(TMP, "a/b.ts"), "../outside.ts"]) {
    makeSkill("alpha", `${MINIMAL}\nmetadata:\n  peers: "${peer}"`);
    expect("violation", "metadata.peers path", "alpha");
  }
  // The same climb the template layout must refuse, in the installed one.
  makeSkill("alpha", `${MINIMAL}\nmetadata:\n  peers: ".agents/../../docs/guide.md"`);
  expect("violation", "must stay relative to the repo root: .agents/../../docs/guide.md", "alpha");
});
// The published validator reads strictyaml, which rejects flow syntax
// outright — so an inline `{…}` map is a validator violation before the local
// rule ever sees it. The block form above is the only one a skill may use.
test("metadata inline map is rejected by the validator", () => {
  makeSkill("alpha", `${MINIMAL}\nmetadata: {peers: "a b"}`);
  expect("violation", "flow mapping", "alpha");
});

// 5. A metadata key other than peers — inline and block forms alike.
test("metadata inline map: the validator's flow-syntax refusal is relayed", () => {
  makeSkill("alpha", `${MINIMAL}\nmetadata: {version: "1"}`);
  expect("violation", "flow mapping", "alpha");
});
test("metadata.version block", () => {
  makeSkill("alpha", `${MINIMAL}\nmetadata:\n  version: "1"`);
  expect("violation", "metadata.version", "alpha");
});

// 6. peers as a YAML list.
test("metadata.peers list", () => {
  makeSkill("alpha", `${MINIMAL}\nmetadata:\n  peers:\n    - a/b.sh`);
  expect("violation", "must be a string", "alpha");
});

// 7. peers as an empty string.
test("metadata.peers empty", () => {
  makeSkill("alpha", `${MINIMAL}\nmetadata:\n  peers: ""`);
  expect("violation", "metadata.peers", "alpha");
});

// 8. --all: a top-level folder without SKILL.md; .git, node_modules, .trash ignored.
test("--all flags a folder without SKILL.md", () => {
  makeSkill("alpha", MINIMAL);
  for (const d of ["stray/scripts", ".git", "node_modules/x", ".trash/old"])
    mkdirSync(join(ROOT, d), { recursive: true });
  writeFileSync(join(ROOT, "stray/scripts/x.sh"), "");
  expect("violation", "stray: no SKILL.md", "--all");
});
test("--all ignores .git, node_modules and .trash", () => {
  rmSync(join(ROOT, "stray"), { recursive: true, force: true });
  expect("ok", "OK — 1 skill(s) checked", "--all");
  for (const d of [".git", "node_modules", ".trash"]) rmSync(join(ROOT, d), { recursive: true, force: true });
});

// 9. state/ without _doc.md.
test("state/ without _doc.md", () => {
  makeSkill("alpha", MINIMAL);
  mkdirSync(join(ROOT, "alpha/state"), { recursive: true });
  writeFileSync(join(ROOT, "alpha/state/notes.md"), "x\n");
  expect("violation", "_doc.md", "alpha");
});

// 10. _doc.md present but SKILL.md links into state/.
test("SKILL.md linking into state/", () => {
  writeFileSync(join(ROOT, "alpha/state/_doc.md"), "doc\n");
  makeSkill("alpha", MINIMAL, "# alpha\n\nSee [notes](state/notes.md).");
  expect("violation", "never loaded at activation", "alpha");
});

// 11. _doc.md present and no link → ok; the other spellings of a self link
//     are violations; another tree's state/ is not one.
test("state/ with _doc.md and no link", () => {
  makeSkill("alpha", MINIMAL);
  expect("ok", "OK — 1 skill(s) checked", "alpha");
});
test("./state/ is a self link", () => {
  makeSkill("alpha", MINIMAL, "# alpha\n\nread ./state/notes.md");
  expect("violation", "never loaded at activation", "alpha");
});
test("home-path skills/<name>/state/ is a self link", () => {
  makeSkill("alpha", MINIMAL, "# alpha\n\nread ~/code/workbench/.agents/skills/alpha/state/notes.md");
  expect("violation", "never loaded at activation", "alpha");
});
test("<name>/state/ is a self link", () => {
  makeSkill("alpha", MINIMAL, "# alpha\n\nread alpha/state/notes.md");
  expect("violation", "never loaded at activation", "alpha");
});
test("../<name>/state/ is a self link", () => {
  makeSkill("alpha", MINIMAL, "# alpha\n\nread ../alpha/state/notes.md");
  expect("violation", "never loaded at activation", "alpha");
});
test("an absolute path into another checkout's skills/<name>/state/ is a self link", () => {
  makeSkill(
    "alpha",
    MINIMAL,
    "# alpha\n\nread /home/someone/.t3/worktrees/workbench/t3code-0000/.agents/skills/alpha/state/notes.md",
  );
  expect("violation", "never loaded at activation", "alpha");
});
test("an absolute path that resolves into this skill's state/ is a self link", () => {
  makeSkill("alpha", MINIMAL, `# alpha\n\nread ${ROOT}/alpha/state/notes.md`);
  expect("violation", "never loaded at activation", "alpha");
});
test("a home-rooted or absolute path into ANOTHER tree's <name>/state/ is not a self link", () => {
  makeSkill(
    "alpha",
    MINIMAL,
    "# alpha\n\nread ~/knowledge/alpha/state/notes.md and /tmp/knowledge/alpha/state/notes.md",
  );
  expect("ok", "OK — 1 skill(s) checked", "alpha");
});
test("another tree's state/ is not a self link, even under a folder of the same name", () => {
  makeSkill(
    "alpha",
    MINIMAL,
    "# alpha\n\nread knowledge/state/notes.md, ~/.local/state/x and knowledge/alpha/state/notes.md",
  );
  expect("ok", "OK — 1 skill(s) checked", "alpha");
  makeSkill("alpha", MINIMAL);
  rmSync(join(ROOT, "alpha/state"), { recursive: true, force: true });
});

// 11b. A skill that keeps state: state/entity-map.json is refused until
//      _doc.md sits beside it, passes with it, and SKILL.md may not name the file.
const NOTES = MINIMAL.replace("alpha", "notes");
test("notes/state/entity-map.json without _doc.md", () => {
  makeSkill("notes", NOTES);
  mkdirSync(join(ROOT, "notes/state"), { recursive: true });
  writeFileSync(join(ROOT, "notes/state/entity-map.json"), "{}\n");
  expect("violation", "_doc.md", "notes");
});
test("notes/state/ with _doc.md", () => {
  writeFileSync(join(ROOT, "notes/state/_doc.md"), "doc\n");
  expect("ok", "OK — 1 skill(s) checked", "notes");
});
test("SKILL.md naming state/entity-map.json", () => {
  makeSkill("notes", NOTES, "# notes\n\nlabels persist to `state/entity-map.json`.");
  expect("violation", "never loaded at activation", "notes");
  rmSync(join(ROOT, "notes"), { recursive: true, force: true });
});

// 11c. A skill only the user types: `disable-model-invocation: true`
//      in the frontmatter (Claude Code, Antigravity, Grok) and the fixed
//      `agents/openai.yaml` beside it (Codex) — both or neither, nothing else.
const HIDDEN = "name: hidden\ndisable-model-invocation: true\ndescription: Does one thing, typed by name only.";
const OPENAI_YAML = "policy:\n  allow_implicit_invocation: false\n";
function makeHidden(fm: string, openaiYaml: string | null): void {
  rmSync(join(ROOT, "hidden"), { recursive: true, force: true });
  makeSkill("hidden", fm);
  if (openaiYaml !== null) {
    mkdirSync(join(ROOT, "hidden/agents"), { recursive: true });
    writeFileSync(join(ROOT, "hidden/agents/openai.yaml"), openaiYaml);
  }
}
test("disable-model-invocation: true with its agents/openai.yaml", () => {
  makeHidden(HIDDEN, OPENAI_YAML);
  expect("ok", "OK — 1 skill(s) checked", "hidden");
});
test("disable-model-invocation: true without agents/openai.yaml", () => {
  makeHidden(HIDDEN, null);
  expect("violation", "hidden/SKILL.md: disable-model-invocation: true needs agents/openai.yaml", "hidden");
});
test("agents/openai.yaml without disable-model-invocation", () => {
  makeHidden(HIDDEN.replace("disable-model-invocation: true\n", ""), OPENAI_YAML);
  expect("violation", "hidden/SKILL.md: agents/openai.yaml without disable-model-invocation: true", "hidden");
});
test("disable-model-invocation: false is refused", () => {
  makeHidden(HIDDEN.replace(": true", ": false"), null);
  expect("violation", "hidden/SKILL.md: disable-model-invocation may only be true", "hidden");
});
test("agents/openai.yaml with any other content", () => {
  makeHidden(HIDDEN, `interface:\n  short_description: "x"\n${OPENAI_YAML}`);
  expect("violation", "hidden/SKILL.md: agents/openai.yaml must read exactly", "hidden");
});
test("agents/ holding another file", () => {
  makeHidden(HIDDEN, OPENAI_YAML);
  writeFileSync(join(ROOT, "hidden/agents/claude.yaml"), "x: 1\n");
  expect("violation", "hidden/SKILL.md: agents/claude.yaml", "hidden");
});
// 11d. A step that tells the model to run a hidden skill (a table row that
//      sends the model to `/hidden <slug> followup` is refused by the harness,
//      and the step stalls). Flagged from both ends: on the caller, and on
//      the hidden skill when another skill's step calls it.
function makeCaller(line: string): void {
  rmSync(join(ROOT, "caller"), { recursive: true, force: true });
  makeSkill("caller", "name: caller\ndescription: Calls another skill from one of its steps.", `# caller\n\n${line}`);
}
test("a step invoking a hidden skill is refused on the caller", () => {
  makeHidden(HIDDEN, OPENAI_YAML);
  makeCaller("| row | Final notice → `/hidden <slug> followup`. |");
  expect(
    "violation",
    "caller/SKILL.md: line 7 tells the model to run /hidden, which carries disable-model-invocation",
    "caller",
  );
});
test("a step invoking a hidden skill is refused on the hidden skill", () => {
  makeHidden(HIDDEN, OPENAI_YAML);
  makeCaller("Invoke `/hidden <name>`. It owns the card.");
  expect("violation", "hidden/SKILL.md: caller/SKILL.md line 7 tells the model to run /hidden", "hidden");
});
test("naming a hidden skill without invoking it passes", () => {
  makeHidden(HIDDEN, OPENAI_YAML);
  makeCaller(
    "Classify the way `/hidden` does; the user runs `/hidden` when ready.\n\n> Next: run **`/hidden 2026-10`**.",
  );
  expect("ok", "OK — 2 skill(s) checked", "caller", "hidden");
  rmSync(join(ROOT, "caller"), { recursive: true, force: true });
});
test("the key does not shield another retired key from the validator", () => {
  makeHidden(`${HIDDEN}\nwhen_to_use: always`, OPENAI_YAML);
  const { out, rc } = runCheck(["hidden"]);
  assert.equal(rc, 1, out);
  assert.ok(out.includes("Unexpected fields in frontmatter: when_to_use."), out);
  assert.ok(!out.includes("disable-model-invocation, "), out);
  rmSync(join(ROOT, "hidden"), { recursive: true, force: true });
});

// 12. --all over 0 skills.
test("--all over an empty root", () => {
  const saved = ROOT;
  ROOT = join(TMP, "empty");
  mkdirSync(ROOT, { recursive: true });
  try {
    expect("ok", "OK — 0 skill(s) checked", "--all");
  } finally {
    ROOT = saved;
  }
});

// 12b. --all over a root that cannot be read is a caller error, never an empty
// inventory reported as `OK — 0 skill(s) checked`.
test("--all over a missing or unreadable root exits 2", () => {
  const missing = runCheck(["--all"], { SKILLS_ROOT: join(TMP, "no-such-root") });
  assert.equal(missing.rc, 2, `missing root: got exit ${missing.rc}: ${missing.out}`);
  assert.ok(missing.out.includes("cannot read"), `missing root: output lacks "cannot read": ${missing.out}`);
  assert.ok(!missing.out.includes("OK —"), `missing root: reported OK: ${missing.out}`);
  const notDir = join(TMP, "a-file");
  writeFileSync(notDir, "x\n");
  const file = runCheck(["--all"], { SKILLS_ROOT: notDir });
  assert.equal(file.rc, 2, `root is a file: got exit ${file.rc}: ${file.out}`);
});

// 13. The validator missing → exit 2 naming the install line.
test("missing validator exits 2 with the install line", () => {
  const r = runCheck(["alpha"], { SKILLS_REF_BIN: join(TMP, "no-such-validator") });
  assert.equal(r.rc, 2, `missing validator: got exit ${r.rc}: ${r.out}`);
  assert.ok(r.out.includes("pip install skills-ref==0.1.1"), `missing validator: got exit ${r.rc}: ${r.out}`);
});

// 14. An unknown flag; and a scan asked of a root that is not a git tree.
test("unknown flag", () => {
  expect("caller-error", "", "--bogus");
});
test("no-args scan outside a git tree exits 2", () => {
  const saved = ROOT;
  ROOT = join(TMP, "nogit");
  mkdirSync(join(ROOT, "alpha"), { recursive: true });
  try {
    expect("caller-error", "not inside a git work tree");
  } finally {
    ROOT = saved;
  }
});

// 15. Scan modes, in a git repo.
const REPO = join(TMP, "repo");
function g(...args: string[]): void {
  execFileSync("git", ["-C", REPO, ...args], { stdio: "ignore" });
}

test("scan modes, in a git repo", async (t) => {
  mkdirSync(REPO, { recursive: true });
  g("init", "-q", "-b", "main");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "tester");
  ROOT = REPO;
  makeSkill("alpha", MINIMAL);
  makeSkill("gamma", "name: gamma\ndescription: Does another thing.");
  writeFileSync(join(REPO, "AGENTS.md"), "# skills\n");
  g("add", "-A");
  g("commit", "-q", "-m", "seed");

  await t.test("no args, nothing changed", () => {
    expect("ok", "OK — 0 skill(s) checked");
  });
  await t.test("no args, one SKILL.md edited", () => {
    makeSkill("alpha", `${MINIMAL}\nargument-hint: "[x]"`);
    expect("violation", "alpha/SKILL.md: Unexpected fields");
  });
  await t.test("…and only that skill is counted", () => {
    assert.equal(runCheck([]).stdout.replace(/\n+$/, ""), "FAIL — 1 skill(s) checked, 1 violation(s)");
    makeSkill("alpha", MINIMAL);
  });
  await t.test("an untracked new skill is checked", () => {
    makeSkill("delta", "name: delta\ndescription: New and untracked.");
    expect("ok", "OK — 1 skill(s) checked");
    rmSync(join(REPO, "delta"), { recursive: true, force: true });
  });
  await t.test("a change only under state/ selects the skill", () => {
    mkdirSync(join(REPO, "alpha/state"), { recursive: true });
    writeFileSync(join(REPO, "alpha/state/notes.md"), "x\n");
    expect("violation", "alpha/SKILL.md:");
  });
  await t.test("…and reports the missing _doc.md", () => {
    const { stderr } = runCheck([]);
    assert.ok(stderr.includes("_doc.md"), `…state violation: ${stderr}`);
    rmSync(join(REPO, "alpha/state"), { recursive: true, force: true });
  });
  await t.test("a new folder without SKILL.md is checked", () => {
    mkdirSync(join(REPO, "beta/scripts"), { recursive: true });
    writeFileSync(join(REPO, "beta/scripts/x.sh"), "");
    expect("violation", "beta: no SKILL.md");
    rmSync(join(REPO, "beta"), { recursive: true, force: true });
  });
  await t.test("a root-level file change selects nothing", () => {
    writeFileSync(join(REPO, "AGENTS.md"), "# skills, edited\n");
    expect("ok", "OK — 0 skill(s) checked");
    g("checkout", "-q", "--", "AGENTS.md");
  });
  // --since catches a change committed on the branch; no-args does not
  await t.test("no args misses a change already committed", () => {
    g("checkout", "-q", "-b", "feature");
    makeSkill("gamma", "name: gamma\ndescription: Does another thing.\nsteps:\n  - id: one");
    g("add", "-A");
    g("commit", "-q", "-m", "a bad skill, committed");
    expect("ok", "OK — 0 skill(s) checked");
  });
  await t.test("--since <ref> catches it", () => {
    expect("violation", "gamma/SKILL.md: Unexpected fields in frontmatter: steps", "--since", "main");
  });
  // a deleted skill folder is skipped
  await t.test("a deleted skill folder is skipped", () => {
    g("rm", "-rq", "gamma");
    g("commit", "-q", "-m", "gamma removed");
    expect("ok", "OK — 0 skill(s) checked", "--since", "main");
  });
  await t.test("--since with an unknown ref", () => {
    expect("caller-error", "", "--since", "no-such-ref");
  });
});

// 12. The description cap (AGENTS.md § Skill shape): at most 120
//     characters, counted as Unicode code points of the YAML-decoded value
//     with its ends trimmed — a folded block counts its folded spaces, a
//     literal block its newlines, a non-ASCII character once.
test("a 121-character description is refused, naming the skill and its length", () => {
  makeSkill("alpha", `name: alpha\ndescription: ${"a".repeat(120)}.`);
  expect("violation", "alpha/SKILL.md: description is 121 characters; at most 120", "alpha");
});
test("a description of exactly 120 characters passes", () => {
  makeSkill("alpha", `name: alpha\ndescription: ${"a".repeat(119)}.`);
  expect("ok", "OK — 1 skill(s) checked", "alpha");
});
test("a folded block is counted on its decoded value, not its first line", () => {
  makeSkill("alpha", `name: alpha\ndescription: >\n  ${"a".repeat(60)}\n  ${"b".repeat(59)}.`);
  expect("violation", "alpha/SKILL.md: description is 121 characters", "alpha");
  makeSkill("alpha", `name: alpha\ndescription: >\n  ${"a".repeat(60)}\n  ${"b".repeat(58)}.`);
  expect("ok", "OK — 1 skill(s) checked", "alpha");
});
test("a literal block counts its newlines", () => {
  makeSkill("alpha", `name: alpha\ndescription: |\n  ${"a".repeat(60)}\n  ${"b".repeat(59)}.`);
  expect("violation", "alpha/SKILL.md: description is 121 characters", "alpha");
});
test("a non-ASCII character counts once", () => {
  makeSkill("alpha", `name: alpha\ndescription: "${"é".repeat(118)}𝒜."`);
  expect("ok", "OK — 1 skill(s) checked", "alpha");
  makeSkill("alpha", `name: alpha\ndescription: "${"é".repeat(119)}𝒜."`);
  expect("violation", "alpha/SKILL.md: description is 121 characters", "alpha");
});
test("a CRLF file is held to the cap too", () => {
  mkdirSync(join(ROOT, "alpha"), { recursive: true });
  writeFileSync(
    join(ROOT, "alpha", "SKILL.md"),
    `---\r\nname: alpha\r\ndescription: ${"a".repeat(120)}.\r\n---\r\n# alpha\r\n`,
  );
  expect("violation", "alpha/SKILL.md: description is 121 characters", "alpha");
});
test("a metadata key named like the length record is still refused", () => {
  makeSkill("alpha", `${MINIMAL}\nmetadata:\n  "!desc": example`);
  expect("violation", "metadata.!desc is not a key a skill carries", "alpha");
});
test("an opening fence with trailing spaces is read as the validator reads it", () => {
  mkdirSync(join(ROOT, "alpha"), { recursive: true });
  writeFileSync(join(ROOT, "alpha", "SKILL.md"), `--- \nname: alpha\ndescription: ${"a".repeat(120)}.\n---\n# alpha\n`);
  expect("violation", "alpha/SKILL.md: description is 121 characters", "alpha");
});
test("an empty metadata key is refused", () => {
  makeSkill("alpha", `${MINIMAL}\nmetadata:\n  "": example`);
  expect("violation", "is not a key a skill carries", "alpha");
});
test("a description is one sentence, counted on its decoded value", () => {
  makeSkill("alpha", "name: alpha\ndescription: Checks files. Reports errors.");
  expect("violation", "alpha/SKILL.md: description is 2 sentences", "alpha");
  makeSkill("alpha", 'name: alpha\ndescription: "Checks files.\\x20Reports errors."');
  expect("violation", "alpha/SKILL.md: description is 2 sentences", "alpha");
  makeSkill("alpha", "name: alpha\ndescription: Checks files on request. # Example. Please keep.");
  expect("ok", "OK — 1 skill(s) checked", "alpha");
  makeSkill("alpha", "name: alpha\ndescription: Checks SKILL.md, a v1.2 file or claude.ai, on request!");
  expect("ok", "OK — 1 skill(s) checked", "alpha");
  // The rule is mechanical: a `.`, `!` or `?` followed by a space ends a
  // sentence, so an abbreviation mid-description is a second sentence too.
  makeSkill("alpha", "name: alpha\ndescription: Checks logs, reports, etc. Repairs errors.");
  expect("violation", "alpha/SKILL.md: description is 2 sentences", "alpha");
  makeSkill("alpha", "name: alpha\ndescription: Checks U.S. files for errors.");
  expect("violation", "alpha/SKILL.md: description is 2 sentences", "alpha");
});
test("a trailing byte-order mark is counted, as the published parser keeps it", () => {
  makeSkill("alpha", `name: alpha\ndescription: "${"a".repeat(119)}.\\uFEFF"`);
  expect("violation", "alpha/SKILL.md: description is 121 characters", "alpha");
});
test("the description is held to the cap on a machine with no Python", () => {
  makeSkill("alpha", `name: alpha\ndescription: ${"a".repeat(120)}.`);
  const fake = join(TMP, "nopython");
  mkdirSync(fake, { recursive: true });
  writeFileSync(join(fake, "python3"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const r = runCheck(["alpha"], { PATH: `${fake}:${process.env.PATH ?? ""}`, SKILLS_REF_BIN: "builtin" });
  assert.equal(r.rc, 1, r.out);
  assert.ok(r.out.includes("description is 121 characters"), r.out);
});
test("a hidden skill with a `--- ` opening fence keeps its hide key out of the validator", () => {
  rmSync(join(ROOT, "hidden"), { recursive: true, force: true });
  mkdirSync(join(ROOT, "hidden/agents"), { recursive: true });
  writeFileSync(join(ROOT, "hidden/SKILL.md"), `--- \n${HIDDEN}\n---\n# hidden\n`);
  writeFileSync(join(ROOT, "hidden/agents/openai.yaml"), OPENAI_YAML);
  expect("ok", "OK — 1 skill(s) checked", "hidden");
  rmSync(join(ROOT, "hidden"), { recursive: true, force: true });
});
test("a next-line character between two sentences is whitespace", () => {
  makeSkill("alpha", 'name: alpha\ndescription: "Checks files.\\NReports errors."');
  expect("violation", "alpha/SKILL.md: description is 2 sentences", "alpha");
});
test("a description or name is judged on its decoded value, an escaped blank being empty", () => {
  makeSkill("alpha", 'name: alpha\ndescription: "\\x20"');
  expect("violation", "alpha/SKILL.md: Field 'description' must be a non-empty string", "alpha");
  makeSkill("alpha", 'name: "\\x61lpha"\ndescription: Does one thing.');
  expect("ok", "OK — 1 skill(s) checked", "alpha");
});
test("an empty metadata value is refused, written either way", () => {
  makeSkill("alpha", `${MINIMAL}\nmetadata: ""`);
  expect("violation", "alpha/SKILL.md: metadata must be a map of string keys to string values, got str", "alpha");
  makeSkill("alpha", `${MINIMAL}\nmetadata:`);
  expect("violation", "alpha/SKILL.md: metadata must be a map", "alpha");
});

// (h) A plan for a page that will not load links Reaching a web page.
const ORDER = "../../../integrations/README.md#reaching-a-web-page"; // from .agents/skills/webby/
/** The lookup order beside the skills root, which turns rule (h) on. */
function writeOrderDoc(): void {
  ROOT = SKILLS; // the scan-mode rows above leave it in their git tree
  mkdirSync(join(TMP, "integrations"), { recursive: true });
  writeFileSync(join(TMP, "integrations/README.md"), "# Integrations\n\n## Reaching a web page\n");
}
/** webby/SKILL.md with `body`, and optionally webby/references/sources.md with `ref`. */
function webby(body: string, ref?: string): void {
  writeOrderDoc();
  rmSync(join(ROOT, "webby"), { recursive: true, force: true });
  makeSkill("webby", MINIMAL.replace("alpha", "webby"), `# webby\n\n${body}`);
  if (ref !== undefined) {
    mkdirSync(join(ROOT, "webby/references"), { recursive: true });
    writeFileSync(join(ROOT, "webby/references/sources.md"), ref);
  }
}
test("(h) a paragraph that asks the user when a site blocks the lookup, with no link to the order, is a violation", PARSED, () => {
  webby("Open the tracking page. Ask the user for the scan if the site blocks the lookup.");
  expect(
    "violation",
    "webby/SKILL.md: line 7 says what to do when a web page will not load without linking Reaching a web page",
    "webby",
  );
});
test("(h) the same paragraph linking the order passes", PARSED, () => {
  webby(
    `Open the tracking page by [Reaching a web page](${ORDER});\nask the user only if the site blocks the lookup at every step.`,
  );
  expect("ok", "OK — 1 skill(s) checked", "webby");
});
test("(h) a link with the right words but the wrong file does not count", PARSED, () => {
  webby("If the site blocks the lookup, ask the user. [Reaching a web page](./unrelated.md)");
  expect("violation", "webby/SKILL.md: line 7 says what to do", "webby");
});
test("(h) a phrase wrapped across lines is still found", PARSED, () => {
  webby("Open the tracking page. Ask the user for the scan if the site blocks the\nlookup.");
  expect("violation", "webby/SKILL.md: line 7 says what to do", "webby");
});
test("(h) a link in one list item does not cover the next item", PARSED, () => {
  webby(`- Read the page by [Reaching a web page](${ORDER}).\n- If the page fails to load, ask the user.`);
  expect("violation", "webby/SKILL.md: line 8 says what to do", "webby");
});
test("(h) a link in another paragraph does not cover it, and a reference file is read too", PARSED, () => {
  webby(
    "Nothing here.",
    "See [Reaching a web page](../../../../integrations/README.md#reaching-a-web-page).\n\nA source that fails to load is journaled as skipped.\n",
  );
  expect("violation", "webby/references/sources.md: line 3 says what to do", "webby");
});
test("(h) a feed note that falls back to search on an SPA shell is a violation", PARSED, () => {
  webby("Some feeds 403 or return SPA shells — fall back to search for those.");
  expect("violation", "webby/SKILL.md: line 7 says what to do", "webby");
});
test("(h) a past failure reported needs the link too, since wording cannot tell a report from a plan", PARSED, () => {
  webby("When the USPS page showed a bot wall yesterday, Edge rendered the scans.");
  expect("violation", "webby/SKILL.md: line 7 says what to do", "webby");
  webby(`When the USPS page showed a bot wall yesterday, Edge rendered the scans ([order](${ORDER})).`);
  expect("ok", "OK — 1 skill(s) checked", "webby");
});
test("(h) a question and its answer are one paragraph", PARSED, () => {
  webby("Page won't load? Ask the user for the scan.");
  expect("violation", "webby/SKILL.md: line 7 says what to do", "webby");
});
test("(h) a link inside a code span renders no link and does not count", PARSED, () => {
  webby(`If the site blocks the lookup, ask the user. \`[Reaching a web page](${ORDER})\``);
  expect("violation", "webby/SKILL.md: line 7 says what to do", "webby");
});
test("(h) a link with a title counts", PARSED, () => {
  webby(`If the site blocks the lookup, follow [the order](${ORDER} "Lookup order").`);
  expect("ok", "OK — 1 skill(s) checked", "webby");
});
test("(h) an example inside a fence is skipped, a four-tilde fence holding backticks included", PARSED, () => {
  webby(
    "Nothing here.",
    "```text\nIf the site blocks the lookup, ask the user.\n```\n\n~~~~md\n```\nIf the site blocks the lookup, ask the user.\n~~~~\n",
  );
  expect("ok", "OK — 1 skill(s) checked", "webby");
});
test("(h) a link inside a double-backtick code span renders no link", PARSED, () => {
  webby(`If the site blocks the lookup, ask the user. \`\`sample \`\`\` and [order](${ORDER})\`\``);
  expect("violation", "webby/SKILL.md: line 7 says what to do", "webby");
});
test("(h) a link whose title holds escaped quotes counts", PARSED, () => {
  webby(`If the site blocks the lookup, follow [the order](${ORDER} "Lookup \\"order\\"").`);
  expect("ok", "OK — 1 skill(s) checked", "webby");
});
test("(h) a fence indented under a list item is code", PARSED, () => {
  webby("10. Example:\n\n    ~~~text\n    If the site blocks the lookup, ask the user.\n    ~~~");
  expect("ok", "OK — 1 skill(s) checked", "webby");
});
test("(h) failure wording inside a code span still counts", PARSED, () => {
  webby("If the page shows a `bot wall`, ask the user.");
  expect("violation", "webby/SKILL.md: line 7 says what to do", "webby");
});
test("(h) an unmatched angle bracket renders no link", PARSED, () => {
  webby("If the site blocks the lookup, ask the user. [order](<../../../integrations/README.md#reaching-a-web-page)");
  expect("violation", "webby/SKILL.md: line 7 says what to do", "webby");
});
test("(h) frontmatter is metadata, not prose", PARSED, () => {
  writeOrderDoc();
  rmSync(join(ROOT, "webby"), { recursive: true, force: true });
  makeSkill("webby", "name: webby\ndescription: Troubleshoots a page that fails to load.", "# webby\n\nClean body.");
  expect("ok", "OK — 1 skill(s) checked", "webby");
});
test("(h) a reference-style link to the order counts", PARSED, () => {
  webby(`If the site blocks the lookup, follow [the order][o].\n\n[o]: ${ORDER}`);
  expect("ok", "OK — 1 skill(s) checked", "webby");
});
test("(h) frontmatter with CRLF or trailing spaces on its fences is still metadata", PARSED, () => {
  writeOrderDoc();
  rmSync(join(ROOT, "webby"), { recursive: true, force: true });
  mkdirSync(join(ROOT, "webby"), { recursive: true });
  writeFileSync(
    join(ROOT, "webby/SKILL.md"),
    "---  \r\nname: webby\r\ndescription: Troubleshoots a page that fails to load.\r\n--- \r\n# webby\r\n\r\nClean body.\r\n",
  );
  expect("ok", "OK — 1 skill(s) checked", "webby");
});
test("(h) Markdown between two horizontal rules in a reference file is read", PARSED, () => {
  webby("Nothing here.", "---\n\nIf the site blocks the lookup, ask the user.\n\n---\n");
  expect("violation", "webby/references/sources.md: line 3 says what to do", "webby");
});
test("(h) a reference file is read whole, a key-like line between rules included", PARSED, () => {
  webby("Nothing here.", '---\n\n"Bot wall": next step: ask the user.\n\n---\n');
  expect("violation", "webby/references/sources.md: line 3 says what to do", "webby");
});
test("(h) a reference file's own YAML frontmatter is metadata", PARSED, () => {
  webby("Nothing here.", '---\ntitle: "Checkout bot wall"\ndate: 2026-12-09\n---\n\n# Transcript\n');
  expect("ok", "OK — 1 skill(s) checked", "webby");
});
test("(h) the first definition of a reference label wins, as in CommonMark", PARSED, () => {
  webby(`If the site blocks the lookup, follow [the order][o].\n\n[o]: unrelated.md\n[o]: ${ORDER}`);
  expect("violation", "webby/SKILL.md: line 7 says what to do", "webby");
});
test("(h) text split by emphasis is read as rendered", PARSED, () => {
  webby("See **bot**wall for the hostname.");
  expect("ok", "OK — 1 skill(s) checked", "webby");
  webby("If you see a JS-**heavy** page, ask the user.");
  expect("violation", "webby/SKILL.md: line 7 says what to do", "webby");
});
test("(h) a SKILL.md frontmatter with a quoted key is metadata", PARSED, () => {
  writeOrderDoc();
  rmSync(join(ROOT, "webby"), { recursive: true, force: true });
  makeSkill("webby", 'name: webby\n"description": Troubleshoots a page that fails to load.', "# webby\n\nClean body.");
  expect("ok", "OK — 1 skill(s) checked", "webby");
});
test("(h) a repo without the lookup order skips the rule and never loads the parser", () => {
  webby("If the site blocks the lookup, ask the user.");
  rmSync(join(TMP, "integrations"), { recursive: true, force: true });
  const r = runCheck(["webby"], { CHECK_SKILLS_MD_PARSER: join(TMP, "no-such-parser/index.js") });
  assert.equal(r.rc, 0, r.out);
  assert.ok(r.out.includes("OK — 1 skill(s) checked"), r.out);
});
test("(h) a missing Markdown parser is a caller error that names the install", () => {
  webby("Clean body.");
  const r = runCheck(["webby"], { CHECK_SKILLS_MD_PARSER: join(TMP, "no-such-parser/index.js") });
  assert.equal(r.rc, 2, r.out);
  assert.ok(r.out.includes("cannot load mdast-util-from-markdown"), r.out);
  assert.ok(r.out.includes("npm i -g mdast-util-from-markdown"), r.out);
});
test("(h) in the template layout, a link written for an install resolves to the repo's own order", PARSED, () => {
  const repo = join(TMP, "template-order");
  const skills = join(repo, "templates/agents/skills");
  mkdirSync(join(skills, "webby"), { recursive: true });
  mkdirSync(join(repo, "integrations"), { recursive: true });
  writeFileSync(join(repo, "integrations/README.md"), "# Integrations\n\n## Reaching a web page\n");
  const write = (link: string): void =>
    writeFileSync(
      join(skills, "webby/SKILL.md"),
      `---\n${MINIMAL.replace("alpha", "webby")}\n---\nIf the site blocks the lookup, follow [the order](${link}).\n`,
    );
  write(ORDER);
  const ok = runCheck(["--all"], { SKILLS_ROOT: skills });
  assert.equal(ok.rc, 0, ok.out);
  write("../../../../integrations/README.md#reaching-a-web-page"); // true here, broken once installed
  const bad = runCheck(["--all"], { SKILLS_ROOT: skills });
  assert.equal(bad.rc, 1, bad.out);
});
test("(h) with no Markdown parser on the machine, a file holding the wording is named and nothing fails", () => {
  webby("If the site blocks the lookup, ask the user.");
  // Its own node, with no global packages beside it, and a PATH with no npm.
  const bin = join(TMP, "bare/bin");
  mkdirSync(bin, { recursive: true });
  const node = join(bin, "node");
  if (!existsSync(node)) copyFileSync(process.execPath, node);
  const r = spawnSync(node, ["--experimental-strip-types", CHECK, "webby"], {
    cwd: ROOT,
    env: { HOME: join(TMP, "home"), PATH: "/nonexistent", SKILLS_ROOT: ROOT, SKILLS_REF_BIN: "builtin" },
    encoding: "utf8",
    timeout: CHILD_LIMIT_MS,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /webby\/SKILL\.md unchecked for the web-page order: mdast-util-from-markdown is not installed/);
});
test("(i) a parser module without fromMarkdown is the same caller error", () => {
  webby("If the site blocks the lookup, ask the user.");
  const wrong = join(TMP, "wrong-parser.mjs");
  writeFileSync(wrong, "export default 1;\n");
  const r = runCheck(["webby"], { CHECK_SKILLS_MD_PARSER: wrong });
  assert.equal(r.rc, 2, r.out);
  assert.ok(r.out.includes(`cannot load mdast-util-from-markdown from ${wrong} (no fromMarkdown export)`), r.out);
});
test("(j) a bot wall named in state/ is not read", PARSED, () => {
  webby("Nothing here.");
  mkdirSync(join(ROOT, "webby/state"), { recursive: true });
  writeFileSync(join(ROOT, "webby/state/_doc.md"), "doc\n");
  writeFileSync(join(ROOT, "webby/state/log.md"), "If the site blocks the lookup, ask the user.\n");
  expect("ok", "OK — 1 skill(s) checked", "webby");
  rmSync(join(ROOT, "webby"), { recursive: true, force: true });
});

#!/usr/bin/env -S node --experimental-strip-types
// qa-targets.test.ts — the web-target enumerator, against hermetic temp repos.
//
// Each case builds a repo with real package.json files and lets the REAL
// detect-app.ts classify them — a stubbed detector would test this suite's idea
// of what web means rather than the one /qa actually uses. Only the crash cases
// swap in a stub, because a detector that fails on demand is the one thing the
// real one will not do. The script is spawned, never imported.
//
// The baseline case replays fixtures/qa-targets-baseline/ — a real web app's
// package.json (astro) beside two non-web apps (apps/notes/dashboard, unknown;
// apps/tools/renderer, render) and a shared component only the web app
// imports — through the argument shape validate.ts uses (`--repo <dir> [--base
// <sha>]`), and holds the output to what the bash original printed for the same
// tree, with the temp repo's path written as @REPO@.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/tests/qa-targets.test.ts
//
// peers:
//   .agents/skills/qa/scripts/qa-targets.ts
//   .agents/skills/qa/scripts/detect-app.ts

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS } from "../../../../packages/test-limits/test-limits.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGETS = join(HERE, "..", "qa-targets.ts");
const BASELINE = join(HERE, "fixtures", "qa-targets-baseline");

const TMP = mkdtempSync(join(tmpdir(), "qa-targets-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

interface Run {
  rc: number | null;
  out: string;
  err: string;
}
function run(args: string[], opts: { env?: Record<string, string>; input?: string; timeout?: number } = {}): Run {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", TARGETS, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...opts.env },
    input: opts.input,
    timeout: opts.timeout ?? CHILD_LIMIT_MS,
  });
  return { rc: r.status, out: r.stdout.replace(/\n+$/, ""), err: r.stderr };
}
const lines = (out: string): string[] => out.split("\n").filter(Boolean);

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
}
function newRepo(name: string): string {
  const dir = join(TMP, name);
  mkdirSync(dir);
  git(dir, "init", "-q", ".");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  return dir;
}
function put(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

// A directory detect-app.ts calls `astro` — a package.json naming astro is the
// whole signal, no config file needed.
function makeAstro(dir: string): void {
  put(join(dir, "package.json"), `{"name":"${basename(dir)}","private":true,"dependencies":{"astro":"^4.0.0"}}\n`);
  put(join(dir, "src/pages/index.astro"), "<h1>hi</h1>\n");
}
// A CLI: a `bin` and no web toolchain, which detect-app.ts exits 3 on.
function makeCli(dir: string): void {
  put(join(dir, "package.json"), `{"name":"${basename(dir)}","private":true,"bin":{"x":"./src/x.js"}}\n`);
  put(join(dir, "src/x.js"), "console.log(1)\n");
}
/** A runtime-written stub detector: a tiny sh script, executed directly. */
function stub(name: string, body: string): string {
  const path = join(TMP, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

// ── The baseline: the bash original's output for a real web app ──────
// The fixture's manifests are committed as `package.fixture.json`: a real
// `package.json` would make this repo's own qa-targets walk read the fixture as
// a web app, and every close touching it would owe a /qa of a folder with no
// server. The copy gets its real names back before the repo is made.
function restoreManifests(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) restoreManifests(path);
    else if (entry.name === "package.fixture.json") renameSync(path, join(dir, "package.json"));
  }
}

test("matches the bash original on the baseline fixture, --repo --base (validate.ts's shape)", () => {
  const repo = join(TMP, "baseline");
  cpSync(join(BASELINE, "tree"), repo, { recursive: true });
  restoreManifests(repo);
  git(repo, "init", "-q", ".");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  const base = git(repo, "rev-parse", "HEAD");
  // The shared component and the render target's README are committed; the
  // note in the unclassifiable app stays untracked.
  cpSync(join(BASELINE, "change"), repo, { recursive: true });
  git(repo, "add", "packages", "apps/tools");
  git(repo, "commit", "-qm", "change");
  const expect = (file: string): string => readFileSync(join(BASELINE, file), "utf8").replaceAll("@REPO@", repo);

  const withBase = spawnSync(
    process.execPath,
    ["--experimental-strip-types", TARGETS, "--repo", repo, "--base", base],
    {
      encoding: "utf8",
    },
  );
  assert.equal(withBase.stdout, expect("expected.stdout"));
  assert.equal(`${withBase.status}\n`, expect("expected.status"));

  const noBase = spawnSync(process.execPath, ["--experimental-strip-types", TARGETS, "--repo", repo], {
    encoding: "utf8",
  });
  assert.equal(noBase.stdout, expect("expected-no-base.stdout"));
  assert.equal(`${noBase.status}\n`, expect("expected-no-base.status"));
});

// ── 0 targets ─────────────────────────────────────────────────────────

const R0 = newRepo("zero");
put(join(R0, "apps/tools/toolchain/checks/thing.sh"), "#!/usr/bin/env bash\necho hi\n");
git(R0, "add", "apps");
git(R0, "commit", "-qm", "init");
{
  const r = run(["--repo", R0, "apps/tools/toolchain/checks/thing.sh"]);
  test("a toolchain-only change exits 0", () => assert.equal(r.rc, 0, r.err));
  test("a toolchain-only change has no targets", () => assert.equal(r.out, ""));
}
{
  const r = run(["--repo", R0]);
  test("a clean tree exits 0", () => assert.equal(r.rc, 0, r.err));
  test("a clean tree has no targets", () => assert.equal(r.out, ""));
}
{
  makeCli(join(R0, "apps/media/cli-thing"));
  const r = run(["--repo", R0, "apps/media/cli-thing/src/x.js"]);
  test("a CLI change exits 0", () => assert.equal(r.rc, 0, r.err));
  test("a CLI is not a target", () => assert.equal(r.out, ""));
}

// ── 1 target, and the nesting that used to break the walk ─────────────

const R1 = newRepo("one");
makeAstro(join(R1, "apps/web/portal"));
git(R1, "add", "apps");
git(R1, "commit", "-qm", "init");
{
  const r = run(["--repo", R1, "apps/web/portal/src/pages/index.astro"]);
  test("a nested apps/<domain>/<app> resolves to the APP", () => assert.equal(r.out, `${R1}/apps/web/portal`));
  test("and not to the domain directory", () => assert.ok(!lines(r.out).includes(`${R1}/apps/web`)));
}
{
  // Two files in one app are one target, not two.
  put(join(R1, "apps/web/portal/src/util.ts"), "export const x = 1\n");
  const r = run(["--repo", R1, "apps/web/portal/src/pages/index.astro", "apps/web/portal/src/util.ts"]);
  test("two files in one app are one target", () => assert.equal(lines(r.out).length, 1));
}
{
  // The worktree root itself can be the app — a standalone site repo has no
  // apps/ layer at all.
  const RR = newRepo("root-app");
  makeAstro(RR);
  git(RR, "add", "package.json", "src");
  git(RR, "commit", "-qm", "init");
  const r = run(["--repo", RR, "src/pages/index.astro"]);
  test("a web worktree root is itself a target", () => assert.equal(r.out, RR));
}

// ── An app's own instruction docs render nothing ──────────────────────
{
  // AGENTS.md, CLAUDE.md, DESIGN.md and README.md beside an app's package.json
  // are read by agents and people, never served as a page: a change to one alone
  // puts no pixels in front of anyone (one change's new AGENTS.md and
  // DESIGN.md sections once demanded four full /qa passes). A page that happens to be markdown, inside src/, still counts.
  const RD = newRepo("docs");
  makeAstro(RD);
  for (const doc of ["AGENTS.md", "CLAUDE.md", "DESIGN.md", "README.md"]) put(join(RD, doc), "# doc\n");
  put(join(RD, "src/pages/about.md"), "# About\n");
  git(RD, "add", "-A");
  git(RD, "commit", "-qm", "init");
  const docs = run(["--repo", RD, "AGENTS.md", "CLAUDE.md", "DESIGN.md", "README.md"]);
  test("root instruction docs alone exit 0", () => assert.equal(docs.rc, 0, docs.err));
  test("root instruction docs alone are not a target", () => assert.equal(docs.out, ""));
  const page = run(["--repo", RD, "README.md", "src/pages/about.md"]);
  test("a markdown page under src/ is still a target", () => assert.equal(page.out, RD));
}

// ── An app's decision records render nothing ──────────────────────────
{
  // A Markdown record in the `decisions/` folder beside an app's package.json is
  // read by agents and people, like its AGENTS.md, so a change that only adds a
  // line to one needs no /qa pass. A record a page imports, a page under src/ that happens
  // to sit in a folder called decisions, and anything there that is not
  // Markdown all still count.
  const RN = newRepo("decision-records");
  makeAstro(RN);
  put(join(RN, "decisions/0007-pushes.md"), "# seven\n");
  put(join(RN, "decisions/0008-shown.md"), "# eight\n");
  put(join(RN, "decisions/data.json"), "{}\n");
  put(join(RN, "src/pages/decisions/index.md"), "# Decisions\n");
  put(join(RN, "src/pages/why.astro"), 'import { Content } from "../../decisions/0008-shown.md";\n<Content />\n');
  git(RN, "add", "-A");
  git(RN, "commit", "-qm", "init");
  const record = run(["--repo", RN, "decisions/0007-pushes.md"]);
  test("a decision record alone exits 0", () => assert.equal(record.rc, 0, record.err));
  test("a decision record alone is not a target", () => assert.equal(record.out, ""));
  for (const [what, file] of [
    ["a decision record a page imports", "decisions/0008-shown.md"],
    ["a file in decisions/ that is not Markdown", "decisions/data.json"],
    ["a page under src/pages/decisions/", "src/pages/decisions/index.md"],
  ] as const) {
    const r = run(["--repo", RN, file]);
    test(`${what} is still a target`, () => assert.equal(r.out, RN));
  }
  // A page can load the whole folder without importing any one record: a glob
  // import, a content collection over the folder, or a directory read.
  put(join(RN, "src/lib/pushes.test.ts"), 'import { readdirSync } from "node:fs";\nreaddirSync("decisions");\n');
  put(join(RN, "src/lib/note.ts"), "// globbed nowhere: see decisions/0007-pushes.md\n");
  git(RN, "add", "-A");
  const named = run(["--repo", RN, "decisions/0007-pushes.md"]);
  test("a comment naming a record, or a test reading the folder, does not make it a target", () =>
    assert.equal(named.out, ""));
  for (const [what, file, body] of [
    [
      "a collection over another folder",
      "src/content.config.ts",
      'glob({ pattern: "**/*.md", base: "./src/blog" });\n',
    ],
    ["a glob of the page's own folder", "src/pages/near.astro", "import.meta.glob('./**/*.md');\n"],
    ["an Accept header", "src/lib/get.ts", 'fetch(url, { headers: { accept: "*/*" } });\n'],
    ["a loader commented out", "src/pages/off.astro", "// import.meta.glob('../../decisions/*.md')\n"],
    ["a wildcard for another record", "src/pages/other.astro", "import.meta.glob('../../*/0008-*.md');\n"],
  ] as const) {
    put(join(RN, file), body);
    const r = run(["--repo", RN, "decisions/0007-pushes.md"]);
    test(`${what} does not make a decision record a target`, () => assert.equal(r.out, ""));
    rmSync(join(RN, file));
  }
  for (const [what, file, body] of [
    ["a glob import", "src/pages/all.astro", "import.meta.glob(\n  '../../decisions/*.md',\n  { eager: true },\n);\n"],
    ["a content collection", "src/content.config.ts", 'glob({ pattern: "**/*.md", base: "./decisions" });\n'],
    ["a directory read", "src/lib/records.ts", 'readdirSync(join(root, "decisions"));\n'],
    ["a directory named in a constant", "src/lib/named.ts", 'const DIR = "./decisions";\nreaddirSync(DIR);\n'],
    [
      "a directory in a typed constant",
      "src/lib/typed.ts",
      "const DIR: string = 'decisions';\nreaddirSync(join(process.cwd(), DIR));\n",
    ],
    // The three below load no 0007. Code that names the folder keeps the app for
    // every record in it: an extra pass, where a missed one ships unreviewed.
    ["a link to a page of that name", "src/pages/go.astro", "globalThis.location.assign('/decisions/');\n"],
    [
      "a read of another record in the folder",
      "src/lib/b.ts",
      "readFileSync(join(process.cwd(), 'decisions', '0008-shown.md'));\n",
    ],
    [
      "a collection over part of the folder",
      "src/content.config.ts",
      "glob({ pattern: '0008-*.md', base: './decisions' });\n",
    ],
    ["a wildcard directory", "src/pages/wild.astro", "import.meta.glob('../../*/0007-pushes.md', { eager: true });\n"],
    ["a glob from the app's root", "src/pages/root.astro", "import.meta.glob('/decisions/*.md', { eager: true });\n"],
    ["a wildcard folder from the app's root", "src/pages/any.astro", "import.meta.glob('/*/0007-*.md');\n"],
    ["a folder joined with +", "src/lib/plus.ts", "readdirSync(process.cwd() + '/decisions');\n"],
    [
      "a path with a spaced expression in it",
      "src/lib/spaced.ts",
      "readFileSync(new URL(`../../decisions/${slug ?? '0007-pushes'}.md`, import.meta.url));\n",
    ],
    [
      "a wildcard beside another folder's collection",
      "src/lib/two.ts",
      "glob({ pattern: '**/*.md', base: './src/blog' });\nglobSync('*/*.md', { cwd: process.cwd() });\n",
    ],
    ["a wildcard read from the app's root", "src/lib/dot.ts", "globSync('./*/*.md');\n"],
    [
      "a read inside a template's expression",
      "src/pages/inside.astro",
      'const html = `<article>${readFileSync("decisions/0007-pushes.md", "utf8")}</article>`;\n',
    ],
    ["an import whose path is built", "src/lib/dyn.ts", "await import(`../../decisions/${name}.md`);\n"],
    [
      "an aliased import joined with +",
      "src/pages/alias.astro",
      "const { Content } = await import('@site/decisions/' + slug + '.md');\n",
    ],
    ["a relative import joined with +", "src/lib/joined.ts", "await import('../../decisions/' + slug + '.md');\n"],
    ["an import joined with concat", "src/lib/cat.ts", "await import('../../decisions/'.concat(slug, '.md'));\n"],
    ["an aliased import", "src/pages/fixed.astro", "import { Content } from '@site/decisions/0007-pushes.md';\n"],
    [
      "an import with its path on a line of its own",
      "src/lib/broken.ts",
      "await import(\n  '../../decisions/0007-pushes.md'\n);\n",
    ],
    [
      "a path built from a name",
      "src/lib/one.ts",
      "readFileSync(new URL(`../../decisions/${name}.md`, import.meta.url));\n",
    ],
  ] as const) {
    put(join(RN, file), body);
    const r = run(["--repo", RN, "decisions/0007-pushes.md"]);
    test(`a decision record in a folder reached by ${what} is still a target`, () => assert.equal(r.out, RN));
    rmSync(join(RN, file));
  }
}

// ── A test file renders nothing ────────────────────────────────────────
{
  // A `*.test.*` or `*.spec.*` file is run by a test runner and never bundled
  // into a page, so a change to one alone puts no pixels in front of anyone.
  // Without the rule each app is named for a full /qa pass over unchanged pages.
  const RT = newRepo("tests-only");
  makeAstro(RT);
  put(join(RT, "src/lib/date.test.ts"), "// a test\n");
  put(join(RT, "scripts/__tests__/audit.test.ts"), "// a test\n");
  put(join(RT, "e2e/home.spec.tsx"), "// a test\n");
  put(join(RT, "src/pages/about.astro"), "<h1>About</h1>\n");
  git(RT, "add", "-A");
  git(RT, "commit", "-qm", "init");
  const tests = run(["--repo", RT, "src/lib/date.test.ts", "scripts/__tests__/audit.test.ts", "e2e/home.spec.tsx"]);
  test("test files alone exit 0", () => assert.equal(tests.rc, 0, tests.err));
  test("test files alone are not a target", () => assert.equal(tests.out, ""));
  const page = run(["--repo", RT, "src/lib/date.test.ts", "src/pages/about.astro"]);
  test("a page changed beside a test is still a target", () => assert.equal(page.out, RT));
  // A page renamed to a test file is the page gone: git's rename detection
  // would report only the test file, so the listing turns it off.
  git(RT, "mv", "src/pages/about.astro", "src/lib/about.test.ts");
  const renamedHead = run(["--repo", RT]);
  test("a page staged as renamed to a test file is still a target", () => assert.equal(renamedHead.out, RT));
  git(RT, "commit", "-qm", "rename");
  const renamedBase = run(["--repo", RT, "--base", "HEAD~1"]);
  test("…and so is the same rename committed, read with --base", () => assert.equal(renamedBase.out, RT));
}

// ── A test-named module a page imports ships with it ───────────────────
{
  const RI = newRepo("test-named-modules");
  const APP = join(RI, "apps/site");
  makeAstro(APP);
  put(join(APP, "decisions/0001-shown.md"), "# one\n");
  put(join(APP, "src/pages/index.astro"), 'import { label } from "../lib/label.test.ts";\n<h1>{label}</h1>\n');
  put(join(APP, "src/lib/label.test.ts"), 'export { label } from "./words.spec.ts";\n');
  put(join(APP, "src/lib/words.spec.ts"), 'export const label = readFileSync("decisions/0001-shown.md");\n');
  // Only test files import these two, each other included.
  put(join(APP, "src/lib/helper.test.ts"), 'import "./user.test.ts";\n');
  put(join(APP, "src/lib/user.test.ts"), 'import "./helper.test.ts";\n');
  makeCli(join(RI, "packages/shared"));
  put(join(RI, "packages/shared/src/tested.ts"), "export const a = 1;\n");
  put(join(APP, "src/lib/tested.test.ts"), 'import "../../../../packages/shared/src/tested.ts";\n');
  git(RI, "add", "-A");
  git(RI, "commit", "-qm", "init");
  for (const [what, file, want] of [
    ["a test-named module a page imports", "apps/site/src/lib/label.test.ts", APP],
    ["one a page reaches through another", "apps/site/src/lib/words.spec.ts", APP],
    ["a decision record such a module reads", "apps/site/decisions/0001-shown.md", APP],
    ["a test only tests import", "apps/site/src/lib/helper.test.ts", ""],
    ["a shared module only a test imports", "packages/shared/src/tested.ts", ""],
  ] as const) {
    const r = run(["--repo", RI, file]);
    test(`${what} ${want ? "is a target" : "is not a target"}`, () =>
      assert.deepEqual([r.rc, r.out], [0, want], r.err));
  }
}

// ── A test-named file the framework serves is a page ───────────────────
{
  // Astro serves every .ts and .js under src/pages, and Next every script under
  // pages/, whatever the name; only a name starting with _ keeps Astro off it.
  // Other bundlers route nothing by folder, so a test beside a page stays a test.
  const RS = newRepo("test-named-pages");
  makeAstro(RS);
  put(join(RS, "decisions/0001-shown.md"), "# one\n");
  put(join(RS, "src/pages/demo.test.ts"), 'export const GET = () => new Response("<h1>Demo</h1>");\n');
  put(join(RS, "src/pages/_draft.test.ts"), "// a test\n");
  put(join(RS, "src/pages/_parts/card.test.ts"), "// a test\n");
  put(join(RS, "src/pages/card.test.tsx"), "// a test: Astro serves no .tsx\n");
  for (const [app, dep] of [
    ["next", "next"],
    ["vite", "vite"],
  ] as const) {
    put(join(RS, `apps/${app}/package.json`), `{"name":"${app}","private":true,"dependencies":{"${dep}":"^7.0.0"}}\n`);
    put(join(RS, `apps/${app}/index.html`), "<h1>hi</h1>\n");
    put(join(RS, `apps/${app}/pages/demo.test.tsx`), "export default () => <h1>Demo</h1>;\n");
    put(join(RS, `apps/${app}/src/pages/home.spec.tsx`), "export default () => <h1>Home</h1>;\n");
    put(join(RS, `apps/${app}/src/lib/date.test.ts`), "// a test\n");
  }
  git(RS, "add", "-A");
  git(RS, "commit", "-qm", "init");
  for (const [file, want] of [
    ["src/pages/demo.test.ts", RS],
    ["apps/next/pages/demo.test.tsx", join(RS, "apps/next")],
    ["apps/next/src/pages/home.spec.tsx", join(RS, "apps/next")],
    ["src/pages/_draft.test.ts", ""],
    ["src/pages/_parts/card.test.ts", ""],
    ["src/pages/card.test.tsx", ""],
    ["apps/next/src/lib/date.test.ts", ""],
    ["apps/vite/src/pages/home.spec.tsx", ""],
    ["apps/vite/pages/demo.test.tsx", ""],
  ] as const) {
    const r = run(["--repo", RS, file]);
    test(`${file} alone ${want ? "is a target: the framework serves it" : "is not a target"}`, () =>
      assert.deepEqual([r.rc, r.out], [0, want], r.err));
  }
  // The record is shown by a page whose name is a test's.
  put(
    join(RS, "src/pages/demo.test.ts"),
    'export const GET = () => new Response(readFileSync("decisions/0001-shown.md"));\n',
  );
  const record = run(["--repo", RS, "decisions/0001-shown.md"]);
  test("a decision record a test-named page reads is a target", () => assert.equal(record.out, RS, record.err));
}

// ── An app doc a page imports is rendered content ─────────────────────
{
  // An Astro page that renders the app's README.md (`import { Content } from
  // "../../README.md"`) shows its words to visitors, so a change to it is a
  // change on screen (Contextium v9.2.0 review). Only a doc with no importer is
  // left out; one imported by another app sends that app.
  const RC = newRepo("doc-consumed");
  makeAstro(RC);
  put(join(RC, "README.md"), "# readme\n");
  put(join(RC, "DESIGN.md"), "# design\n");
  put(join(RC, "src/pages/about.astro"), 'import { Content } from "../../README.md";\n<Content />\n');
  makeAstro(join(RC, "apps/b"));
  makeAstro(join(RC, "apps/a"));
  put(join(RC, "apps/a/AGENTS.md"), "# a\n");
  put(join(RC, "apps/b/src/pages/guide.astro"), 'import { Content } from "../../../a/AGENTS.md";\n<Content />\n');
  // Vite's resource query: the page imports the README's text as a string.
  makeAstro(join(RC, "apps/c"));
  put(join(RC, "apps/c/README.md"), "# c\n");
  put(join(RC, "apps/c/src/pages/raw.astro"), 'import readme from "../../README.md?raw";\n<pre>{readme}</pre>\n');
  // The same, written from the app root (`./README.md?raw`): qa-targets's own
  // lookup drops the query, so the doc finds its importer whatever the map holds.
  makeAstro(join(RC, "apps/d"));
  put(join(RC, "apps/d/README.md"), "# d\n");
  put(join(RC, "apps/d/page.astro"), 'import readme from "./README.md?raw";\n<pre>{readme}</pre>\n');
  git(RC, "add", "-A");
  git(RC, "commit", "-qm", "init");
  const own = run(["--repo", RC, "README.md"]);
  test("a root README a page imports exits 0", () => assert.equal(own.rc, 0, own.err));
  test("a root README a page imports makes its app a target", () => assert.equal(own.out, RC));
  const other = run(["--repo", RC, "apps/a/AGENTS.md"]);
  test("an app doc another app's page imports makes the importing app the target", () =>
    assert.equal(other.out, join(RC, "apps/b")));
  const raw = run(["--repo", RC, "apps/c/README.md"]);
  test("a README imported with a ?raw query makes its app a target", () => assert.equal(raw.out, join(RC, "apps/c")));
  const rawRoot = run(["--repo", RC, "apps/d/README.md"]);
  test("a README imported as ./README.md?raw makes the importing app a target", () =>
    assert.equal(rawRoot.out, join(RC, "apps/d")));
  const unread = run(["--repo", RC, "DESIGN.md"]);
  test("a sibling doc no page imports is still not a target", () => assert.equal(unread.out, ""));
}

// ── A document a page imports, wherever it lives ──────────────────────
{
  // A changed file reaching no web app of its own entered the import walk only
  // when it was code, so packages/docs/README.md, which an Astro page renders,
  // sent no app to /qa (Contextium v9.2.0 review). Every such file is walked to
  // its importers, documents included; one nothing imports still sends none.
  const RX = newRepo("doc-shared");
  makeAstro(join(RX, "apps/site"));
  put(join(RX, "packages/docs/README.md"), "# shared docs\n");
  put(join(RX, "packages/docs/guide.mdx"), "# guide\n");
  put(join(RX, "packages/docs/notes.txt"), "notes\n");
  put(join(RX, "packages/docs/unused.md"), "# unused\n");
  put(
    join(RX, "apps/site/src/pages/docs.astro"),
    'import { Content } from "../../../../packages/docs/README.md";\nimport Guide from "../../../../packages/docs/guide.mdx";\nimport notes from "../../../../packages/docs/notes.txt?raw";\n<Content />\n',
  );
  git(RX, "add", "-A");
  git(RX, "commit", "-qm", "init");
  for (const doc of ["README.md", "guide.mdx", "notes.txt"]) {
    const r = run(["--repo", RX, `packages/docs/${doc}`]);
    test(`packages/docs/${doc}, which a page imports, makes that app a target`, () =>
      assert.equal(r.out, join(RX, "apps/site"), r.err));
  }
  const none = run(["--repo", RX, "packages/docs/unused.md"]);
  test("a shared document no page imports sends no app", () => assert.equal(none.out, ""));
}

// ── 2 targets ─────────────────────────────────────────────────────────

const R2 = newRepo("two");
makeAstro(join(R2, "apps/web/portal"));
makeAstro(join(R2, "apps/billing/dashboard"));
makeCli(join(R2, "apps/media/cli-thing"));
git(R2, "add", "apps");
git(R2, "commit", "-qm", "init");
{
  const r = run([
    "--repo",
    R2,
    "apps/web/portal/src/pages/index.astro",
    "apps/billing/dashboard/src/pages/index.astro",
    "apps/media/cli-thing/src/x.js",
  ]);
  test("two web apps are two targets", () => assert.equal(lines(r.out).length, 2));
  test("the first app is listed", () => assert.ok(lines(r.out).includes(`${R2}/apps/web/portal`), r.out));
  test("the second app is listed", () => assert.ok(lines(r.out).includes(`${R2}/apps/billing/dashboard`), r.out));
  test("the CLI beside them is not", () => assert.ok(!r.out.includes("cli-thing"), r.out));
  test("the list is sorted LC_ALL=C", () =>
    assert.deepEqual(
      lines(r.out),
      [...lines(r.out)].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
    ));
}

// ── A shared package fans out to its consumers ────────────────────────
//
// The file itself lives in no app, so the walk-up finds nothing. Reporting "no
// UI changed" there is the failure this case exists for: both apps just changed
// what they render.

const RS = newRepo("shared");
makeAstro(join(RS, "apps/web/portal"));
makeAstro(join(RS, "apps/billing/dashboard"));
put(join(RS, "packages/ui/button.ts"), "export const Button = () => null\n");
put(
  join(RS, "apps/web/portal/src/uses.ts"),
  'import { Button } from "../../../../packages/ui/button"\nexport const a = Button\n',
);
put(
  join(RS, "apps/billing/dashboard/src/uses.ts"),
  'import { Button } from "../../../../packages/ui/button"\nexport const b = Button\n',
);
git(RS, "add", "apps", "packages");
git(RS, "commit", "-qm", "init");
{
  const r = run(["--repo", RS, "packages/ui/button.ts"]);
  test("a shared package change reaches both consumers", () => assert.equal(lines(r.out).length, 2, r.out));
  test("consumer one", () => assert.ok(r.out.includes(`${RS}/apps/web/portal`), r.out));
  test("consumer two", () => assert.ok(r.out.includes(`${RS}/apps/billing/dashboard`), r.out));
  test("the package itself is not a target", () => assert.ok(!r.out.includes("packages/ui"), r.out));
}
{
  // A shared file nobody imports pulls in nothing.
  put(join(RS, "packages/ui/orphan.ts"), "export const orphan = 1\n");
  const r = run(["--repo", RS, "packages/ui/orphan.ts"]);
  test("an unimported shared file has no consumers", () => assert.equal(r.out, ""));
}

// ── Deleted files, and the input plumbing ─────────────────────────────

// A DELETED page is a UI change. The walk-up only needs the path's directory
// chain, which survives the deletion — so the app is still a target. Asserting
// the opposite means a deletion-only UI change enumerates nothing and skips /qa
// entirely.
test("a DELETED page still targets its app", () =>
  assert.equal(run(["--repo", R2, "apps/web/portal/src/pages/gone.astro"]).out, `${R2}/apps/web/portal`));

// A path whose whole app is gone has nothing to walk up to.
test("a path with no surviving app above it is no target", () =>
  assert.equal(run(["--repo", R2, "apps/vanished/app/src/pages/index.astro"]).out, ""));

test("--files-file dedupes", () => {
  writeFileSync(join(TMP, "list"), "apps/web/portal/src/pages/index.astro\n\napps/web/portal/src/pages/index.astro\n");
  assert.equal(lines(run(["--repo", R2, "--files-file", join(TMP, "list")]).out).length, 1);
});

test("--files-file - reads stdin", () =>
  assert.equal(
    run(["--repo", R2, "--files-file", "-"], { input: "apps/billing/dashboard/src/pages/index.astro\n" }).out,
    `${R2}/apps/billing/dashboard`,
  ));

test("a relative --files-file is read from inside --repo", () => {
  writeFileSync(join(R2, "changed.txt"), "apps/billing/dashboard/src/pages/index.astro\n");
  const r = run(["--repo", R2, "--files-file", "changed.txt"]);
  rmSync(join(R2, "changed.txt"));
  assert.equal(r.out, `${R2}/apps/billing/dashboard`, r.err);
});

test("a missing --files-file is a caller error", () =>
  assert.equal(run(["--repo", R2, "--files-file", join(TMP, "no-such-list")]).rc, 2));

test("an untracked edit is seen with no explicit list", () => {
  // With no list at all, the changed set comes from the worktree itself.
  put(join(R2, "apps/web/portal/src/fresh.ts"), "export const fresh = 1\n");
  const r = run(["--repo", R2]);
  rmSync(join(R2, "apps/web/portal/src/fresh.ts"));
  assert.ok(lines(r.out).includes(`${R2}/apps/web/portal`), r.out);
});

// ── --base: a UI change that is already COMMITTED ─────────────────────
//
// /implement-audit reviews BASE_SHA..HEAD *plus* uncommitted, so a session that
// committed its UI change has it in the review and nowhere in `git diff HEAD`.
// Without --base this enumerated nothing and answered "skipped-not-web" for a
// change that was all pixels.

const RB = newRepo("committed");
makeAstro(join(RB, "apps/web/portal"));
put(join(RB, "apps/tools/toolchain/thing.sh"), "#!/usr/bin/env bash\necho hi\n");
git(RB, "add", "apps");
git(RB, "commit", "-qm", "init");
const BASE_SHA = git(RB, "rev-parse", "HEAD");
put(join(RB, "apps/web/portal/src/pages/index.astro"), "<h1>changed</h1>\n");
git(RB, "add", "apps/web/portal");
git(RB, "commit", "-qm", "edit the page");

test("without --base a committed UI change is invisible", () => assert.equal(run(["--repo", RB]).out, ""));
test("with --base it is found", () =>
  assert.equal(run(["--repo", RB, "--base", BASE_SHA]).out, `${RB}/apps/web/portal`));
{
  const r = run(["--repo", RB, "--base", "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"]);
  test("an unresolvable --base is a HALT", () => assert.equal(r.rc, 2));
  test("and says why", () => assert.ok(r.err.includes("would silently read as 'no UI changed'"), r.err));
}

// ── A name git would C-quote still targets its app ────────────────────
//
// Without -z git prints `"apps/web/portal/src/caf\303\251.astro"`, quote and
// all. The walk-up then starts from a directory called `"apps`, finds nothing,
// and a UI change whose only file had an accent skipped /qa. Each git read is
// covered: untracked, unstaged against HEAD, and committed against --base.

const RQ = newRepo("quoted");
makeAstro(join(RQ, "apps/web/portal"));
put(join(RQ, "apps/web/portal/src/pages/café.astro"), "<h1>v1</h1>\n");
git(RQ, "add", "apps");
git(RQ, "commit", "-qm", "init");
const RQ_BASE = git(RQ, "rev-parse", "HEAD");

test("an untracked page with an accent targets its app", () => {
  put(join(RQ, "apps/web/portal/src/pages/thé.astro"), "<h1>new</h1>\n");
  const r = run(["--repo", RQ]);
  rmSync(join(RQ, "apps/web/portal/src/pages/thé.astro"));
  assert.equal(r.out, `${RQ}/apps/web/portal`, r.err);
});
test("an unstaged edit to a page with an accent targets its app", () => {
  put(join(RQ, "apps/web/portal/src/pages/café.astro"), "<h1>v2</h1>\n");
  const r = run(["--repo", RQ]);
  git(RQ, "checkout", "-q", "--", "apps/web/portal/src/pages/café.astro");
  assert.equal(r.out, `${RQ}/apps/web/portal`, r.err);
});
test("a committed edit to a page with an accent is found with --base", () => {
  put(join(RQ, "apps/web/portal/src/pages/café.astro"), "<h1>v3</h1>\n");
  git(RQ, "commit", "-qam", "edit café");
  assert.equal(run(["--repo", RQ, "--base", RQ_BASE]).out, `${RQ}/apps/web/portal`);
});

// ── The fan-out is a WALK, not one hop ────────────────────────────────
//
// A shared component is usually not imported by the app directly — it goes
// through a barrel. A single-hop walk stops at that barrel, finds it is not web,
// and reports no target, so every barrel-exported shared change bypassed QA.

const RH = newRepo("hops");
makeAstro(join(RH, "apps/web/portal"));
put(join(RH, "packages/ui/button.ts"), "export const Button = () => null\n");
put(join(RH, "packages/ui/index.ts"), 'export { Button } from "./button"\n');
put(
  join(RH, "apps/web/portal/src/uses.ts"),
  'import { Button } from "../../../../packages/ui/index"\nexport const a = Button\n',
);
git(RH, "add", "apps", "packages");
git(RH, "commit", "-qm", "init");
{
  // Run now: the cycle case below rewrites this repo's barrel before any test
  // body runs.
  const r = run(["--repo", RH, "packages/ui/button.ts"]);
  test("a change two hops from the app still reaches it", () => assert.equal(r.out, `${RH}/apps/web/portal`));
}

// A chain longer than any cap anyone would pick. The first version stopped at
// six hops and returned SUCCESS with importers still queued — a silent "no UI
// changed" for a change that had one. Termination comes from the visited set,
// not from a depth bound.
const RD = newRepo("deep");
makeAstro(join(RD, "apps/web/portal"));
put(join(RD, "packages/chain/hop00.ts"), "export const leaf = 1\n");
for (let i = 1; i <= 9; i++) {
  const hop = (n: number): string => `hop${String(n).padStart(2, "0")}`;
  put(join(RD, `packages/chain/${hop(i)}.ts`), `export { leaf } from "./${hop(i - 1)}"\n`);
}
put(
  join(RD, "apps/web/portal/src/deep.ts"),
  'import { leaf } from "../../../../packages/chain/hop09"\nexport const deep = leaf\n',
);
git(RD, "add", "apps", "packages");
git(RD, "commit", "-qm", "init");
test("a ten-hop chain still reaches the app", () =>
  assert.equal(run(["--repo", RD, "packages/chain/hop00.ts"]).out, `${RD}/apps/web/portal`));

// A file whose name holds a second dot-extension (`button.js.ts`). import-map.ts
// already drops the code extension from each edge's target; dropping it again
// here indexed the import under `button` while the changed file looked up
// `button.js`, so its consuming app's QA was silently skipped (Contextium
// v9.2.0 review).
const RJ = newRepo("double-ext");
makeAstro(join(RJ, "apps/web/portal"));
put(join(RJ, "packages/shared/button.js.ts"), "export const Button = () => null\n");
put(
  join(RJ, "apps/web/portal/src/uses.ts"),
  'import { Button } from "../../../../packages/shared/button.js.ts"\nexport const a = Button\n',
);
git(RJ, "add", "apps", "packages");
git(RJ, "commit", "-qm", "init");
test("a change to a shared button.js.ts still makes its importing web app a target", () =>
  assert.equal(run(["--repo", RJ, "packages/shared/button.js.ts"]).out, `${RJ}/apps/web/portal`));

// A cycle must terminate rather than walk forever.
{
  put(join(RH, "packages/ui/index.ts"), 'export { Button } from "./button"\nimport "./cycle"\n');
  put(join(RH, "packages/ui/cycle.ts"), 'import "./index"\nexport const cycle = 1\n');
  const r = run(["--repo", RH, "packages/ui/button.ts"], { timeout: CHILD_LIMIT_MS });
  test("a circular import graph terminates", () => assert.equal(r.rc, 0, r.err));
  test("and still reaches the app", () => assert.ok(r.out.includes(`${RH}/apps/web/portal`), r.out));
}

// ── The walk scans the repo ONCE, not once per file it reaches ─────────
//
// A walk where every file it reached ran its own repo-wide `git grep` took
// about 15 minutes on a diff touching one widely imported library file, and a
// 322-file diff was unfinished after about 50. A `git`
// shim on PATH logs every `git grep` and hands the call to the real git.
{
  const shim = join(TMP, "shim");
  mkdirSync(shim);
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const logFile = join(TMP, "git-greps.log");
  // `ls-files` is logged too: it is the one listing import-map.ts makes, so
  // more than one means the map was rebuilt per file instead.
  writeFileSync(
    join(shim, "git"),
    `#!/bin/sh\ncase "\${1:-} \${3:-}" in grep*|*ls-files*) echo "$1 $3" >>"${logFile}" ;; esac\nexec "${realGit}" "$@"\n`,
  );
  chmodSync(join(shim, "git"), 0o755);
  writeFileSync(logFile, "");
  const r = run(["--repo", RD, "packages/chain/hop00.ts"], { env: { PATH: `${shim}:${process.env.PATH ?? ""}` } });
  test("the shimmed ten-hop walk still reaches the app", () => assert.equal(r.out, `${RD}/apps/web/portal`));
  test("a ten-hop walk scans the repo once, not once per file reached", () => {
    const scans = lines(readFileSync(logFile, "utf8"));
    assert.ok(scans.length <= 1, `scanned ${scans.length} times: ${scans.join(", ")}`);
  });
}

// An UNTRACKED importer counts, as it did under `git grep --untracked`: a new
// page not yet added still renders the changed component.
{
  const RU = newRepo("untracked");
  makeAstro(join(RU, "apps/web/portal"));
  put(join(RU, "packages/ui/button.ts"), "export const Button = () => null\n");
  git(RU, "add", "apps", "packages");
  git(RU, "commit", "-qm", "init");
  put(
    join(RU, "apps/web/portal/src/new.ts"),
    'import { Button } from "../../../../packages/ui/button"\nexport const a = Button\n',
  );
  test("an untracked importer still reaches the app", () =>
    assert.equal(run(["--repo", RU, "packages/ui/button.ts"]).out, `${RU}/apps/web/portal`));
}

// A comment's prose "from the import" ending in a quote must not run on into the
// next line and swallow the real import there. The one-pass map did exactly
// that on its first version; the grep walk matched line by line.
{
  const RP = newRepo("prose");
  makeAstro(join(RP, "apps/web/portal"));
  put(join(RP, "packages/ui/button.ts"), "export const Button = () => null\n");
  put(
    join(RP, "apps/web/portal/src/uses.ts"),
    '// re-deriving it "from the import" would be wrong\nimport { Button } from "../../../../packages/ui/button"\nexport const a = Button\n',
  );
  git(RP, "add", "apps", "packages");
  git(RP, "commit", "-qm", "init");
  test("an import after a quoted 'from' in a comment still counts", () =>
    assert.equal(run(["--repo", RP, "packages/ui/button.ts"]).out, `${RP}/apps/web/portal`));
}

// ── Caller errors and the detector HALT ───────────────────────────────

test("a missing --repo is a caller error", () => assert.equal(run(["--repo", join(TMP, "nope"), "a.ts"]).rc, 2));
test("no --repo at all is a caller error", () => assert.equal(run(["a.ts"]).rc, 2));
test("--repo with no value is a caller error", () => assert.equal(run(["--repo"]).rc, 2));
test("an unknown flag is a caller error", () => assert.equal(run(["--repo", R2, "--sideways"]).rc, 2));

test("a missing detector is a HALT, not 'not web'", () =>
  assert.equal(
    run(["--repo", R2, "apps/web/portal/src/pages/index.astro"], {
      env: { QA_DETECT_APP: join(TMP, "no-such-detector.ts") },
    }).rc,
    2,
  ));

// exit 2 is the detector FAILING. Reading that as "no UI here" is how a UI
// ships with no QA and a green run.
{
  const crash = stub("crashing-detector", 'echo "detector blew up" >&2\nexit 2');
  const r = run(["--repo", R2, "apps/web/portal/src/pages/index.astro"], { env: { QA_DETECT_APP: crash } });
  test("a detector exiting 2 is exit 2, not an empty list", () => assert.equal(r.rc, 2));
  test("the halt says why", () => assert.ok(r.err.includes("Refusing to report 'no UI changed'"), r.err));
}

// exit 3 is the detector WORKING and saying "I cannot classify this". That is
// data, and it means not-web.
{
  const unknown = stub("unknown-detector", 'echo "TYPE=unknown"\nexit 3');
  const r = run(["--repo", R2, "apps/web/portal/src/pages/index.astro"], { env: { QA_DETECT_APP: unknown } });
  test("a detector exiting 3 is not a failure", () => assert.equal(r.rc, 0, r.err));
  test("a detector exiting 3 means not-web", () => assert.equal(r.out, ""));
}

// Every web TYPE the detector can return is a target, and so is an email
// (a designed email is QA'd by a delivered copy); cli/render/unknown are not.
for (const t of ["astro-cf", "astro", "next", "vite", "static", "node-server", "email"]) {
  const detector = stub(`type-${t}`, `echo "TYPE=${t}"\nexit 0`);
  test(`TYPE=${t} is a web target`, () =>
    assert.equal(
      run(["--repo", R2, "apps/web/portal/src/pages/index.astro"], { env: { QA_DETECT_APP: detector } }).out,
      `${R2}/apps/web/portal`,
    ));
}
for (const t of ["cli", "render", "unknown"]) {
  const detector = stub(`type-${t}`, `echo "TYPE=${t}"\nexit 0`);
  test(`TYPE=${t} is not a web target`, () =>
    assert.equal(
      run(["--repo", R2, "apps/web/portal/src/pages/index.astro"], { env: { QA_DETECT_APP: detector } }).out,
      "",
    ));
}

// ── An email is checked only when it comes out different ──
// A change to shared code two client emails import must not ask the user to
// check them when neither email changed.
{
  const repo = newRepo("email-render");
  const app = join(repo, "apps/mail/letter");
  put(
    join(app, "package.json"),
    `${JSON.stringify({ name: "letter", private: true, scripts: { "qa:email": "node --experimental-strip-types scripts/qa-email.ts", "qa:email-render": "node --experimental-strip-types scripts/render.ts" } })}\n`,
  );
  put(join(app, "scripts/qa-email.ts"), 'process.stdout.write("send a test\\n");\n');
  put(join(app, "src/lib/body.ts"), 'export const body = "<p>Hello</p>";\n');
  put(join(app, "scripts/render.ts"), 'import { body } from "../src/lib/body.ts";\nprocess.stdout.write(body);\n');
  put(
    join(app, "src/lib/monitor.ts"),
    'import { limit } from "../../../../../packages/shared/limits.ts";\nexport const watch = limit;\n',
  );
  put(join(repo, "packages/shared/limits.ts"), "export const limit = 1;\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  const base = git(repo, "rev-parse", "HEAD");

  put(join(repo, "packages/shared/limits.ts"), "export const limit = 2;\n");
  const same = run(["--repo", repo, "--base", base]);
  test("a shared change that leaves the email the same owes no delivered-copy check", () => {
    assert.equal(same.rc, 0, same.err);
    assert.equal(same.out, "");
    assert.match(same.err, /apps\/mail\/letter: the email comes out the same/);
  });

  put(join(app, "src/lib/body.ts"), 'export const body = "<p>Hello again</p>";\n');
  const changed = run(["--repo", repo, "--base", base]);
  test("a change that alters the email keeps it a target", () => {
    assert.equal(changed.rc, 0, changed.err);
    assert.equal(changed.out, app);
    assert.match(changed.err, /the email comes out different/);
  });
  test("the base copy is removed after the comparison", () =>
    assert.doesNotMatch(git(repo, "worktree", "list"), /qa-email-base-/));

  put(join(app, "src/lib/body.ts"), 'export const body = "<p>Hello</p>";\n');
  const noBase = run(["--repo", repo, "packages/shared/limits.ts"]);
  test("without --base the email stays a target", () => assert.equal(noBase.out, app));
}

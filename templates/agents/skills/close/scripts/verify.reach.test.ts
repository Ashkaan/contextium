// verify.reach.test.ts — what a rerun of verify carries: after a pass, an edit
// or a merge of main re-runs only the units it reaches, and anything verify
// cannot tell carries nothing.
//
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/verify.reach.test.ts
//
// A suite of its own, not a part of verify.test.ts: verify runs each suite
// under a time limit, and verify.test.ts is already near it on a busy machine.
// The harness below is verify.test.ts's,
// cut to what these cases use: the fake `npm run`, the approved review
// receipt each run needs, and the program run itself.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS, waitUntil } from "../../../packages/test-limits/test-limits.ts";

// The user's review override (CLOSE_REVIEW_OVERRIDDEN_BY) is never inherited by
// these runs: a close run with it would otherwise pass every refusal they test.
delete process.env.CLOSE_REVIEW_OVERRIDDEN_BY;
// Nor the UPSTREAM_<REPO>_DIR a close's own verify sets for its worktrees
// before it runs this suite: they would reach every fixture run and its
// printed rerun lines.
for (const k of Object.keys(process.env)) if (/^UPSTREAM_\w+_DIR$/.test(k)) delete process.env[k];

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "verify.ts");
const TMP = mkdtempSync(join(tmpdir(), "verify-reach-test-"));
after(() => {
  spawnSync("chmod", ["-R", "u+rwx", TMP]);
  rmSync(TMP, { recursive: true, force: true });
});

const is = (name: string, got: string, want: string): void => assert.equal(got, want, name);
const has = (name: string, got: string, needle: string): void =>
  assert.ok(got.includes(needle), `${name}: '${got}' lacks '${needle}'`);
const hasnt = (name: string, got: string, needle: string): void =>
  assert.ok(!got.includes(needle), `${name}: '${got}' should not mention '${needle}'`);
const ok = (name: string, cond: boolean): void => assert.ok(cond, name);

function git(...args: string[]): void {
  const r = spawnSync("git", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

// VERIFY_RUNNER is a command verify.ts splits into words, so the runner lives
// where no space can be: a temp folder named with one split it into two words.
const RUNNER_DIR = mkdtempSync("/tmp/verify-runner-");
after(() => rmSync(RUNNER_DIR, { recursive: true, force: true }));
const RUNNER = join(RUNNER_DIR, "fake-npm.ts");
writeFileSync(
  RUNNER,
  `// Stands in for \`npm run <name>\`: look the script up where npm looks, run it
// where npm runs it, exit with what it exits with.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
const name = process.argv[2] ?? "";
const parsed: { scripts?: Record<string, string> } = JSON.parse(readFileSync("package.json", "utf8"));
const cmd = (parsed.scripts ?? {})[name] ?? "";
if (!cmd) {
  process.stderr.write(\`missing script: \${name}\\n\`);
  process.exit(1);
}
const rest = process.argv.slice(3);
if (rest[0] === "--") rest.shift();
process.exit(spawnSync("sh", ["-c", \`\${cmd} "$@"\`, "sh", ...rest], { stdio: "inherit" }).status ?? 1);
`,
);
const RUNNER_CMD = `${process.execPath} --experimental-strip-types ${RUNNER}`;

type Env = Record<string, string>;

type Run = { OUT: string; RC: number };

// Every change to reviewed code needs an independent review receipt to close
//, and most cases here test which suites verify
// runs, not review. So before each run, every worktree in the thread's ledger
// gets an approved receipt of its content as it is now, made the way
// validate.ts makes one — audit-dedupe.ts begin, a framed result standing in
// for the vendor, finish — never the waiver. The review case opts out.
const AUDIT_TS = join(dirname(SCRIPT), "../../implement-audit/scripts/audit-dedupe.ts");
function approveLedger(env: Env): void {
  const home = env.HOME ?? "";
  const tid = env.WORKBENCH_THREAD_ID ?? "";
  const ledger = join(home, ".cache/workbench/threads", tid, "worktrees");
  if (!home || !tid || !existsSync(ledger)) return;
  const wts = readFileSync(ledger, "utf8")
    .split("\n")
    .map((l) => l.split("\t")[0] ?? "")
    .filter((wt) => wt !== "" && existsSync(join(wt, ".git")));
  if (wts.length === 0) return;
  const audit = (...args: string[]) =>
    spawnSync(process.execPath, ["--experimental-strip-types", AUDIT_TS, ...args], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, CODE_REVIEW_LOOP_ID: tid, CODE_REVIEW_ROUND_STATE_DIR: join(home, "rounds") },
    });
  if (audit("check", "--owner", tid, ...wts).status === 0) return;
  const gitOut = (wt: string, ...a: string[]): string =>
    (spawnSync("git", ["-C", wt, ...a], { encoding: "utf8" }).stdout ?? "").trim();
  for (const wt of wts) {
    const idx = join(TMP, `approve-index-${Math.random().toString(16).slice(2)}`);
    const ienv = { ...process.env, GIT_INDEX_FILE: idx };
    spawnSync("git", ["-C", wt, "read-tree", "HEAD"], { env: ienv });
    spawnSync("git", ["-C", wt, "add", "-A"], { env: ienv });
    const tree = (spawnSync("git", ["-C", wt, "write-tree"], { env: ienv, encoding: "utf8" }).stdout ?? "").trim();
    rmSync(idx, { force: true });
    const trunk = ["origin/HEAD", "origin/main"].find((r) => gitOut(wt, "rev-parse", "--verify", "-q", r) !== "");
    const base = (trunk && gitOut(wt, "merge-base", trunk, "HEAD")) || "HEAD";
    const b = audit(
      "begin",
      "--repo",
      wt,
      "--tree",
      tree,
      "--mode",
      "range",
      "--bucket",
      "build",
      "--base",
      base,
      "--scope",
      ".",
    );
    if (!(b.stdout ?? "").includes("RECEIPT=review")) continue;
    const res = join(TMP, "approve-result.json");
    writeFileSync(res, JSON.stringify({ vendor: "grok/grok-4", findings: [], coverage: [] }));
    const fin = audit("finish", "--repo", wt, "--rc", "0", "--result", res);
    if (!(fin.stdout ?? "").includes("APPROVED=1")) throw new Error(`approve ${wt}: ${fin.stdout}${fin.stderr}`);
  }
}

/** `$(env … verify 2>&1)`: stdout and stderr together, trailing newlines stripped. */
function runWith(env: Env, cwd?: string, opt: { receipt?: boolean } = {}): Run {
  if (opt.receipt !== false) approveLedger(env);
  const e: NodeJS.ProcessEnv = { ...process.env, ...env };
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT], {
    encoding: "utf8",
    env: e,
    cwd,
    timeout: CHILD_LIMIT_MS,
  });
  return { OUT: `${r.stdout ?? ""}${r.stderr ?? ""}`.replace(/\n+$/, ""), RC: r.status ?? -1 };
}

const row = (...cols: string[]): string => `${cols.join("\t")}\n`;

// ── A change since the last run re-runs only the units it reaches ──
// A one-file fix or a merge of the trunk re-runs only the folders whose own
// files changed or that import code that changed, and carries every other
// folder that passed. Each case below
// builds on the tree and the record the one before it left.
const RE = join(TMP, "reach");
const RE_HOME = join(RE, "home");
const RE_TID = "dddddddd-1111-2222-3333-999999999999";
const RE_STATE = join(RE_HOME, ".cache/workbench/threads", RE_TID);
const RE_RECORD = join(RE_STATE, "verified");
const RE_ORIGIN = join(RE, "origin.git");
// Its name is the repo name a product test's siblingFile() reads it by.
const RE_SHARED = join(RE, "workbench");
const RE_WT = join(RE, "wt");
const RE_UP = join(RE, "upstream");
const RE_PSHARED = join(RE, "prodshared");
const RE_PWT = join(RE, "prodwt");
const RE_COUNT = join(RE, "count");
const RE_TMP = join(RE, "tmp");
const RE_ENV: Env = {
  HOME: RE_HOME,
  WORKBENCH_THREAD_ID: RE_TID,
  VERIFY_RUNNER: RUNNER_CMD,
  TMPDIR: RE_TMP,
  VERIFY_CODE_ROOT: join(RE, "no-code-root"),
};
const reRun = (extra: Env = {}): Run => runWith({ ...RE_ENV, ...extra });
const rePut = (root: string, rel: string, text: string): void => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
/** A bash suite that counts its runs under <unit> in RE_COUNT. */
const counting = (unit: string): string => `#!/usr/bin/env bash\necho ${unit} >> "${RE_COUNT}"\n`;
const UNITS = ["ap", "prod", "sa", "sb", "sc", "sd", "se", "sg", "sh", "sq"];
const counts = (): Record<string, number> => {
  const lines = existsSync(RE_COUNT) ? readFileSync(RE_COUNT, "utf8").split("\n") : [];
  return Object.fromEntries(UNITS.map((u) => [u, lines.filter((l) => l === u).length]));
};
/** Runs verify and names the units whose suites ran, in order. */
const ranIn = (extra: Env = {}): { r: Run; ran: string } => {
  const before = counts();
  const r = reRun(extra);
  const after = counts();
  return { r, ran: UNITS.filter((u) => (after[u] ?? 0) > (before[u] ?? 0)).join(",") };
};
const CARRIED = (label: string): string => `ok ${label} (passed in the last run; nothing changed since reaches it)`;
const record = (): {
  passed: string[];
  heads: Record<string, { head: string; merge?: string }>;
  key: string;
  [k: string]: unknown;
} => JSON.parse(readFileSync(RE_RECORD, "utf8"));
const writeRec = (rec: object): void => writeFileSync(RE_RECORD, `${JSON.stringify(rec)}\n`);
/** Lands a commit on origin/main from another clone, then merges it into the thread's worktree. */
function landUpstream(msg: string, change: () => void, merge = true): void {
  change();
  git("-C", RE_UP, "add", "-A");
  git("-C", RE_UP, "commit", "-q", "-m", msg);
  git("-C", RE_UP, "push", "-q", "origin", "main");
  git("-C", RE_WT, "fetch", "-q", "origin", "main");
  if (merge) git("-C", RE_WT, "merge", "-q", "--no-edit", "origin/main");
}

test("reach: fixture, and a first run that passes every unit", () => {
  mkdirSync(RE_STATE, { recursive: true });
  mkdirSync(RE_TMP, { recursive: true });
  git("init", "-q", "--bare", "-b", "main", RE_ORIGIN);
  git("init", "-q", "-b", "main", RE_SHARED);
  git("-C", RE_SHARED, "config", "user.email", "t@example.com");
  git("-C", RE_SHARED, "config", "user.name", "tester");
  const seed: Record<string, string> = {
    ".gitignore": "*.locked.ts\n",
    "conflict.txt": "base\n",
    "apps/d/ap/package.json": `{ "name": "ap", "scripts": { "check": "true", "test": "echo ap >> '${RE_COUNT}'" } }\n`,
    "apps/d/ap/src/index.ts": 'import { p } from "../../../../packages/pk/index.ts";\nexport const a = p;\n',
    "packages/pk/index.ts": 'export * from "./p.ts";\n',
    "packages/pk/p.ts": "export const p = 1;\n",
    "integrations/ix/ix.ts": "export const x = 1;\n",
    "integrations/iy/iy.ts": "export const y = 1;\n",
    "integrations/iz/old.ts": "export const z = 1;\n",
    "integrations/iz/unrelated.ts": "export const u = 1;\n",
    "integrations/iq/iq.ts": "export const q = 1;\n",
    "integrations/is/is.ts": "export const s = 1;\n",
    ".agents/skills/sa/count.test.sh": counting("sa"),
    ".agents/skills/sb/count.test.sh": counting("sb"),
    ".agents/skills/sb/scripts/use.ts": 'import { y } from "../../../integrations/iy/iy.ts";\nexport const b = y;\n',
    ".agents/skills/sc/count.test.sh": counting("sc"),
    ".agents/skills/sc/scripts/use.ts": 'import { x } from "../../../integrations/ix/ix.ts";\nexport const c = x;\n',
    ".agents/skills/sd/count.test.sh": counting("sd"),
    ".agents/skills/sd/scripts/use.ts": 'import { z } from "../../../integrations/iz/old.ts";\nexport const d = z;\n',
    ".agents/skills/se/count.test.sh": counting("se"),
    ".agents/skills/se/scripts/names.ts": 'export const read = "integrations/iz/new.ts";\n',
    ".agents/skills/sg/count.test.sh": counting("sg"),
    ".agents/skills/sg/a.ts": "export const a = 1;\n",
    ".agents/skills/sg/b.ts": "export const b = 1;\n",
    ".agents/skills/sh/count.test.sh": counting("sh"),
    ".agents/skills/sh/a.ts": "export const a = 1;\n",
    ".agents/skills/sq/count.test.sh": counting("sq"),
    ".agents/skills/sq/scripts/use.ts": 'import { q } from "../../../integrations/iq/iq.ts";\nexport const e = q;\n',
  };
  for (const [p, text] of Object.entries(seed)) rePut(RE_SHARED, p, text);
  git("-C", RE_SHARED, "add", "-A");
  git("-C", RE_SHARED, "commit", "-q", "-m", "seed");
  git("-C", RE_SHARED, "remote", "add", "origin", RE_ORIGIN);
  git("-C", RE_SHARED, "push", "-q", "-u", "origin", "main");
  git("clone", "-q", RE_ORIGIN, RE_UP);
  git("-C", RE_UP, "config", "user.email", "t@example.com");
  git("-C", RE_UP, "config", "user.name", "tester");
  git("-C", RE_SHARED, "worktree", "add", "-q", "-b", "t3code/reach", RE_WT, "main");
  // The thread's own work: a file in each unit, and its side of conflict.txt.
  for (const u of ["sa", "sb", "sc", "sd", "se", "sq"]) rePut(RE_WT, `.agents/skills/${u}/scratch.md`, "the thread's\n");
  rePut(RE_WT, "apps/d/ap/src/scratch.ts", "export const s = 1;\n");
  rePut(RE_WT, "conflict.txt", "thread\n");
  git("-C", RE_WT, "add", "-A");
  git("-C", RE_WT, "commit", "-q", "-m", "the thread's work");

  // A product repo whose root test reads the workbench's integrations/is/is.ts.
  git("init", "-q", "-b", "main", RE_PSHARED);
  git("-C", RE_PSHARED, "config", "user.email", "t@example.com");
  git("-C", RE_PSHARED, "config", "user.name", "tester");
  rePut(RE_PSHARED, "src/seed.ts", "x\n");
  rePut(
    RE_PSHARED,
    "tests/reads.test.ts",
    `import { appendFileSync } from "node:fs";
import { test } from "node:test";
function siblingFile(repo: string, path: string): string {
  return \`\${repo}/\${path}\`;
}
export const READS = siblingFile("workbench", "integrations/is/is.ts");
test("reads the workbench's file", () => {
  appendFileSync(${JSON.stringify(RE_COUNT)}, "prod\\n");
});
`,
  );
  git("-C", RE_PSHARED, "add", "-A");
  git("-C", RE_PSHARED, "commit", "-q", "-m", "seed");
  git("-C", RE_PSHARED, "worktree", "add", "-q", "-b", "t3code/prod", RE_PWT, "main");
  rePut(RE_PWT, "src/scratch.ts", "y\n");

  writeFileSync(
    join(RE_STATE, "worktrees"),
    row(RE_WT, RE_SHARED, "t3code/reach") + row(RE_PWT, RE_PSHARED, "t3code/prod"),
  );
  const { r, ran } = ranIn();
  is(`the first run passes (${r.OUT})`, String(r.RC), "0");
  is("every unit the thread changed ran once", ran, "ap,prod,sa,sb,sc,sd,se,sq");
  hasnt("nothing is carried on a first run", r.OUT, "passed in the last run");
  ok(
    "a product repo's root is recorded by its folder, never by a name an app can share",
    record().passed.includes(`${RE_PWT}\0.`),
  );
});

test("reach (a): an edit inside one passed folder re-runs that folder alone", () => {
  appendFileSync(join(RE_WT, ".agents/skills/sa/scratch.md"), "edited\n");
  const { r, ran } = ranIn();
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  is("only the edited folder ran", ran, "sa");
  has("the other folder says it is carried", r.OUT, CARRIED(".agents/skills/sb"));
  has("an app is carried too", r.OUT, CARRIED("d/ap"));
  has("and the product repo", r.OUT, CARRIED("prodshared"));
  has(
    "the summary names the carry",
    r.OUT,
    "verify: carrying 7 unit(s) that passed; 1 changed file(s) since that run reach 1",
  );
});

test("reach (b): an edit to an integration re-runs the skill folder whose script imports it", () => {
  appendFileSync(join(RE_WT, "integrations/ix/ix.ts"), "export const x2 = 2;\n");
  const { r, ran } = ranIn();
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  is("the importing skill folder ran, nothing else", ran, "sc");
  has("a folder that does not import it is carried", r.OUT, CARRIED(".agents/skills/sa"));
});

test("reach (c): an edit behind a package's barrel re-runs the app importing the barrel", () => {
  appendFileSync(join(RE_WT, "packages/pk/p.ts"), "export const p2 = 2;\n");
  const { r, ran } = ranIn();
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  is("the app ran, nothing else", ran, "ap");
  has("the skill folder is carried", r.OUT, CARRIED(".agents/skills/sc"));
});

test("reach (d): a merge of main re-runs the folder importing what main changed", () => {
  landUpstream("main changes iy", () => appendFileSync(join(RE_UP, "integrations/iy/iy.ts"), "export const y2 = 2;\n"));
  const { r, ran } = ranIn();
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  is("the importing folder ran, nothing else", ran, "sb");
  has("a folder that does not import it is carried", r.OUT, CARRIED(".agents/skills/sa"));
});

test("reach (e): a merge of main that no passed unit reaches carries every one", () => {
  landUpstream("main adds a decision", () => rePut(RE_UP, "decisions/x.md", "# a decision\n"));
  const { r, ran } = ranIn();
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  is("nothing ran", ran, "");
  has(
    "the summary counts the change and the carry",
    r.OUT,
    "verify: carrying 8 unit(s) that passed; 1 changed file(s) since that run reach 0",
  );
});

test("reach (d2 i): main renaming a file a folder imports reaches it through the old path", () => {
  landUpstream("main moves old.ts", () => git("-C", RE_UP, "mv", "integrations/iz/old.ts", "integrations/iz/moved.ts"));
  const { r, ran } = ranIn();
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  is("the folder importing the old path ran, nothing else", ran, "sd");
  has("a folder reached by neither path is carried", r.OUT, CARRIED(".agents/skills/sa"));
});

test("reach (d2 ii): main renaming a file onto a path a folder names reaches it through the new path", () => {
  landUpstream("main moves unrelated.ts onto new.ts", () =>
    git("-C", RE_UP, "mv", "integrations/iz/unrelated.ts", "integrations/iz/new.ts"),
  );
  const { r, ran } = ranIn();
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  is("the folder naming the new path ran, nothing else", ran, "se");
  has("a folder reached by neither path is carried", r.OUT, CARRIED(".agents/skills/sa"));
});

test("reach (s): a merge of main changing a file a product test reads re-runs that product repo", () => {
  landUpstream("main changes is", () => appendFileSync(join(RE_UP, "integrations/is/is.ts"), "export const s2 = 2;\n"));
  const { r, ran } = ranIn();
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  is("the product repo's root ran, nothing else", ran, "prod");
  has("a workbench folder is carried", r.OUT, CARRIED(".agents/skills/sa"));
});

test("reach (f): a record from before per-folder carry carries nothing, and says so", () => {
  const { heads: _h, ...old } = record();
  writeRec({ ...old, key: "0".repeat(64) });
  const { r, ran } = ranIn();
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  has("one line names why", r.OUT, "verify: carrying nothing — the last record predates per-folder carry");
  is("every unit ran", ran, "ap,prod,sa,sb,sc,sd,se,sq");
  hasnt("nothing is marked carried", r.OUT, "passed in the last run");
  ok("the new record stores each worktree's HEAD", typeof record().heads?.[RE_SHARED]?.head === "string");
});

test("reach (f2): a record with no HEAD for a live worktree carries nothing", () => {
  const rec = record();
  delete rec.heads[RE_PSHARED];
  writeRec(rec);
  const { r, ran } = ranIn();
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  has("one line names the worktree", r.OUT, `verify: carrying nothing — no earlier HEAD for ${RE_PWT}`);
  is("every unit ran", ran, "ap,prod,sa,sb,sc,sd,se,sq");
});

test("reach (g): a stored HEAD git cannot read carries nothing", () => {
  const rec = record();
  rec.heads[RE_SHARED] = { head: "0123456789abcdef0123456789abcdef01234567" };
  writeRec(rec);
  const { r, ran } = ranIn();
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  has(
    "one line names the git diff",
    r.OUT,
    "verify: carrying nothing — git diff 0123456789abcdef0123456789abcdef01234567..",
  );
  is("every unit ran", ran, "ap,prod,sa,sb,sc,sd,se,sq");
});

test("reach (h): an import walk that throws carries nothing", () => {
  const locked = join(RE_WT, ".agents/skills/sa/scripts/x.locked.ts");
  rePut(RE_WT, ".agents/skills/sa/scripts/x.locked.ts", "export const l = 1;\n");
  chmodSync(locked, 0o000);
  try {
    appendFileSync(join(RE_WT, ".agents/skills/sb/scratch.md"), "edited\n");
    const { r, ran } = ranIn();
    is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
    has("one line names the walk", r.OUT, "verify: carrying nothing — could not read the importers: EACCES");
    is("every unit ran", ran, "ap,prod,sa,sb,sc,sd,se,sq");
  } finally {
    chmodSync(locked, 0o644);
    rmSync(locked);
  }
});

test("reach (i): a reverted file counts as changed; a folder left with no change is not run", () => {
  appendFileSync(join(RE_WT, ".agents/skills/sg/a.ts"), "// edited\n");
  appendFileSync(join(RE_WT, ".agents/skills/sg/b.ts"), "// edited\n");
  appendFileSync(join(RE_WT, ".agents/skills/sh/a.ts"), "// edited\n");
  let { r, ran } = ranIn();
  is(`the newly changed folders pass (${r.OUT})`, String(r.RC), "0");
  is("they ran, nothing else", ran, "sg,sh");
  git("-C", RE_WT, "checkout", "-q", "--", ".agents/skills/sg/a.ts", ".agents/skills/sh/a.ts");
  ({ r, ran } = ranIn());
  is(`the rerun passes (${r.OUT})`, String(r.RC), "0");
  is("the folder with a reverted file ran; the one left unchanged did not", ran, "sg");
  hasnt("and the unchanged one is not reported", r.OUT, ".agents/skills/sh");
  has("an unreached folder is carried", r.OUT, CARRIED(".agents/skills/sa"));
});

test("reach (j): a different suite time limit carries nothing", () => {
  // Whatever the cases before it left in scope: every unit that passed runs.
  const all = (ran: string): boolean =>
    ["ap", "prod", "sa", "sb", "sc", "sd", "se", "sq"].every((u) => ran.split(",").includes(u));
  let { r, ran } = ranIn({ VERIFY_SKILLS_TIMEOUT: "479" });
  is(`the run passes (${r.OUT})`, String(r.RC), "0");
  ok(`every unit ran (${ran})`, all(ran));
  hasnt("nothing is carried", r.OUT, "passed in the last run");
  ({ r, ran } = ranIn());
  ok(`back on the default, nothing is carried either (${ran})`, all(ran));
  hasnt("…and nothing says carried", r.OUT, "passed in the last run");
});

test("reach (q): a merge left in progress, and then aborted, re-runs what main's files reach", () => {
  landUpstream(
    "main changes iq and conflicts",
    () => {
      appendFileSync(join(RE_UP, "integrations/iq/iq.ts"), "export const q2 = 2;\n");
      writeFileSync(join(RE_UP, "conflict.txt"), "upstream\n");
    },
    false,
  );
  const m = spawnSync("git", ["-C", RE_WT, "merge", "-q", "--no-edit", "origin/main"], { encoding: "utf8" });
  is("the merge stops on its conflict", String(m.status === 0), "false");
  try {
    let { r, ran } = ranIn();
    has(`the folder importing main's change ran (${r.OUT})`, r.OUT, "ok .agents/skills/sq");
    is("only that folder ran", ran, "sq");
    has("an unreached folder is carried", r.OUT, CARRIED(".agents/skills/sa"));
    git("-C", RE_WT, "merge", "--abort");
    ({ r, ran } = ranIn());
    is(`after the abort the run passes (${r.OUT})`, String(r.RC), "0");
    is("the folder main's files reached runs again", ran, "sq");
    has("an unreached folder is still carried", r.OUT, CARRIED(".agents/skills/sa"));
  } finally {
    spawnSync("git", ["-C", RE_WT, "merge", "--abort"], { stdio: "ignore" });
  }
});

test("reach (r): a run cut off part way keeps every carried unit in its record", async () => {
  const started = join(RE, "r-started");
  const gate = join(RE, "r-gate");
  const done = join(RE, "r-done");
  // The app is the first unit verify visits; its test now waits on the gate.
  rePut(
    RE_WT,
    "apps/d/ap/package.json",
    `{ "name": "ap", "scripts": { "check": "true", "test": "echo ap >> '${RE_COUNT}'; touch '${started}'; while [ ! -e '${gate}' ]; do sleep 0.1; done; touch '${done}'" } }\n`,
  );
  approveLedger(RE_ENV);
  const child = spawn(process.execPath, ["--experimental-strip-types", SCRIPT], {
    env: { ...process.env, ...RE_ENV },
    stdio: "ignore",
  });
  let gone = false;
  const exited = new Promise<void>((ok) =>
    child.on("exit", () => {
      gone = true;
      ok();
    }),
  );
  try {
    // A verify that never starts the app (it carried it) ends on its own.
    await waitUntil(() => existsSync(started) || gone, "the app's test starts");
    is("verify was still running the app when it was cut off", String(gone), "false");
    child.kill("SIGTERM");
    await exited;
  } finally {
    writeFileSync(gate, "open\n");
    if (existsSync(started)) await waitUntil(() => existsSync(done), "the app's test ends");
  }
  const passed = record().passed;
  ok(
    `the cut-off run's record holds the carried units (${passed.join(" | ")})`,
    passed.includes(`${resolve(RE_WT)}\0.agents/skills/sa`),
  );
  ok("…the product repo among them", passed.includes(`${resolve(RE_PWT)}\0.`));
  ok("…and not the app it was running", !passed.includes(`${resolve(RE_WT)}\0d/ap`));
  const { r, ran } = ranIn();
  is(`the third run passes (${r.OUT})`, String(r.RC), "0");
  is("only the app ran", ran, "ap");
  has("the units the cut-off run never reached are carried", r.OUT, CARRIED(".agents/skills/sa"));
  has("…the last of them too", r.OUT, CARRIED(".agents/skills/sq"));
});

test("reach (t): a change to the suite launcher .agents/skills/run.ts carries nothing", () => {
  rePut(RE_WT, ".agents/skills/run.ts", "// a launcher\n");
  try {
    const { r, ran } = ranIn();
    is(`the run passes (${r.OUT})`, String(r.RC), "0");
    has(
      "one line names the launcher",
      r.OUT,
      "verify: carrying nothing — the suite launcher .agents/skills/run.ts changed since that run",
    );
    is("every unit in scope ran again", ran, "ap,prod,sa,sb,sc,sd,se,sg,sq");
  } finally {
    rmSync(join(RE_WT, ".agents/skills/run.ts"));
  }
  // Its removal is a change to it too; the run after that carries again.
  const back = ranIn();
  has("its removal carries nothing either", back.r.OUT, "the suite launcher .agents/skills/run.ts changed since that run");
  const again = ranIn();
  is("then nothing has changed and nothing runs", again.ran, "");
});

test("reach (t2): a change to a repo root's lockfile carries nothing", () => {
  rePut(RE_WT, "package-lock.json", '{ "lockfileVersion": 3 }\n');
  try {
    const { r, ran } = ranIn();
    has("one line names the lockfile", r.OUT, "verify: carrying nothing — package-lock.json changed at the root of");
    has("and a unit in every repo runs again", ran, "ap,prod,sa");
  } finally {
    rmSync(join(RE_WT, "package-lock.json"));
  }
  ranIn();
  is("then nothing has changed and nothing runs", ranIn().ran, "");
});

test("reach (u): a worktree the last run verified that left the ledger carries nothing", () => {
  const ledger = join(RE_STATE, "worktrees");
  const full = readFileSync(ledger, "utf8");
  writeFileSync(ledger, row(RE_WT, RE_SHARED, "t3code/reach"));
  try {
    const { r, ran } = ranIn();
    is(`the run passes (${r.OUT})`, String(r.RC), "0");
    has(
      "one line names the worktree",
      r.OUT,
      `verify: carrying nothing — the last run's worktree of ${RE_PSHARED} is no longer in this thread's ledger`,
    );
    is("every unit still in scope ran again", ran, "ap,sa,sb,sc,sd,se,sg,sq");
  } finally {
    writeFileSync(ledger, full);
  }
});

test("reach (v): a stored merge commit git cannot read carries nothing", () => {
  ranIn();
  const rec = record();
  rec.heads[RE_SHARED] = { ...rec.heads[RE_SHARED], merge: "fedcba9876543210fedcba9876543210fedcba98" };
  writeRec(rec);
  const { r, ran } = ranIn();
  is(`the run passes (${r.OUT})`, String(r.RC), "0");
  has("one line names the merge base", r.OUT, "verify: carrying nothing — git merge-base ");
  is("every unit in scope ran again", ran, "ap,prod,sa,sb,sc,sd,se,sg,sq");
});

test("reach (w): a sibling search that fails carries nothing", () => {
  const bin = join(RE, "failgrep-bin");
  mkdirSync(bin, { recursive: true });
  const realGit = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(
    join(bin, "git"),
    `#!/usr/bin/env bash\ncase " $* " in *" grep "*) echo "fatal: grep broke" >&2; exit 128 ;; esac\nexec "${realGit}" "$@"\n`,
    { mode: 0o755 },
  );
  ranIn();
  appendFileSync(join(RE_WT, ".agents/skills/sa/scratch.md"), "edited again\n");
  const { r, ran } = ranIn({ PATH: `${bin}:${process.env.PATH ?? ""}` });
  is(`the run passes (${r.OUT})`, String(r.RC), "0");
  has(
    "one line names the search and git's reason",
    r.OUT,
    `verify: carrying nothing — could not search ${RE_WT} for the sibling files its tests read: fatal: grep broke`,
  );
  is("every unit in scope ran again", ran, "ap,prod,sa,sb,sc,sd,se,sg,sq");
});

test("reach (x): a MERGE_HEAD lookup that fails is never read as no merge", () => {
  const bin = join(RE, "failmerge-bin");
  mkdirSync(bin, { recursive: true });
  const realGit = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(
    join(bin, "git"),
    `#!/usr/bin/env bash\ncase " $* " in *" rev-parse -q --verify MERGE_HEAD "*) echo "fatal: refs broke" >&2; exit 128 ;; esac\nexec "${realGit}" "$@"\n`,
    { mode: 0o755 },
  );
  ranIn();
  const { r, ran } = ranIn({ PATH: `${bin}:${process.env.PATH ?? ""}` });
  is(`the run passes (${r.OUT})`, String(r.RC), "0");
  has(
    "one line names the failed lookup",
    r.OUT,
    `verify: carrying nothing — could not tell whether ${RE_WT} is mid-merge: fatal: refs broke`,
  );
  is("every unit in scope ran again", ran, "ap,prod,sa,sb,sc,sd,se,sg,sq");
});

test("reach (y): a record from before per-folder carry says so even when it passed nothing", () => {
  const { heads: _h, ...old } = record();
  writeRec({ ...old, passed: [] });
  const { r } = ranIn();
  has("one line names why", r.OUT, "verify: carrying nothing — the last record predates per-folder carry");
});

test("reach (z): a carried unit the run does not select leaves the record when the run ends", () => {
  ranIn();
  const ghost = `${resolve(RE_WT)}\0.agents/skills/ghost`;
  const rec = record();
  writeRec({ ...rec, passed: [...rec.passed, ghost] });
  const { r, ran } = ranIn();
  is(`the run passes (${r.OUT})`, String(r.RC), "0");
  is("nothing ran", ran, "");
  hasnt("it is never printed as carried", r.OUT, ".agents/skills/ghost");
  ok("and the finished run's record no longer holds it", !record().passed.includes(ghost));
  ok("while every unit it printed as carried stays", record().passed.includes(`${resolve(RE_WT)}\0.agents/skills/sa`));
});

test("reach (x2): a run whose MERGE_HEAD lookup failed leaves no baseline for the next", () => {
  const bin = join(RE, "failmerge-bin");
  ranIn();
  ranIn({ PATH: `${bin}:${process.env.PATH ?? ""}` });
  const { r, ran } = ranIn();
  has("the next run carries nothing either", r.OUT, `verify: carrying nothing — no earlier HEAD for ${RE_WT}`);
  is("every unit in scope ran again", ran, "ap,prod,sa,sb,sc,sd,se,sg,sq");
});

test("reach (y2): a record from before per-folder carry says so in a thread that owns no worktrees", () => {
  const home = join(RE, "legacy-home");
  const state = join(home, ".cache/workbench/threads", RE_TID);
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "verified"),
    `${JSON.stringify({ result: "pass", repos: {}, key: "0".repeat(64), passed: [] })}\n`,
  );
  const r = runWith({ HOME: home, WORKBENCH_THREAD_ID: RE_TID, VERIFY_RUNNER: RUNNER_CMD });
  has(`it owns no worktrees (${r.OUT})`, r.OUT, "owns no worktrees");
  has("and the legacy record is named", r.OUT, "verify: carrying nothing — the last record predates per-folder carry");
});

test("reach (aa): a product repo's app of the repo's own name does not stand in for its failing root", () => {
  // apps/prodshared in the repo prodshared: both print the one label.
  const root = join(RE_PWT, "package.json");
  rePut(RE_PWT, "apps/prodshared/index.ts", "export const n = 1;\n");
  rePut(
    RE_PWT,
    "apps/prodshared/package.json",
    '{ "name": "app", "scripts": { "check": "true", "test": "true" } }\n',
  );
  writeFileSync(root, '{ "name": "root", "scripts": { "check": "true", "test": "true", "build": "exit 1" } }\n');
  const first = reRun();
  is(`the root's build fails the run (${first.OUT})`, String(first.RC), "1");
  const app = `${resolve(RE_PWT)}\0prodshared`;
  ok("the app's pass is kept", record().passed.includes(app));
  const again = reRun();
  is(`and still fails it when nothing changed (${again.OUT})`, String(again.RC), "1");
  has("the app is carried", again.OUT, CARRIED("prodshared"));
});

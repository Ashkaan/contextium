// verify.before-review.test.ts — the close's checks run before the last review
// round: `verify.ts --before-review` runs every suite and records what
// passed without asking for the review receipt, `--stamped --before-review`
// says whether that run covers the content as it is now, and the close's own
// run carries what it passed.
//
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/verify.before-review.test.ts
//
// A suite of its own, like verify.reach.test.ts: verify.test.ts is already
// near verify's per-suite limit on a busy machine.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS } from "../../../packages/test-limits/test-limits.ts";

// The user's review override would pass the receipt check these cases test.
delete process.env.CLOSE_REVIEW_OVERRIDDEN_BY;
for (const k of Object.keys(process.env)) if (/^UPSTREAM_\w+_DIR$/.test(k)) delete process.env[k];

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "verify.ts");
const TMP = mkdtempSync(join(tmpdir(), "verify-before-review-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

function git(...args: string[]): void {
  const r = spawnSync("git", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const HOME = join(TMP, "home");
const TID = "eeeeeeee-1111-2222-3333-131813181318";
const STATE = join(HOME, ".cache/workbench/threads", TID);
const ORIGIN = join(TMP, "origin.git");
const SHARED = join(TMP, "workbench");
const WT = join(TMP, "wt");
const COUNT = join(TMP, "count");
const RUN_TMP = join(TMP, "tmp");
const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  HOME,
  WORKBENCH_THREAD_ID: TID,
  TMPDIR: RUN_TMP,
  VERIFY_CODE_ROOT: join(TMP, "no-code-root"),
};

type Run = { out: string; rc: number | null };
function verify(...args: string[]): Run {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], {
    encoding: "utf8",
    env: ENV,
    cwd: WT,
    timeout: CHILD_LIMIT_MS,
  });
  return { out: `${r.stdout ?? ""}${r.stderr ?? ""}`.replace(/\n+$/, ""), rc: r.status };
}
const put = (root: string, rel: string, text: string): void => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const runs = (): number =>
  existsSync(COUNT)
    ? readFileSync(COUNT, "utf8")
        .split("\n")
        .filter((l) => l === "sa").length
    : 0;

test("fixture: a workbench worktree whose thread changed one skill folder", () => {
  mkdirSync(STATE, { recursive: true });
  mkdirSync(RUN_TMP, { recursive: true });
  git("init", "-q", "--bare", "-b", "main", ORIGIN);
  git("init", "-q", "-b", "main", SHARED);
  git("-C", SHARED, "config", "user.email", "t@example.com");
  git("-C", SHARED, "config", "user.name", "tester");
  put(SHARED, "apps/README.md", "apps\n");
  put(SHARED, "integrations/README.md", "integrations\n");
  put(SHARED, "packages/README.md", "packages\n");
  put(SHARED, ".agents/skills/sa/count.test.sh", `#!/usr/bin/env bash\necho sa >> "${COUNT}"\n`);
  git("-C", SHARED, "add", "-A");
  git("-C", SHARED, "commit", "-q", "-m", "seed");
  git("-C", SHARED, "remote", "add", "origin", ORIGIN);
  git("-C", SHARED, "push", "-q", "-u", "origin", "main");
  git("-C", SHARED, "worktree", "add", "-q", "-b", "t3code/before-review", WT, "main");
  put(WT, ".agents/skills/sa/scratch.ts", "export const s = 1;\n");
  writeFileSync(join(STATE, "worktrees"), `${WT}\t${SHARED}\tt3code/before-review\n`);
});

test("--before-review runs the suites without asking for the review, and the review still holds the landing", () => {
  const r = verify("--before-review");
  assert.equal(r.rc, 0, r.out);
  assert.match(r.out, /^ok \.agents\/skills\/sa$/m);
  assert.equal(runs(), 1, "the suite ran once");
  assert.match(r.out, /verify: the review receipt is not checked \(--before-review\); the close checks it/);
  assert.doesNotMatch(r.out, /FAIL review/);

  const pre = verify("--stamped", "--before-review");
  assert.equal(pre.rc, 0, `the checks cover this content: ${pre.out}`);

  const land = verify("--stamped");
  assert.equal(land.rc, 1, `the landing still needs the review: ${land.out}`);
  assert.match(land.out, /review/);
});

test("the close's own run carries what the before-review run passed", () => {
  const r = verify();
  assert.match(r.out, /^ok \.agents\/skills\/sa \(passed in the last run; nothing changed since reaches it\)$/m);
  assert.equal(runs(), 1, "the suite did not run again");
  assert.equal(r.rc, 1, "with no review the close's run still fails");
  assert.match(r.out, /FAIL review/);
  // That failed run leaves no pass for the next stamp to read; a new
  // before-review run carries the folder and passes in seconds.
  assert.equal(verify("--stamped", "--before-review").rc, 1);
  const again = verify("--before-review");
  assert.equal(again.rc, 0, again.out);
  assert.equal(runs(), 1, "carried, not run");
});

test("git's merge scratch file never undoes the before-review run; a real new file does", () => {
  const scratch = join(WT, ".merge_file_67RGsD");
  writeFileSync(scratch, "ours\n");
  const added = verify("--stamped", "--before-review");
  assert.equal(added.rc, 0, `one added after the pass: ${added.out}`);
  assert.equal(verify("--before-review").rc, 0);
  rmSync(scratch);
  const gone = verify("--stamped", "--before-review");
  assert.equal(gone.rc, 0, `one present at the pass and then gone: ${gone.out}`);
  writeFileSync(scratch, "ours\n");
  put(WT, ".agents/skills/sa/new.ts", "export const n = 1;\n");
  const real = verify("--stamped", "--before-review");
  assert.equal(real.rc, 1, real.out);
  assert.match(real.out, /\.agents\/skills\/sa\/new\.ts/);
  assert.doesNotMatch(real.out, /merge_file_/);
  rmSync(scratch);
  rmSync(join(WT, ".agents/skills/sa/new.ts"));
});

test("an edit after the before-review run is not covered", () => {
  appendFileSync(join(WT, ".agents/skills/sa/scratch.ts"), "export const t = 2;\n");
  const r = verify("--stamped", "--before-review");
  assert.equal(r.rc, 1, r.out);
  assert.match(r.out, /changed since verify passed: \.agents\/skills\/sa\/scratch\.ts/);
});

test("a red suite fails the before-review run and its stamp", () => {
  put(WT, ".agents/skills/sb/red.test.sh", "#!/usr/bin/env bash\nexit 1\n");
  const r = verify("--before-review");
  assert.equal(r.rc, 1, r.out);
  assert.match(r.out, /^FAIL \.agents\/skills\/sb /m);
  const s = verify("--stamped", "--before-review");
  assert.equal(s.rc, 1, s.out);
  assert.match(s.out, /the last run failed/);
  rmSync(join(WT, ".agents/skills/sb"), { recursive: true, force: true });
});

test("a merge of main after the before-review run is not covered", () => {
  const r = verify("--before-review");
  assert.equal(r.rc, 0, r.out);
  assert.equal(verify("--stamped", "--before-review").rc, 0);
  // Another session's change lands on main and the thread merges it: the
  // thread's own files are unchanged, but the code they run with is not.
  put(SHARED, ".agents/skills/sa/upstream.ts", "export const u = 1;\n");
  git("-C", SHARED, "add", "-A");
  git("-C", SHARED, "commit", "-q", "-m", "upstream");
  git("-C", SHARED, "push", "-q", "origin", "main");
  git("-C", WT, "add", "-A");
  git("-C", WT, "commit", "-q", "-m", "the thread's work");
  const moved = verify("--stamped", "--before-review");
  assert.equal(moved.rc, 1, `a commit alone moves HEAD: ${moved.out}`);
  assert.match(moved.out, /HEAD moved since verify passed/);
  assert.equal(verify("--before-review").rc, 0);
  assert.equal(verify("--stamped", "--before-review").rc, 0);
  git("-C", WT, "fetch", "-q", "origin", "main");
  git("-C", WT, "merge", "-q", "--no-edit", "origin/main");
  const merged = verify("--stamped", "--before-review");
  assert.equal(merged.rc, 1, merged.out);
  assert.match(merged.out, /HEAD moved since verify passed/);
});

test("a sibling worktree whose HEAD moved is not covered, though it changed nothing", () => {
  // A product repo the thread registered and left clean; its tests can read
  // what the workbench worktree changed (verify's pass 1c).
  const origin2 = join(TMP, "origin2.git");
  const shared2 = join(TMP, "product");
  const wt2 = join(TMP, "productwt");
  git("init", "-q", "--bare", "-b", "main", origin2);
  git("init", "-q", "-b", "main", shared2);
  git("-C", shared2, "config", "user.email", "t@example.com");
  git("-C", shared2, "config", "user.name", "tester");
  put(shared2, "README.md", "product\n");
  git("-C", shared2, "add", "-A");
  git("-C", shared2, "commit", "-q", "-m", "seed");
  git("-C", shared2, "remote", "add", "origin", origin2);
  git("-C", shared2, "push", "-q", "-u", "origin", "main");
  git("-C", shared2, "worktree", "add", "-q", "-b", "t3code/product", wt2, "main");
  const ledger = join(STATE, "worktrees");
  const rows = readFileSync(ledger, "utf8");
  writeFileSync(ledger, `${rows}${wt2}\t${shared2}\tt3code/product\n`);
  try {
    assert.equal(verify("--before-review").rc, 0);
    assert.equal(verify("--stamped", "--before-review").rc, 0);
    put(shared2, "tests/contract.test.ts", "export {};\n");
    git("-C", shared2, "add", "-A");
    git("-C", shared2, "commit", "-q", "-m", "a contract test");
    git("-C", shared2, "push", "-q", "origin", "main");
    git("-C", wt2, "fetch", "-q", "origin", "main");
    git("-C", wt2, "merge", "-q", "--ff-only", "origin/main");
    const r = verify("--stamped", "--before-review");
    assert.equal(r.rc, 1, r.out);
    assert.match(r.out, new RegExp(`${wt2}: HEAD moved since verify passed`));
    // An edit there that passes, then is put back without a commit: the repo
    // reads clean again, but what passed was the edit.
    put(wt2, "tests/contract.test.ts", "export const relaxed = 1;\n");
    assert.equal(verify("--before-review").rc, 0);
    git("-C", wt2, "checkout", "--", "tests/contract.test.ts");
    const reverted = verify("--stamped", "--before-review");
    assert.equal(reverted.rc, 1, reverted.out);
    assert.match(reverted.out, new RegExp(`${wt2}: changed since verify passed: tests/contract\\.test\\.ts`));
  } finally {
    writeFileSync(ledger, rows);
  }
});

test("a shared checkout whose tests read what the thread changed, moved since, is not covered", () => {
  // Pass 1c runs other repos' tests that read what the thread changed from
  // their shared checkouts, never carried; a commit there after the run can
  // break the close's run of them. A checkout whose tests read nothing the
  // thread changed is not kept: deploys move them all day.
  const root = join(TMP, "code");
  const seed = (name: string, files: Record<string, string>): string => {
    const dir = join(root, name);
    git("init", "-q", "-b", "main", dir);
    git("-C", dir, "config", "user.email", "t@example.com");
    git("-C", dir, "config", "user.name", "tester");
    for (const [rel, text] of Object.entries(files)) put(dir, rel, text);
    git("-C", dir, "add", "-A");
    git("-C", dir, "commit", "-q", "-m", "seed");
    return dir;
  };
  const reads = (n: number): string => `import { test } from "node:test";
function siblingFile(repo: string, path: string): string {
  return \`\${repo}/\${path}\`;
}
export const READS = siblingFile("workbench", ".agents/skills/sa/scratch.ts");
test("reads the workbench's file ${n}", () => {});
`;
  const reader = seed("reader", { "tests/reads.test.ts": reads(1) });
  const other = seed("other", { "README.md": "other\n" });
  // A repository with no commit yet reads the same until it gets one.
  git("init", "-q", "-b", "main", join(root, "empty"));
  const withRoot = (...args: string[]): Run => {
    const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], {
      encoding: "utf8",
      env: { ...ENV, VERIFY_CODE_ROOT: root },
      cwd: WT,
      timeout: CHILD_LIMIT_MS,
    });
    return { out: `${r.stdout ?? ""}${r.stderr ?? ""}`.replace(/\n+$/, ""), rc: r.status };
  };
  const ran = withRoot("--before-review");
  assert.equal(ran.rc, 0, ran.out);
  assert.match(ran.out, /^ok reader \(/m);
  const still = withRoot("--stamped", "--before-review");
  assert.equal(still.rc, 0, still.out);
  // A record from before the checkouts were kept cannot say they did not move.
  const RECORD = join(STATE, "verified");
  const kept = readFileSync(RECORD, "utf8");
  const { siblings: _, ...older } = JSON.parse(kept);
  writeFileSync(RECORD, `${JSON.stringify(older)}\n`);
  const old = withRoot("--stamped", "--before-review");
  assert.equal(old.rc, 1, old.out);
  assert.match(old.out, /the last run kept no shared checkouts — run verify\.ts --before-review again/);
  writeFileSync(RECORD, kept);
  // A deploy moves a checkout whose tests read nothing the thread changed.
  put(other, "README.md", "other, deployed\n");
  git("-C", other, "commit", "-q", "-am", "deployed");
  const unrelated = withRoot("--stamped", "--before-review");
  assert.equal(unrelated.rc, 0, unrelated.out);
  // The same checkout then gains a test that reads what the thread changed.
  put(other, "tests/reads.test.ts", reads(3));
  git("-C", other, "add", "-A");
  git("-C", other, "commit", "-q", "-m", "a new contract test");
  const newReader = withRoot("--stamped", "--before-review");
  assert.equal(newReader.rc, 1, newReader.out);
  assert.match(
    newReader.out,
    new RegExp(`${other}: moved since verify passed, and its tests read what this thread changed`),
  );
  assert.equal(withRoot("--before-review").rc, 0);
  assert.equal(withRoot("--stamped", "--before-review").rc, 0);
  // The reader's own test changes.
  put(reader, "tests/reads.test.ts", reads(2));
  git("-C", reader, "commit", "-q", "-am", "a changed contract test");
  const r = withRoot("--stamped", "--before-review");
  assert.equal(r.rc, 1, r.out);
  assert.match(r.out, new RegExp(`${reader}: moved since verify passed`));
  assert.equal(withRoot("--before-review").rc, 0);
  // A repository cloned after that run holds a test the run never saw.
  const cloned = seed("cloned", { "tests/reads.test.ts": reads(4) });
  const late = withRoot("--stamped", "--before-review");
  assert.equal(late.rc, 1, late.out);
  assert.match(late.out, new RegExp(`${cloned}: new since verify passed, and its tests read what this thread changed`));
  assert.equal(withRoot("--before-review").rc, 0);
  seed("cloned-unrelated", { "README.md": "nothing here\n" });
  assert.equal(withRoot("--stamped", "--before-review").rc, 0);
});

test("a shared checkout whose tests cannot be searched fails the run", () => {
  const root = join(TMP, "unsearchable-code");
  const dir = join(root, "broken");
  git("init", "-q", "-b", "main", dir);
  const bin = join(TMP, "unsearchable-bin");
  const real = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  put(
    bin,
    "git",
    `#!/usr/bin/env bash
if [[ " $* " == *" ${dir} grep "* ]]; then echo "fatal: grep broke" >&2; exit 128; fi
exec "${real}" "$@"
`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, "--before-review"], {
    encoding: "utf8",
    env: { ...ENV, VERIFY_CODE_ROOT: root, PATH: `${bin}:${process.env.PATH ?? ""}` },
    cwd: WT,
    timeout: CHILD_LIMIT_MS,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 1, out);
  assert.match(out, /^FAIL broken — could not search its tests for the sibling files they read: fatal: grep broke$/m);
});

test("the worktree under review must be one the ledger holds", () => {
  const ledger = join(STATE, "worktrees");
  const rows = readFileSync(ledger, "utf8");
  try {
    // A ledger emptied by a handoff, or one holding another worktree.
    for (const text of ["", `${join(TMP, "elsewhere")}\t${join(TMP, "elsewhere")}\tx\n`]) {
      writeFileSync(ledger, text);
      const r = verify("--stamped", "--before-review");
      assert.equal(r.rc, 1, `${JSON.stringify(text)}: ${r.out}`);
      assert.match(r.out, new RegExp(`${WT} is not in this thread's ledger`));
    }
    // And with no record at all, though nothing in the empty ledger changed.
    writeFileSync(ledger, "");
    const RECORD = join(STATE, "verified");
    const kept = readFileSync(RECORD, "utf8");
    rmSync(RECORD);
    try {
      const r = verify("--stamped", "--before-review");
      assert.equal(r.rc, 1, r.out);
      assert.match(r.out, new RegExp(`${WT} is not in this thread's ledger`));
    } finally {
      writeFileSync(RECORD, kept);
    }
  } finally {
    writeFileSync(ledger, rows);
  }
  assert.equal(verify("--before-review").rc, 0);
  assert.equal(verify("--stamped", "--before-review").rc, 0);
});

test("a thread with no ledger has no before-review pass", () => {
  const tid = "eeeeeeee-1111-2222-3333-131813181399";
  const env = { ...ENV, WORKBENCH_THREAD_ID: tid };
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], {
      encoding: "utf8",
      env,
      cwd: WT,
      timeout: CHILD_LIMIT_MS,
    });
  const r = run("--stamped", "--before-review");
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(`${r.stdout}${r.stderr}`, /verify has not run in this thread/);
  // A run that could register no worktree (here T3 has no record of this
  // thread) checked nothing, so it is still no pass for the last review.
  run("--before-review");
  const after = run("--stamped", "--before-review");
  assert.equal(after.status, 1, `${after.stdout}${after.stderr}`);
  // The landing's stamp is unchanged: land.ts seeds the ledger before it asks.
  assert.equal(run("--stamped").status, 0);
});

test("an unknown or repeated option is a usage error", () => {
  for (const args of [["--before-review", "--before-review"], ["--bogus"], ["--stamped", "--stamped"]]) {
    const r = verify(...args);
    assert.equal(r.rc, 2, `${args.join(" ")}: ${r.out}`);
    assert.match(r.out, /usage: verify\.ts \[--stamped\] \[--before-review\]/);
  }
});

test("a shared checkout that gains a reader while its tests are searched is searched again before the review", () => {
  const root = join(TMP, "racing-code");
  const dir = join(root, "racer");
  git("init", "-q", "-b", "main", dir);
  git("-C", dir, "config", "user.email", "t@example.com");
  git("-C", dir, "config", "user.name", "tester");
  put(dir, "README.md", "racer\n");
  git("-C", dir, "add", "-A");
  git("-C", dir, "commit", "-q", "-m", "seed");
  put(
    TMP,
    "reads.txt",
    'const siblingFile = (r: string, p: string) => r + p;\nexport const READS = siblingFile("workbench", ".agents/skills/sa/scratch.ts");\n',
  );
  // git, with one commit landing in the checkout right after the first search of it.
  const bin = join(TMP, "racing-bin");
  const real = spawnSync("bash", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  put(
    bin,
    "git",
    `#!/usr/bin/env bash
"${real}" "$@"; rc=$?
if [[ " $* " == *" ${dir} grep "* && ! -e "${dir}/tests/reads.test.ts" ]]; then
  mkdir -p "${dir}/tests"; cp "${TMP}/reads.txt" "${dir}/tests/reads.test.ts"
  "${real}" -C "${dir}" add -A; "${real}" -C "${dir}" commit -q -m "a reader"
fi
exit $rc
`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const run = (path: string, ...args: string[]): Run => {
    const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], {
      encoding: "utf8",
      env: { ...ENV, VERIFY_CODE_ROOT: root, PATH: path },
      cwd: WT,
      timeout: CHILD_LIMIT_MS,
    });
    return { out: `${r.stdout ?? ""}${r.stderr ?? ""}`, rc: r.status };
  };
  const PATH = process.env.PATH ?? "";
  const ran = run(`${bin}:${PATH}`, "--before-review");
  assert.equal(ran.rc, 0, ran.out);
  assert.ok(existsSync(join(dir, "tests/reads.test.ts")), "the reader landed during the run");
  const stamp = run(PATH, "--stamped", "--before-review");
  assert.equal(stamp.rc, 1, stamp.out);
  assert.match(stamp.out, /racer: moved since verify passed, and its tests read what this thread changed/);
});

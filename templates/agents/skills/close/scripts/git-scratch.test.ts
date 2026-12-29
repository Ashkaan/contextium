// git-scratch.test.ts — git's own merge scratch files are left out of what a
// review, a snapshot and a close read, and nothing else is.
//
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/git-scratch.test.ts
//
// Fixtures are real git repos under a temp dir. The first case runs a real
// `git merge`: it is the one that fails when git changes its scratch name.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { NO_SCRATCH_LS, scratchLeft, stageAll } from "./git-scratch.ts";

const TMP = mkdtempSync(join(tmpdir(), "git-scratch-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const LIST = ["ls-files", "-z", "--others", "--exclude-standard"];

function git(dir: string, args: string[], index?: string): string {
  const env = index ? { ...process.env, GIT_INDEX_FILE: index } : process.env;
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
const names = (z: string): string[] =>
  z
    .split("\0")
    .filter((p) => p !== "")
    .sort();
function put(dir: string, path: string, text = `${path}\n`): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}
function repo(name: string, files: string[] = []): string {
  const d = join(TMP, name);
  mkdirSync(d, { recursive: true });
  git(d, ["init", "-q", "-b", "main", "."]);
  git(d, ["config", "user.email", "t@t"]);
  git(d, ["config", "user.name", "t"]);
  for (const f of files) put(d, f);
  if (files.length > 0) {
    git(d, ["add", "-A", "--force"]);
    git(d, ["commit", "-qm", "init"]);
  }
  return d;
}
let made = 0;
/** A temp index at HEAD's tree (empty in a repo with no commit), as every snapshot begins. */
function headIndex(d: string): string {
  const idx = join(TMP, `index-${++made}`);
  const has = spawnSync("git", ["-C", d, "rev-parse", "-q", "--verify", "HEAD"]).status === 0;
  git(d, ["read-tree", has ? "HEAD" : "--empty"], idx);
  return idx;
}
const tree = (d: string, idx: string): string => git(d, ["write-tree"], idx).trim();

test("a real merge: its driver sees git's scratch files in the plain listing and none with NO_SCRATCH_LS", () => {
  const d = repo("merge", ["f"]);
  put(d, ".gitattributes", "f merge=probe\n");
  const q = (a: string[]) => a.map((s) => `'${s}'`).join(" ");
  const driver = join(TMP, "driver.sh");
  writeFileSync(
    driver,
    `git ${q(LIST)} >'${TMP}/plain'\ngit ${q([...LIST, ...NO_SCRATCH_LS])} >'${TMP}/filtered'\nexit 0\n`,
  );
  git(d, ["config", "merge.probe.driver", `sh '${driver}' %O %A %B`]);
  git(d, ["add", "-A"]);
  git(d, ["commit", "-qm", "attributes"]);
  git(d, ["checkout", "-qb", "side"]);
  put(d, "f", "side\n");
  git(d, ["commit", "-qam", "side"]);
  git(d, ["checkout", "-q", "main"]);
  put(d, "f", "main\n");
  git(d, ["commit", "-qam", "main"]);
  put(d, "real-new.ts");
  git(d, ["merge", "-q", "--no-edit", "side"]);
  const plain = names(readFileSync(join(TMP, "plain"), "utf8"));
  assert.ok(plain.length > 1, `git wrote no scratch file at the root: ${plain.join(" ")}`);
  assert.ok(plain.includes("real-new.ts"));
  assert.deepEqual(names(readFileSync(join(TMP, "filtered"), "utf8")), ["real-new.ts"]);
});

/** Every near name beside one scratch file; returns the paths a snapshot must hold as changed. */
function crowded(name: string): { d: string; changed: string[] } {
  const d = repo(name, ["keep.ts", "gone.ts", "sub/keep.ts", ".merge_file_TRACKD", ".merge_file_DELETD"]);
  put(d, ".gitignore", ".merge_file_IGNORD\n");
  git(d, ["add", ".gitignore"]);
  git(d, ["commit", "-qm", "ignore"]);
  rmSync(join(d, "gone.ts"));
  rmSync(join(d, ".merge_file_DELETD"));
  put(d, ".merge_file_TRACKD", "edited\n");
  put(d, ".merge_file_STAGED", "first\n");
  put(d, ".merge_file_VANISH");
  put(d, ".merge_file_IGNORD");
  git(d, ["add", "--force", ".merge_file_STAGED", ".merge_file_VANISH", ".merge_file_IGNORD"]);
  put(d, ".merge_file_STAGED", "second\n");
  rmSync(join(d, ".merge_file_VANISH"));
  for (const f of ["new.ts", "sub/new.ts", ".merge_file_Dir123/new.ts", "d/.merge_file_Ab12Cd"]) put(d, f);
  for (const f of [".merge_file_longer_name", ".merge_file_abc", ".merge_file_67RGsD"]) put(d, f);
  const changed = [
    "gone.ts",
    ".merge_file_DELETD",
    ".merge_file_TRACKD",
    ".merge_file_STAGED",
    ".merge_file_IGNORD",
    "new.ts",
    "sub/new.ts",
    ".merge_file_Dir123/new.ts",
    "d/.merge_file_Ab12Cd",
    ".merge_file_longer_name",
    ".merge_file_abc",
  ].sort();
  return { d, changed };
}
const stagedIn = (d: string, idx: string): string[] =>
  names(git(d, ["diff", "-z", "--cached", "--no-renames", "--name-only", "HEAD"], idx));

test("stageAll leaves out the scratch file alone, keeps every near name, and agrees with the listing", () => {
  const { d, changed } = crowded("near");
  const before = git(d, ["ls-files", "-s"]);
  const idx = headIndex(d);
  assert.equal(stageAll(d, { index: idx }), true);
  assert.deepEqual(stagedIn(d, idx), changed);
  for (const p of changed.filter((c) => existsSync(join(d, c))))
    assert.equal(git(d, ["show", `:${p}`], idx), readFileSync(join(d, p), "utf8"), `${p} holds its current bytes`);
  assert.equal(git(d, ["ls-files", "-s"]), before, "the real index is untouched");
  const listed = names(
    git(d, ["diff", "-z", "--no-renames", "--name-only", "HEAD"]) + git(d, [...LIST, ...NO_SCRATCH_LS]),
  );
  assert.deepEqual(
    listed.filter((p) => p !== ".merge_file_VANISH"),
    changed,
    "the listing and the snapshot name the same paths",
  );
});

test("stageAll on the real index leaves the scratch file untracked", () => {
  const { d, changed } = crowded("real-index");
  assert.equal(stageAll(d), true);
  assert.deepEqual(names(git(d, ["diff", "-z", "--cached", "--no-renames", "--name-only", "HEAD"])), changed);
  assert.deepEqual(scratchLeft(d), [".merge_file_67RGsD"]);
});

test("a staged file replaced by a folder is staged as the folder git would stage, its ignored files left out", () => {
  const d = repo("replaced", ["keep.ts"]);
  put(d, ".gitignore", "private.env\n");
  put(d, ".merge_file_ABC123");
  git(d, ["add", ".gitignore", ".merge_file_ABC123"]);
  rmSync(join(d, ".merge_file_ABC123"));
  put(d, ".merge_file_ABC123/private.env");
  put(d, ".merge_file_ABC123/new.ts");
  const idx = headIndex(d);
  assert.equal(stageAll(d, { index: idx }), true);
  assert.deepEqual(stagedIn(d, idx), [".gitignore", ".merge_file_ABC123/new.ts"]);
});

test("a stage that fails on the real index leaves what was staged as it was", () => {
  const d = repo("failed-real", ["a.ts"]);
  put(d, "a.ts", "staged version\n");
  git(d, ["add", "a.ts"]);
  put(d, "a.ts", "later edit\n");
  put(d, "unreadable.ts");
  chmodSync(join(d, "unreadable.ts"), 0o000);
  assert.equal(stageAll(d), false);
  assert.equal(git(d, ["show", ":a.ts"]), "staged version\n");
});

test("from a subfolder the whole tree is staged", () => {
  const { d, changed } = crowded("subfolder");
  const idx = headIndex(d);
  assert.equal(stageAll(join(d, "sub"), { index: idx }), true);
  assert.deepEqual(stagedIn(d, idx), changed);
  assert.equal(git(d, ["show", ":.merge_file_STAGED"], idx), "second\n", "a root file staged by name, from below it");
});

test("an empty repo, and one holding only a scratch file, give the empty tree", () => {
  const d = repo("empty");
  const a = headIndex(d);
  assert.equal(stageAll(d, { index: a }), true);
  assert.equal(tree(d, a), EMPTY_TREE);
  put(d, ".merge_file_67RGsD");
  const b = headIndex(d);
  assert.equal(stageAll(d, { index: b }), true);
  assert.equal(tree(d, b), EMPTY_TREE);
  assert.deepEqual(names(git(d, [...LIST, ...NO_SCRATCH_LS])), []);
});

test("an extra exclude is honored, for new and tracked files, and when it leaves nothing tracked", () => {
  const d = repo("exclude", ["spec/a.md"]);
  const spec = ":(top,exclude,literal)spec";
  put(d, "spec/a.md", "edited\n");
  put(d, "spec/new.md");
  put(d, ".merge_file_67RGsD");
  const only = headIndex(d);
  assert.equal(stageAll(d, { index: only, exclude: [spec] }), true, "every tracked file is excluded");
  assert.equal(tree(d, only), git(d, ["rev-parse", "HEAD^{tree}"]).trim());
  put(d, "new.ts");
  const idx = headIndex(d);
  assert.equal(stageAll(d, { index: idx, exclude: [spec] }), true);
  assert.deepEqual(stagedIn(d, idx), ["new.ts"]);
});

test("scratchLeft names each leftover, an ignored one too, and nothing else", () => {
  const d = repo("left", ["a.ts", ".merge_file_TRACKD"]);
  for (const f of ["d/.merge_file_Ab12Cd", ".merge_file_longer_name", ".merge_file_abc", ".merge_file_Dir123/new.ts"])
    put(d, f);
  git(d, ["init", "-q", ".merge_file_Repo12"]);
  assert.deepEqual(scratchLeft(d), []);
  put(d, ".merge_file_67RGsD");
  assert.deepEqual(scratchLeft(d), [".merge_file_67RGsD"]);
  put(d, ".gitignore", ".merge_file_*\n");
  put(d, ".merge_file_GgAxCQ");
  put(d, ".merge_file_uCghmf");
  assert.deepEqual(scratchLeft(d), [".merge_file_67RGsD", ".merge_file_GgAxCQ", ".merge_file_uCghmf"]);
  const plain = join(TMP, "not-a-repo");
  mkdirSync(plain);
  assert.equal(scratchLeft(plain), null);
});

test("any one git step failing makes stageAll false", () => {
  const { d } = crowded("failing");
  const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  const bin = join(TMP, "bin");
  mkdirSync(bin);
  const calls = join(TMP, "calls");
  // Counts the calls and fails the one FAIL_CALL names.
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\necho "$*" >>'${calls}'\n[ "$(wc -l <'${calls}')" -eq "$FAIL_CALL" ] && exit 1\nexec '${real}' "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const indexes = Array.from({ length: 9 }, () => headIndex(d));
  const PATH = process.env.PATH;
  const attempt = (n: number): { ok: boolean; seen: string[] } => {
    rmSync(calls, { force: true });
    process.env.PATH = `${bin}:${PATH}`;
    process.env.FAIL_CALL = String(n);
    try {
      const ok = stageAll(d, { index: indexes[n] });
      return { ok, seen: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
    } finally {
      process.env.PATH = PATH;
      delete process.env.FAIL_CALL;
    }
  };
  const whole = attempt(0);
  assert.equal(whole.ok, true);
  assert.equal(whole.seen.filter((c) => / add /.test(c)).length, 3, whole.seen.join("\n"));
  for (let n = 1; n <= whole.seen.length; n++) {
    const r = attempt(n);
    assert.equal(r.ok, false, `failed: ${whole.seen[n - 1]}`);
    assert.equal(r.seen.length, n, "nothing runs after the failed step");
  }
});

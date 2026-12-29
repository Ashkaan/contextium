// e2e-record.test.ts — the walk recorder, run as a program on scratch git repos.
// Never imported: every case spawns the script the way /implement and
// validate.ts do.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "e2e-record.ts");
const TMP = mkdtempSync(join(tmpdir(), "e2e-record-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

let seq = 0;
const SPEC_REL = "projects/x/specs/001-x";

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** A committed repo with src.txt and a spec folder whose tasks.md holds `walk` (lines inside the block). */
function scratch(walk: string[] | null, extra = ""): { repo: string; spec: string } {
  const repo = join(TMP, `repo-${++seq}`);
  mkdirSync(join(repo, SPEC_REL), { recursive: true });
  git(repo, "init", "-q", ".");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "src.txt"), "one\n");
  const block = walk === null ? "" : ["```e2e-walk", ...walk, "```", ""].join("\n");
  writeFileSync(join(repo, SPEC_REL, "tasks.md"), `# Tasks\n\n${block}${extra}`);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "seed");
  return { repo, spec: join(repo, SPEC_REL) };
}

function rec(mode: string, repo: string, spec: string, ...args: string[]) {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, mode, "--spec", spec, "--repo", repo, ...args], {
    encoding: "utf8",
    cwd: repo,
  });
  return { rc: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
}
const record = (spec: string, id: string) => JSON.parse(readFileSync(join(spec, "evidence/e2e", `${id}.json`), "utf8"));
const treeOf = (repo: string, spec: string) => rec("tree", repo, spec).out.trim();

test("(a) run on a passing step exits 0 and records exit 0 on the current tree", () => {
  const { repo, spec } = scratch(["ok | command | echo hello"]);
  const r = rec("run", repo, spec, "ok");
  assert.equal(r.rc, 0, r.all);
  assert.ok(r.out.includes("hello"), r.all);
  const j = record(spec, "ok");
  assert.equal(j.exit, 0);
  assert.equal(j.kind, "command");
  assert.equal(j.body, "echo hello");
  assert.equal(j.tree, treeOf(repo, spec));
  assert.match(j.tree, /^[0-9a-f]{40}$/);
  assert.ok(j.output.includes("hello"));
  assert.equal(j.truncated, false);
  assert.ok(j.startedAt && j.finishedAt && j.cwd);
  assert.equal(rec("check", repo, spec).rc, 0);
});

test("(b) a step exiting 3 is recorded, run exits 3, and check names the exit", () => {
  const { repo, spec } = scratch(["bad | command | exit 3"]);
  const r = rec("run", repo, spec, "bad");
  assert.equal(r.rc, 3, r.all);
  assert.equal(record(spec, "bad").exit, 3);
  const c = rec("check", repo, spec);
  assert.equal(c.rc, 1, c.all);
  assert.ok(c.out.includes("FAIL: e2e bad (last run exited 3)"), c.all);
});

test("(c) an unknown id exits 2", () => {
  const { repo, spec } = scratch(["ok | command | true"]);
  const r = rec("run", repo, spec, "nope");
  assert.equal(r.rc, 2, r.all);
  assert.match(r.err, /no step "nope"/);
});

test("(d) start and capture refuse every unproven capture, and accept a fresh one", async (t) => {
  const walk = ["shot | evidence | the page shows four tiles"];
  const capDir = join(TMP, `cap-${++seq}`);
  mkdirSync(capDir);

  await t.test("start on a path that already exists → 2", () => {
    const { repo, spec } = scratch(walk);
    const f = join(capDir, "exists.png");
    writeFileSync(f, "x");
    const r = rec("start", repo, spec, "shot", "--file", f);
    assert.equal(r.rc, 2, r.all);
    assert.match(r.err, /already exists/);
  });
  await t.test("start on a path inside the spec folder → 2", () => {
    const { repo, spec } = scratch(walk);
    const r = rec("start", repo, spec, "shot", "--file", join(spec, "evidence/e2e/shot.start.json"));
    assert.equal(r.rc, 2, r.all);
    assert.match(r.err, /inside the spec folder/);
  });
  const started = () => {
    const { repo, spec } = scratch(walk);
    const f = join(capDir, `s-${++seq}.png`);
    const s = rec("start", repo, spec, "shot", "--file", f);
    assert.equal(s.rc, 0, s.all);
    return { repo, spec, f };
  };
  await t.test("capture without --saw → 2", () => {
    const { repo, spec, f } = started();
    writeFileSync(f, "png");
    assert.equal(rec("capture", repo, spec, "shot", "--file", f).rc, 2);
  });
  await t.test("capture with an empty --saw → 2", () => {
    const { repo, spec, f } = started();
    writeFileSync(f, "png");
    assert.equal(rec("capture", repo, spec, "shot", "--file", f, "--saw", "  ").rc, 2);
  });
  await t.test("capture of a missing --file → 2", () => {
    const { repo, spec, f } = started();
    const r = rec("capture", repo, spec, "shot", "--file", f, "--saw", "four tiles");
    assert.equal(r.rc, 2, r.all);
    assert.match(r.err, /does not exist/);
  });
  await t.test("capture with no start first → 2", () => {
    const { repo, spec } = scratch(walk);
    const f = join(capDir, `nostart-${++seq}.png`);
    writeFileSync(f, "png");
    const r = rec("capture", repo, spec, "shot", "--file", f, "--saw", "four tiles");
    assert.equal(r.rc, 2, r.all);
    assert.match(r.err, /no start record/);
  });
  await t.test("capture of a path other than the one started → 2", () => {
    const { repo, spec, f } = started();
    writeFileSync(f, "png");
    const other = join(capDir, `other-${++seq}.png`);
    writeFileSync(other, "png");
    const r = rec("capture", repo, spec, "shot", "--file", other, "--saw", "four tiles");
    assert.equal(r.rc, 2, r.all);
    assert.match(r.err, /not the path started/);
  });
  await t.test("capture of a file last modified before the start → 2", () => {
    const { repo, spec, f } = started();
    writeFileSync(f, "png");
    const old = new Date(Date.now() - 3600_000);
    utimesSync(f, old, old);
    const r = rec("capture", repo, spec, "shot", "--file", f, "--saw", "four tiles");
    assert.equal(r.rc, 2, r.all);
    assert.match(r.err, /modified before/);
  });
  await t.test("capture after a source edit since the start → 2", () => {
    const { repo, spec, f } = started();
    writeFileSync(join(repo, "src.txt"), "two\n");
    writeFileSync(f, "png");
    const r = rec("capture", repo, spec, "shot", "--file", f, "--saw", "four tiles");
    assert.equal(r.rc, 2, r.all);
    assert.match(r.err, /tree moved/);
  });
  await t.test("a re-walk whose fresh capture is byte-identical to the earlier one passes", () => {
    const { repo, spec, f } = started();
    writeFileSync(f, "same bytes");
    assert.equal(rec("capture", repo, spec, "shot", "--file", f, "--saw", "four tiles").rc, 0);
    unlinkSync(f);
    assert.equal(rec("start", repo, spec, "shot", "--file", f).rc, 0);
    writeFileSync(f, "same bytes");
    const r = rec("capture", repo, spec, "shot", "--file", f, "--saw", "four tiles");
    assert.equal(r.rc, 0, r.all);
    assert.equal(rec("check", repo, spec).rc, 0);
  });
  await t.test("a .json capture lands at <id>.capture.json and its receipt at <id>.json, both intact", () => {
    const { repo, spec } = scratch(["api-shape | evidence | the reply has an id"]);
    const f = join(capDir, `resp-${++seq}.json`);
    assert.equal(rec("start", repo, spec, "api-shape", "--file", f).rc, 0);
    writeFileSync(f, '{"id":7}\n');
    const r = rec("capture", repo, spec, "api-shape", "--file", f, "--saw", "an id of 7");
    assert.equal(r.rc, 0, r.all);
    assert.equal(readFileSync(join(spec, "evidence/e2e/api-shape.capture.json"), "utf8"), '{"id":7}\n');
    const j = record(spec, "api-shape");
    assert.equal(j.file, "evidence/e2e/api-shape.capture.json");
    assert.equal(j.saw, "an id of 7");
    assert.match(j.sha, /^[0-9a-f]{64}$/);
    assert.equal(rec("check", repo, spec).rc, 0);
  });
});

test("(e) run on an evidence step and capture on a command step exit 2", () => {
  const { repo, spec } = scratch(["shot | evidence | a page", "ok | command | true"]);
  assert.equal(rec("run", repo, spec, "shot").rc, 2);
  const f = join(TMP, `e-${++seq}.png`);
  writeFileSync(f, "x");
  assert.equal(rec("capture", repo, spec, "ok", "--file", f, "--saw", "x").rc, 2);
  assert.equal(rec("start", repo, spec, "ok", "--file", join(TMP, `e-${++seq}.png`)).rc, 2);
});

test("(f) a source edit outside the spec folder makes every record stale, naming both trees", () => {
  const { repo, spec } = scratch(["one | command | true", "two | command | true"]);
  assert.equal(rec("run", repo, spec, "one").rc, 0);
  assert.equal(rec("run", repo, spec, "two").rc, 0);
  const before = treeOf(repo, spec);
  writeFileSync(join(repo, "src.txt"), "changed\n");
  const now = treeOf(repo, spec);
  assert.notEqual(before, now);
  const c = rec("check", repo, spec);
  assert.equal(c.rc, 1, c.all);
  for (const id of ["one", "two"])
    assert.ok(
      c.out.includes(`FAIL: e2e ${id} (recorded on ${before.slice(0, 12)}, the tree is now ${now.slice(0, 12)})`),
      c.all,
    );
});

test("(g) an edit inside the spec folder, then committing it, never makes a record stale", () => {
  const { repo, spec } = scratch(["ok | command | true"]);
  assert.equal(rec("run", repo, spec, "ok").rc, 0);
  writeFileSync(join(spec, "report.md"), "# Report\n");
  assert.equal(rec("check", repo, spec).rc, 0, rec("check", repo, spec).all);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "evidence and report");
  const c = rec("check", repo, spec);
  assert.equal(c.rc, 0, c.all);
});

test("(g2) git's merge scratch file never makes a record stale; a real new file beside it does", () => {
  const { repo, spec } = scratch(["ok | command | true"]);
  assert.equal(rec("run", repo, spec, "ok").rc, 0);
  writeFileSync(join(repo, ".merge_file_67RGsD"), "ours\n");
  const c = rec("check", repo, spec);
  assert.equal(c.rc, 0, c.all);
  writeFileSync(join(repo, "new.txt"), "new\n");
  assert.equal(rec("check", repo, spec).rc, 1);
});

test("(g3) a git that fails to stage the tree leaves no record current", () => {
  const { repo, spec } = scratch(["ok | command | true"]);
  assert.equal(rec("run", repo, spec, "ok").rc, 0);
  const bin = join(TMP, "failgit");
  mkdirSync(bin, { recursive: true });
  const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" add -A "*) exit 128 ;; esac\nexec '${real}' "$@"\n`, {
    mode: 0o755,
  });
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  try {
    assert.notEqual(rec("check", repo, spec).rc, 0);
  } finally {
    process.env.PATH = PATH;
  }
  assert.equal(rec("check", repo, spec).rc, 0);
});

test("(h) a malformed block is refused at parse, naming the line", async (t) => {
  const cases: [string, string[] | null, string, RegExp][] = [
    ["a line with two fields", ["ok | command"], "", /4: /],
    ["an id outside [a-z0-9-]", ["Bad_Id | command | true"], "", /id "Bad_Id"/],
    ["an unknown kind", ["ok | shell | true"], "", /unknown kind "shell"/],
    ["a blank body", ["ok | command |   "], "", /blank field/],
    ["a duplicate id", ["ok | command | true", "ok | command | true"], "", /5: id "ok" is declared twice/],
    ["a second block", ["ok | command | true"], "```e2e-walk\nb | command | true\n```\n", /a second e2e-walk block/],
  ];
  for (const [name, walk, extra, re] of cases)
    await t.test(name, () => {
      const { repo, spec } = scratch(walk, extra);
      const r = rec("check", repo, spec);
      assert.equal(r.rc, 2, r.all);
      assert.match(r.err, re);
    });
  await t.test("an unclosed block", () => {
    const { repo, spec } = scratch(null, "```e2e-walk\nok | command | true\n");
    const r = rec("check", repo, spec);
    assert.equal(r.rc, 2, r.all);
    assert.match(r.err, /never closes/);
  });
});

test("(i) a command piping into grep -q is refused, naming the capture-first fix", () => {
  const { repo, spec } = scratch(["x | command | curl -fsS http://a | grep -q ok"]);
  const r = rec("run", repo, spec, "x");
  assert.equal(r.rc, 2, r.all);
  assert.match(r.err, /capture first/);
});

test("(j) output over 64 KiB keeps the last 64 KiB and says it was truncated", () => {
  const { repo, spec } = scratch(["big | command | head -c 71680 /dev/zero | tr '\\0' a; printf END"]);
  const r = rec("run", repo, spec, "big");
  assert.equal(r.rc, 0, r.err);
  const j = record(spec, "big");
  assert.equal(j.truncated, true);
  assert.equal(j.output.length, 64 * 1024);
  assert.ok(j.output.endsWith("END"));
});

test("(k) --timeout kills the step's whole process group and records 124", () => {
  const { repo, spec } = scratch(["slow | command | sleep 30 & wait"]);
  const t0 = Date.now();
  const r = rec("run", repo, spec, "slow", "--timeout", "1");
  assert.ok(Date.now() - t0 < 15_000, `took ${Date.now() - t0} ms`);
  assert.equal(r.rc, 124, r.all);
  const j = record(spec, "slow");
  assert.equal(j.exit, 124);
  assert.equal(j.timedOut, true);
});

test("(l) no block, an empty block, and a migrated one-smoke-step block", async (t) => {
  await t.test("no block → check 1 naming the fix", () => {
    const { repo, spec } = scratch(null);
    const c = rec("check", repo, spec);
    assert.equal(c.rc, 1, c.all);
    assert.ok(c.out.includes("FAIL: e2e (no e2e-walk block in"), c.all);
    assert.ok(c.out.includes(".agents/skills/implement/scripts/e2e-record.ts"), c.all);
  });
  await t.test("an empty block → check 1, declares no steps", () => {
    const { repo, spec } = scratch([]);
    const c = rec("check", repo, spec);
    assert.equal(c.rc, 1, c.all);
    assert.ok(c.out.includes("FAIL: e2e (the e2e-walk block declares no steps)"), c.all);
  });
  await t.test("one smoke step, recorded → check 0", () => {
    const { repo, spec } = scratch(["smoke | command | test -s src.txt"]);
    assert.equal(rec("run", repo, spec, "smoke").rc, 0);
    const c = rec("check", repo, spec);
    assert.equal(c.rc, 0, c.all);
    assert.ok(c.out.includes("PASS: e2e (1 step(s) recorded on"), c.all);
  });
});

test("(m) a step whose body changed after it was recorded is not the step the spec declares", () => {
  const { repo, spec } = scratch(["ok | command | true"]);
  assert.equal(rec("run", repo, spec, "ok").rc, 0);
  writeFileSync(join(spec, "tasks.md"), "```e2e-walk\nok | command | echo different\n```\n");
  const c = rec("check", repo, spec);
  assert.equal(c.rc, 1, c.all);
  assert.ok(c.out.includes("FAIL: e2e ok (recorded a different step than the spec declares)"), c.all);
});

test("(n) an evidence record whose capture was deleted fails check", () => {
  const { repo, spec } = scratch(["shot | evidence | a page"]);
  const f = join(TMP, `n-${++seq}.png`);
  assert.equal(rec("start", repo, spec, "shot", "--file", f).rc, 0);
  writeFileSync(f, "png");
  assert.equal(rec("capture", repo, spec, "shot", "--file", f, "--saw", "a page").rc, 0);
  unlinkSync(join(spec, "evidence/e2e/shot.capture.png"));
  const c = rec("check", repo, spec);
  assert.equal(c.rc, 1, c.all);
  assert.ok(c.out.includes("FAIL: e2e shot (capture or its saw line is missing)"), c.all);
});

test("(o) a spec folder outside --repo: the tree is the whole working tree", () => {
  const { repo } = scratch(null);
  const outside = join(TMP, `spec-out-${++seq}`);
  mkdirSync(outside);
  writeFileSync(join(outside, "tasks.md"), "```e2e-walk\nok | command | true\n```\n");
  writeFileSync(join(repo, "untracked.txt"), "new\n");
  const idx = join(TMP, `idx-${++seq}`);
  const env = { ...process.env, GIT_INDEX_FILE: idx };
  for (const a of [
    ["read-tree", "HEAD"],
    ["add", "-A"],
  ])
    spawnSync("git", a, { cwd: repo, env });
  const plain = spawnSync("git", ["write-tree"], { cwd: repo, env, encoding: "utf8" }).stdout.trim();
  assert.equal(rec("tree", repo, outside).out.trim(), plain);
  assert.equal(rec("run", repo, outside, "ok").rc, 0);
  assert.ok(existsSync(join(outside, "evidence/e2e/ok.json")));
});

test("(p) --repo that is not a git work tree exits 2", () => {
  const dir = join(TMP, `notgit-${++seq}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "tasks.md"), "```e2e-walk\nok | command | true\n```\n");
  const r = rec("check", dir, dir);
  assert.equal(r.rc, 2, r.all);
  assert.match(r.err, /not a git work tree/);
});

test("usage: no mode, an unknown mode, or no --spec exits 2", () => {
  const { repo, spec } = scratch(["ok | command | true"]);
  assert.equal(rec("bogus", repo, spec).rc, 2);
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, "check", "--repo", repo], { encoding: "utf8" });
  assert.equal(r.status, 2);
  const n = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT], { encoding: "utf8" });
  assert.equal(n.status, 2);
  assert.equal(rec("run", repo, spec, "ok", "--timeout", "zero").rc, 2);
});

// ── review round 1 ──
test("(q) a capture replaced by a directory, or with other bytes, fails check", () => {
  const { repo, spec } = scratch(["shot | evidence | a page"]);
  const f = join(TMP, `q-${++seq}.png`);
  assert.equal(rec("start", repo, spec, "shot", "--file", f).rc, 0);
  writeFileSync(f, "png");
  assert.equal(rec("capture", repo, spec, "shot", "--file", f, "--saw", "a page").rc, 0);
  const cap = join(spec, "evidence/e2e/shot.capture.png");
  writeFileSync(cap, "other bytes");
  let c = rec("check", repo, spec);
  assert.equal(c.rc, 1, c.all);
  assert.ok(c.out.includes("FAIL: e2e shot (capture or its saw line is missing)"), c.all);
  unlinkSync(cap);
  mkdirSync(cap);
  c = rec("check", repo, spec);
  assert.equal(c.rc, 1, c.all);
});

test("(r) output is kept in the order it was written: a late stdout line survives earlier stderr past the cap", () => {
  const { repo, spec } = scratch(["mix | command | head -c 71680 /dev/zero | tr '\\0' a >&2; echo END"]);
  const r = rec("run", repo, spec, "mix");
  assert.equal(r.rc, 0, r.err);
  const j = record(spec, "mix");
  assert.equal(j.truncated, true);
  assert.ok(j.output.endsWith("END\n"), JSON.stringify(j.output.slice(-20)));
});

test("(s) no timeout(1) is needed: --timeout still kills the step's process group", () => {
  const { repo, spec } = scratch(["slow | command | sleep 30 & wait"]);
  // A PATH holding git, bash and sleep and no timeout(1), as on stock macOS.
  const bin = join(TMP, `bin-${++seq}`);
  mkdirSync(bin);
  for (const tool of ["git", "bash", "sleep"]) {
    const where = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    symlinkSync(where, join(bin, tool));
  }
  const t0 = Date.now();
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", SCRIPT, "run", "--spec", spec, "--repo", repo, "slow", "--timeout", "1"],
    { encoding: "utf8", cwd: repo, env: { ...process.env, PATH: bin } },
  );
  assert.ok(Date.now() - t0 < 15_000, `took ${Date.now() - t0} ms`);
  assert.equal(r.status, 124, `${r.stdout}${r.stderr}`);
  assert.equal(record(spec, "slow").timedOut, true);
});

test("(t) the early-reader rule ignores quoted text and catches |& ", () => {
  const ok = scratch(['q | command | printf "release | head"']);
  assert.equal(rec("run", ok.repo, ok.spec, "q").rc, 0, "a pipe inside quotes is not a pipe");
  const bad = scratch(["b | command | yes |& head -n 1"]);
  const r = rec("run", bad.repo, bad.spec, "b");
  assert.equal(r.rc, 2, r.all);
  assert.match(r.err, /capture first/);
});

// ── review round 2 ──
test("(u) both streams are one stream in the order written, every run", () => {
  const { repo, spec } = scratch(["ord | command | printf START; printf '%71680s' x >&2; echo END"]);
  for (let i = 0; i < 12; i++) {
    assert.equal(rec("run", repo, spec, "ord").rc, 0);
    assert.ok(record(spec, "ord").output.endsWith("END\n"), `run ${i}`);
  }
  const small = scratch(["two | command | echo one >&2; echo two"]);
  assert.equal(rec("run", small.repo, small.spec, "two").rc, 0);
  assert.equal(record(small.spec, "two").output, "one\ntwo\n");
});

test("(v) --timeout past a day is refused before running", () => {
  const { repo, spec } = scratch(["ok | command | true"]);
  const r = rec("run", repo, spec, "ok", "--timeout", "2147484");
  assert.equal(r.rc, 2, r.all);
  assert.equal(existsSync(join(spec, "evidence/e2e/ok.json")), false);
});

test("(w) a step killed by a signal records 128 + its number", () => {
  const { repo, spec } = scratch(["sig | command | kill -TERM $$"]);
  assert.equal(rec("run", repo, spec, "sig").rc, 143);
  assert.equal(record(spec, "sig").exit, 143);
});

test("(x) output far past the cap is kept as its tail without holding it all", () => {
  const { repo, spec } = scratch(["huge | command | head -c 600000000 /dev/zero | tr '\\0' a; echo END"]);
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, "run", "--spec", spec, "--repo", repo, "huge"], {
    encoding: "buffer",
    cwd: repo,
    maxBuffer: 1 << 30,
  });
  assert.equal(r.status, 0, r.stderr.toString().slice(-500));
  const j = record(spec, "huge");
  assert.equal(j.truncated, true);
  assert.ok(j.output.endsWith("END\n"));
});

test("(y) a pipe inside a command substitution in double quotes is still refused", () => {
  const { repo, spec } = scratch(['sub | command | out="$(yes | head -n 1)"; echo "$out"']);
  const r = rec("run", repo, spec, "sub");
  assert.equal(r.rc, 2, r.all);
  assert.match(r.err, /capture first/);
});

// ── review round 3 ──
test("(z) the early-reader rule reads quoting like the shell: literal text never counts, a quoted command name still does", () => {
  for (const ok of [
    "printf '%s\\n' \"$(printf '%s' 'label | head')\"",
    'printf "it\'s | head"',
    "echo 'a | grep -q b'",
  ]) {
    const s = scratch([`ok | command | ${ok}`]);
    assert.equal(rec("run", s.repo, s.spec, "ok").rc, 0, ok);
  }
  for (const bad of ['out="$(yes | "head" -n 1)"', "yes | \\head -n 1", "x=`yes | head -n 1`"]) {
    const s = scratch([`b | command | ${bad}`]);
    const r = rec("run", s.repo, s.spec, "b");
    assert.equal(r.rc, 2, `${bad}: ${r.all}`);
  }
});

test("(aa) a consumer that stops reading holds the step back instead of filling memory", async () => {
  const { repo, spec } = scratch(["flood | command | head -c 33554432 /dev/zero; touch flood.done"]);
  const child = spawn(process.execPath, ["--experimental-strip-types", SCRIPT, "run", "--spec", spec, "--repo", repo, "flood"], {
    cwd: repo,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const closed = new Promise((r) => child.on("close", r));
  child.stdout.pause();
  await new Promise((r) => setTimeout(r, 3000));
  const ranOn = existsSync(join(repo, "flood.done"));
  child.stdout.resume();
  const code = await closed;
  assert.equal(ranOn, false, "the step ran on while nobody read its output");
  assert.equal(code, 0);
});

// ── final review ──
test("(bb) a step that finished in time is not timed out by a reader slow to drain it", async () => {
  const { repo, spec } = scratch(["quick | command | head -c 200000 /dev/zero"]);
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", SCRIPT, "run", "--spec", spec, "--repo", repo, "quick", "--timeout", "1"],
    { cwd: repo, stdio: ["ignore", "pipe", "ignore"] },
  );
  const closed = new Promise((r) => child.on("close", r));
  child.stdout.pause();
  await new Promise((r) => setTimeout(r, 2000));
  child.stdout.resume();
  assert.equal(await closed, 0);
  const j = record(spec, "quick");
  assert.equal(j.timedOut, false);
  assert.equal(j.exit, 0);
});

test("(cc) a quoted grep pattern holding -q is a pattern, not a flag", () => {
  const s = scratch(["pat | command | printf '%s\\n' 'flag -q text' | grep 'flag -q text'"]);
  assert.equal(rec("run", s.repo, s.spec, "pat").rc, 0);
  const b = scratch(['opt | command | yes | grep "-q" y']);
  assert.equal(rec("run", b.repo, b.spec, "opt").rc, 2, "a quoted -q on its own is still the option");
});

test("(dd) an option and its value quoted together are still the option", () => {
  const b = scratch(['m | command | yes | grep "-m 1" y']);
  const r = rec("run", b.repo, b.spec, "m");
  assert.equal(r.rc, 2, r.all);
});

test("(ee) a literal underscore is not a quoted space", () => {
  const s = scratch(['u | command | printf "%s\\n" "-m_1" | grep -- -m_1']);
  const r = rec("run", s.repo, s.spec, "u");
  assert.equal(r.rc, 0, r.all);
});

test("(ff) a literal 0x01 byte in a command is data, never the quoted-space mark", () => {
  const s = scratch(['x | command | printf "%s\\n" "-m\u00011" | grep -- "-m\u00011"']);
  const r = rec("run", s.repo, s.spec, "x");
  assert.equal(r.rc, 0, r.all);
});

test("(gg) a quoted pipe or ampersand beside a dash is one pattern, never a flag", () => {
  const s = scratch([
    "bar | command | printf '%s\\n' 'x|-q' | grep -F 'x|-q'",
    "amp | command | printf '%s\\n' 'x&-m1' | grep -F 'x&-m1'",
  ]);
  for (const id of ["bar", "amp"]) {
    const r = rec("run", s.repo, s.spec, id);
    assert.equal(r.rc, 0, r.all);
  }
});

test("(hh) a step run in a subfolder does not pass a check of the repo root", () => {
  const { repo, spec } = scratch(["here | command | test -f only-here.txt"]);
  const sub = join(repo, "app");
  mkdirSync(sub);
  writeFileSync(join(sub, "only-here.txt"), "x\n");
  assert.equal(rec("run", sub, spec, "here").rc, 0);
  assert.equal(rec("check", sub, spec).rc, 0);
  const root = rec("check", repo, spec);
  assert.equal(root.rc, 1, root.all);
  assert.ok(root.out.includes("FAIL: e2e here (last run in app, not in the repo root)"), root.all);
});

test("(ii) a record from before the folder was kept is read by the path it ran in, and one that cannot say runs again", () => {
  const { repo, spec } = scratch(["here | command | test -f only-here.txt"]);
  const sub = join(repo, "app");
  mkdirSync(sub);
  writeFileSync(join(sub, "only-here.txt"), "x\n");
  assert.equal(rec("run", sub, spec, "here").rc, 0);
  const file = join(spec, "evidence", "e2e", "here.json");
  const { dir: _, ...older } = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify(older));
  assert.equal(rec("check", sub, spec).rc, 0, "the folder it names is the one asked for");
  assert.ok(rec("check", repo, spec).out.includes("FAIL: e2e here (last run in app, not in the repo root)"));
  for (const cwd of [undefined, join(TMP, "gone")]) {
    writeFileSync(file, JSON.stringify({ ...older, cwd }));
    const r = rec("check", sub, spec);
    assert.equal(r.rc, 1, r.all);
    assert.ok(r.out.includes("FAIL: e2e here (recorded without the folder it ran in — run it again)"), r.all);
  }
});

test("(jj) a step whose wording changed between start and capture is started again", () => {
  const { repo, spec } = scratch(["shot | evidence | shows four tiles"]);
  const png = join(TMP, "jj.png");
  assert.equal(rec("start", repo, spec, "shot", "--file", png).rc, 0);
  writeFileSync(png, "x");
  const tasks = join(spec, "tasks.md");
  writeFileSync(tasks, readFileSync(tasks, "utf8").replace("four tiles", "five tiles"));
  const r = rec("capture", repo, spec, "shot", "--file", png, "--saw", "four tiles");
  assert.equal(r.rc, 2, r.all);
  assert.match(r.err, /wording changed since the start/);
});

test("(kk) an evidence step started again and never captured no longer passes on its last capture", () => {
  const { repo, spec } = scratch(["shot | evidence | shows four tiles"]);
  const take = (name: string) => {
    const png = join(TMP, name);
    assert.equal(rec("start", repo, spec, "shot", "--file", png).rc, 0);
    writeFileSync(png, "x");
    return rec("capture", repo, spec, "shot", "--file", png, "--saw", "four tiles").rc;
  };
  assert.equal(take("kk1.png"), 0);
  assert.equal(rec("check", repo, spec).rc, 0);
  assert.equal(rec("start", repo, spec, "shot", "--file", join(TMP, "kk2.png")).rc, 0);
  const r = rec("check", repo, spec);
  assert.equal(r.rc, 1, r.all);
  assert.match(r.out, /started again and never captured/);
  assert.equal(take("kk3.png"), 0);
  assert.equal(rec("check", repo, spec).rc, 0);
});

test("(ll) a check left running in the background when its shell exits is timed out, not passed", () => {
  const { repo, spec } = scratch(["slow | command | sleep 30 &"]);
  const r = rec("run", repo, spec, "slow", "--timeout", "1");
  assert.equal(r.rc, 124, r.all);
  assert.equal(record(spec, "slow").timedOut, true);
});

test("(mm) a word joined from quoted and bare parts is read whole; a quote mark inside the other kind is data", () => {
  const checkOf = (body: string): number | null => {
    const { repo, spec } = scratch([`s | command | ${body}`]);
    return rec("check", repo, spec).rc;
  };
  const early = ['yes | grep -"q" y', 'yes | gr"ep" -q y', "yes | grep -\\q y", "yes | he'ad'", "yes | grep 'a;b' -q"];
  for (const body of early) assert.equal(checkOf(body), 2, body);
  const patterns = [
    `printf x | grep -F 'foo"-q"bar'`,
    `printf x | grep -F "foo'-q'bar"`,
    "printf x | grep -F foo\\ -q\\ bar",
    "printf x | grep -F 'a;-q'",
  ];
  // Parsed, with no record yet.
  for (const body of patterns) assert.equal(checkOf(body), 1, body);
});

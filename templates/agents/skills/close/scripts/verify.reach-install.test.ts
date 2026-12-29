// verify.reach-install.test.ts — the per-folder carry over the folders an
// install has and verify.reach.test.ts's fixture does not: `.agents/checks`,
// `.agents/generators` and an app in a flat layout (`apps/<name>/`). An edit
// re-runs the unit it is in and the units that import it, and carries the rest.
//
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/verify.reach-install.test.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS } from "../../../packages/test-limits/test-limits.ts";

// A review override inherited from a close would change what verify says.
delete process.env.CLOSE_REVIEW_OVERRIDDEN_BY;
for (const k of Object.keys(process.env)) if (/^UPSTREAM_\w+_DIR$/.test(k)) delete process.env[k];

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "verify.ts");
const TMP = mkdtempSync(join(tmpdir(), "verify-reach-install-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

function git(...args: string[]): void {
  const r = spawnSync("git", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}
const GREEN = 'import { test } from "node:test";\ntest("green", () => {});\n';
const CARRIED = (unit: string): string => `ok ${unit} (passed in the last run; nothing changed since reaches it)`;

/** A workbench whose thread changed every unit below, each passed by a first run. */
function passed(name: string, files: Record<string, string>) {
  const root = join(TMP, name);
  const [home, origin, shared, wt, tmp] = ["home", "origin.git", "workbench", "wt", "tmp"].map((d) => join(root, d));
  const tid = `ffffffff-1111-2222-3333-${name.padStart(12, "0")}`;
  const state = join(home as string, ".cache/workbench/threads", tid);
  const put = (dir: string, rel: string, text: string): void => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };
  mkdirSync(state, { recursive: true });
  mkdirSync(tmp as string, { recursive: true });
  git("init", "-q", "--bare", "-b", "main", origin as string);
  git("init", "-q", "-b", "main", shared as string);
  git("-C", shared as string, "config", "user.email", "t@example.com");
  git("-C", shared as string, "config", "user.name", "tester");
  put(shared as string, ".agents/skills/sa/README.md", "a skill\n");
  git("-C", shared as string, "add", "-A");
  git("-C", shared as string, "commit", "-q", "-m", "seed");
  git("-C", shared as string, "remote", "add", "origin", origin as string);
  git("-C", shared as string, "push", "-q", "-u", "origin", "main");
  git("-C", shared as string, "worktree", "add", "-q", "-b", "t3code/x", wt as string, "main");
  const all: Record<string, string> = {
    ".agents/checks/c.ts": "export const c = 1;\n",
    ".agents/checks/c.test.ts": GREEN,
    ".agents/generators/g.ts": "export const g = 1;\n",
    ".agents/generators/g.test.ts": GREEN,
    "apps/notes/index.ts": "export const n = 1;\n",
    "apps/notes/index.test.ts": GREEN,
    "packages/pk/index.ts": "export const p = 1;\n",
    ...files,
  };
  for (const [rel, text] of Object.entries(all)) put(wt as string, rel, text);
  writeFileSync(join(state, "worktrees"), `${wt}\t${shared}\tt3code/x\n`);
  const verify = (): string => {
    const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, "--before-review"], {
      encoding: "utf8",
      cwd: wt,
      env: {
        ...process.env,
        HOME: home,
        WORKBENCH_THREAD_ID: tid,
        TMPDIR: tmp,
        VERIFY_CODE_ROOT: join(root, "no-code-root"),
      },
      timeout: CHILD_LIMIT_MS,
    });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    return `${r.stdout}`;
  };
  const first = verify();
  for (const unit of [".agents/checks", ".agents/generators", "notes"])
    assert.ok(first.split("\n").includes(`ok ${unit}`), `the first run passes ${unit}: ${first}`);
  return { edit: (rel: string, text: string) => put(wt as string, rel, text), verify };
}
const lines = (out: string): string[] => out.split("\n");
const ran = (out: string, unit: string): void =>
  assert.ok(lines(out).includes(`ok ${unit}`), `${unit} runs again: ${out}`);
const carried = (out: string, unit: string): void =>
  assert.ok(lines(out).includes(CARRIED(unit)), `${unit} is carried: ${out}`);

test("an edit in .agents/checks re-runs that unit and carries a flat app it does not reach", () => {
  const w = passed("checks", {});
  w.edit(".agents/checks/c.ts", "export const c = 2;\n");
  const out = w.verify();
  ran(out, ".agents/checks");
  carried(out, "notes");
});

test("an edit in .agents/generators re-runs that unit and carries .agents/checks", () => {
  const w = passed("generators", {});
  w.edit(".agents/generators/g.ts", "export const g = 2;\n");
  const out = w.verify();
  ran(out, ".agents/generators");
  carried(out, ".agents/checks");
});

test("a flat app importing a changed package runs, and an app that does not is carried", () => {
  const w = passed("flatapp", {
    "apps/notes/index.ts": 'export { p } from "../../packages/pk/index.ts";\n',
    "apps/other/index.ts": "export const o = 1;\n",
    "apps/other/index.test.ts": GREEN,
  });
  w.edit("packages/pk/index.ts", "export const p = 2;\n");
  const out = w.verify();
  ran(out, "notes");
  carried(out, "other");
});

test("a check importing a changed package, or a changed skill's script, runs", () => {
  const w = passed("imports", {
    ".agents/checks/c.ts":
      'export { p } from "../../packages/pk/index.ts";\nexport { s } from "../skills/sa/scripts/s.ts";\n',
    ".agents/skills/sa/scripts/s.ts": "export const s = 1;\n",
  });
  w.edit("packages/pk/index.ts", "export const p = 2;\n");
  let out = w.verify();
  ran(out, ".agents/checks");
  carried(out, ".agents/generators");
  w.edit(".agents/skills/sa/scripts/s.ts", "export const s = 2;\n");
  out = w.verify();
  ran(out, ".agents/checks");
  carried(out, ".agents/generators");
});

#!/usr/bin/env -S node --experimental-strip-types
// sight-check.test.ts — pin the one property the gate exists for: a review
// response that is well-formed but UNSEEN must not pass.
//
// The fixture is a real failure shape — correct severities, real
// pixel numbers, a confident "ALIGNED" verdict — computed by a reviewer whose
// image Read was dead. Everything the step-4 brief asks for is present; only
// the sight codes are missing. The script is spawned, never imported; every
// case skips when ImageMagick is not installed, as the bash suite did.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/tests/sight-check.test.ts
//
// peers: ../sight-check.ts

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { qaInteractionStampPath, qaShotSlug, qaSightStampPath } from "../lib.ts";

const SC = join(dirname(fileURLToPath(import.meta.url)), "..", "sight-check.ts");
const TMP = mkdtempSync(join(tmpdir(), "sight-check-test-")); // outside the repo, always
after(() => rmSync(TMP, { recursive: true, force: true }));

const skip = spawnSync("sh", ["-c", "command -v magick"]).status === 0 ? false : "no ImageMagick";

function run(args: string[], env: Record<string, string> = {}): { rc: number | null; out: string; stdout: string } {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SC, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { rc: r.status, out: r.stdout + r.stderr, stdout: r.stdout };
}

const RUN = join(TMP, "run");
const CODES = join(TMP, "codes.tsv");
const BLIND = join(TMP, "blind.txt");
mkdirSync(RUN);
if (!skip) {
  execFileSync("magick", [
    "-size",
    "800x600",
    "xc:#ffffff",
    "-fill",
    "#111111",
    "-pointsize",
    "32",
    "-gravity",
    "north",
    "-annotate",
    "+0+80",
    "The Next Three Years",
    join(RUN, "roadmap-1440.png"),
  ]);
  execFileSync("magick", [
    "-size",
    "390x844",
    "xc:#ffffff",
    "-fill",
    "#111111",
    "-pointsize",
    "18",
    "-gravity",
    "north",
    "-annotate",
    "+0+40",
    "The Next Three Years",
    join(RUN, "roadmap-390.png"),
  ]);
}

// ── the blind reviewer's answer: every brief requirement met, nothing seen ──
const BLIND_TEXT = `roadmap-1440.png — three roadmap cards, widths 360/360/360, tops all y=300,
bottoms all y=700, bodies begin y=356, bottom gaps 200px each. ALIGNED.
Body #6b7280 on #ffffff = 4.83:1, passes AA. No collisions; nearest pair 100px clear.
P3 — gutters 80px vs 100px outer margin.
roadmap-390.png — single column, no overflow. No P0/P1. Ship gate: PASS.
`;
writeFileSync(BLIND, BLIND_TEXT);

/** The code stamped on a shot, read back out of the codes file. */
const codeFor = (codes: string, shot: string): string =>
  readFileSync(codes, "utf8")
    .split("\n")
    .map((l) => l.split("\t"))
    .find(([s]) => s === shot)?.[1] ?? "";

// The cases run in order: verify-before-stamp first, then the stamp the rest read.
test("usage: no mode → exit 2", () => assert.equal(run([]).rc, 2));

// ── boundary: verify BEFORE stamp. Absence is never a pass. ──
test("no-codes-file halts (5)", { skip }, () => {
  writeFileSync(CODES, "");
  assert.equal(run(["verify", "--codes", CODES, "--response", BLIND]).rc, 5);
});
test("no-codes names the review-chain fallback", { skip }, () =>
  assert.match(run(["verify", "--codes", CODES, "--response", BLIND]).out, /review\/policy-review\.ts/),
);
// A render-only pass writes no manifest, so the fallback reviews the list of
// PNGs the pass stamped, made first.
test("the fallback makes and passes the PNG list, never a manifest", { skip }, () => {
  const out = run(["verify", "--codes", CODES, "--response", BLIND]).out;
  assert.doesNotMatch(out, /manifest\.json/);
  assert.match(out, /find <run-dir> -maxdepth 1 -name '\*\.png' \| sort > <shots\.txt>/);
  assert.match(out, /adversarial-review \\\n\s+<shots\.txt> <brief\.txt>/);
});

// ── boundary: 0 shots ──
test("zero-shot dir halts (4)", { skip }, () => {
  mkdirSync(join(TMP, "empty"));
  assert.equal(run(["stamp", "--dir", join(TMP, "empty"), "--codes", join(TMP, "empty.tsv")]).rc, 4);
});

// ── stamp ──
test("stamp succeeds (0)", { skip }, () => {
  const r = run(["stamp", "--dir", RUN, "--codes", CODES]);
  assert.equal(r.rc, 0, r.out);
  assert.equal(r.stdout, `QA_SIGHT_CODES=${CODES}\nQA_SIGHT_COUNT=2\n`);
});
test("one code per shot", { skip }, () =>
  assert.equal(readFileSync(CODES, "utf8").split("\n").filter(Boolean).length, 2),
);
test("codes differ per shot", { skip }, () =>
  assert.notEqual(codeFor(CODES, "roadmap-1440.png"), codeFor(CODES, "roadmap-390.png")),
);

// The code must live in the PIXELS and nowhere a grep can reach.
test("code absent from the PNG's bytes as text", { skip }, () =>
  assert.ok(!readFileSync(join(RUN, "roadmap-1440.png")).includes(codeFor(CODES, "roadmap-1440.png"))),
);
test("codes file is not inside the run dir", { skip }, () => {
  const code = codeFor(CODES, "roadmap-1440.png");
  for (const f of readdirSync(RUN)) assert.ok(!readFileSync(join(RUN, f)).includes(code), `${f} holds the code`);
});

// Geometry above the strip is untouched — the reviewer's y-coordinates stay valid.
test("stamp appends below, width unchanged", { skip }, () =>
  assert.equal(
    execFileSync("magick", ["identify", "-format", "%wx%h", join(RUN, "roadmap-390.png")], { encoding: "utf8" }),
    "390x900",
  ),
);

// A code cut off at the edge is unreadable, so the gate cannot pass: at a
// 320px phone width the 30pt strip ran off both sides (three
// 320 shots came back with the last character cut).
test("the strip's text fits inside a 320px shot", { skip }, () => {
  const narrow = join(TMP, "narrow");
  mkdirSync(narrow);
  execFileSync("magick", ["-size", "320x400", "xc:#ffffff", join(narrow, "page-320.png")]);
  const r = run(["stamp", "--dir", narrow, "--codes", join(TMP, "narrow.tsv")]);
  assert.equal(r.rc, 0, r.out);
  // The ink inside the strip, as WxH+X+Y around the dark background.
  const box = execFileSync(
    "magick",
    [join(narrow, "page-320.png"), "-crop", "320x56+0+400", "+repage", "-fuzz", "20%", "-format", "%@", "info:"],
    { encoding: "utf8" },
  );
  const [, w, , x] = box.match(/^(\d+)x(\d+)\+(\d+)\+(\d+)$/)?.map(Number) ?? [];
  assert.ok(x >= 4 && x + w <= 316, `text spans x=${x}..${x + w} of 320 (${box})`);
});

// ── THE property: the same well-formed blind answer is now rejected ──
test("blind review rejected (6)", { skip }, () =>
  assert.equal(run(["verify", "--codes", CODES, "--response", BLIND]).rc, 6),
);
test("rejection is loud", { skip }, () =>
  assert.match(run(["verify", "--codes", CODES, "--response", BLIND]).out, /BLIND REVIEW REJECTED/),
);
test("rejection names the review-chain fallback", { skip }, () =>
  assert.match(run(["verify", "--codes", CODES, "--response", BLIND]).out, /review\/policy-review\.ts/),
);

// ── a sighted answer passes ──
const sighted = (): string => {
  const f = join(TMP, "sighted.txt");
  writeFileSync(
    f,
    `roadmap-1440.png = ${codeFor(CODES, "roadmap-1440.png")}\nroadmap-390.png = ${codeFor(CODES, "roadmap-390.png")}\n${BLIND_TEXT}`,
  );
  return f;
};
test("sighted review accepted (0)", { skip }, () => {
  const r = run(["verify", "--codes", CODES, "--response", sighted()]);
  assert.equal(r.rc, 0, r.out);
  assert.equal(r.stdout, "sight-check: SIGHTED — 2/2 images verified.\n");
});
test("a code transcribed in lower case still counts (0)", { skip }, () => {
  const f = join(TMP, "lower.txt");
  writeFileSync(f, readFileSync(sighted(), "utf8").toLowerCase());
  assert.equal(run(["verify", "--codes", CODES, "--response", f]).rc, 0);
});

// ── partial sight: opened one shot, computed the other ──
test("partial sight rejected (6)", { skip }, () => {
  const f = join(TMP, "partial.txt");
  writeFileSync(f, `roadmap-1440.png = ${codeFor(CODES, "roadmap-1440.png")}\n${BLIND_TEXT}`);
  assert.equal(run(["verify", "--codes", CODES, "--response", f]).rc, 6);
});

test("a single typo on the named image still proves visual access", () => {
  const codes = join(TMP, "one-typo.tsv");
  const response = join(TMP, "one-typo.txt");
  writeFileSync(codes, "phone.png\tR8G2T3\ntablet.png\tHNJ6UQ\n");
  writeFileSync(response, "phone.png = R8G2T7\n`tablet.png` = `HNJ6UQ`\n");
  const result = run(["verify", "--codes", codes, "--response", response]);
  assert.equal(result.rc, 0, result.out);
  assert.match(result.out, /1 single-character/);
});

test("near matches must name the image and identify one stamp unambiguously", () => {
  const codes = join(TMP, "ambiguous.tsv");
  const response = join(TMP, "ambiguous.txt");
  writeFileSync(codes, "phone.png\tR8G2T3\ntablet.png\tR8G2T4\n");
  for (const reply of ["phone.png = R8G2T7", "R8G2T7", "another.png = R8G2T3"]) {
    writeFileSync(response, `${reply}\ntablet.png = R8G2T4\n`);
    assert.equal(run(["verify", "--codes", codes, "--response", response]).rc, 6, reply);
  }
  writeFileSync(codes, "phone.png\tR8G2T3\n");
  for (const reply of ["phone.png = R8K2T7", "phone.png = R8G2T7\nUNREADABLE phone.png"]) {
    writeFileSync(response, reply);
    assert.equal(run(["verify", "--codes", codes, "--response", response]).rc, 6, reply);
  }
});

test("numbered answers and notes after the code are accepted", () => {
  const codes = join(TMP, "formatted.tsv");
  const response = join(TMP, "formatted.txt");
  writeFileSync(codes, "phone.png\tR8G2T3\ntablet.png\tHNJ6UQ\n");
  writeFileSync(response, "1. phone.png = R8G2T3\n2. `tablet.png` = `HNJ6UQ` — all rows visible\n");
  assert.equal(run(["verify", "--codes", codes, "--response", response]).rc, 0);
  writeFileSync(response, "phone.png = R8G2T3. tablet.png = HNJ6UQ\n");
  assert.equal(run(["verify", "--codes", codes, "--response", response]).rc, 0);
});

test("findings and bold filenames preserve exact transcriptions", () => {
  const codes = join(TMP, "findings.tsv");
  const response = join(TMP, "findings.txt");
  writeFileSync(codes, "phone.png\tR8G2T3\n");
  writeFileSync(
    response,
    "**phone.png** = R8G2T3\nphone.png = button overlap at the footer\nphone.png is unreadable (3.2:1 contrast)\nCould not read phone.png body text\n",
  );
  const args = ["verify", "--codes", codes, "--response", response];
  const result = run(args);
  assert.equal(result.rc, 0, result.out);
  writeFileSync(response, "phone.png = R8G2T7 — contrast finding\n");
  assert.equal(run(args).rc, 6);
});

test("an unreadable image invalidates the answer in that reply only", () => {
  const codes = join(TMP, "recovery.tsv");
  const first = join(TMP, "recovery-first.txt");
  const second = join(TMP, "recovery-second.txt");
  writeFileSync(codes, "phone.png\tR8G2T3\ntablet.png\tHNJ6UQ\n");
  writeFileSync(first, "phone.png = R8G2T3\ntablet.png = HNJ6UQ\nCould not open tablet.png\n");
  writeFileSync(second, "UNREADABLE phone.png\ntablet.png = HNJ6UQ\n");
  const args = ["verify", "--codes", codes, "--response", first];
  const partial = run(args);
  assert.equal(partial.rc, 6, partial.out);
  assert.match(partial.out, /Missing for: tablet\.png/);
  const complete = run([...args, "--response", second]);
  assert.equal(complete.rc, 0, complete.out);
  assert.equal(run([...args, "--response"]).rc, 2);
});

// ── boundary: empty response ──
test("empty response rejected (6)", { skip }, () => {
  writeFileSync(join(TMP, "empty.txt"), "");
  assert.equal(run(["verify", "--codes", CODES, "--response", join(TMP, "empty.txt")]).rc, 6);
});

// ── boundary: response file missing ──
test("missing response file is usage (2)", { skip }, () =>
  assert.equal(run(["verify", "--codes", CODES, "--response", join(TMP, "nope.txt")]).rc, 2),
);

// A codes file that is non-empty but unreadable must HALT, never report 0/0.
test("malformed codes file halts (5)", () => {
  const response = join(TMP, "bad-codes-reply.txt");
  writeFileSync(response, "phone.png = R8G2T3\n");
  writeFileSync(join(TMP, "bad.tsv"), "phone.png\tR8G2T3\ngarbage-with-no-tab\n");
  const result = run(["verify", "--codes", join(TMP, "bad.tsv"), "--response", response]);
  assert.equal(result.rc, 5, result.out);
  assert.match(result.out, /bad\.tsv:2: garbage-with-no-tab/);
});
test("codes file of blank lines halts (5)", { skip }, () => {
  writeFileSync(join(TMP, "blank.tsv"), "\n\n");
  assert.equal(run(["verify", "--codes", join(TMP, "blank.tsv"), "--response", sighted()]).rc, 5);
});

// No trailing newline: the LAST row must still count, or the denominator shrinks
// and a partial transcription verifies as complete.
test("unterminated last row still counted (6)", { skip }, () => {
  const c1 = codeFor(CODES, "roadmap-1440.png");
  writeFileSync(
    join(TMP, "nonl.tsv"),
    `roadmap-1440.png\t${c1}\nroadmap-390.png\t${codeFor(CODES, "roadmap-390.png")}`,
  );
  writeFileSync(join(TMP, "onlyfirst.txt"), `roadmap-1440.png = ${c1}\n${BLIND_TEXT}`);
  assert.equal(run(["verify", "--codes", join(TMP, "nonl.tsv"), "--response", join(TMP, "onlyfirst.txt")]).rc, 6);
});
test("unterminated codes file accepts a full transcription (0)", { skip }, () =>
  assert.equal(run(["verify", "--codes", join(TMP, "nonl.tsv"), "--response", sighted()]).rc, 0),
);

// Without --codes the file lands in QA_SIGHT_DIR, named by POSIX `cksum` of the
// run dir — the name the shell version gave it, so either finds the other's.
test("the default codes path is the run dir's cksum, outside the run dir", { skip }, () => {
  const run2 = join(TMP, "run2");
  mkdirSync(run2);
  execFileSync("magick", ["-size", "200x100", "xc:#ffffff", join(run2, "a.png")]);
  const cache = join(TMP, "cache");
  const r = run(["stamp", "--dir", run2], { QA_SIGHT_DIR: cache });
  const sum = execFileSync("sh", ["-c", 'printf %s "$1" | cksum | tr -d " \\n"', "sh", run2], { encoding: "utf8" });
  assert.equal(r.rc, 0, r.out);
  assert.equal(r.stdout.split("\n")[0], `QA_SIGHT_CODES=${cache}/${sum}.codes`);
});

// Everything stamp prints is safe to source, stderr included. A session once
// ran `stamp > sight.env 2>&1` and then `source sight.env`; the
// batching note read "21 shots > 8 — …", the shell took `> 8` as a redirect, and
// an empty file named `8` landed in the worktree and was committed to main.
test("stamp output merged with stderr and sourced writes no file", { skip }, () => {
  const many = join(TMP, "many");
  mkdirSync(many);
  for (let i = 0; i < 9; i++) execFileSync("magick", ["-size", "200x100", "xc:#ffffff", join(many, `s${i}.png`)]);
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", SC, "stamp", "--dir", many, "--codes", join(TMP, "many.tsv")],
    {
      encoding: "utf8",
    },
  );
  assert.equal(r.status, 0, r.stderr);
  const env = join(TMP, "many.env");
  writeFileSync(env, r.stdout + r.stderr);
  const cwd = mkdtempSync(join(TMP, "cwd-"));
  const sourced = spawnSync("bash", ["-c", `source ${JSON.stringify(env)} 2>/dev/null; echo "$QA_SIGHT_COUNT"`], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(sourced.stdout.trim(), "9");
  assert.deepEqual(readdirSync(cwd), [], "sourcing the stamp output created a file");
});

// ── the sighted record: stamp --repo --served-tree, verify --repo --manifest ──
// In a scratch repo whose apps sit below the
// root, as a monorepo's do, so the record's key is the /qa TARGET directory
// mark-qa-done.ts reads — not the git root.
const CODE_REVIEW = join(dirname(fileURLToPath(import.meta.url)), "../../../review/code-review.ts");
const MARK = join(dirname(fileURLToPath(import.meta.url)), "..", "mark-qa-done.ts");
const MONO = join(TMP, "mono");
const SITE = join(MONO, "apps/web/site");
const OTHER = join(MONO, "apps/web/other");
const RENDER_APP = join(MONO, "apps/web/render");
const SNAP_ENV = {
  CODE_REVIEW_LOOP_ID: `sight-check-test-${process.pid}`,
  CODE_REVIEW_SNAP_STATE_DIR: join(TMP, "snaps"),
  QA_SIGHT_DIR: join(TMP, "sight-cache"),
};
if (!skip) {
  for (const d of [join(SITE, "dist"), join(OTHER, "dist"), RENDER_APP]) mkdirSync(d, { recursive: true });
  writeFileSync(join(SITE, "dist/index.html"), "<h1>site</h1>\n");
  writeFileSync(join(OTHER, "dist/index.html"), "<h1>other</h1>\n");
  writeFileSync(join(RENDER_APP, "package.json"), '{"scripts":{"qa:render":"node render.js"}}\n');
  for (const a of [
    ["init", "-q"],
    ["config", "user.email", "t@t"],
    ["config", "user.name", "t"],
    ["add", "-A"],
    ["commit", "-qm", "apps"],
  ])
    execFileSync("git", ["-C", MONO, ...a]);
}
const snapshot = (app: string): string =>
  execFileSync(process.execPath, ["--experimental-strip-types", CODE_REVIEW, "--snapshot"], {
    cwd: app,
    encoding: "utf8",
    env: { ...process.env, ...SNAP_ENV },
  }).trim();
let caseSeq = 0;
/** A fresh run dir of two shots, its codes path, a manifest naming both, and a sandbox QA_DONE_DIR. */
function shotsCase() {
  const n = ++caseSeq;
  const dir = join(TMP, `sighted-run-${n}`);
  mkdirSync(dir);
  execFileSync("magick", ["-size", "300x200", "xc:#ffffff", join(dir, "home-1440.png")]);
  execFileSync("magick", ["-size", "200x300", "xc:#eeeeee", join(dir, "home-390.png")]);
  const manifest = join(TMP, `sighted-manifest-${n}.json`);
  // The sha screenshot.ts writes: the first 16 hex of the PNG's sha-256, before any stamp.
  const sha = (f: string) =>
    createHash("sha256")
      .update(readFileSync(join(dir, f)))
      .digest("hex")
      .slice(0, 16);
  writeFileSync(
    manifest,
    JSON.stringify([
      { route: "/", width: 1440, path: join(dir, "home-1440.png"), sha: sha("home-1440.png") },
      { route: "/", width: 390, path: join(dir, "home-390.png"), sha: sha("home-390.png") },
    ]),
  );
  const done = join(TMP, `sighted-done-${n}`);
  return { dir, codes: join(TMP, `sighted-${n}.codes`), manifest, done, env: { ...SNAP_ENV, QA_DONE_DIR: done } };
}
/** A reviewer's reply carrying every code in the codes file. */
function seenReply(codes: string): string {
  const f = `${codes}.reply`;
  const rows = readFileSync(codes, "utf8").split("\n").filter(Boolean);
  writeFileSync(f, `${rows.map((r) => r.replace("\t", " = ")).join("\n")}\n${BLIND_TEXT}`);
  return f;
}
const sightedFiles = (done: string): string[] =>
  existsSync(done) ? readdirSync(done).filter((f) => f.startsWith("sighted-")) : [];
function recordAt(app: string, tree: string, done: string): string {
  const saved = process.env.QA_DONE_DIR;
  process.env.QA_DONE_DIR = done;
  try {
    return qaSightStampPath(app, tree);
  } finally {
    if (saved === undefined) delete process.env.QA_DONE_DIR;
    else process.env.QA_DONE_DIR = saved;
  }
}
function stampFor(c: ReturnType<typeof shotsCase>, app: string, served: string) {
  return run(["stamp", "--dir", c.dir, "--codes", c.codes, "--repo", app, "--served-tree", served], c.env);
}
/** Change a tracked file of the site, run fn, and put it back. */
function withSiteEdit<T>(fn: () => T): T {
  const f = join(SITE, "dist/index.html");
  const was = readFileSync(f, "utf8");
  writeFileSync(f, `${was}<p>edited</p>\n`);
  try {
    return fn();
  } finally {
    writeFileSync(f, was);
  }
}

test("(a) stamp --repo --served-tree records the target and tree beside the codes", { skip }, () => {
  const c = shotsCase();
  const tree = snapshot(SITE);
  const r = stampFor(c, SITE, tree);
  assert.equal(r.rc, 0, r.out);
  const side = JSON.parse(readFileSync(`${c.codes}.tree`, "utf8"));
  assert.equal(side.target, SITE);
  assert.equal(side.tree, tree);
  assert.deepEqual(
    side.shots.map((s: { path: string; sha: string }) => [s.path, s.sha.length]),
    [
      [join(c.dir, "home-1440.png"), 64],
      [join(c.dir, "home-390.png"), 64],
    ],
  );
});
test("(a2) a source edit after serving refuses the stamp (7); --repo alone is usage (2)", { skip }, () => {
  const c = shotsCase();
  const served = snapshot(SITE);
  const r = withSiteEdit(() => stampFor(c, SITE, served));
  assert.equal(r.rc, 7, r.out);
  assert.match(r.out, /moved since it was served/);
  assert.equal(existsSync(`${c.codes}.tree`), false);
  assert.equal(run(["stamp", "--dir", c.dir, "--codes", c.codes, "--repo", SITE], c.env).rc, 2);
  assert.equal(run(["stamp", "--dir", c.dir, "--codes", c.codes, "--served-tree", served], c.env).rc, 2);
});
test("(b) verify --repo --manifest with every code records the sighted review at the marker's key", { skip }, () => {
  const c = shotsCase();
  const tree = snapshot(SITE);
  assert.equal(stampFor(c, SITE, tree).rc, 0);
  const reply = seenReply(c.codes);
  const r = run(["verify", "--codes", c.codes, "--response", reply, "--repo", SITE, "--manifest", c.manifest], c.env);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /^sight-check: SIGHTED — 2\/2 images verified\.$/m);
  assert.match(r.stdout, new RegExp(`^sight-check: recorded sighted-[^\\n]*-${tree}$`, "m"));
  const rec = JSON.parse(readFileSync(recordAt(SITE, tree, c.done), "utf8"));
  assert.equal(rec.tree, tree);
  assert.deepEqual(rec.shots, ["home-1440.png", "home-390.png"]);
  assert.equal(rec.manifest, c.manifest);
  assert.deepEqual(
    rec.rows.map((x: { file: string; width: number }) => `${x.file}@${x.width}`),
    ["home-1440.png@1440", "home-390.png@390"],
  );
  assert.match(rec.response, /^[0-9a-f]{64}$/);
});
test("(c) a source edit between stamp and verify → 7, no record", { skip }, () => {
  const c = shotsCase();
  assert.equal(stampFor(c, SITE, snapshot(SITE)).rc, 0);
  const reply = seenReply(c.codes);
  const r = withSiteEdit(() =>
    run(["verify", "--codes", c.codes, "--response", reply, "--repo", SITE, "--manifest", c.manifest], c.env),
  );
  assert.equal(r.rc, 7, r.out);
  assert.deepEqual(sightedFiles(c.done), []);
});
test("(d) a manifest shot that was never stamped → 8 naming it, no record", { skip }, () => {
  const c = shotsCase();
  assert.equal(stampFor(c, SITE, snapshot(SITE)).rc, 0);
  const rows = JSON.parse(readFileSync(c.manifest, "utf8"));
  rows.push({ route: "/pricing", width: 390, path: join(c.dir, "pricing-390.png"), sha: "c" });
  writeFileSync(c.manifest, JSON.stringify(rows));
  const r = run(
    ["verify", "--codes", c.codes, "--response", seenReply(c.codes), "--repo", SITE, "--manifest", c.manifest],
    c.env,
  );
  assert.equal(r.rc, 8, r.out);
  assert.match(r.out, /pricing-390\.png/);
  assert.deepEqual(sightedFiles(c.done), []);
});
test("(e) --manifest without --repo, or an empty manifest → 2", { skip }, () => {
  const c = shotsCase();
  assert.equal(stampFor(c, SITE, snapshot(SITE)).rc, 0);
  const reply = seenReply(c.codes);
  assert.equal(run(["verify", "--codes", c.codes, "--response", reply, "--manifest", c.manifest], c.env).rc, 2);
  writeFileSync(c.manifest, "[]");
  const r = run(["verify", "--codes", c.codes, "--response", reply, "--repo", SITE, "--manifest", c.manifest], c.env);
  assert.equal(r.rc, 2, r.out);
  assert.deepEqual(sightedFiles(c.done), []);
});
test("(f) a blind reply with --repo → 6, no record", { skip }, () => {
  const c = shotsCase();
  assert.equal(stampFor(c, SITE, snapshot(SITE)).rc, 0);
  const r = run(["verify", "--codes", c.codes, "--response", BLIND, "--repo", SITE, "--manifest", c.manifest], c.env);
  assert.equal(r.rc, 6, r.out);
  assert.deepEqual(sightedFiles(c.done), []);
});
test("(g) verify without --repo passes as today and writes no record", { skip }, () => {
  const c = shotsCase();
  assert.equal(stampFor(c, SITE, snapshot(SITE)).rc, 0);
  const r = run(["verify", "--codes", c.codes, "--response", seenReply(c.codes)], c.env);
  assert.equal(r.rc, 0, r.out);
  assert.equal(r.stdout, "sight-check: SIGHTED — 2/2 images verified.\n");
  assert.deepEqual(sightedFiles(c.done), []);
});
test("(h) shots stamped without --repo cannot be verified with it → 7", { skip }, () => {
  const c = shotsCase();
  assert.equal(run(["stamp", "--dir", c.dir, "--codes", c.codes], c.env).rc, 0);
  const r = run(
    ["verify", "--codes", c.codes, "--response", seenReply(c.codes), "--repo", SITE, "--manifest", c.manifest],
    c.env,
  );
  assert.equal(r.rc, 7, r.out);
  assert.match(r.out, /without --repo/);
  assert.deepEqual(sightedFiles(c.done), []);
});
test("(i) stamp → verify → mark-qa-done writes the marker for a nested app and a render target", { skip }, () => {
  const c = shotsCase();
  const tree = snapshot(SITE);
  const saved = process.env.QA_DONE_DIR;
  process.env.QA_DONE_DIR = c.done;
  try {
    const stamp = qaInteractionStampPath(SITE, tree);
    mkdirSync(dirname(stamp), { recursive: true });
    writeFileSync(stamp, "");
  } finally {
    if (saved === undefined) delete process.env.QA_DONE_DIR;
    else process.env.QA_DONE_DIR = saved;
  }
  const markWith = (app: string, t: string) =>
    spawnSync(process.execPath, ["--experimental-strip-types", MARK, "--tree", t, app], {
      encoding: "utf8",
      env: { ...process.env, ...c.env },
    });
  assert.equal(markWith(SITE, tree).status, 3, "refused before the sighted review");
  assert.equal(stampFor(c, SITE, tree).rc, 0);
  const v = run(
    ["verify", "--codes", c.codes, "--response", seenReply(c.codes), "--repo", SITE, "--manifest", c.manifest],
    c.env,
  );
  assert.equal(v.rc, 0, v.out);
  const m = markWith(SITE, tree);
  assert.equal(m.status, 0, `${m.stdout}${m.stderr}`);
  assert.match(m.stdout, /QA'd for tree/);

  const r = shotsCase();
  const rtree = snapshot(RENDER_APP);
  assert.equal(stampFor({ ...r, env: c.env }, RENDER_APP, rtree).rc, 0);
  const rv = run(["verify", "--codes", r.codes, "--response", seenReply(r.codes), "--repo", RENDER_APP], c.env);
  assert.equal(rv.rc, 0, rv.out);
  const rm = markWith(RENDER_APP, rtree);
  assert.equal(rm.status, 0, `${rm.stdout}${rm.stderr}`);
});
test("(j) shots stamped for one app cannot be verified for a sibling app in the same repo → 7", { skip }, () => {
  const c = shotsCase();
  const tree = snapshot(SITE);
  assert.equal(snapshot(OTHER), tree, "the two apps share one repo tree");
  assert.equal(stampFor(c, SITE, tree).rc, 0);
  const r = run(
    ["verify", "--codes", c.codes, "--response", seenReply(c.codes), "--repo", OTHER, "--manifest", c.manifest],
    c.env,
  );
  assert.equal(r.rc, 7, r.out);
  assert.match(r.out, /stamped for/);
  assert.deepEqual(sightedFiles(c.done), []);
});

// ── a manifest shot is the stamped file itself, and the tree is the target's ──
test("(k) a manifest naming a same-named shot from another run → 8, no record", { skip }, () => {
  const a = shotsCase();
  const b = shotsCase();
  assert.equal(stampFor(a, SITE, snapshot(SITE)).rc, 0);
  // b's manifest lists b's files, which carry the same names as a's but were never stamped.
  const r = run(
    ["verify", "--codes", a.codes, "--response", seenReply(a.codes), "--repo", SITE, "--manifest", b.manifest],
    a.env,
  );
  assert.equal(r.rc, 8, r.out);
  assert.match(r.out, /home-1440\.png/);
  assert.deepEqual(sightedFiles(a.done), []);
});
test("(l) a manifest row whose sha is not the stamped shot's bytes → 8, no record", { skip }, () => {
  const c = shotsCase();
  const rows = JSON.parse(readFileSync(c.manifest, "utf8"));
  rows[1].sha = "0000000000000000";
  writeFileSync(c.manifest, JSON.stringify(rows));
  assert.equal(stampFor(c, SITE, snapshot(SITE)).rc, 0);
  const r = run(
    ["verify", "--codes", c.codes, "--response", seenReply(c.codes), "--repo", SITE, "--manifest", c.manifest],
    c.env,
  );
  assert.equal(r.rc, 8, r.out);
  assert.match(r.out, /home-390\.png/);
  assert.deepEqual(sightedFiles(c.done), []);
});
test("(m) an inherited CODEX_REVIEW_REPO naming another repo cannot hide an edit to the target → 7", { skip }, () => {
  const elsewhere = join(TMP, `elsewhere-${++caseSeq}`);
  mkdirSync(elsewhere);
  for (const a of [
    ["init", "-q"],
    ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x"],
  ])
    execFileSync("git", ["-C", elsewhere, ...a]);
  const c = shotsCase();
  const env = { ...c.env, CODEX_REVIEW_REPO: elsewhere };
  assert.equal(
    run(["stamp", "--dir", c.dir, "--codes", c.codes, "--repo", SITE, "--served-tree", snapshot(SITE)], env).rc,
    0,
  );
  const reply = seenReply(c.codes);
  const r = withSiteEdit(() =>
    run(["verify", "--codes", c.codes, "--response", reply, "--repo", SITE, "--manifest", c.manifest], env),
  );
  assert.equal(r.rc, 7, r.out);
  assert.deepEqual(sightedFiles(c.done), []);
});

// ── a code or a hash that proves nothing ──
test("(n) a manifest row with an empty sha is not proven the stamped shot → 8", { skip }, () => {
  const c = shotsCase();
  const rows = JSON.parse(readFileSync(c.manifest, "utf8"));
  rows[0].sha = "";
  writeFileSync(c.manifest, JSON.stringify(rows));
  assert.equal(stampFor(c, SITE, snapshot(SITE)).rc, 0);
  const r = run(
    ["verify", "--codes", c.codes, "--response", seenReply(c.codes), "--repo", SITE, "--manifest", c.manifest],
    c.env,
  );
  assert.equal(r.rc, 8, r.out);
  assert.deepEqual(sightedFiles(c.done), []);
});
test("(o) a shot whose code was lost from the codes file and never returned → 8, no record", { skip }, () => {
  const c = shotsCase();
  assert.equal(stampFor(c, SITE, snapshot(SITE)).rc, 0);
  // Drop the phone row from the codes file, and answer only the desktop code.
  const keep = readFileSync(c.codes, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("home-1440.png\t"));
  writeFileSync(c.codes, `${keep.join("\n")}\n`);
  const r = run(
    ["verify", "--codes", c.codes, "--response", seenReply(c.codes), "--repo", SITE, "--manifest", c.manifest],
    c.env,
  );
  assert.equal(r.rc, 8, r.out);
  assert.match(r.out, /home-390\.png/);
  assert.deepEqual(sightedFiles(c.done), []);
});

// ── every stamped shot counts, manifest or not ──
test("(p) without a manifest, every stamped shot's code must come back → 8, no record, no SIGHTED line", {
  skip,
}, () => {
  const c = shotsCase();
  assert.equal(stampFor(c, RENDER_APP, snapshot(RENDER_APP)).rc, 0);
  const keep = readFileSync(c.codes, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("home-1440.png\t"));
  writeFileSync(c.codes, `${keep.join("\n")}\n`);
  const r = run(["verify", "--codes", c.codes, "--response", seenReply(c.codes), "--repo", RENDER_APP], c.env);
  assert.equal(r.rc, 8, r.out);
  assert.match(r.out, /home-390\.png/);
  assert.doesNotMatch(r.stdout, /SIGHTED/);
  assert.deepEqual(sightedFiles(c.done), []);
});
test("(q) a manifest sha shortened below screenshot.ts's 16 hex is not proof → 8", { skip }, () => {
  const c = shotsCase();
  const rows = JSON.parse(readFileSync(c.manifest, "utf8"));
  rows[0].sha = rows[0].sha.slice(0, 1);
  writeFileSync(c.manifest, JSON.stringify(rows));
  assert.equal(stampFor(c, SITE, snapshot(SITE)).rc, 0);
  const r = run(
    ["verify", "--codes", c.codes, "--response", seenReply(c.codes), "--repo", SITE, "--manifest", c.manifest],
    c.env,
  );
  assert.equal(r.rc, 8, r.out);
  assert.deepEqual(sightedFiles(c.done), []);
});

// ── final review ──
test("(r) the SIGHTED count is the stamped shots, not a codes file that lost a row", { skip }, () => {
  const c = shotsCase();
  assert.equal(stampFor(c, SITE, snapshot(SITE)).rc, 0);
  const reply = seenReply(c.codes); // both codes, written before the row is lost
  const keep = readFileSync(c.codes, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("home-1440.png\t"));
  writeFileSync(c.codes, `${keep.join("\n")}\n`);
  const r = run(["verify", "--codes", c.codes, "--response", reply, "--repo", SITE, "--manifest", c.manifest], c.env);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /^sight-check: SIGHTED — 2\/2 images verified\.$/m);
});

// ── a deck's slide shots: stamp refuses a capture that skipped any (step-3.8) ──
// A folder whose manifest.json lists a deck route (still rows with `slides` ≥ 2)
// must hold deck-<qaShotSlug(route)>-<WxH>-<NNN>.png for both shapes and every
// slide before any code is written; a folder with no manifest (a PDF's pages)
// is not checked for decks.
let deckN = 0;
function deckDir(rows: unknown, files: string[]): string {
  const dir = join(TMP, `deck-${deckN++}`);
  mkdirSync(dir);
  execFileSync("magick", ["-size", "200x100", "xc:#ffffff", join(dir, "index-1440.png")]);
  for (const f of files) execFileSync("magick", ["-size", "200x100", "xc:#ffffff", join(dir, f)]);
  if (rows !== undefined)
    writeFileSync(join(dir, "manifest.json"), typeof rows === "string" ? rows : JSON.stringify(rows));
  return dir;
}
const deckShots = (route: string, slides: number): string[] =>
  ["1280x720", "390x844"].flatMap((shape) =>
    Array.from(
      { length: slides },
      (_, i) => `deck-${qaShotSlug(route)}-${shape}-${String(i + 1).padStart(3, "0")}.png`,
    ),
  );
const stampDeck = (dir: string) =>
  run(["stamp", "--dir", dir, "--codes", join(dir, "..", `${dir.split("/").pop()}.tsv`)]);
const ROWS = [
  { route: "/", width: 1440, slides: 3 },
  { route: "/", width: 390, slides: 3 },
  { route: "/about", width: 1440, slides: 0 },
];

test("a deck's six shots all present: stamp codes them (0)", { skip }, () => {
  const r = stampDeck(deckDir(ROWS, deckShots("/", 3)));
  assert.equal(r.rc, 0, r.out);
  assert.match(r.stdout, /QA_SIGHT_COUNT=7/);
});

test("one deck shot missing: stamp exits 4 naming the route and the file, and stamps nothing", { skip }, () => {
  const missing = `deck-${qaShotSlug("/")}-390x844-003.png`;
  const dir = deckDir(
    ROWS,
    deckShots("/", 3).filter((f) => f !== missing),
  );
  const before = readFileSync(join(dir, "index-1440.png"));
  const r = stampDeck(dir);
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deck route \/ /);
  assert.ok(r.out.includes(missing), r.out);
  assert.ok(readFileSync(join(dir, "index-1440.png")).equals(before), "a shot was stamped before the refusal");
});

test("an extra slide shot cannot stand in for a missing one (4)", { skip }, () => {
  const missing = `deck-${qaShotSlug("/")}-390x844-003.png`;
  const files = [...deckShots("/", 3).filter((f) => f !== missing), `deck-${qaShotSlug("/")}-1280x720-004.png`];
  const r = stampDeck(deckDir(ROWS, files));
  assert.equal(r.rc, 4, r.out);
  assert.ok(r.out.includes(missing), r.out);
});

test("a directory named like a missing shot does not count (4)", { skip }, () => {
  const missing = `deck-${qaShotSlug("/")}-390x844-003.png`;
  const dir = deckDir(
    ROWS,
    deckShots("/", 3).filter((f) => f !== missing),
  );
  mkdirSync(join(dir, missing));
  const r = stampDeck(dir);
  assert.equal(r.rc, 4, r.out);
  assert.ok(r.out.includes(missing), r.out);
});

test("two deck routes that slug alike need both sets of shots (4 with one set, 0 with both)", { skip }, () => {
  const rows = [
    { route: "/", width: 1440, slides: 2 },
    { route: "/index", width: 1440, slides: 2 },
  ];
  const one = stampDeck(deckDir(rows, deckShots("/", 2)));
  assert.equal(one.rc, 4, one.out);
  assert.match(one.out, /deck route \/index /);
  const both = stampDeck(deckDir(rows, [...deckShots("/", 2), ...deckShots("/index", 2)]));
  assert.equal(both.rc, 0, both.out);
});

test("a manifest row without slides is not a deck (0)", { skip }, () => {
  const r = stampDeck(deckDir([{ route: "/", width: 1440 }], []));
  assert.equal(r.rc, 0, r.out);
});

test("a folder with no manifest.json (a PDF's pages) stamps as before (0)", { skip }, () => {
  const r = stampDeck(deckDir(undefined, []));
  assert.equal(r.rc, 0, r.out);
});

test("an unreadable manifest.json exits 2 naming it", { skip }, () => {
  const dir = deckDir("{not json", []);
  const r = stampDeck(dir);
  assert.equal(r.rc, 2, r.out);
  assert.ok(r.out.includes(join(dir, "manifest.json")), r.out);
});

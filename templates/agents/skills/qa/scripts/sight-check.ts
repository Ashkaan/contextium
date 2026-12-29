#!/usr/bin/env -S node --experimental-strip-types
// sight-check.ts — prove the visual reviewer actually LOOKED at the screenshots.
//
// Why this exists: when image `Read` breaks mid-session (a harness hook timing
// out is enough), the /qa step-4 reviewer subagent keeps returning confident,
// correctly-shaped findings computed from pixel arithmetic it ran in a shell
// instead of from looking, and the orchestrator reads them as a visual pass
// that never happened. The numbers are not wrong — they answer a narrower
// question: three cards measured "aligned" (equal heights, equal bottom gaps,
// bodies at the same y — all true) while visibly ragged, because their closing
// lines wrapped to different LINE COUNTS and nothing measured that. A brief that
// asks for measurements is exactly what a blind agent can satisfy.
//
// So the brief stops being the gate. `stamp` burns a random code into the pixels
// of every shot — a code that exists NOWHERE else: not in the DOM, not in the
// served HTML, not in the brief, not in the run dir. `verify` refuses the review
// unless the reviewer identifies every shot by its own code. A single glyph
// error still identifies an image when it is attributed to the right filename
// and only one stamp could match. Any recovery stays in the machine workflow.
//
// A deck shows one slide at a time, so its page shot is its first slide only.
// When the run dir holds `screenshot.ts`'s manifest.json, `stamp` first checks
// that every deck it lists (a route whose still rows carry `slides` ≥ 2) has
// all its slide shots, `deck-<qaShotSlug(route)>-<WxH>-<NNN>.png` at 1280x720
// and 390x844, as /qa step-3.8-deck takes them; a missing one is exit 4 before
// any code is written, so a skipped or cut-short walk halts the review rather
// than passing on slide 1. A folder with no manifest (a PDF's rendered pages)
// is not checked for decks.
//
// Both modes are pure string/pixel work in a local process, so this gate still
// fires when the ORCHESTRATOR's own image Read is dead — which is the exact
// condition it exists for.
//
// The stamper is ImageMagick (`magick`) when installed, and otherwise Playwright
// (sight-stamp.ts, the same strip drawn by a headless browser), so the gate
// runs on a stock Mac or Linux box. With neither, stamp halts.
//
// THE SIGHTED RECORD. A pass used to be printed and forgotten, so
// mark-qa-done.ts could write the "QA done" marker without one.
// On a `/qa --before` run (not `--dist`) and a `qa:render` pass, `stamp` takes
// `--repo <target>` and `--served-tree <sha>` — the snapshot /qa took right
// before the build those shots show — and refuses (7) when the target's tree
// has moved since; it records {target, tree} beside the codes. `verify --repo`
// then writes the record mark-qa-done.ts --tree reads (lib.ts qaSightStampPath)
// only when every code came back, the tree has not moved, the shots were
// stamped for this target, and — with `--manifest` — every shot screenshot.ts
// listed was stamped. `--after`, `--live` and `--dist` runs pass neither flag,
// so they verify as before and cannot mark a tree.
//
// peers:
//   .agents/skills/qa/SKILL.md            (step-4-fresh-review, step-4.5-fix-reverify)
//   .agents/skills/qa/scripts/screenshot.ts       (manifest.json)
//   .agents/skills/qa/scripts/deck-phone-fit.ts  (step-3.8's slide shots this checks for)
//   .agents/skills/qa/scripts/sight-stamp.ts
//   .agents/skills/qa/scripts/sight-validate.ts (the chain's shape test for that fallback)
//   .agents/skills/qa/scripts/lib.ts              (qaSightStampPath)
//   .agents/skills/qa/scripts/mark-qa-done.ts     (reads the sighted record)
//   .agents/skills/review/code-review.ts          (--snapshot, the tree)
//   .agents/skills/qa/scripts/tests/sight-check.test.ts
//   .agents/skills/qa/scripts/tests/sight-check-playwright.test.ts
//   .agents/skills/review/policy-review.ts  (the documented blind fallback: a
//                                            reviewer on another vendor)
//
// Usage:
//   sight-check.ts stamp  --dir <run-dir> [--codes <path>] [--repo <target> --served-tree <sha>]
//   sight-check.ts verify --codes <path> --response <file> [--response <file> ...]
//                         [--repo <target> [--manifest <manifest.json>]]
//
// Exit: 0 ok | 2 usage, or an unreadable manifest.json | 3 missing dependency
//       4 nothing stamped, or a deck's slide shots missing
//       5 no codes file (stamp never ran — absence is NEVER a pass)
//       6 BLIND REVIEW — codes missing from the response
//       7 the tree moved since it was served or stamped, the shots were stamped
//         without --repo, or for another target — no record written
//       8 a manifest shot was never stamped, so never proven seen — no record

import { spawnSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { qaPlaywrightNodeModules, qaShotSlug, qaSightStampPath, qaTargetTree } from "./lib.ts";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

/** The shapes /qa step-3.8-deck shoots every slide of a deck at. */
const DECK_SHAPES = ["1280x720", "390x844"];

async function main(): Promise<void> {
  const err = (line: string): void => {
    process.stderr.write(`${line}\n`);
  };

  // Skip common look-alikes before the reviewer sees the image.
  const ALPHABET = "23467894ABCDEFGHJKMNPQRTUVWXYZ";
  const CODE_LEN = 6;

  // The fallback reviewer is handed at most 8 images per call: past that, vision
  // models start skimming. Larger runs are batched.
  const ROUTER_IMAGE_MAX = 8;

  function newCode(): string {
    let out = "";
    for (let i = 0; i < CODE_LEN; i++) out += ALPHABET[randomInt(ALPHABET.length)];
    return out;
  }

  // POSIX `cksum`'s CRC: the default codes path is named by it, so a codes file
  // stamped before this was TypeScript is still the one `verify` finds.
  const CRC_TABLE = Array.from({ length: 256 }, (_, i) => {
    let c = i << 24;
    for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
    return c >>> 0;
  });
  function cksum(text: string): string {
    const bytes = Buffer.from(text);
    let crc = 0;
    const step = (byte: number): void => {
      crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]) >>> 0;
    };
    for (const b of bytes) step(b);
    for (let n = bytes.length; n > 0; n = Math.floor(n / 256)) step(n & 0xff);
    return `${~crc >>> 0}${bytes.length}`;
  }

  // Codes live OUTSIDE the run dir on purpose: the reviewer is handed the run dir,
  // and a codes file sitting next to the PNGs is a text answer to a picture
  // question.
  function defaultCodesPath(dir: string): string {
    const cache = process.env.QA_SIGHT_DIR || join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "qa-sight");
    mkdirSync(cache, { recursive: true });
    return `${cache}/${cksum(dir)}.codes`;
  }

  function fallbackBanner(): void {
    // Named here, not left for the operator to rediscover. The review chain puts
    // the review on a different vendor from the author, the independence the
    // review gate wants anyway, and leaves out every vendor named as a writer. A
    // vendor in the chain that cannot open images cannot return the codes, so
    // this same gate catches it.
    process.stderr.write(`
  ROUTE AROUND IT — run the review through the review chain instead of a
  subagent whose image Read is dead. The artifact is the list of PNGs the
  pass stamped (a render-only pass writes no manifest); the brief names the
  same PNG paths to open:

    find <run-dir> -maxdepth 1 -name '*.png' | sort > <shots.txt>
    POLICY_CHAIN_AUTHOR_VENDORS=<all writer providers> \\
    POLICY_CHAIN_GROK_TOOLS=read_file \\
    POLICY_CHAIN_VALIDATOR=.agents/skills/qa/scripts/sight-validate.ts \\
    QA_SIGHT_CODES=<codes> \\
    node --experimental-strip-types .agents/skills/review/policy-review.ts adversarial-review \\
      <shots.txt> <brief.txt>   > <response>.txt

  The authors are every provider that wrote the pages or their fixes (in T3
  Code also POLICY_CHAIN_AUTHOR_THREAD_ID, the writing thread). read_file lets
  Grok open the PNGs; the validator passes over any vendor whose answer lacks
  the codes. One wrong character in a code still counts when it is given for
  the right file name and only one stamp could match. Then verify THAT response
  with this same gate. Max ${ROUTER_IMAGE_MAX} images per call: batch larger runs, keep
  each reply in its own file, and pass them all to one verify, a --response each.
  The brief must still carry the rubric and the "transcribe the QA SIGHT CODE"
  instruction, and it must NEVER carry the codes. If no vendor can see, report
  the visual review as not done. Never ask the user to read the codes back.
`);
  }

  type ShotCode = { shot: string; code: string };

  function codeRows(text: string, file: string): ShotCode[] {
    const rows: ShotCode[] = [];
    const lines = text.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (!line) continue;
      const match = /^([^\t]+)\t([A-Z0-9]{6})$/.exec(line);
      if (!match) {
        err(`sight-check.ts: malformed stamp at ${file}:${index + 1}: ${line}`);
        fallbackBanner();
        exit(5);
      }
      rows.push({ shot: match[1], code: match[2] });
    }
    return rows;
  }

  function distance(a: string, b: string): number {
    return [...a].filter((letter, i) => letter !== b[i]).length;
  }

  type Answer = { code: string; bare: boolean };

  function readAnswers(response: string, filenames: string): Map<string, Answer[]> {
    const answers = new Map<string, Answer[]>();
    const unreadable = new Set<string>();
    const assignment = new RegExp(
      `(?:^|(?<=\\s))\x60?(${filenames})\x60?\\s*=\\s*\x60?([a-z0-9]{6})(?![a-z0-9_])\x60?`,
      "gi",
    );
    const refusal = new RegExp(`^(?:UNREADABLE|could not open(?: the image)?)\\s+\x60?(${filenames})\x60?[.!]?$`, "i");
    for (const line of response.split(/\r?\n/)) {
      const entry = line
        .trim()
        .replace(/^(?:[-*]|\d+[.)])\s+/, "")
        .replaceAll("**", "");
      for (const match of entry.matchAll(assignment)) {
        const shot = match[1].toLowerCase();
        const answer = { code: match[2].toUpperCase(), bare: match[0] === entry };
        const prior = answers.get(shot);
        if (prior) prior.push(answer);
        else answers.set(shot, [answer]);
      }
      const blocked = refusal.exec(entry);
      if (blocked) unreadable.add(blocked[1].toLowerCase());
    }
    for (const shot of unreadable) answers.delete(shot);
    return answers;
  }

  function checkResponses(rows: ShotCode[], responses: string[]): { missing: string[]; corrected: number } {
    // Rechecks get their own reply file. A report about one batch cannot
    // invalidate an independent positive answer in another batch.
    const filenames = rows.map((row) => row.shot.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|");
    const batches = responses.map((response) => readAnswers(response, filenames));
    const missing: string[] = [];
    let corrected = 0;
    for (const row of rows) {
      const answers = batches.flatMap((batch) => batch.get(row.shot.toLowerCase()) ?? []);
      if (answers.some((answer) => answer.code === row.code)) continue;
      if (
        answers.some(
          (answer) =>
            answer.bare &&
            distance(answer.code, row.code) === 1 &&
            !rows.some((other) => other !== row && distance(answer.code, other.code) <= 1),
        )
      ) {
        corrected++;
      } else {
        missing.push(row.shot);
      }
    }
    return { missing, corrected };
  }

  function printResult(total: number, corrected: number): void {
    process.stdout.write(`sight-check: SIGHTED — ${total}/${total} images verified.\n`);
    if (corrected)
      process.stdout.write(
        `sight-check: ${corrected} single-character ${corrected === 1 ? "error" : "errors"} resolved against the named images.\n`,
      );
  }

  /** `--flag value` pairs; an unknown flag is a usage error naming the mode. */
  function parseFlags(mode: string, args: string[], known: string[]): Map<string, string> {
    const flags = new Map<string, string>();
    for (let i = 0; i < args.length; i += 2) {
      if (!known.includes(args[i])) {
        err(`sight-check.ts ${mode}: unknown arg '${args[i]}'`);
        exit(2);
      }
      flags.set(args[i], args[i + 1] ?? "");
    }
    return flags;
  }

  /** An executable regular file of that name on PATH — `command -v`. */
  function onPath(name: string): boolean {
    return (process.env.PATH ?? "").split(":").some((dir) => {
      const candidate = join(dir || ".", name);
      try {
        accessSync(candidate, constants.X_OK);
        return statSync(candidate).isFile();
      } catch {
        return false;
      }
    });
  }

  /**
   * Exit 4 naming each deck route and every slide shot it lacks, when the run
   * dir's manifest.json lists a deck; exit 2 on a manifest that cannot be read.
   * `have` is the regular .png files stamp is about to code, so a directory or
   * an extra slide's shot never stands in for a missing one.
   */
  function deckShotsPresent(dir: string, have: Set<string>): void {
    const file = join(dir, "manifest.json");
    if (!existsSync(file)) return;
    let rows: unknown;
    try {
      rows = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      err(`sight-check.ts: cannot read ${file}: ${(e as Error).message}`);
      exit(2);
    }
    if (!Array.isArray(rows)) {
      err(`sight-check.ts: ${file} is not a list of rows`);
      exit(2);
    }
    const most = new Map<string, number>();
    for (const r of rows as { route?: unknown; slides?: unknown }[]) {
      if (r === null || typeof r !== "object" || typeof r.route !== "string") continue;
      const n = typeof r.slides === "number" && Number.isInteger(r.slides) ? r.slides : 0;
      most.set(r.route, Math.max(most.get(r.route) ?? 0, n));
    }
    let short = false;
    for (const [route, slides] of most) {
      if (slides < 2) continue;
      const missing: string[] = [];
      for (const shape of DECK_SHAPES)
        for (let n = 1; n <= slides; n++) {
          const name = `deck-${qaShotSlug(route)}-${shape}-${String(n).padStart(3, "0")}.png`;
          if (!have.has(name)) missing.push(name);
        }
      if (missing.length === 0) continue;
      short = true;
      err(
        `sight-check.ts: deck route ${route} (${slides} slides) is missing ${missing.length} of its ${slides * DECK_SHAPES.length} slide shots — run /qa step-3.8-deck into this folder: ${missing.join(", ")}`,
      );
    }
    if (short) exit(4);
  }

  /** Run magick; a failure stops the script with magick's own status, as `set -e` did. */
  function magick(args: string[]): string {
    const run = spawnSync("magick", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    if (run.status !== 0) exit(run.status ?? 1);
    return run.stdout.replace(/\n+$/, "");
  }

  /** The target's tree, as interaction-check.ts and mark-qa-done.ts key it:
   *  code-review.ts --snapshot run in the target, which finds its git root. */
  function snapshot(target: string): string {
    const tree = qaTargetTree(target);
    if (tree === null) {
      err(`sight-check.ts: could not snapshot the tree of ${target}`);
      exit(1);
    }
    return tree;
  }

  /** --repo names a directory; returned resolved, the path mark-qa-done.ts keys on. */
  function targetDir(given: string, mode: string): string {
    if (!given || !existsSync(given) || !statSync(given).isDirectory()) {
      err(`sight-check.ts ${mode}: --repo is not a directory: '${given}'`);
      exit(2);
    }
    return resolve(given);
  }

  // ── stamp ──────────────────────────────────────────────────────────────────
  function cmdStamp(args: string[]): void {
    const flags = parseFlags("stamp", args, ["--dir", "--codes", "--repo", "--served-tree"]);
    const given = flags.get("--dir") ?? "";
    if (!given || !existsSync(given) || !statSync(given).isDirectory()) {
      err("usage: sight-check.ts stamp --dir <run-dir> [--codes <path>] [--repo <target> --served-tree <sha>]");
      exit(2);
    }
    const repoGiven = flags.has("--repo");
    const served = flags.get("--served-tree") ?? "";
    if (repoGiven !== flags.has("--served-tree") || (flags.has("--served-tree") && !/^[0-9a-f]{40,64}$/.test(served))) {
      err("sight-check.ts stamp: --repo and --served-tree <tree sha> come together");
      exit(2);
    }
    let target = "";
    let tree = "";
    if (repoGiven) {
      target = targetDir(flags.get("--repo") ?? "", "stamp");
      // The tree /qa took right before the build these shots show. An edit
      // since then means the shots are of other bytes than the tree now.
      tree = snapshot(target);
      if (tree !== served) {
        err(
          `sight-check.ts: the tree of ${target} moved since it was served (${served.slice(0, 12)} → ${tree.slice(0, 12)}) — rebuild, re-shoot, and stamp again.`,
        );
        exit(7);
      }
    }
    const dir = resolve(given);
    let pwNodeModules: string | undefined;
    if (!onPath("magick")) {
      pwNodeModules = qaPlaywrightNodeModules();
      if (pwNodeModules === undefined) {
        err(
          "sight-check.ts: neither ImageMagick nor Playwright is available — cannot stamp, so sight cannot be proven.",
        );
        err("sight-check.ts: HALT rather than dispatch an unverifiable review.");
        exit(3);
      }
      err("sight-check.ts: no ImageMagick — stamping with Playwright");
    }
    const codes = flags.get("--codes") || defaultCodesPath(dir);

    const shots = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".png"))
      .map((e) => join(dir, e.name))
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    if (shots.length === 0) {
      err(`sight-check.ts: no PNGs at ${dir} — nothing to review, nothing to stamp.`);
      exit(4);
    }

    deckShotsPresent(dir, new Set(shots.map((p) => basename(p))));

    writeFileSync(codes, "");
    // A tree left from an earlier stamp of the same codes path must not certify these shots.
    rmSync(`${codes}.tree`, { force: true });
    // Each shot's own path and its bytes before the stamp — the sha screenshot.ts
    // wrote into the manifest — so verify can tell a stamped shot from another
    // run's file of the same name.
    const stampedShots: { path: string; sha: string; code?: string }[] = shots.map((png) => ({
      path: png,
      sha: createHash("sha256").update(readFileSync(png)).digest("hex"),
    }));
    for (const png of shots) {
      const code = newCode();
      if (pwNodeModules !== undefined) {
        const run = spawnSync(
          process.execPath,
          ["--experimental-strip-types", join(SCRIPT_DIR, "sight-stamp.ts"), dirname(pwNodeModules), png, code],
          { stdio: ["ignore", "ignore", "inherit"] },
        );
        const rc = run.status ?? 1;
        if (rc === 0) {
          renameSync(`${png}.stamped`, png);
          appendFileSync(codes, `${basename(png)}\t${code}\n`);
          const marked = stampedShots.find((s) => s.path === png);
          if (marked) marked.code = code;
          continue;
        }
        rmSync(`${png}.stamped`, { force: true });
        rmSync(codes, { force: true });
        if (rc === 4) {
          err(
            `sight-check.ts: the stamp rendered blank on ${basename(png)} (no font?) — a code nobody can read is an unpassable gate.`,
          );
        } else {
          err(`sight-check.ts: the Playwright stamper failed on ${basename(png)} (exit ${rc}).`);
        }
        exit(4);
      }
      const w = magick(["identify", "-format", "%w", png]);
      const h = magick(["identify", "-format", "%h", png]);
      // Appended BELOW the shot, so every y-coordinate in the page is unchanged
      // and the reviewer's geometry stays valid. The type shrinks with a narrow
      // shot: the 21-character line is about 12.6 times its point size wide, so
      // at 30pt it ran off both edges of a 320px phone shot and the code could
      // not be read.
      const pointsize = Math.min(30, Math.floor((Number(w) - 24) / 13));
      magick([
        png,
        "(",
        "-size",
        `${w}x56`,
        "xc:#101010",
        "-fill",
        "#f5f5f5",
        "-pointsize",
        String(pointsize),
        "-gravity",
        "center",
        "-annotate",
        "0",
        `QA SIGHT CODE  ${code}`,
        ")",
        "-append",
        `${png}.stamped`,
      ]);
      const ink = magick([
        `${png}.stamped`,
        "-crop",
        `${w}x56+0+${h}`,
        "+repage",
        "-format",
        "%[fx:standard_deviation]",
        "info:",
      ]);
      if (Number.parseFloat(ink) > 0.01) {
        renameSync(`${png}.stamped`, png);
        appendFileSync(codes, `${basename(png)}\t${code}\n`);
        const marked = stampedShots.find((s) => s.path === png);
        if (marked) marked.code = code;
      } else {
        rmSync(`${png}.stamped`, { force: true });
        err(
          `sight-check.ts: the stamp rendered blank on ${basename(png)} (no font?) — a code nobody can read is an unpassable gate.`,
        );
        rmSync(codes, { force: true });
        exit(4);
      }
    }

    if (repoGiven) writeFileSync(`${codes}.tree`, `${JSON.stringify({ target, tree, shots: stampedShots })}\n`);

    process.stdout.write(`QA_SIGHT_CODES=${codes}\n`);
    process.stdout.write(`QA_SIGHT_COUNT=${shots.length}\n`);
    // A shell comment with no redirect in it: callers source this output, and
    // one that merged stderr in turned "21 shots > 8" into a file named `8`.
    if (shots.length > ROUTER_IMAGE_MAX) {
      err(
        `# sight-check.ts: ${shots.length} shots, more than the fallback reviewer's ${ROUTER_IMAGE_MAX} per call — the fallback reviewer needs batching.`,
      );
    }
  }

  // ── verify ─────────────────────────────────────────────────────────────────
  function cmdVerify(args: string[]): void {
    const flags = parseFlags("verify", args, ["--codes", "--response", "--repo", "--manifest"]);
    const codes = flags.get("--codes") ?? "";
    const responses = args.filter((_, index) => index % 2 === 1 && args[index - 1] === "--response");
    if (!codes || responses.length === 0 || args.length % 2 !== 0) {
      err("usage: sight-check.ts verify --codes <path> --response <file> [--repo <target> [--manifest <path>]]");
      exit(2);
    }
    if (flags.has("--manifest") && !flags.has("--repo")) {
      err("sight-check.ts verify: --manifest goes with --repo");
      exit(2);
    }
    const target = flags.has("--repo") ? targetDir(flags.get("--repo") ?? "", "verify") : "";
    const manifest = flags.has("--manifest") ? resolve(flags.get("--manifest") ?? "") : "";
    const rows = manifest ? manifestRows(manifest) : [];
    for (const response of responses) {
      if (!existsSync(response) || !statSync(response).isFile()) {
        err(`sight-check.ts: no response file at ${response}`);
        exit(2);
      }
    }
    if (!existsSync(codes) || statSync(codes).size === 0) {
      err(`sight-check.ts: no codes at ${codes} — stamp never ran, so nothing about this review is proven.`);
      err("sight-check.ts: HALT. An unstamped run can never PASS this gate; re-shoot and stamp.");
      fallbackBanner();
      exit(5);
    }

    const said = responses.map((response) => readFileSync(response, "utf8"));
    const checks = codeRows(readFileSync(codes, "utf8"), codes);
    if (checks.length === 0) {
      err(`sight-check.ts: ${codes} has no usable set of stamps.`);
      fallbackBanner();
      exit(5);
    }
    const { missing, corrected } = checkResponses(checks, said);

    if (missing.length === 0) {
      // Bound to a tree, the pass is announced only once the record's own checks hold.
      if (target) recordSighted(target, codes, manifest, rows, said);
      else printResult(checks.length, corrected);
      return;
    }

    err("");
    err("  ================================================================");
    err("  BLIND REVIEW REJECTED — this is not a visual pass. Do not report it as one.");
    err("  ================================================================");
    err(`  ${checks.length - missing.length}/${checks.length} images verified. Missing for: ${missing.join(" ")}`);
    err("");
    err("  A reviewer that cannot open the picture still returns well-formed");
    err("  findings with real pixel numbers — computed, not seen. Those numbers");
    err("  answer a narrower question than the one asked.");
    fallbackBanner();
    exit(6);
  }

  type Row = { route?: unknown; width?: unknown; path?: unknown; sha?: unknown };

  /** screenshot.ts's manifest.json: a non-empty array of {route, width, path, sha}. */
  function manifestRows(manifest: string): Row[] {
    let rows: unknown;
    try {
      rows = JSON.parse(readFileSync(manifest, "utf8"));
    } catch {
      err(`sight-check.ts: --manifest is not readable JSON: ${manifest}`);
      exit(2);
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      err(`sight-check.ts: ${manifest} lists no shots`);
      exit(2);
    }
    return rows as Row[];
  }

  // What mark-qa-done.ts --tree reads at step-6: which shots were seen, on which
  // tree, and that they are every shot the manifest lists. Written only on
  // SIGHTED, so a blind or partial review leaves no record.
  function recordSighted(target: string, codes: string, manifest: string, rows: Row[], said: string[]): void {
    let stamped: { target?: unknown; tree?: unknown; shots?: unknown } | null = null;
    try {
      stamped = JSON.parse(readFileSync(`${codes}.tree`, "utf8"));
    } catch {
      stamped = null;
    }
    if (!stamped || typeof stamped.tree !== "string" || !stamped.tree) {
      err("sight-check.ts: no recorded tree — the shots were stamped without --repo, so no tree is proven seen.");
      err("sight-check.ts: re-shoot, stamp with --repo and --served-tree, and review again.");
      exit(7);
    }
    if (stamped.target !== target) {
      err(`sight-check.ts: the shots were stamped for ${String(stamped.target)}, not ${target} — no record written.`);
      exit(7);
    }
    const tree = snapshot(target);
    if (stamped.tree !== tree) {
      err(
        `sight-check.ts: the shots were stamped on ${stamped.tree.slice(0, 12)} and the tree is now ${tree.slice(0, 12)} — re-shoot, stamp, and review again.`,
      );
      exit(7);
    }
    // Every shot this stamp marked must have its own code back in the reply —
    // the stamp's record of each code is what is checked, since the codes file
    // alone can lose a row. And every manifest row must be one of those shots:
    // its full path, holding the bytes screenshot.ts hashed (its 16-hex sha, a
    // prefix of ours).
    const marked = Array.isArray(stamped.shots)
      ? (stamped.shots as { path?: unknown; sha?: unknown; code?: unknown }[])
      : [];
    const valid: ShotCode[] = [];
    const invalid: string[] = [];
    for (const shot of marked) {
      if (typeof shot.path === "string" && typeof shot.code === "string" && /^[A-Z0-9]{6}$/.test(shot.code)) {
        valid.push({ shot: basename(shot.path), code: shot.code });
      } else {
        invalid.push(String(shot.path ?? "unknown stamped path"));
      }
    }
    const { missing, corrected } = checkResponses(valid, said);
    const unseen = [
      ...invalid,
      ...missing,
      ...rows
        .filter((r) => {
          const hit = marked.find((s) => s.path === resolve(String(r.path ?? "")));
          if (!hit || typeof hit.sha !== "string") return true;
          return typeof r.sha !== "string" || !/^[0-9a-f]{16,64}$/.test(r.sha) || !hit.sha.startsWith(r.sha);
        })
        .map((r) => String(r.path ?? "")),
    ];
    if (marked.length === 0 || unseen.length) {
      err(
        `sight-check.ts: ${unseen.length || "no"} shot(s) were not proven seen — never stamped, stamped with other bytes, or their code did not come back: ${unseen.join(" ")}`,
      );
      exit(8);
    }
    const shots = marked.map((s) => basename(String(s.path)));
    const stamp = qaSightStampPath(target, tree);
    mkdirSync(dirname(stamp), { recursive: true });
    writeFileSync(
      stamp,
      `${JSON.stringify(
        {
          target,
          tree,
          shots,
          manifest: manifest || null,
          rows: rows.map((r) => ({ route: r.route, width: r.width, file: basename(String(r.path ?? "")), sha: r.sha })),
          response: createHash("sha256")
            .update(said.length === 1 ? said[0] : JSON.stringify(said))
            .digest("hex"),
          at: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
    // Counted from the stamp's own record of the shots, which every check above used.
    printResult(marked.length, corrected);
    process.stdout.write(`sight-check: recorded ${basename(stamp)}\n`);
  }

  const [mode = "", ...rest] = process.argv.slice(2);
  if (mode === "stamp") cmdStamp(rest);
  else if (mode === "verify") cmdVerify(rest);
  else {
    err("usage: sight-check.ts {stamp|verify} ...");
    exit(2);
  }
}

await runToExit(main);

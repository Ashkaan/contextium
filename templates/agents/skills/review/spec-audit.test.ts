// spec-audit.test.ts — peer of spec-audit.ts: what the reviewer is handed.
// The vendor is a stub that records its prompt, so no live chain is called.
//
// Run: node --test --experimental-strip-types .agents/skills/review/spec-audit.test.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
// node:sqlite through a child Node that has it (tests/sqlite-child.ts): on
// Node 22.5–22.12 it loads only behind a flag this suite cannot give itself.
import { DatabaseSync } from "../close/scripts/tests/sqlite-child.ts";
import { CHILD_LIMIT_MS } from "../../packages/test-limits/test-limits.ts";

const SUT = join(dirname(fileURLToPath(import.meta.url)), "spec-audit.ts");
const tmp = mkdtempSync(join(tmpdir(), "spec-audit-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
// A path as one bash word, whatever the temp folder's name holds (a space, an
// apostrophe): every path a stub's source names goes through this.
function shq(s: string): string {
  return `'${s.replaceAll("'", "'\\''")}'`;
}

writeFileSync(`${tmp}/vendor`, `#!/usr/bin/env bash\ncat >${shq(`${tmp}/prompt.txt`)}\necho NO_FINDINGS\n`);
writeFileSync(`${tmp}/resolver`, "#!/usr/bin/env bash\necho stub-model\n");
chmodSync(`${tmp}/vendor`, 0o755);
chmodSync(`${tmp}/resolver`, 0o755);

function audit(target: string): number | null {
  rmSync(`${tmp}/prompt.txt`, { force: true });
  return spawnSync(process.execPath, ["--experimental-strip-types", SUT, target, "brief"], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: tmp,
      T3CODE_HOME: tmp,
      WORKBENCH_THREAD_ID: "",
      POLICY_CHAIN_AUTHOR_THREAD_ID: "",
      POLICY_CHAIN_AUTHOR_VENDORS: "claude",
      CODEX_BIN: `${tmp}/vendor`,
      GROK_BIN: `${tmp}/vendor`,
      POLICY_CHAIN_RESOLVER: `${tmp}/resolver`,
    },
    timeout: CHILD_LIMIT_MS,
  }).status;
}
const prompt = (): string => readFileSync(`${tmp}/prompt.txt`, "utf8");

test("executable SPEC audit excludes Codex authors and refuses missing provenance", () => {
  const file = join(tmp, "author-spec.md");
  writeFileSync(file, "SPEC with an original Codex author\n");
  const policy = join(tmp, "author-policy.json");
  writeFileSync(
    policy,
    JSON.stringify({
      rows: {
        "adversarial-review": {
          chain: [
            { vendor: "codex", model: "codex", tracks: "gpt-{v}-sol" },
            { vendor: "grok", model: "grok", tracks: "grok-{v}" },
          ],
        },
      },
    }),
  );
  for (const authors of ["codex", ""]) {
    const r = spawnSync(process.execPath, ["--experimental-strip-types", SUT, file, "brief"], {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: tmp,
        T3CODE_HOME: tmp,
        POLICY_CHAIN_AUTHOR_THREAD_ID: "",
        WORKBENCH_THREAD_ID: "",
        POLICY_CHAIN_AUTHOR_VENDORS: authors,
        POLICY_JSON: policy,
        CODEX_BIN: `${tmp}/vendor`,
        GROK_BIN: `${tmp}/vendor`,
        POLICY_CHAIN_RESOLVER: `${tmp}/resolver`,
      },
    });
    assert.equal(r.status, authors ? 0 : 2, r.stderr);
    if (authors) assert.match(r.stderr, /answered: grok\//);
    else assert.doesNotMatch(r.stderr, /answered:/);
  }
});
test("a wrong-shaped answer, then a reviewer that lost its files: 125 names what happened to each", () => {
  const dir = `${tmp}/lost-125`;
  mkdirSync(dir, { recursive: true });
  const file = join(tmp, "lost-125-spec.md");
  writeFileSync(file, "SPEC reviewed while the temp folder is emptied\n");
  const policy = join(tmp, "lost-125-policy.json");
  writeFileSync(
    policy,
    JSON.stringify({
      rows: {
        "adversarial-review": {
          chain: [
            { vendor: "codex", model: "codex", tracks: "gpt-{v}-sol" },
            { vendor: "grok", model: "grok", tracks: "grok-{v}" },
          ],
        },
      },
    }),
  );
  writeFileSync(`${tmp}/prose`, "#!/usr/bin/env bash\necho 'I read it and it looks fine.'\n");
  writeFileSync(
    `${tmp}/wipe-grok`,
    `#!/usr/bin/env bash\ncase "$TMPDIR" in ${shq(dir)}) rm -rf "$TMPDIR"/* || exit 98 ;; *) exit 99 ;; esac\necho '{"text":"NO_FINDINGS"}'\n`,
  );
  chmodSync(`${tmp}/prose`, 0o755);
  chmodSync(`${tmp}/wipe-grok`, 0o755);
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SUT, file, "brief"], {
    encoding: "utf8",
    env: {
      ...process.env,
      TMPDIR: dir,
      HOME: tmp,
      T3CODE_HOME: tmp,
      POLICY_CHAIN_AUTHOR_THREAD_ID: "",
      WORKBENCH_THREAD_ID: "",
      POLICY_CHAIN_AUTHOR_VENDORS: "claude",
      POLICY_JSON: policy,
      CODEX_BIN: `${tmp}/prose`,
      GROK_BIN: `${tmp}/wipe-grok`,
      POLICY_CHAIN_RESOLVER: `${tmp}/resolver`,
    },
    timeout: CHILD_LIMIT_MS,
  });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /codex answered in the wrong shape/);
  assert.match(r.stderr, /grok's working files were removed mid-run/);
  assert.match(r.stderr, /At least one slot answered, but not in the shape this round accepts/);
  assert.doesNotMatch(r.stderr, /Every slot answered/);
});

// `grep -E <re> prompt.txt`, joined as `$(...)` would read it.
const grepLines = (re: RegExp): string =>
  prompt()
    .split("\n")
    .filter((l) => re.test(l))
    .join("\n");

function t(label: string, expected: string | number | null, actual: string | number | null): void {
  assert.equal(actual, expected, `${label}\n  expected: [${expected}]\n  actual  : [${actual}]`);
}

test("a spec folder: every design file, each under its own header, in a fixed order", () => {
  const d = `${tmp}/specs/001-a`;
  mkdirSync(d, { recursive: true });
  writeFileSync(`${d}/spec.md`, "SPEC BODY\n");
  writeFileSync(`${d}/plan.md`, "PLAN BODY\n");
  writeFileSync(`${d}/tasks.md`, "TASKS BODY\n");
  writeFileSync(`${d}/research.md`, "RESEARCH BODY\n");
  writeFileSync(`${d}/report.md`, "REPORT BODY\n");
  t("a folder audits cleanly", 0, audit(d));
  t(
    "the folder's four files, headed, in order",
    "=== spec.md ===\nSPEC BODY\n=== plan.md ===\nPLAN BODY\n=== tasks.md ===\nTASKS BODY\n=== research.md ===\nRESEARCH BODY",
    grepLines(/^(=== |[A-Z]+ BODY)/),
  );
  t("report.md is not design, and is not sent", "", grepLines(/REPORT BODY/));

  // data-model.md and contracts/ ride along when the plan produced them
  writeFileSync(`${d}/data-model.md`, "MODEL BODY\n");
  mkdirSync(`${d}/contracts`, { recursive: true });
  writeFileSync(`${d}/contracts/api.yaml`, "API BODY\n");
  audit(d);
  t(
    "data-model and contracts are sent after research",
    "=== research.md ===\n=== data-model.md ===\n=== contracts/api.yaml ===",
    grepLines(/^=== /).split("\n").slice(-3).join("\n"),
  );
  rmSync(`${d}/data-model.md`);
  rmSync(`${d}/contracts`, { recursive: true });

  // A folder missing tasks and research sends what it has
  rmSync(`${d}/tasks.md`);
  rmSync(`${d}/research.md`);
  audit(d);
  t("a partial folder sends what it has", "=== spec.md ===\n=== plan.md ===", grepLines(/^=== /));
});

test("no spec.md, no plan.md, or an empty folder is a caller error — nothing is sent", () => {
  mkdirSync(`${tmp}/norspec`, { recursive: true });
  writeFileSync(`${tmp}/norspec/research.md`, "R\n");
  writeFileSync(`${tmp}/norspec/plan.md`, "P\n");
  t("a folder without spec.md exits 2", 2, audit(`${tmp}/norspec`));
  t("a folder without spec.md is never sent", "no", existsSync(`${tmp}/prompt.txt`) ? "yes" : "no");
  mkdirSync(`${tmp}/noplan`, { recursive: true });
  writeFileSync(`${tmp}/noplan/spec.md`, "S\n");
  t("a folder without plan.md exits 2", 2, audit(`${tmp}/noplan`));

  mkdirSync(`${tmp}/empty`, { recursive: true });
  t("an empty folder exits 2", 2, audit(`${tmp}/empty`));
});

test("a single file still works, with no headers", () => {
  writeFileSync(`${tmp}/x.spec.md`, "LEGACY BODY\n");
  t("a file audits cleanly", 0, audit(`${tmp}/x.spec.md`));
  const headers = grepLines(/^=== /) === "" ? 0 : grepLines(/^=== /).split("\n").length;
  t(
    "a file is sent whole, unheaded",
    "LEGACY BODY|",
    `${headers === 0 ? "" : headers}${prompt().includes("LEGACY BODY") ? "LEGACY BODY" : ""}|`,
  );
});

// The reviewer is held to AGENTS.md § Standards, which names no validation
// library. A prompt that demanded one library at every boundary held a spec
// for a dependency-free service to that rule through two rounds, although the
// owner had chosen hand-written checks.
test("the standards the reviewer is held to name no library AGENTS.md does not", () => {
  const d = `${tmp}/specs/003-c`;
  mkdirSync(d, { recursive: true });
  writeFileSync(`${d}/spec.md`, "SPEC BODY\n");
  writeFileSync(`${d}/plan.md`, "PLAN BODY\n");
  t("the folder audits cleanly", 0, audit(d));
  t("the prompt does not demand Zod", "", grepLines(/zod/i));
  t(
    "the prompt still holds the reviewer to AGENTS.md's Standards",
    "true",
    String(prompt().includes("AGENTS.md at the repo root")),
  );
});

// /spec-audit runs this program by path, without `node` (.agents/skills/spec-audit/SKILL.md
// step 4), so it must stay executable and its shebang must run it.
test("invoked directly by path, as the skill runs it, the program runs", () => {
  const r = spawnSync(SUT, [], { encoding: "utf8" });
  assert.equal(r.error, undefined, `direct invocation failed to start: ${r.error?.message}`);
  t("no arguments is a usage error", 2, r.status);
  assert.match(r.stderr, /^Usage: /);
});

// The chain's shape gate and the sentinel count must read lines the same way.
// A vendor answering `NO_FINDINGS\r\n` was accepted by the gate (a JS `m`-flag
// `$` matches before `\r`), which stopped the fallback, and then rejected by the
// line counter — a clean primary answer that failed the audit.
test("a CRLF NO_FINDINGS is one answer to every gate: a clean audit", () => {
  const d = `${tmp}/crlf`;
  mkdirSync(d, { recursive: true });
  writeFileSync(`${d}/spec.md`, "SPEC BODY\n");
  writeFileSync(`${d}/plan.md`, "PLAN BODY\n");
  writeFileSync(`${tmp}/crlf-vendor`, "#!/usr/bin/env bash\ncat >/dev/null\nprintf 'NO_FINDINGS\\r\\n'\n");
  chmodSync(`${tmp}/crlf-vendor`, 0o755);
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SUT, d, "brief"], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: tmp,
      T3CODE_HOME: tmp,
      WORKBENCH_THREAD_ID: "",
      POLICY_CHAIN_AUTHOR_THREAD_ID: "",
      POLICY_CHAIN_AUTHOR_VENDORS: "claude",
      CODEX_BIN: `${tmp}/crlf-vendor`,
      GROK_BIN: `${tmp}/crlf-vendor`,
      POLICY_CHAIN_RESOLVER: `${tmp}/resolver`,
    },
    timeout: CHILD_LIMIT_MS,
  });
  t(`a CRLF sentinel audits clean (stderr: ${r.stderr})`, 0, r.status);
  assert.match(r.stderr, /audited clean \(NO_FINDINGS\)/);
});

// The contracts list is sorted in-process, in byte order: an external `sort`
// whose status went unchecked (and whose output was capped) could fail and
// send the design without its contracts as a clean audit.
test("contracts are listed in byte order, with no external sorter to fail", () => {
  const d = `${tmp}/sorted`;
  mkdirSync(`${d}/contracts/sub`, { recursive: true });
  writeFileSync(`${d}/spec.md`, "SPEC BODY\n");
  writeFileSync(`${d}/plan.md`, "PLAN BODY\n");
  writeFileSync(`${d}/contracts/b.yaml`, "B BODY\n");
  writeFileSync(`${d}/contracts/C.yaml`, "C BODY\n");
  writeFileSync(`${d}/contracts/sub/a.yaml`, "A BODY\n");
  const stubs = `${tmp}/failing-sort`;
  mkdirSync(stubs, { recursive: true });
  writeFileSync(`${stubs}/sort`, "#!/usr/bin/env bash\nexit 1\n");
  chmodSync(`${stubs}/sort`, 0o755);
  rmSync(`${tmp}/prompt.txt`, { force: true });
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SUT, d, "brief"], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: tmp,
      T3CODE_HOME: tmp,
      WORKBENCH_THREAD_ID: "",
      POLICY_CHAIN_AUTHOR_THREAD_ID: "",
      POLICY_CHAIN_AUTHOR_VENDORS: "claude",
      PATH: `${stubs}:${process.env.PATH ?? ""}`,
      LC_ALL: "en_US.UTF-8",
      CODEX_BIN: `${tmp}/vendor`,
      GROK_BIN: `${tmp}/vendor`,
      POLICY_CHAIN_RESOLVER: `${tmp}/resolver`,
    },
    timeout: CHILD_LIMIT_MS,
  });
  t("the audit runs", 0, r.status);
  t(
    "every contract is sent, in byte order",
    "=== contracts/C.yaml ===\n=== contracts/b.yaml ===\n=== contracts/sub/a.yaml ===",
    grepLines(/^=== contracts\//),
  );
});

// A vendor that glues its first finding onto a narration line. When specification
// reviews did this, the anchored count saw only the later findings, exited 0,
// and the first finding went to stderr as a "dropped non-triage line". One
// normalized reading now drives the shape gate, the count and stdout.
function scripted(name: string, body: string): { status: number | null; stdout: string; stderr: string } {
  const d = `${tmp}/${name}`;
  mkdirSync(d, { recursive: true });
  writeFileSync(`${d}/spec.md`, "SPEC BODY\n");
  writeFileSync(`${d}/plan.md`, "PLAN BODY\n");
  writeFileSync(`${tmp}/${name}-vendor`, `#!/usr/bin/env bash\ncat >/dev/null\nprintf '%s' '${body}'\n`);
  chmodSync(`${tmp}/${name}-vendor`, 0o755);
  const args = ["--experimental-strip-types", SUT, d, "brief"];
  const r = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: tmp,
      T3CODE_HOME: tmp,
      WORKBENCH_THREAD_ID: "",
      POLICY_CHAIN_AUTHOR_THREAD_ID: "",
      POLICY_CHAIN_AUTHOR_VENDORS: "claude",
      CODEX_BIN: `${tmp}/${name}-vendor`,
      GROK_BIN: `${tmp}/${name}-vendor`,
      POLICY_CHAIN_RESOLVER: `${tmp}/resolver`,
    },
    timeout: CHILD_LIMIT_MS,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("a prefixed lone finding is salvaged, counted and emitted", () => {
  const r = scripted("prefix-one", "Reading the spec now.[must-fix] spec.md: first — fix — failure\n");
  t(`exit (stderr: ${r.stderr})`, 0, r.status);
  assert.equal(r.stdout, "[must-fix] spec.md: first — fix — failure\n");
  assert.match(r.stderr, /complete — 1 finding\(s\)/);
});

test("a prefixed first finding beside anchored ones is not dropped", () => {
  const r = scripted(
    "prefix-mixed",
    "Checking plan [step 2] next.[should-fix] plan.md: first — fix — f\r\n[must-fix] spec.md: second — fix — f\r\n[nit] tasks.md: third\r\n",
  );
  t(`exit (stderr: ${r.stderr})`, 0, r.status);
  assert.equal(
    r.stdout,
    "[should-fix] plan.md: first — fix — f\n[must-fix] spec.md: second — fix — f\n[nit] tasks.md: third\n",
  );
  assert.match(r.stderr, /complete — 3 finding\(s\)/);
  assert.doesNotMatch(r.stderr, /dropped non-triage line/);
});

test("a sentence that merely mentions the sentinel is not a clean audit", () => {
  const r = scripted("prose-sentinel", "I could not complete the audit and cannot return NO_FINDINGS\n");
  t(`exit (stderr: ${r.stderr})`, 1, r.status);
  assert.doesNotMatch(r.stderr, /audited clean/);
});

test("a prefixed clean sentinel audits clean", () => {
  const r = scripted("prefix-clean", "Done reading.NO_FINDINGS\n");
  t(`exit (stderr: ${r.stderr})`, 0, r.status);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /audited clean \(NO_FINDINGS\)/);
});

test("a prefixed follow-up verdict is salvaged; a prefixed sentinel still fails a follow-up", () => {
  const ok = followUp("prefix-fu", "Weighing F1.[resolved] F1\n", "F1 pushback: pushback text\n");
  t(`follow-up verdict (stderr: ${ok.stderr})`, 0, ok.status);
  assert.equal(ok.stdout, "[resolved] F1\n");
  const bad = followUp("prefix-fu-sentinel", "Weighing F1.NO_FINDINGS\n", "F1 pushback: pushback text\n");
  t(`follow-up sentinel (stderr: ${bad.stderr})`, 1, bad.status);
});

// ── Supported inputs and ideas ───────────────────────────────────────────
// A spec that never says which document layouts it has to support leaves
// every code review to invent a new one. Round one now
// attacks the spec's supported inputs, and names related improvements as
// [idea] lines that ride outside the eight-finding cap.

test("round one asks for supported inputs and for [idea] lines outside the finding cap", () => {
  const d = `${tmp}/specs/004-inputs`;
  mkdirSync(d, { recursive: true });
  writeFileSync(`${d}/spec.md`, "SPEC BODY\n");
  writeFileSync(`${d}/plan.md`, "PLAN BODY\n");
  t("the folder audits cleanly", 0, audit(d));
  const p = prompt();
  assert.match(p, /Supported inputs/, "the prompt has no supported-inputs dimension");
  assert.match(p, /no fallback/i, "the prompt does not ask for a fallback for inputs outside the classes");
  assert.match(p, /\[idea\]\s+<section>: <improvement>/, "the prompt does not define the [idea] line");
  assert.match(p, /at most 5/, "the prompt does not cap ideas at five");
  assert.match(p, /not counted in the 8/i, "the prompt does not keep ideas out of the finding cap");
});

test("round one demands a caller failure test task only for spec folders", () => {
  const folder = `${tmp}/specs/005-failure-modes`;
  mkdirSync(folder, { recursive: true });
  writeFileSync(`${folder}/spec.md`, "The launcher waits for a credential lookup.\n");
  writeFileSync(`${folder}/plan.md`, "The launcher exits by its deadline.\n");
  writeFileSync(`${folder}/tasks.md`, "Test a successful credential lookup.\n");

  t("the folder audits cleanly with the stub", 0, audit(folder));
  const folderPrompt = prompt();
  assert.match(folderPrompt, /whether or not it has happened/);
  assert.match(folderPrompt, /observable caller response/);
  assert.match(folderPrompt, /missing failure, missing test task, or test that does not prove the response/);
  assert.match(folderPrompt, /test task in tasks\.md/);

  t("the single-file spec audits cleanly with the stub", 0, audit(`${folder}/spec.md`));
  assert.doesNotMatch(prompt(), /test task in tasks\.md/);
});

test("[idea] lines pass through stdout and are not counted as findings", () => {
  const r = scripted(
    "ideas",
    "[must-fix] spec.md: no layouts — name them — wrong parse\n[idea] Supported inputs: accept scanned PDFs\nNarration.[idea] Requirements: a dry-run flag\n",
  );
  t(`exit (stderr: ${r.stderr})`, 0, r.status);
  assert.equal(
    r.stdout,
    "[must-fix] spec.md: no layouts — name them — wrong parse\n[idea] Supported inputs: accept scanned PDFs\n[idea] Requirements: a dry-run flag\n",
  );
  assert.match(r.stderr, /complete — 1 finding\(s\)/);
  assert.match(r.stderr, /2 idea\(s\)/);
});

test("ideas beside NO_FINDINGS are a clean audit; ideas alone are not an audit", () => {
  const clean = scripted("ideas-clean", "NO_FINDINGS\n[idea] Requirements: a dry-run flag\n");
  t(`clean with ideas (stderr: ${clean.stderr})`, 0, clean.status);
  assert.equal(clean.stdout, "[idea] Requirements: a dry-run flag\n");
  assert.match(clean.stderr, /audited clean \(NO_FINDINGS\)/);
  const bare = scripted("ideas-bare", "[idea] Requirements: a dry-run flag\n");
  t(`ideas without the sentinel (stderr: ${bare.stderr})`, 1, bare.status);
});

// ── Follow-up rounds ─────────────────────────────────────────────────────
// The pushback-only round two never re-read an accepted edit. A follow-up
// round hands the reviewer the current spec and each open finding's
// disposition, and takes exactly one [resolved]/[open] verdict per ID, plus
// new findings only for defects the accepted edits introduced.

function followUp(
  name: string,
  body: string,
  dispositions: string,
  extra: Record<string, string> = {},
  specDir = `${tmp}/${name}`,
  exitCode = 0,
): { status: number | null; stdout: string; stderr: string; prompt: string } {
  mkdirSync(specDir, { recursive: true });
  if (!existsSync(`${specDir}/spec.md`)) writeFileSync(`${specDir}/spec.md`, "SPEC BODY\n");
  if (!existsSync(`${specDir}/plan.md`)) writeFileSync(`${specDir}/plan.md`, "PLAN BODY\n");
  const vendor = `${tmp}/${name}-fu-vendor`;
  writeFileSync(
    vendor,
    `#!/usr/bin/env bash\ncat >${shq(`${tmp}/${name}-fu-prompt.txt`)}\nprintf '%s' '${body}'\nexit ${exitCode}\n`,
  );
  chmodSync(vendor, 0o755);
  writeFileSync(`${tmp}/${name}-dispositions.md`, dispositions);
  rmSync(`${tmp}/${name}-fu-prompt.txt`, { force: true });
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", SUT, specDir, "brief", "--follow-up", `${tmp}/${name}-dispositions.md`],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: tmp,
        T3CODE_HOME: tmp,
        WORKBENCH_THREAD_ID: "",
        T3CODE_THREAD_ID: "",
        CODE_REVIEW_LOOP_ID: "",
        POLICY_CHAIN_AUTHOR_THREAD_ID: "",
        POLICY_CHAIN_AUTHOR_VENDORS: "claude",
        CODEX_BIN: vendor,
        GROK_BIN: vendor,
        POLICY_CHAIN_RESOLVER: `${tmp}/resolver`,
        ...extra,
      },
      timeout: CHILD_LIMIT_MS,
    },
  );
  const p = existsSync(`${tmp}/${name}-fu-prompt.txt`) ? readFileSync(`${tmp}/${name}-fu-prompt.txt`, "utf8") : "";
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, prompt: p };
}

const DISPOSITIONS =
  "F1 accepted: named the three layouts in Supported inputs\nF2 pushback: the cap is already in FR-003\n";

test("a follow-up sends the spec and the dispositions, and asks one verdict per ID and no ideas", () => {
  const r = followUp("fu-ok", "[resolved] F1\n[open] F2 FR-003 caps writes, not reads\n", DISPOSITIONS);
  t(`exit (stderr: ${r.stderr})`, 0, r.status);
  assert.equal(r.stdout, "[resolved] F1\n[open] F2 FR-003 caps writes, not reads\n");
  assert.match(r.prompt, /SPEC BODY/, "the follow-up does not send the current spec");
  assert.ok(r.prompt.includes(DISPOSITIONS.trimEnd()), "the follow-up does not send the dispositions verbatim");
  assert.match(r.prompt, /\[resolved\] F<n>/);
  assert.match(r.prompt, /\[open\] F<n>/);
  assert.match(r.prompt, /ONLY for defects the accepted edits introduced/);
  assert.doesNotMatch(r.prompt, /\[idea\]/, "a follow-up must not ask for ideas");
  assert.doesNotMatch(r.prompt, /ROUND 1/, "a follow-up is not a fresh review");
});

test("a follow-up may add must-fix and should-fix lines for defects the edits introduced", () => {
  const r = followUp(
    "fu-new",
    "[resolved] F1\n[resolved] F2\n[must-fix] spec.md: the new table drops CSV — add it — CSV rejected\n[should-fix] plan.md: shape note stale\n[nit] style\n[idea] Requirements: more\n",
    DISPOSITIONS,
  );
  t(`exit (stderr: ${r.stderr})`, 0, r.status);
  assert.equal(
    r.stdout,
    "[resolved] F1\n[resolved] F2\n[must-fix] spec.md: the new table drops CSV — add it — CSV rejected\n[should-fix] plan.md: shape note stale\n",
  );
  assert.match(r.stderr, /dropped non-triage line: \[nit\] style/);
  assert.match(r.stderr, /dropped non-triage line: \[idea\] Requirements: more/);
});

test("a follow-up with a missing, doubled or unknown verdict ID, or a bare sentinel, is a failed round", () => {
  const missing = followUp("fu-missing", "[resolved] F1\n", DISPOSITIONS);
  t(`missing (stderr: ${missing.stderr})`, 1, missing.status);
  assert.match(missing.stderr, /missing: F2/);
  const dup = followUp("fu-dup", "[resolved] F1\n[open] F1 no\n[resolved] F2\n", DISPOSITIONS);
  t(`duplicate (stderr: ${dup.stderr})`, 1, dup.status);
  assert.match(dup.stderr, /duplicate: F1/);
  const unknown = followUp("fu-unknown", "[resolved] F1\n[resolved] F2\n[resolved] F9\n", DISPOSITIONS);
  t(`unexpected (stderr: ${unknown.stderr})`, 1, unknown.status);
  assert.match(unknown.stderr, /unexpected: F9/);
  const sentinel = followUp("fu-sentinel", "NO_FINDINGS\n", DISPOSITIONS);
  t(`sentinel (stderr: ${sentinel.stderr})`, 1, sentinel.status);
  const old = followUp("fu-old", "[concede] F1\n[concede] F2\n", DISPOSITIONS);
  t(`old round-two verdicts (stderr: ${old.stderr})`, 1, old.status);
});

test("a dispositions file that is empty, malformed or repeats an ID is a caller error, and nothing is sent", () => {
  for (const [label, text] of [
    ["empty", "\n"],
    ["no disposition", "F1: named the layouts\n"],
    ["unknown disposition", "F1 deferred: later\n"],
    ["no ID", "accepted: named the layouts\n"],
    ["no text", "F1 accepted:\n"],
    ["repeated ID", "F1 accepted: a\nF1 pushback: b\n"],
  ] as const) {
    const r = followUp(`fu-bad-${label.replace(/ /g, "-")}`, "[resolved] F1\n", text);
    t(`${label} (stderr: ${r.stderr})`, 2, r.status);
    t(`${label} is never sent`, "", r.prompt);
    assert.match(r.stderr, /follow-up file/, `${label}: the error does not name the follow-up file`);
  }
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", SUT, `${tmp}/fu-ok`, "brief", "--follow-up", `${tmp}/nope.md`],
    {
      encoding: "utf8",
    },
  );
  t("a missing dispositions file exits 2", 2, r.status);
});

test("the old pushback-file third argument is gone: a usage error", () => {
  writeFileSync(`${tmp}/old-pushback.md`, "F1: x — y\n");
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", SUT, `${tmp}/fu-ok`, "brief", `${tmp}/old-pushback.md`],
    {
      encoding: "utf8",
    },
  );
  t("a bare third argument exits 2", 2, r.status);
  assert.match(r.stderr, /--follow-up/);
});

// ── The follow-up cap counts per spec and audit owner ─────────────────────
// Rounds once ran in stand-by threads, each with its own id, so a cap keyed on
// the executing thread never tripped: every follow-up printed "follow-up 1 of
// 3". The owner is CODE_REVIEW_LOOP_ID, the id code review already counts
// against, and it still keys the cap when every round runs in one thread or
// a helper audits for another thread.

const OK = "[resolved] F1\n[resolved] F2\n";
// The chain finds policy.json through git, which an inherited GIT_DIR breaks;
// the counter's key must not, so that run hands the chain a policy of its own.
const POLICY_FILE = join(tmp, "follow-up-policy.json");
writeFileSync(
  POLICY_FILE,
  JSON.stringify({
    rows: {
      "adversarial-review": {
        chain: [
          { vendor: "codex", model: "codex", tracks: "gpt-{v}-sol" },
          { vendor: "grok", model: "grok", tracks: "grok-{v}" },
        ],
      },
    },
  }),
);

test("at most three follow-ups per spec and audit owner, whichever thread runs them: the fourth exits 5", () => {
  const spec = `${tmp}/capped`;
  const owner = (child: string): Record<string, string> => ({
    CODE_REVIEW_LOOP_ID: "thr-plan",
    WORKBENCH_THREAD_ID: child,
  });
  const first = followUp("cap", OK, DISPOSITIONS, owner("thr-child-1"), spec);
  t(`follow-up 1 runs (stderr: ${first.stderr})`, 0, first.status);
  assert.match(first.stderr, /follow-up 1 of 3 complete/);
  const second = followUp("cap", OK, DISPOSITIONS, owner("thr-child-2"), spec);
  assert.match(second.stderr, /follow-up 2 of 3 complete/, "a new child restarted the owner's count");
  const timeout = followUp("cap", "", DISPOSITIONS, owner("thr-child-3"), spec, 124);
  t(`a timeout keeps exit 124 (stderr: ${timeout.stderr})`, 124, timeout.status);
  assert.match(timeout.stderr, /ended on a timeout/);
  t("a timeout returned no verdict", "", timeout.stdout);
  const third = followUp("cap", OK, DISPOSITIONS, owner("thr-child-4"), spec);
  t("the third follow-up is still available after a timeout", 0, third.status);
  assert.match(third.stderr, /follow-up 3 of 3 complete/);
  const fourth = followUp(
    "cap",
    OK,
    DISPOSITIONS,
    { CODE_REVIEW_LOOP_ID: "  thr-plan  ", T3CODE_THREAD_ID: "thr-child-5" },
    spec,
  );
  t(`the fourth follow-up is refused (stderr: ${fourth.stderr})`, 5, fourth.status);
  t("the refused round is never sent", "", fourth.prompt);
  assert.match(fourth.stderr, /3 follow-up rounds under this audit owner/);
  assert.ok(
    existsSync(`${tmp}/.cache/workbench/spec-audit-rounds`),
    "no counter under ~/.cache/workbench/spec-audit-rounds",
  );
  const other = followUp(
    "cap",
    OK,
    DISPOSITIONS,
    { CODE_REVIEW_LOOP_ID: "thr-other", WORKBENCH_THREAD_ID: "thr-child-1" },
    spec,
  );
  assert.match(other.stderr, /follow-up 1 of 3 complete/, "another owner on the same spec does not start fresh");
  const spec2 = followUp("cap2", OK, DISPOSITIONS, owner("thr-child-1"));
  assert.match(spec2.stderr, /follow-up 1 of 3 complete/, "another spec under the same owner does not start fresh");
});

test("outside T3 with no owner, the executing thread id is the owner", () => {
  const spec = `${tmp}/terminal`;
  for (let i = 1; i <= 3; i++)
    t(`follow-up ${i}`, 0, followUp("term", OK, DISPOSITIONS, { WORKBENCH_THREAD_ID: "thr-a" }, spec).status);
  t("the fourth is refused", 5, followUp("term", OK, DISPOSITIONS, { WORKBENCH_THREAD_ID: "thr-a" }, spec).status);
  t(
    "T3CODE_THREAD_ID keys its own count",
    0,
    followUp("term", OK, DISPOSITIONS, { T3CODE_THREAD_ID: "thr-b" }, spec).status,
  );
});

test("a failed follow-up does not spend a round", () => {
  const spec = `${tmp}/capped-failing`;
  const owner = { CODE_REVIEW_LOOP_ID: "thr-plan-c" };
  for (let i = 1; i <= 3; i++)
    t(
      `failed follow-up ${i}`,
      1,
      followUp("capf", "[resolved] F1\n", DISPOSITIONS, { ...owner, WORKBENCH_THREAD_ID: `c${i}` }, spec).status,
    );
  const good = followUp("capf", OK, DISPOSITIONS, owner, spec);
  t("a good follow-up still runs", 0, good.status);
  assert.match(good.stderr, /follow-up 1 of 3 complete/);
});

test("with no owner and no thread id the cap fails open: no counter, and a fourth follow-up runs", () => {
  rmSync(`${tmp}/.cache`, { recursive: true, force: true });
  const spec = `${tmp}/uncapped`;
  for (let i = 1; i <= 4; i++) {
    const r = followUp("open", OK, DISPOSITIONS, { CODE_REVIEW_LOOP_ID: "   " }, spec);
    t(`follow-up ${i} without an owner`, 0, r.status);
    assert.match(r.stderr, /no CODE_REVIEW_LOOP_ID, WORKBENCH_THREAD_ID or T3CODE_THREAD_ID/);
  }
  t("no counter was written", "no", existsSync(`${tmp}/.cache/workbench/spec-audit-rounds`) ? "yes" : "no");
});

test("--follow-up with an empty path is a caller error, never a round 1", () => {
  const spec = `${tmp}/empty-fu`;
  mkdirSync(spec, { recursive: true });
  writeFileSync(`${spec}/spec.md`, "SPEC BODY\n");
  writeFileSync(`${spec}/plan.md`, "PLAN BODY\n");
  rmSync(`${tmp}/prompt.txt`, { force: true });
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SUT, spec, "brief", "--follow-up", ""], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: tmp,
      T3CODE_HOME: tmp,
      CODE_REVIEW_LOOP_ID: "thr-plan",
      POLICY_CHAIN_AUTHOR_VENDORS: "claude",
      CODEX_BIN: `${tmp}/vendor`,
      GROK_BIN: `${tmp}/vendor`,
      POLICY_CHAIN_RESOLVER: `${tmp}/resolver`,
    },
    timeout: CHILD_LIMIT_MS,
  });
  t(`exit (stderr: ${r.stderr})`, 2, r.status);
  t("nothing was sent", "no", existsSync(`${tmp}/prompt.txt`) ? "yes" : "no");
  assert.match(r.stderr, /--follow-up/);
});

// One repo and a second worktree of it; a second, independent repo with the
// same relative spec path.
const GIT_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...GIT_ENV, HOME: tmp },
  });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
}
function repoWithSpec(dir: string): string {
  mkdirSync(`${dir}/specs/001-x`, { recursive: true });
  writeFileSync(`${dir}/specs/001-x/spec.md`, "SPEC BODY\n");
  writeFileSync(`${dir}/specs/001-x/plan.md`, "PLAN BODY\n");
  git(dir, "init", "-q");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "spec");
  return `${dir}/specs/001-x`;
}

test("one spec in two worktrees of a repo shares the owner's count; two repos do not", () => {
  const specA = repoWithSpec(`${tmp}/repo-a`);
  git(`${tmp}/repo-a`, "worktree", "add", "-q", `${tmp}/repo-a-wt`);
  const specB = `${tmp}/repo-a-wt/specs/001-x`;
  const owner = { CODE_REVIEW_LOOP_ID: "thr-git" };
  const a = followUp("wt-a", OK, DISPOSITIONS, { ...owner, WORKBENCH_THREAD_ID: "c1" }, specA);
  assert.match(a.stderr, /follow-up 1 of 3 complete/, a.stderr);
  // The same executing child as the first run: only the checkout differs, so a
  // restarted count can only come from a key that reads the checkout's path.
  const b = followUp("wt-b", OK, DISPOSITIONS, { ...owner, WORKBENCH_THREAD_ID: "c1" }, specB);
  assert.match(b.stderr, /follow-up 2 of 3 complete/, `another worktree of the repo restarted the count: ${b.stderr}`);
  // Inherited git overrides are not read: GIT_DIR at a missing directory, and a
  // ceiling at the repo's top level, would each make the checkout read as "not a
  // git repository" and open a second count under the real path.
  const dir = followUp(
    "wt-gd",
    OK,
    DISPOSITIONS,
    { ...owner, GIT_DIR: `${tmp}/no-such-git-dir`, POLICY_JSON: POLICY_FILE },
    specA,
  );
  assert.match(dir.stderr, /follow-up 3 of 3 complete/, `an inherited GIT_DIR changed the key: ${dir.stderr}`);
  const ceiling = followUp("wt-gc", OK, DISPOSITIONS, { ...owner, GIT_CEILING_DIRECTORIES: `${tmp}/repo-a-wt` }, specB);
  t(`an inherited ceiling changed the key (stderr: ${ceiling.stderr})`, 5, ceiling.status);
  const other = repoWithSpec(`${tmp}/repo-c`);
  const c = followUp("wt-c", OK, DISPOSITIONS, owner, other);
  assert.match(
    c.stderr,
    /follow-up 1 of 3 complete/,
    "an independent repo with the same relative path shares the count",
  );
});

// ── Follow-ups that overlap share one count ───────────────────────────────
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { holdLock, untilFlockWaiter } from "../../packages/file-lock/file-lock.ts";

/** A follow-up left running, so two can overlap. */
function followUpAsync(
  specDir: string,
  vendor: string,
  owner: string,
): Promise<{ status: number | null; err: string; out: string }> {
  writeFileSync(`${tmp}/overlap-dispositions.md`, DISPOSITIONS);
  const c = spawn(
    process.execPath,
    ["--experimental-strip-types", SUT, specDir, "brief", "--follow-up", `${tmp}/overlap-dispositions.md`],
    {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: CHILD_LIMIT_MS,
      env: {
        ...process.env,
        HOME: tmp,
        T3CODE_HOME: tmp,
        CODE_REVIEW_LOOP_ID: owner,
        POLICY_CHAIN_AUTHOR_THREAD_ID: "",
        POLICY_CHAIN_AUTHOR_VENDORS: "claude",
        CODEX_BIN: vendor,
        GROK_BIN: vendor,
        POLICY_CHAIN_RESOLVER: `${tmp}/resolver`,
      },
    },
  );
  let out = "";
  let err = "";
  c.stdout.on("data", (d: Buffer) => (out += d));
  c.stderr.on("data", (d: Buffer) => (err += d));
  return new Promise((done) => c.on("close", (status) => done({ status, err, out })));
}
/** The one counter <run> makes, by its path. */
function counterOf(run: () => void): string {
  const dir = `${tmp}/.cache/workbench/spec-audit-rounds`;
  const before = new Set(existsSync(dir) ? readdirSync(dir) : []);
  run();
  const made = readdirSync(dir).filter((x) => !before.has(x));
  assert.equal(made.length, 1, `one counter made: ${made.join(", ")}`);
  return join(dir, made[0] as string);
}

test("two follow-ups that overlap at the last round: one counts, the other exits 5 and prints no verdict", async () => {
  const specA = repoWithSpec(`${tmp}/repo-over`);
  git(`${tmp}/repo-over`, "worktree", "add", "-q", `${tmp}/repo-over-wt`);
  const counter = counterOf(() => followUp("over", OK, DISPOSITIONS, { CODE_REVIEW_LOOP_ID: "thr-over" }, specA));
  writeFileSync(counter, "2\n");
  // Each reviewer answers only once both have been asked, so both runs passed the first check.
  const asked = `${tmp}/over-asked`;
  mkdirSync(asked);
  const vendor = `${tmp}/over-vendor`;
  writeFileSync(
    vendor,
    `#!/usr/bin/env bash\ncat >/dev/null\ntouch ${shq(asked)}/$$\nwhile [ "$(ls ${shq(asked)} | wc -l)" -lt 2 ]; do sleep 0.05; done\nprintf '%s' '${OK}'\n`,
  );
  chmodSync(vendor, 0o755);
  const runs = await Promise.all([
    followUpAsync(specA, vendor, "thr-over"),
    followUpAsync(`${tmp}/repo-over-wt/specs/001-x`, vendor, "thr-over"),
  ]);
  const errs = runs.map((r) => r.err).join("\n");
  assert.equal(readdirSync(asked).length, 2, `both were sent: ${errs}`);
  assert.deepEqual(runs.map((r) => r.status).sort(), [0, 5], errs);
  const kept = runs.find((r) => r.status === 0);
  const late = runs.find((r) => r.status === 5);
  assert.match(kept?.err ?? "", /follow-up 3 of 3 complete/);
  assert.match(late?.err ?? "", /reached its cap while this follow-up ran/);
  assert.equal(late?.out, "", "a round past the cap prints no verdict");
  assert.equal(readFileSync(counter, "utf8"), "3\n");
});

test("the count is read and written under the counter's lock", async () => {
  const specDir = repoWithSpec(`${tmp}/repo-lock`);
  const counter = counterOf(() => followUp("lock", OK, DISPOSITIONS, { CODE_REVIEW_LOOP_ID: "thr-lock" }, specDir));
  const lock = `${tmp}/.cache/workbench/locks/spec-audit-${counter.split("/").pop()}`;
  mkdirSync(dirname(lock), { recursive: true });
  const release = holdLock(lock);
  try {
    const run = followUpAsync(specDir, `${tmp}/vendor`, "thr-lock");
    await untilFlockWaiter(lock, CHILD_LIMIT_MS, "the follow-up");
    writeFileSync(counter, "3\n");
    release();
    const r = await run;
    assert.equal(r.status, 5, r.err);
    assert.match(r.err, /Not sent/);
  } finally {
    release();
  }
});

test("a git failure other than 'not a git repository' exits 2 before anything is sent", () => {
  const spec = repoWithSpec(`${tmp}/repo-broken`);
  // Each stub stands in for git: an unrelated failure; a dubious-ownership
  // refusal whose path holds the words "not a git repository"; and two absolute
  // paths that do not exist.
  for (const [label, script, said] of [
    ["another failure", "echo 'fatal: something else broke' >&2\nexit 1", /something else broke/],
    [
      "a path naming the words",
      "echo \"fatal: detected dubious ownership in repository at '/tmp/not a git repository/project'\" >&2\nexit 128",
      /dubious ownership/,
    ],
    ["missing paths", "printf '/no/such/common\\n/no/such/top\\n'\nexit 0", /\/no\/such\/common/],
  ] as const) {
    const bin = `${tmp}/stub-bin-${label.replace(/ /g, "-")}`;
    mkdirSync(bin, { recursive: true });
    writeFileSync(`${bin}/git`, `#!/usr/bin/env bash\n${script}\n`);
    chmodSync(`${bin}/git`, 0o755);
    const r = followUp(
      "gitfail",
      OK,
      DISPOSITIONS,
      { CODE_REVIEW_LOOP_ID: "thr-git2", PATH: `${bin}:${process.env.PATH}` },
      spec,
    );
    t(`${label}: exit (stderr: ${r.stderr})`, 2, r.status);
    t(`${label}: nothing was sent`, "", r.prompt);
    assert.match(r.stderr, /cannot tell which repository holds/, `${label}: the error is not the counter's`);
    assert.match(r.stderr, said, `${label}: the error does not name git's answer`);
  }
});

// Inside T3 a follow-up must name its owner: without it each child would count
// alone again. A fixture T3 home whose statev2.sqlite resolves the executing
// thread (WORKBENCH_THREAD_ID) and records the writer's provider.
test("inside T3 a follow-up without CODE_REVIEW_LOOP_ID exits 2 and sends nothing; round 1 still runs", () => {
  const home = join(tmp, "t3-home");
  mkdirSync(join(home, "userdata"), { recursive: true });
  const db = new DatabaseSync(join(home, "userdata/statev2.sqlite"));
  db.exec(
    "create table orchestration_v2_projection_threads(thread_id text,title text,created_at text,deleted_at text,payload_json text); create table orchestration_v2_projection_provider_sessions(thread_id text,provider text,driver text)",
  );
  for (const id of ["t3-child", "t3-writer"])
    db.prepare("insert into orchestration_v2_projection_threads values (?,'fixture','0',null,?)").run(
      id,
      JSON.stringify({ worktreePath: tmp, branch: "fixture" }),
    );
  db.prepare("insert into orchestration_v2_projection_provider_sessions values (?,?,?)").run(
    "t3-writer",
    "claude",
    "claude",
  );
  db.close();
  const t3 = {
    T3CODE_HOME: home,
    WORKBENCH_THREAD_ID: "t3-child",
    POLICY_CHAIN_AUTHOR_THREAD_ID: "t3-writer",
    POLICY_CHAIN_AUTHOR_VENDORS: "claude",
  };
  const spec = `${tmp}/t3-spec`;
  const fu = followUp("t3-fu", OK, DISPOSITIONS, t3, spec);
  t(`follow-up without an owner (stderr: ${fu.stderr})`, 2, fu.status);
  t("nothing was sent", "", fu.prompt);
  assert.match(fu.stderr, /CODE_REVIEW_LOOP_ID is required in T3 for a follow-up/);
  // The missing owner is named before anything else is read: a malformed
  // dispositions file does not mask it.
  const masked = followUp("t3-fu-bad", OK, "F1 deferred: later\n", t3, spec);
  t(`malformed dispositions without an owner (stderr: ${masked.stderr})`, 2, masked.status);
  assert.match(masked.stderr, /CODE_REVIEW_LOOP_ID is required in T3/);
  rmSync(`${tmp}/prompt.txt`, { force: true });
  const emptyPath = spawnSync(process.execPath, ["--experimental-strip-types", SUT, spec, "brief", "--follow-up", ""], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: tmp,
      ...t3,
      CODE_REVIEW_LOOP_ID: "",
      CODEX_BIN: `${tmp}/vendor`,
      GROK_BIN: `${tmp}/vendor`,
      POLICY_CHAIN_RESOLVER: `${tmp}/resolver`,
    },
    timeout: CHILD_LIMIT_MS,
  });
  t(`an empty follow-up path without an owner (stderr: ${emptyPath.stderr})`, 2, emptyPath.status);
  t("an empty follow-up path is never sent", "no", existsSync(`${tmp}/prompt.txt`) ? "yes" : "no");
  assert.match(emptyPath.stderr, /CODE_REVIEW_LOOP_ID is required in T3/);
  rmSync(`${tmp}/prompt.txt`, { force: true });
  const r1 = spawnSync(process.execPath, ["--experimental-strip-types", SUT, spec, "brief"], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: tmp,
      ...t3,
      CODE_REVIEW_LOOP_ID: "",
      CODEX_BIN: `${tmp}/vendor`,
      GROK_BIN: `${tmp}/vendor`,
      POLICY_CHAIN_RESOLVER: `${tmp}/resolver`,
    },
    timeout: CHILD_LIMIT_MS,
  });
  t(`round 1 in T3 without an owner (stderr: ${r1.stderr})`, 0, r1.status);
  const withOwner = followUp("t3-fu2", OK, DISPOSITIONS, { ...t3, CODE_REVIEW_LOOP_ID: "t3-plan" }, spec);
  t(`a follow-up with the owner runs (stderr: ${withOwner.stderr})`, 0, withOwner.status);
});

test("a follow-up whose round cannot be counted gives no verdict", () => {
  const spec = `${tmp}/uncounted`;
  const who = { CODE_REVIEW_LOOP_ID: "thr-uncounted" };
  const counter = counterOf(() => followUp("uncounted-1", OK, DISPOSITIONS, who, spec));
  chmodSync(counter, 0o444);
  try {
    const r = followUp("uncounted-2", OK, DISPOSITIONS, who, spec);
    t(`exit (stderr: ${r.stderr})`, 1, r.status);
    assert.doesNotMatch(r.stdout, /\[resolved\]|\[open\]/);
    assert.match(r.stderr, /could not record the follow-up round .*its verdicts are not used/);
  } finally {
    chmodSync(counter, 0o644);
  }
  assert.match(followUp("uncounted-3", OK, DISPOSITIONS, who, spec).stderr, /follow-up 2 of 3 complete/);
});

// Contextium: with no reviewer vendor installed, the shipped row falls back —
// exit 3, naming the fresh-context review and the NOT-independent line.
test("no vendor installed: the shipped row falls back to a fresh-context audit", () => {
  const d = `${tmp}/specs/009-fb`;
  mkdirSync(d, { recursive: true });
  writeFileSync(`${d}/spec.md`, "S\n");
  writeFileSync(`${d}/plan.md`, "P\n");
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SUT, d, "brief"], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: tmp,
      T3CODE_HOME: `${tmp}/no-t3`,
      WORKBENCH_THREAD_ID: "",
      POLICY_CHAIN_AUTHOR_THREAD_ID: "",
      POLICY_CHAIN_AUTHOR_VENDORS: "claude",
      CODEX_BIN: `${tmp}/none`,
      GROK_BIN: `${tmp}/none`,
      POLICY_JSON: "",
    },
    timeout: CHILD_LIMIT_MS,
  });
  t("no vendor installed: exit 3", 3, r.status);
  assert.ok(
    r.stderr.includes("claude-fallback (fresh context, NOT independent)"),
    `…names the line to record — got: ${r.stderr}`,
  );
});

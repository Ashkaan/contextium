#!/usr/bin/env -S node --experimental-strip-types
// check-journal-entry.ts — refuse a journal session entry that does not follow
// close/references/journal-entry.md: front matter a reader cannot parse
// (F1–F5), and a body outside the schema (F6–F14).
//
// Usage:
//   check-journal-entry.ts [session-files...]
//   check-journal-entry.ts --since <ref> <session-file>...
//   # no args: scan all staged journal/YYYY-MM-DD/*.md files via git diff --cached
//   # --since: also read the files F13 answers name, and the skills F14 asks a run
//   #          line for, against what changed since <ref>
//
// Exit: 0 if clean, 1 on any violation, and 1 when the staged files cannot be
// read (a failed read is never "nothing staged"); 2 on a usage error.
//
// It is only ever handed THIS thread's own entry — by `journal-file.ts --check`
// during /close § 3 and by `land.ts` before the push — so entries written
// before a schema change are never re-read; a schema change applies to new
// entries only.
//
// WHY THIS EXISTS
//
// A day kept as ONE SHARED FILE, `journal/<date>.md`, with every session that
// closed that day appending its own `- slug:` entry to one `sessions:` list, is
// written by concurrent sessions from different worktrees, and git resolves
// their adjacent insertions WITHOUT a conflict. The result parses as valid
// markdown and valid-looking YAML, so nothing downstream complains — a reader
// just reads less than was written:
//
//   A front-matter parser reads only the FIRST `---` block. A second `---` /
//   `date:` / `tags:` / `sessions:` / `---` fragment appended further down the
//   file is dropped whole, taking that session with it.
//
//   A sessions-list parser opens a new session on every `- slug:` and attaches
//   each following indented `key: value` to whichever slug it saw last. A
//   `- slug:` inserted between another session's slug and its fields silently
//   re-parents those fields; the duplicate key that results just overwrites.
//
// Neither failure raises anything at the time. It surfaces later as a report
// built from the journal that under-counts, which is indistinguishable from a
// quiet week.
//
// A day is a FOLDER and a session is its own file, so the concurrency that
// caused both modes cannot recur — two sessions closing in the same minute take
// different filenames, and neither one opens the other's file. The checks stay
// for what survives: a `0000-day.md` may still carry a `sessions:` list, a hand
// edit can still duplicate a column-0 key, and F5 below keys a file to its own
// `slug:`, so a file whose first heading disagrees with its front matter would
// file its record under a session that does not exist.
//
// CHECKS
//   F1 — exactly one frontmatter block: one `date:` and at most one `sessions:`
//        at column 0 in the whole file. A second of either means a concurrent
//        session's block landed mid-file and no reader will ever see it.
//   F2 — no duplicate field key inside a single `- slug:` entry. This is the
//        fingerprint of a foreign `- slug:` splitting an entry in two.
//   F3 — no session field before the first `- slug:` in the `sessions:` block,
//        which is the same split seen from the orphaned end.
//   F5 — a session file's `slug:` matches its first body heading. Skipped for
//        every `0000-*.md`, which belongs to the DAY rather than to a session:
//        `0000-day.md` (the day's own prose) and any daily record a loop keeps.
//        None is a session, so none carries a slug a reader should count.
//   F4 — no duplicate key at column 0 inside the frontmatter block. YAML is
//        last-wins, so a second `tags:` discards the first line's tags outright:
//        nothing errors, the day just indexes under a subset of its own topics.
//        F1 sees this only when the duplicate is `date:` or `sessions:`, and
//        then reports it as a second frontmatter block — the wrong diagnosis
//        when both keys sit in ONE block.
//   F6 — every column-0 `**Label:**` in the body is one of the eight sections.
//        `**Next:**` and `**Issues:**` are retired: outstanding work is the
//        project's ROADMAP.md, and an investigation's results are Findings.
//   F7 — a `**Decisions:**` bullet is a link and nothing else, or one
//        `rejected:` line of at most 500 characters. Decision prose in a journal
//        restates reasoning that lives in a spec, a report or a decisions/
//        record; the entry links those. The `rejected:` line keeps its
//        reasoning because it IS the record of what was turned down, read by a
//        grep for that prefix.
//   F8 — `root_cause_status:` is one of its four values. A value outside them
//        splits one meaning across several buckets for anything counting them.
//   F9 — a `**Blocked:**` bullet is `- act: …` or `- wait: …` on one line, and
//        carries no decision words (`?`, whether, decide, choose, go-ahead,
//        approve, answer, …): an open decision is asked and the run halts.
//        Binds entries started at F9_FROM or later.
//   F10 — the front matter carries `open_items: none`: the run's open-items
//        sweep (auto-close-gate.md precondition (iii)) as an assertion. Anything
//        still open is asked and the run halts before the close, so no other
//        value exists. A question parked as report prose or a `rejected:` line
//        is read by neither F9 nor check-roadmap-decisions. Binds entries
//        started at F10_FROM or later.
//   F11 — no body line outside **Blocked:** and **Corrections:** leaves
//        something waiting on the user (open-decision.ts parkedOnUser),
//        whatever its date: a step the user does on a later day is a Blocked
//        `- wait: <date>` bullet (F12). F10 alone was an assertion a writer
//        could make over a parked question; this reads for the question.
//        Binds from F10_FROM.
//   F12 — a `**Blocked:**` bullet is never `- act: …`, and a `- wait: …`,
//        the user's or anyone's, carries a calendar date on or after the
//        entry's: a close carries nothing meant for this session, and a step
//        is set for a later one by a date or a row. Binds from F12_FROM.
//   F13 — every kept **Corrections** bullet is answered, in order, by one
//        `- correction → check <path>:<line>` or `- correction → one-off: <why>`
//        line under **Changes** (journal-entry.md § Corrections), and none is a
//        bare option pick (`- "1a"`). A `check` path is relative to the repo
//        root and never a `.md`: an instruction is not a check. With --since,
//        which only land.ts passes, the named file exists, holds that line and
//        is among the paths changed since <ref>, unless the same pair stood at
//        the same position in the entry at <ref> (a re-close). "Every
//        correction becomes a check": a correction only quoted is made again.
//        Binds from F13_FROM; without --since no file is read, so an entry
//        right when it landed never turns red when its check later moves.
//   F14 — every skill whose files this landing changed is run once, and says so:
//        one `- skill-run: <skill> — \`<command>\` → <what came back>` line
//        under **Findings** (journal-entry.md § Findings), or for a change to
//        prose alone `- skill-run: <skill> not-run — <why>`. A change to a script
//        (a `.ts`/`.sh` outside `tests/`, `references/`, `assets/`, `state/`
//        and `*.test.*`) cannot be `not-run`; one to tests or `state/` alone
//        needs no line. The skills are read only with --since (land.ts passes
//        it): every `.agents/skills/<name>/` path changed since <ref> whose `SKILL.md`
//        still exists. Without it only each line's shape and section are read.
//        "Use it like a real person": a test runs a script on a fixture and
//        never shows the skill doing its job. Binds from F14_FROM.
//   F6–F9, F12, F13 and F14 skip `0000-*.md`, as F5 does, and skip lines inside a ``` or ~~~
//   fence — an entry quoting an old entry is not writing a section.
//
// Schema SSOT is close/references/journal-entry.md. The two lists below are
// copies of its § Section set and § Field reference, because the check does not
// parse a markdown table at every close; check-journal-entry.test.ts
// asserts the copies match the file, so the file stays the definition. For the
// front matter this check validates STRUCTURE only — that each entry's fields
// belong to the slug above them — never the field names, so it does not have
// to move when the schema gains a field.
//
// Runs from close/scripts/land.ts before the push of the records worktree
// and from journal-file.ts --check during /close § 3.

import { spawnSync } from "node:child_process";
import { dated, datedOnOrAfter, namesUser, openDecisionWord, parkedOnUser, plainText } from "./open-decision.ts";
import { calendarDay } from "./roadmap.ts";
import { isFile } from "./trunk.ts";
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";

// Copies of close/references/journal-entry.md § Section set and § Field
// reference; the test fails when either drifts from the file.
const SECTION_LABELS = "Action|Changes|Findings|Decisions|Corrections|Lessons|Blocked|Root-Cause Status";
const ROOT_CAUSE_VALUES = "fixed|unknown-pending-verification|deferred-by-user-directive|n/a";

// awk's and grep's [[:space:]] in the C locale.
const SP = "[ \\t\\n\\v\\f\\r]";

/** The file as awk and grep see it: one entry per line, a final newline ending
 *  the last line rather than opening an empty one. */
function linesOf(path: string): string[] {
  const text = readFileSync(path, "utf8");
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

// The value of a front-matter key, as the awk one-liners read it: only inside
// a block the FIRST line opens, the first match wins, and a double-quoted value
// is compared by what the quotes contain.
function frontMatterValue(lines: string[], key: string, unescape: boolean): { line: number; value: string } | null {
  if (lines[0] !== "---") return null;
  const head = new RegExp(`^${key}:${SP}`);
  const strip = new RegExp(`^${key}:${SP}*`);
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i] ?? "";
    if (l === "---") return null;
    if (!head.test(l)) continue;
    let v = l.replace(strip, "");
    if (/^".*"$/.test(v)) {
      v = v.replace(/^"/, "").replace(/"$/, "");
      if (unescape) v = v.replace(/\\"/g, '"');
    }
    return { line: i + 1, value: v };
  }
  return null;
}

// ANY heading level: an older session written under `## ` inside another
// session's block keeps that heading when it gets a file of its own.
function firstBodyHeading(lines: string[]): string {
  if (lines[0] !== "---") return "";
  let infm = true;
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i] ?? "";
    if (infm) {
      if (l === "---") infm = false;
      continue;
    }
    if (/^#+ /.test(l)) return l.replace(new RegExp(`^#+${SP}*`), "");
  }
  return "";
}

// ─── F9: a Blocked bullet is an act or a wait, never an open decision ──
// The auto-close gate let an item ride the close only when the user had
// something to DO and nothing to ANSWER; a question is asked and the run halts
// (close/references/auto-close-gate.md precondition (iii)). As prose, that let
// a close land with "waiting on the user's go-ahead for an infrastructure
// change" under Blocked. Every bullet now names its kind — `act:` (the user's
// hands: a send, a click, a signature) or `wait:` (someone else, data that does
// not exist yet, a date) — and a bullet whose words are a choice the user has
// not made refuses the close, whatever it is typed. The words are
// open-decision.ts's, shared with check-roadmap-decisions.ts: a choice on its
// own, or one only when the line is the user's — any `act:`, or a `wait:`
// naming them.
/**
 * F9, F10 and F12 bind entries started (`date` + `time`, the entry's own local
 * time) at or after the day each rule began; an entry written before keeps the
 * shape it was written in, so re-landing an old entry never refuses it.
 */
const F9_FROM = "2026-10-18T07:30";
const F10_FROM = "2026-10-19T15:11";
/** F12: an entry written before keeps its `- act:` lines. */
const F12_FROM = "2026-10-21T11:08";
/** F13: an entry written before is not read for answers. */
const F13_FROM = "2026-12-08T00:00";
/** F14: an entry written before is not asked for skill-run lines. */
const F14_FROM = "2026-12-07T21:09";
const HALT =
  "an open decision does not ride the close — ask it in the reply as a numbered list, recommendation first, and halt; the verb closes after the user answers (auto-close-gate.md precondition (iii))";

function blockedCheck(l: string, n: number, report: (n: number, id: string, msg: string) => void, when: string): void {
  if (new RegExp(`^${SP}*$`).test(l)) return;
  if (/^[ \t]/.test(l)) {
    report(n, "F9", "a Blocked bullet wraps onto an indented line — each bullet is one line");
    return;
  }
  const typed = /^- (act|wait): (.*)$/.exec(l);
  const f12 = when >= F12_FROM;
  if (!typed) {
    if (/^- (decide|ask|question|choose):/i.test(l)) report(n, "F9", `this is an open decision: ${HALT}`);
    else if (f12)
      report(
        n,
        "F9",
        "a Blocked bullet is `- wait: <YYYY-MM-DD> <who or what>` — someone else, or data that does not exist yet, checked on that date",
      );
    else
      report(
        n,
        "F9",
        "a Blocked bullet starts `- act: ` (what the user does: a send, a click, a signature) or `- wait: ` (someone else, data that does not exist yet, a date)",
      );
    return;
  }
  if (f12) futureWaitCheck(typed[1] ?? "", typed[2] ?? "", n, report, when.slice(0, 10));
  const text = typed[2] ?? "";
  // An act is the user's own by definition; a wait names them when it waits on
  // them. An act waits on the user's hands by definition, so "waiting on the
  // user to send" is an act; on one, only a ruling ("until the user rules") is
  // parked on them.
  // "confirm" and the parked-wait wording landed with F10, and bind from it.
  const f10 = when >= F10_FROM;
  const word =
    openDecisionWord(text, typed[1] === "act" || namesUser(text), { confirm: f10 }) ??
    (f10 ? parkedOnUser(text, { act: typed[1] === "act" }) : null);
  if (word) report(n, "F9", `"${word}" makes this an open decision, not an ${typed[1]}: ${HALT}`);
}

// ─── F12: nothing under Blocked is left undated ───────────────────────
// A close carries nothing meant for this session: anything not set for a
// later session by a date or a row. An `act:` is a step for the user's hands
// with no date, so it is refused; a `wait:`, whoever it names, rides only as a
// check set for a future date — a calendar day standing alone in its plain
// text (code spans and URLs read out), on or after the entry's own date. What
// "open" means is auto-close-gate.md precondition (iii).
function futureWaitCheck(
  kind: string,
  text: string,
  n: number,
  report: (n: number, id: string, msg: string) => void,
  day: string,
): void {
  if (kind === "act") {
    report(
      n,
      "F12",
      "a step for the user with no date does not ride the close — do it together before the close, or set it for a later session: `- wait: <YYYY-MM-DD> <what>` with the day, or a `planned` roadmap row (auto-close-gate.md precondition (iii))",
    );
    return;
  }
  // A step of the user's is dated by the field the schema fixes, the date that
  // leads the bullet (`- wait: <YYYY-MM-DD> the user …`), as a row's `blocked:`
  // date is: a later date elsewhere in the text is another thing's.
  if (namesUser(text)) {
    const lead = /^\s*([0-9]{4}-[0-9]{2}-[0-9]{2})(?![0-9])/.exec(plainText(text))?.[1] ?? "";
    if (!calendarDay(lead) || lead < day)
      report(
        n,
        "F12",
        `a step for the user is set for later only by the date that leads the bullet, on or after the entry's ${day} — write \`- wait: <YYYY-MM-DD> the user …\`, or do it together before the close`,
      );
    return;
  }
  if (!dated(text))
    report(
      n,
      "F12",
      "a wait with no date — write `- wait: <YYYY-MM-DD> <who or what>` with the day to check, or keep the session open until it clears",
    );
  else if (!datedOnOrAfter(text, day))
    report(
      n,
      "F12",
      `a wait whose date is already past the entry's ${day} — the check is due: do it now, or set the next date`,
    );
}

/** F11 — a line worded as waiting on the user (open-decision.ts parkedOnUser),
 *  whatever its date. */
function parkedCheck(l: string, n: number, report: (n: number, id: string, msg: string) => void): void {
  const parked = parkedOnUser(l);
  if (parked)
    report(
      n,
      "F11",
      `"${parked}" leaves this waiting on the user: ${HALT}. If it is something the user DOES (a send, a click), do it together before the close, or set it for later as a Blocked bullet that says what the user does on that date (\`- wait: 2026-11-20 the user …\`)`,
    );
}

// ─── F13: every correction is answered by a check or a reason ────────
// "Every correction becomes a check": a correction only quoted is made again,
// so each kept **Corrections** bullet is answered, in order, by one
// `correction →` line under **Changes** — the grammar is journal-entry.md
// § Corrections. A `check` names a test, hook or lint this landing changed; the
// files are read only with `--since`, which only land.ts passes, so an entry
// right when it landed never turns red when its check later moves.

/** One column-0 body line outside a fence, by section. */
type BodyLine = { n: number; text: string };

/** What F13 (and F14 after it) knows about the landing an entry rides:
 *  the repo holding the entry, the ref the landing is measured from, the paths
 *  changed since it, and the entry's correction-and-answer pairs as they stood
 *  there (`<position>\0<correction>\0<answer>`). */
type Landing = { root: string | null; since: string | null; changed: Set<string> | null; landed: Set<string> };

const NO_LANDING: Landing = { root: null, since: null, changed: null, landed: new Set() };

const ANSWER = /^- correction (?:→|->) (?:check (\S+):([1-9][0-9]*)|one-off: \S.*)$/;
const BARE_PICK =
  /^- ["“]\s*(?:[0-9]+\s*[).:]?\s*)?[a-z](?:\s*[,;]?\s+(?:[0-9]+\s*[).:]?\s*)?[a-z])*\s*[.!]?\s*["”]\s*$/i;

/** The kept corrections and the well-formed answers, each in order. */
function correctionPairs(bySection: Map<string, BodyLine[]>): {
  kept: BodyLine[];
  answers: (BodyLine & { path: string | null; line: number })[];
  malformed: BodyLine[];
} {
  const kept = (bySection.get("Corrections") ?? []).filter((l) => l.text.startsWith("- "));
  const answers: (BodyLine & { path: string | null; line: number })[] = [];
  const malformed: BodyLine[] = [];
  for (const l of bySection.get("Changes") ?? []) {
    if (!/^- correction\b/.test(l.text)) continue;
    const m = ANSWER.exec(l.text);
    if (!m) malformed.push(l);
    else answers.push({ ...l, path: m[1] ?? null, line: Number(m[2] ?? 0) });
  }
  return { kept, answers, malformed };
}

const pairKey = (i: number, kept: BodyLine[], answer: BodyLine): string =>
  `${i}\0${kept[i]?.text ?? ""}\0${answer.text}`;

function correctionsCheck(
  bySection: Map<string, BodyLine[]>,
  landing: Landing,
  report: (n: number, id: string, msg: string) => void,
  when: string,
): void {
  if (when < F13_FROM) return;
  const { kept, answers, malformed } = correctionPairs(bySection);
  for (const l of kept)
    if (BARE_PICK.test(l.text))
      report(
        l.n,
        "F13",
        'a bare option pick is not the user\'s words — drop it if it only answered a question, or keep it with its label: `- "1b" — <the option\'s label>`',
      );
  for (const l of malformed)
    report(
      l.n,
      "F13",
      `not an answer line: \`${l.text}\` — write \`- correction → check <path>:<line>\` or \`- correction → one-off: <why no check in this repo answers it>\` (journal-entry.md § Corrections)`,
    );
  answers.forEach((a, i) => {
    if (a.path === null) return;
    if (a.path.startsWith("/") || a.path.split("/").includes("..")) {
      report(a.n, "F13", `a check path is relative to the repo root, with no \`..\`: ${a.path}`);
      return;
    }
    if (/\.md$/i.test(a.path)) {
      report(
        a.n,
        "F13",
        `${a.path} is markdown: an instruction is not a check — name the test, hook or lint that fails without the fix, or answer \`one-off:\` with why none can`,
      );
      return;
    }
    if (landing.since === null || landing.landed.has(pairKey(i, kept, a))) return;
    if (landing.root === null) {
      report(a.n, "F13", "cannot resolve the repo holding this entry, so the check it names cannot be read");
      return;
    }
    if (landing.changed === null) return;
    const rel = posix.normalize(a.path);
    const file = join(landing.root, rel);
    if (!isFile(file)) {
      report(a.n, "F13", `${rel} does not exist in ${landing.root}`);
      return;
    }
    const n = linesOf(file).length;
    if (n < a.line) {
      report(a.n, "F13", `${rel} has ${n} line(s), so line ${a.line} is past the end`);
      return;
    }
    if (!landing.changed.has(rel))
      report(
        a.n,
        "F13",
        `this landing did not change ${rel} (since ${landing.since}) — a check that existed unchanged is the one that missed it; name the check this landing added or fixed, or answer \`one-off:\``,
      );
  });
  if (kept.length !== answers.length) {
    const at = kept[answers.length]?.n ?? answers[kept.length]?.n ?? 0;
    report(
      at,
      "F13",
      `${kept.length} correction(s) and ${answers.length} \`correction →\` line(s) — answer each correction, in order, under **Changes:** (journal-entry.md § Corrections)`,
    );
  }
}

/** git in <dir>; null on failure, with the last stderr line in `why`. No
 *  buffer cap a large entry or a long change list could reach: past one, the
 *  read fails and would be taken for an answer it never gave. */
function gitOut(dir: string, args: string[]): { out: string | null; why: string } {
  const r = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1 << 30,
  });
  if (r.status === 0) return { out: r.stdout ?? "", why: "" };
  const err = String(r.stderr ?? r.error?.message ?? "").replace(/\n+$/, "");
  return { out: null, why: err.slice(err.lastIndexOf("\n") + 1) || `git exited ${r.status}` };
}

/** The landing an entry rides, from the entry's own path (never a staged
 *  scratch copy). With <since>, the paths changed since it — tracked diff plus
 *  untracked, as land.ts lists them — and the entry's pairs as they stood there. */
function landingOf(journalPath: string, since: string | null, issues: string[], when: string): Landing {
  // F13 and F14 bind from their own times: before both, nothing about the
  // landing is read, so nothing about it can fail.
  if (when < F13_FROM && when < F14_FROM) return NO_LANDING;
  const ids = [when >= F13_FROM ? "F13" : "", when >= F14_FROM ? "F14" : ""].filter((i) => i !== "").join("/");
  const top = gitOut(dirname(resolve(journalPath)), ["rev-parse", "--show-toplevel"]);
  const root = top.out === null ? null : top.out.replace(/\n+$/, "");
  if (since === null || root === null) return { root, since, changed: null, landed: new Set() };
  const d = gitOut(root, ["diff", "-z", "--name-only", "--no-renames", since]);
  const u = d.out === null ? d : gitOut(root, ["ls-files", "-z", "--others", "--exclude-standard"]);
  if (d.out === null || u.out === null) {
    issues.push(`${journalPath}: ${ids} — could not list what changed since ${since}: ${(d.out === null ? d : u).why}`);
    return { root, since, changed: null, landed: new Set() };
  }
  const changed = new Set(`${d.out}${u.out}`.split("\0").filter((p) => p !== ""));
  const landed = new Set<string>();
  // The entry as it stood at <ref> is F13's re-close question alone.
  if (when < F13_FROM) return { root, since, changed, landed };
  const rel = relative(realpathSync(root), realpathSync(resolve(journalPath)));
  // No entry at <ref> is a first landing; an entry there that will not read is
  // a failure, never taken for none — that would ask a re-close to change a
  // check its first landing shipped.
  const old = gitOut(root, ["show", `${since}:${rel}`]);
  if (old.out === null && gitOut(root, ["cat-file", "-e", `${since}:${rel}`]).out !== null)
    issues.push(`${journalPath}: F13 — could not read this entry as it stood at ${since}: ${old.why}`);
  if (old.out !== null) {
    const lines = old.out.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    const bySection = new Map<string, BodyLine[]>();
    bodyChecks(lines, journalPath, "", NO_LANDING, bySection);
    const { kept, answers } = correctionPairs(bySection);
    answers.forEach((a, i) => {
      landed.add(pairKey(i, kept, a));
    });
  }
  return { root, since, changed, landed };
}

// ─── F14: a changed skill is run once before it lands ────────────────
// "Use it like a real person": a test runs a script on a fixture and never
// shows the skill doing its job. So a thread that changes a skill runs it once on a real input and says
// so in one Findings line per skill — the grammar is journal-entry.md
// § Findings. Which skills changed is git's answer, read only with --since.

/** Where the skill folders sit, relative to the repo root. One string,
 *  so a workbench whose skills live elsewhere changes it here. */
const SKILLS_DIR = ".agents/skills/";
const SKILL_RUN = ".agents/skills/close/references/journal-entry.md § Findings";
const RUN_LINE = /^- skill-run: ([a-z0-9][a-z0-9-]*) (?:—|-) .*`[^`]+`.* (?:→|->) \S/;
const NOT_RUN_LINE = /^- skill-run: ([a-z0-9][a-z0-9-]*) not-run (?:—|-) \S/;

/** How a changed path under `.agents/skills/<name>/` counts: a script needs a run, prose
 *  a line (a run or not-run), and a test or `state/` file nothing. Not a script:
 *  the folders .agents/checks/check-scripts.ts does not call
 *  scripts, `assets/`, and `state/`, which is data a session writes. */
function skillChangeKind(rest: string): "script" | "prose" | "none" {
  const parts = rest.split("/");
  if (parts[0] === "state" || parts.includes("tests") || /\.test\./.test(parts[parts.length - 1] ?? "")) return "none";
  if (/\.(ts|sh)$/.test(rest) && !parts.includes("references") && !parts.includes("assets")) return "script";
  return "prose";
}

function skillRunCheck(
  bySection: Map<string, BodyLine[]>,
  landing: Landing,
  report: (n: number, id: string, msg: string) => void,
  when: string,
): void {
  if (when < F14_FROM) return;
  const lines: { n: number; skill: string; ran: boolean }[] = [];
  for (const [section, list] of bySection)
    for (const l of list) {
      if (!/^- skill-run:/.test(l.text)) continue;
      if (section !== "Findings") {
        report(l.n, "F14", `a skill-run line belongs under **Findings:**, not **${section}:** (${SKILL_RUN})`);
        continue;
      }
      const ran = RUN_LINE.exec(l.text);
      const notRun = ran ? null : NOT_RUN_LINE.exec(l.text);
      if (!ran && !notRun) {
        report(
          l.n,
          "F14",
          `not a skill-run line: \`${l.text}\` — write \`- skill-run: <skill> — <the command in backticks> → <what came back>\`, or for a change to prose alone \`- skill-run: <skill> not-run — <why>\` (${SKILL_RUN})`,
        );
        continue;
      }
      lines.push({ n: l.n, skill: (ran ?? notRun)?.[1] ?? "", ran: ran !== null });
    }
  if (landing.since === null || landing.root === null || landing.changed === null) return;
  const root = landing.root;
  const skillExists = (name: string): boolean => isFile(join(root, SKILLS_DIR, name, "SKILL.md"));
  for (const l of lines)
    if (!skillExists(l.skill))
      report(
        l.n,
        "F14",
        `${SKILLS_DIR}${l.skill}/SKILL.md does not exist — a skill-run line names a skill (${SKILL_RUN})`,
      );
  const changed = new Map<string, { kind: "script" | "prose"; path: string }>();
  for (const p of [...landing.changed].sort()) {
    if (!p.startsWith(SKILLS_DIR)) continue;
    const [name = "", ...rest] = p.slice(SKILLS_DIR.length).split("/");
    if (rest.length === 0 || !skillExists(name)) continue;
    const kind = skillChangeKind(rest.join("/"));
    if (kind === "none") continue;
    const had = changed.get(name);
    if (!had || (had.kind === "prose" && kind === "script")) changed.set(name, { kind, path: p });
  }
  const at = (bySection.get("Findings") ?? [])[0]?.n ?? 0;
  for (const [skill, { kind, path }] of changed) {
    const mine = lines.filter((l) => l.skill === skill);
    if (mine.length === 0)
      report(
        at,
        "F14",
        `this landing changed ${SKILLS_DIR}${skill} (${path}) and the entry has no skill-run line for it — run the skill once on a real input and write \`- skill-run: ${skill} — <the command in backticks> → <what came back>\`${kind === "prose" ? `, or \`- skill-run: ${skill} not-run — <why>\` for a change to prose alone` : ""} under **Findings:** (${SKILL_RUN})`,
      );
    else if (kind === "script")
      // Every not-run line for a script change is refused, a run line beside
      // it or not: the record must not say both.
      for (const l of mine.filter((m) => !m.ran))
        report(
          l.n,
          "F14",
          `a script change is run: this landing changed ${path}, so ${SKILLS_DIR}${skill} is run once on a real input, not \`not-run\` (${SKILL_RUN})`,
        );
  }
}

// ─── F6 + F7: the body's sections and the Decisions bullets ──────────
// One pass over the body (after the closing `---`). A fence opener flips
// `fence` and an unclosed fence runs to the end of the file, so quoted
// text is never read as a section. The length is counted in CHARACTERS (code
// points), never bytes, and needs no locale: a `rejected:` line usually
// carries an em-dash, and a byte count would refuse a 499-character line.
// Every column-0 line it walks outside a fence is kept in <bySection> under its
// section, and the rules that compare sections (F13) run once after the loop.
function bodyChecks(
  lines: string[],
  file: string,
  when = "",
  landing: Landing = NO_LANDING,
  bySection: Map<string, BodyLine[]> = new Map(),
): string[] {
  const out: string[] = [];
  const allowed = new Set(SECTION_LABELS.split("|"));
  const report = (n: number, id: string, msg: string): void => {
    out.push(`${file}:${n}: ${id} — ${msg}`);
  };
  let infm = false;
  let fence = false;
  let section = "";
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] ?? "";
    const n = i + 1;
    if (n === 1) {
      infm = l === "---";
      fence = false;
      section = "";
      if (infm) continue;
    }
    if (infm) {
      if (l === "---") infm = false;
      continue;
    }
    if (/^(```|~~~)/.test(l)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    if (/^#+ /.test(l)) {
      section = "";
      continue;
    }
    if (/^\*\*[A-Za-z][A-Za-z -]*:\*\*/.test(l)) {
      const label = l.replace(/^\*\*/, "").replace(/:\*\*.*$/, "");
      if (!allowed.has(label)) {
        let where: string;
        if (label === "Next")
          where =
            "retired: outstanding project work belongs in the project ROADMAP.md, and this session's own undone work keeps the session open";
        else if (label === "Issues")
          where = "retired: what an investigation found belongs under **Findings:**, each bullet naming its reading";
        else
          where =
            "not a section in journal-entry.md § Section set; fold it into **Changes:**, **Findings:** or **Lessons:**";
        report(n, "F6", `\`**${label}:**\` is not one of the eight sections (${SECTION_LABELS}) — ${where}`);
      }
      section = label;
      // A bullet written on the label line itself is still a Blocked bullet.
      const inline = l.replace(/^\*\*[^*]+:\*\*/, "").trim();
      if (label === "Blocked" && inline !== "" && when >= F9_FROM) blockedCheck(inline, n, report, when);
      if (label !== "Blocked" && label !== "Corrections" && inline !== "" && when >= F10_FROM)
        parkedCheck(inline, n, report);
      continue;
    }
    if (section !== "" && !/^[ \t]/.test(l)) {
      const kept = bySection.get(section) ?? [];
      kept.push({ n, text: l });
      bySection.set(section, kept);
    }
    if (section === "Blocked") {
      if (when >= F9_FROM) blockedCheck(l, n, report, when);
      continue;
    }
    // F11: Corrections are the user's own words, so they are not read.
    if (section !== "Corrections" && when >= F10_FROM) parkedCheck(l, n, report);
    if (section !== "Decisions") continue;
    if (new RegExp(`^${SP}*$`).test(l)) continue;
    if (/^[ \t]/.test(l)) {
      report(n, "F7", "a Decisions bullet wraps onto an indented line — keep the decision and its reason on one line");
      continue;
    }
    if (new RegExp(`^- \\[[^\\]]+\\]\\([^)]+\\)${SP}*$`).test(l)) continue;
    if (/^- rejected: /.test(l)) {
      const len = [...l].length - 2;
      if (len > 500)
        report(
          n,
          "F7",
          `this \`rejected:\` line is ${len} characters after the \`- \` — the ceiling is 500`,
        );
      continue;
    }
    report(
      n,
      "F7",
      "a Decisions bullet is neither a link nor a `rejected:` line — link the file that holds the choice (a decisions/ record, spec.md § Clarifications, research.md, report.md § Deviations) with nothing after the link, or write `- rejected: <what was not done> — <why>` on one line; a one-off session small choice goes under **Changes:**",
    );
  }
  correctionsCheck(bySection, landing, report, when);
  skillRunCheck(bySection, landing, report, when);
  return out;
}

// ─── F2 + F3: entry integrity inside the sessions: block ─────────────
// State machine over the FIRST frontmatter block only. `fieldIndent` is
// derived from each `- slug:` line (dash indent + 2), so nested
// `runtime_identity:` entries sit deeper and are skipped rather than
// mistaken for duplicate entry fields.
function structureChecks(lines: string[], file: string): string[] {
  const out: string[] = [];
  const report = (n: number, msg: string): void => {
    out.push(`${file}:${n}: ${msg}`);
  };
  const leading = new RegExp(`^${SP}*`);
  const indentOf = (l: string): number => (leading.exec(l)?.[0] ?? "").length;
  const sessionsKey = new RegExp(`^sessions:${SP}*$`);
  const slugLine = new RegExp(`^${SP}*-${SP}+slug:`);
  const slugPrefix = new RegExp(`^${SP}*-${SP}+slug:${SP}*`);
  const blank = new RegExp(`^${SP}*$`);
  const fieldLine = new RegExp(`^${SP}*[A-Za-z_][A-Za-z0-9_-]*:`);

  let state = 0;
  let inSessions = false;
  let seenSlug = false;
  let slug = "";
  let fieldIndent = 0;
  let topKeys = new Set<string>();
  let keys = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] ?? "";
    const n = i + 1;
    if (n === 1) {
      state = l === "---" ? 1 : 2;
      inSessions = false;
      seenSlug = false;
      slug = "";
      topKeys = new Set();
      continue;
    }

    // Frontmatter closes; nothing after it is our business.
    if (state === 1 && l === "---") {
      state = 2;
      inSessions = false;
      continue;
    }
    if (state !== 1) continue;

    // F4. Deliberately falls through rather than continuing: the sessions-block
    // rules below still have to see `sessions:` itself.
    if (/^[A-Za-z_][A-Za-z0-9_-]*:/.test(l)) {
      const top = l.replace(/:.*$/, "");
      if (topKeys.has(top)) {
        report(
          n,
          `duplicate \`${top}:\` at column 0 — YAML keeps the LAST one, so everything on the earlier line is discarded`,
        );
      }
      topKeys.add(top);
    }

    if (sessionsKey.test(l)) {
      inSessions = true;
      seenSlug = false;
      keys = new Set();
      continue;
    }

    // Any other column-0 key ends the sessions block.
    if (inSessions && /^[A-Za-z_]/.test(l)) inSessions = false;
    if (!inSessions) continue;

    // Entry start.
    if (slugLine.test(l)) {
      fieldIndent = indentOf(l) + 2;
      slug = l.replace(slugPrefix, "");
      seenSlug = true;
      keys = new Set();
      continue;
    }

    if (blank.test(l)) continue;

    const ind = indentOf(l);
    if (!seenSlug) {
      report(
        n,
        "session field appears before any `- slug:` — a concurrent session split an entry and orphaned these fields",
      );
      continue;
    }

    // Deeper than an entry field => nested (runtime_identity list). Shallower
    // is not a session field either. Only exact-depth keys are entry fields.
    if (ind !== fieldIndent) continue;
    if (!fieldLine.test(l)) continue;

    const key = l.replace(leading, "").replace(/:.*$/, "");
    if (keys.has(key)) {
      report(
        n,
        `duplicate \`${key}:\` inside session \`${slug}\` — a foreign \`- slug:\` was inserted into this entry, re-parenting its fields`,
      );
    }
    keys.add(key);
  }
  return out;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  // --since <ref> runs only on named entries: staged mode reads the index copy
  // while git's changed list reads the working tree, so the two never mix.
  let since: string | null = null;
  let args = argv;
  if (argv[0] === "--since") {
    since = argv[1] ?? "";
    args = argv.slice(2);
    if (since === "" || since.startsWith("-") || args.length === 0) {
      process.stderr.write(
        "usage: check-journal-entry.ts [--since <ref> <session-file>...] | [session-files...] — --since needs the entry's path\n",
      );
      exit(2);
    }
  }

  // ─── Collect files to scan ──────────────────────────────────────────────
  let STAGED_MODE = false;
  let files: string[];
  if (args.length > 0) {
    files = args;
  } else {
    STAGED_MODE = true;
    // Read and checked before it is filtered: a failed read that listed
    // nothing would exit 0 on "nothing staged" — a gate passed. NUL-separated,
    // because without -z git C-quotes a name like "caf\303\251.md" and the
    // quoted form never matched the journal pattern below.
    const r = spawnSync("git", ["diff", "--cached", "-z", "--name-only", "--diff-filter=ACM"], {
      encoding: "utf8",
      stdio: ["inherit", "pipe", "pipe"],
    });
    if (r.status !== 0) {
      const err = (r.stderr ?? "").replace(/\n+$/, "");
      const last = err.slice(err.lastIndexOf("\n") + 1);
      process.stderr.write(`check-journal-entry: could not read the staged files: ${last}\n`);
      exit(1);
    }
    files = (r.stdout ?? "").split("\0").filter((f) => /^journal\/[0-9]{4}-[0-9]{2}-[0-9]{2}\/[^/]+\.md$/.test(f));
  }

  if (files.length === 0) exit(0);

  // THE INDEX COPY IS WHAT COMMITS, and this scanned the working-tree copy — so
  // staging a journal with a duplicated frontmatter block and then repairing only
  // the file on disk committed the corruption while the check reported clean. In
  // staged mode each file is materialised from the index and scanned there, in
  // a scratch folder removed on the way out.
  const SCRATCH = STAGED_MODE ? mkdtempSync(join(tmpdir(), "check-journal-entry-")) : "";
  try {
    scanAll(files, STAGED_MODE, SCRATCH, since);
  } finally {
    if (SCRATCH !== "") rmSync(SCRATCH, { recursive: true, force: true });
  }
}

function scanTarget(f: string, staged: boolean, scratch: string): string {
  if (!staged) return f;
  const dest = join(scratch, f.replace(/\//g, "_"));
  // git writes the index copy straight into the scratch file: no buffer in
  // between, so no size past which the read fails. A copy the index cannot hand
  // back is a failure, never a fall back to the working copy — that copy is not
  // what commits, and scanning it passed corruption staged before an unstaged
  // repair.
  const fd = openSync(dest, "w");
  let r: ReturnType<typeof spawnSync>;
  try {
    r = spawnSync("git", ["show", `:${f}`], { encoding: "utf8", stdio: ["ignore", fd, "pipe"] });
  } finally {
    closeSync(fd);
  }
  if (r.status !== 0) {
    const why = String(r.stderr ?? r.error?.message ?? "").replace(/\n+$/, "");
    const last = why.slice(why.lastIndexOf("\n") + 1);
    process.stderr.write(
      `check-journal-entry: could not read the staged copy of ${f}: ${last || `git show exited ${r.status}`}\n`,
    );
    exit(1);
  }
  return dest;
}

function scanAll(files: string[], staged: boolean, scratch: string, since: string | null = null): void {
  const issues: string[] = [];

  for (const journalPath of files) {
    const journal = scanTarget(journalPath, staged, scratch);
    if (!isFile(journal)) continue;
    const lines = linesOf(journal);

    // ─── F1: one frontmatter block per file ──────────────────────────────
    // Column-0 `date:` / `sessions:` only appear in frontmatter — journal bodies
    // are `###` headings and `**Label:**` bullets — so a count above one is a
    // stray block, not prose.
    const dateKey = new RegExp(`^date:${SP}`);
    const sessionsKey = new RegExp(`^sessions:${SP}*$`);
    const dateCount = lines.filter((l) => dateKey.test(l)).length;
    const sessionsCount = lines.filter((l) => sessionsKey.test(l)).length;

    if (dateCount > 1 || sessionsCount > 1) {
      issues.push(
        `${journalPath}: ${dateCount} 'date:' and ${sessionsCount} 'sessions:' keys at column 0 — expected at most 1 of each.`,
      );
      issues.push("  A concurrent session appended a SECOND frontmatter block mid-file. A reader");
      issues.push("  reads only the first, so every session in the later block is invisible to it.");
      issues.push("  offending lines:");
      const offending = lines
        .map((l, i) => ({ l, n: i + 1 }))
        .filter(({ l }) => dateKey.test(l) || sessionsKey.test(l))
        .slice(0, 20);
      for (const { l, n } of offending) issues.push(`    ${n}:${l}`);
    }

    if (dateCount === 0) {
      issues.push(`${journalPath}: no 'date:' key at column 0 — frontmatter block missing or malformed.`);
    }

    // ─── F5: the file's slug is the session its body is about ────────────
    if (!basename(journalPath).startsWith("0000-")) {
      // The value may be QUOTED — a session name containing `: ` has to be, or the
      // front matter is not valid YAML — so compare what the quotes contain.
      const fmSlug = frontMatterValue(lines, "slug", true)?.value ?? "";
      const firstHeading = firstBodyHeading(lines);
      if (fmSlug === "") {
        issues.push(`${journalPath}: no 'slug:' key — a reader of the journal keys this session to it.`);
      } else if (fmSlug !== firstHeading) {
        issues.push(
          `${journalPath}: front matter says slug '${fmSlug}' but the first body heading is '### ${firstHeading}'.`,
        );
        issues.push("  A reader files this file under the front matter's slug, so its record");
        issues.push("  would land on a session whose write-up is somewhere else.");
      }

      // ─── F8: root_cause_status is one of four ────────────────────────────
      // Optional key; when present its value is compared unquoted. The line
      // number comes from the same pass so the message can point at it.
      const rcs = frontMatterValue(lines, "root_cause_status", false);
      if (rcs && rcs.value !== "" && !`|${ROOT_CAUSE_VALUES}|`.includes(`|${rcs.value}|`)) {
        issues.push(
          `${journalPath}:${rcs.line}: F8 — root_cause_status '${rcs.value}' is not one of ${ROOT_CAUSE_VALUES.replace(/\|/g, " | ")} — journal-entry.md § Field reference says which each case is; a detail goes on the **Root-Cause Status:** line, not in the key.`,
        );
      }

      const when = `${frontMatterValue(lines, "date", false)?.value ?? ""}T${frontMatterValue(lines, "time", false)?.value ?? "00:00"}`;

      // ─── F10: the entry says nothing is left to ask ──────────────────────
      if (when >= F10_FROM) {
        const open = frontMatterValue(lines, "open_items", true);
        if (!open || open.value !== "none") {
          issues.push(
            `${journalPath}${open ? `:${open.line}` : ""}: F10 — ${open ? `open_items '${open.value}'` : "no 'open_items:' key"}: the only value is 'none'. A question, issue or improvement this run surfaced is done now or asked in the reply as a numbered list, recommendation first, and the run halts before the close — never parked in a report, a \`rejected:\` line or the reply under the close's last line (auto-close-gate.md precondition (iii)).`,
          );
        }
      }
      issues.push(...bodyChecks(lines, journalPath, when, landingOf(journalPath, since, issues, when)));
    }

    // Reported against the file actually read — in staged mode, the copy
    // materialised from the index.
    const structure = structureChecks(lines, journal);
    if (structure.length > 0) {
      issues.push(`${journalPath}: corrupt frontmatter structure.`);
      for (const line of structure) issues.push(`    ${line}`);
    }
  }

  // ─── Report ─────────────────────────────────────────────────────────────
  if (issues.length > 0) {
    const err = [
      "",
      "JOURNAL ENTRY GATE FAILED — the entry does not follow close/references/journal-entry.md:",
      ...issues.map((i) => `  ${i}`),
      "",
      "Fix (do NOT delete the other session's content — it is someone else's close):",
      "  0. Slug/heading disagreement: make the front matter's 'slug:' and the first",
      "     '### ' heading identical — both contain the full session title, not the",
      "     filename stem. Keep the allocated filename and ledger path unchanged.",
      "  1. Two frontmatter blocks: fold the later block's '- slug:' entries and its",
      "     tags into the FIRST block, then delete the stray '---'/'date:'/'tags:'/",
      "     'sessions:'/'---' fragment. Leave its body '###' section where it is.",
      "  2. Duplicate key / orphaned fields: find the '- slug:' that was inserted",
      "     mid-entry and move it (with its own fields) below the entry it split,",
      "     so every field sits under the slug that actually produced it.",
      "  3. Duplicate key at column 0: MERGE the two lines' values into the first",
      "     one and delete the second. Do not just delete a line — for 'tags:' that",
      "     throws away whichever topics were unique to it.",
      "  4. F6 (a label outside the set): move the content where the message says and",
      "     delete the label. F7 (a Decisions bullet): replace prose with a link to the",
      "     file that holds the choice, or a one-line 'rejected: <what> — <why>'.",
      "     F8 (root_cause_status): pick one of the four values.",
      "     F13 (a correction): answer each kept correction, in order, under **Changes:**",
      "     with '- correction → check <path>:<line>' (a test, hook or lint this landing",
      "     added or fixed) or '- correction → one-off: <why no check here answers it>'.",
      "     F14 (a changed skill): run it once on a real input and write, under **Findings:**,",
      "     '- skill-run: <skill> — <the command in backticks> → <what came back>', or for a",
      "     change to prose alone '- skill-run: <skill> not-run — <why>'.",
      "  5. Schema: close/references/journal-entry.md",
      "",
    ];
    process.stderr.write(`${err.join("\n")}\n`);
    exit(1);
  }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  await runToExit(main);
}

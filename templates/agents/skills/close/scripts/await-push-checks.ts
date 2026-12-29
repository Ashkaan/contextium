#!/usr/bin/env -S node --experimental-strip-types
// await-push-checks.ts — has everything GitHub reports on a pushed commit
// finished, and did all of it pass?
//
// WHY. A close that waits for a push's deploy only where it knows the kind of
// deploy — one workflow here, one hosting provider's build there — calls
// everything else "nothing to wait for", and a site whose build failed closes
// green. But nearly every deploy reports to GitHub on the pushed commit:
// GitHub Actions and hosted builds (Cloudflare Pages and Workers Builds,
// Vercel, Netlify) as check runs, a deployer of your own as a commit status.
// So this waits on all of it, through one reader, and a check that is not a
// deploy (CI) is judged the same: the close is done only when nothing the push
// started is still running or has failed.
//
// READS, through `gh api` (the host's login; no token is read here):
//   repos/<repo>/commits/<sha>/check-runs and /status, every page of each
//   repos/<repo>/commits/<sha>            a first parent, for the empty case
//   repos/<repo>/actions/runs             the commit's own workflow runs, before
//                                         a verdict: one still in line has no
//                                         check run yet
//   repos/<repo>/actions/runs, contents   which workflows an ancestor ran, and
//                                         whether each filters pushes by path
//   repos/<repo>, commits/<branch>, compare   the trunk tip, for a cancel
//
// EXIT
//   0  every check finished `success`, `neutral` or `skipped` (a status
//      `success`), and nothing new appeared for --quiet seconds
//   1  a failure, anything still running at --finish-timeout, an answer that
//      could not be read, or an empty commit where a deploy was expected
//   2  usage
//   3  nothing reported within --first-seen-timeout, where nothing was expected
// Each finished check prints `<name>: <conclusion> (<url>)` on stdout as it
// finishes; on exit 1 or 3 the last line says why.
//
// RULES THAT ARE NOT OBVIOUS
//   - A verdict needs a fresh, complete, schema-checked read of BOTH endpoints.
//     A failed read keeps what was seen and is never "nothing there".
//   - A check run is its app and name, a status its context; the highest id
//     of each decides, so a re-run replaces the attempt that failed.
//   - The quiet interval restarts whenever a check appears, finishes or is
//     re-run: a second workflow queued after the first finished is waited for.
//   - Every check a verdict counts must be in the newest read; one that drops
//     out is never passed on an older reading.
//   - A STATUS THE LAST MARKED PUSH CARRIED IS OWED, and so is a check run
//     the nearest reporting ancestor got from an app other than Actions. Walking first parents
//     (up to ANCESTORS back — a fast-forward pushes commits that were never a
//     trunk tip), each commit status context on the nearest ancestor that
//     carried any must appear here too, since a status comes after the thing
//     it marks (a deployer can mark a build minutes after it finishes). A
//     deployer may mark only the newest build, so a later trunk commit
//     containing this one, with checks of its own, settles it — and owes the
//     marks this one was owed.
//   - AN EMPTY COMMIT. A repo that reports nothing must stay closable, but a
//     deploy trigger that broke must not pass. So the nearest ancestor that
//     reported anything decides:
//     a check run from an app other than Actions, or an Actions workflow this
//     push would start — no path filter, or one a changed file passes (a
//     build that skips docs) — means one was expected here. A workflow
//     whose push trigger was removed since expects nothing; a filter or an
//     `on:` this cannot read expects one. A status alone expects nothing: it marks a
//     build, it does not start one. When one was expected and none started,
//     but the trunk tip contains this commit and reported checks of its own,
//     the tip's checks decide, owing what this one was owed: GitHub can drop
//     a push's runs outright while a later push deploys this commit. A
//     broken trigger still fails: a tip it broke reports nothing.
//   - A RUN STILL IN LINE HAS NO JOB, SO NO CHECK RUN. GitHub creates a run's
//     job when the run ahead of it in its concurrency group ends, so a push
//     made seconds after another can have every run `pending`, and nothing
//     reported on it, for minutes. So where a verdict is about to be given,
//     and only there, the commit's workflow runs are read too, and any whose
//     status is not `completed` holds it. The commit is read again after the
//     runs read that found none, since a run's job is there before the run
//     ends, and a run seen in line is followed by a quiet interval of its own.
//     A run can stay in line for days during an outage, so while one is, and
//     all this commit did report has passed, a trunk tip that contains it and
//     whose own run of each same workflow succeeded decides, owing what this
//     one was owed, within this commit's limit: any other check there proves
//     no deploy.
//   - A CANCEL, OR A MARK THAT ERRORED OR REFUSED. A newer push cancels an
//     older run still building (a workflow's concurrency group); a status in
//     state `error` is a marker that could not judge (a deployer's "internal
//     error"), and one in state `failure` refused the build — and a deployer
//     may re-mark neither once a newer build is live. When those are the only
//     problems and the trunk tip contains this commit, the tip's checks
//     decide, and the tip owes the same mark as a success: its deploy carries
//     this commit too, so re-polling would refuse forever. A failed CHECK RUN
//     (a build or CI job) is a verdict on this commit and is never settled
//     this way.
//
// Caller: .agents/skills/close/scripts/land.ts (`pollDeploy`), the only one.
// Test: await-push-checks.test.ts, the program against a fake GitHub.

import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";
import { execFile } from "node:child_process";
import process from "node:process";

const PASS = new Set(["success", "neutral", "skipped"]);
const PER_PAGE = 100;
const MAX_PAGES = 20;
const ANCESTORS = 10;
const SETTLE_TRIES = 3;
const ACTIONS = "github-actions";

interface Opts {
  repo: string;
  sha: string;
  firstSeenSec: number;
  finishSec: number;
  quietSec: number;
  intervalSec: number;
}

/** One check run or status, as the newest read of it. `app` is "" for a status. */
interface Check {
  key: string;
  name: string;
  app: string;
  id: number;
  done: boolean;
  outcome: string;
  url: string;
}

type Read<T> = { ok: true; value: T } | { ok: false; why: string; missing?: boolean };

function usage(msg: string): never {
  process.stderr.write(
    `await-push-checks: ${msg}\nusage: await-push-checks.ts --repo <owner/name> --sha <sha> [--first-seen-timeout s] [--finish-timeout s] [--quiet s] [--interval s]\n`,
  );
  exit(2);
}

function parseArgs(argv: string[]): Opts {
  const o: Opts = {
    repo: "",
    sha: "",
    firstSeenSec: 120,
    finishSec: 1800,
    quietSec: 60,
    intervalSec: 10,
  };
  const num = (flag: string, v: string | undefined): number => {
    const n = Number(v);
    if (v === undefined || v === "" || !Number.isFinite(n) || n < 0) usage(`${flag} needs a number of seconds`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") o.repo = argv[++i] ?? "";
    else if (a === "--sha") o.sha = argv[++i] ?? "";
    else if (a === "--first-seen-timeout") o.firstSeenSec = num(a, argv[++i]);
    else if (a === "--finish-timeout") o.finishSec = num(a, argv[++i]);
    else if (a === "--quiet") o.quietSec = num(a, argv[++i]);
    else if (a === "--interval") o.intervalSec = num(a, argv[++i]);
    else usage(`unknown argument: ${a}`);
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(o.repo)) usage("--repo <owner/name> required");
  if (!/^[0-9a-f]{7,40}$/.test(o.sha)) usage("--sha <commit sha> required");
  return o;
}

function gh(path: string): Promise<Read<unknown>> {
  return new Promise((resolve) => {
    // This harness sets FORCE_COLOR and CLICOLOR_FORCE. gh then wraps the JSON
    // in ANSI, and JSON.parse reports "not JSON" for a commit whose checks passed.
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", CLICOLOR: "0", GH_FORCE_TTY: "0" };
    delete env.FORCE_COLOR;
    delete env.CLICOLOR_FORCE;
    execFile("gh", ["api", path], { timeout: 30_000, maxBuffer: 64 * 1024 * 1024, env }, (err, stdout, stderr) => {
      if (err) {
        const detail = (String(stderr).trim() || err.message).split("\n")[0] ?? "";
        return resolve({ ok: false, why: `${path}: ${detail.slice(0, 200)}`, missing: /HTTP 404/.test(detail) });
      }
      try {
        resolve({ ok: true, value: JSON.parse(stdout) });
      } catch {
        resolve({ ok: false, why: `${path}: not JSON` });
      }
    });
  });
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v !== "";
const short = (sha: string): string => sha.slice(0, 7);

function checkRun(v: unknown): Check | null {
  if (!isObj(v) || typeof v.id !== "number" || !str(v.name) || !str(v.status)) return null;
  if (!isObj(v.app) || !str(v.app.slug)) return null;
  const done = v.status === "completed";
  if (done && !str(v.conclusion)) return null;
  const url = str(v.html_url) ? v.html_url : str(v.details_url) ? v.details_url : "";
  return {
    key: `run ${v.app.slug} ${v.name}`,
    name: v.name,
    app: v.app.slug,
    id: v.id,
    done,
    outcome: done ? String(v.conclusion) : v.status,
    url,
  };
}

function commitStatus(v: unknown): Check | null {
  if (!isObj(v) || typeof v.id !== "number" || !str(v.context)) return null;
  if (!["success", "failure", "error", "pending"].includes(String(v.state))) return null;
  if (v.target_url !== null && v.target_url !== undefined && typeof v.target_url !== "string") return null;
  return {
    key: `status ${v.context}`,
    name: v.context,
    app: "",
    id: v.id,
    done: v.state !== "pending",
    outcome: String(v.state),
    url: typeof v.target_url === "string" ? v.target_url : "",
  };
}

/** Every page of one list endpoint. A page that is missing, malformed or short
 *  of `total_count` fails the whole read: a partial list is never the list. */
async function readList(path: string, listKey: string, parse: (v: unknown) => Check | null): Promise<Read<Check[]>> {
  const out: Check[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await gh(`${path}?per_page=${PER_PAGE}&page=${page}`);
    if (!r.ok) return r;
    const body = r.value;
    if (!isObj(body) || typeof body.total_count !== "number" || !Array.isArray(body[listKey])) {
      return { ok: false, why: `${path}: malformed answer on page ${page}` };
    }
    const items = body[listKey] as unknown[];
    for (const item of items) {
      const c = parse(item);
      if (c === null) return { ok: false, why: `${path}: malformed ${listKey} entry on page ${page}` };
      out.push(c);
    }
    if (out.length >= body.total_count) return { ok: true, value: out };
    if (items.length === 0) {
      return { ok: false, why: `${path}: page ${page} empty with ${out.length} of ${body.total_count} read` };
    }
  }
  return { ok: false, why: `${path}: more than ${MAX_PAGES} pages` };
}

/** Both endpoints for one commit, or a failed read if either failed. */
async function readCommit(repo: string, sha: string): Promise<Read<Check[]>> {
  const [runs, statuses] = await Promise.all([
    readList(`repos/${repo}/commits/${sha}/check-runs`, "check_runs", checkRun),
    readList(`repos/${repo}/commits/${sha}/status`, "statuses", commitStatus),
  ]);
  if (!runs.ok) return runs;
  if (!statuses.ok) return statuses;
  return { ok: true, value: [...runs.value, ...statuses.value] };
}

/** A check's name as printed: its app or "status" added only when two share it. */
function label(c: Check, all: Iterable<Check>): string {
  for (const o of all) if (o.key !== c.key && o.name === c.name) return `${c.name} [${c.app || "status"}]`;
  return c.name;
}

const passed = (c: Check): boolean => c.done && (c.app === "" ? c.outcome === "success" : PASS.has(c.outcome));

/** `sha`/`checks`: the nearest ancestor that reported anything, or null.
 *  `marks`: the statuses of the nearest that carried any, which can be
 *  further back — a superseded build's commit has checks but no mark.
 *  `deployRuns`: likewise the check runs from apps other than Actions of the
 *  nearest that carried any — a lint-only parent must not hide them. */
type Near = { sha: string; checks: Check[]; marks: Check[]; deployRuns: Check[] } | null;

/** Walk first parents of <sha>, up to ANCESTORS back, for the Near. */
async function nearestReporting(repo: string, sha: string): Promise<Read<Near>> {
  let cur = sha;
  let found: { sha: string; checks: Check[] } | null = null;
  let marks: Check[] | null = null;
  let deployRuns: Check[] | null = null;
  for (let i = 0; i < ANCESTORS; i++) {
    const c = await gh(`repos/${repo}/commits/${cur}`);
    if (!c.ok) return c;
    const parents = isObj(c.value) ? c.value.parents : undefined;
    if (!Array.isArray(parents)) return { ok: false, why: `repos/${repo}/commits/${cur}: malformed answer` };
    if (parents.length === 0) break;
    const parent = isObj(parents[0]) ? parents[0].sha : undefined;
    if (!str(parent)) return { ok: false, why: `repos/${repo}/commits/${cur}: malformed parent` };
    const checks = await readCommit(repo, parent);
    if (!checks.ok) return checks;
    if (found === null && checks.value.length > 0) found = { sha: parent, checks: checks.value };
    const m = checks.value.filter((x) => x.app === "");
    if (marks === null && m.length > 0) marks = m;
    const d = checks.value.filter((x) => x.app !== "" && x.app !== ACTIONS);
    if (deployRuns === null && d.length > 0) deployRuns = d;
    if (found !== null && marks !== null && deployRuns !== null)
      return { ok: true, value: { ...found, marks, deployRuns } };
    cur = parent;
  }
  return {
    ok: true,
    value: found === null ? null : { ...found, marks: marks ?? [], deployRuns: deployRuns ?? [] },
  };
}

/** Why a deploy was expected of an empty <sha>, or null when nothing was. */
async function expectation(repo: string, sha: string, near: Near): Promise<Read<string | null>> {
  if (near === null) return { ok: true, value: null };
  const app = near.checks.find((x) => x.app !== "" && x.app !== ACTIONS);
  if (app) return { ok: true, value: `${short(near.sha)} reported ${app.name}` };
  // A deploy app's run further back, past a lint-only parent, is expected too
  // (Contextium v9.2.0 review).
  const earlier = near.deployRuns[0];
  if (earlier) return { ok: true, value: `an earlier push reported ${earlier.name}` };
  if (!near.checks.some((x) => x.app === ACTIONS)) return { ok: true, value: null };
  return pushWorkflowExpected(repo, near.sha, sha);
}

type Filter =
  | { kind: "absent" }
  | { kind: "none" }
  | { kind: "paths" | "ignore"; patterns: RegExp[] }
  | { kind: "unknown"; what: "path filter" | "triggers" };

/** A YAML flow list's items, a quoted one's commas kept; null when a quote
 *  is left open. */
function flowItems(body: string): string[] | null {
  const items: string[] = [];
  let cur = "";
  let quote = "";
  for (const ch of body) {
    if (quote !== "") {
      if (ch === quote) quote = "";
      else cur += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ",") {
      items.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (quote !== "") return null;
  items.push(cur.trim());
  return items;
}

/** A workflow's push trigger, read from its text: "absent" when its `on:`
 *  names no push (a deploy moved to workflow_dispatch only starts on no push),
 *  "none" for a push with no path filter, else the filter. Anything this cannot
 *  read for certain — an `on:` it cannot find or parse, a negation, a bracket
 *  or brace glob, a list it cannot parse — is "unknown", which expects a run
 *  rather than excusing one. */
function pushFilter(yml: string): Filter {
  const lines = yml.split("\n");
  const indentOf = (l: string): number => l.length - l.trimStart().length;
  const skip = (l: string): boolean => l.trim() === "" || l.trim().startsWith("#");
  // A value with its trailing comment and quotes removed.
  const value = (v: string): string =>
    v
      .replace(/(^|\s)#.*$/, "")
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2");
  const triggers: Filter = { kind: "unknown", what: "triggers" };
  // YAML 1.1 reads a bare `on` key as true, so a workflow may spell it either way.
  const onAt = lines.findIndex((l) => /^(?:on|"on"|'on'|true)\s*:(?:\s|$)/.test(l));
  if (onAt < 0) return triggers;
  // An anchor (&x), alias (*x), merge key (<<) or tag (!x) anywhere in the
  // on: block changes what it means in ways this reader does not follow
  // (GitHub's YAML parser supports them): on: &events [push] is a push
  // trigger. Quoted text is blanked first, so a quoted '**.md' glob is text.
  const onLines = [lines[onAt] ?? ""];
  for (const l of lines.slice(onAt + 1)) {
    if (skip(l)) continue;
    if (indentOf(l) === 0) break;
    onLines.push(l);
  }
  const nodeProp = /(?:^|:\s|-\s|[[{,])\s*[&*!]|^\s*<<\s*:/;
  for (const l of onLines) {
    const bare = l.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g, '""').replace(/(^|\s)#.*$/, "");
    if (nodeProp.test(bare)) return triggers;
  }
  const onRest = value((lines[onAt] ?? "").replace(/^[^:]*:/, ""));
  if (onRest.startsWith("[")) {
    if (!onRest.endsWith("]")) return triggers;
    const flow = flowItems(onRest.slice(1, -1));
    if (flow === null) return triggers;
    return flow.map(value).includes("push") ? { kind: "none" } : { kind: "absent" };
  }
  if (onRest.startsWith("{")) return triggers;
  if (onRest !== "") return onRest === "push" ? { kind: "none" } : { kind: "absent" };
  const onBlock: string[] = [];
  for (const l of lines.slice(onAt + 1)) {
    if (skip(l)) continue;
    if (indentOf(l) === 0) break;
    onBlock.push(l);
  }
  const child = indentOf(onBlock[0] ?? "");
  if (onBlock.length === 0) return triggers;
  if (/^\s*-(\s|$)/.test(onBlock[0] ?? "")) {
    const events: string[] = [];
    for (const l of onBlock) {
      const item = l.match(/^\s*-\s*(.*)$/);
      if (indentOf(l) !== child || !item) return triggers;
      events.push(value(item[1] ?? ""));
    }
    return events.includes("push") ? { kind: "none" } : { kind: "absent" };
  }
  const pushAt = onBlock.findIndex((l) => indentOf(l) === child && /^\s*(?:push|"push"|'push')\s*:(?:\s|$)/.test(l));
  if (pushAt < 0) return { kind: "absent" };
  const pushRest = value((onBlock[pushAt] ?? "").replace(/^[^:]*:/, ""));
  if (pushRest === "{}" || pushRest === "null" || pushRest === "~") return { kind: "none" };
  if (pushRest !== "") return { kind: "unknown", what: "path filter" };
  const block: string[] = [];
  for (const l of onBlock.slice(pushAt + 1)) {
    if (indentOf(l) <= child) break;
    block.push(l);
  }
  const k = block.findIndex((l) => /^\s*paths(-ignore)?\s*:/.test(l));
  if (k < 0) return { kind: "none" };
  const m = (block[k] ?? "").match(/^(\s*)(paths(?:-ignore)?)\s*:\s*(.*?)\s*(#.*)?$/);
  if (!m) return { kind: "unknown", what: "path filter" };
  const rest = m[3] ?? "";
  let items: string[];
  if (rest.startsWith("[") && rest.endsWith("]")) {
    const flow = flowItems(rest.slice(1, -1));
    if (flow === null) return { kind: "unknown", what: "path filter" };
    items = flow;
  } else if (rest === "") {
    items = [];
    for (const l of block.slice(k + 1)) {
      if (indentOf(l) <= (m[1] ?? "").length) break;
      const item = l.match(/^\s*-\s*(.*?)\s*(#.*)?$/);
      if (!item) return { kind: "unknown", what: "path filter" };
      items.push(item[1] ?? "");
    }
  } else {
    return { kind: "unknown", what: "path filter" };
  }
  const patterns = items.map((s) => s.trim().replace(/^(["'])(.*)\1$/, "$2"));
  if (patterns.length === 0 || patterns.some((p) => p === "" || /[!\[\]{}\\]/.test(p)))
    return { kind: "unknown", what: "path filter" };
  const res = patterns.map(globRegex);
  if (res.some((r) => r === null)) return { kind: "unknown", what: "path filter" };
  return { kind: m[2] === "paths" ? "paths" : "ignore", patterns: res as RegExp[] };
}

// GitHub's filter glob (docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax,
// "Filter pattern cheat sheet"): a double star crosses `/`,
// and a double star then `/` also matches no folder at all; `*` stops at `/`;
// `?` and `+` are zero-or-one and one-or-more of the character before. Null
// for a `?` or `+` that does not follow a plain character, which the sheet
// leaves undefined.
function globRegex(pattern: string): RegExp | null {
  let re = "";
  let afterLiteral = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] ?? "";
    if (ch === "?" || ch === "+") {
      if (!afterLiteral) return null;
      re += ch;
      afterLiteral = false;
      continue;
    }
    afterLiteral = false;
    if (pattern.startsWith("**/", i)) {
      re += "(?:.*/)?";
      i += 2;
    } else if (pattern.startsWith("**", i)) {
      re += ".*";
      i++;
    } else if (ch === "*") {
      re += "[^/]*";
    } else {
      re += ch.replace(/[.^$|()]/g, "\\$&");
      afterLiteral = ch !== "/";
    }
  }
  return new RegExp(`^${re}$`);
}

/** Whether <filter> starts its workflow for a push changing <files>. */
function starts(filter: { kind: "paths" | "ignore"; patterns: RegExp[] }, files: string[]): string | null {
  const hit = (f: string) => filter.patterns.some((p) => p.test(f));
  const f = filter.kind === "paths" ? files.find(hit) : files.find((x) => !hit(x));
  return f ?? null;
}

/** One workflow run GitHub holds for a commit, whether or not it has a job.
 *  `path` is its workflow file, without the `@ref` GitHub may add. */
interface WorkflowRun {
  path: string;
  name: string;
  event: string;
  status: string;
  conclusion: string;
}

/** Every workflow run of <sha>. A list that is not as long as its own
 *  `total_count` is a failed read: the run left out may be the one in line. */
async function workflowRuns(repo: string, sha: string): Promise<Read<WorkflowRun[]>> {
  const what = `repos/${repo}/actions/runs`;
  const r = await gh(`${what}?head_sha=${sha}&per_page=${PER_PAGE}`);
  if (!r.ok) return r;
  const list = isObj(r.value) ? r.value.workflow_runs : undefined;
  const total = isObj(r.value) ? r.value.total_count : undefined;
  if (!Array.isArray(list) || typeof total !== "number") return { ok: false, why: `${what}: malformed answer` };
  const out: WorkflowRun[] = [];
  for (const run of list) {
    if (!isObj(run) || !str(run.path) || !str(run.name) || !str(run.event) || !str(run.status)) {
      return { ok: false, why: `${what}: malformed run` };
    }
    out.push({
      path: run.path.replace(/@.*$/, ""),
      name: run.name,
      event: run.event,
      status: run.status,
      conclusion: str(run.conclusion) ? run.conclusion : "",
    });
  }
  if (out.length !== total) return { ok: false, why: `${what}: ${out.length} of ${total} runs read` };
  return { ok: true, value: out };
}

/** Any status but `completed`, one GitHub adds later included. */
const unfinished = (runs: WorkflowRun[]): WorkflowRun[] => runs.filter((r) => r.status !== "completed");
const notFinished = (runs: WorkflowRun[]): string[] => runs.map((r) => `${r.name} has not finished (${r.status})`);

/** The workflows <ancestor>'s push ran, read at <sha>: the first that this
 *  push would start too — no path filter, or a filter a changed file passes —
 *  is why a run was expected. */
async function pushWorkflowExpected(repo: string, ancestor: string, sha: string): Promise<Read<string | null>> {
  const runs = await workflowRuns(repo, ancestor);
  if (!runs.ok) return runs;
  const paths = new Set(runs.value.filter((run) => run.event === "push").map((run) => run.path));
  let files: string[] | null = null;
  for (const path of paths) {
    const f = await gh(`repos/${repo}/contents/${path}?ref=${sha}`);
    if (!f.ok && f.missing) continue;
    if (!f.ok) return f;
    if (!isObj(f.value) || typeof f.value.content !== "string") {
      return { ok: false, why: `repos/${repo}/contents/${path}: malformed answer` };
    }
    const filter = pushFilter(Buffer.from(f.value.content, "base64").toString("utf8"));
    const ran = `${short(ancestor)} ran ${path}`;
    // A trigger removed since that push starts nothing on this one.
    if (filter.kind === "absent") continue;
    if (filter.kind === "none") return { ok: true, value: `${ran}, which runs on every push` };
    if (filter.kind === "unknown") return { ok: true, value: `${ran}, whose ${filter.what} this cannot read` };
    if (files === null) {
      const c = await changedFiles(repo, ancestor, sha);
      if (!c.ok) return c;
      if (c.value === null) return { ok: true, value: `${ran}, and this push changed too many files to tell` };
      files = c.value;
    }
    const by = starts(filter, files);
    if (by !== null) return { ok: true, value: `${ran}, which this push's ${by} starts` };
  }
  return { ok: true, value: null };
}

/** The files changed from <base> to <head> (a rename's old name too), or null
 *  when GitHub's list may be cut short, which cannot excuse a run. A push that
 *  changes no file starts no filtered workflow (the same page). */
async function changedFiles(repo: string, base: string, head: string): Promise<Read<string[] | null>> {
  const r = await gh(`repos/${repo}/compare/${base}...${head}`);
  if (!r.ok) return r;
  const list = isObj(r.value) ? r.value.files : undefined;
  if (!Array.isArray(list)) return { ok: false, why: `repos/${repo}/compare: malformed answer` };
  const files: string[] = [];
  for (const f of list) {
    if (!isObj(f) || !str(f.filename)) return { ok: false, why: `repos/${repo}/compare: malformed file` };
    files.push(f.filename);
    if (str(f.previous_filename)) files.push(f.previous_filename);
  }
  return { ok: true, value: list.length >= 300 ? null : files };
}

/** A commit status (no app) that errored or refused: a deployer that
 *  marks only the newest build leaves it, so a later trunk commit carrying the same mark
 *  as a success settles it. */
const isMarkProblem = (c: Check): boolean => c.app === "" && (c.outcome === "error" || c.outcome === "failure");

/** The trunk tip when it contains <sha>, is not it, and reported checks of
 *  its own; else null. */
async function laterTip(repo: string, sha: string): Promise<string | null> {
  const meta = await gh(`repos/${repo}`);
  const branch = meta.ok && isObj(meta.value) ? meta.value.default_branch : undefined;
  if (!str(branch)) return null;
  const tip = await gh(`repos/${repo}/commits/${branch}`);
  const tipSha = tip.ok && isObj(tip.value) ? tip.value.sha : undefined;
  if (!str(tipSha) || tipSha.startsWith(sha) || sha.startsWith(tipSha)) return null;
  const cmp = await gh(`repos/${repo}/compare/${sha}...${tipSha}`);
  const status = cmp.ok && isObj(cmp.value) ? cmp.value.status : undefined;
  if (status !== "ahead") return null;
  // A tip that reported nothing (a docs-only push) carries no deploy of its
  // own to settle anything by.
  const own = await readCommit(repo, tipSha);
  return own.ok && own.value.length > 0 ? tipSha : null;
}

/** What a run is a run of. One file can hold a job only a push starts, so its
 *  scheduled run says nothing about the push's. */
const started = (r: WorkflowRun): string => `${r.path}\0${r.event}`;

/** The trunk tip that settles <sha> while runs of it are in line, and those
 *  runs: laterTip's, when its own run of each of their workflows, on
 *  the same event, succeeded.
 *  <sha>'s runs are read after the tip's, since another can queue during the
 *  lookup. A list that cannot be read settles nothing yet. */
async function tipThatRan(repo: string, sha: string): Promise<{ tip: string; held: WorkflowRun[] } | null> {
  const tip = await laterTip(repo, sha);
  if (tip === null) return null;
  const its = await workflowRuns(repo, tip);
  const own = its.ok ? await workflowRuns(repo, sha) : its;
  if (!its.ok || !own.ok) {
    const why = its.ok ? (own.ok ? "" : own.why) : `the later commit ${short(tip)}: ${its.why}`;
    process.stderr.write(`await-push-checks: ${why}\n`);
    return null;
  }
  const ran = new Set(its.value.filter((r) => r.status === "completed" && r.conclusion === "success").map(started));
  const held = unfinished(own.value);
  return held.length > 0 && held.every((r) => ran.has(started(r))) ? { tip, held } : null;
}

type Watch =
  | { kind: "pass" }
  | { kind: "fail"; line: string; supersedable: boolean; owed?: Check[] }
  | { kind: "later"; tip: string; line: string; owed: Check[]; endsAt?: number }
  | { kind: "empty"; line: string; code: 1 | 3 };

const sleep = (s: number): Promise<void> => new Promise((r) => setTimeout(r, s * 1000));

/** <owed> is what an abandoned commit was still owed. The later commit that
 *  carries its deploy owes those marks too: its own walk starts a commit
 *  further back, and can end before the ancestor that carried them.
 *  <latest> is when an earlier commit's own limit ends this one's too. */
async function watch(o: Opts, sha: string, say: (line: string) => void, owed: Check[], latest: number): Promise<Watch> {
  const start = Date.now();
  const endsAt = Math.min(start + o.finishSec * 1000, latest);
  const elapsed = (): number => (Date.now() - start) / 1000;
  const seen = new Map<string, Check>();
  const printed = new Set<string>();
  let lastChange = start;
  let everRead = false;
  let near: Near | undefined;
  let tipAskedAt = 0;
  /** An empty commit's verdict, held until the ordinary read after its lookups is empty too. */
  let emptyVerdict: Watch | undefined;
  /** When a read last showed a workflow run of this commit in line. */
  let heldAt = 0;
  /** When the first runs read after that showed none: the quiet interval counts from here. */
  let clearAt = 0;
  /** A runs read found none in line, and nothing has changed since. */
  let runsClear = false;
  /** The tip found for a run in line, held until the ordinary read after its
   *  lookup shows nothing new here: this commit's own run may have ended. */
  let laterVerdict: Watch | undefined;
  /** Past the limit a commit that had a run in line, or was followed from one
   *  that did, gives no verdict but the limit's. */
  const overdue = (): boolean => (heldAt > 0 || Number.isFinite(latest)) && Date.now() >= endsAt;
  let fresh = new Set<string>();
  for (;;) {
    const r = await readCommit(o.repo, sha);
    let why = "";
    let missing: Check[] = [];
    if (r.ok) {
      everRead = true;
      fresh = new Set(r.value.map((c) => `${c.key}\t${c.id}`));
      for (const c of r.value) {
        const prev = seen.get(c.key);
        if (prev !== undefined && c.id < prev.id) continue;
        if (prev === undefined || prev.id !== c.id || prev.done !== c.done) {
          lastChange = Date.now();
          runsClear = false;
          laterVerdict = undefined;
        }
        seen.set(c.key, c);
      }
      for (const c of seen.values()) {
        const id = `${c.key}\t${c.id}`;
        if (!c.done || printed.has(id)) continue;
        printed.add(id);
        say(`${label(c, seen.values())}: ${c.outcome}${c.url ? ` (${c.url})` : ""}`);
      }
      const all = [...seen.values()];
      if (near === undefined && !overdue() && (all.length > 0 || elapsed() >= o.firstSeenSec)) {
        // The walk takes a while: read the commit again before any verdict,
        // so nothing that appeared meanwhile is missed.
        const n = await nearestReporting(o.repo, sha);
        if (n.ok) {
          near = n.value;
          continue;
        }
        why = n.why;
      }
      // A status the nearest marked ancestor carried is owed here too: a
      // deployer can mark a build minutes after it finishes. So is a check run
      // the nearest reporting ancestor got from an app other than Actions: a
      // hosted deploy (Cloudflare Pages) runs on every push, as the empty-commit
      // rule below already assumes, so lint passing alone must not hide a deploy
      // trigger that broke.
      const want = new Map([...(near?.marks ?? []), ...(near?.deployRuns ?? []), ...owed].map((c) => [c.key, c]));
      const unseen = [...want.values()].filter((c) => !seen.has(c.key));
      if (near !== undefined && all.length > 0) missing = unseen;
      const settled =
        !why &&
        all.length > 0 &&
        all.every((c) => (c.done || c.app === "") && fresh.has(`${c.key}\t${c.id}`)) &&
        (Date.now() - lastChange) / 1000 >= o.quietSec;
      const empty = !why && all.length === 0 && near !== undefined && elapsed() >= o.firstSeenSec;
      if (laterVerdict !== undefined) {
        if ((settled || empty) && Date.now() < endsAt) return laterVerdict;
        laterVerdict = undefined;
      }
      if ((settled || empty) && !runsClear && !overdue()) {
        const own = await workflowRuns(o.repo, sha);
        if (own.ok) {
          if (unfinished(own.value).length > 0) {
            heldAt = Date.now();
            clearAt = 0;
            emptyVerdict = undefined;
            if (all.every(passed) && (Date.now() - tipAskedAt) / 1000 >= o.quietSec) {
              tipAskedAt = Date.now();
              const later = await tipThatRan(o.repo, sha);
              if (later !== null && Date.now() < endsAt) {
                // All this commit reported has passed, so it is owed what it has not seen.
                const line = notFinished(later.held).join("; ");
                laterVerdict = { kind: "later", tip: later.tip, owed: unseen, line, endsAt };
                continue;
              }
            }
          } else if (heldAt === 0 || (Date.now() - (clearAt ||= Date.now())) / 1000 >= o.quietSec) {
            // A run that ended after the read above has its job by now: the
            // commit is read again before any verdict. Inside the quiet
            // interval after a run in line the runs are asked for each time,
            // since another can queue meanwhile.
            runsClear = true;
            continue;
          }
        } else {
          why = own.why;
          emptyVerdict = undefined;
        }
      }
      const decide = runsClear && !overdue();
      if (settled && decide) {
        const waiting = all.filter((c) => !c.done);
        const bad = all.filter((c) => c.done && !passed(c));
        if (bad.length > 0) {
          return {
            kind: "fail",
            line: bad.map((c) => `${label(c, all)} ${c.outcome}`).join("; "),
            // A cancelled run, or a mark (a commit status: a
            // deployer's) that errored or refused. A failed check run is a
            // verdict on this commit's own build and is never superseded.
            supersedable: bad.every((c) => (c.app !== "" && c.outcome === "cancelled") || isMarkProblem(c)),
            // A mark that errored or refused is still owed by the commit that
            // settles it, and must pass there.
            owed: [...missing, ...waiting, ...bad.filter(isMarkProblem)],
          };
        }
        if (missing.length === 0 && waiting.length === 0) return { kind: "pass" };
        // The deployer marks only the newest build: a later trunk commit
        // that contains this one carries its deploy, and decides.
        if ((Date.now() - tipAskedAt) / 1000 >= o.quietSec) {
          tipAskedAt = Date.now();
          const tip = await laterTip(o.repo, sha);
          if (tip !== null) {
            return {
              kind: "later",
              tip,
              owed: [...missing, ...waiting],
              line: [
                ...(missing.length ? [`${missing.map((c) => c.name).join(", ")} not reported`] : []),
                ...waiting.map((c) => `${c.name} pending`),
              ].join("; "),
            };
          }
        }
      }
      if (near !== undefined && empty && decide) {
        // The verdict below stands only on the ordinary read after its
        // lookups, which records whatever appeared meanwhile in `seen` like
        // any other read: a run of its own (a failed deploy above all) is
        // judged on this commit, never passed by a tip, and stays judged even
        // if a later read is empty. A failed read is a failed read. The runs are
        // asked for again too: one queued during the lookups has no job to show.
        if (emptyVerdict !== undefined) return emptyVerdict;
        const e = await expectation(o.repo, sha, near);
        if (e.ok) {
          if (e.value === null) emptyVerdict = { kind: "empty", code: 3, line: `no deploy reported for ${o.repo}` };
          else {
            const line = `expected a deploy for ${o.repo} and none started (${e.value})`;
            // GitHub dropped this push's runs, but a later trunk push that holds
            // this commit deployed: its checks decide (rule AN EMPTY COMMIT).
            const tip = await laterTip(o.repo, sha);
            emptyVerdict = tip !== null ? { kind: "later", tip, owed: unseen, line } : { kind: "empty", code: 1, line };
          }
          runsClear = false;
          continue;
        }
        why = e.why;
        runsClear = false;
      }
    } else {
      why = r.why;
      runsClear = false;
      laterVerdict = undefined;
      // A held empty verdict stands only on a read that confirms it: after a
      // failed one the lookups run again, since the trunk tip may have moved.
      emptyVerdict = undefined;
    }
    if (why) process.stderr.write(`await-push-checks: ${why}\n`);
    if (!everRead && why && elapsed() >= o.firstSeenSec) {
      return { kind: "fail", line: `cannot read checks for ${sha}: ${why}`, supersedable: false };
    }
    if (Date.now() >= endsAt) {
      const own = why ? null : await workflowRuns(o.repo, sha);
      if (own !== null && !own.ok) why = own.why;
      if (why) return { kind: "fail", line: `cannot read checks for ${sha}: ${why}`, supersedable: false };
      const all = [...seen.values()];
      const left = [
        ...all.filter((c) => !passed(c)).map((c) => `${label(c, all)} ${c.done ? c.outcome : "still running"}`),
        ...all
          .filter((c) => passed(c) && !fresh.has(`${c.key}\t${c.id}`))
          .map((c) => `${label(c, all)} no longer reported`),
        ...missing.map((c) => `${c.name} never reported`),
        ...(own?.ok ? notFinished(unfinished(own.value)) : []),
      ];
      return {
        kind: "fail",
        line: left.length ? left.join("; ") : `checks of ${sha} still appearing at ${o.finishSec}s`,
        supersedable: false,
      };
    }
    await sleep(o.intervalSec);
  }
}

async function main(): Promise<void> {
  const o = parseArgs(process.argv.slice(2));
  const say = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  let sha = o.sha;
  let owed: Check[] = [];
  let latest = Number.POSITIVE_INFINITY;
  for (let tries = 0; ; tries++) {
    const w = await watch(o, sha, say, owed, latest);
    if (w.kind === "pass") exit(0);
    if (w.kind === "empty") {
      say(w.line);
      // A later commit was followed for the checks it had reported: one that
      // reports none now settles nothing, so it cannot say none were due.
      exit(sha === o.sha ? w.code : 1);
    }
    const later =
      w.kind === "later" ? w.tip : w.supersedable && tries < SETTLE_TRIES ? await laterTip(o.repo, sha) : null;
    if (later === null || tries >= SETTLE_TRIES) {
      say(w.line);
      exit(1);
    }
    say(`${short(sha)} superseded by ${short(later)}, whose checks decide (${w.line})`);
    sha = later;
    owed = w.kind === "later" ? w.owed : (w.owed ?? []);
    if (w.kind === "later" && w.endsAt !== undefined) latest = w.endsAt;
  }
}

await runToExit(main);

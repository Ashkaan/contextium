---
name: review
disable-model-invocation: true
description: The vendor review programs the loop skills call to review a diff, spec or file; also run directly outside those loops.
allowed-tools: "Bash(.agents/skills/review/*:*) Read"
metadata:
  peers: ".agents/skills/review/code-review.ts .agents/skills/review/spec-audit.ts .agents/skills/review/policy-review.ts .agents/skills/review/policy-chain.ts .agents/skills/review/policy.json .agents/skills/review/blast-radius.ts .agents/skills/review/blast-radius-symbols.ts .agents/skills/review/find-peers.ts .agents/skills/review/run-tests.ts"
---

# .agents/skills/review — the vendor review chain

A folder of scripts, not a workflow: the loop skills call these by path, and
this file exists so the folder is a skill in the shape `.agents/checks/check-skills.ts`
holds every folder here to.

| Script | Reviews | Called by |
|---|---|---|
| `code-review.ts <base> <head> [--slice <file>]` / `--since <tree>` / `--snapshot` | a git diff, with the blast-radius pack spliced in; with `--slice`, one piece of a too-large change: only the NUL-separated paths the file lists, over the set's one base and head (at most four pieces; `.agents/skills/implement-audit/SKILL.md` step-2); a framed result for the review receipt when asked | `/implement` Phase 4.7, `/implement-audit`, `validate.ts` |
| `spec-audit.ts <spec-or-folder> <brief> [--follow-up <file>]` | a SPEC or spec folder; a follow-up judges the last round's findings by id and the edits made for them (at most three per spec and audit owner, `CODE_REVIEW_LOOP_ID`) | `/spec-audit` |
| `policy-review.ts <task-kind> <artifact> <brief>` | one file, under any policy row | `/spec-audit`, `/author` |
| `policy-chain.ts` | imported by the three above; walks the row | — |
| `blast-radius.ts` + `blast-radius-symbols.ts` | who imports, what imports, who calls | `code-review.ts` |
| `find-peers.ts <files>` / `--verify-sweep <regex> -- <pathspec>` | the siblings a fix left behind | `run-automated-checks.ts`, `/implement` § 3.1.5 |

## Where things are found

- **Run the command in the calling thread.** The thread that needs a review —
  a build, an audit, a QA pass, a spec audit, an `/author` check — runs the
  review program from its own shell and reads the result itself. Never start a
  T3 child, sub-agent or thread whose only job is to run a review command and
  relay its output: a stand-by thread reloads a whole agent context to wait on
  one process, which is a large share of an agent's token use. The program, not
  the caller, picks the independent reviewer — the author-excluding chain under
  **Original authors** below — so running it here never makes the caller its
  own reviewer. A delegate that judges the work itself is not a stand-by and
  stays: the Claude fidelity judge a `judgment` exit 3 asks for, QA's sighted
  reviewer, `/author`'s repo-context review and the fresh-context reviewer an
  exit 3 below asks for. A delegate the caller picks for itself takes its vendor
  from the same policy table (**The policy** below), leaving out the vendors
  read under **Original authors**. Outside T3 the command runs the same way.
  Stub-only unit tests need no reviewer at all, and no second reviewer is
  launched alongside the command.
- **Wait for the same process.** A review can outlast a tool's wait, because
  every eligible reviewer, fallbacks included, gets its full configured
  timeout. On Claude, start the command with Bash's `run_in_background` and, in
  T3, call `t3_background_wait` with its task id; read its output when it
  exits. On Codex, run it at the shell's longest foreground timeout, and when
  the call yields a session id with the command still running, keep waiting on
  that same session until it exits. A wait that returns first is not a result:
  while the command runs, never start a second copy, signal it, edit the tree,
  change phase or settle the thread. Run it in this form, which keeps stdout
  and stderr apart, records the command's process id and that of a wrapper
  that lives until the status is published, and writes the command's own exit
  status, even under `set -euo pipefail` (`<run>` names this invocation):

  ```bash
  ( <the review command> >"${TMPDIR:-/tmp}/review-<run>.out" 2>"${TMPDIR:-/tmp}/review-<run>.err" &
    echo $! >"${TMPDIR:-/tmp}/review-<run>.cmd.pid"
    wait $! && s=0 || s=$?
    echo "$s" >"${TMPDIR:-/tmp}/review-<run>.rc.tmp" && mv "${TMPDIR:-/tmp}/review-<run>.rc.tmp" "${TMPDIR:-/tmp}/review-<run>.rc" ) &
  echo $! >"${TMPDIR:-/tmp}/review-<run>.pid"
  wait $!
  ```

  A command that already sends its stdout to a file of its own (QA's image
  fallback appends each batch's reply to its response file) keeps that
  redirect in place of the `.out` one. Act on the `.rc` file's status once it
  exists, with the output files. A launch failure or an interrupted run
  approves nothing and spends no round. If the tool's handle is lost, the
  files are the handle: while `ps -p` lists the process in either `.pid` or
  `.cmd.pid`, keep waiting, and never signal either. The wrapper exits only
  after the `.rc` file is in place, so both gone with no `.rc` means the run
  was interrupted, and so does an `.rc` of 128 or more, a signal rather than
  the program's answer. A signal can stop the driver while the reviewer it
  started runs on, so before any retry list every process still carrying
  this owner, children included, and keep waiting while it prints a line:

  ```bash
  ps axeww -o pid=,command= | grep -E " CODE_REVIEW_LOOP_ID=<owner>( |$)"
  ```

  Only once it prints nothing is a result it recorded looked for
  (`audit-dedupe.ts status --repo <repo>`, or a spec-audit follow-up's count
  in its stderr and the follow-up counter) before a retry from the last
  completed round with the same owner, scope and authors.
- **The audit owner is the calling thread.** In T3 Code both review roles are the
  calling thread's own T3 thread id, which T3 exports to Claude and Codex
  shells as `T3CODE_THREAD_ID`. Check it once per thread:
  `WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:?not set}" node --experimental-strip-types .agents/skills/close/scripts/thread.ts --worktree`
  must print the worktree T3 gave this thread (not a product worktree it made
  later); a refusal or another path stops the review until the id is found in
  T3. When the variable is empty or unset (a harness that does not export it),
  take the id from `node --experimental-strip-types .agents/skills/close/scripts/thread.ts --id --require-unique`
  and write it literally wherever the commands below say `$T3CODE_THREAD_ID`;
  an ambiguous worktree stops the review until the id is found in T3. Then
  prefix every review command — snapshot, review round, QA review, interaction
  and sight checks, spec-audit follow-up — with
  `CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}"`.
  `CODE_REVIEW_LOOP_ID` is the audit owner, which keys the receipt and the
  counters; `WORKBENCH_THREAD_ID` is the executing thread, which the close's
  resolver (`thread.ts --id`) answers from even in a worktree several threads
  share; without it a shared worktree resolves to no thread, so a review never
  reads or writes another thread's audit marker, and a native Claude session id
  is a fallback outside T3 only. The close finds the same thread itself:
  `thread.ts` answers with `T3CODE_THREAD_ID` when T3 records that thread on
  the worktree, so `verify.ts` and `land.ts` read the receipt under the id
  that wrote it; in a harness without the variable it finds the worktree's
  one top-level thread, the only one that closes. A thread that reviews for
  another thread's build, which closes later, takes the build's id as
  `CODE_REVIEW_LOOP_ID` and keeps its own as `WORKBENCH_THREAD_ID`; only the
  build closes, and a thread never audits under another id and then closes
  under its own. No `orchestrator_capabilities` call is needed to run a review
  command. Outside T3 both variables are empty,
  so the prefixes change nothing: the owner defaults to the close's own thread
  id (`.agents/skills/close/scripts/thread.ts`), which is what the close checks.
- **One audit, one budget:** every snapshot, review round and QA review keeps
  the same `CODE_REVIEW_LOOP_ID`, so one owner's budget stays stable across
  shell invocations without sharing another owner's counter. Missing owner
  input in T3 exits 2, including snapshots.
  A follow-up needs a snapshot issued for that owner AND repo. Never change the
  owner to evade a ceiling. The counters live in the owner's durable thread
  cache (`~/.cache/workbench/threads/<owner>/review-rounds[-qa|-merge]/`), in
  a build, a qa and a merge bucket (`CODE_REVIEW_BUCKET=qa`, which `validate.ts`
  sets for /qa's edits, and `CODE_REVIEW_BUCKET=merge` for an upstream merge's
  integration review, keyed per integration in `review-rounds-merge/`, which
  ends with closing rounds and `prove` like a build's); nothing resets them —
  not a repeated full review, which spends a round, not a new executing thread
  or shell, not a content, scope or base change. A proven landing of the thread's
  earlier change starts a fresh epoch of the build and qa counters for its
  next change, never an edit of the spent ones; a merge review reads this
  build's work against a clean-merge baseline (both in
  `.agents/skills/implement-audit/SKILL.md` § step-2-dispatch-reviewer). A
  counter that is unreadable, or missing after the audit registered one, reads as spent (exit 5). The executing thread's identity and the original
  writer's identity below serve different purposes; preserve all three.
  Completed-answer accounting, durable issued snapshots and the driver's
  verified upstream-integration allowance are defined in
  `.agents/skills/implement-audit/SKILL.md` § step-2-dispatch-reviewer. Use that driver;
  never select a merge bucket or alter its counter yourself. The same owner
  keys `spec-audit.ts`'s follow-up cap, per spec and owner, in
  `~/.cache/workbench/spec-audit-rounds/`: a spec-audit follow-up in T3
  without CODE_REVIEW_LOOP_ID exits 2, so every round counts against the one
  owner.

- **When the user names the vendor for a formal code review**, prefix that
  round's regular `validate.ts` invocation with `CODE_REVIEW_VENDOR=grok`
  (or the vendor they named). The program uses that vendor's eligible policy
  slots after excluding the authors. An unavailable or ineligible choice
  reports a failure. The same receipt, reuse, and round limits apply.
  A valid receipt for the current content is reused and reports who answered.

- **Review deadlines and retries:** give every eligible reviewer, including
  fallbacks, its full configured timeout, and wait on the same process as
  **Wait for the same process** above says. A tool's wait expiring while the
  command still runs is a reason to keep waiting on it.
  Exit 124 means the chain ended on a timeout without a verdict. The attempt
  spends no review round and approves nothing. Retry from the last completed
  review using the same owner, scope and author provenance. If the reviewed
  inputs are unchanged, carry forward any existing authorization for that
  round. Diagnose repeated timeouts from the per-slot output.

- **The review receipt:** with `CODE_REVIEW_RESULT_FILE` set (`validate.ts`
  sets it, with `CODE_REVIEW_COVERAGE_FILE` naming the declared items), the
  reviewer answers in one frame — a `BEGIN_REVIEW_V1` line, a strict JSON
  object `{findings, coverage}`, an `END_REVIEW_V1` line — and `code-review.ts`
  validates it, hands only the findings field to the triage parser, keeps
  stdout to triage lines, and writes the parsed result there. The receipt,
  its content binding and its readers are
  `.agents/skills/implement-audit/scripts/audit-dedupe.ts`; without the variable the
  reply is plain triage lines and no receipt can come of it.

- **Fresh-context review (exit 3):** a row whose declared `"fallback":
  "fresh-context"` found no eligible vendor — every one absent, failing, or an
  original author. Most installs have one model CLI, and no review at all is
  worse than a weaker one said plainly. `validate.ts` leaves the review pending
  (`NEED_FALLBACK_REVIEW=1`). A Claude answer from the chain follows the normal
  independent review path.
  For exit 3, have the implement-audit-reviewer agent review the same diff
  in a fresh context. Record the reply against the receipt with
  `validate.ts --fallback-review <file>`. Use the receipt's label
  `claude-fallback (fresh context, NOT independent)` when reporting the
  result.

- **Original authors, for adversarial review and the spec fidelity check (`judgment`):** set `POLICY_CHAIN_AUTHOR_VENDORS`
  to the comma-separated provider names `claude`, `codex`, `grok`, `gemini`, `qwen`, or
  `human`, as applicable. Verify them from the writing session or delegation
  trace; include every provider that wrote the artifact or its fixes. The
  thread running the review is not necessarily the author: a Claude thread
  auditing a spec a Codex thread wrote passes `codex`, plus every provider that
  wrote its fixes. Standalone callers read the originating thread
  or report first. Missing or unknown provenance exits 2 before any vendor call.
  The chain removes the authors and preserves the order of the remaining
  reviewers. If it removed a slot, the chain appends one stand-in, where one
  exists, that neither authored the artifact nor already appears in the chain.
  This can add Claude even when the policy row lists only other providers. On
  `adversarial-review` an eligible Claude slot runs read-only and counts as a
  normal independent review; a `judgment` chain that reaches Claude exits 3
  instead (`reached the claude slot`), for the caller to brief a Claude
  reviewer that did not write the artifact, never one on the writer's own model.
  This install's other exit 3 (`no independent vendor`) is the fresh-context
  fallback above, labelled NOT independent. In T3, set
  `POLICY_CHAIN_AUTHOR_THREAD_ID` to the ORIGINAL writing thread from its T3
  context and keep it on every round. It is mandatory in T3; the executing
  thread's id and cwd are never inferred as the writing thread, even when the
  calling thread wrote the artifact itself (then the two ids are equal). Recorded writing-thread providers are normalized from
  their driver/account names, and a thread run through Cursor or OpenCode from
  the model each run names (Grok behind Cursor is `grok`; a session with no
  model refuses); omitting one, including relabeling a model as human, exits 2. This conservatively excludes recorded participants; it does not attest
  which participant wrote each byte. Outside T3, the supplied author declaration
  remains the caller’s responsibility. `--snapshot` needs no authorship input;
  neither does any row other than these two.
- **The repo under review** is the caller's: `code-review.ts` reads
  `CODEX_REVIEW_REPO`, else `git rev-parse --show-toplevel` from the cwd, and
  exits 2 with one line when neither names a repo. It never falls back to the
  checkout this script sits in — that reviews the wrong tree.
- **The other half of a cross-repo change** is named by
  `CODEX_REVIEW_COMPANIONS` (worktree paths, comma-separated): the prompt lists
  each with its branch and tells the reviewer to read that repo there, not from
  the landed checkout, which does not carry the change yet. A path that is not a
  git checkout exits 2. Without it, a reviewer spends rounds on findings about
  code the companion worktree has already changed.
- **The policy** is `policy.json` beside these scripts: rows `adversarial-review`,
  `judgment`, `panel` and `repo-investigation`, each an ordered list of vendor
  CLIs (`codex`, `grok`; a `claude` slot means "dispatch your own agent").
  `tracks` names an exact model for the CLI's `-m`; empty runs the CLI's own
  default. `POLICY_JSON` overrides the path; `POLICY_CHAIN_RESOLVER` overrides
  the model resolver. Only `adversarial-review` and `judgment` leave the
  original authors out (above); the `panel` keeps every seat.
- **The parsers** `blast-radius-symbols.ts` uses — `web-tree-sitter`,
  `tree-sitter-bash` and `@typescript/typescript6`, or an installed
  `typescript` 5 — are declared in `package.json` here and found in the
  workbench's own `node_modules`, then npm's global root
  (`npm i -g typescript@5 web-tree-sitter tree-sitter-bash`), then Node's own
  global `node_modules`. Without them the packer warns and falls back to a
  regex walk.

## Tests and the eval

The suites and fixtures stay in the Contextium repo; an install carries the
scripts only.

```bash
node --experimental-strip-types .agents/skills/review/run-tests.ts                        # every *.test.ts here
node --experimental-strip-types .agents/skills/review/evals/caller-contract.eval.ts --pack-only   # free half
node --experimental-strip-types .agents/skills/review/evals/caller-contract.eval.ts       # one vendor call; rerun when code-review.ts's prompt moves
```

The close's skills pass runs the same suites whenever a file here changes.

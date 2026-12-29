---
name: implement-audit
description: Adversarial review of freshly built code for what was missed or breaks; run by /implement or after a big change.
allowed-tools: Bash Read Grep Glob
metadata:
  peers: ".agents/agents/implement-audit-reviewer.md .agents/skills/implement/SKILL.md .agents/skills/implement/scripts/validate.ts .agents/skills/review/SKILL.md .agents/skills/close/SKILL.md"
---

# implement-audit — the loop's code reviewer

Review code just built in this conversation. Be adversarial — assume things were missed and find them. Do not confirm the work is good; find what's wrong.

`implement-audit` is the **single code reviewer** everywhere: `/implement` fires it at phase-4.7, and it runs standalone before the close of any change to reviewed code that `/implement` did not build — a website fix, a script fix, a small fix asked for in chat — because the close refuses such a change without its receipt (`.agents/skills/close/SKILL.md` § 1). The retired bespoke code-review agent and the old per-surface dispatches all consolidated here.

## Critical — Scope

Before drafting any question, follow [Before asking during a build](../close/SKILL.md#before-asking-during-a-build).
This includes a limit, waiver or fix needing the user, in standalone and
called reviews. Reconsider only the decision. Keep the same review owner
and allowance and never repeat a completed round to see if it would pass.

**Only review work from this conversation.** Do NOT flag unrelated uncommitted changes, review full `git status`, comment on other sessions' work, or pad findings with non-issues. One exception, per that rule: a security or data-loss defect read in passing (exposed credential, injection, destructive-by-default path) is still reported — with the `out-of-scope` verdict, so it never holds the patch.

The skill has two halves. Step 1 runs automated checks in the main conversation. Step 2 runs adversarial reasoning on a policy-assigned vendor after excluding the original authors — a reviewer from the model family that wrote the code has a prior commitment to "this is fine because I wrote it" that fresh context alone does not remove — after reading `.agents/skills/review/SKILL.md` § Where things are found, which has this thread run the review program in its own shell. The two halves merge into a numbered list of findings.

**Reviews each piece of content once.** Every review leaves a receipt (`scripts/audit-dedupe.ts`): the content it read — the changed source plus every entry point, unchanged dependency, instruction and test record the report's coverage block declares — the answering reviewer, its findings and what it checked. A hand-typed `/implement-audit` after `/implement` phase-4.7, or a post-QA review over records alone, reuses a receipt that still matches and makes no review call. Content the receipt does not cover — a fix, a cosmetic edit batched with fixes, /qa's edits, a trunk merge, an unchanged caller or instruction that moved — is reviewed, within the allowance below, before the close lands it.

## Expected State

The producer’s quality checks (/implement's Phase 4 layers, `validate.ts --phase checks`) should have already run. If implement-audit consistently finds 3+ issues, flag this as a process failure — the layers aren't catching what they should, and its fix is bound by root `AGENTS.md` § Standards, **Fix the cause**.

## step-0-receipt

Read `.agents/skills/review/SKILL.md` § Where things are found before the first command. In T3 Code the audit owner and the executing thread are this thread: check `T3CODE_THREAD_ID` once as that section says, and prefix every command below with both ids. A helper thread auditing for another thread's build sets `CODE_REVIEW_LOOP_ID` to the build's id first, in the same shell call, and every command below keeps a value already set. Outside T3, both variables are empty, so leave the prefixes as they are: the owner is then the close's own thread id (`.agents/skills/close/scripts/thread.ts`), the id the close checks the receipt under.

```bash
CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" node --experimental-strip-types .agents/skills/implement-audit/scripts/audit-dedupe.ts status --repo "$REVIEW_REPO"
```

- Line 1 `done` → a receipt of this owner still covers this repo's content as it is now (its trailer or summary is line 2). Re-emit it for the caller and **exit the skill** — no review is owed.
- Line 1 `fresh` → no receipt covers the content as it is now; stderr says why (none yet, the last attempt did not complete, unresolved findings, or the paths that changed since). Proceed to `step-1-automated-checks`. A trailer written earlier is never a reason to skip: it is a record, not proof.

## step-1-automated-checks

The existing validation driver in step 2 runs the deterministic checks before each review. Capture its PASS/FAIL/WARN output as ground truth; do not run a separate duplicate review or duplicate check pass. A failed check stops before any vendor call.

The checks are `run-automated-checks.ts --session-base "$BASE_SHA"`, which the driver runs: each touched package's own lint and typecheck (`implement/scripts/layer-1.ts`), shellcheck on changed `.sh`, `.agents/checks/check-standards-refs.ts` on changed files, `.agents/skills/review/find-peers.ts --base $BASE_SHA`, and `.agents/checks/check-secrets.ts --since $BASE_SHA` — the same citation and secrets scans `land.ts` runs before it commits. Each prints a TAP-ish `PASS:` / `FAIL:` / `WARN:` line, then a final `SUMMARY:` line. A check whose program is absent (a product repo carries no `.agents/checks/`) is a `WARN`, never a `FAIL`.

## step-2-dispatch-reviewer

Before any review, supply verified original authors per `.agents/skills/review/SKILL.md` § Where things are found. Preserve the input through every round and the post-QA review, adding any provider that writes fixes. The thread running the command passes the original authors, never its own provider unless it wrote or fixed the change.

**Inside `/implement`, pass the report.** `--report` names the spec's `report.md`, whose coverage block (`.agents/skills/implement/SKILL.md` § phase-5) lists what the reviewer must check; the driver refuses before any review call when the block is missing, malformed, names a path that does not exist, or omits an `AGENTS.md` at or above a changed path (the root included). A follow-up round is shown the must-fix and should-fix findings still open, each under its id; one closes as **How a blocker closes** in step-4-fix-round says, and a path an earlier receipt left unreviewed stays unreviewed until a round's diff carries it or the change no longer holds it (for another repo's path: the declaration no longer names it and the file is gone). The reviewer then answers in one frame — its findings and a checked/unchecked line, with evidence, for each item in its prompt — and the receipt approves only when no must-fix or should-fix is open and every required item was checked. A follow-up reuses a previously checked recorded run when that claim, its scope and the evidence it names are unchanged. A changed coverage block requires its own check. Entry points, dependencies and claims without recorded evidence are checked against the current fix. The receipt identifies reused evidence by its earlier review date. A standalone audit with no report reviews the diff alone; its receipt covers the changed paths and nothing declared.

**Snapshot before every review, and review only the fixes after round 1.** Take the snapshot FIRST — it has to capture the tree the reviewer is about to read, not the tree after you fix what it says.

After a standalone change lands, the next review in the same thread starts with
the current change. If called with `--since`, the driver checks and reviews the
full current change from its trunk merge base. The previous findings retire
only when the close's push record and Git prove the earlier work landed. A
proven landing also starts a fresh review allowance for the thread's next
change: the same rounds, final review, closing rounds and `prove` as any loop,
counted afresh (a `NOTE: this thread's earlier change landed` line says so).
Proof is the close's landing row for this worktree with its commit on origin's
trunk (a landing under the user's waiver included), or the approved review's
HEAD on origin's trunk with no uncommitted edit in what it read, and every
declared companion's the same; a report on the trunk alone is not proof. Until
then the spent allowance stands.

```bash
# Round 1. REVIEW_REPO is this worktree or the product worktree under review.
CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" POLICY_CHAIN_AUTHOR_THREAD_ID="<writing thread id>" POLICY_CHAIN_AUTHOR_VENDORS="<all writer providers>" \
node --experimental-strip-types .agents/skills/implement/scripts/validate.ts --repo "$REVIEW_REPO" --phase review \
  --base "$BASE_SHA" --head HEAD --scope <scope> --report "$REPORT"
# Rounds 2+: use PRE_TREE printed by the previous invocation.
CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" POLICY_CHAIN_AUTHOR_THREAD_ID="<writing thread id>" POLICY_CHAIN_AUTHOR_VENDORS="<all writer providers>" \
node --experimental-strip-types .agents/skills/implement/scripts/validate.ts --repo "$REVIEW_REPO" --phase review \
  --base "$BASE_SHA" --since "$PREV_SNAP" --scope <scope> --report "$REPORT"
```

The driver snapshots before each review and prints PRE_TREE; keep it for the next round. A `NOTE: … still covers this content — no review call` line means the receipt was reused and nothing was spent; `RECEIPT: approved` or `RECEIPT: not approved` follows every completed review. Parse triage lines separately from its check output and NEED_FIX/NEED_E2E fields. NEED_FIX=1 means fix before continuing; NEED_E2E=1 requires the producer’s E2E walk again. This is the only review invocation per round. The exit table below describes the review result. The driver preserves convergence and spent-limit exits 4 and 5; neither is a fresh clean review.

**Interrupted and merge reviews recover through that same command.** Only a usable completed answer spends a round, including the final pass. A failed or interrupted attempt never approves anything; retry from the last completed review, which the driver selects automatically. Issued snapshots live in durable thread state; completed receipts recover older snapshots after a restart. Do not ask for another approval merely because an attempt was interrupted.

After a clean approval, a real upstream merge into the reviewed source (or a declared companion) starts a separate, bounded integration allowance under the same owner. The driver proves that the merge descends from the approved history and imports new upstream source, then reviews only this build's own work since the last completed review: its local fixes and how it resolved each conflict, diffed against a clean-merge baseline — the last reviewed tree with only the trunk's side of the merge applied (`mergeBaseline` in `scripts/audit-dedupe.ts`, handed over as `REVIEW_BASELINE_FILE` beside `REVIEW_PATHS_FILE`, which scopes the checks and the layers too, and rebuilt by `code-review.ts` before it is used). The same baseline applies to a build-bucket follow-up whose delta holds a trunk merge. Another row's hunks in a file both edit are its reviewed work and never reach the reviewer. A file git cannot merge as text, a receipt without a reviewed HEAD, or a baseline that cannot be built falls back to the wider scope with a `NOTE:` line, never a narrower one. Legacy receipts without an approved HEAD require matching source at the merge's first parent instead. Fixes, retries and further merges keep that integration allowance until it approves; local edits alone, a local branch merge, a new executor, or an unapproved implementation cannot renew it. The allowance follows the same [stop rules](#when-to-stop) as a build. A covered file only the trunk changed is other sessions' reviewed work: its diff is not shown, and its declared item is re-checked against the merged code instead, required, and asked again every round until one checks it. A file no declared item names (every file of a standalone review, which declares none) has nothing to re-check, so it is covered as it stands; a later local edit to it is reviewed by the round whose diff carries it. A must-fix or should-fix at a line the trunk's import wrote prints as `NOTED: … — written by <commit> "<subject>" on the trunk` and holds nothing, unless it says `caused by <a file this build changed>`; an open finding carried from an earlier round is released the same way when its line, mapped to now, is such a line. The build hands each one to the row that owns it (`.agents/skills/implement/SKILL.md` § findings-stay-in-row). Use the normal command and follow its selected bucket and delta; never edit counters or choose an integration key. Changed dependencies are reviewed even when the product diff is empty.

Rounds 2+ are scoped this way: a follow-up round that re-reads the cumulative diff spends a full vendor call re-deciding settled code, and its own earlier fixes become the next round's findings. The snapshot is a git tree object written through a temp index — it does not touch HEAD, the index, the stash, or any file, which matters because this skill runs against uncommitted work by design. Untracked files ARE captured, so a file created by a fix does not read as new surface forever.

**The reviewer sees more than the diff, and none of it is your job to assemble.** `code-review.ts` splices a BLAST-RADIUS PACK into its own prompt, between the file list and the DIFF: who imports each changed file, what that file imports, and who calls each symbol the diff actually changed, with a real parser finding the enclosing symbol (`.agents/skills/review/blast-radius.ts`). That is the whole-repo context a hosted code-review bot sells, computed per review from this worktree rather than read out of an index that goes stale while the session edits — so there is no GitHub app to install and nothing to buy. Do NOT paste a caller list into the prompt yourself and do not pass the packer a file list: the script derives it from the same union of changed and working files the reviewer is about to read, which is what keeps the pack from citing a file the diff never showed. It fails open — a missing or broken packer costs the review its context and nothing else, because an unknown caller is not by itself a defect.

**The post-QA review is the same path on another bucket.** Initial UI QA runs before the first code review (implement phase-4.6). If a later QA pass edits source during phase-4.8, `.agents/skills/implement/scripts/validate.ts --phase qa-revalidate` reviews what it moved through the same receipt: records alone reuse it, anything else is reviewed with `--since`, spending the qa bucket rather than the build one.

The model family that writes the code is not an independent reviewer of it in the sense the assignment asks for, so the caller names every original author (`POLICY_CHAIN_AUTHOR_VENDORS`, above) and the chain leaves them out. WHICH eligible vendor answers is the `adversarial-review` row's business (`.agents/skills/review/policy.json`, walked by `policy-chain.ts`), not this skill's. The script walks eligible slots in that row, with fallback inside the same call. It reads the diff and repo through its sandbox, so it needs no curated file list.

**One invocation, not two.** Do not re-run a failed review through `policy-review.ts` by hand: the chain walk is in-script, so exit 1 means the chain is ALREADY exhausted, and re-running it cannot help.

`BASE_SHA` is the start of this session's commits (typically `HEAD~N` for N commits this session); `HEAD_SHA` is `HEAD`. Uncommitted work is included and flagged to the reviewer, because this skill runs pre-commit by design.

**For another repo**, set REVIEW_REPO to that thread-owned product worktree and BASE_SHA to its merge-base. Use the same validate.ts --repo invocation above for every round; it runs checks, snapshot and review against that repo. When a change spans repos, name each companion worktree through CODEX_REVIEW_COMPANIONS per .agents/skills/review/SKILL.md, and pass as REPORT the declaration written for the repo under review (.agents/skills/implement/SKILL.md § "A row whose code is in another repo"). Do not run a separate checks/reviewer pair.

Interpret the exit code — this is a **gate**, not a best-effort step:

| Driver exit | Meaning | Action |
|---|---|---|
| 0 | Checks passed; no must-fix or should-fix; the receipt approves (or was reused). | Follow the cosmetic-suggestion rule in step 4. |
| 1 | Findings, failed checks, or unavailable review. | Read triage/check output and stderr. Fix ready findings or checks, then re-enter the scoped round. If diagnostics say no reviewer answered, report unavailable without approval; restore the reviewer before retrying. The unanswered attempt spent no round. |
| 2 | Invalid range or review-role inputs. | Correct the named input; no review round was spent. |
| 3 | No eligible independent reviewer answered and the policy calls for a fresh-context review. The driver prints `NEED_FALLBACK_REVIEW=1`. | Run `.agents/agents/implement-audit-reviewer.md` in a fresh context on the same diff with the named coverage items. Save its whole reply and record it with `validate.ts --fallback-review <file>`. Work its findings through steps 3-4 and record `implement-audit: round-<N>; claude-fallback (fresh context, NOT independent); <findings>; <verdict>`. |
| 4 | Converged with checks passing, and the receipt approves. | Stop the loop; no new review is claimed. A converged round whose receipt does not approve (open findings, an unchecked item) is exit 1 with NEED_FIX=1: nothing changed, so nothing was resolved. |
| 5 | A limit stands: the round ceiling before the final review, the final review already run, all three closing rounds run, a counter that is unreadable or missing after registration, or a review no review follows (the last closing round, a round past the ceiling on the user's approval) whose content the close's checks have not passed. stderr names the next step, the same one `prove` names in that state. | BLOCK; no approval. Take the step it names: the final review, a closing round through the same driver, `prove` (below), or restoring the counter. Never reset the counter or start another owner. A genuine upstream merge after approval, and a proven landing of this thread's earlier change, are selected automatically as described above; retry the normal driver before asking. Tell the user what still fails, with its input and wrong result, only for a bug no test can prove. |
| 124 | The review timed out before returning a verdict. | Follow the [shared review retry instructions](../review/SKILL.md#where-things-are-found). The nonzero exit holds landing even with `NEED_FIX=0`. |

**If the chain returns no verdict, the review is incomplete.** Use the [shared author exclusion rule](../review/SKILL.md#where-things-are-found) to determine eligibility. On exit 3, use the fresh-context procedure in the table. Only the user can authorize a reviewer override for this change. Pass their words, name and date in `CODE_REVIEW_REVIEWER_OVERRIDE_BY` to run Claude under that override (`.agents/skills/review/code-review.ts` § THE REVIEWER OVERRIDE).

**Record the answering vendor in the trailer.** The chain prints author exclusions and attempts, then `answered: <vendor>/<model>` on success. Every eligible slot of the policy row, a read-only Claude one included, counts as a normal independent reviewer.

The loop's stopping rule is the review round cap and lives in step-4. Rounds 2+ are self-bounding — they only carry the fixes.

**A change too large for one review call is reviewed in pieces** (the driver refuses a diff over the byte budget, and spends nothing doing so). Group the changed files into at most four pieces — related files together, each piece's diff under the budget — write each piece's paths NUL-separated to a file, and run round 1 once per piece with `--slice <file>` added, every piece over the SAME `--base` and `--head`:

```bash
printf '%s\0' .agents/skills/a/x.ts .agents/skills/a/x.test.ts >"$PIECE1"
CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" POLICY_CHAIN_AUTHOR_THREAD_ID="<writing thread id>" POLICY_CHAIN_AUTHOR_VENDORS="<all writer providers>" \
node --experimental-strip-types .agents/skills/implement/scripts/validate.ts --repo "$REVIEW_REPO" --phase review \
  --base "$BASE_SHA" --head HEAD --slice "$PIECE1" --scope <scope> --report "$REPORT"
```

A piece receives outstanding checks tied to its files and shared checks without a changed file of their own. The last piece also receives any outstanding checks from earlier pieces.

The pieces of the first review count as that one review, up to four (a piece that spent a round of its own left a four-piece set no repairs). A fifth piece is refused with exit 5, unless the change is too large for four and the user approves reading the rest: ask them, with a choice worded as a plain approval, such as "Finish the review", then pass their quoted words, name and date in `CODE_REVIEW_PAST_CEILING_BY` on each further piece (it takes only words on `code-review.ts`'s approval list). A piece whose set still has unread files prints `SLICE_PENDING=<n>` and one `unread: <path>` line each, exits 1 with `NEED_FIX=0`, and is not a fix request: run the next piece over those files. When the pieces together have read every changed file at its current content, the driver combines them into one receipt, which approves (or names its findings) exactly as one full review would. Never cut pieces by commit (`<commit>..<commit>`): a piece that ends before HEAD reads an earlier version of every file a later commit touched again, and is refused. A file you edit between pieces is unread again until a later piece reads it, and a piece that lists a file an earlier piece already read, an unchanged file or a record is refused before any call.

`.agents/agents/implement-audit-reviewer.md` is retained as a **documented manual fallback only** — it is no longer dispatched by this step.

## step-3-merge-present

Combine Step 1's automated-check failures (which are fix-now by default — syntactic violations that block ship) with the agent's adversarial findings. Re-order into a single numbered list, most-to-least severe. Preserve each finding's triage verdict.

Emit the user-facing list using the Output Format below.

The reviewer emits **triage lines only** — `[must-fix]` / `[should-fix]` / `[nit]`, one per line, or empty stdout on a clean review. It does NOT emit a structured YAML telemetry block; the retired Claude-subagent reviewer did, and callers must not wait for or try to parse one. Compose the telemetry block in this step from the triage lines instead, mapping `[must-fix]` → `fix-now`, `[should-fix]` → `deferred-batch-1`, and `[nit]` → `deferred-batch-2`, so the aggregator's input shape is unchanged.

`[nit]` maps to its own batch for the cosmetic suggestions in step 4.

## step-4-fix-round

Fix EVERY finding whose fix is **ready in this session** — `fix-now` AND `deferred-batch-N`. The triage label orders work within the round; it does NOT schedule across rounds. A `deferred-batch-1` finding with a known fix path ships in the same round as `fix-now`, just lower priority. Defer nothing yourself (root `AGENTS.md` § Standards, **No deferral**):

- A technical choice (architecture, vendor, library, location) is yours: make it, name the rule applied, and fix.
- A fix that needs what only the user can answer — their preference, money, an outbound message, infrastructure they have not allowed — is asked now, as a numbered list, per `.agents/skills/close/references/auto-close-gate.md` precondition (iii); the run halts there and never closes around it.
- A fix blocked on someone else (a vendor response, a third-party fix) holds the row being built, never a new row: `.agents/skills/implement/SKILL.md` § findings-stay-in-row says how. Never invent a date.
- An `out-of-scope` verdict is surfaced to the user, not acted on.

`speculative` findings are documented for counter-pressure, not fixed.

**Batch cosmetic suggestions into a review already needed.** Apply a worthwhile `[nit]` with the next batch of must-fix or should-fix edits. If the receipt approves and only cosmetic suggestions remain, stop and leave them as-is. A suggestion that prevents a concrete failure is a defect; treat it as must-fix or should-fix.

**Check every blocker before fixing it.** Reproduce it with a test. When it reproduces, fix it, the test seen failing first. When it does not — the input is outside the spec's supported inputs and gets the spec's fallback, or the code already handles it — write one line of evidence, `<id>: <what you ran or read>`, to a file and pass it with `--rebuttal <file>` on the next round. That round judges your evidence even when no source changed. A passing test alone proves little: name the input you ran and what it returned. Never leave a finding you think is wrong unanswered, and never edit the code just to make a round run.

**How a blocker closes.** A `--since` round is shown every open must-fix and should-fix under its id (`findingId` in `scripts/audit-dedupe.ts`) and must give each exactly one verdict — `fixed`, `disproved` or `open`, with evidence — or its answer is unusable. `fixed` and `disproved` close it, and `open` keeps it, printed as `OPEN: <id> — the reviewer: <its reason>` so you can test the input it names. A shown finding with no verdict stays open, and so does one a round was not shown. A full review replaces the open set with its own findings, and keeps the open ones in another worktree of the build, whose files it does not read (step-4 § What holds the build). A round that closed a blocker by leaving it out judged nothing: an omission is not a judgment.

**A blocker judged open after two repairs in a row means change the approach.** The driver prints `STILL OPEN: <id> …`. Stop patching that piece. Change what it starts from, so the whole kind of failure goes, and say why in the report. A parser patched round after round for each new phrasing of an email is fixed by handing the pipeline the plain value it needs, not by a ninth pattern.

Then re-enter step 2 with `--since` for the fixes alone; the driver re-runs the deterministic checks.

**A piece set is read whole before any fix round.** While the last piece printed `SLICE_PENDING` > 0, run the next piece (step-2), even when a piece reported a finding: fixing first moves the files an earlier piece read and costs another piece to re-read them. Once the set is complete, fix what the combined receipt holds open and review the fixes with `--since` the PRE_TREE of the last piece.

### When to stop

**Ordinary review: one initial review and one focused recheck.** Batch the
first review's confirmed defects and review the fixes together. After that,
start a fix round only for identified, confirmed defects. Record the defects
and the failing and passing evidence in the implementation report or, for a
standalone audit, in its findings. Send only the fixes and affected callers.
This is a default of two reviews; confirmed new or remaining defects can
require further focused reviews within the existing spending allowance. Review
new source edits from QA or integration through the same driver.

**What holds the build.** Every must-fix or should-fix is a bug in this build, whatever round finds it. It holds the build until a round judges it fixed or disproved. Each one names the behavior it breaks and a witness: an input and the wrong result. An input outside the spec's supported inputs that gets the spec's fallback is not a bug.

A cited path is matched by its ending against every file this build changed, in this repo and in each other worktree of the build's ledger, and is printed in full: `lib/enquiry.ts` holds as `apps/intake/src/lib/enquiry.ts`. One that fits several changed files names each of them, and a fix in any of them can close it.

**A finding printed `<worktree>::<path>` is in another worktree of this build.** It holds this review. Fix it in that worktree, then close it here, on the review that found it: run the same review command with `--rebuttal <file>` holding its id and the evidence of the fix, or `prove` it as below. Nothing has to change in this repo for that round. That worktree's own review still covers the fix.

What does not hold the build:
- **Ideas:** an improvement nobody asked for is an `[idea]`. The driver prints each as `IDEA:`. An idea that may touch sending, money or deleting is held as a should-fix instead, so disprove it if it does not.
- **Notes:** a finding in a file outside this build's change counts only when it says `caused by <changed file:line>`. A break this change causes in an untouched caller is this build's bug. Anything else is printed as `NOTED:`: no changed file of any of the build's repos matched, so it is another session's code.
- **Disproved blockers:** printed as `DISPROVED:`.

The build lists every `IDEA:`, `NOTED:` and `DISPROVED:` line in its report's `## Not built`. Apply [the follow-up rule](../implement/SKILL.md#not-built-and-the-improvements-row) before adding any ideas to planned work. A `NOTED:` finding is filed or fixed as § findings-stay-in-row says.

A fix round that blocked only on `NOT FIXED:` or a cited `BROKE:` and filed the rest for later stayed open to invented inputs — a round with three NOT FIXED, each a different made-up layout, and four BROKE all citing one broad spec line — while new real bugs were set aside.

A fix round's diff carries only this build's own change: a file that moved only because a trunk merge brought in other sessions' work is left out and counted on stderr. After the first review a changed record is left out of a fix round's diff unless an open finding points at it, so a one-off helper saved as evidence is not re-attacked. A test log or other record the coverage block names is bound by its presence, not its bytes (`boundByPresence`).

A landing refusal is fixed in this build's own work, never by editing `.agents/skills/close`, `.agents/skills/review` or this skill. A build that edits the landing tool spends its rounds reviewing those edits instead of its own work. A defect in those tools goes to the user.

Stop on **whichever of these comes first**:

1. **Converged** — `--since` exits 4: nothing changed since the last snapshot, so there is nothing left to review.
2. **Clean** — the receipt approves and only cosmetic suggestions, if any, remain.
3. **Closed** — after the final review, proof or the closing rounds below approve the receipt.
4. **Round 3** — the ceiling: one first review and three repairs, each repair reviewed — rounds 2 and 3, then the final review of the third repair: three repairs catch as much as more rounds did. The third repair, including any cosmetic edits batched with it, gets ONE final review, once per loop: run the same `validate.ts --phase review --since <tree>` command as every round, and the driver runs the final review itself when the reviewer reports the ceiling. Never add `--final` to `validate.ts`; it refuses the option (exit 2), and a run that adds it loses a review. Its findings close through proof or the closing rounds below. Without them, the last round's fixes, and the final review's own, would ship unreviewed. A repeated full review is a round, not a new loop: it never renews the allowance.

Test 4 is **also enforced by the script** (`MAX_ROUNDS` in `.agents/skills/implement-audit/scripts/audit-dedupe.ts`, applied by `.agents/skills/review/code-review.ts`), which refuses round 4 with exit 5 — a ceiling stated only in prose is one a long loop runs straight past.

**Do not use the finding COUNT as a stopping signal.** Measured across a few hundred audits, rounds return ~1.2 must-fix findings whether they are round 3 or round 13. "It's still finding things" means the reviewer was asked again, nothing more. What moves is where the findings land: about a fifth re-open earlier ground at round 2, two fifths at round 3, three fifths by round 5, and it never improves after that. A loop run deep into that region ends up flagging its own previous round's fix as the next defect.

**After the final review: closing rounds.** Fix every bug the final review found, each with a test seen failing first, and run the same `validate.ts --phase review --since <tree>` command. With a receipt, that round is a closing round, up to three (`CLOSING_ROUNDS` in `scripts/audit-dedupe.ts`), and nobody is asked. This holds for every review loop, a merge's included:

- **What it judges:** each bug already found gets a verdict, as in any round. `open` means the bug's own example input still gives the wrong result. A different input that fails is a new bug, never a reason to keep this one open.
- **What holds the build:** an open bug, or a `REGRESSION:` the repairs caused, in a file that round changed (one a repair changed in another worktree of the build included) or in an untouched caller whose `caused by` names one.
- **Any other new bug** the reviewer mentions though not asked to look is printed as `LATE: <id> <finding>`. It does not hold the receipt. Fix it with a test seen failing first, together with the open bugs, so the next closing round reviews that fix for breakage. List it in the report's `## Validation Results` with its test. The last closing round leaves no review for a fix, so a LATE bug it reports goes in the report's `## Not built` as a `LATE` line and is filed per `.agents/skills/implement/SKILL.md` § findings-stay-in-row; the work lands.
- **When it lands:** once the open bugs close, the receipt approves and the close lands the work through the normal gates. Only bugs no review has seen can ship, as after any approved review.
- **Before the last one:** the close runs every suite of every folder the change touched and fails a test that leaves files in its temp folder; the build's own checks do neither. So before the third closing round, run `node --experimental-strip-types .agents/skills/close/scripts/verify.ts --before-review` from this worktree and fix what it fails, each fix with a test seen failing first, so that round reviews those fixes too. The driver holds the last closing round (exit 5, nothing spent) until that run passed on the content as it is, HEAD and any merge of main included, and holds a round the user approves past the ceiling the same way. A thread reviewing for another thread's build runs it with `WORKBENCH_THREAD_ID` set to the build's id, as the held round's message shows: the build's checks are the ones its close reads. The close's own verify then reruns only the folders a later edit reaches. A build that spends its last round first needs the user's approval for a one-line test fix.

Reviewers return about one new must-fix a round however deep the loop runs, so a rule that held the build on every new one never ended: builds waited on the user for "one more review" while successive rounds kept finding a fresh handful. Changing what counts as a bug never changed when the loop stops; these rules decide that.

**Prove the last fix.** After final review, try proof for one open finding with
a contained, reversible fix in one file, plus its regression tests. Run the usual
checks for the affected code and callers on the fixed tree before proof. For
`/implement`, use `validate.ts --phase checks` and repeat the affected
end-to-end checks. If proof is refused, continue the closing rounds. After all
three closing rounds, the same command can prove all remaining fixes; with no
review after it, that proof is refused until `verify.ts --before-review` has
passed on the fixed content, as the last closing round is.

```bash
CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" node --experimental-strip-types .agents/skills/implement-audit/scripts/audit-dedupe.ts prove \
  --repo "$REVIEW_REPO" --test "<finding id>=<command that runs its test>" [--test …]
```

- **What it checks:** each regression test must pass on the fixed code and fail with the code put back as the last review read it, the moved tests and records no finding names kept. Each fix must change the file its finding names. Nothing else may stand open: a gap, an unchecked item, a changed declaration or a declared companion's change that no open finding names is more than a last fix. With several findings, each test must also fail with only the files its own finding names put back, so one real fix cannot carry another that does nothing; two findings in one file each need a command that runs their own test. A test the shell cannot start (exit 126 or 127) or finish, or one a signal ended (129 to 192), proves nothing, and a file that changed while the proof ran is left as it is, with the fix kept in the backup ref the refusal names.
- **A fix in a test or a record:** the fix may be in the test file or record (a spec's saved checker or evidence) a finding names, by its spot or a `caused by` path; that file joins the fix set and is put back for the red run. So the regression test must live outside every file of the fix set: one written inside it is put back with it, cannot fail, and is refused with that reason. A command may still read or run a fixed file as its input.
- **Which loop:** a build loop and a merge loop alike. A file the trunk changed after the last review (between that review's merge-base and the branch's current one) is another session's work, printed `MERGED:` and never put back. Any other file that moved is the fix, a file the merge brought in or one restored to the trunk's bytes included; one the trunk also changed is put back as the reviewed code with the trunk's change applied, its mode included, and a collision between the two is refused, naming the file. An approved proof records the heads of now, and any trunk merge still staged, so a merge it called `MERGED:` is approved with it.
- **A declared companion repo:** a fix to a declared companion file (`<repo>::<path>`) is proved there the same way, and printed `UNREVIEWED: <repo>::<path>`. A named companion record is found by comparing its bytes in the reviewed and current companion trees, since records are covered by presence alone; a companion test file is proved only when the report declares it, so the receipt binds its bytes.
- **Another worktree of the build:** a fix for a finding printed `<worktree>::<path>` is proved there too, against that worktree as the review that reported the finding read it. Its own receipt is not touched and still owes a review of the fix. When `finish` said that worktree could not be snapshotted, use a round with `--rebuttal` instead.
- **If it is interrupted:** the fixed code is saved under `refs/workbench/prove-backup` in each repo it touches, naming its worktree and the paths it swaps, before either regression test run. The next `prove` compares each of those paths' raw bytes on disk with what checking out the reviewed code would write, never through a symlinked folder, and restores the ones still holding the reviewed code, in every repo it can, before it refuses anything. A swapped file changed since the interruption is left as it is and that repo's backup is kept, since it then holds the repair's only copy; a backup that names no worktree is never restored, since it may be another worktree's. In both cases `prove` refuses with the commands to inspect the backup and delete that exact backup once the repair is back.
- **What it records:** on `APPROVED=1`, the receipt approves the current content. It records the tests and prints each `UNREVIEWED: <path>`; list those paths and their tests in the report's `## Validation Results`. The close then lands it through the normal gates. Any edit after the proof is unreviewed again, except to a record: a proved record stays covered by its presence, like every record, so a later edit to it does not reopen review.
- **On a refusal:** read the reason. Once the closing rounds are spent, a bug with no test that fails without the fix is still open: keep the original row open, record its input and wrong result, and report it in the trailer and summary.

Only the explicit waiver in [the close skill](../close/SKILL.md#1--verify) allows landing without approval. If the user separately directs further repairs and another full review beyond the limit, quote their authorization with their name and date in `CODE_REVIEW_PAST_CEILING_BY`, in the same plain words.

**Still emit the round number** in the `implement-audit:` trailer at step-5-emit-trailer — it is the record of how long the loop ran. No `recursion-cap-override:` line is needed; the ceiling is enforced here, not at commit time.

Class-fix discipline: ready fixes ship atomically. The "fix everything ready in the same round" rule above generalizes class-fix-is-atomic to non-class findings — same intent, broader scope.

**Anti-pattern this step closes:** an orchestrator receives 1 fix-now + 4 deferred-batch-1 findings, all with concrete suggested fixes ready to land, fixes only the fix-now item, and asks the user's permission to address the rest. The triage label was over-interpreted as "schedule for later" when its actual semantic is "lower priority within this round."

## step-5-emit-trailer

When the loop stops, compose the trailer. APPROVE requires a receipt that covers the content as it is now — the last driver run printed `RECEIPT: approved` or reused the receipt, or `prove` printed `APPROVED=1`, and nothing has been edited since. An unfixed blocker, an unchecked declared item, a source edit after the last review, or a driver exit 5 is BLOCK: print that verdict, write nothing, and keep auto-close blocked. Do not turn a review-limit note into approval. On APPROVE, attach the trailer to the receipt; `mark` refuses (exit 1, the reasons on stderr) when no receipt covers this content, because a trailer is a record and never the proof:

```bash
CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" node --experimental-strip-types .agents/skills/implement-audit/scripts/audit-dedupe.ts mark \
  "implement-audit: round-<N>; <M findings: K fix-now + L deferred fixed, R remaining>; APPROVE" --repo "$REVIEW_REPO"
```

Then print the trailer line. Examples:

- `implement-audit: round-1; zero findings; APPROVE`
- `implement-audit: round-2; 5 findings (4 fix-now + 1 deferred fixed), 0 remaining; APPROVE`
- `implement-audit: round-1; claude-fallback (fresh context, NOT independent); 2 findings (2 fix-now fixed), 0 remaining; APPROVE` — the exit-3 path: completed, weaker, never independent

The leading `round-<N>` is a machine field, not prose. Keep it first and keep the hyphen form.

**When the closing rounds end with work still open and no proof holds**, identify each unresolved finding or verification gap and print a BLOCK trailer. Do not reset the counter or ask another reviewer in the same loop.

One line, written into `report.md` § Validation Results, or printed for a standalone run. The round number is a record of how long the loop ran, not a gated field. The ceiling is enforced in step-4, where the loop actually runs; a commit-time round gate can only ask for an override after the calls have already been spent.

**Where the line goes** — a record in the artifact folder, never a gate on a commit (a trailer is a record, not a gate):

- Inside `/implement`: phase-5 writes this line into the report's validation section — `specs/NNN-name/report.md`. `/close` does not read it out of the report, and nothing checks a commit for it.
- Standalone `/implement-audit` (no report): print the line; `/close` § 3 quotes it under the journal entry's `**Changes:**`, which is where it survives the session.

## step-6-auto-close

Follow close/references/auto-close-gate.md § Caller ownership. When this audit
is a step in another producer, return the verdict and evidence to that caller;
it owns the close. A report file alone does not establish that relationship.
For a standalone run with verdict `APPROVE`:

```bash
node --experimental-strip-types .agents/skills/close/scripts/land.ts --gate    # proceed on `not-fired`
```

then run `/close` per the gate; the journal entry carries the step-5 line.

**HALT rather than close on BLOCK or an unavailable review.** A driver exit 1
with fixable findings/check failures goes through the fix loop first; exit 5 is
a spent review limit and remains blocked. Closing there would land an unreviewed diff under a commit that claims a
review, which is worse than not closing at all.

**If the line does go on a commit, put it in the SAME paragraph as any other trailer.**
Git reads trailers only from the final paragraph of a message, so an `implement-audit:`
line separated from another trailer by a blank line is invisible to
`git log --format='%(trailers:key=implement-audit,valueonly)'`.

## Output Format

```markdown
## implement-audit Findings

<numbered list, most-to-least severe. Each line:>

N. **<title>**: `<file>:<line>` — <nature> — verdict: **<fix-now | deferred-batch-1 | speculative | out-of-scope>** — failure: <the failure it causes> (or "none") — <suggested fix>

## Structured Telemetry

```yaml
findings:
  - id: 1
    verdict: ...
    rule: ...
    message: ...
```

## Summary

- Total findings: N
- Breakdown: M fix-now, P deferred, Q speculative, R out-of-scope
- Ship assessment: **BLOCK** | **APPROVE**
```

If nothing found: say so explicitly ("Zero findings within reviewed scope"). Do not pad.

## Examples

### Example 1 — /implement phase-4.7 (substantial change)

`/implement` invokes this skill after mechanism-match and any initial UI QA. The validation driver stops on a deterministic check failure before any vendor call. After that is fixed, it prints PRE_TREE and the reviewer’s triage lines. Apply step 4 and use `--since` with that PRE_TREE when a fix round is needed. Once the receipt approves, record the trailer for the report.

### Example 2 — a hand-typed /implement-audit after /implement (the receipt is reused)

`/implement` phase-4.7 dispatched `/implement-audit`; later in the same thread the user types `/implement-audit` again. If nothing the receipt covers has changed, Step 0 sees `done` and re-emits the trailer without a review call. If a file moved since — say the journal entry and one more source fix — Step 0 says `fresh`, names the source fix, and the driver reviews that content within the allowance left; the journal entry alone would not have counted.

### Example 3 — zero findings (the explicit empty case)

Round 1 Step 1 returns all PASS; Step 2's agent returns no findings. Step 3 emits the explicit `Zero findings within reviewed scope` message — NOT padded with speculative items. Step 5 marks `implement-audit: round-1; zero findings; APPROVE`. Ship assessment: APPROVE. No round 2.

## Troubleshooting

| Error | Cause | Solution |
|---|---|---|
| `code-review.ts` exits 1 — "the chain is exhausted" | EVERY declared slot failed: container down, auth expired, CLI not installed, or usage quota exhausted. The stderr above names each one and why. | The audit FAILED. Do NOT re-run through `policy-review.ts` — that walks the same chain, which has already been walked. Falling back to a CLAUDE reviewer stays forbidden. Restore a vendor (install or re-authenticate its CLI) and re-run. |
| `code-review.ts` exits 1 — "no parseable findings and no NO_FINDINGS sentinel" | A vendor answered but said nothing usable; indistinguishable from a crash, so it is NOT chain fallthrough | Treat as NOT reviewed. Re-run; if it repeats, inspect the stderr tail the script prints. Never read empty stdout as a clean pass. |
| `validate.ts` or `code-review.ts` exits 124 | The [review chain](../review/code-review.ts) ended on a timeout | Follow the timeout action in step 2. |
| `code-review.ts` exits 2 | Invalid range or original-author provenance | Correct the specific input named on stderr. |
| Diff exceeds the byte budget (exit 1) | The change is larger than the prompt budget | Review it as up to four pieces by file over one base and head (`--slice <file>`, step-2). The script refuses rather than reviewing a truncated slice, because a partial review reported as clean is the failure mode this gate exists to prevent; the refusal spends no round. |
| `SLICE_PENDING=<n>` with `NEED_FIX=0` | A piece finished and other changed files are still unread by any piece | Run the next piece over the `unread:` files, same `--base` and `--head`. Not a finding, and no fix round yet. |
| `STILL OPEN: <id>` | A blocker survived two repairs in a row | Change the approach for that piece, not the patch (step-4); say why in the report |
| A blocker you believe is not a bug | The reviewer invented an input, or missed the fallback | Pass `<id>: <evidence>` with `--rebuttal <file>` on the next round (step-4, **Check every blocker**) |
| A round returns findings about code the session never touched | Round 2+ was run as a full review instead of `--since` | Re-scope: rounds 2+ take `--since <the snapshot from before the previous round>`. A full re-review hands the reviewer settled code and it will find something in it |
| `--since` exits 4 immediately on round 2 | No source changed since the snapshot, and no `--rebuttal` was passed | Stop only when the receipt approves. An open blocker closes only by a round's verdict: fix it, or pass your evidence with `--rebuttal`. Check that fixes reached the reviewed worktree. |
| `WARN: shellcheck missing` / `WARN: check-secrets.ts missing` / `WARN: lint missing` | Tool not installed on this machine, or a repo that carries no `.agents/checks/` | Continue — env diff, not a finding. Install the tool locally if you want full coverage; the script does not block on it |
| `unparseable session-base: <SHA>` | `BASE_SHA` env var was empty, malformed, or referred to a commit not in this clone | Re-derive `BASE_SHA = HEAD~N` from `git log --oneline -n N` showing this session's commits; pass via `--session-base` |
| Round 1 produces only `speculative` findings | The agent is padding | The linter flags speculative-only as probable padding; re-emit as `Zero findings within reviewed scope` |
| Second invocation re-ran the review | Something the receipt covers changed (stderr of `status` names it), the owner differed (CODE_REVIEW_LOOP_ID not the audit owner's thread id), or the writer set differed | Read `status --repo` stderr; restore the owner or accept that changed content needs its review |
| `RECEIPT: not approved` on a clean review | A declared item was reported `unchecked`, a changed path was outside the reviewed range, or a follow-up round did not cover a path that moved since the last receipt | Read the `implement-audit:` lines above it; check the item, widen the range, or review `--since` the snapshot of the approved content |
| The close says `changed since the review` | Covered source, a dependency or a declaration moved | Use the same driver with `--since` the last completed review's PRE_TREE. Step 2 selects a proven upstream integration and its allowance automatically; do not request a cumulative full review for that merge. Otherwise use the remaining fix allowance or restore reviewed bytes. |

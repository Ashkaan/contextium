---
name: spec
description: Writes and audits specs for designed roadmap rows or contained build requests with settled outcomes, then closes.
allowed-tools: "Bash(.agents/skills/close/scripts/*:*) Bash(.agents/skills/spec-audit/scripts/*:*) Read Edit Write Skill Task"
metadata:
  peers: ".agents/skills/project/SKILL.md .agents/skills/spec-audit/SKILL.md .agents/skills/close/references/auto-close-gate.md .agents/skills/spec/references/templates/SOURCE.md .agents/skills/project/references/templates/README.md .agents/skills/project/references/templates/ROADMAP.md .agents/skills/close/scripts/roadmap.ts .agents/skills/close/scripts/rows-taken.ts"
---

# /spec — write the SPEC

`/spec` writes one spec folder per roadmap row, gets it machine-audited, and auto-closes. It takes a design from `/project` or starts at the ad hoc entry below.

## Critical

- **One machine reviewer per artifact.** Each artifact gets exactly one machine reviewer, fired by whatever produced it: a SPEC gets `/spec-audit` from `step-2-spec-audit`, and a diff gets `/implement-audit` from `/implement`.
- **The SPEC is machine-audited BEFORE it lands, never user-first.** `step-2-spec-audit` dispatches `/spec-audit` (reviewer consensus + spirit-check) on every SPEC. The user is NEVER the first reviewer. Folded findings + surfaced escalations/DRIFT ride into the close summary.
- **No user sign-off halt (option A).** The old "present SPEC, HALT for user review" gate is gone. A machine-audited SPEC is committed + pushed by the auto-close and reviewed by the user on the trunk / in the fresh `/implement` session. The loop only halts for a genuine decision or deferral. Nor does a task or success criterion wait on the user's acceptance unless their quoted words asked for one: write it as "verify it is good" — full `/qa`, a fresh-context sighted review, every finding fixed — because a stop nobody asked for leaves the work waiting on a sign-off instead of being checked.
- **Auto-close is the tail.** `step-3-auto-close` invokes `/close` itself on clean completion per the shared SSOT (`close/references/auto-close-gate.md`). The user does not type `/close`.
- **Fresh-context boundary preserved.** `/spec`'s auto-close ENDS the session. The close prints each ready row's `/implement <slug> <row>` command, and the user runs it in a fresh session — `/spec` does NOT roll into `/implement`.
- **Credentials in the SPEC must resolve to a named secret-store item + field.** "From the key or whatever app Y uses" is a `AGENTS.md § Standards → Read before asserting` violation — resolve the item's name + field (and its id, where the store has one) during the design (in `/project`'s explore step) and cite it explicitly. `/spec` writes what the design resolved; it does not paper over a gap. Nor does it write a task for the user's hands — a sign-in, a key, a console click: the planning session already took it (`.agents/skills/project/SKILL.md` § Critical), and a design that left one is handed back to `/project`, not written.

## Ad hoc entry

Use this entry when the user has asked for a contained change that needs a spec,
their instructions settle the desired behavior, and they give enough information
to state an observable acceptance criterion.
Read the current entry point, callers and tests. Resolve routine technical
choices. Apply the [credential check in `/project` Explore](../project/SKILL.md#think-step-2-explore--find-the-patterns-and-the-primitives)
when the change needs a credential. Use
`/project` when the outcome or scope still needs the user's agreement. When release
clearance still needs a decision, use the production choices in
[`/project`'s goal-alignment step](../project/SKILL.md#think-step-0-goal-alignment--agree-on-the-goal--simplest-shape)
with the change and destination named. Carry forward the applicable release
decision or standing authorization, including a request to see the tested
change first. Step 1 below records it when filling `## Clarifications`.

Find the owning project and apply its row-split rule in step 4 below. Before
editing an existing open row or its spec, read its current state and run
`node --experimental-strip-types .agents/skills/close/scripts/rows-taken.ts <project-folder>`.
It answers in T3 Code; elsewhere, ask the user whether another session holds the
row when its status is `in-progress`. Resolve a warning that prevents
determining this row's owner before editing.

- **Held row.** Stop this spec flow before writing, auditing or closing the
  amendment. Give the session that holds it the user's exact request and any
  applicable release decision: in T3 Code read that thread and send it there,
  elsewhere hand the user the text to paste. Verify that the owner accepts the
  amendment into its spec, tasks and audit before it closes the row. If the row
  lands first, re-read what landed and apply the row-split rule to any behavior
  still owed.
- **Planned row, no holder.** Amend its spec folder here. The amended spec is
  audited and landed like a new one before the row is built.

If no project owns the outcome, use steps 1–3 of `/project` § Create for the
folder and README. Fill `ROADMAP.md` from the template in step 4 below with one
row, R1, then write and audit its spec here. Work too small to need a spec needs
no project either: make the change and close.

## step-1-write-spec — write the spec folders

A spec is a FOLDER, `projects/{domain}/{date}_{slug}/specs/NNN-name/`, laid out
by spec-kit (the templates and their provenance are
[references/templates/SOURCE.md](references/templates/SOURCE.md)):

| File | From | Holds |
|---|---|---|
| `spec.md` | [templates/spec.md](references/templates/spec.md) | `**Input**` — the user's words VERBATIM; `## Clarifications` — how we read them and the grill's ledger; User Scenarios, Edge Cases, Requirements, Success Criteria — the behavior contract |
| `plan.md` | [templates/plan.md](references/templates/plan.md) | Simplest shape, Technical Context, Inputs / Outputs + Data sourcing, Patterns to follow, Failure modes, Validation Commands |
| `tasks.md` | [templates/tasks.md](references/templates/tasks.md) | the task lines `/implement` executes, test tasks included, and the one `e2e-walk` block that is the E2E walk |
| `research.md` | [templates/research.md](references/templates/research.md) | what was looked up, with sources |

`report.md` is written into the same folder later, by `/implement`.

**One folder per designed row.** `/project` splits a design into roadmap rows
with `Depends on`, and hands over every row it designed this session; each gets
its own folder now, so rows whose dependencies are met can run in parallel at
once. Every foreseeable row is designed in that one session, whatever its
Depends on; the only row left undesigned is one whose design needs a result
nobody has yet, which keeps Sub-spec `—` and sends a later session to planning
once that result exists (`.agents/skills/project/SKILL.md` § think-step-3.6-row-split).

0. **Read what earlier builds left unbuilt.** In a project with reports,
   print every earlier build's `## Not built` section (nothing printed: none):

   ```bash
   find <project-folder> -path '*/specs/*/report.md' -exec awk '/^## /{p=($(0)=="## Not built")} p{print FILENAME": "$(0)}' {} +
   ```

   Fold each line that bears on this row into its spec, and list each one
   that bears on it but is left out under `### Supported inputs`' `Not
   covered:` with the reason. For an improvements row, every `IDEA` line its
   Scope boundary names is either folded in or listed there.
1. **Number and name.** `NNN` is the highest existing `specs/NNN-*` plus one,
   zero-padded to three (`001` first); the name is the row's Sub-feature in
   kebab-case — spec-kit's own convention.
2. **Fill the four files from the templates.** Delete the template's
   instructions where they are answered; `N/A — brief reason` is valid for a
   section the work genuinely lacks, except `**Input**`, `## Clarifications` and
   `### Simplest shape`, which are never removed. Delete the template's
   `**Status**: Draft` line from spec.md with its blank line: a spec's state is
   report.md's `spec-status:`. The grill ledger goes under
   `## Clarifications` → `### Session YYYY-MM-DD`, one row per decision,
   including the ones adopted without asking. Apply the release ledger and
   tested-candidate pause instructions in
   [`/project`'s goal-alignment step](../project/SKILL.md#think-step-0-goal-alignment--agree-on-the-goal--simplest-shape)
   even for ad hoc work. When the user wants to see the tested candidate first,
   put a task in `tasks.md` to show the tested candidate and wait for approval
   before invoking `/close` for the production push. Use
   `N/A — no grill (ad-hoc spec)` only when there are no decisions to record.
   For `### Roadmap dependencies`, start each bullet with the exact entry from
   the row's `Depends on`, including the project slug for a cross-project entry.
   Follow it with the output or completed outcome this row needs, using the
   handoff or the ad hoc design context. Apply step 3 to an actual dependency
   whose output remains unresolved and name that dependency in the question.
   When the work adds or changes a call or wait across a service or process
   boundary, use the Failure modes table in `plan.md` to name each credible
   failure of that changed path and the observable response. Link each to the
   test task in `tasks.md` that exercises the failure at the caller, citing an
   existing test there when it already proves the response. Tell `/implement`
   to run each new test and observe the failure before fixing it. For example,
   if a launcher waits on a credential lookup, simulate a hung child process
   and assert the child is gone and the launcher exits by its deadline.
3. **Leave open items open.** Anything not settled is written in place as
   `[NEEDS CLARIFICATION: <the question>]`. That is not a failure of the spec:
   `.agents/skills/close/scripts/open-clarifications.ts` finds it, `/implement` refuses to
   start while one remains, and the project routes back to `/project` to settle
   it.
4. **The roadmap row.** For ad hoc work, clear the ownership check in
   [Ad hoc entry](#ad-hoc-entry) before changing the row or spec. A row is an
   outcome the user would notice; before adding
   one, apply `.agents/skills/project/SKILL.md` § think-step-3.6-row-split's test, and
   put work inside an open row's outcome into that row's spec instead. With no
   `ROADMAP.md` in the project, create it from
   [`project/references/templates/ROADMAP.md`](../project/references/templates/ROADMAP.md):
   fill the epic name and intro, and REPLACE the template's three placeholder
   rows (`<name>`, `<one line>`) with the real rows — never append beneath them,
   because `roadmap.ts` refuses a table that still holds a placeholder. A new
   row's ID is `R` + (the highest numeric ID + 1), from `R1`; an existing ID is
   never reused or renumbered, since specs and commits cite it. Then record the
   folder in the row, through the one writer of that table:

   ```bash
   node --experimental-strip-types .agents/skills/close/scripts/roadmap.ts <project-folder> --set <ID> planned --sub-spec specs/NNN-name/
   node --experimental-strip-types .agents/skills/close/scripts/roadmap.ts <project-folder> --sync-next
   ```

   The second line re-derives the README's `next:` from the table, per the
   README template's derivation rule — `next:` is never hand-written.

**Location by work shape:**

| Work shape | Destination |
|---|---|
| Build work of any kind — a new app, a feature on an existing app, audits, standard/hook edits, refactors | `projects/{domain}/{date}_{slug}/specs/NNN-name/` |
| An app's living contract | `apps/{name}/SPEC.md`, seeded once code exists by mirroring an existing app's `SPEC.md`; it is not a project spec, and `/implement` never executes it |
| Genuinely one-off, too small for a spec | Skip — do the work directly and journal it |

**One layout.** Every project has a `ROADMAP.md` and one `specs/NNN-name/`
folder per spec. The older layout of loose `*.spec.md` / `*.plan.md` files is
retired: no reader (`spec-state.ts`,
`detect-stage.ts`, `project-remaining-work.ts`, `next-implement-command.ts`)
reads it.

## step-2-spec-audit — dispatch /spec-audit

UNCONDITIONAL — fires on every spec `/spec` writes. Dispatch `/spec-audit <spec-folder>` synchronously, once per folder. The skill runs reviewer consensus (correctness) + the spirit-check agent (drift between the user's verbatim ask in spec.md's `**Input**`, the interpretation in `## Clarifications`, the behavior contract in User Scenarios and Requirements, and plan.md's Simplest shape) in one pass, and writes the `spec-audit:` line into the folder's plan.md Constitution Check.

**Handling findings:**

- **review round-1 consensus**: all findings accepted by the authoring agent and folded (edit the spec's files); proceed.
- **follow-up rounds**: each finding is accepted (the spec edited) or pushed back, and a follow-up judges each by id, `[resolved]` or `[open]`, plus any defect the edits introduced; at most three follow-ups (`/spec-audit` § step-5). Findings still open at the cap are settled there; only what the user alone can answer reaches them.
- **Spirit-check MATCH**: no drift; proceed.
- **Spirit-check DRIFT / AMBIGUOUS**: fold every point that changing the spec back to the user's words settles, and name each in the summary; the check is not run again in that audit (`/spec-audit` § step-3). Only a point that needs a choice they alone can make is surfaced.
- **A surfaced DRIFT point, or a held reviewer escalation**: surface to the user. This is a hard stop — `step-3-auto-close` does NOT fire while it is outstanding (per the auto-close gate's precondition (i)).

**Skip-clause** (handled inside `/spec-audit` via `check-materiality.ts`, which diffs the whole folder): trivial wording iteration of an already-audited spec skips the machine review and writes a `spec-audit: skipped — non-material` line there.

The line is a record in plan.md, never a gate on a commit; the close's journal entry quotes it.

## step-3-auto-close — auto-invoke /close

Per the shared SSOT [close/references/auto-close-gate.md](../close/references/auto-close-gate.md). On clean completion — every folder written + audited, no escalation / DRIFT / hard stop / deferral outstanding, the gate's open-items sweep (precondition (iii)) empty, and `land.ts --gate` is `not-fired` — run `/close` per the gate. `/close` commits + pushes the specs and the ROADMAP/README edits, prints each ready row's command in its own block, and folds the `## SPEC Created` summary (below) into the close output.

**HALT instead of closing** iff a hard stop (a held reviewer escalation or spirit DRIFT the user must adjudicate) or a deferral question to the user is outstanding, or the open-items sweep left a question only the user can answer. After the user answers, the verb resumes and then auto-closes (the gate prevents a double-fire).

The `## SPEC Created` summary `/close` surfaces (no sign-off halt):

```markdown
## SPEC Created

**Spec**: `<project-folder>/specs/NNN-name/` — row {ID}, {Sub-feature}
(one line per folder written)
**Summary**: {2-3 sentence overview}
**Scope**: {N} files to CREATE, {M} to UPDATE, {K} total tasks
**Key Patterns**: {pattern with file:line}, {pattern with file:line}

**Machine review (step-2 via /spec-audit):**
- Machine review: {round-1 consensus | round-1 + N follow-ups (M pushbacks accepted by the reviewer, K escalated) | skipped — non-material}
- Spirit-check: {MATCH | DRIFT — <details> | AMBIGUOUS — <details>}

**Open clarifications**: {none | the rows whose spec still carries a `[NEEDS CLARIFICATION]` marker — they go back to /project, not /implement}

**Next Step**: review the specs on the trunk, then in a fresh context (a new session, or `/clear`), one session per row:
```

Each row's command goes in its OWN fenced block, so each has its own copy
button — they are separate sessions and may run in parallel:

````markdown
```
/implement <project-slug> r4
```

```
/implement <project-slug> r5
```
````

The row ID is lowercased because `/implement`'s argument must pass the slug
regex `^[a-z][a-z0-9-]{0,63}$` (`.agents/skills/implement/scripts/setup-worktree.sh`); it is
matched to the row case-insensitively. These are the same lines
`next-implement-command.ts` prints and `land.ts` renders at the close.

## Examples

### Example 1 — dispatched by /project (the golden path)

`/project <slug>` runs the think flow through design + row split + categorize, then its `think-step-4-dispatch-spec` invokes `/spec` with two designed rows, R1 and R2 (R2 depends on R1). `step-1` creates `ROADMAP.md` from the template with those two rows, writes `specs/001-foundation/` and `specs/002-sync/`, and runs `roadmap.ts --set` for each, then `--sync-next`. `step-2` dispatches `/spec-audit` on each folder and folds its findings. `step-3` sees no outstanding decision and an open auto-close gate, then runs `/close`, which commits + pushes and prints one block, `/implement <slug> r1` — R2 is not ready until R1 is done. The planning session ends; the user runs that command in a fresh session.

### Example 2 — ad hoc SPEC

Working together, the user gives the exact subject line and body the reminder
email should use. The session reads the draft formatter and its tests, finds the
owning project, and uses `/spec` to add the outcome to its roadmap. The audited
spec asks the build to prove that the preview returns the requested subject and
the personalized body. No `/project` think flow is required, because the
outcome is already settled.

### Example 3 — spirit DRIFT halts auto-close

`step-2` returns spirit-check DRIFT (the interpretation in spec.md's Clarifications diverged from the ask in its `**Input**`), and putting it back needs a choice between two readings of the user's words. `/spec` surfaces that point to the user as a decision. `step-3-auto-close`'s precondition (i) is unmet → it does NOT fire. The user adjudicates; `/spec` folds the resolution; on resume the gate fires and auto-closes.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Auto-close fired while a DRIFT was unresolved | `step-2` surfaced DRIFT but `step-3` proceeded | Precondition (i) was violated — an outstanding decision means HALT; re-open the decision with the user before any close |
| `/close` ran twice | the gate was not consulted before dispatch | `step-3` MUST run `land.ts --gate` BEFORE dispatching `/close`, and proceed only on `not-fired` |
| plan.md still holds the `- spec-audit: [...]` placeholder | `step-2` was skipped, or printed the line without writing it | Run `/spec-audit <spec-folder>`; it replaces the whole list item with the line |
| Spec written as a loose `*.spec.md` (no reader finds it) | The retired layout was followed | Move it into `specs/NNN-name/` split across the four templates, and point its row's Sub-spec at the folder with `roadmap.ts --set` |
| `roadmap.ts` exits 1 `placeholder row R1` | ROADMAP.md was created from the template and the placeholder rows were appended to, not replaced | Delete the `<name>` rows; the real rows take their place |
| `/implement` refuses with `NEEDS CLARIFICATION` | A marker was left in spec.md, plan.md or tasks.md | That is the gate working: settle the question in `/project <slug>`, then edit the marker out |

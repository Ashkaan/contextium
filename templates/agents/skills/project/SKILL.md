---
name: project
description: Lists, creates, plans and updates projects when the user asks to manage one or uses /project.
allowed-tools: "Bash(.agents/skills/project/scripts/*:*) Bash(node --experimental-strip-types .agents/skills/project/scripts/*:*) Bash(node --experimental-strip-types .agents/skills/close/scripts/project-remaining-work.ts:*) Bash(node --experimental-strip-types .agents/skills/close/scripts/roadmap.ts:*) Bash(git merge --no-edit origin/main:*) Bash(node .agents/generators/project-index.generate.ts:*) Read Edit Write Task Skill"
metadata:
  peers: "AGENTS.md .agents/skills/implement/SKILL.md .agents/skills/close/SKILL.md .agents/skills/spec/SKILL.md .agents/generators/project-index.generate.ts .agents/skills/project/scripts/triage.ts .agents/skills/close/scripts/roadmap.ts"
---

# /project — the project entry point

`/project` opens, plans and manages projects. It picks the next action from what you asked and the project's stage. Root `AGENTS.md` § Skills routes contained build requests with settled outcomes through the ad hoc `/spec` entry.

## Critical

- **Goal-alignment ALWAYS comes first** when the think flow runs. Use § `think-step-0-goal-alignment` and wait for explicit user approval before context-load, design, or SPEC writing. Silence is NOT approval. A goal or shape mismatch caught here costs one turn; caught after the build it costs the rebuild. The one exception is an improvements row, whose goal is already approved. What the gate does not reach outside this flow is in `references/think-flow-deep.md`.
- **SPEC writing + machine review live in `/spec`, not here.** Per `think-step-4-dispatch-spec`, `/project` does the thinking (goal-alignment → context-load → explore → design → row split → categorize) then hands the design to `/spec`, which writes one spec folder per designed roadmap row, dispatches `/spec-audit` (reviewer consensus + spirit-check), folds findings, and auto-closes. `/project` never writes the SPEC itself and never runs the machine review. The user is NEVER the first reviewer — the SPEC is machine-audited before it lands. Each artifact has exactly ONE machine reviewer: SPECs get `/spec-audit` (inside `/spec`); shipped diffs get `/implement-audit` (inside `/implement`).
- **`/project` never builds.** A row ready to build gets its own fresh `/implement` session: `/project` prints the row's `/implement <slug> <row>` command (the row ID lowercased) for the user to run in a new session, then goes on to the planning or hands-on work beside it. Building inline would hand the build to the session that planned it, which defends its own plan instead of judging it (§ Why a fresh context between think and do), and planning or hands-on work never has to wait for a build to finish. A `/project` session therefore holds no row. Never invoke `/implement` from here.
- **Stage detection is a script result, not a judgment.** Run `scripts/detect-stage.ts` to get the stage; don't infer from prose.
- **Credentials in plans must resolve to a named secret-store item + field BEFORE plan-review.** "From the key or whatever app Y uses" breaks root `AGENTS.md` § Standards, **Read before asserting**. Resolve the item's name + field (and its id, where the store has one) during `think-step-2-explore` by reading the store or the repo's credential helper, and cite it explicitly in the plan. A plan naming a credential nobody looked up names one that may not exist.
- **Everything the build needs from the user's hands is done in this planning session, before `/spec` runs.** A credential, account, API key, sign-in, code to paste, MFA prompt, console click or delegation grant that the row needs is made and authorized here, while the user is in the session, and the spec cites what now exists (the secret-store item's name and field; the account; the grant). A spec never carries a task that creates one for the user or waits for their "done". A build can run unattended, so a step for the user's hands there stalls it until they happen to look. When the step is the user's alone and they are not here to take it, the row is `blocked: <date> <what>` until they do, never `planned`.
- **Standards made incorrect by the SPEC's work are in-scope for the same commit.** If shipping the SPEC's work makes any statement in an `AGENTS.md` — the root one or a folder's — (or any other standing rule the repo keeps) wrong, it MUST be amended in the same commit. Enumerate "standards made incorrect" as part of `think-step-3-design`. Deferring the amendment to a follow-up iteration is the deferral pattern `AGENTS.md § Standards → No deferral` forbids.
- **Blank-mode: paste the generator output INTO your response.** After `step-0.5-render-index` runs Bash, the captured stdout is in your context but NOT yet visible to the user. Many harnesses render the Bash tool card **collapsed** — a one-line chip with a disclosure arrow, no output body. So stdout left in the tool card has reached nobody; "ran the generator" is not the deliverable, the user reading the index in your reply IS. Paste it verbatim: `buildCompact` emits finished markdown, so there is no formatting judgment left to make — reformatting it is how the paste turns into a summary. Self-check before sending: does the reply text literally contain the project rows? No hook checks it; this self-check is the only enforcement (the failure it prevents: `references/think-flow-deep.md` § Blank-mode failure).

## Modes (`step-0-resolve-mode`, `step-0.5-render-index`)

| Argument | What /project does | Mechanism |
|---|---|---|
| blank | Run `scripts/render-index.ts` — one call, whole render — and **paste its stdout verbatim into your response** (the tool card may be collapsed — the user sees only what your reply text contains). The index, the lapsed-checks block and the closing prompt are all in that stdout; add nothing. | `step-0.5-render-index` |
| `create <description>` or bare freeform new | New project + think flow | inline think flow |
| `<domain>/<slug>` or `<slug>` (existing) | Load README → detect stage → route | `step-1-stage-detect-and-route` + table below |
| `<slug> plan` / `<slug> hands-on` | One lane only (`parse-arg-mode.ts` prints `lane:`): the think flow for every row `plan-rows:` names that can be designed now, or the manual-steps path for the ready `manual` rows. Lets planning and hands-on work run as separate sessions | `step-1-stage-detect-and-route`, § Lanes |
| `complete <slug>` | Status change only | inline (no delegation) |
| `update <slug>` | Frontmatter edit only | inline (no delegation) |
| `triage blocked` / `triage monitored` / `triage mine` | A numbered table to answer by number, then the edits | § Triage |

### Reading the index

**Active** projects have work ready now, including ones with a check elsewhere
on their roadmap. **Blocked** projects have work left that cannot start yet:
it waits on someone, another project, or a date (a result due that day).
**Monitoring** projects are finished: every open row is a
[verification check](references/templates/ROADMAP.md). So Active and Blocked
have work left; Monitoring and Completed do not.

**Open rows** counts unfinished work, including rows waiting on a result or
another row. Verification-only checks are excluded from the count, so a
Monitoring project with a readable roadmap shows zero. A dash means the count
could not be read. **Next check** shows the earliest dated check, including
verification. Completed projects are counted in the footer.

### Lapsed checks (part 3 of `step-0.5-render-index`)

`scripts/render-index.ts` already emits this block beneath the index (it calls
`check-staleness.ts --expired-only` and formats the rows), newest-lapse last —
this section is the specification of that shape, not a step to perform:

```
**Lapsed — 2**
- web/checkout-retries — ended 2026-01-17 (32 days ago)
- data/sync-engine — ended 2026-02-01 (17 days ago)

`/project <slug>` to close or extend.
```

The heading carries the count in the same shape as Active / Blocked /
Monitoring / Completed, so the line beneath it names only the action.

`NOWINDOW:` lines render as `<domain>/<slug> — monitor with no monitoring-until
date` in the same block; that is the same decision, missing its deadline.

`OVERDUE:` lines render as `<domain>/<slug> <ID> — check due <date> (<N> days
ago): <words>` in the same block, ranked by age with the windows, the words cut
at 80 characters. Active and Blocked projects show each overdue
check, because one that passes unseen on an active project is a step missed.
Monitoring projects show the project's earliest verification window.

Three constraints, each of which is why this is a printed list:

- **It is NOT a question.** A question on the mode the user types most often
  would stop nearly every invocation until the backlog cleared, and a backlog
  of lapsed projects is too many options to answer by number. The user reads
  the list and ignores it or acts on it; the render never blocks.
- **Zero lapsed prints NOTHING.** No "all clear" line — the block's absence is
  the all-clear, and a clean run should cost no lines.
- **It does not change any project's status.** Closing or extending a window is
  `/project <slug>` (report-state for `monitor`) or `/project update <slug>`,
  both of which the user drives — on a roadmap project by marking the watch row
  `done` or moving its date, since `status:` is derived from the rows. This
  step surfaces; it does not decide.

## Stage Detection & Routing (`step-1-stage-detect-and-route`)

For existing-project-slug paths only. Load `projects/<domain>/<date>_<slug>/README.md` first, then route per the table below. When `detect-stage.ts` prints a `behind-main:` line, `origin/main` changed this project after the worktree was cut and the stage it printed is stale: merge `origin/main` into the worktree and run it again before routing. Detection is observable from filesystem + frontmatter — no AI judgment needed for the detection itself.

| Detected stage | Detection signal | What /project does |
|---|---|---|
| **needs-planning** | `status: active` + `ROADMAP.md` with no rows yet, or a ready row whose Sub-spec is `—`, whose spec folder is missing on disk, or whose spec still carries a `NEEDS CLARIFICATION` marker (`next-row:` names it) | Run the think flow (steps 0 through 3.5 below) for that row and every other row `plan-rows:` names that can be designed now, in one session, then `think-step-4-dispatch-spec` hands off to `/spec` (writes + audits the spec folders, then auto-closes). |
| **all-specs-reported** | `status: active` + no ready row owed a spec or implementation | **Do NOT start a think flow.** Run `step-1.5-remaining-work-gate`: `node --experimental-strip-types .agents/skills/close/scripts/project-remaining-work.ts <project-folder>`, report what is actually left, and ask whether the project wants a next chunk, a watch window, closing out, or nothing. See § Every SPEC reported below. |
| **manual-steps** | `status: active` + `ROADMAP.md`, and the only ready rows are `manual` ones — a message, a call, a decision, a console click (`next-row:` names the first) | **Do NOT start a think flow**: no spec is written for these. List every ready `manual` row (ID + Sub-feature, from `roadmap.ts <project-folder>`) except each one a `taken:` line from `detect-stage.ts` names: another open session holds it, so it is never marked or worked here. Before working a row, mark it `in-progress` (`node --experimental-strip-types .agents/skills/close/scripts/roadmap.ts <project-folder> --set <ID> in-progress`): that mark is how the close knows which rows are this session's, and how another hands-on session knows to leave them alone. First check whether the step is already done (sent mail, the vendor, the repo) or the agent can do all of it, and do that; a step goes to the user's task list only when they ask. Then do the part of each an agent can — a draft for the user to send, a brief, a lookup — into the project folder, and list what is left for the user; a step that is part of the row being worked is finished together before closing. The drafts stay in this session's worktree. End every row you marked one of three ways: `done` when the step is finished (`--set <ID> done`); `closed: <why>` when it will not be done here; or `blocked: YYYY-MM-DD <what>` when it happens on a later day (a booked appointment, a reply due). Until each marked row is ended, halt WITHOUT dispatching `/close`: an `in-progress` row holds the close (`.agents/skills/close/references/auto-close-gate.md` precondition (iii)). Rows you did not mark are not this session's and never hold it; once every marked row is ended and nothing the user must answer is left, dispatch `/close`. Never close per turn of a back-and-forth: that buries each answer under a landing block. |
| **taken** | `status: active` + every ready row owed work is held by another open T3 thread, whatever that thread is doing with it (one `taken: <ID> by "<title>" (<worktree>)` line per holder) | **Report and nothing else.** Name each holder from its `taken:` line and say "settle it if it is finished" — a finished thread the user has not settled still holds its row. No think flow, no `/implement`, no `/close`. `taken:` lines can also appear beside another stage (`ready-to-implement` on the next free row, `needs-planning`, `manual-steps`, `ready-to-close`): mention them, then route by the stage. Outside T3 Code nothing is ever taken. |
| **ready-to-implement** | `status: active` + the first ready row (in-progress before planned) whose spec folder has no `complete` report and no open marker | **Never build it** (Critical). Print `next-row:`'s command for the user to run in a fresh session — `/implement <project-slug> <row>`, the row ID lowercased, in its own fenced block — always the PROJECT slug (not a sub-SPEC name, not a path — `/implement`'s worktree setup rejects both; see note in `think-step-4-dispatch-spec`). Then route by what is beside it: `plan-rows:` set → the think flow for every row it names that can be designed now, as needs-planning; else `manual-row:` set → the manual-steps path; else report and stop. |
| **ready-to-close** | `status: active` + `ROADMAP.md`, and a ready row whose spec is reported `complete` while the row is not yet `done` (`next-row:` names it) — a close that did not finish. It outranks new work, because the row the close flips may be what unblocks the next one | Invoke `/close` inline; it flips the row to `done` and re-derives `next:`. |
| **monitor** | `status: monitor` | Read `monitoring-until:` and the open rows. Report it as finished work under verification. |
| **blocked** | `status: blocked` | Read `blocked-on:`. Report what's blocking. No further action. |
| **completed** | `status: completed` | Read `## Outcome` section. Report. No further action. |
| **unknown** | an active project with no `ROADMAP.md` or one `roadmap.ts` cannot read (`roadmap-error:`), or a crashed `spec-state.ts` (`spec-state-error:`) | Report the error line. A missing roadmap means the project predates the roadmap layout: scaffold `ROADMAP.md` from the template and run the think flow for its rows. |

### Every SPEC reported (`step-1.5-remaining-work-gate`) — for all-specs-reported only

Reaching "no SPEC is waiting for a report" does NOT mean a next chunk is owed.
A finished project often has only an observation window left, and a router
that answered needs-planning here would have to be overridden by hand and the
project marked `monitor`. A think flow started from this stage invents scope.

So this stage asks instead of routing. The counting is already written — reuse
`/close`'s script rather than re-deriving it:

```bash
node --experimental-strip-types .agents/skills/close/scripts/project-remaining-work.ts projects/<domain>/<date>_<slug>
```

Read its output and put it in front of the user before the question — the
`verdict:` line, every `roadmap:` row it names (the table is the project's only
list of outstanding work), any `roadmap-error:`, and the README's `next:` value. The verdict is not the answer, it narrows it:

- `verdict: work-remains` — something is written down as outstanding, but the
  script cannot tell a build from a watch. Quote the items; the whole question is
  which kind they are. (A project whose one open box reads "Watch the first
  scheduled run land on its own" sits here.)
- `verdict: no-hard-signal` — nothing countable is left, so the project is either
  finished or waiting on a next chunk nobody has written down yet.

Then ask, as a numbered list in the reply, recommendation first, five options: start the next chunk, watch it, set it aside until a date, close
it out, or leave it alone. MUST NOT run the think flow and MUST NOT edit the
README before the answer arrives.

| Answer | What /project does |
|---|---|
| Start the next chunk | Proceed to `think-step-0-goal-alignment` and run the think flow normally. |
| Shipped, just needs watching | Record a verification check per the [roadmap template](references/templates/ROADMAP.md). Close any other open row only if it is finished or abandoned. Ask for the date if the remaining item does not carry one. `--sync-next` then derives `monitor`. |
| Set it aside until a date | The next row's Status becomes `blocked: until YYYY-MM-DD <why>` (`roadmap.ts <folder> --set <ID> "blocked: until …"`). `--sync-next` derives `blocked`. Nothing sets the row back on its own: once the date passes, `/project triage blocked` lists it as a date passed, and `unblock` there sets it `planned`, so the project reads `active` again. |
| It is done | The § Complete path. |
| Leave it active | Report and stop. Nothing is edited. |

The middle three are status changes the USER asked for, which is the
`/project complete|update` path. They are NOT the autonomous flip
"Project completion" reserves for `/close` § 2 — that one happens
without asking, this one only happens because the user answered.

### Lanes — `/project <slug> plan` and `/project <slug> hands-on`

A lane is the work one `/project` session does beside the builds: `plan` designs
every row owed planning that can be designed now (`detect-stage.ts`'s
`plan-rows:`, ready or still behind its Depends on), and `hands-on` is every
ready `manual` row (`manual-row:` names the first). Depends on holds back a
row's build, not its design, so a project's first session can plan every step
and ask all its questions at once. There is one
planning lane and one hands-on lane per project, not one per row: a row is
often planned on the one before it, and parallel planners would each edit the
same roadmap. With `lane:` set, ignore `stage:` beyond the status override
(monitor / blocked / completed still report):

- `lane: plan` — `plan-rows:` set → the think flow for every row it names
  that can be designed now, in this one session, its questions batched
  across them (§ think-step-2.5-grill), an improvements row without the goal
  wait (§ think-step-0-goal-alignment); empty → say no row is owed planning
  now (name any `taken:` lines) and stop.
- `lane: hands-on` — `manual-row:` set → the manual-steps path; empty → say no
  hands-on step is ready and stop.

## Triage (`/project triage blocked|monitored|mine`)

A numbered table the user answers by number to change many projects at once.
`blocked` is every Blocked project by the wait that decides it, the user's
moves first, a result due on a date among the date waits; `monitored` is every
Monitoring project by its earliest check, lapsed first; `mine` is every step
waiting on the user — each open wait that names them, then each active project's
hands-on steps. Ordering, columns and the "whose move" rule are
`scripts/triage.ts`'s header.

1. Bring the worktree up to date (`git merge --no-edit origin/main`): the
   answers become edits here, and the script refuses a worktree behind it.
2. Run it and **paste its stdout verbatim** — it is finished markdown, as the
   index is (Critical, blank-mode):

   ```bash
   node --experimental-strip-types .agents/skills/project/scripts/triage.ts <blocked|monitored|mine>
   ```

3. Halt for the user's answer. Each answer is one or more `<number> <action>`; a
   number names the table's Row in its Project. Apply each with `roadmap.ts`,
   then `--sync-next` on every project touched, so its README's status follows:

   | Answer | Row's Status becomes |
   |---|---|
   | `unblock` | `planned` |
   | `until <date>` | `blocked: until <date> <the wait>` |
   | `done` | `done` |
   | `drop` | `closed: <the user's reason, or "dropped in triage">` |
   | `extend <date>` | Replace the date in the row's current status, preserving the rest |
   | a new wait | `blocked: <the user's words>` |

   ```bash
   node --experimental-strip-types .agents/skills/close/scripts/roadmap.ts <project-folder> --set <ID> "<status>"
   node --experimental-strip-types .agents/skills/close/scripts/roadmap.ts <project-folder> --sync-next
   ```

   A Row shown with `(+N)` stands for N more rows; an answer on it applies to
   every row of that project the line stands for (the same wait, or the
   project's other ready hands-on steps for `done`) only when the user says so —
   otherwise the named row alone. A `done` that leaves a project with no open
   row makes it `completed` (the README template's rule); write its
   `## Outcome` per § Complete.
4. Dispatch `/close` once every answer is applied, so the edits land; a
   further answer in the same session is applied and closed the same way.

## Project files

A project folder is `projects/{domain}/YYYY-MM-DD_brief-description/`, in one of
the domains `knowledge/README.md` § Domains lists (where it lists none, the
folders already under `projects/`); a new domain is an edit there first, and is
asked about before it is made. It holds:

| File | Template | Holds |
|---|---|---|
| `README.md` | [references/templates/README.md](references/templates/README.md) | frontmatter, `## Goal`, `## Outcome` — and the one definition of how `next:` is derived from the roadmap |
| `ROADMAP.md` | [references/templates/ROADMAP.md](references/templates/ROADMAP.md) | the rows — the project's ONLY list of outstanding work, with `Depends on` between them |
| `specs/NNN-name/` | `.agents/skills/spec/references/templates/` | one spec per row: `spec.md`, `plan.md`, `tasks.md`, `research.md`, then `/implement`'s `report.md` |
| `decisions/` | MADR, per `decisions/README.md` | decisions expensive to reverse |
| `research.md` | `.agents/skills/spec/references/templates/research.md`, its header line naming `README.md` and `ROADMAP.md` | findings — what was measured or read, choosing nothing |

No `## Status`, `## Current Progress` or `## Next Steps` section is written: the
roadmap replaced all three. Nor is a loose `*.spec.md`, `*.plan.md` or
`*-report.md`, a README shard table or a `decisions-ledger.md`: that older
layout is retired, and no script reads it.

## Create (+ think flow)

When invoked with a free-form description (not an explicit `complete` / `update` verb), treat it as a new project.

1. Determine the domain (ask if unclear) from the list above.
2. Create the folder `projects/{domain}/YYYY-MM-DD_brief-description/` in the session's worktree.
3. Scaffold `README.md` from [references/templates/README.md](references/templates/README.md). Frontmatter: `project`, `status: active`, `priority`, `created`, `tags`, `description`. The `description:` field is ONE line of AT MOST 60 characters naming what the project IS — it becomes the index's `One-line` column, which is read in a chat column too narrow to wrap dozens of them, and the index never clips, so the budget is yours to hit when you WRITE it. The fuller version is the body's `## Goal`. Priority classifier: `high` = serves a current goal the user has written down (a goals file under `knowledge/`, where one exists); `medium` = meta-infrastructure (standards/hooks/skills/telemetry/frameworks/support-apps); `low` = neither. **Do not write `next:` by hand** — it is derived from the roadmap by `roadmap.ts --sync-next` once rows exist, per the template's derivation rule. Keep the template's derivation comment; it is the rule's one home.
4. Scaffold `ROADMAP.md` from [references/templates/ROADMAP.md](references/templates/ROADMAP.md) — epic name and intro filled — and run the **think flow** below. Its row split REPLACES the template's three placeholder rows with the real ones (never appended beneath them: `roadmap.ts` refuses a table that still holds a `<name>` row), and `/spec` writes each designed row's spec folder.
5. Do NOT commit the README, ROADMAP or specs here. The think flow's tail is `/spec`, whose
   own `step-3-auto-close` dispatches `/close`, and `/close` § 4 is the one place
   a session commits — it stages everything the session touched. Leave the files in the
   working tree and let that close file them. Committing here would split one
   session's work across two commits for no gain.

## Work an existing project (router behavior)

Invoked with `<domain>/<slug>` or a bare `<slug>` matching an existing project. Don't recreate the README — read it, run stage detection, route per the Stage Detection table above.

The think flow fires when the detected stage is **needs-planning** — a ready roadmap row with no spec yet, one whose spec folder is missing, or one whose spec carries an open `NEEDS CLARIFICATION` marker (`detect-stage.ts`'s `next-row:` names the row to plan), or a `ROADMAP.md` with no rows yet — or beside a row ready to build, for `plan-row:`. Either way it designs every row `plan-rows:` names that can be designed now, not that one alone. A ready row whose spec is still owed work is built in its own fresh `/implement` session, never by this skill: `/project` prints its command. When a ready row's spec is reported complete but its row is not `done`, route to /close. A project holds one spec folder per row over its life. If the only ready rows are `manual` the stage is **manual-steps**, which lists them and drafts what it can. If every ready row owed work is held by another open T3 thread the stage is **taken**, which names each holder and stops. If nothing ready is owed work the stage is **all-specs-reported**, which is a question and not a think flow (§ Every SPEC reported).

## The think flow

The think flow is **SPEC-write only — no code written.** It produces the spec folders defined by `/spec`, executed by `/implement` in a fresh context.

**Order: goal-alignment first, then codebase, then the grill, then design.** Every think flow starts with a one-turn goal+shape gate BEFORE any context-load, design, or SPEC writing. The grill (`think-step-2.5-grill`) sits between reading the codebase and designing against it: decisions get settled while changing them is free, rather than surfacing as rework once `/implement` is running.

### `think-step-0-goal-alignment` — agree on the goal + simplest shape

Before any context-load, codebase reading, or SPEC writing, produce a one-turn statement with:

1. **The goal in plain language**, sized to the work (a sentence for simple work, a paragraph or bullet list for complex projects, a numbered list of outcomes when scope is wide).
2. **The simplest mechanism** you think achieves it (also plain language; cite an existing pattern if one fits — e.g. "reuse the existing retry helper" — to avoid authoring new infrastructure).
3. **When the work moves or redesigns existing pages or screens**, whether each section is re-imagined — what it is for, which pages are kept, merged, split or cut — or deliberately only restyled. Re-imagined is the default, and its first artifact is the section map (jobs served, pages current → proposed), approved before any page is mocked; a restyle is a named narrowing the user approves. A row reading "each page" does not narrow it: carrying every page across as it was, restyled, is how a redesign ships the old structure in new colours.
4. **One numbered alignment question.** If the row will deploy, name what will go live and where. Bundle agreement and release in the recommended answer:

   1. How should this change proceed?
      a. Approve the goal and deploy after testing and verification pass. Verify it live afterward. (Recommended)
      b. Approve the goal and show me the tested change before deployment.
      c. Change the goal or approach.

   When one question covers several rows, name every change and destination it clears. For work without a deployment, ask whether the goal and approach match. If the production change or its destination is still unknown, leave release out of the opening choice. Settle any needed clearance once the scope is known in § `think-step-2.5-grill`. Honor any applicable release rule and standing authorization.

Wait for explicit goal approval or revision, then continue with context-load, explore, and the grill in order before producing a design artifact. "A" or "a" for one question (or the matching numbered answer) grants advance clearance for the deployments described in that option. "B" approves the goal and requires approval of a tested candidate before production deployment, even where standing permission would usually allow a push. For B, give `/implement` a task to show the tested candidate and pause before invoking `/close` for the production push. A reply that merely agrees with the goal leaves release to the existing authorization.

Start the decision ledger (§ `think-step-2.5-grill`, Record) with the exact release answer, the change and its destination for each row covered by the choice. Hand it to `/spec` even if the grill has no questions. Reuse clearance throughout the row and ask again only if a material change falls outside it and needs approval.

**An improvements row starts with its goal approved.** A row whose Sub-feature starts `Improvements found building R` (the ROADMAP template's rules) is approved by the rule that creates it, for the scope the row records: the `IDEA` lines it names. Production release follows the site's existing authorization. When clearance is needed and the change and destination are known, use the opening question above. Otherwise state the goal and mechanism and continue to planning. In the grill, adopt technical recommendations as `adopted (improvements row)` and ask about the choices § think-step-2.5-grill never adopts, including any release clearance still needed. An idea needing a decision may go to the spec's `Not covered:` list. Continue to seek goal approval for any other rows in the lane.

The point of this gate: catch goal/shape mismatch before hours of design + machine review + implementation amplify it. See [references/think-flow-deep.md § think-step-0-goal-alignment](references/think-flow-deep.md#think-step-0-goal-alignment--why-this-gate-exists) for the failure shapes it catches.

### `think-step-1-context-load` — load focused context

Load only what the work needs. Always load base: AGENTS.md (auto-loaded on a fresh session), `git log --oneline -20`, last 3 `journal/<date>/` folders. Then load the scope slice based on the path prefix:

| Scope shape | What loads |
|---|---|
| `apps/<name>` | `apps/<name>/README.md` + `SPEC.md` (if exists) + the main entry points + shared helpers + its tests + `git log --oneline -10 -- apps/<name>/` |
| `integrations/<name>` | `integrations/<name>/README.md` + the typed client + its frontmatter (hosts, aliases) + `git log --oneline -10 -- integrations/<name>/` |
| `projects/<domain>/<slug>` | the project `README.md` + `ROADMAP.md` + recent journal entries touching it |
| `AGENTS.md` or `<folder>/AGENTS.md` | that file + the skills and checks it cites |

For an existing project, the load is driven by the project README's Critical-Files / inputs list. Don't read more than the scope needs — over-loading defeats the purpose. Use the Explore agent for cross-file pattern questions rather than Read across many files. For one-off deep dives outside a project, read the relevant slice directly — there is no standalone load command.

### `think-step-2-explore` — find the patterns AND the primitives

Use the **Explore agent** (lighter on context than direct reads) to find:

1. **Similar implementations** — analogous features with file:line references
2. **Naming conventions** — actual examples from the codebase
3. **Error handling patterns** — how errors are created and handled
4. **Type definitions** — relevant interfaces and types
5. **Test patterns** — test file structure and assertion styles
6. **Existing primitives the plan would otherwise reinvent** — for every helper, utility function, or wrapper the plan is about to introduce by name (e.g. `ensureSshKey`, `parseToList`, `commitFiles`), MUST grep the repo for the name + 2–3 plausible synonyms BEFORE adding it to the Files-to-Change list. If the function already exists it MUST be reused; a parallel implementation is a hard violation. See [references/think-flow-deep.md § think-step-2-explore](references/think-flow-deep.md#think-step-2-explore--primitives--credentials) for why.
7. **Credentials cited by name** — for every credential or named secret the SPEC references, MUST confirm the entry exists where the repo keeps them — read the credential helper's map or list the secret store's items — and resolve the actual item name + field. "From the key app X uses" is unverifiable until the entry is shown to exist. One that does not exist yet is made now, in this session — the provisioning run, the user's sign-in or click taken, the entry written, and the access proved with one live read — per the rule above on the user's hands.

Document patterns in a table: `Category | File:Lines | Pattern` (NAMING / ERRORS / TYPES / TESTS / PRIMITIVES / CREDS).

### `think-step-2.5-grill` — settle the decisions before designing around them

Origin: the "grill me" skill from Matt Pocock's *Workflow for AI Coding* walkthrough. Its claim is that misalignment, not bad code, is the main failure of AI-assisted work, and that the cure is an interview that walks the decision tree branch by branch before anything is written down. The part that makes it cheap rather than exhausting is that **every question ships with its recommended answer**, so the common reply is "yes".

Runs AFTER `think-step-2-explore` so the questions are repo-informed (a question the codebase already answers is not a question), and BEFORE `think-step-3-design` so the design is built on settled decisions instead of being revised by them.

**Carry forward goal and release decisions.** Ask only about open decisions. If release clearance was needed but the opening turn could not name the change or destination, settle that specific release choice here before design. Keep the recorded answer from the opening turn even if this step has no questions.

#### 1. Build the open-decisions list

An open decision is an unsettled choice that would change at least one of:

- a row in the Files-to-Change table (which file gets written, or whether it exists)
- an Edge Cases row in spec.md (what happens at 0 / 1 / empty / max / error)
- the scope line (what this chunk of work deliberately does not do)

A transport, model, vendor, host or framework choice is not the user's to make: decide it by the written rule (plan.md's Data sourcing table, a `decisions/` record, an `AGENTS.md` standard), record it as adopted, and ask only what it means for what the user would experience, what it may cost, or which infrastructure they allow. Options labelled by mechanism are misread: a user asked to pick between two transports has no way to know which one they want.

**A choice that fails all three is NOT a question.** If both candidate answers produce an identical design, adopt the recommendation silently and record it as adopted — asking it spends a turn to buy nothing. This filter is the whole defense against the 40-to-100-question session Pocock describes; without it the step becomes the back-and-forth it exists to prevent.

**A decision settled in an earlier session is not open.** On a project older than this session, search its earlier sessions for each candidate's terms before asking — in T3 Code, `node --experimental-strip-types .agents/skills/close/scripts/corrections.ts --since <iso> --until <iso> --json` prints what the user typed in every thread of that window from T3's live store (every harness T3 runs writes there; a Claude `.jsonl` covers one), and T3's `t3_thread_search` gives a quick bounded look at active threads; elsewhere, the project's journal entries and its records. A settled answer is quoted, recorded as adopted with its date, and written into the project record so the next session does not need the transcript: a settled decision asked again reads to the user as the work going backward.

**What an earlier build stopped to ask the user is open now, in the first round.** For a row that continues, repeats or depends on another row, read that row's `report.md` before asking anything: every question its build put to them mid-run (a run or round cap raised, a narrowing, a ship-below-the-bar choice) is a decision this row's build would stop on too, unless it is already settled for this row (the rule above) or no longer applies to it. And a task that repeats until a measured bar is met (eval runs, retries, rounds) is open until its cap and what happens at the cap are settled: a build may run unattended, so a cap set mid-build is a stall.

**A choice the user or their team would notice is asked, never adopted** — one that removes a field or page, stops or deletes a job, or moves work to a person — whatever the filter says. An "unless you say otherwise" line beside a question is read past, not answered, so a choice adopted that way is one the user never made.

**A `proposed` record the design leans on is open whatever the filter says.** Run `grep -l '^status: proposed' decisions/*.md <project>/decisions/*.md`. Each record the row's design would rely on or contradict joins the list: relying on it is what makes it a decision, and an agent wrote it, not the user. How the answer flips it is `decisions/README.md` § Revisiting a proposed record.

#### 2. Ask

Ask as a numbered list in the reply (in Claude Code, `AskUserQuestion` works too):

- **The recommendation goes first**, labelled `(Recommended)`, with a one-line note saying what picking it means for the build. An answer in the user's own words is always accepted and recorded verbatim.
- **The recommendation names the written rule it applies** — a `decisions/` record or an `AGENTS.md` standard. When no rule covers the case, the question proposes the rule first, so the answer settles the class rather than the instance. This is `AGENTS.md` § Standards, **Recurring choices are made by rule.**
- **One list for every row planned this session.** The open decisions of every row go into one list and are asked together, rounds continuing until every row's are settled — never one row's questions per session.
- **At most 4 questions per reply**, and only genuinely independent ones batched together. A decision whose sensible answer depends on another MUST wait for the next reply — that is the "one branch at a time" discipline, preserved without paying a turn per question.
- **Name the thing in plain English** — a project, a spec number, a tool or an acronym the reader has not seen this session gets a plain-English name the first time it appears; the question is read by someone who does not have the repo open.
- **Make the options tell apart.** Each option says what the user would see differently afterwards, and the question gives one concrete case where the options produce different results. If no such case can be named, the choice fails § 1's filter and is adopted, not asked. Plain words alone do not do this: "they seem the same to me" is the answer a grill question gets when its options differ only in wording.

#### 3. Stop

The grill ends when the open-decisions list is empty and the last round surfaced nothing new. Three early exits:

| Trigger | What happens |
|---|---|
| User says "enough" / "just go" / "your call" | Every remaining open decision adopts its recommendation, recorded as `adopted (user waved off)`. Stop immediately. |
| 4 rounds reached, one row planned | Same adoption, recorded as `adopted (ceiling)`. Name the adopted decisions in the reply so they are visible, not silent. |
| List was empty after the filter | Skip the step. No questions, no ceremony, no "nothing to ask" line. |

**A `proposed` record from § 1 is never adopted** by the wave-off or the ceiling, and neither is a choice the user or their team would notice — that one is asked in the next reply. A `proposed` record left unanswered stays `proposed`, and the spec either designs around it or carries the open-clarification marker on the requirement that relies on it, naming `<record path> is proposed` — which stops `/implement` until the user answers.

The 4-round ceiling exists because work chunks here are small and every round costs the user a turn; Pocock runs uncapped hour-long sessions because a whole feature is the chunk there. If a project genuinely needs more, the user says "keep going" and the ceiling lifts for that session. **A session planning several rows** — a new project's first session, or a plan lane with more than one row — has no round ceiling: rounds of at most four continue until every row's open decisions are settled, since each round now stands in for a whole planning session per row. The user can still end it with "enough", and every decision adopted that way is named in the reply.

#### 4. Record

Every decision — asked or adopted — lands in a ledger carried to `think-step-4-dispatch-spec` and written into **spec.md's `## Clarifications`**, under `### Session YYYY-MM-DD`, in the table the spec template defines (`.agents/skills/spec/references/templates/spec.md` § Clarifications). Its `User's words` column takes the user's reply exactly as typed, dated and quoted — a numbered answer like "1) a" is quoted as "1) a", and the option it picked goes in `Chosen`, which is the AI's wording and never presented as the user's.

An answer about a `proposed` record is also written into that record, in the worktree the spec lands from (status, `date`, `decision-makers`, the user's quoted words), and the Clarifications row cites the record's path.

The Rejected column is what a later session reads to avoid re-litigating a settled choice, and it is where the work's out-of-scope boundary comes from. The ledger MUST reach the SPEC — a grill whose answers live only in the conversation has produced nothing.

**Boundary cases for this step**: 0 open decisions → step skipped, no output. 1 → a single one-question reply. An answer in the user's own words → recorded verbatim as the decision, and it MAY open new open decisions (that is a new round, not a violation). Max → 4 rounds × 4 questions = 16 asked decisions, remainder adopted, for one row; a session planning several rows asks past sixteen until every row's are settled. No answer yet → wait for the user's reply; MUST NOT proceed to design with the list unresolved.

### `think-step-3-design` — map the changes

- Files to CREATE / UPDATE, in dependency order
- **Data-sourcing table — fill BEFORE choosing transports.** For EVERY external/data input the work reads, write one row: `What | Where it canonically lives | Candidate transports | Chosen + why`. The point is to force the API-vs-SSH-vs-bundle-vs-file question explicitly per input, instead of inheriting a transport from a prior session's design or a sibling app. Rank each row's candidates by the product's access order (`integrations/README.md` § Manifest), and apply `AGENTS.md` § Standards, **Prefer the API to SSH** — including for repo files, which are read over the code host's API rather than over SSH to a machine that happens to hold a checkout. A row whose chosen transport is SSH MUST state why no API/bundle form works (verified absent, not assumed). This step exists because a transport inherited from a neighbour costs rounds of rework to unwind once the design has been built on it, and nothing else forces the per-input sourcing question up front.
- Enumerate behavior at: 0 inputs (empty), 1 input, empty (blank/null), max (large), error (invalid)
- **Boundary cases that describe existing code behavior MUST cite `file:line`.** Read the file, confirm the actual behavior, cite the line. Inference from memory is forbidden. See [references/think-flow-deep.md § think-step-3](references/think-flow-deep.md#think-step-3-design--boundary-cite--standards-incorrect) for why.
- **Enumerate standards made incorrect by this work.** Read the root `AGENTS.md` and every folder's `AGENTS.md` (and any other standing rule the repo keeps) for any statement that will no longer be true after the plan ships (new runtime in an enum, new path-of-use for a primitive, new integration name, retired file path). Each such statement MUST be amended in the same commit as the plan's work. Document the amendments in the Files-to-Change table.
- Identify risks in a `Risk | Mitigation` table
- **Place new code by purpose.** Apply root `AGENTS.md` § What lives where and `think-step-3.5-categorize` below: an `integrations/<product-name>/` folder wraps an external product, with `hosts:` declaring its address(es) (`integrations/README.md`); an `apps/<name>/` folder is repo-authored code named for what it IS or DOES, with `deploys-to:` (NOT `hosts:`) when host-bound (`apps/README.md`). This is a technical call; ask only if the intended outcome or permitted infrastructure is unclear.

### `think-step-3.6-row-split` — split the design into roadmap rows

Rows track whether a spec depends on another, so independent specs can run as
parallel sessions and the close of an implement run can print every
parallel-able spec command together.

After the Files-to-Change table is drafted, and before `/spec` is dispatched,
decide the rows this design becomes in `ROADMAP.md`:

- **A row is an outcome the user would notice** working — a page that behaves
  differently, a step they no longer take — never a single task, a batch of
  files or a site of a sweep. A sweep across many sites is one row with a
  per-site checklist in its `tasks.md`, unless a site's change is an outcome
  they would notice on its own. Problems a row's review or QA finds are part of
  that row (`.agents/skills/implement/SKILL.md` § findings-stay-in-row), never rows of
  their own. Apply [the build's follow-up rule](../implement/SKILL.md#not-built-and-the-improvements-row)
  to ideas beyond the spec. What not to do: a dependency-upgrade sweep planned as nine rows
  that grew to 25 as rows like "layout fixes from R4's QA" were added, each
  paying for its own plan, plan review, build and review rounds. The same test
  applies whenever a row is added later — by `/spec`'s ad-hoc route, a close,
  or any session: work inside an open row's outcome goes into that row's spec,
  and a new row needs a new outcome, named as that outcome.
- **One row** is the common case — a design that ships as one piece.
- **Several rows** when the tasks fall into groups that each ship on their own
  as an outcome the user would notice.
  A group that needs another group's output names that row in `Depends on`
  (`R4`, or `R4, R6`); groups with no such need have `—` and can run in
  parallel. A row that cannot start until another project's row is finished
  names it the same way, `<slug> <ID>` (`billing-migration R38`), never a
  made-up `blocked: until` date: the project reads blocked on it and turns
  ready on its own when that row lands.
  For each dependency, identify the concrete output the downstream row needs,
  such as the new permissions schema.
- **Design every row you can foresee, now.** A project's first session —
  and every plan lane — designs every row it can name and hands them all to
  `/spec` in one call, which writes one `specs/NNN-name/` per row so each can
  be started in its own `/implement` session the moment its Depends on is met.
  A row behind another row's build is designed now unless its design needs a
  result nobody has yet. Only such a row keeps Sub-spec `—`, and its row says
  what it waits for, so no plan lane opens before the result exists:
  - **another row's result** (its numbers, what it found): Depends on names
    that row. The row turns ready, and a plan lane opens for it, when that row
    lands.
  - **an outside result due on a known day** (an earnings report, a hold that
    ends on a set date): `blocked: until <date> <the result>`, set back to
    `planned` on that day.
  - **an outside result whose day is a guess** (a vendor's answer, a month of
    readings): `blocked: <date> <the result>`, a dated check that is never
    released on its own; once the result exists, the session that sees it sets
    the row `planned`, and past its date it reads lapsed until someone does.

  When a session stops part way, the rows whose specs were written keep them,
  and the rest are planned by the next plan lane or a typed
  `/project <slug> plan`.
- **Intent** is the user's outcome, not a proposed fix: the ROADMAP template's
  rules (`references/templates/ROADMAP.md`).
- **IDs**: `R` + (the highest existing numeric ID + 1), from `R1`. An ID is
  never reused or renumbered — specs, reports and commits cite it.
- **Work that is not a spec is still a row.** Use the [roadmap template](references/templates/ROADMAP.md)
  for a dated check. A manual step is a row with Sub-spec `manual`,
  which `/project` lists rather than plans. Adding one sets that step for a
  later session, so it does not hold this session's close; what does is
  `.agents/skills/close/references/auto-close-gate.md` precondition (iii). The table
  is the project's only list of outstanding work.

Which rows are ready, and what `next:` says, is not decided here: it is the
README template's derivation rule, applied by `close/scripts/roadmap.ts`.

### `think-step-3.5-categorize` — classify every proposed artifact

For each file in the Files-to-CREATE list, place it by the table in `AGENTS.md` § What lives where (and, for `apps/` against `integrations/`, the two folders' READMEs). Multiple rows may match; apply the most specific. Document each artifact's category as a "Category" column in the Files-to-Change table.

- Keep the most specific matching place as the category; a matching general
  place never overrides its specialization. If purpose remains unclear,
  resolve the intended behavior and reapply the table before choosing placement.
  Make the technical classification yourself; ask only about unclear intent,
  cost or permission.
  If equally specific places still tie, leave the artifact uncategorized — a gap
  in the layout — and resolve the design before machine review can pass.

SPECs with any uncategorized new artifact fail machine-review.

### `think-step-4-dispatch-spec` — hand the design to /spec

The design is complete (decisions settled, files mapped, boundary cases enumerated, artifacts categorized, rows split). In one call, hand `/spec` every designed row, its upstream row IDs and required outputs from the row split, and the decision ledger from goal alignment and the grill. It writes the ledger into spec.md's `## Clarifications`, which is also what `/spec-audit`'s spirit-check reads. `/project` does NOT write the SPEC itself — it dispatches `/spec`, which owns SPEC-writing, the machine review, and the auto-close. This is the terminal step of the think flow.

Dispatch `/spec` via the Skill tool. `/spec`:

1. Writes one `specs/NNN-name/` folder per row from `.agents/skills/spec/references/templates/`, writes the rows into `ROADMAP.md` (creating it from the template when absent), and re-derives the README's `next:`.
2. Dispatches `/spec-audit` on each folder (reviewer consensus + spirit-check on spec.md's Input, Clarifications and behavior contract plus plan.md's Simplest shape), folds findings, writes the `spec-audit:` line into plan.md.
3. Auto-invokes `/close` on clean completion (commit + push the specs), surfacing the `## SPEC Created` summary in the close output, with each ready row's `/implement <slug> <id>` in its own block for the user to run in a fresh session. The audited SPEC is revisable on the trunk, reviewed by the user in the fresh `/implement` session.

**HALT only** if `/spec` surfaces a hard stop (a held reviewer escalation or a spirit-check DRIFT the user must adjudicate), proposes a deferral, or its open-items sweep leaves a question for the user (auto-close gate precondition (iii)). Otherwise the think flow ENDS when `/spec` auto-closes; each ready row's `/implement` runs in a fresh session the user opens with the printed command. Nothing starts it automatically.

The think→do fresh-context boundary is preserved: `/spec`'s auto-close ends the session. `/implement <project-slug>` runs fresh — the argument is the PROJECT slug, never a sub-SPEC name or file path (`/implement`'s `setup-worktree.sh` validates the first token against `^[a-z][a-z0-9-]{0,63}$` and rejects paths/non-slugs). A specific row is `/implement <slug> <id>`, the ID lowercased (`r4`) so it passes that same regex; it is matched to the row case-insensitively.

`/spec-audit` writes its `spec-audit:` line into each folder's plan.md Constitution Check; it is a record, never a gate on a commit.

## Complete

Before reporting loose ends here or recommending a status in § Every SPEC
reported, compare every open roadmap row with the current README goal and the
agreed outcome. State which result still depends on each proposed blocker.
When asking how to proceed, use this comparison to recommend a disposition.
Apply edits only after the user chooses a path that calls for them.

- Keep a row open when its result is required for the agreed outcome or by
  another open row. When responsibility moves, point each affected
  `Depends on` entry to the receiving project's open row (`<slug> <ID>`).
  Leave otherwise-ready dependent rows `planned` so they become ready when
  the dependency clears. Name who owns the result and what would clear the wait.
- Mark finished work `done`. When a handoff satisfies the goal, close the row
  with the receiving owner and a reference to the handoff once no open row
  still needs the result.
- Close optional follow-up once the agreed outcome is delivered. Record the
  event that would justify reopening it. Ask the user only when the existing
  decisions leave it unclear whether the work is required.

For example, a finished checkout redesign can hand off its loyalty-points work
and close its second-currency follow-up until there is a decision to pursue it.

Two paths reach `status: completed`, and they differ in who decides:

1. **`/project complete <slug>` — the user asked for it.** Present summary +
   loose ends — every open roadmap row is one — then mark each `done` or
   `closed: <why>`, run `roadmap.ts <folder> --sync-next` (which derives
   `completed` once no row is open), and write the `## Outcome` section. A
   loose end the user still wants stays an open row, and the project stays
   open with it.
2. **`/close` § 2 — the last piece of work just landed.** The status is
   derived from the rows there, never asked about. See
   `.agents/skills/close/SKILL.md` § 2 — that section is the SSOT; do not
   restate its rules here.

A project reaching this skill already `completed` is a report-state, not a
re-close.

## Frontmatter Change

1. Update the relevant field(s) in project frontmatter (`priority`, `description`, `tags`). `status`, `next`, `blocked-on` and `monitoring-until` are derived from the rows: change a row (`roadmap.ts <folder> --set <ID> <status>`, or add one), then `roadmap.ts <folder> --sync-next`. "Blocked until <date>" is the row status `blocked: until YYYY-MM-DD <why>`; nothing sets it back to `planned` on its own — after the date, `/project triage blocked` lists it and `unblock` does.
2. A rewritten `description:` keeps its 60-character budget. `next:`, `blocked-on:` and `monitoring-until:` are never written here: `--sync-next` derives them from the rows, with the same budget, so word the row you change as ONE short human-facing sentence (the single immediate next action, what it is blocked on, the observation window) — never a multi-action backlog or status dump.
3. Leave the edit uncommitted and dispatch `/close` — it commits the frontmatter
   change along with anything else the session touched, in the session's ONE
   commit. A status flip is not worth its own commit, and committing here would
   mean a second one lands minutes later carrying the journal.

## Why a fresh context between think and do

The fresh-context boundary between think (`/project`) and do (`/implement`) keeps a session from defending its own plan mid-build — hours of drift before anyone notices (`references/think-flow-deep.md` § Separate implementation session). No hook enforces it, so the boundary rests on `/project` never building: every build is a fresh session the user opens with the printed `/implement <slug> <row>` command. Opening a new session costs nothing; `/clear` works too.

## Scripts

| Script | Purpose | Inputs → Output |
|---|---|---|
| [`scripts/render-index.ts`](scripts/render-index.ts) | Renders the index, the lapsed checks and the closing prompt in one call | none → finished markdown on stdout, pasted verbatim; `--json` → the project rows as JSON |
| [`scripts/parse-arg-mode.ts`](scripts/parse-arg-mode.ts) | Parse `$ARGUMENTS` into a mode tag | `[input]` → `mode: blank\|create\|existing-slug\|complete\|update\|triage` + `payload: [remainder]` + `lane: plan\|hands-on` after `<slug> <lane>` + `auto: yes` after `<slug> <lane> auto` |
| [`scripts/triage.ts`](scripts/triage.ts) | § Triage: one numbered table, finished markdown | `blocked\|monitored\|mine` → the table and the answer line |
| [`scripts/find-project.ts`](scripts/find-project.ts) | Resolve a slug to a project folder path; suggest nearest matches if not found | `[slug or domain/slug]` → `PATH:...`, `NOT_FOUND`, or `NOT_FOUND:nearest: ...` |
| [`scripts/detect-stage.ts`](scripts/detect-stage.ts) | Detect project stage from filesystem + frontmatter + ROADMAP rows | `[project-path]` → `stage: needs-planning\|manual-steps\|all-specs-reported\|taken\|ready-to-implement\|ready-to-close\|monitor\|blocked\|completed\|unknown` + active spec path (`specs/NNN-name/spec.md`) + spec/report counts + `next-row:` + `plan-row:` / `manual-row:` (the first free ready row of each kind, even behind a row to build) + `plan-rows:` (every free open row owed planning, whatever its Depends on) + `taken:` per holder of a ready row another open T3 thread holds (`close/scripts/rows-taken.ts`) + `roadmap-error:` when an active project's ROADMAP.md is missing or malformed + `spec-state-error:` (and `stage: unknown`) when `spec-state.ts` crashed + `behind-main:` when `origin/main` changed the project after the worktree was cut |
| [`scripts/check-staleness.ts`](scripts/check-staleness.ts) | Finds lapsed checks per § Lapsed checks. Without `--expired-only`, also scans for projects with no recent journal mention when the user asks what they might be forgetting | `--expired-only` \| `[days]` (default 14) → `EXPIRED:`, `NOWINDOW:`, `OVERDUE:`, `STALE:` lines |

Each has a `*.test.ts` beside it.

`render-index.ts` invokes `.agents/generators/project-index.generate.ts --compact`
and puts the Completed line below the lapsed checks. The blank line between each
heading and its table header is load-bearing: glued together they are one
paragraph, and common chat markdown renderers then show the table as literal
pipes. The render reads project READMEs and roadmaps from freshly fetched
`origin/main` with this worktree's edits overlaid, so it shows both recent
landings and local changes.

## Examples

### Example 1: blank invocation

User: `/project`

Actions:
1. `step-0-resolve-mode` → `parse-arg-mode.ts` returns `mode: blank`.
2. `step-0.5-render-index` → run `node --experimental-strip-types .agents/skills/project/scripts/render-index.ts` via Bash.
3. Paste the entire captured stdout into the assistant response as user-visible text, verbatim — index, lapsed-checks block and closing prompt are all already in it. Add nothing.

Output: the reply body contains the Active, Blocked and Monitoring tables, any
Lapsed block, the Completed count and the closing prompt, verbatim. If the reply
is shorter than the script's stdout, step 3 didn't happen.

### Example 2: existing slug, needs-planning stage

User: `/project checkout-retries`

Actions:
1. `step-0-resolve-mode` → `mode: existing-slug`, payload `checkout-retries`.
2. `step-1-stage-detect-and-route` → `find-project.ts checkout-retries` → `PATH:projects/web/2026-01-10_checkout-retries`.
3. `detect-stage.ts projects/web/2026-01-10_checkout-retries` → `stage: needs-planning`.
4. Run the think flow (step-0-goal-alignment first per Critical, then step-1-context-load → step-3.5-categorize → step-4-dispatch-spec, which hands off to `/spec`).

Output: `/spec` writes `projects/web/2026-01-10_checkout-retries/specs/001-{name}/` and its ROADMAP.md row, runs `/spec-audit` on the folder, and auto-closes (commit + push) with the `## SPEC Created` summary and the row's `/implement` command — unless a reviewer escalation or spirit DRIFT halts for the user. The session ends; the user runs `/implement` in a fresh session.

### Example 3: existing slug, ready-to-implement with a row to plan beside it

User: `/project sync-engine`

Actions:
1. `parse-arg-mode.ts` → `mode: existing-slug`.
2. `detect-stage.ts` → `stage: ready-to-implement`, next-row `R1`, plan-row `R3`, plan-rows `R3 R4` (R4 depends on R1), manual-row empty.
3. Print R1's command for a fresh session, then run one think flow for R3 and R4 together.

Output: "R1 is ready to build — run this in a fresh session:" with `/implement sync-engine r1` in its own block, then the goal-alignment turn for R3 and R4.

### Example 4: blocked project

User: `/project payments-migration`

Actions:
1-2. `mode: existing-slug`, resolve to `projects/web/2026-01-11_payments-migration`.
3. `detect-stage.ts` → `stage: blocked`.
4. Read `blocked-on:` from frontmatter. Report what's blocking. No further action.

Output: "Blocked on: the payment provider approving production API access. No action available until it lands."

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `parse-arg-mode.ts` returns `mode: create` for what looks like a slug | Slug has no hyphen (e.g., `test`) so the kebab heuristic doesn't fire | Use the full `domain/slug` form, or rename the project folder to a multi-word kebab slug |
| `detect-stage.ts` returns `stage: unknown` | README missing, status: frontmatter unrecognized, an active project with no `ROADMAP.md`, or a `roadmap-error:` line | Open the project's README.md and verify the frontmatter `status:` line uses one of: active, blocked, monitor, completed; for a `roadmap-error:`, create the missing `ROADMAP.md` from the template or fix the table it names |
| A ready row was built in the planning session | `/project` invoked `/implement` instead of printing its command | Stop; run the printed `/implement <slug> <row>` in a fresh session. Nothing refuses an in-context build, so § Critical is the only guard |
| Multi-SPEC project: wrong SPEC picked as active | `detect-stage.ts` uses `close/scripts/spec-state.ts`, which reads `spec-status:` from the spec's `report.md` frontmatter | Check the frontmatter and use the [implementation report rule](../implement/SKILL.md#phase-5--report-phase-5-report) to record the scope that passed |
| `stage: ready-to-close` on a project nobody is closing | A spec was reported complete but the close that should have flipped its row to `done` did not finish | Invoke `/close`; it flips the row and re-derives `next:` |
| `rows-taken-error:` on stderr | `close/scripts/rows-taken.ts` crashed | Routing goes on as if nothing were held; read the helper's own stderr note above the line |
| Goal-alignment skipped, went straight to context-load | Violates § Critical: `think-step-0` comes first | Stop and return to § `think-step-0-goal-alignment` for its opening question before continuing |

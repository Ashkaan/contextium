<!-- source: github/spec-kit templates/tasks-template.md @ v1.0.10, commit b5d97b41a3ad703800179eab0e711c1d7173422e -->
---

description: "Task list template for feature implementation"
---

# Tasks: [FEATURE NAME]

**Input**: Design documents from `/specs/[###-feature-name]/`

**Prerequisites**: plan.md (required), spec.md (required for user stories), research.md, data-model.md, contracts/

**Tests**: The examples below include test tasks. Tests are OPTIONAL - only include them if explicitly requested in the feature specification.

<!-- contextium: tests-required -->
**Contextium adaptation:** root AGENTS.md's What lives where and Skills (and
its Stack section, where the workbench keeps one) govern the filled task list. Replace upstream language/path examples with this
repo's actual structure. Upstream instructions to commit per task or deploy a
partial slice do not apply: use the producer's canonical close, with every
agreed class fix and acceptance task complete. A checkpoint validates progress;
it does not authorize leaving the agreed work unfinished. When filling this
template, replace the upstream Implementation Strategy and Notes sections with
the actual validation sequence and one final close for the agreed work. Do not
copy their per-task commit or partial-deployment steps into the produced task
list.

**Tests (contextium)**: REQUIRED, never optional — this overrides the line
above. Every new function gets a test task, and so do its error and boundary
cases; each test is observed RED before the code that makes it green, including
when the code came first, because a test that has never failed is not evidence.
Every spec carries its end-to-end checks in the `e2e-walk` block (below), code
or not. When the work calls a model, add an eval task too: a fixture
and a pass bar, re-run whenever the prompt changes. A check that would wait for
a scheduled run is written as "trigger it now" unless it needs something only
time produces — the rule is `.agents/skills/implement/SKILL.md` § Run it now,
don't wait for the schedule.

<!-- /contextium -->
<!-- contextium: live-walk -->
**Live walk**: a task that proves the work on a deployed surface names the
identity that runs it, resolved from the target's integration README and its
actual client before the spec is written, and it is one an agent holds — a
service token, an API key, a test account the session can use — never "signed
in as you in the browser", which hands you a step the session could have run.
Reuse an existing agent identity when that surface supports one, with the
documented headers and permissions. Do not copy one surface's probe identity
into another, or infer permission from technical access. A task names a
person's sign-in only when the access lookup proves no agent identity can
perform that step, and then it says so.

**E2E walk**: every spec declares the walk `/implement` runs before review in
one `e2e-walk` block, one step per line:
`<id> | command | <shell command that exits non-zero when the outcome is wrong>`
or `<id> | evidence | <what the capture must show>` (a screenshot or other file,
judged by eye). Each step runs through `e2e-record.ts`, which keeps its result
keyed on the source tree, and `validate.ts --phase report` refuses the build
while a declared step has no current passing record. The form and the record
are owned by `.agents/skills/implement/scripts/e2e-record.ts`. A step that needs
the change deployed is a live check instead. The fence's info string is the block's name; a `text` fence is read by nothing.

```e2e-walk
board-loads | command | P=$(curl -fsS http://127.0.0.1:8787/board) && grep -q 'Open deals' <<<"$P"
board-phone | evidence | the board at 390 px shows four tiles, none cut off
```

**Live checks**: a spec that changes something deployed declares the checks
only the deployed thing can answer in one `live-checks` block, one per line —
`<id> | <target> | command | <shell command>` (the close runs it) or
`<id> | <target> | evidence | <what the capture must show>` (judged by eye and
recorded with a file). `<target>` is `workbench` (the repo holding the spec) or
`repo:<owner>/<name>` (another repo this close lands in), either followed by
`@<environment>` when the repo deploys to more than one GitHub environment
(`workbench@docs`). A check answers when asked: something that has to happen
outside first (a ticket, real traffic, a market move) is a dated watch row, not
a live check (`.agents/skills/implement/SKILL.md` § Run it now). The close holds until
each passes on what is live; the form's owner is
`.agents/skills/close/scripts/live-checks.ts`. A check that creates a test item
where people work names removing it as part of the check (same section). Write
the resolved command in the produced spec's `live-checks` fence; there is no
generic command to copy before checking the target's identity. An eyes-only
entry looks like this (this example carries no `live-checks` info string and
creates no owed check):

```text
hero | repo:example-org/marketing-site | evidence | the home page hero shows the new headline
```

<!-- /contextium -->
**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (e.g., US1, US2, US3)
- Include exact file paths in descriptions

<!-- contextium: task-lines -->
**Task lines (contextium)**: each line is one implementation task, in
dependency order — the exact path, `CREATE` or `UPDATE`, then what to do. Where a
pattern is mirrored or a check proves the task, indent them under the line:
`Mirror: <file:line>` and `Validate: <command>`. `[P]` keeps spec-kit's meaning.

<!-- /contextium -->
## Path Conventions

- **Single project**: `src/`, `tests/` at repository root
- **Web app**: `backend/src/`, `frontend/src/`
- **Mobile**: `api/src/`, `ios/src/` or `android/src/`
- Paths shown below assume single project - adjust based on plan.md structure

<!--
  ============================================================================
  IMPORTANT: The tasks below are SAMPLE TASKS for illustration purposes only.

  The __SPECKIT_COMMAND_TASKS__ command MUST replace these with actual tasks based on:
  - User stories from spec.md (with their priorities P1, P2, P3...)
  - Feature requirements from plan.md
  - Entities from data-model.md
  - Endpoints from contracts/

  Tasks MUST be organized by user story so each story can be:
  - Implemented independently
  - Tested independently
  - Delivered as an MVP increment

  DO NOT keep these sample tasks in the generated tasks.md file.
  ============================================================================
-->

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Project initialization and basic structure

- [ ] T001 Create project structure per implementation plan
- [ ] T002 Initialize [language] project with [framework] dependencies
- [ ] T003 [P] Configure linting and formatting tools

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core infrastructure that MUST be complete before ANY user story can be implemented

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

Examples of foundational tasks (adjust based on your project):

- [ ] T004 Setup database schema and migrations framework
- [ ] T005 [P] Implement authentication/authorization framework
- [ ] T006 [P] Setup API routing and middleware structure
- [ ] T007 Create base models/entities that all stories depend on
- [ ] T008 Configure error handling and logging infrastructure
- [ ] T009 Setup environment configuration management

**Checkpoint**: Foundation ready - user story implementation can now begin in parallel

---

## Phase 3: User Story 1 - [Title] (Priority: P1) 🎯 MVP

**Goal**: [Brief description of what this story delivers]

**Independent Test**: [How to verify this story works on its own]

### Tests for User Story 1 (OPTIONAL - only if tests requested) ⚠️

<!-- contextium: tests-required -->
Required here, not optional — see the Tests note at the top.

<!-- /contextium -->
> **NOTE: Write these tests FIRST, ensure they FAIL before implementation**

- [ ] T010 [P] [US1] Contract test for [endpoint] in tests/contract/test_[name].py
- [ ] T011 [P] [US1] Integration test for [user journey] in tests/integration/test_[name].py

### Implementation for User Story 1

- [ ] T012 [P] [US1] Create [Entity1] model in src/models/[entity1].py
- [ ] T013 [P] [US1] Create [Entity2] model in src/models/[entity2].py
- [ ] T014 [US1] Implement [Service] in src/services/[service].py (depends on T012, T013)
- [ ] T015 [US1] Implement [endpoint/feature] in src/[location]/[file].py
- [ ] T016 [US1] Add validation and error handling
- [ ] T017 [US1] Add logging for user story 1 operations

**Checkpoint**: At this point, User Story 1 should be fully functional and testable independently

---

## Phase 4: User Story 2 - [Title] (Priority: P2)

**Goal**: [Brief description of what this story delivers]

**Independent Test**: [How to verify this story works on its own]

### Tests for User Story 2 (OPTIONAL - only if tests requested) ⚠️

<!-- contextium: tests-required -->
Required here, not optional — see the Tests note at the top.

<!-- /contextium -->
- [ ] T018 [P] [US2] Contract test for [endpoint] in tests/contract/test_[name].py
- [ ] T019 [P] [US2] Integration test for [user journey] in tests/integration/test_[name].py

### Implementation for User Story 2

- [ ] T020 [P] [US2] Create [Entity] model in src/models/[entity].py
- [ ] T021 [US2] Implement [Service] in src/services/[service].py
- [ ] T022 [US2] Implement [endpoint/feature] in src/[location]/[file].py
- [ ] T023 [US2] Integrate with User Story 1 components (if needed)

**Checkpoint**: At this point, User Stories 1 AND 2 should both work independently

---

## Phase 5: User Story 3 - [Title] (Priority: P3)

**Goal**: [Brief description of what this story delivers]

**Independent Test**: [How to verify this story works on its own]

### Tests for User Story 3 (OPTIONAL - only if tests requested) ⚠️

<!-- contextium: tests-required -->
Required here, not optional — see the Tests note at the top.

<!-- /contextium -->
- [ ] T024 [P] [US3] Contract test for [endpoint] in tests/contract/test_[name].py
- [ ] T025 [P] [US3] Integration test for [user journey] in tests/integration/test_[name].py

### Implementation for User Story 3

- [ ] T026 [P] [US3] Create [Entity] model in src/models/[entity].py
- [ ] T027 [US3] Implement [Service] in src/services/[service].py
- [ ] T028 [US3] Implement [endpoint/feature] in src/[location]/[file].py

**Checkpoint**: All user stories should now be independently functional

---

[Add more user story phases as needed, following the same pattern]

---

## Phase N: Polish & Cross-Cutting Concerns

**Purpose**: Improvements that affect multiple user stories

- [ ] TXXX [P] Documentation updates in docs/
- [ ] TXXX Code cleanup and refactoring
- [ ] TXXX Performance optimization across all stories
- [ ] TXXX [P] Additional unit tests (if requested) in tests/unit/
- [ ] TXXX Security hardening
- [ ] TXXX Run quickstart.md validation

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies - can start immediately
- **Foundational (Phase 2)**: Depends on Setup completion - BLOCKS all user stories
- **User Stories (Phase 3+)**: All depend on Foundational phase completion
  - User stories can then proceed in parallel (if staffed)
  - Or sequentially in priority order (P1 → P2 → P3)
- **Polish (Final Phase)**: Depends on all desired user stories being complete

### User Story Dependencies

- **User Story 1 (P1)**: Can start after Foundational (Phase 2) - No dependencies on other stories
- **User Story 2 (P2)**: Can start after Foundational (Phase 2) - May integrate with US1 but should be independently testable
- **User Story 3 (P3)**: Can start after Foundational (Phase 2) - May integrate with US1/US2 but should be independently testable

### Within Each User Story

- Tests (if included) MUST be written and FAIL before implementation
- Models before services
- Services before endpoints
- Core implementation before integration
- Story complete before moving to next priority

### Parallel Opportunities

- All Setup tasks marked [P] can run in parallel
- All Foundational tasks marked [P] can run in parallel (within Phase 2)
- Once Foundational phase completes, all user stories can start in parallel (if team capacity allows)
- All tests for a user story marked [P] can run in parallel
- Models within a story marked [P] can run in parallel
- Different user stories can be worked on in parallel by different team members

---

## Parallel Example: User Story 1

```bash
# Launch all tests for User Story 1 together (if tests requested):
Task: "Contract test for [endpoint] in tests/contract/test_[name].py"
Task: "Integration test for [user journey] in tests/integration/test_[name].py"

# Launch all models for User Story 1 together:
Task: "Create [Entity1] model in src/models/[entity1].py"
Task: "Create [Entity2] model in src/models/[entity2].py"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1: Setup
2. Complete Phase 2: Foundational (CRITICAL - blocks all stories)
3. Complete Phase 3: User Story 1
4. **STOP and VALIDATE**: Test User Story 1 independently
5. Deploy/demo if ready

### Incremental Delivery

1. Complete Setup + Foundational → Foundation ready
2. Add User Story 1 → Test independently → Deploy/Demo (MVP!)
3. Add User Story 2 → Test independently → Deploy/Demo
4. Add User Story 3 → Test independently → Deploy/Demo
5. Each story adds value without breaking previous stories

### Parallel Team Strategy

With multiple developers:

1. Team completes Setup + Foundational together
2. Once Foundational is done:
   - Developer A: User Story 1
   - Developer B: User Story 2
   - Developer C: User Story 3
3. Stories complete and integrate independently

---

## Notes

- [P] tasks = different files, no dependencies
- [Story] label maps task to specific user story for traceability
- Each user story should be independently completable and testable
- Verify tests fail before implementing
- Commit after each task or logical group
- Stop at any checkpoint to validate story independently
- Avoid: vague tasks, same file conflicts, cross-story dependencies that break independence

<!-- source: github/spec-kit docs/concepts/spec-of-specs.md, § The roadmap artifact, the fenced minimal template @ v1.0.10, commit b5d97b41a3ad703800179eab0e711c1d7173422e -->
# Roadmap: <epic name>

<One or two sentences: what the epic is and why it is being decomposed.>

**Status legend**: planned · in-progress · done

| ID | Sub-feature | Intent | Scope boundary | Depends on | Status | Sub-spec |
|----|-------------|--------|----------------|-----------|--------|----------|
| R1 | <name>      | <one line> | <in / deferred> | —      | planned | — |
| R2 | <name>      | <one line> | <in / deferred> | R1     | planned | — |
| R3 | <name>      | <one line> | <in / deferred> | R1     | planned | — |
<!-- contextium: rules -->

**Rules (contextium).**

- A row's `Intent` states what the user asked for, in their words where they gave them. A fix an agent proposed — the next attempt, a mechanism, a check — goes in the spec or `research.md`, never the row: the next session reads the row as the user's goal, and goal alignment would put an implementer's next attempt back to the user as if they had asked for it.
- Keep the `ID` column immutable once a sub-spec references it — spec-kit's own rule, from the page this template is copied out of.
- `Sub-spec` holds the spec's folder, `specs/NNN-name/`; `manual` for a step no spec is ever written for — a message, a call, a decision, a console click; or `—` before a spec exists. `/project` plans a ready `—` row and only lists a ready `manual` one.
- `done` means that folder's `report.md` says `spec-status: complete`.
- Three Status values beyond the legend: `blocked: <what>`, `absorbed by <ID>` and `closed: <why>` — a row finished without being done (superseded, dropped, or shipped with no report), the why saying which. A dated check is `blocked: <date> <what>`. When it only confirms that finished work holds up, set its Scope boundary to `Verification only` or start it with `Verification only:`; any other dated row is a result the project still needs, and keeps it `blocked`, never `monitor`. A wait with an end date is `blocked: until <date> <why>`, set back to `planned` once that date passes (nothing does it on its own: `/project triage blocked` lists it). An undated `blocked:` row waits on someone or something.
- `Depends on` may name another project's row as `<slug> <ID>` (`R4, billing-migration R38`): the row, and the project, read `blocked` on it until that row is finished, then ready, with no recheck date to invent.
- Outstanding work that is not a spec is still a row: a standalone check uses Sub-spec `—`, a manual step uses Sub-spec `manual`, and one that cannot be done before a date (a vendor's maintenance freeze, a quarterly release window) is `blocked: until <date> <why>`. This table is the project's only list of outstanding work. Which rows a close may add or change is `.agents/skills/close/references/auto-close-gate.md` precondition (iii).
- An improvements row uses Sub-feature `Improvements found building R<k>`, Depends on `R<k>`, and a Scope boundary naming the selected ideas. Follow `.agents/skills/implement/SKILL.md` § Not built, and the improvements row before creating one. It is approved by the rule that creates it, so it plans and builds without a new goal approval, and it never spawns another.
- Which row is ready, and how the README's `status:` and `next:` are derived from the rows, is written once in the README template's derivation rule (`README.md` beside this file). A project is never complete while a row is open.

<!-- /contextium -->

---
name: author
description: Scaffolds a skill, hook, agent or output style that passes the repo's checks; use when authoring or compressing one.
allowed-tools: Bash Read Edit Write
metadata:
  peers: ".agents/skills/author/references/skill.md .agents/skills/author/references/hook.md .agents/skills/author/references/agent.md .agents/skills/author/references/output-style.md .agents/skills/author/scripts/scaffold.ts .agents/skills/author/scripts/verify.ts .agents/agents/ai-layer-reviewer.md .agents/skills/review/policy-review.ts"
---

# /author — Unified AI-Layer Artifact Scaffolder

One skill, four branches. `/author <type> [name]` scaffolds a conforming
artifact that already passes the repo's format checks, then runs that
check as a backstop. AI judgment is confined to CONTENT (filling a skeleton),
never STRUCTURE (the scaffold is deterministic). Per-branch detail lives in
`references/<type>.md` — loaded on demand (progressive disclosure), not inlined.

`<type>` ∈ {`skill`, `hook`, `agent`, `output-style`}. The flow is uniform
across all four; the type only changes which template, which questions, and
which backstop.

| Type | Branch doc | What scaffold writes | verify backstop |
|---|---|---|---|
| skill | [references/skill.md](references/skill.md) | `.agents/skills/<name>/SKILL.md` | `.agents/checks/check-skills.ts` (the published Agent Skills validator + `AGENTS.md § Skill shape`) |
| hook | [references/hook.md](references/hook.md) | `.agents/hooks/<name>.ts` (or `.agents/checks/<name>.ts` + its test) | parses as TypeScript + no `process.exit` (`shellcheck` + safe-mode for a hand-written bash hook) |
| agent | [references/agent.md](references/agent.md) | `.agents/agents/<name>.md` | frontmatter fields (SSOT in agent.md) |
| output-style | [references/output-style.md](references/output-style.md) | `.agents/output-styles/<name>.md` | documented-field check (unknown key, `description`, `keep-coding-instructions`) |

## The four principles (enforced, not advised)

Every artifact `/author` emits must satisfy four principles from the original ask. They are **deterministic `verify.ts` gates**, so a violation fails the check — it is not left to judgment. Sourced from Anthropic docs ([skills](https://code.claude.com/docs/en/skills), [sub-agents](https://code.claude.com/docs/en/sub-agents), [hooks](https://code.claude.com/docs/en/hooks)).

| Principle | How it's enforced |
|---|---|
| Anthropic best practices | `verify.ts` delegates skill conformance to `.agents/checks/check-skills.ts`; the format contract is root `AGENTS.md` § Skill shape. Other branches validate their documented fields and tool scope. |
| Low token usage | `verify.ts` checks the skill description's length cap (root `AGENTS.md` § Skill shape) and third-person wording. The one-sentence description check applies to skills, agents and output styles; a skill body has no length cap. |
| High determinism | `scaffold.ts` emits correct-by-construction (right hook shape + exit code per placement); every type has a non-zero-on-violation backstop; skill branch's determinism inventory pushes data steps to `scripts/` |
| Low context usage | `verify.ts` checks `references/` for second-hop Markdown links. Put only invocation-needed judgment in the body, with detail loaded on demand. |

## parse-type

Read `<type>` from the first argument.

- No type arg → list the four valid types (one line each, from the table above) and prompt which; halt.
- Unknown type (e.g. `/author command`) → reject, list the four valid types; halt. No scaffold is written.
- Valid type, no name → continue to resolve-shape; the name is prompted at scaffold time (an empty name is the "no name" boundary → prompt, not reject).
Then open the matching `references/<type>.md` — it carries the branch's questions and the scaffold→fill→verify→register checklist.

## resolve-shape

Choose the structure from the job: root `AGENTS.md` § Standards makes technical calls yours. Ask only when the intended experience, scope, permission or cost remains unclear; use numbered options with the recommendation first.

- **skill** — skill-vs-agent (session history → skill; fresh context → agent) + gated-step-graph-or-single-body + **a determinism inventory of every step** (data → `scripts/`, judgment → body prose). The skill branch's Step 2.5 turns each DATA step into a script + paired test; prose-describing a deterministic step is the failure that makes skills non-deterministic.
- **hook** — which of the 9 categories + firing surface (PreToolUse/PostToolUse vs a check, which is a close gate when it must block).
- **agent** — confirm it's an agent not a skill.
- **output-style** — `keep-coding-instructions` true or false (it defaults to FALSE, which strips Claude Code's software-engineering instructions), and whether the style must bind subagents (it does NOT by default — that needs a `SubagentStart` hook in `.agents/hooks/`).

Halt if the shape cannot be resolved — the artifact is not yet well-scoped.
Model assignment is its own step (`model-assignment`, below), not part of shape.

Before moving a rule out of startup instructions, name the existing step, trigger or pointer that loads its destination before the governed action, and check every session type it currently covers. If that path is missing or narrower, retain the uncovered instruction at startup; a document's existence is not coverage.

## activation-fields

Claude Code exposes activation and permission as **frontmatter fields**, and a
field the harness already owns MUST NOT be reimplemented as body prose.
Field list read first-hand from
[code.claude.com/docs/en/skills](https://code.claude.com/docs/en/skills).

The table below is the **skill** branch. The other three shapes are not silent
skips — state which line applies and move on:

- **agent** — Claude Code recognizes no activation fields on an agent
  (`name`, `description`, `model`, `tools`, `color` only). Its `description` is
  the whole trigger, `tools:` is its permission surface (already gated at
  `verify`), and `model:` is set by `model-assignment`. Nothing to decide here.
- **output-style** — `keep-coding-instructions` and subagent reach are decided
  at `resolve-shape`; there is no other field.
- **hook** — activation is its matcher in each harness's hook manifest, wired at `register`.

Decide each row. **Where the answer is not obvious from what the artifact does,
ask as a numbered list in the reply, recommendation first — do not guess a default and do not skip the field silently.**
Batch the uncertain rows into ONE question set, then record every answer so
`fill` writes it.

| Field | Set it when | Ask when |
|---|---|---|
| trigger text in `description` | always — the description says what the skill does AND when to fire it, trigger phrases included, since a skill file has no separate trigger field (Agent Skills spec). Where the skill fires on words that don't resemble its job ("make this sound less AI" → the voice check), those words go in the description | the trigger set isn't obvious from the job |
| `disable-model-invocation: true` in the frontmatter plus `agents/openai.yaml` (Codex's copy of the switch) — the exact shape is `AGENTS.md § Skill shape`, and `check-skills.ts` refuses one without the other | only the user should fire it (spend, outbound, deploy). The model then never sees the skill on any harness, and the user can still type it | **ALWAYS.** This is the one setting that stops a skill firing on its own, so it is never inferred — not from "the user always types it by name anyway," a guess that has mis-planned a migration before. The user names the skill or it stays listed |
| `allowed-tools` | the skill's own commands would otherwise prompt the user every run; one space-separated string | the grant would widen beyond what the skill itself runs |
| `metadata.peers` | always — the references, scripts and dispatched skills/agents the body loads, as one space-separated string | — |

A skill that needs a field the spec does not carry — a path scope, a forked
context, a hidden-from-the-menu flag, a model or effort override — is a
decision to put to the user, because the file cannot carry it and the check
refuses it; say which harness setting would do the job instead.
`argument-hint` is gone with the rest: it was a TUI autocomplete nicety with no
behaviour behind it.

## model-assignment

Only for an artifact that does LLM work — any agent, or a skill/hook that
prompts a model. Skip it otherwise and say so.

The model is read from the policy, never chosen here. Name the artifact's
work-type and
read its assigned chain:

```bash
jq -r '.rows | keys | join(", ")' .agents/skills/review/policy.json   # the work-types
jq -r '.rows["<task-kind>"]' .agents/skills/review/policy.json        # the chain
```

Three outcomes:

| The row's primary vendor | What to do |
|---|---|
| claude | Keep `model: inherit` in the native Claude agent file. In T3, explicitly select the policy's Claude chain when dispatching; the file cannot change a Codex or Grok parent's provider. |
| codex / grok | An agent CANNOT honor it — the `model:` field takes only `inherit` or a Claude id. The dispatching skill MUST route the assigned work through `.agents/skills/review/policy-review.ts <task-kind> <artifact> <brief>`, using the agent only for the repo-context half a one-shot CLI call cannot do. |
| no row fits | Legitimate. Every row describes one-shot prompt-in/answer-out work; multi-turn tool-driven agents (repo exploration) have no row by design. Say which rows you considered and why none applies. MUST NOT invent a row or force a bad fit. |

Record the outcome so `fill` can wire it. Authoring a reviewer agent with
`model: inherit` when its row says Codex, and calling it done, is the
divergence this step exists to prevent.

The table describes native Claude agent metadata. In T3, the actual execution
provider/model is selected by the delegation call that starts the subagent and
the policy row; `model: inherit` in a file does not select a different provider for a
Codex or Grok parent. Preserve that policy selection in the delegated task.
A policy row the table routes through `policy-review.ts` is a program call: the
dispatching thread runs it in its own shell, and only the repo-context half is
a delegate.

## scaffold

Run the deterministic emitter:

```bash
node --experimental-strip-types .agents/skills/author/scripts/scaffold.ts <type> <name> [placement]
```

It validates the type + kebab name, computes the surface path, refuses on collision (never overwrites, never normalizes), and copies the template with `{{name}}` substituted. `placement` is hook-only (default → `.agents/hooks/<name>.ts`; `checks` → `.agents/checks/<name>.ts` plus `<name>.test.ts` beside it).

## fill

Fill the scaffold's `TODO` placeholders — the only AI-judgment step. Follow the branch doc's fill checklist (description load-bearing, fields resolved, gates declared, body contract met).

## design-review

Every branch. `verify` proves the artifact is well-FORMED; this gate asks
whether the design is WRONG, which no format check can see. A conforming skill
that never fires, dispatches nothing, or describes a deterministic step in
prose passes every linter and fails in production. For an output style, whose
body is in the system prompt on every turn, the brief also carries every clause
the rewrite dropped from the original, so the reviewer rules on each drop.

**Two reviewers, because they see different things.** The model is assigned by
the review policy table (`.agents/skills/review/policy.json`), not chosen here:

1. **Policy-assigned adversary** — write the attack brief to a temp file
   (the angles table in `.agents/agents/ai-layer-reviewer.md` is the SSOT for
   what to attack), then:

   ```bash
   POLICY_CHAIN_AUTHOR_THREAD_ID="<writing thread id>" POLICY_CHAIN_AUTHOR_VENDORS="<all writer providers>" \
   node --experimental-strip-types .agents/skills/review/policy-review.ts adversarial-review <artifact-path> <brief-file>
   ```

   Run it from this thread's shell and wait for that process
   (`.agents/skills/review/SKILL.md` § Where things are found); no child runs it. First
   supply verified original authors as that section says.
   The script excludes those providers from its policy chain. An unavailable
   adversary (exit 3: no vendor but the author answered) is not replaced by the
   context reviewer below; report it as such.
   Parse findings by
   line-anchored grep (`^\[must-fix\]`, `^\[should-fix\]`, `^\[nit\]`).

2. **Policy-selected repo-context reviewer** — the `ai-layer-reviewer` job,
   on the model the policy picks, never one inherited from this thread. This is the
   repo-context read — the reviewer can grep for overlapping artifacts and read
   the branch docs, which a one-shot CLI call cannot. Before every launch, the
   first and each design re-check:

   1. Establish the writer set: every provider that wrote the artifact or any
      fix to it, verified as
      [`.agents/skills/review/SKILL.md` § Where things are found](../review/SKILL.md#where-things-are-found)
      reads original authors, whichever thread runs `/author`. In T3 that is
      the writing thread's T3 record plus every thread or child that wrote a
      fix. A writer set that cannot be verified leaves this pass incomplete
      before any selection.
   2. Read the ordered `rows.adversarial-review.chain` in
      `.agents/skills/review/policy.json`. Select the first provider outside
      the writer set that the harness can start with repository access. With
      none, take the writer's own provider and report the pass as
      `fresh context, NOT independent`.
      Use the slot's model selection, or the provider's default if its
      `tracks` is empty.
   3. Launch that provider and model in a fresh context with access to this
      checkout. The task is the body of
      `.agents/agents/ai-layer-reviewer.md` (below its frontmatter),
      then `{type, path, intent}` and NOTHING else. Omit the design rationale
      so the reviewer can assess the artifact independently.
   4. A usable verdict follows that body's Output Contract: its
      `# ai-layer-reviewer:` heading and a `findings:` list giving each finding
      one of its verdicts, or `findings: []` for a clean artifact.

   Missing provenance, no slot the harness can start, a failed or cancelled
   reviewer, or no usable verdict leaves this pass incomplete. Report the failing
   step and its diagnostic and stop before `verify`.

Act on every `must-fix` / `fix-now`, `should-fix` and `nit` before the branch
completes; `speculative`
and `out-of-scope` need no action. Zero findings is a valid
result — do not pad. Re-run after
fixes only if a fix changed the design (not for typos), each pass with every
fixer's provider added to its writer set; stop the loop when a
round mostly re-opens ground an earlier round already touched, and in no case
past round 4. No user question.

`on_fail: halt` — no clean verdict, no completion; only an adversary that
exited 3 may be missing, and neither pass stands in for the other. Every repo-context launch carries the reviewer's
body in its task, so a new or edited `ai-layer-reviewer` needs no agent
registry reload, and a general-purpose launch takes the same selection.

## verify

Run the type's conformance backstop; it MUST exit 0 before the branch completes:

```bash
node --experimental-strip-types .agents/skills/author/scripts/verify.ts <type> <path>
```

On failure, fix at the source and re-run — never override, never exclude.

After verify passes, the skill branch runs the skill once on a real input and records it ([references/skill.md](references/skill.md) Step 4.5).

`verify.ts hook` WARNs (non-blocking) when no hook manifest names a top-level hook (Claude Code `~/.claude/settings.json`, Codex `~/.codex/hooks.json`, Antigravity `.agents/hooks.json`). It says nothing about what fires a check under `.agents/checks/`: a check that must block, and meets the admission rule in [references/hook.md](references/hook.md) Step 5, is a close gate in `.agents/skills/close/scripts/land.ts`. `/author` writes the check and its test.

## register

Meaningful for exactly one type — **hook** — because hooks are the only artifact that needs explicit wiring to fire:

- **skill** — none; auto-discovered from `.agents/skills/<name>/SKILL.md`.
- **hook** — a PreToolUse/PostToolUse hook is wired per [references/hook.md](references/hook.md) Step 5: a matcher block in each harness's hook manifest, its command running the workbench's copy by absolute path; `verify.ts hook` WARNs (non-blocking) while none names it. A check under `.agents/checks/` is not wired here: one that must block, and meets the admission rule there, becomes a close gate in `.agents/skills/close/scripts/land.ts`.
- **agent** — none; auto-discovered from `.agents/agents/<name>.md` through the `~/.claude/agents` home link.
- **output-style** — NOT auto-selected by existing. To make it the default set `outputStyle` in `.agents/claude-user-settings.json` (`~/.claude/settings.json`, the user default; never `.agents/hooks/claude-hooks.json`); to carry it into subagents add the agent types to the fail-closed allowlist of a `SubagentStart` hook in `.agents/hooks/`.

## Examples

### Example 1 — `/author skill weekly-digest`

`parse-type` → skill. `resolve-shape` chooses skill-vs-agent (session-stateful → skill) + gated-or-simple (no gates → single-body). `scaffold` writes `.agents/skills/weekly-digest/SKILL.md` from the template. `fill` completes the description (what + when) + `metadata.peers` + body. `verify` runs `check-skills.ts` → exit 0. `register` is a no-op (auto-discovered). Done.

### Example 2 — unknown type

`/author command foo` → `parse-type` rejects: "unknown type `command` — valid types: skill, hook, agent, output-style." Halt; nothing written.

## Troubleshooting

| Failure | Cause | Fix |
|---|---|---|
| `scaffold.ts` exits 2 "unknown type" | `<type>` not in the four | Use skill\|hook\|agent\|output-style. |
| `scaffold.ts` exits 1 "invalid name" | name not kebab `^[a-z][a-z0-9-]*$` | Rename to kebab-case; names are rejected, never normalized. |
| `scaffold.ts` exits 1 "exists" | artifact already at the surface path | Pick a new name — never overwrites. |
| `verify.ts` non-zero | conformance backstop failed | Read the stderr, fix at source, re-run. Never exclude. |
| `verify.ts hook` WARNs "not wired" | no hook manifest names a top-level hook | Wire it per references/hook.md Step 5, or accept that it will never fire. |
| A check under `.agents/checks/` never runs | no close gate calls it | Often right: a close keeps a check only when it meets the admission rule in references/hook.md Step 5. One that qualifies becomes a gate in `.agents/skills/close/scripts/land.ts` with a change predicate. Otherwise say where it is documented that it runs by hand, or delete it when it guards nothing. |

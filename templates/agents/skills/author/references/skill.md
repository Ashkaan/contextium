# /author skill — branch flow

Scaffolds `.agents/skills/<name>/SKILL.md` from `references/templates/skill.template.md`,
then fills the placeholders. Skills are auto-discovered by directory presence —
there is no register step.

Governing shape: `AGENTS.md § Skill shape`; the skill-vs-agent
tiebreaker is session history (skill) versus fresh context (agent).

## Step 1 — resolve shape

Resolve the structure and determinism inventory before scaffolding, using the parent skill's question boundary:

| Question | Why it matters |
|---|---|
| Skill or agent? | A skill needs session history (orchestration, user-facing slash command, commit/push, editing on session state). If the work benefits from FRESH context (adversarial review, cold-reader analysis, isolated investigation), it is an agent — use `/author agent` instead. |
| Gated, or single-body? | If the skill has gates (a question, a halt, a shell check, an agent/skill dispatch), each gate is a named body section stating its check and what happens on failure; the body IS the step graph (the frontmatter carries none). Simple skills are one body. |
| Which steps are deterministic? | Enumerate every step. For each, apply the data-vs-judgment test: a lookup, computation, format/shape check, grep, fixed transform, or validation is DATA → it becomes a `scripts/<name>.ts`. Only classification, synthesis, design choice, or generation stays in the body as AI judgment. A skill that describes a deterministic step in prose instead of calling a script is the failure this skill exists to prevent. |

## Step 2 — scaffold

```bash
node --experimental-strip-types .agents/skills/author/scripts/scaffold.ts skill <name>
```

Writes `.agents/skills/<name>/SKILL.md` with `{{name}}` substituted. Refuses if the directory already exists (never overwrites). A non-kebab name is rejected with the `^[a-z][a-z0-9-]*$` convention; an empty name is the "no name" boundary — prompt for one.

## Step 2.5 — extract deterministic steps to scripts/ (hard checklist)

Before filling prose, act on the determinism inventory from Step 1. This is the step whose omission made past skills non-deterministic — do NOT skip it.

- For EACH step the inventory marked DATA, write `.agents/skills/<name>/scripts/<step>.ts` (TypeScript: bash only where `AGENTS.md` § Standards → Scripts are TypeScript keeps it) with a one-line contract comment, and a paired `<step>.test.ts` that runs it as a program, with the 0/1/empty/max/error boundary rows. Mirror `.agents/skills/author/scripts/scaffold.ts` for shape.
- The SKILL.md body step then INVOKES the script (`node --experimental-strip-types .agents/skills/<name>/scripts/<step>.ts ...`) — it MUST NOT re-describe the deterministic logic in prose. The script is the SSOT.
- Add each script to `metadata.peers`.
- Only steps that survive the data-vs-judgment test as genuine JUDGMENT stay as prose body sections. If the inventory found zero deterministic steps, say so explicitly — a single-body judgment-only skill is legitimate, but "I didn't look" is not.
- Carve-out: a script whose only caller is this skill AND that is session-safe (pure / read-mostly, no host or infra mutation) lives in `scripts/`; anything that mutates infrastructure or must outlive the session is an app, not a skill script.

## Step 3 — fill

Fill every `TODO` in the scaffold — this is the only AI-judgment step:

- The frontmatter is the Agent Skills specification's six keys, plus `disable-model-invocation: true` on a skill only the user types, and nothing else; `AGENTS.md § Skill shape` is the one statement of the shape, the `metadata.peers` key, the `state/` convention and the body standard — read it, do not restate it here.
- `description:` is the **invocation trigger**, not a label — the model reads it to decide when to fire the skill. Write it in **third person** ("Scaffolds…", not "I scaffold…"); state WHAT it does AND WHEN to use it, trigger phrases included, and never how it works, in one sentence within the length cap `AGENTS.md § Skill shape` states and `check-skills.ts` enforces. There is no separate trigger field.
- Whether only the user may fire the skill: `disable-model-invocation: true` plus `agents/openai.yaml`, in the shape `AGENTS.md § Skill shape` gives — the activation-fields step in SKILL.md is the SSOT for when.
- `allowed-tools:` (one space-separated string) when the skill's own commands would otherwise prompt every run; remove the field otherwise.
- `metadata:` → `peers:` lists, as one space-separated string, the co-located files the skill loads (references, scripts, dispatched agents/skills).
- **Live data uses the program from Step 2.5.** Invoke it in the shared skill body
  and base the judgment on its output. Do not substitute a harness-specific
  inline-execution syntax for that invocation without proving it runs on every
  harness that reads the shared skill.
- The body has no length limit; the standard is deterministic where possible (scripts in `scripts/`), concise and effective. Detail that loads only on demand goes in `references/<topic>.md`, one level deep from SKILL.md.

## Step 4 — verify

```bash
node --experimental-strip-types .agents/skills/author/scripts/verify.ts skill .agents/skills/<name>/SKILL.md
```

Delegates to `.agents/checks/check-skills.ts` — the published Agent Skills validator plus the local rules `AGENTS.md § Skill shape` states — then checks the description for first person and the references for depth. MUST exit 0 before the branch completes. Fix at source.

## Step 4.5 — run it once

Run the new or changed skill once on a real input, the way the user will use it:
its scripts on real data, not a fixture, and a skill whose job is an outward
act (a send, a post, a payment) through its preview or dry run, or up to the
step before the act. Read what comes back. Then write its `skill-run:` line
under the journal entry's **Findings** (`.agents/skills/close/references/journal-entry.md`
§ Findings); the close's journal check refuses a changed skill without one (F14).

## Step 5 — register

None. Skills are auto-discovered from `.agents/skills/<name>/SKILL.md` (every harness reaches it through its home link). Done after verify passes.

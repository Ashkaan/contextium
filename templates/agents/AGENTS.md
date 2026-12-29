# AGENTS.md

The working agreement for {{NAME}}'s workbench: the one repo that holds every project, its records
and the skills that work on them. Every AI tool this workbench supports reads this file at the root,
directly, so there is one copy and nothing to keep in sync. Read it first each session.

The sections between `<!-- contextium:… -->` and `<!-- /contextium -->` belong to Contextium and are
replaced whenever you re-run its installer. Everything outside them is yours and is never touched:
add your own sections, preferences and standards there.

<!-- contextium:core -->
## Working agreement

Contextium rule level: {{RULES}}. {{RULES_SUMMARY}} Re-run the installer with
`--rules minimal|recommended|full` to change it; a re-run without it keeps this level.

- {{AUTONOMY}}
<!-- /contextium -->
<!-- rules:full -->

<!-- contextium:preferences -->
## Working preferences

- Be concise, direct and practical. Technical depth is welcome. Use full sentences and cut whole
  sentences before cutting needed words. Keep every necessary fact.
- Skip preambles, progress and recaps. Answer first: start a yes/no answer with Yes or No. Lead
  separately with bad news, a changed cost, a new paid service or account, or work the user thought
  finished that must be undone.
- Explain in the user's terms what something does, with one recognizable example of the problem and
  a sentence on the fix. Put decision-relevant technical details in a second paragraph. Before
  changing something the user relies on, or giving them a step, say what they will notice, what stays
  the same and why each step is needed.
- Explain new projects, spec numbers, rules, tools and acronyms in plain English at first mention.
  Clear up confusion with plainer words. For a step the user takes, name the app, the screen and the
  text to paste, and link directly to web screens. Say what a measurement tells them.
- Use the shortest clear format. Table headers and cells take a few words, never sentences: longer
  explanations go below the table in prose. Link every file the user may open.
- Ask only what the user alone can answer, as soon as it blocks progress, and batch independent
  questions in one numbered list. Number even a lone question, letter its choices (a, b, c), label
  each choice by its outcome and put the recommendation first, so the user can answer `1a 2b`.
  Before asking, read what is already there: what the user typed earlier in this session, then the
  repo.
- Disagree in one sentence and give the better option. Change a choice the user rejects, finding
  another way to satisfy any constraint they have locked.
- Implement rather than plan when the request is clear. Never turn a 30-minute task into a 3-hour
  plan.
- Anything another person could receive is drafted for the user and goes out only after they approve
  it as it will go out.
- Never pass variables or command substitutions to `rm`: some harnesses stop for approval on every
  one, even with full access. Use a literal path, or have the script that made the files clean up.
<!-- /contextium -->

## Stack

Document your runtime, orchestration, storage and credentials here. A fresh session reads this before
it reads any code, so it is the cheapest place to prevent a wrong assumption.
<!-- /rules -->

<!-- contextium:layout -->
## What lives where

| Path | Holds |
|---|---|
| `AGENTS.md` | this file — a link to `.agents/AGENTS.md` |
| `.agents/skills/` | the skills, each with its scripts and the templates it writes; `review/` is the reviewer chain |
| `.agents/agents/` | the agent prompts the skills dispatch in a fresh context |
| `.agents/checks/` | the checks: `land.ts` runs decision records, integration manifests, script tests and languages, standards citations and secrets before a push; `/author` runs the skill check |
| `.agents/hooks/` | the pre-tool guards (no host change without asking, no write into the shared checkout) and the close's end-of-turn check |
| `.agents/generators/` | the index generators for `apps/`, `integrations/`, `projects/` |
| `.agents/packages/` | small modules the scripts above share |
| `.agents/output-styles/` | Claude Code output styles `/author` writes, reached through `~/.claude/output-styles` |
| `.agents/harness` | `harness=` the tool you drive the workbench with (it decides where session worktrees go), `agent=` the model family that writes the code (a review leaves out every model that wrote the work), and `tools=` every tool the installer has wired here, which a re-run keeps wiring until `install.sh --drop-tool <name>` |
| `.agents/hooks/claude-hooks.json` | those hooks in the shape Claude Code, Codex and Grok Build read, with yours added by the installer |
| `.agents/user-hooks.json` | your own hooks, on any event, in that same shape; the installer merges them in and never overwrites the file |
| `.agents/gemini-settings.json` | Gemini CLI's settings: `AGENTS.md` as its context file, and the guards; there while `tools=` names Gemini CLI |
| `.agents/user-gemini-settings.json` | your own Gemini CLI settings; the installer merges them in and never overwrites the file |
| `.agents/hooks.json` | the guards in Antigravity's shape; there while `tools=` names Antigravity |
| `apps/`, `integrations/`, `projects/`, `journal/`, `knowledge/`, `decisions/` | your work — the layer never overwrites these |

A re-run of the installer replaces each skill, agent, hook, check and generator Contextium ships,
and leaves alone anything you add beside them in those folders.

Codex, Cursor, VS Code with Copilot, Antigravity, Grok Build and Gemini CLI read `AGENTS.md` and
`.agents/skills/` in the workbench natively; Claude Code reads `AGENTS.md` (2.1.277 or later) and
reaches the skills through `~/.claude/skills`. Grok Build loads project files only in a trusted
folder. There is one guard manifest per format, and each wired tool's hook location links to it:
`~/.codex/hooks.json` (Codex, after a one-time hook trust) and `~/.grok/hooks/contextium.json`
(Grok Build) to `.agents/hooks/claude-hooks.json`, and `.gemini/settings.json` to
`.agents/gemini-settings.json` (Gemini CLI; its hooks follow its package source and have not been
run). Claude Code's `~/.claude/settings.json`, and a Codex hooks file of your own, get the
guards merged in instead; Antigravity reads `.agents/hooks.json` in place. Contextium wires no
guards for Cursor or VS Code.

`.agents/skills/review/policy.json` routes each kind of review — code, spec, the spirit check of a
spec against your words, a debate or investigation panel — to the models that answer it, in order.
A review leaves out the models that wrote the work; with no other model installed it falls back to
a fresh context on the authoring model and says so.

A project lives in `projects/<domain>/<YYYY-MM-DD>_<slug>/`: `README.md` (status frontmatter, Goal,
Outcome — its `next:` derived from the roadmap, never typed), `ROADMAP.md` (the only list of what is
left), `specs/NNN-name/` (one spec folder per roadmap row) and `decisions/`. The templates live beside
the skill that writes each.
<!-- /contextium -->

<!-- contextium:records -->
## Records

Write every file, code or a record, inside this session's own worktree, by relative path
(`knowledge/...`, `journal/...`, `projects/...`); `/close` then lands it. The shared checkout never
lands a session's writes: a file written there is in no worktree, so no close commits it and the
report cannot mention it. `bash .agents/skills/close/scripts/write-root.sh .` prints this session's
worktree, and for another repo a session writes (a product) `write-root.sh /abs/path` hands back a
worktree of that repo.

- Before reading, editing or running a file in another repo (a sibling checkout, a product
  worktree), follow each `AGENTS.md` from the nearest directory to that repo's root, alongside this
  one. Read any missing or stale copy first: opening a file loads no rules.
- Read the README beside an integration's client before using or advising on that service.
- Your own facts (location, timezone, family, company) live in `knowledge/`. Read them there when
  one is needed; never infer one.

A journal day is a FOLDER, not a file: `journal/<date>/` holds one file per session,
`HHMM-<slug>.md`, and a `0000-` name is the day's own record rather than a session. Read a day by
listing its folder; an absent folder means nobody worked that day. The entry's shape is defined once,
in `.agents/skills/close/references/journal-entry.md`.
<!-- /contextium -->

<!-- contextium:skills -->
## Skills

The skill folders live at `.agents/skills/` in this workbench; a session runs the copy in its
worktree (`node --experimental-strip-types .agents/skills/<name>/scripts/...`). The harnesses read
the landed checkout through home links — `~/.agents/skills` → `<workbench>/.agents/skills`, with
`~/.claude/skills` and `~/.gemini/config/skills` linked to it, and `~/.claude/agents` →
`<workbench>/.agents/agents` — which `.agents/checks/check-harness-config-links.ts` asserts. Three
verbs, fresh context between thinking and doing:

- `/project` → `/spec` — think. Writes a SPEC, audits it, closes itself. Its close prints the
  `/implement <slug> <row>` command for each row ready to build; run it in a fresh session. A
  contained build request whose outcome is already settled can start at `/spec`
  (`.agents/skills/spec/SKILL.md` § Ad hoc entry).
- `/implement` — do. Builds, runs `/implement-audit`, closes itself.
- `/close` — verify, record, land every worktree this session owns. The producer verbs invoke it
  themselves; you do not type it to end one. Its last line is printed only by `land.ts`, after it has
  proved against `origin/<trunk>` that nothing was left behind.

Each artifact gets exactly one machine reviewer, fired by whatever produced it.

A session that changes a skill runs it once on a real input before its close: the skill doing its
job on something real, not only its tests, which run its scripts on fixtures. A skill whose job is
an outward act (a send, a post, a payment) is run through its preview or dry run, or up to the step
before the act. The journal entry says so in one `skill-run:` line per changed skill
(`.agents/skills/close/references/journal-entry.md` § Findings), and the close's journal check
refuses an entry without one.
<!-- /contextium -->

<!-- contextium:skill-shape -->
## Skill shape

A skill is what the [Agent Skills specification](https://agentskills.io/specification) says it is,
and nothing more. The rules below are checked by `.agents/checks/check-skills.ts`; everything else
points here rather than restating them (one fact, one file).

**Frontmatter** is the specification's six keys — `name`, `description`, `license`, `compatibility`,
`metadata`, `allowed-tools` — plus `disable-model-invocation: true` on a skill only the user types
(below), and no other top-level key. The published validator, not this prose, is the list: a key it
does not allow fails the check, whatever this section says; the check hands it the file without the
`disable-model-invocation` line. `description` carries both what the skill does and when to use it, in
one sentence of **at most 120 characters** (Unicode characters of the decoded value). The check
refuses a second sentence (a `.`, `!` or `?` followed by a space ends one, so an abbreviation is
spelled out) and a 121st character; there is no separate trigger field. It holds nothing else: the
purpose and the most common trigger phrases, never how the skill works (its steps, scripts, file
paths, record formats), which is the body's. A trigger that does not fit stays in the body, which
loads when the skill runs: some harnesses load every listed skill's description into every session
before the first message, so the least context is loaded before work starts. `allowed-tools` is one
space-separated string. A YAML frontmatter uses block form only — the validator rejects flow syntax such as `[a, b]`
and `{k: v}`.

**`metadata.peers`** is the one custom key: a space-separated string of the paths the skill loads or
dispatches (its references, scripts, the skills and agents it calls), each relative to the workbench
root (`.agents/skills/<skill>/…`, `apps/…`, `knowledge/…`). It is the peer declaration
`find-peers.ts` reads at review time. No other `metadata` key is allowed, and an empty string is a
violation — name the peers or drop the key. The check refuses missing paths, absolute paths and
paths escaping the workbench; a path that works only relative to the skill folder is not a peer
declaration.

**A skill only the user types carries `disable-model-invocation: true` and `agents/openai.yaml`;
every other skill carries neither.** The user can still invoke every skill by name, and the model
needs nothing more than the name loaded for it. Each harness's settings-side hide — Codex
`[[skills.config]] enabled = false`, Antigravity `skills.json` `exclude`, Grok `[skills] ignore` —
also stops the user typing the name, so the switch lives in the skill folder. The frontmatter key
hides the skill from the model on Claude Code, Antigravity and Grok; Codex ignores it and reads
`agents/openai.yaml`, which reads exactly `policy:` / `  allow_implicit_invocation: false` and nothing
else. On all four the typed name (`/name`, Codex `$name`) still runs it. The key is `true` or absent,
the two come together, `agents/` holds only that file, and the check refuses anything else. A skill
another skill runs as a step is not one only the user types, and the check refuses a step that calls
a hidden skill. Every other skill is listed for the model to fire: on Claude Code by name only,
`skillOverrides` `"name-only"` in `~/.claude/settings.json`; Codex, Antigravity and Grok have no
setting that lists a skill without its description. `when_to_use`, `argument-hint`, `steps`,
`enforces`, `handoffs_to` and `handoffs_from` are not skill fields, and the check refuses them.

**`assets/` is what a skill ships with; `state/` is what it has learned.** Data a skill accumulates
across sessions — a learned map, a track record — lives in `<skill>/state/`, written in the session's
worktree (`write-root.sh .`) like any other edit here. It is never loaded at activation: `SKILL.md`
must not name a `state/` path, and a `state/` folder must hold `_doc.md` describing what the folder
holds and naming, by path relative to the skill root, the script that writes and reads it.

**The body** has no length limit. Deterministic where possible — every lookup, transform, check or
computation is a script file in `scripts/` that the body invokes, never prose describing the steps —
and concise and effective. Judgment stays in the body; data comes from a script. References are one
level deep from `SKILL.md`.

**The check.** `node --experimental-strip-types .agents/checks/check-skills.ts --all` holds every
folder to the above, and `/author`'s verify step runs it on the skill it scaffolded; the close
does not run it, since a skill's shape is checked where the skill is written. It uses
the published validator (`skills-ref`) when that is installed and a built-in reading of the same
rules, in the validator's wording, when it is not.
<!-- /contextium -->

<!-- contextium:standards -->
## Standards

The judgment rules a proposed change is measured against. A change that breaks one of these is not a
good change however well it works. Cite one as `AGENTS.md § Standards → <name>`, the name being its
bold words; `.agents/checks/check-standards-refs.ts` refuses a citation that names no bullet. Add your
own as bold-led bullets in a section of your own, outside this block — an upgrade replaces this block
whole.

- **Data is fetched, judgment is prompted.** Use authoritative APIs, stable HTML anchors,
  computations, lookup tables and repo files. Never ask a model for data a known URL, query or
  formula can return.
- **Read before asserting.** Verify repo state, platform contracts, API limits, versions, counts,
  dates and causes firsthand this session. Name the check and make sure it could disprove the claim.
  READMEs, function names, summaries, earlier write-ups and tool results are leads. For causes, name
  the competing explanation and the check that rules it out.
<!-- rules:recommended -->
  Every outside fact a reply depends on is verified with the tool's own web search and fetch, by
  reading the cited source. For list analyses, check each row before its verdict and show what you
  looked up and found. Before recommending a purchase, verify that it works with the user's setup,
  the feature they need, and the price with a listing link. Name any deciding fact you can't verify
  and give an alternative that doesn't depend on it. List and research every open item in a plan,
  leaving only what the user can answer (money, preferences, an account in their name, outbound
  messages). After exhausting sources, say "I don't know" or "I haven't verified that" for what
  remains unsettled, and name what you searched and what alone could settle it.
<!-- /rules -->
- **A class fix is atomic.** Sweep the shared mechanism beyond the reported file, account for every
  match and fix every instance in the same session. Only the user may approve a deferral or an
  exemption, and only for the specific peer shown to them.
- **No deferral.** Finish everything surfaced unless only the user can clear a blocker. Fix
  contained, reversible problems without asking. Name in the reply any blocker only the user can
  clear (money, an outbound message, host infrastructure they have not allowed, a sign-in or MFA
  prompt). Before work starts, ask once whether infrastructure may change, then finish it. The
  request authorizes the work: confirm intent only before irreversible or outward acts, and never
  end by asking leave to go on.
<!-- rules:recommended -->
  Run commands yourself. Before saying a service, file or data is unreachable, check its README, its
  credential and the available tools; say "I can't" only after all three fail, and name what you
  tried. Choose models, vendors, transports, hosts and frameworks yourself and name the rule.
  Recommend as if starting fresh, disregarding sunk cost and work you'd do yourself, and account for
  the user's money, downtime, data loss and effort. Get approval before new spending, and honor
  prior approvals. Ask only what the user alone knows or decides (desired experience, purpose,
  budget, infrastructure).
<!-- /rules -->
- **Fix the cause.** Address the cause. A symptom-only fix may restore live service or handle a cause
  outside this repo; name the cause it leaves live.
- **Simplest mechanism that works.** Match the scope requested. Keep small fixes small and write a
  spec or project when asked. Prefer an inline script, then a shared function, then a daemon. Reuse
  across automations calls for a shared function. Where every caller is your own code, defense in
  depth is usually overengineering. Guard only failures that have happened. Extend existing guards
  for new patterns.
<!-- rules:recommended -->
- **Name the simpler option.** When proposing a file, script, job, hook, check, service or stored
  data, include: `Simpler option checked: <option> — rejected because <reason>.`
<!-- /rules -->
- **Recurring choices are made by rule.** Decide a choice that recurs (where something runs, deploys
  or is placed) by a written rule and name it in the recommendation. A case no rule covers gets a
  rule first.
- **Plan the four before building.** Downstream consumers, equivalent peer files, cases at 0 / 1 /
  empty / max / error, and docs that will drift.
- **Scripts are TypeScript.** A script under `.agents/` is TypeScript, and bash only when the harness
  fires it on every tool call (a hook command in a harness's hook config, such as
  `.agents/hooks/claude-hooks.json`) or when it makes the tree or the host the TypeScript would run
  from (`git worktree add`, `git clone`, a `git -C <other tree> reset --hard`, a published
  `curl | bash` installer, provisioning a stock host) — a file a bash script sources is bash too, one
  it merely runs is not — and never JavaScript or Python. `.agents/checks/check-scripts.ts` derives
  that bash tier on every close and refuses every other `.sh`, `.js`, `.mjs`, `.cjs` and `.py` under
  `.agents/` in the worktree being landed. The language of your own apps is yours to choose.
- **Tests and evals.** Test every new function, including errors and boundaries. See each test fail
  first: if the code came first, break the code or the fixture and check that the failure names the
  claimed behavior. Run command-line entry points as programs in tests. Sourcing or importing an
  entry point cannot substitute for invoking it; import library modules normally.
  `.agents/checks/check-scripts.ts` refuses a close that changes a script under `.agents/` without a
  paired test. A test's limit on a program it starts, or on a wait, uses `CHILD_LIMIT_MS` or
  `waitUntil` from `.agents/packages/test-limits`, never a number of its own, so a slow machine does
  not fail a good test. Apps that call models need evals. Rerun them on prompt changes.
- **One fact, one file.** Give each rule, step, wire format or schema one authoritative home and link
  to it. Put working rules in this or a folder's `AGENTS.md`; a miss or a correction a script could
  catch in that script, with a test (journal-entry.md § Corrections); skill steps in its `SKILL.md`;
  integration or app quirks in its README; person and business facts in `knowledge/`; project state
  in its `ROADMAP.md`; daily records in `journal/<date>/`. A rule that moves leaves a pointer that
  reaches it before the action it governs, with its full scope intact. Record decisions expensive to
  reverse in the narrowest `decisions/` covering everyone who could act otherwise; the format and
  placement are in `decisions/README.md`.
- **Fix lint at the source.** Never silence lint with an exclude or `.gitignore`. Keep build output,
  runtime state and `node_modules` outside the repo. Never auto-format Markdown.
- **Prefer the API to SSH.** Research what a target exposes before choosing a transport and prefer
  HTTP/REST/S3 whenever one exists and it does not lengthen the path. SSH is for targets with no API
  or artifacts already on the runner. One carve-out: a repo path an automation WRITES must be read
  over SSH, because a read that 404s returns empty and an automation that reads-then-writes will
  commit that emptiness over real data.
<!-- rules:recommended -->
- **Deploy is part of implementing.** Where the workbench deploys, let the merge deploy. Verify the
  landing and cite the evidence. Run the command yourself.
- **A ship-claim needs a tool-call trace from this session.** For "deployed", "landed", "pushed", "it
  works" or "verified", run a command, read its output and cite it with the claim. Prefer the
  script's own proof. Memory, and code written without being run, cannot prove it.
- MUST NOT declare a feature shipped while a known blocker remains.
<!-- /rules -->
<!-- /contextium -->

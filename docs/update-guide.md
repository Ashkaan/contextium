# Updating

A newer version of the template will ship better skills, refined standards, new checks, and fixes.
Pulling those in should never put your own work at risk. The installer is built around exactly that
split: it refreshes the methodology layer and leaves your data alone.

## Upgrading to v9.4.0: every code change gets a review, and the close repeats less work

Re-run the installer. One thing changes for you: the close now asks for an independent review of
every code change, where it used to ask only for work `/implement` built.

- **Small fixes are reviewed too.** A session that edits code without `/implement` runs
  `/implement-audit` over its change before the close lands it. Records (the journal, `knowledge/`,
  `decisions/`, a project's planning files) still need none. When you want a change landed without a
  review, the agent shows you what is unreviewed and offers a choice labelled "Land without review".
  Your pick is recorded with your name and the date.
- **The close re-runs only what a change reaches.** An edit after a pass, or a merge of your trunk,
  used to run every changed folder's tests again. Now a folder that passed keeps its result unless
  its own files changed, or code it imports or names did. A test
  that reads a file it neither imports nor names is not re-run by a change to that file alone.
- **A test that leaves files behind fails.** Each suite the close runs gets an empty temp folder.
  Anything still in it afterwards is named in the output, and the test has to clean up after itself.
- **The review loop has a written end.** After the final review, up to three closing rounds check
  only that the known bugs are fixed and that the fixes broke nothing. A new bug found that late is
  printed as `LATE:` and no longer holds the build, unless a repair caused it. A last fix can also be
  proved by a test that passes on it and fails with the reviewed code put back.
- **Builds record their end-to-end walk.** A spec's `tasks.md` lists the steps in an `e2e-walk`
  block, `/implement` runs each one through `e2e-record.ts`, and the report is refused while a step
  has no passing record on the code that ships. A spec without the block gets one when it is built.
- **`/spec` takes small requests directly.** A contained change whose outcome you have already
  settled can start at `/spec` and skip the longer planning conversation.
- **Corrections and changed skills are answered in the journal.** Each correction you made is
  followed by the check that now catches it, or the reason no check can. A session that changed a
  skill runs it once on a real input and says what came back. The close refuses an entry without
  these lines.
- **Skill descriptions are one sentence of at most 120 characters.** Some tools load every
  description into every session. `/author` holds the skills it writes to this; the close does not
  check yours, so a longer description keeps working.
- **Questions are checked against your latest rules.** Before a build asks you something, it reads
  the trunk's current rules and drops a question they already answer.
- **`/qa` walks slide decks and waits for slow pages.** A deck has every slide checked at projector
  and phone sizes. Lists that load as you scroll are drawn, a page is loaded again when the
  machine's network changes under it, and a build uses the packages its own lockfile names. Astro
  sites configured with `cloudflare.config.ts` are served too. Visual reviewers now answer
  `<filename> = <code>` for each picture, and one wrong character is accepted when it can only mean
  one picture.
- **`--after` builds moved.** `/qa --after` makes its worktrees in `~/.cache/workbench/qa-worktrees`
  instead of `/tmp/qa-worktrees`. Anything left in the old folder can be deleted.
- **In T3 Code, a landing stays inside the turn that reports it.** `land.ts` refuses to start when
  no turn of the thread is running, so a close can no longer finish with nobody told.
- **Reaching a web page.** `integrations/README.md` gained an order to work through when a site will
  not load. The installer never overwrites that file, so copy the section from the Contextium repo
  if you want it.

## Upgrading to v9.3.0: reviews judge each finding, and the close checks the merged tree once

Re-run the installer. Nothing of yours changes, and there is no step to take; review receipts saved
by earlier versions still read.

- **A fix round judges every open finding by name.** Each finding a review raises gets a short id,
  and the next round must say of each one whether it is fixed, disproved or still open, with what
  it read. A finding is closed only by that verdict: a round that leaves one out no longer closes it.
  When the fresh-context fallback reviews instead of an outside reviewer, a finding it does not
  report again counts as fixed, as before.
- **Fewer rounds, aimed at real bugs.** A build gets one first review and up to three repairs, each
  reviewed, with the third repair's review as the one final review. A must-fix or should-fix has to
  name what breaks and an input that breaks it. A finding judged open after two repairs in a row
  prints `STILL OPEN`, which tells the build to change its approach rather than patch again; it
  replaces the old `REPEAT SPOT` warning.
- **Ideas and other people's bugs no longer hold a build.** An improvement the spec did not ask for
  comes back as an `IDEA:` line, a problem in a file this change did not touch as `NOTED:` (unless
  the reviewer shows this change causes it), and a disproved finding as `DISPROVED:`. The build lists
  them in its report's `## Not built`, and its ideas become one improvements row on the roadmap, so
  nothing a review raised is lost.
- **Spec reviews run follow-up rounds.** After the first review, up to three follow-ups re-read the
  edited spec and mark each finding resolved or open, plus anything the edits broke. The fidelity
  check now reads exactly the sections it judges (the ask, clarifications, scenarios, requirements
  and simplest shape), cut by a script, and the spec template asks for the inputs the work must
  handle and what happens to anything else.
- **Claude Code can stand in for an excluded reviewer.** When the reviewer that wrote the change is
  excluded, a read-only Claude Code run (`claude --print`, Read/Grep/Glob only, your default model)
  can take its place. Spending past the round ceiling, or overriding the reviewer rule, now needs
  your own words quoted with your name and the date.
- **The close checks the merged tree once.** The decision-record, integration-manifest, script,
  secret and standards checks run after the trunk is merged, on the tree that will actually be
  pushed, and nothing is pushed until every repo has passed. A checker missing from your workbench is
  named in the output instead of stopping the close. The skill-shape check now runs where a skill is
  written (`/author`), not at every close.
- **The close waits for helpers, and a held close keeps its worktrees.** In T3 Code a close waits
  until every helper the thread started has reported back. A close held for its live checks keeps
  every worktree it used until the release, so a fix is made and reviewed where it belongs.
- **Questions can be asked at any point.** `end-of-turn.ts --pause "<question>"` works before a
  close as well as after or during a hold, and questions are numbered with lettered choices, so you
  answer `1a`. Grok Build is now covered by the end-of-turn check.
- **Pasted secrets are blanked.** Anything shaped like a key, token, password or sign-in code is
  replaced by `[redacted <kind>]` in what the close quotes from your chat.
- **QA covers emails and long pages.** An app that sends a designed email declares `qa:email`, and
  its QA is your look at a delivered copy, asked only when the email itself changed. Full-page shots
  now draw lists that scroll inside their own box, and QA's access headers go only to the site under
  test.
- **Overdue dated checks show up.** `/project` and its triage list each active project's dated check
  rows whose day has passed.
- **Works on stock macOS without `flock`.** The review record's lock falls back to a lock folder
  when `flock` is not installed.

## Upgrading to v9.2.1: the review loop stops asking, and fixes to the close

Re-run the installer. Nothing of yours changes, and there is no step to take.

- **The review loop runs up to ten rounds on its own.** A build no longer stops after four rounds to
  ask whether to review again; the ceiling is ten, a guard against a loop that never ends, and the
  last round's fixes still get one final review. When a reviewer flags the same place the last review
  left open, the driver prints `REPEAT SPOT: <file:line>`, and the build rewrites that piece as a
  whole instead of patching it again. `/spec-audit` runs its fidelity check once per run, in the
  same child as its first review.
- **A fix anywhere can close a review finding.** Each round of fixes is shown every finding still
  open, and a finding closes when that round finishes without raising it again, whichever file the
  fix touched. A round that failed, or was not shown the finding, leaves it open. The review no
  longer guesses which file a finding is about from its wording, which went wrong a new way each
  time (a name with a space, a second file cited later in the line).
- **The fallback reviewer gets the repeat-spot warning too.** When no outside reviewer is available
  and a fresh-context reviewer answers instead, a finding beside one the last review left open now
  prints `REPEAT SPOT` as well.
- **A change to shared code checks everything that reads it.** When a session changes only
  `integrations/` or `packages/`, the close verifies every app, integration and package that imports
  the change, through a package's index file and other shared modules in turn; after merging the
  trunk, each of those runs its own `check` on the merged tree.
- **That check finds importers it used to miss.** It reads `.astro`, `.vue` and `.svelte` files
  and dot folders such as an app's `.storybook/`, skipping only `.git` and installed-package
  folders, and follows an import with no extension to a `.js`, `.mjs` or `.cjs` file or index.
- **A document a page imports sends its app to `/qa`.** A Markdown file outside any web app, such as
  `packages/docs/README.md` rendered by a page, makes that app a QA target.
- **Live checks on a repo with more than one production environment.** When two production
  environments serve different commits, the close says it cannot tell which one a check reads until
  the target names one: `workbench@<environment>` or `repo:<owner>/<name>@<environment>`. Two
  successes stamped the same second are ordered by GitHub's status ids.
- **The end-of-turn check after a close in a session with no session id.** A session whose harness
  exports no id is checked against the close it just made, so a reply that leaves out the close's
  report is refused there too.
- **"Pending your approval" is a question.** A journal entry or report line that waits on "your
  approval" or "your answer" is refused like one that waits on you.
- **Verify logs stay apart.** Two repos with an app of the same name, in worktrees of the same folder
  name, each keep their own log.
- **Tests no longer load `node:sqlite` themselves.** Tests that build a T3 database fixture reach
  it through a child Node started with `--experimental-sqlite`, for the Node versions that allow it
  only behind that flag (checked with the module switched off on Node 26, not on those versions).

## Upgrading to v9.2.0: choose how much guidance AGENTS.md carries

Re-run the installer. Without `--rules`, your `AGENTS.md` keeps the guidance it already carried; one
thing outside it may need a step: a deploy poller of your own (below).

- **A rule level.** The installer asks how much of Contextium's guidance `AGENTS.md` carries:
  `minimal` (only what the installed skills, checks and guards rely on), `recommended` (plus the
  general engineering standards; the default for a new workbench) or `full` (plus working
  preferences for replies and a Stack section). `--rules <level>` answers without the question. It
  prints what the level holds, what it leaves out and the text of yours that stays before writing,
  and a re-run keeps the level. On this upgrade, unchanged v8/v9 working preferences become the full
  level's preferences block; edited ones stay yours, as written. `docs/architecture.md` § How much
  guidance: the rule level has the details.
- **The close waits for GitHub's checks on every push.** `/close` reads the checks GitHub runs on
  each push it makes, through the `gh` CLI, and fails when one fails; without `gh` it lands and says
  no push checks were read. `.agents/deployable-prefixes.json` and `.agents/deploy/await-deploy-run.sh`
  are no longer read: make your deploy a GitHub workflow, and the close waits on it.
- **Live checks.** A spec's `tasks.md` can declare checks only the deployed thing can answer (a
  `live-checks` block naming `workbench` or `repo:<owner>/<name>`); the close holds until each one
  has run against what is live: the production deployment GitHub most recently marked successful
  (after a rollback, the one rolled back to). A capture taken before a newer deployment lands is
  refused. Live checks, command and evidence alike, need a repo whose deploys GitHub records as
  production deployments: where nothing records which commit serves (a remote not on GitHub, or no
  successful production deployment), the close says it cannot tell and refuses every live check
  rather than guess from the trunk — a command that passes there may be probing the last healthy
  deploy. A repo without production deployments can still release, but cannot declare live checks.
- **The planning close prints the next step.** `/project` and `/spec` never build. Their close prints
  `/implement <slug> <row>` for each row ready to build, in its own block; run each in a fresh
  session. Under T3 Code, `/implement` refuses a row another open thread is already building.
- **An end-of-turn check after a close.** On Claude Code and Codex a Stop hook
  (`.agents/hooks/check-close-reached.sh`) refuses a reply after a close that leaves out the close's
  report, and every turn end of a session that closed and then changed something until it closes
  again; the second stop of a turn always passes. To ask you something after a close, the session
  records the question with `end-of-turn.ts --pause` and the close waits for your answer. The
  installer merges the hook into `~/.claude/settings.json` and the manifest Codex reads; start
  `codex` once and accept its hook-trust prompt for the new hook. Other tools are not checked.
- **Reviews remember what they checked.** A review leaves a receipt naming the content it covered;
  the close and a later audit reuse it only while that content is unchanged, and review only what
  moved. A review leaves out every model that wrote the work, which the calling skill names. With no
  other model installed, the fresh-context fallback is recorded as not independent, as before. A
  change too large for one review call can be reviewed in pieces over the same range; the pieces
  approve together once every changed file has been read.
- **`/project triage`** lists what is blocked, monitored or waiting on you, and `unblock` returns a
  `blocked: until` row to `planned`; nothing reopens one on its own.
- **`/qa`** checks for cut-off, covered and modal-trapped controls, captures touch-sized and
  lazy-loaded pages, serves a static build without Python, and keeps one server per run alive
  across restarts.
- **Checks.** `/close` runs the `*.test.ts` suites of an app, integration or product repo with no
  `package.json`, and names one with neither `unverified`. `check-scripts.ts` refuses a git file listing without `-z`; `check-skills.ts` refuses
  a `metadata.peers` path that does not exist and a step that runs a skill only you may start. The
  host guard refuses a kill by port (`fuser -k`, `lsof … | xargs kill`): stop a server by its process
  group instead.
- **What you need.** `gh`, signed in, for the push checks above; `npm i -g typescript@5
  web-tree-sitter tree-sitter-bash` for `/author`'s bash-hook check and the reviewer's caller map.

## Upgrading to v9.1.0: the guard on macOS, and one project layout

Re-run the installer. One thing in your data may need a step: a project with no `ROADMAP.md`.

- **The host-infra guard no longer blocks commands with non-ASCII characters on macOS.** A
  command with an em dash, arrow or curly quote outside quotes (`echo "x" # a — b`, a `cat`
  heredoc whose body has one) made macOS awk fail with `towc: multibyte conversion failure`.
  The guard then exited 2: Claude Code blocked the command, and Antigravity, which reads a JSON
  decision instead, let it through unchecked. The guard now tests each character without a
  regex, and its self-test carries non-ASCII cases. If you set `LC_CTYPE=C` in your settings to
  work around it, you can remove it.
- **One project layout.** A project is a `README.md` plus a `ROADMAP.md` whose rows point at
  `specs/NNN-name/` folders. Loose `*.spec.md` / `*.plan.md` files and `## Next Steps` lists
  are no longer read: a project without a `ROADMAP.md` reports `stage: unknown`, and `/close`
  will not complete it. Run `/project <slug>` on such a project to give it a roadmap.
- **`/close` sweeps before it closes on its own.** An automatic close (after `/spec`,
  `/implement` or `/implement-audit`) first checks that nothing the run surfaced is left open
  (a question, a follow-up, a failed step) and stops to ask if something is. A partial
  implementation report puts its roadmap row back to `planned`.
- **T3 Code 0.0.46 and later.** The close scripts read T3's new `statev2.sqlite` database, so a
  thread started after T3's upgrade is found again.
- **Roadmap rows can be manual.** A row whose Sub-spec is `manual` is a step for you, not a
  build; `/project` reports `manual-steps` when only manual rows are ready, and `/implement`
  has no spec to run for them.
- **Reviews.** `/review` is hidden from automatic invocation (only you start it), and
  when a review loop hits its round-4 ceiling, the last round's fixes still get one final
  review (`code-review.ts --final`) instead of shipping unreviewed.
- **Smaller fixes.** A dated quote inside a blockquote no longer counts as a decision's
  approval; `check-harness-config-links.ts --fix` replaces an empty folder with its link; the
  shared-checkout guard reads Grok Build's tool names.

## Upgrading to v9.0.2: local QA without a Cloudflare account

Re-run the installer; nothing in your data changes.

- `/qa`'s local sign-in for an app behind Cloudflare Access takes the token's issuer from the
  app's own `ACCESS_ISSUER` var in its wrangler config when it declares one, so a teammate with
  no Cloudflare account can serve and check the app locally. Without the var it still reads the
  account's Access organization, which needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- For an app with a `qa:seed` script (a masked sample of every database, say), a database with no
  migrations folder is reported as left to that seed rather than as starting empty, and the
  evidence label names the seed.

## Upgrading to v9.0.1: building in another repo, status from the roadmap

Re-run the installer; nothing in your data changes.

- `/implement` and `/implement-audit` say how to build a row whose code lives in another repo (a
  product you work on from this workbench): that repo gets its own worktree from `write-root.sh`,
  and every check and review takes it (`validate.ts --repo`, `CODEX_REVIEW_REPO`,
  `run-automated-checks.ts --repo-dir`). Before, they checked and reviewed this workbench's diff,
  which holds only the spec.
- With Claude Code or Gemini CLI, the shared-checkout guard no longer refuses writes into the
  session's own worktree under `.claude/worktrees/` or `.gemini/worktrees/`. Before, every write a
  session made there was refused as a write into the checkout.
- `.gitignore` gains `.agents/skills/synced/`: Claude Code syncs skills from your account into
  `~/.claude/skills/synced/`, which the home link puts in the workbench, where it left the
  checkout dirty and stopped `/close` from updating it.
- A project with a `ROADMAP.md` has its `status:` derived from its rows by `/close`
  (`roadmap.ts --derive`); to change what a project is, change a row.
- The close's script-language check judges the scripts under `.agents/` only; your own apps may be
  written in any language.

## Upgrading to v9.0.0: the scripts are TypeScript

Re-run the installer. Every script the layer ships is now TypeScript, run by Node 22.6 or later as
`node --experimental-strip-types <script>.ts`: the checks in `.agents/checks/`, the generators, and
the skills' scripts (`land.ts`, `roadmap.ts`, `validate.ts` and the rest). A few stay bash,
because a tool fires them as hooks or they make the worktree a session runs in: the two guards in
`.agents/hooks/` (with their `lib/`), and `write-root.sh`, `harness.sh`, `lock.sh` and
`setup-worktree.sh`. The helpers the TypeScript scripts share install to `.agents/packages/`, and
`.agents/package.json` marks the layer as ES modules so Node 22 does not warn on every run.

- Install Node 22.6 or later before you re-run. Without it the installer still lays the layer down,
  but it cannot run the check at the end, so it does not call the install ready; and it keeps every
  per-tool copy an earlier release generated, since it cannot regenerate one to compare it with.
- The `.sh` checks v8.0.1 installed in `.agents/checks/` are removed while they are still as it
  installed them. One you edited is kept and named; nothing runs it now, so carry your change over
  to its `.ts` successor and delete it.
- A command you had written down changes with the file name: the link check, for example, is now
  `node --experimental-strip-types .agents/checks/check-harness-config-links.ts`.
- A script of your own under `.agents/` still needs a test beside it, `.test.sh` or `.test.ts`.

## Upgrading to v8.0.1

Re-run the installer; nothing moves. Two things behave differently afterwards:

- `/close` now runs `.agents/checks/check-scripts.ts` before it commits. A script you add or change
  under `.agents/` must carry a test (`<name>.test.sh` or `.test.ts` beside it, or in a `tests/`
  folder), and the test must run the script rather than `source` or `import` it. Scripts Contextium
  shipped pass as long as you have not edited them; once you do, the script is yours, test included.
- With Gemini CLI wired, the installer adds the workbench to `~/.gemini/trustedFolders.json`, because
  Gemini reads `AGENTS.md` and runs the guards only in a trusted folder.

## Upgrading to v8.0.0

v8.0.0 makes the install your workbench: one git repo that holds every project, its records and the
skills that work on them. Everything shared now lives once, in `AGENTS.md` and `.agents/`, and reaches
each tool either directly or through a link in your home folder. There is no in-repo `.claude/`, no
`.githooks/`, and no generated copy per tool any more. Re-run the installer against your existing
repo and it migrates you. Nothing you wrote is deleted; the one thing overwritten is an edit you made
inside a skill Contextium ships, as in every earlier release (see Keeping your own skills, below).

The installer's default target is now `~/code/workbench`. If your repo lives somewhere else, pass its
path: `bash install.sh ~/code/my-project`.

### The first question is your tool

The installer now starts by asking which tool you drive the workbench with — T3 Code (recommended),
Claude Code, Codex, Cursor, VS Code with Copilot, Gemini CLI, Antigravity or Grok Build — and, for
T3 Code, which agent it runs. If the tool isn't installed it offers to install it, defaulting to no;
`--yes` never installs anything unless you add `--install-missing`. The answer is written to
`.agents/harness` as three lines: `harness=` decides where a new session worktree goes, `agent=` is
the model family that writes your code, which the reviewers leave out, and `tools=` lists every tool
wired in this workbench. A later run offers the recorded harness as the default.

`--harness` and `--agents` answer these without the prompt. The older `--tools "a b"` still works: its
first entry becomes the harness and each named tool is wired, and `--all-tools` now wires Claude
Code, Codex, Gemini CLI, Grok Build and Antigravity. `--hooks` and `--no-hooks` are accepted and
ignored.

A re-run never unwires a tool: it wires every tool on `tools=` plus any you name now. To stop wiring
one, pass `--drop-tool <name>` (repeatable). That removes it from `tools=`, and removes its file in
`.agents/` (`hooks.json` for Antigravity, `gemini-settings.json` and the `.gemini/settings.json` link
for Gemini CLI) only while the file is still as installed; a changed one is kept and named. The
drop it also undoes that tool's home wiring, touching only what points at this workbench or carries
Contextium's `: contextium;` mark: Grok Build's `~/.grok/hooks/contextium.json` link; Codex's
`~/.codex/hooks.json` link, or Contextium's entries in a hooks file of your own; Claude Code's merged
entries in `~/.claude/settings.json` and its three `~/.claude` links; Antigravity's
`~/.gemini/config/skills` link. A dropped tool stays dropped on later runs until you name it again.
A tool the same run names — the harness, and under T3 Code its agents — stays wired, so to drop
the tool you drive the workbench with, name a different `--harness` (or `--agents`) in that run.

### What moves

| v7 | v8 |
|---|---|
| `.agents/rules/*.md` | `AGENTS.md` § Standards, a fenced block the installer refreshes |
| `.agents/reviewers/` | `.agents/agents/` |
| `.agents/scripts/` (the review scripts) | `.agents/skills/review/`, with `policy.json` choosing the reviewer |
| `.githooks/` and `core.hooksPath` | `.agents/checks/`, run by `/close` before every commit it makes |
| `.claude/hooks/`, `.claude/settings.json` | two guards in `.agents/hooks/`, merged into `~/.claude/settings.json` and wired for Codex, Grok Build, Gemini CLI and Antigravity |
| `.claude/skills`, `.claude/agents` links | `~/.claude/skills` and `~/.claude/agents` in your home folder |
| `.claude/CLAUDE.md` | nothing: Claude Code 2.1.277 and later reads `AGENTS.md` itself |
| `GEMINI.md`, `.gemini/commands/` | `.gemini/settings.json`, a link to `.agents/gemini-settings.json`, which points Gemini CLI at `AGENTS.md` and carries the guards; made when Gemini CLI is wired |
| `.cursor/rules/contextium.mdc`, `.cursor/commands/`, `.github/copilot-instructions.md`, `.github/prompts/`, `.codex/skills` | nothing: those tools read `AGENTS.md` and `.agents/skills/` directly |
| `.claude/output-styles/` | `.agents/output-styles/`, reached through `~/.claude/output-styles`. It starts empty: the two styles v7 shipped are removed when unchanged, and `/author` writes new ones there |

Claude Code reads `AGENTS.md` only while no `CLAUDE.md` sits at or above the folder it started in. If
you keep a `CLAUDE.md` of your own, Claude Code reads that instead, so move what you need into
`AGENTS.md`. When Claude Code is wired, the installer warns if yours is older than 2.1.277; `claude
update` fixes it.

Test suites no longer ship into your workbench. The skills are copied without their `*.test.*` files
and their `tests/`, `fixtures/` and `evals/` folders, which stay in the Contextium repo.

The review scripts changed with the move. Code and spec reviews run on the Codex CLI, then the Grok
CLI, and skip whichever one is your `agent=`; `CONTEXTIUM_REVIEWER_CMD` no longer does anything. When
neither can answer, the review runs in a fresh-context agent of your own, as before, and its recorded
line now says `claude-fallback (fresh context, NOT independent)`. `/debate`
takes no options: it always runs three seats, and when a model is missing another argues its seat and
the synthesis says so.

Two skills are new: `/qa`, which screenshots and design-checks a web app you changed, and `/review`,
the folder of review scripts the other skills call. Roadmap rows replaced the old shard tables for
good: nothing writes a `## Shard Status` table any more, though the scripts still read one in an old
project.

### What the installer removes, and when it keeps a file

It removes what earlier versions installed only when it can prove the file is still theirs:

- A file in `.agents/rules/`, `.agents/reviewers/`, `.agents/scripts/`, `.githooks/`,
  `.claude/hooks/`, `.claude/output-styles/`, `.claude/settings.json` or `.claude/CLAUDE.md` goes
  only while it matches, byte for byte, a file that v6.0.0 or v7.0.0 shipped. The checksums are in
  `install-legacy.tsv` in the template.
- A generated copy — `GEMINI.md`, `.cursor/rules/contextium.mdc`, `.github/copilot-instructions.md`,
  a `.gemini/commands/*.toml` or `.github/prompts/*.prompt.md` — goes only when it carries the marker
  the old generator wrote.
- A link goes only when it still points where Contextium pointed it.
- `core.hooksPath` is unset only when it was `.githooks` and that folder is now gone.
- A folder goes only when this run emptied it.

Anything else is yours and stays, and the installer names it and says what to do. A rule file you
wrote or edited is kept in `.agents/rules/`: no tool loads that folder, so move each rule into
`AGENTS.md` as a standard, in a section outside the Contextium blocks, then delete the folder. A
`.claude/settings.json` you edited is kept, and the installer points out that it wires hooks from
`.claude/hooks/`, which v8 no longer ships. The one-line summary at
the end lists everything removed, a folder's files counted rather than listed.

### Your AGENTS.md

v8's `AGENTS.md` has two kinds of section. Your preferences and your Stack section are yours. The
rest — what lives where, records, skills, skill shape and the Standards — sit between
`<!-- contextium:<name> -->` and `<!-- /contextium -->`, and a re-run replaces those blocks and nothing
else.

From v9.2.0 the blocks also carry a rule level — how much guidance `AGENTS.md` holds, chosen with
`--rules minimal|recommended|full`. An upgrade without `--rules` keeps the guidance your file
already carried; `docs/architecture.md` § How much guidance: the rule level has the details.

On the upgrade itself the installer looks at the `.agents/AGENTS.md` you have:

- Unchanged from the v6 or v7 template: replaced whole, keeping your name and autonomy answer.
- Edited: kept, with the v8 blocks appended at the end and your original saved as
  `.agents/AGENTS.md.bak`. Delete the old sections the blocks replace — What lives where, The Loop,
  Memory, Enforcement, Principles — and keep yours.
- With `--force`: replaced by the fresh template, the old one saved as `.agents/AGENTS.md.bak`.

### Your home folder

The installer now writes outside the repo, and only these paths:

- Links: `~/.agents/skills` → `<workbench>/.agents/skills`, always; `~/.claude/skills` →
  `~/.agents/skills`, `~/.claude/agents` → `<workbench>/.agents/agents` and
  `~/.claude/output-styles` → `<workbench>/.agents/output-styles` when Claude Code is wired;
  `~/.gemini/config/skills` → `~/.agents/skills` when Antigravity is wired;
  `~/.grok/hooks/contextium.json` → `<workbench>/.agents/hooks/claude-hooks.json`
  when Grok Build is wired. A real folder or file already at one of those paths is moved aside to
  `<path>.pre-link` and named; nothing is deleted.
- `~/.claude/settings.json`: the guards are merged into its hooks with jq. If the file existed
  before, the first merge copies it to `settings.json.pre-contextium`; one the installer creates gets
  no backup. Your other settings and hooks stay, and
  a later run replaces only the entries Contextium made (each command starts with `: contextium;`). A
  file that isn't valid JSON is left alone and the installer says so.
- `~/.codex/hooks.json`, when Codex is wired: a link to `.agents/hooks/claude-hooks.json`, or the
  same merge when it is a file of your own. Codex runs the guards only after you accept its
  hook-trust prompt once.

Without jq the installer skips the merges and tells you. Your own hooks go in
`.agents/user-hooks.json`, in the Claude Code shape and for any hook event; every run adds them to
`.agents/hooks/claude-hooks.json`, so they reach every tool that file reaches, and never writes
`user-hooks.json` itself. A file that isn't valid JSON is skipped and said, and the last run's
manifest, with your entries in it, is kept when there is one.

Inside the workbench, when Gemini CLI is wired, `.gemini/settings.json` becomes a link to
`.agents/gemini-settings.json`. A settings file of your own already there is moved to
`.agents/user-gemini-settings.json`, and every run merges it into `.agents/gemini-settings.json`, so it
stays in force. (If `.agents/user-gemini-settings.json` already exists, the file is moved aside to
`.gemini/settings.json.pre-link` instead, and the installer asks you to merge it by hand.) Gemini CLI
loads that file — `AGENTS.md`, the skills and the guards — only in a trusted folder, so wiring Gemini CLI
also adds the workbench to `~/.gemini/trustedFolders.json`, keeping every folder already there, and
`--drop-tool gemini` takes back that entry if the installer added it. `--skip-trust` does not load the
settings; `GEMINI_CLI_TRUST_WORKSPACE=true` does.

### Sessions now land themselves

Every session works in its own git worktree, and `/close` lands it: it runs the checks, commits,
merges your trunk, pushes, and proves against a fresh fetch that the work is on the remote. Two
sessions that finished different rows of one project land without a conflict: `/close` merges
`ROADMAP.md` row by row and re-derives `next:` afterwards.

`/close` refuses to land without an `origin`. An upgrade leaves your git history alone; if the repo
has no `origin`, the installer asks for a URL, and with the GitHub CLI signed in it offers to create a
private repo, defaulting to no and never under `--yes`. The installer adds `.claude/worktrees/` and
`.gemini/worktrees/` to `.gitignore`, because Claude Code and Gemini CLI keep session worktrees inside
the repo.

## What gets refreshed, what stays yours

Refreshed on every run:

- every skill, agent, hook, check and generator Contextium ships, each replaced whole, and each
  folder's `.contextium-manifest`, the list of what it installed there
- `.agents/hooks/claude-hooks.json`, rendered from the template's guards and your
  `.agents/user-hooks.json`
- `.agents/hooks.json` while Antigravity is wired, and `.agents/gemini-settings.json` while Gemini
  CLI is wired, with `.agents/user-gemini-settings.json` merged in
- `.agents/harness`, rewritten with this run's answers; `tools=` only grows, unless you pass
  `--drop-tool`
- the Contextium blocks of `.agents/AGENTS.md`, and the `AGENTS.md` link at the root
- the home links of every tool on `tools=`, and Contextium's own entries in
  `~/.claude/settings.json` and a `~/.codex/hooks.json` of yours

Protected, never clobbered once they exist:

- everything in `.agents/AGENTS.md` outside the Contextium blocks
- anything you added in `.agents/skills/`, `.agents/agents/`, `.agents/hooks/`, `.agents/checks/`,
  `.agents/generators/` or `.agents/output-styles/`
- `.agents/user-hooks.json` and `.agents/user-gemini-settings.json`
- `apps/` — all of it, including the generated `apps/README.md` index
- `integrations/` — a starter you already have is kept as it is
- `knowledge/`, `journal/`, `projects/`
- `decisions/` — only its `README.md` is added, when missing
- `.gitignore` — missing lines are appended, nothing is removed

So your code, your connectors, your knowledge, your journal, your projects, and your own text in
`AGENTS.md` all survive. The AI layer that drives them gets the upgrade.

## How to update

Commit your work, pull the newer template, then re-run the installer pointed at your workbench.

```bash
cd ~/code/contextium      # the template clone
git pull

bash install.sh ~/code/workbench
```

It detects the existing layer and refreshes it. It takes the harness you recorded last time as the
default, wires every tool on `tools=` again, prints each path it refreshed and each one it kept, and ends by checking the home links and
the guard manifests. That's the whole update. You can also re-run
`curl -sSL contextium.ai/install | bash` and give it your workbench's path when it asks.

If you've never cloned the template separately, clone it once and keep it around as your update source.
It's the thing you pull and re-run; your workbench is the thing it installs into.

## Keeping your own skills across updates

A skill, agent, hook, check or generator you add beside Contextium's is yours: the installer reads the
folder's `.contextium-manifest`, replaces only what it shipped, and never looks at the rest. An entry
a newer release stops shipping is removed only while every file in it still matches the checksum it
was installed with; one you edited is kept, and the installer names it.

The one place to be careful is an edit inside something Contextium ships. A skill it ships is
replaced whole on every run, so a change you made to, say, `.agents/skills/close/SKILL.md` is
overwritten. Your own standards are safe in `AGENTS.md`, outside the Contextium blocks, and your own
hooks in `.agents/user-hooks.json`. For the rest, git is the safety net:

- Commit before every update. Then the update is just a diff you review.
- After an update, `git diff` shows exactly what the refresh changed. An edit of yours it overwrote
  can be restored from git, or better, moved into a skill of your own under a new name.

Because the whole workbench is version-controlled, an update is a reviewable change, not a leap of
faith. Run the installer, look at `git diff`, keep what you want, and restore anything of yours the
refresh stepped on.

## When in doubt

The update model assumes git, so use it. Commit your work, run the installer, review the diff. Your
data directories are protected by the installer, your customizations are protected by git history, and
between the two there's no version of an update that quietly eats your work.

## Earlier releases

The sections below describe each earlier release as it shipped, and are kept as history. Where v8.0.0
changed something, the sections above are current: there are no rule files, git hooks, in-repo
`.claude/` or per-tool generated files any more, and `--force` is no longer needed to pick up a new
template section.

### Upgrading to v7.0.0

v7.0.0 changes how work is written down. Re-run the installer; the skills, rules and hooks refresh, and
nothing you wrote is touched.

- **Projects follow spec-kit.** A project folder now holds `README.md` (`## Goal`, `## Outcome`, and a
  `next:` derived from the roadmap), `ROADMAP.md` (rows `R1`, `R2`, … with dependencies and status —
  the only list of outstanding work), and one `specs/NNN-name/` folder per row with `spec.md`,
  `plan.md`, `tasks.md`, `research.md` and `/implement`'s `report.md`. The templates sit beside the
  skills that write them (`.agents/skills/project/references/templates/`,
  `.agents/skills/spec/references/templates/`), pinned to a spec-kit release. The lean 4-section
  template is gone, and so is `.agents/templates/`. Existing projects with a loose `*.spec.md` keep
  working: every script still reads that layout, and the next spec a project gets is written in the
  new one.
- **Decision records.** `decisions/` holds MADR records for choices that would be expensive to
  reverse; `decisions/README.md` is the format, and the installer seeds it on upgrade too. A
  pre-commit check refuses a malformed record, and an `accepted` one that does not quote the words
  that accepted it.
- **Journal days are folders.** `/close` writes `journal/YYYY-MM-DD/HHMM-<slug>.md`, one file per
  session, with a fixed set of sections a pre-commit check enforces. Old `journal/YYYY-MM-DD.md` files
  stay as they are.
- **The review trailer gate is gone.** `/spec-audit` writes its line into the spec's `plan.md` and
  `/implement-audit` into `report.md`; nothing refuses a commit for a missing trailer, and
  `CONTEXTIUM_SKIP_AUDIT_GATE` no longer does anything.
- **Skills use the Agent Skills frontmatter** (`name`, `description`, `allowed-tools`, `metadata.peers`
  and a few optional keys). A skill you wrote with `steps:`, `enforces:` or `handoffs_to:` will fail
  the skill-format check at its next commit; move `peers` under `metadata` and drop the rest.
- **Four new rules:** `read-before-asserting`, `red-before-green`, `fix-the-cause` and
  `decision-records`.

Your `.agents/AGENTS.md` is kept, so its Loop section still describes v6; the installer warns when it
does. Take the new one with `--force` (it writes a `.bak` first) or merge the new Loop and Memory
sections by hand.

### Upgrading to v6.0.0

Everything shared now lives once, in `.agents/` — the working agreement, the rules, the skills, the
review scripts, the index generators. Claude Code, Codex and Cursor read it through
symlinks; Gemini and Copilot get files generated from it. `.claude/` keeps only what has no
counterpart in another tool: subagents, in-session guards, output styles, `settings.json`, and a
`CLAUDE.md` that now imports `.agents/AGENTS.md` instead of restating it.

Re-running the installer migrates you. Where a real `.claude/skills/`, `.claude/rules/`,
`.claude/templates/` or `.claude/agents/` sits in the way of the new symlink, it is moved aside as
`<name>.pre-agents` rather than deleted — move anything you wrote yourself into `.agents/` and
delete the leftover. A root `AGENTS.md` we did not generate is moved aside the same way, and the
installer says so: `AGENTS.md` becomes the Contextium working agreement, and merging your own
content back into it is your call, not the installer's.

Two fixes come with it:

- **The piped install actually asks its questions.** `curl -sSL contextium.ai/install | bash` leaves
  the installer's stdin pointing at the pipe carrying the script, so every prompt used to take its
  default without ever appearing. Prompts now read from the terminal directly.
- **Selecting more than one tool installs all of them.** The check for whether Claude Code was among
  your choices compared against a newline-separated list as though it were space-separated, so any
  multi-tool install silently skipped the `.claude/` half.

### Upgrading from v3.x or earlier

Through v3.4.0 the template put its own machinery inside your `apps/`: three index generators, a
`quality/` folder, and a `shared/` folder of helpers. That was wrong — `apps/` is for code you write.
In v4.0.0 the generators moved to `.agents/generators/` and the commit checks to
`.githooks/checks/`, beside the hooks that call them.

Re-running the installer migrates you. It deletes those five folders if you never touched them, and
keeps any folder you added your own files to, telling you which one and why. Nothing you wrote is
removed. If you kept an extended `quality/`, move your own checks somewhere that suits you (they run
from wherever the hook points) and delete what's left.

### Upgrading to v5.1.0

v5.1.0 is additive: the skills gained the scripts they previously only described,
and `/author` gained a fifth artifact type (response styles). Re-run the installer
and nothing you wrote is touched.

Two things worth knowing:

- **`/debate` renamed a flag.** `--config claude|cross|duo` only ever set how many
  agents there were, so it is now `--agents 2|3`. The old names still work and map
  to a seat count. (v8.0.0 removed both: `/debate` always runs three seats.)
- **Two more commit checks fire** when you have the layer installed: one refuses a
  commit that cites a rule which no longer exists, the other checks the frontmatter
  of any skill the commit touches. Both skip silently if you trimmed those files
  away.

### Upgrading to v5.0.0

v5.0.0 adds a commit gate, so this upgrade changes what git lets you do. After you re-run the
installer, a commit that changes a SPEC, or more than about 50 lines of code, is refused unless the
message carries a review trailer (`spec-audit:` or `implement-audit:`). The loop produces those lines
for you — `/spec` and `/implement` each run their review and hand the trailer to `/close`. What the
gate catches is a commit made outside the loop.

Two things to know before you upgrade:

- **A commit in flight will be refused.** If you were mid-change when you upgraded, either run the
  matching review, or commit that one with `CONTEXTIUM_SKIP_AUDIT_GATE=1`.
- **The threshold is tunable.** `CONTEXTIUM_AUDIT_LINE_THRESHOLD` (default 50) sets how many changed
  lines of code make a commit substantial enough to need a review.

v5.0.0 also changes the default response style from `brevity` to `decision-only`. Both ship; if you
prefer the old one, set `"outputStyle": "brevity"` in `.claude/settings.json`. Note that
`settings.json` is refreshed on every install, so a preference there needs re-applying after an
upgrade — or move it to `.claude/settings.local.json`, which is yours and never touched.

If you want the reviews to run on a model other than Claude, install the Codex CLI or set
`CONTEXTIUM_REVIEWER_CMD` to any CLI that reads a prompt on stdin. Without one, reviews still run —
they fall back to a fresh-context Claude agent and label themselves as such.

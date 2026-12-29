---
name: qa
description: Finds and fixes design problems in a running web app; use after a UI change or to QA or screenshot.
metadata:
  peers: ".agents/skills/qa/scripts/detect-app.ts .agents/skills/qa/scripts/discover-routes.ts .agents/skills/qa/scripts/serve.ts .agents/skills/qa/scripts/deps.ts .agents/skills/qa/scripts/static-serve.ts .agents/skills/qa/scripts/screenshot.ts .agents/skills/qa/scripts/deck-phone-fit.ts .agents/skills/qa/scripts/sight-check.ts .agents/skills/qa/scripts/sight-stamp.ts .agents/skills/qa/scripts/sight-validate.ts .agents/skills/qa/scripts/a11y.ts .agents/skills/qa/scripts/gen-design-md.ts .agents/skills/qa/scripts/design-authority.ts .agents/skills/qa/scripts/design-frontmatter.ts .agents/skills/qa/scripts/element-scan.ts .agents/skills/qa/scripts/interaction-check.ts .agents/skills/qa/scripts/interaction-check.browser.ts .agents/skills/qa/scripts/system-drift.ts .agents/skills/qa/scripts/impeccable-detect.ts .agents/skills/qa/scripts/lib.ts .agents/skills/qa/scripts/ensure-playwright.ts .agents/skills/qa/scripts/mark-qa-done.ts .agents/skills/qa/scripts/qa-targets.ts .agents/skills/qa/scripts/import-map.ts .agents/skills/qa/references/server-lifecycle.md .agents/skills/qa/references/review-rubric.md .agents/skills/review/policy-review.ts .agents/skills/review/code-review.ts .agents/skills/close/references/auto-close-gate.md"
---

# /qa — see the real running product

## Critical

- **`/implement` REQUIRES this, and will not close without it.** `/implement` phase-4.8 runs `scripts/qa-targets.ts` over its diff. Every web target it prints gets a full `/qa` — impeccable on `@latest` (step-2.6), its fixes (step-2.7), screenshots, sight-check, fresh-context visual review; an email target gets the user's check of a delivered copy instead (step-5c-email) — and `validate.ts --require-qa` then refuses the close until each one has a marker for the tree that is about to ship. "Fully" is not a posture here, it is the gate's definition: a `/qa` that stopped after impeccable writes no marker, and the session does not close. `scripts/mark-qa-done.ts --tree <sha>` writes that marker, only at step-6-teardown, only after the review passed — never by hand, and never early — and refuses any target but a CLI or email one until `sight-check.ts verify --repo` has recorded a sighted review of that exact tree (step-4).
- **The automatic trigger is `/implement`, not a hook.** Phase 4.8 runs `validate.ts --phase qa-list` and `--require-qa`, so a session that changed a web app cannot close without a finished `/qa`. Invoking `/qa` by hand is the manual override.
- **Tools install on first use; a missing tool is a skip, never a pass.** Playwright and Chromium (`ensure-playwright.ts`), impeccable (`impeccable-detect.ts`, which also upgrades it when a newer version is published) and the axe packages for `--a11y` install the first time they are needed — nothing at install time. When one cannot be installed (offline, no npm, `QA_NO_INSTALL=1`), the script prints `qa: skipped — Playwright unavailable (<reason>)` or `impeccable: detector unavailable — <reason>`; repeat that line to the user word for word and write no marker. The sight stamp uses ImageMagick (`magick`) when installed and Playwright otherwise, so it needs nothing extra. Node 22.18+ is assumed (every script here is TypeScript that Node runs directly).
- **A design authority that contains no design is a P1, not a pass.** `/qa` delegates the entire look question to the app's own `DESIGN.md` — correct — but a delegated file can hold no design. `gen-design-md.ts` writes a token inventory on a repo's first run, the `design-system-*` checks run against it, and the result is clean forever; that is how a portal passes `/qa` while its owner finds it plainly bad. `design-authority.ts` (step-2.5) now raises the missing system as the run's first finding, and `system-drift.ts` (step-2.6b) counts how far the source has drifted from whatever the app DID declare. Neither adds a design opinion to this skill: the rubric still prescribes no type ramp, palette or spacing scale.
- **Evidence, not assertion.** The deliverable is the manifest (page x viewport -> path, bytes, http-status) + the fresh-context findings, NOT "looks good." Give the agent a runnable check, and show the evidence.
- **The builder does not grade itself.** `step-4-fresh-review` dispatches a fresh-context subagent (in Claude Code, the `Task` tool; elsewhere, the harness's subagent or a new session) that Reads the PNGs and checks geometry — never inline-QA in this orchestrator. Hot-context self-review produces motivated reasoning.
- **Zero-config — no `.qa.json`.** Routes come from whichever file-based routing dirs the repo actually has — `src/pages/`, `pages/`, `app/`, `src/app/` (`discover-routes.ts`); the live URL from `--live-url`, or the Cloudflare Pages registry when wrangler's credentials are set. `DESIGN.md` is the only per-repo file the QA process involves, and its edits land through the normal producer close.
- **Never guess a serve command.** Node-server / CLI / render targets REQUIRE a `qa:*` script in the repo's own `package.json` (`qa:serve` / `qa:cmd` / `qa:render`). Only Astro / Vite / static get a convention default.
- **Own your processes.** Teardown signals only the process group `serve.ts` started + removes only the worktree it created. Never global-`pkill workerd`/`wrangler` — that kills other repos' servers on the same machine. Ownership is proved at STARTUP too: the health check refuses a listener that is not in the process group this run spawned (unless no listener pid can be read at all and the port was verified free the instant before spawning — a pid that resolves to another group is refused even then, because another session can take the port in that gap). Answering on a port is not evidence of owning it — a stale server from another repo answers 200 all day.
- **Use the server runner for the whole lifecycle**, including old-build comparisons: `up`, `status`, `restart`, and `down --clean`. Read [server-lifecycle.md](references/server-lifecycle.md) when a run needs anything beyond initial startup. Do not add shell `kill`, `kill -0`, port-to-PID pipelines, ad hoc HTTP servers, or shell deletion of captures. Those wrappers were the main source of QA approval cards even in Full access. Keep loops and result aggregation inside TypeScript checks; invoke them with literal arguments.
- **CLI/Node Playwright only** — `npx playwright` or an inline Node script importing the `playwright` package. No Playwright MCP server; the Node API is what `screenshot.ts` is built on.

## When to use vs. the neighbors

| Tool | Verifies | /qa relationship |
|---|---|---|
| `/qa` | the **running UI** at multiple sizes, reviewed by fresh eyes | this skill |
| `/implement` Phase 4 | code-level 5-layer ladder (lint, tsc, tests, checks, review) | complements — code vs. pixels |
| `/qa --keep` | leaves the app running so you can drive it | the screenshot-first way to launch it |

## step-0-resolve-target

In T3 Code the audit owner is the thread that will close the reviewed work: this thread, under `/implement` or standalone, so every snapshot, interaction and sight command below carries `CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}"` (`.agents/skills/review/SKILL.md` § Where things are found, which also says how to check the id once). A helper thread running QA for another thread's build sets `CODE_REVIEW_LOOP_ID` to the build's id instead and keeps its own as `WORKBENCH_THREAD_ID`. Run each of those commands in this thread's shell. Outside T3 Code both are empty, which the commands accept.

Args: `target` (an app directory — a repo, or an app folder inside one; default = the repo of cwd). `page ...` = routes (default = auto-discovered from `src/pages/` by `discover-routes.ts`). Flags: `--before` (default) | `--after` | `--live [--live-url <url>]`, `--keep`, `--a11y`, `--viewports W,W,W`.

Resolve the target to an absolute path and read its nearest AGENTS.md before working there. Before detection, generation or serving, run `bash .agents/skills/close/scripts/write-root.sh <the repo root holding the target>` and set TARGET to the returned owned-worktree path joined with the target's path inside that repo (`git -C <target> rev-parse --show-prefix`): `/qa apps/web/portal` serves `<worktree>/apps/web/portal`, never the worktree's root. Every later command, source edit and re-check uses that TARGET, including DESIGN.md generation and `--before` serving. This binding applies to `--live` too: only its URL is production; local design checks and any later fixes still use the owned tree. Choose a unique run ID. In the
examples below, names such as `$TARGET`, `$QA_URL` and `$QA_RUNFILE` are
placeholders: substitute the literal values returned by the scripts. Read their
output as data; do not `eval` it, `source` a runfile, or combine checks and
cleanup into one shell command. `$S` stands for `.agents/skills/qa/scripts`,
and `$LIVE_URL_ARG` for the literal `--live-url <url>` when the user passed one
(omit it otherwise), so every `serve.ts up` keeps the URL the user named.

## step-1-detect-and-discover

```bash
node --experimental-strip-types "$S/detect-app.ts" "$TARGET"   # read TYPE= from its output; exit 3 -> halt, print signals
```

An undetectable type stops here. Surface the exact message; do NOT invent a command. `/qa` is zero-config — there is no `.qa.json`; the non-convention types declare themselves with a `qa:*` script in their own `package.json`.

**Branch on `TYPE` BEFORE anything else** — `detect-app.ts` returns `astro-cf | astro | next | vite | static | node-server | email | render | cli | unknown`:
- `email` → skip serve + screenshot; go to `step-5c-email` (the app emails clients, declared by its `qa:email` script). **Route discovery does NOT apply.**
- `render` → skip serve + screenshot; go to `step-5b-render` (the repo's `qa:render` script produces the PNGs). The universal hatch — TRMNL Liquid, HTML-to-image, anything non-served. **Route discovery does NOT apply.**
- `cli` → skip to `step-5-cli` (stdout is the evidence). **Route discovery does NOT apply.**
- `astro-cf` on a CF-Access-gated portal → see **§ Cloudflare portal recipe** before choosing `--before` vs `--live`.
- everything else → `step-2-serve`.

For `cli`, `render` and `email`, first create the managed evidence directory without a
server:

```bash
node --experimental-strip-types "$S/serve.ts" up --repo "$TARGET" --mode capture --run-id "$RUN_ID"
```

Read `QA_RUNFILE` and `QA_CAPTURE_DIR` from its output. Both branches use these
fields for their output and the same final teardown as served targets.

**Routes are discovered, not tracked — and by `serve.ts`, against the SERVED source.** For a served type, `serve.ts` (step-2) walks every file-based routing dir (`src/pages/`, `pages/`, `app/`, `src/app/`) of the exact revision it serves (the HEAD worktree for `--after`, the working tree for `--before`/`--live`) and emits `QA_PAGES`. Discovering there — not here against the possibly-dirty working tree — is what keeps `--after` honest: an uncommitted added/removed page can't produce a 404 or a missed shot for the committed revision the label claims. `QA_PAGES` empty (source has no static routes) with NO explicit `page` arg → HALT and ask which route(s) to shoot; never fabricate `/` (no guessing). An explicit `page ...` arg always overrides (scoped run). Next repos ride the same walk: under App Router the DIRECTORY holding a `page.*` file is the route, `(group)` segments are organisational and never appear in the URL, `@slot` parallel routes are not standalone URLs, and `[param]` routes are skipped rather than shot as a literal bracket path.

## step-2-serve

**On `--before` without `--dist`, take the served tree first.** Those shots
become the sighted record of a tree (step-4), so the tree must already hold
what this run adds before the build: if the target has no `DESIGN.md`, run
step-2.5's `gen-design-md.ts` now (it reads only the repo's tokens). Then,
right before the serve:

```bash
SERVED_TREE=$(CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" CODEX_REVIEW_REPO="<owned repo root>" node --experimental-strip-types .agents/skills/review/code-review.ts --snapshot)
```

Take it again right before every later build the shots show — each restart
step 2.7 or 4.5 requires, each working-tree candidate they start with
`--mode before`, each `qa:render` pass (step 5b). An edit between that build
and the stamp moves the tree, and the stamp refuses. Never on `--after`,
`--live` or `--dist`: those serve HEAD, production or a prebuilt folder, which
a local snapshot does not name, so their reviews write no record and cannot
mark a tree.

```bash
node --experimental-strip-types "$S/serve.ts" up --repo "$TARGET" --mode "$MODE" --run-id "$RUN_ID" $LIVE_URL_ARG
```

Read `QA_URL`, `QA_LABEL`, `QA_RUNFILE`, `QA_CAPTURE_DIR` and `QA_PAGES` from the output. Explicit
page arguments win; otherwise use `QA_PAGES`. An empty page list without
explicit routes halts here, as step 1 requires. Keep the runfile path for every
subsequent status, restart and teardown command.

`--before` serves the working tree; `--after` builds a clean `git worktree` of HEAD so uncommitted edits don't leak into the shot, under `~/.cache/workbench/qa-worktrees/`, beside the packages it links, because Astro cannot resolve packages from a folder outside the home folder; `--live` hits the deployed URL and skips the build.

**A build uses the packages its worktree's lockfile names.** Before any `--before` or `--after` build (or `node-server` serve), `serve.ts` runs `scripts/deps.ts` on the served folder. In a linked worktree with a `package-lock.json`, it links `node_modules` to `~/.cache/workbench/deps/<repo>-<lockfile hash>`, installing that folder once per lockfile version, and prints one `deps:` line naming the folder and `installed`, `reused`, `adopted`, `own` or `replaced own`. When the packages cannot be made to match (a failed or hung `npm ci`, a malformed lockfile, an unwritable path, a hand-made folder at that name that does not match), the run stops with exit 4 and that line, before any build. A main checkout, an npm workspaces repo, a lockfile naming a local package, or a folder with no lockfile prints `deps: skipped — <why>` and builds as before; an `--after` worktree there links the nearest `node_modules` at or above the checkout (below `$HOME`). Without it a worktree builds on whatever `node_modules` is nearest, and an adapter one major version behind the lockfile serves a site with no data and no error.
A shared folder whose packages have changed since it was installed is installed again.

**`/qa` is zero-config — every repo runs with no per-repo config file.** Astro / Vite / static targets get convention defaults. For `--live`, `--live-url <url>` (or `QA_LIVE_URL`) names the deployed site; without it, `serve.ts` resolves the URL from a Cloudflare Pages registry lookup (`qaDeriveLiveUrlFromCf` in `lib.ts`, using wrangler's `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`) that matches the repo against each project's `source.config.repo_name` and returns that project's custom domain — cached 6h per account at `/tmp/qa-cf-pages-cache.<account id>.json`. That is a lookup in an authoritative registry, not inference from the directory name; the two genuinely differ (a repo named `site-web` deploying to `example.com`), which is why the heuristic would be wrong and the API is not. A site behind Cloudflare Access gets a service token when you name its 1Password item in `QA_ACCESS_OP_ITEM` (or set `QA_CF_ACCESS_ID` / `QA_CF_ACCESS_SECRET`). The only per-repo declaration `/qa` ever reads is a `qa:*` script in `package.json` for the non-convention types (`node-server`, `cli`, `render`), plus an optional `qa:seed` for local D1 rows (below); a CF-deployed Astro app needs nothing. Build/serve failures halt with the log tail. If detection returned `render`/`cli`, skip to `step-5b-render`/`step-5-cli`.

**A local database gets the app's schema, never production's rows.** A Worker served by a Cloudflare runtime (`astro-cf`, `vite`) starts with EMPTY local D1 databases — no tables — so every query would fail "no such table" and every page would be a 500. On `--before`/`--after`, `serve.ts` applies each database's own migrations locally (`wrangler d1 migrations apply <binding> --local`, into the state dir the server persists to; `migrations_dir`, else `migrations/`) before it starts the server, so pages render their empty states. A `remote` binding is named and left alone. If the app needs rows locally — the role of the person signed in below, say, or a masked sample of every table so pages render real-looking data — it declares a `qa:seed` script in its `package.json`; `serve.ts` runs it after the migrations with `QA_D1_PERSIST` (the state dir) and `QA_ACT_AS` (that person) set, and a database with no migrations dir is then named as taking its tables from that seed rather than starting empty. Exit 8 means a migration or the seed failed. No production data is copied: for data-correctness QA use `--live` (real data) or read the production store directly (§ Cloudflare portal recipe).

**A gated local Worker gets a signed-in person.** If the wrangler config of an `astro-cf` or `vite` target names `PROBE_ACTS_AS` and `ACCESS_AUD`, `serve.ts` on `--before`/`--after` stands in for Cloudflare Access. It signs a token for that person with a key made for the run. The issuer is the app's own `ACCESS_ISSUER` var when its wrangler config declares one, so signing in needs no Cloudflare account; otherwise it is read from the account's Access organization (which needs wrangler's `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`). It serves the matching key set on loopback beside the server and hands the Worker its URL as `ACCESS_JWKS_URL`, which such an app should trust only on a loopback request. It names the token's file as `QA_AUTH_JWT_FILE`, and the scripts below send it as `Cf-Access-Jwt-Assertion`. Exit 8 means the sign-in failed: a local server that answers every page with 401 is not a QA target. An app that declares neither key gets none of this.

For an `astro-cf` target with a `cloudflare.config.ts` (`@astrojs/cloudflare` 15 and later, no Wrangler config), serve.ts serves the build with `astro preview`, which runs it in workerd with its bindings through Cloudflare's Vite plugin; its D1 bindings and vars come from the build's `worker.config.json`, its migrations from `migrations/`, and its local state is `.cloudflare/state`, or the `persistState` path its `astro.config` names (`qaCfStateDir` in `lib.ts`). Any other `astro-cf` target: serve.ts tries `wrangler pages dev` first (real CF bindings) and, if workerd won't boot, automatically falls back to `astro dev` (Vite, serves source, **no** CF bindings — `QA_LABEL` says so). The fallback server renders layout faithfully but has no production data; verify real DATA against the production store directly, not this server (§ Cloudflare portal recipe).

## step-2.5-design-md

`DESIGN.md` is impeccable's token allowlist — the file that arms the `design-system-*` checks impeccable 4.1.0 emits: `design-system-color`, `design-system-radius`, `design-system-font-size` and `design-system-font`, armed by `colors`, `rounded`, the `fontSize` and the `fontFamily` of the `typography` entries (measured against page fixtures and a real portal's built stylesheet). Each section independently gates its own check; an absent section makes that check pass everything. Without any `DESIGN.md` the design-system layer is structurally off, and a clean result means "not checked," not "conformant."

**And nothing else checks that the delegated authority contains a design.** That is the hole, and it is worth stating precisely because the delegation itself is correct. `/qa` hands the whole question of what an app should look like to the app's own `DESIGN.md` — right, because every app gets a fresh design and a globally prescribed look gets in the way. But `gen-design-md.ts` writes that file on a repo's first run as a token inventory whose creative direction is, in its own words, "intentionally omitted": no type ramp, no spacing scale, no control sizes, no field or focus anatomy, no empty state. So an auto-generated stub becomes the baseline, the design-system checks run against nothing, and the run reports clean forever: a clean `/qa`, on a portal its owner finds plainly bad.

The frontmatter follows the published DESIGN.md format (`google-labs-code/design.md`), which impeccable reads; `npx @google/design.md lint DESIGN.md` checks a file against it, and a token map outside its five keys (`colors`, `typography`, `rounded`, `spacing`, `components`) is ignored by that tooling. A `spacing` map or a `components` section changes nothing impeccable reports (probed against page fixtures); those sections serve the published schema and `system-drift.ts`, which reads `spacing` and `components.control-*` heights when the older `spacingScale`/`controlHeights` keys are absent.

If the repo has no `DESIGN.md`, generate one from the tokens already in the repo (on `--before` without `--dist` step 2 already did, before the serve, and this exits 3). Token extraction is data, not judgment, so it's a script, not an LLM pass — ONE file, no `.impeccable/` sidecar:

```bash
node --experimental-strip-types "$S/gen-design-md.ts" "$TARGET"   # exit 3 = already exists (skip); exit 4 = no tokens found
```

The generator greps CSS custom properties, a Tailwind theme, and font-family declarations, and emits only the classes it finds (shadcn HSL-channel tokens are wrapped as `hsl(...)`; literal-hex palettes pass through). It never overwrites an existing `DESIGN.md` — that file may be hand-refined. **On a repo's first run the fresh file finds ~0 drift by construction** (the code matches the file just made from it) — which looks like a benign fact and is not one: it is the whole defect. Everything the generator writes now carries `design-authority: generated-stub`, and the gate below turns that zero-drift result into a P1 instead of a pass.

### The stub gate

```bash
node --experimental-strip-types "$S/design-authority.ts" status "$TARGET"   # 0 real · 3 stub or missing · 2 unparseable
```

**One rule, two limbs.** A `DESIGN.md` is a STUB iff it carries
`design-authority: generated-stub`, **or** its body declares none of the design
contract headings (type, weight, spacing, radius, control, field, focus, status,
empty/loading/error, elevation). Both, because a marker alone would exempt every
`DESIGN.md` generated before the marker existed — which is the entire population
that has the problem — and a heading scan alone would pass a hand-written file
that lists tokens under a "## Colors" heading and calls it a system.

On exit 3 the run's **first finding is P1**: *this app has no design system; the
design-system checks are running against an auto-extracted token list and cannot
fail.* Do not clear the marker until an actual design contract replaces the token
inventory; deleting the key alone does not establish a design. A file generated
before the marker existed is backfilled with
`gen-design-md.ts --mark-existing <repo>`, which only touches files matching the
generator's own output shape and leaves a hand-written one alone.

Leave the generated design file in this thread’s target worktree for the normal producer close. Do not create a separate QA commit or push a partial UI change. Follow the auto-close gate’s Caller ownership for a nested run.

## step-2.6-impeccable

Run impeccable against the **rendered page**, where its coverage is real. Measured: identical markup yields 12 findings as a live page vs ~4 as source files, and the styling idiom barely moves the source number (Tailwind 4, styled-components 3, inline `style={{}}` 2). So point it at `QA_URL`, not `src/`.

```bash
node --experimental-strip-types "$S/impeccable-detect.ts" "$TARGET" "$QA_URL" $JWT_AUTH
```

`$JWT_AUTH` is a placeholder for the literal flags `--auth-jwt-file
<QA_AUTH_JWT_FILE>` when the runner emitted a local sign-in file; otherwise
omit it. Do not construct it with a shell array or conditional expansion.

The script always exits 0 — a detector CRASH must never fail a QA run. That is not permission to SKIP this step: surviving a blown-up detector and omitting the step are different things, and there is no path on which step 2.6 does not run. `/implement`'s gate takes the same line — a crash is survivable, an omission is not.

**A gated page is scanned signed in.** The engine sends no headers, so on an app that answers 401 without its local Access token it would scan the 401 page and print `clean`. With `QA_AUTH_JWT_FILE` set (serve.ts emits it for a locally signed-in app), `--auth-jwt-file` points the engine at a loopback proxy that adds the token to every request.

**It runs the INSTALLED shim, kept at the latest version.** Impeccable's rules move, and a pin is a promise to stop learning what they learn. So the script compares `impeccable --version` with `npm view impeccable version` and runs `npm install -g impeccable@latest` when the copy is missing or older — once, not on every call the way `npx impeccable@latest` would. Offline it runs the installed copy and says the check could not happen; a failed upgrade runs the installed copy and names its version; a failed first install is `detector unavailable`. The engine that scans the page is resolved by the shim out of the CLI package; impeccable is a tool here, not a skill. Do not pin a version anywhere, and never run the package's `install` verb: it writes into every harness home.

**"Clean" and "could not check" are different lines now.** The old call was wrapped `|| true`, so a broken install printed exactly what a clean page printed — silence — and a reader of the transcript could not tell which had happened. The script prints `impeccable: clean` only when the engine actually ran and returned nothing, and `impeccable: detector unavailable — <reason>` on every path where it did not. The step is still non-blocking either way.

And it stays HERE, inside `/qa`, rather than moving into `/implement`'s `validate.ts`: it needs a rendered page at a live URL, which only this skill has, and a second caller would split one fact across two files.

Nor does the step-4 visual reviewer stand in for it. Contrast ratios and design-token drift are exactly what a rule engine is better at than a model reading a PNG, and the fresh-eyes pass should spend its tokens on judgment a rule cannot make.

Read the output with two known false positives in mind:

| Limit | Handling |
|---|---|
| Gradient backgrounds report as `#ffffff on #ffffff`, 1.0:1 | False positive. The engine can't resolve a gradient behind text and defaults to white — white on a dark gradient reports this way and is fine. Discount unless the PNG confirms it. |
| `overused-font` / `single-font` fire on the app's chosen face | Opinion, not defect. Check the target’s DESIGN.md. A deliberate font choice is taste input; the app’s own design system decides. |

## step-2.6b-system-drift

Impeccable checks the rendered page against the token allowlist. This checks the
SOURCE against the scales the app declared for itself — the half nobody was
measuring.

```bash
node --experimental-strip-types "$S/system-drift.ts" "$SERVED_SOURCE"
```

`$SERVED_SOURCE` means the current run's `QA_SRC` when emitted, otherwise
`$TARGET`, already bound to this thread's owned tree. Substitute that literal
path, never the target path from before step0.

**Against the source `serve.ts` BUILT**, not the working tree. `serve.ts` emits
`QA_SRC`, the app directory it served (for `--after`, the same app inside its
HEAD worktree); that is the revision that produced the screenshots, and
scanning the working tree instead would report a fix made mid-run as if it had
shipped.

It reads `DESIGN.md` frontmatter only, and **a key it does not find disarms its
own measure** — a repo that declares nothing fails nothing. Five measures, each
a fact about the source rather than an opinion about design:

| Measure | Armed by |
|---|---|
| Type sizes not in the declared ramp | the `fontSize` of each named `typography` entry (the published DESIGN.md shape); `typography.scale` or `typeScale` still read in older files |
| Colours not in the declared palette | `colors` |
| Control heights not in the declared set | `controlHeights`, or `components.control-*` heights in the published shape |
| Class recipes matching no declared variant for their role | `componentVariants`, or `<role>-<variant>` component entries (`button-ghost`) in the published shape |
| Native controls rendering the platform widget | always |

**One finding per distinct off-scale VALUE**, carrying its occurrence count and
up to five `file:line` examples — not one finding per occurrence, because 467
findings is a dump rather than a review. A value used ten or more times is P2
(systemic drift); under ten is P3 (a one-off). A native platform widget is a claim to adjudicate
against the app’s own design and actual usability, not an automatic defect. **No measure emits P0** — a scanner cannot know
what blocks a task. The fourth measure is deliberately NOT "how many distinct
recipes exist": the system itself permits several variants and three sizes, so a
raw count would invent a threshold. It reports recipes it cannot map to a
declared variant as CLAIMS for the reviewer to adjudicate, never as defects.

| Exit | Meaning |
|---|---|
| 0 | clean, and SILENT. No congratulation — a scanner finding nothing is a floor, not a verdict |
| 1 | findings; read the `P1=/P2=/P3=/claims=` summary line |
| 2 | unparseable frontmatter. Never a silent partial scan |
| 3 | no design authority, or a stub one. **Distinct from clean on purpose** |

**Exit 3, or any P1, means the run MUST NOT report clean.** Its findings reach
the step-4 reviewer as claims to adjudicate AFTER the human-style pass, per the
rubric's ordering constraint — detector output anchors attention toward what a
scan can see, even when every finding is correct.

## step-2.7-impeccable-fix

Impeccable pinpoints each finding by rule + file + line. Fix them right there — no subagent, no hunting. Several are near-mechanical: swap a dated easing curve, bump sub-floor text to the size floor, drop a gradient-fill on text, remove a one-side accent border. Skip the two false positives above.

**Recheck the edited working tree.** For an ordinary `--mode before` preview
without `--dist`, take `SERVED_TREE` again (step 2's command), then restart its
recorded run to rebuild the edits:

```bash
node --experimental-strip-types "$S/serve.ts" restart --runfile "$QA_RUNFILE"
```

For `--after`, `--live` or `--dist`, restart would repeat unchanged HEAD,
production or prebuilt bytes. Keep that baseline's runfile and evidence, and
start a separate candidate from the working tree containing the edits (the
original target, not a baseline or HEAD worktree named by `QA_SRC`), taking
`SERVED_TREE` right before it (step 2's command); its shots are a working-tree
serve, so they are stamped with it:

```bash
node --experimental-strip-types "$S/serve.ts" up --repo "$TARGET" --mode before --run-id <unique-candidate-id>
```

Read the candidate's output fields and use its URL, runfile and capture
directory for every subsequent check. Reset `$SERVED_SOURCE` to this candidate's
`QA_SRC`, or `$TARGET` if absent; do not reuse a baseline HEAD tree. Also replace `$RUN_ID` with the candidate
ID passed above before taking screenshots, so they cannot overwrite baseline
evidence. Retain both runfiles for final teardown.
After the working-tree candidate passes, a production fix still requires the
normal push/deploy verification; a local pass is not proof of a live fix.
Then recheck the fresh candidate:

```bash
node --experimental-strip-types "$S/impeccable-detect.ts" "$TARGET" "$QA_URL" $JWT_AUTH
node --experimental-strip-types "$S/system-drift.ts" "$SERVED_SOURCE"
```

**All deterministic fixing happens here, before any AI looks, and the step-3 screenshots are taken from this rebuilt server** — never the pre-fix build. The fresh-eyes review is expensive and should spend its tokens only on judgment a rule can't make, not on tells impeccable already located and you already fixed.

## step-3-screenshot

Use the collision-safe `QA_SLUG` returned by the server runner so captures and
teardown refer to the same directory. `$AUTH` below stands for the applicable
literal flags, not a shell array: `--auth-jwt-file <QA_AUTH_JWT_FILE>` for local
sign-in, or `--auth-op-item <QA_AUTH_OP_ITEM> --auth-id-field <QA_AUTH_ID_FIELD>
--auth-secret-field <QA_AUTH_SECRET_FIELD>` on live sites, adding
`--auth-act-as <QA_AUTH_ACT_AS>` when emitted. Omit missing flags. These are
credential references and file paths; the scripts resolve the secrets.

```bash
node --experimental-strip-types "$S/screenshot.ts" --url "$QA_URL" --repo-slug "$QA_SLUG" --run-id "$RUN_ID" \
  --pages "$PAGES" --viewports "$VIEWPORTS" --app "$TARGET" $AUTH
```

Use the requested viewport widths for `$VIEWPORTS`, or `1440,820,390` when no
widths were requested. Substitute the literal comma-separated list.
Read the manifest's output directory as `$CAPTURE_DIR` for stamping and review.
For the initial pass it is `QA_CAPTURE_DIR`; a replacement pass has its own
nested directory, as step 4.5 describes.

Before each shot the page is scroll-walked. At the page's foot the walk waits until no more rows arrive (half a second with no growth and no request open), and scrolls on when they do. A list that keeps loading stops 9,000px below the height the page opened at, the same place every run. One request is waited for at most 10 s and the whole walk ends at 60 s. A still that stopped part way down a list, or was taken while rows may still have been loading, gets one `list: <route> @<width> — cut: …` or `— still loading: …` line on stderr and the same text in a `listNote` on each of its rows of `manifest.json`; the exit is unchanged. Without the wait, a long list comes out with blank rows at its foot, and in a different number of parts each run. The page's late-loading images are switched to load at once, and the shot waits up to 10 s for every image to load and decode; an image still missing then is named on stderr (`still loading`), because it will show as an empty box. Without that wait, a home page's lazy-loaded photos were shot as white boxes. Before the motion burst, and again after the scroll-walk and before the page is measured, the shot waits up to 5 s for the web fonts the page is using. A font that failed to download or parse, a font stylesheet that failed, a font still loading at the deadline, or a font state the browser could not report becomes a `font: <route> @<width> <motion|still> — typography may differ: …` line after the manifest table and a `fontNotes` list on that row of `manifest.json` or `motion/manifest.json`; the shot is kept, drawn in whatever the browser could show. Without that line, phone shots drawn in a machine's fallback font led a reviewer to judge line breaks the page never has. A container starting or stopping on this machine makes Chrome drop every file it is loading, and a sound page then shoots as broken and is graded P0. When Chrome reports that one error for any file of a page, the route is captured again at that width after 2, 15 and 45 seconds, with one progress line on stderr each time, and only the kept capture leaves shots, rows and lines. When all four tries were cut, the last is kept with one `network: <route> @<width> — …` line on stderr and the same text in a `networkNote` on its rows of `manifest.json` and `motion/manifest.json`; the exit is unchanged. No other error is retried. Prints the manifest table (route · width · path · bytes · http-status). A page taller than 3,000px comes back as `-part1`, `-part2`, … shots, top to bottom, because the reviewer's image reader shrinks a picture to about 2,000px on its long side: a 20,000px page reached it at a tenth of its size, text and sight code unreadable. The parts are cut from the height the capture itself sees: Chromium lays a page out again when it captures below the window, which can make every line holding monospace text 1px taller, so parts cut from the height measured before it stop short and the last one ends at a heading without the row under it. A throwaway shot of the first part comes first, and the page is measured after it. When the parts may still not reach the page's foot — a height read after any part differs from the one they were cut from, a part's PNG is shorter than its rows, or the parts add up to less than the page — the run prints `height: <route> @<width> — the parts may not reach the page's foot: …` on stderr and puts the same text in a `heightNote` on each of that still's rows of `manifest.json`; the shot is kept and the exit is unchanged. Each row's `rows` is its PNG's own height. The reviewer reads the parts as one page; a run of more than about 20 shots goes to several fresh reviewers, each given a share, and each reply gets its own `--response` input to `sight-check.ts verify`. Label the block with `QA_LABEL` (`working tree` / `HEAD worktree` / `live URL <url>`) so the user knows which revision they're seeing.

Every run also writes `motion/` — see `step-3.6-motion`. The stills are the
settled end state; they are not evidence about motion and never were.

**Exit 6 = identical shots, HALT.** The script sha256s every PNG and refuses to hand back evidence where two distinct routes rendered byte-identical at the same width. A green `200` on every row proves nothing on its own: CF Access serves its login page with status 200, and a dead client router or a catch-all does the same. Do NOT proceed to review — diagnose first (`curl -sI <url>/<route> | head -3` shows the 302). On `--live`, attach a service token (§ Cloudflare portal recipe), or switch to `--before` to bypass the gate entirely. Without this gate a `--live` run against an auth-gated site produces six shots of the login wall and a clean manifest, and the reviewer grades a login page.

**Exit 7 = Playwright unavailable, or an off-origin redirect** — the stderr line says which. `qa: skipped — Playwright unavailable (<reason>)` means no screenshots exist: report the skip, never a pass.

## step-3.8-deck

A slide deck shows one slide at a time, so step 3's shot of a deck's page is
its first slide only, and a 53-slide deck reviewed from that one picture is 52
slides unchecked. Step 3 counts each page's `.slide` elements into its
manifest row; a page with two or more is a deck, and this step walks every
slide of it the way the audience does, with the deck's own forward key. Ask
which pages are decks; it reads only the manifest:

```bash
node --experimental-strip-types "$S/deck-phone-fit.ts" decks "$CAPTURE_DIR/manifest.json" --base "$QA_URL" --app "$TARGET"
# -> PW=<playwright dir>, then one DECK=<url> SLIDES=<n> SLUG=<slug> per deck
```

No `DECK=` line means no deck, and this step is done. For each `DECK=` line,
substitute its literal values (and step 3's `$AUTH` flags, which sign only the
deck's own origin), shoot every slide at the projector and phone shapes into
the same folder step 4 stamps, then run the rubric's measured deck checks
(`references/review-rubric.md` § Presentation decks, "Phone shapes"):

```bash
node --experimental-strip-types "$S/deck-phone-fit.ts" capture "<PW>" "<url>" --slides <n> --prefix deck-<SLUG>- "$CAPTURE_DIR" 1280x720 390x844 $AUTH
node --experimental-strip-types "$S/deck-phone-fit.ts" fit "<PW>" "<url>" --slides <n> --number auto $AUTH 390x844 844x390
node --experimental-strip-types "$S/deck-phone-fit.ts" fit "<PW>" "<url>" --slides <n> --number auto --content-edge --contrast --floor 18 $AUTH 1280x720 1440x900 1920x1080
node --experimental-strip-types "$S/deck-phone-fit.ts" fit "<PW>" "<url>" --slides <n> --number auto --content-edge --contrast $AUTH 1024x768
```

Add `820x1180 1023x768` to the phone-shape `fit` for a deck whose phone layer
reaches 1023 wide, as the rubric says. `--number auto` measures the first of
`#counter` and `.slide footer` on the deck and prints which; when it exits 2
naming `--number`, read the deck's slide-number element from its source and
pass it as `--number '<selector>'`. Each `fit` prints a line per failure and a
summary; every failure is **P1** and is fixed in step 4.5. A `capture` or `fit`
that names the slide count (the page has 0 `.slide` elements) loaded a login
page: pass step 3's `$AUTH` flags. A deck of more than about 20 shots goes to
several fresh reviewers in step 4, each given a share, as step 3 says for long
pages.

Step 4's stamp refuses (exit 4) a folder whose manifest lists a deck without
every one of its `deck-<SLUG>-<WxH>-<NNN>.png` shots, so a walk that was
skipped or cut short halts the review rather than passing on slide 1.

## step-3.6-motion

`screenshot.ts` captures motion on every run, by default, and prints a summary
line. Nothing extra to invoke — but the RESULT is a gate, so read it:

```
motion: 7/7 route×viewport captures declared animations; 7 showed frame-to-frame change
```

Read it for BROKEN motion, not for absent motion. A route that DECLARES an
animation but shows identical frames across the burst is wired and not running —
that is a **P1 finding**. A route that declares nothing is not a defect: whether
a surface moves at all is the design's call, and this harness does not hold a
position on it (an "every site should move" gate would be a design opinion, and
design specifics live only in each app's own `DESIGN.md`).

Why the capture runs with normal motion: `reducedMotion: "reduce"` looks like a
determinism setting and is not one — it makes the browser report
`prefers-reduced-motion: reduce`, so any app with an honest reduce-motion block
serves its ACCESSIBILITY FALLBACK to the camera, a rendering most users never
see. No reviewer could catch it, because a still of a suppressed animation looks
exactly like a still of an absent one.

`animations: "disabled"` on the still STAYS and is a different thing despite the
name: Playwright fast-forwards finite animations to completion for that shot, so
the still lands on the settled state instead of a half-faded frame. Turning it
off would not reveal motion — it would make every still catch a random point
mid-entrance and fill the geometry review with findings about washed-out text.

To check the accessibility axis deliberately, re-run the capture with
`--reduced-motion`: the same routes must then collapse to ≤1 distinct frame.
Still animating under that flag is a P1 accessibility failure.

```bash
env QA_SHOTS_ROOT="$QA_CAPTURE_DIR/reduced-motion" node --experimental-strip-types "$S/screenshot.ts" --url "$QA_URL" --repo-slug "$QA_SLUG" --run-id "$RUN_ID" \
  --pages "$PAGES" --viewports 1440 --reduced-motion --app "$TARGET" $AUTH
```

## step-3.7-interaction

Screenshots show the settled page. This step uses it, on `--before` and
`--after` (never `--live`: that is production, and a finding there cannot be
fixed in this run). Each page is loaded once with its data held, then every
visible button is pressed on a fresh load with everything that could write held,
and the page is loaded once more at a real phone height to ask whether every
item on it can be reached.

```bash
CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" \
node --experimental-strip-types "$S/interaction-check.ts" --url "$QA_URL" --pages "$PAGES" --repo "$TARGET" $AUTH
```

Each `INTERACTION <route> <kind> <detail>` line is a **P1 finding**, fixed in
step-4.5 like any other:

- `no-feedback` — nothing a visitor can see changed within 150 ms of the click:
  no text, no element appearing, vanishing or moving, no dialog, no navigation,
  no theme or ARIA state. A button that only greys out or fades does not count;
  the control must say what it is doing ("Saving…"), or the item must leave its
  list, before the server answers.
- `blank-while-loading` — one second after the HTML arrived, with its data
  still on the way, the main region showed no text, image or progress
  indicator, or a large iframe had not loaded with nothing around it.
- `unpressed` — a button no click could reach (an overlay over it, say).
- `cut-off` — at 390×844, a box that clips its content (`overflow: hidden` or
  `clip`) holds items no scroll a visitor can make brings into view: each item
  is scrolled into view by the page and every box that scrolls, and is still
  off screen or outside its box. The line names the box and how many items it
  shows and hides. Fix it in the page: lift the cap so the page scrolls, or let
  the box scroll. It exists because a list capped to a fixed height can hide half
  its rows on a phone for months while `/qa`'s phone screenshots, 1600 px
  tall, hold every row inside the cap. While a modal dialog is open, only
  its own boxes are scanned: the page behind it is hidden and scroll-locked by
  design, as the covered check already reads it.
- `covered` — at 390 px with a touch pointer, a tap on a visible control's
  centre or corners landed on another control instead: the neighbour's hit
  area, grown to 44px for a touchscreen, lies over it. Stacked text links do
  this when their lines sit closer than their grown areas (a list of stacked
  titles then opens the neighbouring item). Nothing is pressed for it.
- `unloadable` — the route did not load; the run exits 1.
  `unloadable this machine's network changed during all 4 tries …` is not a
  finding about the page: a container starting or stopping here cut its files on
  every try, so that load was not judged and the route's later checks did not
  run. Run the command again. A load cut fewer times is loaded again by itself
  and leaves only a progress line on stderr.
  `unloadable the page was still loading after 90 s, so it was not checked: …`
  names the file it was waiting for, or says its buttons kept changing. Run it
  again on a quieter machine. The same address again is a fault in the page:
  fix the page.

`--checks cut-off` runs that check alone: nothing is pressed and no stamp is
written, so it may point at a deployed site. That is how a live page is checked
for it, and how a fix for one is confirmed after its deploy.

**Held means never sent**: every non-GET request, every fetch/XHR, every
WebSocket and every service worker. A plain HTML form's POST, which the browser
sends as a page navigation, is answered locally with a 204 rather than held —
held open, it tore the page down and wedged the run — so it is still never sent
and the page stays up to be read. Each press gets a fresh browser context, so
nothing an earlier press stored carries over: a press that saves a collapsed
section to `localStorage` would otherwise hide the buttons every later press
was counted against. The hold is never lifted before that page closes: it is
armed in the page itself as well as on the route, because a keepalive fetch or
a beacon sent from `pagehide` or `beforeunload` leaves through the browser past
any route. Lifting the hold to reload between presses lets an editor that saves
on its way out write to the real data store on every press. That is also why
this step never runs against `--live`; a correct hold does not make `--live`
allowed. GET navigations are not held, so a GET
endpoint with a side effect is the one thing this can still trigger. Dialogs are
dismissed. It cannot see the RESULT a save shows once the server answers — that
half is still the reviewer's, from the running app.

A control whose correct response is off screen (a copy-to-clipboard button) can
carry `data-qa-feedback="<reason>"`; it is skipped and listed as `SKIPPED` with
the reason, which the reviewer accepts or rejects. It is never the way out of a
real `no-feedback`. The option a set already has selected — `aria-selected`,
`aria-pressed` or `aria-current` on it, or `aria-checked` on a radio — is listed
the same way ("already the selected option"): pressing it again correctly
changes nothing, and the aria state is what says so to a screen reader too. A
toggle that styles its selected option without that state is the page's defect,
fixed in the page. A button behind an open modal dialog — inside an
`aria-hidden="true"` subtree while an `aria-modal` dialog shows — or inside an
`inert` one is listed too ("hidden from every visitor"): no one can reach it by
design. `aria-hidden` with no modal open exempts nothing, since it hides a
button from a screen reader and not from a mouse, and an overlay without that
marking is still an `unpressed` finding.

Each load is settled before anything is counted or pressed: for 1.2 s, no page,
script, stylesheet or data request of the page's own was on its way, and the
buttons and the text held still. Images, fonts and embedded frames are not
waited for. Text that alone never stops changing is accepted 8 s after the last
request. A load not settled 90 s after it began is `unloadable`, and its route
is checked no further. A page that shows no button to press is loaded and listed
once more, 8 s after it answers, before that is believed. Both halves of the wait are needed: a client
app can go quiet and only then draw its buttons, and on a busy machine a loading
screen holds still while its scripts are on their way, so either half alone
passes a page with none of its buttons pressed.

A clean run (exit 0) stamps the tree, and `mark-qa-done.ts --tree` refuses a
served app without that stamp (exit 3), so step-6 cannot mark a tree whose
buttons were never pressed. Why this exists: a form that sits blank for seconds
while its data loads, and a button that gives no sign it was pressed, both pass
a screenshot review — the shots show only the settled page.

Exit 7 is `qa: skipped — Playwright unavailable (<reason>)`: no stamp is written,
so `mark-qa-done.ts --tree` refuses, and the report says the check was skipped.

## step-3.5-a11y

Only with `--a11y`:

```bash
node --experimental-strip-types "$S/a11y.ts" --url "$QA_URL" --pages "$PAGES" --viewports "$A11Y_VIEWPORTS" $AUTH
```

`$A11Y_VIEWPORTS` means the requested widths, or `1440` when none were requested.

Read the per-page axe findings and fix confirmed, ready issues. An automated scan is not proof of full accessibility; name what it did not examine.

## step-4-stamp-sight

**A brief that asks for measurements is exactly what a blind agent can satisfy.** When image `Read` breaks mid-session (a harness hook timing out is enough), the step-4 subagent keeps returning confident, correctly-formatted findings computed with its own pixel-arithmetic scripts in Bash, and the orchestrator reads them as a visual review that never happened. The numbers are not wrong — they answer a narrower question. Three cards come back "aligned" (equal heights, bodies at the same y, equal bottom gaps: all true) while visibly ragged, because the closing lines wrapped to different LINE COUNTS and nothing measured that. A sighted reviewer catches it on its first pass.

So the brief is not the gate. Burn a random code into the pixels of every shot and make the reviewer hand it back:

Run ONE of these two, once per shot folder. A second stamp adds a second strip
and removes the first one's record:

```bash
# Under /implement, shots of a working-tree build (--before without --dist, a --mode before candidate, a qa:render pass):
CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" node --experimental-strip-types "$S/sight-check.ts" stamp \
  --dir "$CAPTURE_DIR" --repo "$TARGET" --served-tree "$SERVED_TREE"
# Every other run (--after, --live, --dist, or any standalone run): no --repo, so no record and no marker
node --experimental-strip-types "$S/sight-check.ts" stamp --dir "$CAPTURE_DIR"
# -> QA_SIGHT_CODES=<path>  QA_SIGHT_COUNT=<n>
```

With `--repo` the stamp exits 7 when the target's tree has moved since
`SERVED_TREE` was taken (an edit after the build): rebuild, re-shoot, stamp again.

A 6-character code per shot, appended in a strip BELOW the image so every y-coordinate in the page is unchanged and the reviewer's geometry stays valid. The code exists in the pixels and nowhere else — not in the DOM, not in the served HTML, not in the PNG's bytes as text, and **not in the run dir**: `QA_SIGHT_CODES` deliberately points outside it, because a codes file sitting next to the PNGs is a text answer to a picture question. Never paste the codes into the brief.

The stamp is drawn by ImageMagick when `magick` is installed and by Playwright (`sight-stamp.ts`) when it is not — the same strip either way. This step HALTS on exit 3 (neither ImageMagick nor Playwright available) or 4 (no PNGs, the stamp rendered blank because no font resolved, or a deck the manifest lists is missing slide shots — it names the route and each missing file: run `step-3.8-deck` into this folder, then stamp again). A review that cannot be proven sighted must not be dispatched at all — an unstampable run is a broken harness, not a run to push through.

Both halves run outside the model (Node, and a headless browser when there is no ImageMagick), so this gate still fires when the ORCHESTRATOR's own image `Read` is dead — which is the condition it exists for.

## step-4-fresh-review

Dispatch a fresh-context reviewer (in T3 Code, its `delegate_task`; in Claude Code, the `Task` tool; elsewhere, the harness's subagent or a new session). Choose a vendor that neither wrote nor fixed the change, where one that can open images is available: establish the writer set first, every provider that wrote the pages or their fixes, as `.agents/skills/review/SKILL.md` § Original authors says, and make that choice again for every later dispatch, step-4.5's re-check and every render fix iteration included, with whoever wrote the fix added to the set. A machine with one model CLI uses a fresh context of that model, and the report says the reviewer was not independent of the author.

The brief MUST demand geometry and measured numbers, not presence. Paste [references/review-rubric.md](references/review-rubric.md) into the brief verbatim — a reviewer catches only what it has thresholds for, and "looks fine" is the failure mode the rubric exists to prevent.

```
You are a visual-QA reviewer. Open each PNG under <run-dir> with your harness’s image-viewing tool.

SIGHT CODE — do this first, per shot. Each PNG carries a dark strip along its
bottom edge reading "QA SIGHT CODE  XXXXXX". Transcribe that 6-character code
for EVERY shot, as `<filename> = <code>`, before any finding. It is harness
chrome: never a finding, never a contrast or collision defect, and it is not
part of the page under review. If you cannot open an image, write
`UNREADABLE <filename>` for it and report the failure. Do not substitute pixel arithmetic
run from Bash: it produces exactly the report shape asked for below and it is
not a visual review. Reporting one as the other is the failure this instruction
exists to stop.

For each shot: (1) describe what renders; (2) check element COLLISIONS / overlap
with explicit pixel measurements (e.g. "card at y=420 overlaps footer at y=410,
~10px"); (3) work the rubric below and report a MEASURED value against every
threshold you can check from the image — not "contrast looks fine" but "body
#6b7280 on #ffffff = 4.83:1, passes". A threshold you cannot measure from a PNG,
say so and skip it; do not guess.

Rubric (thresholds, severity ladder, edge-state axes, known false positives):
<paste references/review-rubric.md>

MOTION. `<run-dir>/motion/manifest.json` lists what each route DECLARED
(name, target, duration, delay) and `<run-dir>/motion/<qaShotSlug(route)>-<width>-t*.png` is
a frame burst at 0/120/260/520ms with animations running. Work the rubric's
Motion section against both; its severities are the only ones that apply.

FONT EVIDENCE. These shots may be drawn in a fallback font, by route, width and
capture phase (motion frames or the settled still). Work the rubric's Font
evidence section for each one listed; every other shot was captured with its
fonts loaded.
<paste every `font:` line the screenshot run printed, or "none">

HEIGHT EVIDENCE. These stills' parts may not reach the page's foot, by route and
width. Work the rubric's Height evidence section for each one listed. For every
other still the run saw no height change and no short part (on a still the
list evidence calls "cut", none above the cut); a page that stopped
reporting its height partway is not listed, so content missing at a foot is
still judged on its own.
<paste every `height:` line the screenshot run printed, or "none">

LIST EVIDENCE. These stills stop part way down a list that keeps loading
("cut"), or were taken while rows may still have been arriving ("still
loading"), by route and width. Work the rubric's List evidence section for each
one listed; no other still was cut or ran out of time.
<paste every `list:` line the screenshot run printed, or "none">

NETWORK EVIDENCE. This machine's network changed during every try at these
captures, so files of the page were dropped before it was drawn, by route and
width. Work the rubric's Network evidence section for each one listed, on its
still and its motion frames; no other capture lost a file this way.
<paste every `network:` line the screenshot run printed, or "none">

Design intent: <paste the SPEC/design or describe the page's purpose>.

The deterministic layer (contrast, tells, token drift) was already scanned AND
fixed before these shots were taken (steps 2.6-2.7), so this page is the cleaned
version. Your job is the judgment a rule can't make — collisions, hierarchy,
balance, whether it actually reads right, and whether the motion is worth having.
Do not re-litigate impeccable's domain.

Return every finding with a P0-P3 severity per the rubric's ladder, the measured
value that justifies it, and a drift classification where it applies.
Zero findings is a permitted answer; do not pad.
```

### Verify the review

Verify the still codes before accepting any findings. Save one file per reply
and pass one `--response` per file. A denial about an image applies only to the
reply that contains it. The gate combines positive evidence across replies.

```bash
# Stamped with --repo: record the sighted review mark-qa-done.ts reads (a render pass writes no manifest — drop --manifest)
CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" node --experimental-strip-types "$S/sight-check.ts" verify \
  --codes "$QA_SIGHT_CODES" --response "$QA_FIRST_REPLY" --response "$QA_SECOND_REPLY" \
  --repo "$TARGET" --manifest "$CAPTURE_DIR/manifest.json"
# Stamped without --repo (--after, --live, --dist, standalone):
node --experimental-strip-types "$S/sight-check.ts" verify \
  --codes "$QA_SIGHT_CODES" --response "$QA_FIRST_REPLY" --response "$QA_SECOND_REPLY"
```

Exit 0 prints `SIGHTED — n/n images verified`. The verifier matches replies
to their filenames and accepts one wrong character only if the answer is
consistent with exactly one stamped image. It reports any such corrections
without printing the expected codes. With `--repo` it prints
`recorded sighted-<slug>-<tree>`. Exit 7 means the tree moved since the stamp,
or the shots were stamped without `--repo` or for another target; exit 8 means
a shot the manifest lists was never stamped, so never proven seen. Both write no
record and halt like 6. Exit 6 means one or more images still need independent evidence. Exit 5 means no usable stamps exist. **Either one holds the release.** Treat any reviewer report of degraded or unreadable images as a failure of visual coverage, even if other images verify.

**Recover it yourself, in this order.** Repair missing captures or files first. For an incomplete visual reply, send only the images still outstanding to a fresh reviewer that did not write the change, keep the findings already checked, and save the new reply in its own file: it is another `--response` when the verifier runs again. Never send the expected codes to any reviewer.

**When it fails, route around it — the fallback is the review chain on another vendor, not a retry.** Use it when the reviewer you dispatched cannot open images at all. `adversarial-review` puts the review on a different vendor from the author — the independence the review gate wants anyway. The brief names the PNG paths the reviewer must open. Two settings make the chain able to look, and both are load-bearing: `POLICY_CHAIN_GROK_TOOLS=read_file` lets Grok open the PNGs (its default path reads no local files and answers "cannot see", exit 0), and `POLICY_CHAIN_VALIDATOR` runs `sight-validate.ts` on every vendor's answer before the chain accepts it, so a vendor that did not see is passed over for the next one instead of ending the walk. One wrong character in a code still counts, when it is given for the right file name and only one stamp could match.

The chain also needs the UI's authors, as every adversarial review does (the review skill's § Original authors): `POLICY_CHAIN_AUTHOR_VENDORS` names every provider that wrote the pages or their fixes, and in T3 Code `POLICY_CHAIN_AUTHOR_THREAD_ID` names the original writing thread. Run it in this thread's own shell and wait for it to exit: the program picks the independent reviewer.

The artifact it reviews is the list of PNG paths in `$CAPTURE_DIR` — the directory this pass stamped, which a served run, a replacement pass, a `cli` run and a render pass all have; only a served screenshot run also writes a manifest.

```bash
BATCH=1 # the next number for each further batch
find "$CAPTURE_DIR" -maxdepth 1 -name '*.png' | sort > /tmp/qa-shots-$RUN_ID.txt
POLICY_CHAIN_AUTHOR_THREAD_ID="<writing thread id>" POLICY_CHAIN_AUTHOR_VENDORS="<all writer providers>" \
POLICY_CHAIN_GROK_TOOLS=read_file POLICY_CHAIN_VALIDATOR="$S/sight-validate.ts" QA_SIGHT_CODES="$QA_SIGHT_CODES" \
node --experimental-strip-types .agents/skills/review/policy-review.ts adversarial-review \
  /tmp/qa-shots-$RUN_ID.txt /tmp/qa-brief-$RUN_ID.txt \
  > /tmp/qa-review-$RUN_ID-$BATCH.txt
node --experimental-strip-types "$S/sight-check.ts" verify --codes "$QA_SIGHT_CODES" --response /tmp/qa-review-$RUN_ID-$BATCH.txt
```

The brief file carries the same text as the subagent brief above — rubric, sight-code instruction, font, height, list and network evidence, design intent, and the absolute path of every PNG to open — and still never the codes. A run split between reviewers or batches gives each one that same filled brief, its evidence sections included. Max **8 images per call**; a bigger run is batched, each batch with its own `BATCH` number and so its own reply file; each batch's list file names only its own PNGs and each batch is checked against a codes file holding only its own shots' rows (`grep` them out of `$QA_SIGHT_CODES`, and pass that file as `QA_SIGHT_CODES` to both commands). A vendor that cannot open an image cannot return the codes, so the same gate refuses its answer: when no reviewer in the chain can see, the chain exits non-zero with an empty reply, the review HALTS, and the report says the visual review did not happen.

The block's own `verify` proves this one reply. Then run the recorded `verify` above with every reply this pass collected, one `--response` each, so the record covers every image; for a render pass omit `--manifest`, and for a pass stamped without `--repo` omit both.

If recovery still fails, leave the QA marker absent, report the reviewer or capture failure and what it leaves unchecked, and carry on with the checks that can run without it. Never ask the user to read codes back or to stand in for the review.

Adjudicate every finding against the app’s actual design intent. Fix each confirmed, ready finding in this session, including P2/P3. Reject a false positive or unsupported taste suggestion with its reason; severity alone is not a deferral. Under `/implement` every confirmed finding goes back to the row being built and is fixed there before it lands — never to a new roadmap row such as "fixes from R4's QA"; a finding on a page outside that row's outcome follows `.agents/skills/implement/SKILL.md` § findings-stay-in-row. A standalone `/qa` adds no row either: it fixes what it confirms in this session.

**A clean run is a floor, not a verdict.** A generic font at a flat type scale passes every numeric threshold in the rubric. Say what the rubric could not check (focus order, screen-reader output, perceived performance) rather than letting a green report imply it was covered. Motion is no longer on that list — it is captured and graded (step-3.6); if you find yourself writing "motion cannot be checked from a still", the motion evidence went unread.

## step-4.5-fix-reverify

Fix every confirmed, ready finding from step 4 and every INTERACTION failure from step 3.7.
For a render-only target, rerun step 5b under a new pass name and review its new PNGs; it has no
server, browser interaction check or screenshot command. For served targets,
follow step 2.7's mode-aware rebuild/candidate sequence, then **re-run
`interaction-check.ts` until it exits 0**. For replacement screenshots,
keep the server's run ID and use `env QA_SHOTS_ROOT=<QA_CAPTURE_DIR>/passes/<unique-pass>`
before the screenshot command. This preserves earlier evidence inside the same
owned run directory. Read the new capture directory from the manifest and use
it for stamping and review; do not stamp or review the old directory. Run
`step-3.8-deck` again with that directory as `$CAPTURE_DIR`, so a deck's
replacement shots and `fit` checks come from the fixed build.
**Re-run `step-4-stamp-sight` on the new shots** (with the `SERVED_TREE` taken
before the rebuild), then dispatch a **fresh** visual-QA reviewer — not the one
that reviewed the first pass, and not the vendor that wrote the fix where
another can see — to confirm the fixes and check for regressions. Re-stamping is
not optional: fresh PNGs carry no codes, and reusing the first pass's codes
would let a reviewer pass this round by quoting what it read last round. Its
reply passes `sight-check.ts verify` against the new codes with the same
`--repo`/`--manifest` flags, the same halt and the same recovery. Skip this
step only when no accepted finding remains and interaction checks pass.

## step-4.7-explain

Say what was wrong and what changed in plain words — words that survive deleting every file path. Cover both the deterministic and visual fixes; keep implementation detail for what helps explain the result. This is what the user reads.

Example: "Two things: the hero headline used a dated bounce animation, now a clean ease-out. A card on the pricing page overlapped its footer by ~12px at phone width; the card now clears it. Nothing else surfaced."

## step-5-cli

For `cli`/library targets, the repo declares its command as a `qa:cmd` script
in `package.json`. Run this as its own tool call so its exit status is the
command's status, with stdout captured directly:

```bash
npm --prefix "$TARGET" run --silent qa:cmd > "$QA_CAPTURE_DIR/cli-stdout.txt"
```

Read the captured file in a separate tool call. No screenshot or visual
review applies. The captured stdout and the original execution result are
the evidence; report any nonzero exit status as a failed run. Do not combine
the execution with a later read or cleanup that could replace its status.
Say "no UI surface — captured command output instead."

## step-5b-render

For `render` targets — anything with a visual output that isn't a served web page (TRMNL Liquid, HTML-to-image). The repo declares its `qa:render` script in `package.json`; it produces the PNG(s) itself, reading `$QA_OUT`. Every render pass, the first and each fix iteration, writes into a new directory of its own beneath `QA_CAPTURE_DIR`; substitute a literal pass name not used before in this run (`render-1`, `render-2`, …):

```bash
SERVED_TREE=$(CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" CODEX_REVIEW_REPO="<owned repo root>" node --experimental-strip-types .agents/skills/review/code-review.ts --snapshot)
export QA_OUT="$QA_CAPTURE_DIR/passes/<render-pass>"
mkdir -p "$QA_OUT"
(cd "$TARGET" && npm run --silent qa:render)
```

Take `SERVED_TREE` right before every render pass, as above: step 4 stamps the
pass with `--repo "$TARGET" --served-tree "$SERVED_TREE"` and verifies with
`--repo "$TARGET"` and no `--manifest` (a render pass writes none).

The PNG(s) under `$QA_OUT` ARE the screenshots — no serve, no `screenshot.ts`.
Use that directory as `$CAPTURE_DIR`, continue through `step-4-stamp-sight`,
then `step-4-fresh-review`, including every render fix iteration. A pass that
reused an earlier directory would leave behind any image the new render no
longer writes, already stamped, and `sight-check.ts stamp` would stamp it again
and send it to review as current. The reviewer's brief for a render pass drops
the MOTION paragraph: a render pass writes no `motion/` directory. This is how
`/qa` guarantees it can always render the thing it's working on: if a target
can't be served, it declares how to render itself.

## step-5c-email

For `email` targets — an app that emails clients or customers declares a
`qa:email` script (a newsletter, a survey); an email only the user or their
team reads does not. A local render at phone width is not enough: a phone mail
client in dark mode can split text mid-word and hide a logo that every local
render showed. So an email is QA'd on a delivered copy.

An email app also declares `qa:email-render` (`node --experimental-strip-types <file>`), a
program that prints its email for a fixed sample. `qa-targets.ts` builds it at
the change's base and now, and a change that leaves the email byte-for-byte the
same owes no delivered copy: only an email that itself comes out different
does. A new email app gets both scripts.

```bash
npm --prefix "$TARGET" run --silent qa:email > "$QA_CAPTURE_DIR/email-test-send.txt"
```

Read the file: the app prints how a test copy is sent (a button only the user
presses, say) and where it arrives. Then ask the user, as one numbered question with lettered choices, to send
the test copy and look at it on their phone's mail app with dark mode on, and on
a computer: a. it looks right; b. what is wrong (their words). Halt for the
answer. A problem they name is fixed in this run and asked again with a new test
copy. Only "looks right", in their words, finishes the target: pass them to
`mark-qa-done.ts --delivered "<their words>"` with `--tree` (step-6), which
refuses an email target without them. No server, screenshot or interaction
check applies.

## Cloudflare portal recipe

A Cloudflare-hosted site behind Cloudflare Access is not a dead end. Three doors, pick by the question:

| Question | Door |
|---|---|
| Is the DATA / logic right? | Read the production store directly — e.g. `npx wrangler d1 execute <db> --remote --command "<sql>"`, or `npx wrangler kv key get <key> --namespace-id <id> --remote`. No server, no browser. Beats a screenshot for data-correctness. |
| Does the live page RENDER right? | `/qa <site> --live` with an Access service token: name its 1Password item in `QA_ACCESS_OP_ITEM` (or set `QA_CF_ACCESS_ID` / `QA_CF_ACCESS_SECRET`). The Access app needs a Service Auth policy for that token; then the gated URL returns 200 (headers resolved inside `screenshot.ts`, never on stdout). |
| Pre-commit layout of uncommitted edits? | `--before`; astro-cf auto-falls-back to `astro dev` if workerd won't boot. No CF bindings on the fallback, so pair it with the data read above. |

**Walking a page as a person.** Some apps treat a service token alone as a MACHINE and answer every page with "service tokens cannot access this page". If the app's wrangler config declares `PROBE_ACTS_AS = "<client id> <email>"`, the app treats the token plus an `X-Portal-Act-As: <that email>` header as that person. `serve.ts --live` reads the declaration (`qaProbeActsAs` in `lib.ts`), finds a Worker's URL through the Workers custom-domain registry, and emits `QA_AUTH_ACT_AS`; pass it as `--auth-act-as` to `screenshot.ts`, `interaction-check.ts` and `a11y.ts`. An app that declares nothing gets no header. On `--before`/`--after` the same declaration (with `ACCESS_AUD`) signs the app in locally instead (step-2), except on the `astro dev` fallback, which has no CF bindings.

Never conclude a portal fix is "unverifiable locally" — that conflates *your tool's* browser access with the open database and service-token doors. And never hand a live check to the user as "needs your sign-in" before sending the act-as header: with a service token and `--auth-act-as` the page is reachable without them.

## step-6-teardown

```bash
node --experimental-strip-types "$S/serve.ts" down --runfile "$QA_RUNFILE" --clean
```

Run teardown only after the review. `--clean` stops the recorded server and
removes that run's captures, logs and runfile. With `--keep`, skip teardown and
give the URL, captures directory and literal `down --runfile <path> --clean`
command. Replacement, render and reduced-motion captures live beneath `QA_CAPTURE_DIR`
as described in steps 3.6, 4.5 and 5b, so the same cleanup removes them too. Do not
clear images with shell `rm`. A restart preserves captures for their review.
If the fix loop kept a separate baseline, run its recorded teardown command as
well after the comparison review; do not lose its runfile when switching to the
candidate's output fields. The step-4.7 plain-English summary is the result the
user sees, not the PNGs.

During initial implementation QA, if QA changed source, finish the implementation
skill's check and coverage-evidence updates before taking the final interaction
evidence and writing the marker. After the visual review completes and fix-now
findings are handled, write the marker:

```bash
# Standalone run: no gate reads this form; it records the run only.
node --experimental-strip-types "$S/mark-qa-done.ts" "$TARGET"

# Under /implement, snapshot the owned repo root containing TARGET after all QA fixes.
POST_QA=$(CODE_REVIEW_LOOP_ID="${CODE_REVIEW_LOOP_ID:-${T3CODE_THREAD_ID:-}}" WORKBENCH_THREAD_ID="${T3CODE_THREAD_ID:-}" CODEX_REVIEW_REPO="<owned repo root>" node --experimental-strip-types .agents/skills/review/code-review.ts --snapshot)
node --experimental-strip-types .agents/skills/qa/scripts/mark-qa-done.ts --tree "$POST_QA" "$TARGET"

# An email target adds the user's words on the delivered copy (step-5c-email):
node --experimental-strip-types .agents/skills/qa/scripts/mark-qa-done.ts --tree "$POST_QA" --delivered "<the user's words>" "$TARGET"
```

With `--tree` it writes `/tmp/qa-done/<slug>-<tree-sha>`, which is what `validate.ts --require-qa` reads. The change-set key both forms also write is legacy and unread. The tree key exists because a tree SHA names the bytes QA looked at, survives the commit, and moves when a later `/qa` edits source, so an earlier target's marker stops matching and that target runs again.

**Write the marker only here, and only after the review passed.** `mark-qa-done.ts --tree` itself refuses a served app whose interaction check has not passed on that exact tree, and any target but a CLI or email one with no sighted review recorded on that exact tree (a served one's verified with `--manifest`). So the last `verify --repo` must run after the last source edit: an edit after it moves the tree, and the marker refuses until the shots are retaken, stamped and reviewed again. It is the single piece of evidence `/implement` accepts that a UI was actually looked at. A marker touched early — or by hand to get past a gate — is the gate lying, and the next thing that happens is a UI shipping on a green run that nobody saw.

## Standalone finish

Follow .agents/skills/close/references/auto-close-gate.md § Caller ownership before any
close: a nested QA returns its evidence and markers to the producer that called
it. Only a standalone run proceeds to that gate after confirmed findings are
resolved and verified. Show requested visuals through the harness's rendering tools (in T3 Code, `html_render`) before
capture cleanup; do not leave the user only paths to deleted files.

## Examples

### Example 1 — before-commit QA of a portal's projects page

`/qa apps/web/portal /projects --before`. step-0 resolves the portal's directory, then sets TARGET to this thread’s returned worktree; run-id stamped. step-1 detects `astro-cf` (no config read); the explicit `/projects` arg overrides route discovery. step-2 builds the working tree and serves on :8813 (its D1 databases get their migrations, not production's rows, so pages render empty states in `--before`; use `--live` or a direct data read for data). step-3 shoots projects at 1440/820/390 -> manifest printed. step-4 dispatches the fresh-context reviewer. step-6 tears down the owned server.

### Example 2 — after-commit, multi-page, keep server up

`/qa apps/web/billing / /clients --after --keep`. step-2 builds a clean HEAD worktree (uncommitted edits excluded), serves it. step-3 shoots both routes. `--keep` leaves the server live; the URL + teardown one-liner are printed for interactive driving.

### Example 3 — CLI target

`/qa some-cli-repo`. detect-app returns `cli` (a `qa:cmd` script in its `package.json`). step-5 runs `npm run qa:cmd`, captures stdout to the run dir, reports "no UI surface."

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `detect-app: unknown app type` | Node-server / CLI / render target with no `qa:*` script | add a `qa:serve` / `qa:cmd` / `qa:render` script to the repo's `package.json` |
| `discover-routes: no-src-pages` / `no-static-routes` | the repo has no routing dir at all (`src/pages/`, `pages/`, `app/`, `src/app/`), or only dynamic/private/error routes | pass explicit `page ...` args for the routes to shoot; `/qa` never fabricates one |
| `build failed` | the repo's `npm run build` is red | fix the build in the target repo first |
| `server never came up` | slow boot / crash | check the printed `server.log` tail. A busy default port is no longer a cause — with no `--port`, `serve.ts` scans upward from 8813 for a free one |
| `the listener is NOT this run's process group` | a server from another repo or session already holds the port and answers 200 | stop that process or pass `--port <free-port>`. `/qa` refuses it deliberately: accepting it means an entire review pass grades a different application |
| `qa: BLANK CAPTURES` (exit 8) | the shot is (near-)uniform — almost always sections that fade in on scroll, since a `fullPage` shot does not scroll | the capture now scroll-walks the page and forces `[data-animate]`/`[data-aos]`/`[data-reveal]`/`.reveal`/`.fade-in`/`.animate-on-scroll` visible before shooting, and draws content the browser skips until scrolled to (`content-visibility: auto`), so a list that scrolls in its own box low on the page is drawn; if a site hides content under some OTHER selector, add it to that rule in `scripts/screenshot.ts`. A genuinely near-empty page (bare 404, one-line confirmation) is the false positive — re-run with `QA_INK_FLOOR=0`. Never review a shot the gate rejected: a reviewer handed a white image critiques the whitespace and returns confident findings about nothing. |
| blank screenshots that survive the gate | SPA needs a wait/selector | the Node capture uses `networkidle`; add a mask or raise the timeout |
| `qa: IDENTICAL SHOTS` (exit 6) | every route rendered the same image — auth wall, dead client routing, or a catch-all | `curl -sI <url>/<route> \| head -3` to see the redirect. On `--live`, attach an Access service token (§ Cloudflare portal recipe) — otherwise `--before` bypasses the gate. Never review the shots as-is. |
| `qa: UNSUCCESSFUL RESPONSES` (exit 9) | a route answered 4xx/5xx or not at all — a gated app's machine 403 carries a full page of ink, so the blank and identical-shot gates cannot see it | a 403 on a gated app: pass `--auth-act-as` (the "service tokens cannot access this page" row below); a page that answers its error by design (an app's not-found screen at an unknown address answers 404, drawn in its own frame): name it to `screenshot.ts` and `interaction-check.ts` with `--expect-status "<route>=<code>"`, which allows that code on that route only; anything else: fix the route. Never review the shots |
| `INTERACTION <route> unloadable this machine's network changed …` (exit 1, no stamp), `a11y … network changed …; not graded`, or `<WxH>: this machine's network changed …` from `deck-phone-fit.ts` | containers kept starting or stopping on this machine, and Chrome dropped the page's files on all four tries over about a minute | nothing is wrong with the page and nothing was checked: run the same command again. A `network:` line from `screenshot.ts` is the same cause, and the reviewer reads it by the rubric's Network evidence section |
| `INTERACTION <route> unloadable the page was still loading after 90 s, so it was not checked: …` (exit 1, no stamp) | the machine was too busy for the page to finish, or the page asks for something that never answers, polls without a pause, or never stops changing its buttons | the page was not checked: run the same command again on a quieter machine. A repeat on the same address is a fault in the page, fixed there. Never raise the limit to get past it |
| `qa: REDIRECTED OFF-ORIGIN` (exit 7) | navigation landed on a different origin (CF Access / Google sign-in) — catches the single-page case exit 6 structurally cannot | Attach an Access service token (§ Cloudflare portal recipe), or use `--before`. |
| `qa: skipped — Playwright unavailable (<reason>)` (exit 7) | no Playwright could be found or installed — offline, no npm, or `QA_NO_INSTALL=1` | report the skip, never a pass. Fix the reason (network, npm) and re-run; `node --experimental-strip-types .agents/skills/qa/scripts/ensure-playwright.ts` installs it on its own |
| `impeccable: detector unavailable — …` | impeccable is missing and could not be installed, or it crashed | report it as not checked; `npm install -g impeccable@latest` by hand, then re-run step-2.6 |
| `--live` refused | no `--live-url`, no CF Pages project matched the repo name, and no Workers custom domain serves the Worker its wrangler config names (or no Cloudflare credentials) | pass `--live-url <url>`, or use `--before` to build + serve the working tree (the URL is never inferred) |
| a gated app's page shows "service tokens cannot access this page" (or an API says a person is required) | the token reached the app as a MACHINE: no `X-Portal-Act-As` was sent, or the token sent is not the one the app pairs with `PROBE_ACTS_AS` | the target's wrangler config has no `PROBE_ACTS_AS`, or the run bypassed `serve.ts --live`. Pass `--auth-act-as <the email PROBE_ACTS_AS names>` to `screenshot.ts` / `interaction-check.ts`; a sign-in is never the fix |
| auth-gated `--live` shows a login redirect | no Access service token was sent, or the Access app has no Service Auth policy for it | § Cloudflare portal recipe. If you need the DATA not the pixels, read the store directly instead. |
| `wrangler pages dev` won't boot (workerd error) | sandbox can't start the Workers runtime | serve.ts auto-falls-back to `astro dev` (label says "no CF bindings"); verify data with a direct read, not the fallback server |
| `render` command wrote no PNGs | the `qa:render` script didn't write to `$QA_OUT` | it MUST write its PNG(s) to `$QA_OUT` (exported by step-5b); fix the script's output path |

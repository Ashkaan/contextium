// serve.test.ts — pin serve.ts up/down offline on a `static` fixture with stub
// `ss`, `curl` and `node` on PATH: the runfile's contents and the server
// command that WOULD have run (argv + cwd recorded by the stub), the default
// port and the hop off a busy one, --port, --mode after's detached worktree
// under the run's HOME and its removal on down and on every early exit, the
// cli/render refusal (2), an undetectable repo (3), a
// failed build (4), a server that never answers (5), a foreign listener (5),
// --mode live's runfile derived from a pre-seeded Cloudflare registry cache
// with no `op` and no network, and a local database whose migrations or seed
// fail, which stops the run with 8 before any server starts. serve-guards.test.ts
// keeps the pure arg-error rows. The script is spawned, never imported.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/tests/serve.test.ts
//
// peers: ../serve.ts, ./serve-guards.test.ts, ./fixtures/deps/npm-stub.ts

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { qaCfAccountCache, qaRepoSlug } from "../lib.ts";
import { CHILD_LIMIT_MS, waitUntil } from "../../../../packages/test-limits/test-limits.ts";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "serve.ts");
const TMP = mkdtempSync(join(tmpdir(), "serve-test-"));
let RUNFILE = "";

/**
 * process.env without the host's 1Password and Access settings, and with
 * wrangler's Cloudflare credentials replaced by fake ones: the registry is
 * asked with those, the caches below are seeded fresh so nothing is refreshed,
 * and QA_CF_API points at a port nothing listens on in case something is.
 * QA_DEPS_ROOT goes too, so a run that does not set it keeps its packages under
 * its own HOME.
 */
function hermeticEnv(): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env };
  for (const k of [
    "OP_CONNECT_HOST",
    "OP_CONNECT_TOKEN",
    "OP_SERVICE_ACCOUNT_TOKEN",
    "QA_ACCESS_OP_ITEM",
    "QA_LIVE_URL",
    "QA_CF_ACCESS_ID",
    "QA_CF_ACCESS_SECRET",
    "QA_DEPS_ROOT",
  ])
    delete e[k];
  e.CLOUDFLARE_API_TOKEN = "test-token";
  e.CLOUDFLARE_ACCOUNT_ID = "test-account";
  e.QA_CF_API = "http://127.0.0.1:9";
  return e;
}

// ── stubs ──
const BIN = join(TMP, "bin");
mkdirSync(BIN);
const stub = (name: string, body: string) => {
  writeFileSync(join(BIN, name), body);
  chmodSync(join(BIN, name), 0o755);
};
// ss: nothing listens, unless STUB_BUSY names ports (":8813 :8814") or "all";
// a busy port is held by pid 1 — never this run's process group. STUB_SQUAT
// names a file the server stub creates as it starts: from then on pid 1 holds
// every port, as another session's server that took the port in that gap does.
stub(
  "ss",
  `#!/bin/sh
all="$*"; port="\${all##*sport = :}"
busy="\${STUB_BUSY:-}"
[ -n "\${STUB_SQUAT:-}" ] && [ -f "\${STUB_SQUAT}" ] && busy="all"
case " $busy " in
  *" all "*|*" :$port "*) echo "LISTEN 0 4096 *:$port *:* users:((\\"other\\",pid=1,fd=3))" ;;
esac
`,
);
// curl: the health probe answers unless STUB_DOWN is set, and under STUB_SQUAT
// only once the squatter is in place, so the ownership check always sees it;
// under STUB_NPX_FAIL only once a server has recorded itself, so the attempt
// that died never reads as up
stub(
  "curl",
  '#!/bin/sh\n[ -z "${STUB_DOWN:-}" ] || exit 1\n[ -z "${STUB_SQUAT:-}" ] || [ -f "${STUB_SQUAT}" ] || exit 1\n[ -z "${STUB_NPX_FAIL:-}" ] || [ -s "${STUB_SERVER_LOG}" ]\n',
);
// The stubs' long sleep carries this run's pid, so the kill check below finds
// only this run's server — a bare `sleep 120` also matches every other suite's.
const STUB_SLEEP = `120.${process.pid}`;
// node: the static server — record argv + cwd, then stay up (or die at once).
// The runner itself uses process.execPath, so only its server hits this stub.
stub(
  "node",
  `#!/bin/sh
printf '%s\\ncwd=%s\\n' "$*" "$PWD" > "$STUB_SERVER_LOG"
[ -n "\${STUB_SQUAT:-}" ] && touch "\${STUB_SQUAT}"
[ -n "\${STUB_DIE:-}" ] && exit 1
exec sleep ${STUB_SLEEP}
`,
);
// npm: the astro build fails loudly; a fixture holding .build-ok builds; the
// app's qa:seed script records what it was handed
stub(
  "npm",
  `#!/bin/sh
if [ "$1 $2" = "run qa:seed" ]; then
  printf 'seed persist=%s act_as=%s cwd=%s\\n' "$QA_D1_PERSIST" "$QA_ACT_AS" "$PWD" >> "$STUB_D1_LOG"
  exit \${STUB_SEED_RC:-0}
fi
[ -f .build-ok ] && exit 0
echo "build: boom"; exit 1
`,
);
// npx: the vite/wrangler server — record argv, the two variables a local
// sign-in hands the Worker and each argument on its own line, then stay up; a
// command named by STUB_NPX_FAIL ("wrangler", or "astro preview" for its first two words) dies at once, as
// workerd does when it cannot boot
stub(
  "npx",
  `#!/bin/sh
[ -n "\${STUB_NPX_FAIL:-}" ] && { [ "$1" = "\${STUB_NPX_FAIL}" ] || [ "$1 $2" = "\${STUB_NPX_FAIL}" ]; } && exit 1
if [ "$1 $2 $3" = "wrangler d1 migrations" ]; then
  printf '%s cwd=%s\\n' "$*" "$PWD" >> "$STUB_D1_LOG"
  exit \${STUB_D1_RC:-0}
fi
printf '%s\\nACCESS_JWKS_URL=%s\\nINCLUDE=%s\\n' "$*" "$ACCESS_JWKS_URL" "$CLOUDFLARE_INCLUDE_PROCESS_ENV" > "$STUB_SERVER_LOG"
printf 'arg=%s\\n' "$@" >> "$STUB_SERVER_LOG"
exec sleep ${STUB_SLEEP}
`,
);
// op: never reachable offline
stub("op", "#!/bin/sh\nexit 1\n");
const SERVER_LOG = join(TMP, "server.log");
const D1_LOG = join(TMP, "d1.log");

// ── fixtures ──
// a static site: dist/ to serve, src/pages/ for discover-routes, committed
const SITE = join(TMP, "site");
mkdirSync(join(SITE, "dist"), { recursive: true });
mkdirSync(join(SITE, "src/pages"), { recursive: true });
writeFileSync(join(SITE, "dist/index.html"), "<h1>hi</h1>\n");
writeFileSync(join(SITE, "src/pages/index.astro"), "");
writeFileSync(join(SITE, "src/pages/about.astro"), "");
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" });
git(SITE, "init", "-q");
git(SITE, "add", "-A");
git(SITE, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
// a cli target, an undetectable one, an astro one whose build fails
const CLI = join(TMP, "cli");
mkdirSync(CLI);
writeFileSync(join(CLI, "package.json"), '{"scripts":{"qa:cmd":"node ."}}');
// an email target: QA'd through a delivered copy, never served
const EMAIL = join(TMP, "email");
mkdirSync(EMAIL);
writeFileSync(join(EMAIL, "package.json"), '{"scripts":{"qa:email":"node qa-email.js"}}');
const NONE = join(TMP, "none");
mkdirSync(NONE);
const ASTRO = join(TMP, "astro");
mkdirSync(ASTRO);
writeFileSync(join(ASTRO, "package.json"), '{"dependencies":{"astro":"5"}}');
// an astro site that builds, and an astro-cf one whose workerd will not boot
const astroSite = (name: string, extra: Record<string, string>) => {
  const dir = join(TMP, name);
  mkdirSync(join(dir, "dist"), { recursive: true });
  mkdirSync(join(dir, "src/pages"), { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"dependencies":{"astro":"7"}}');
  writeFileSync(join(dir, ".build-ok"), "");
  writeFileSync(join(dir, "dist/index.html"), "<h1>hi</h1>\n");
  writeFileSync(join(dir, "src/pages/index.astro"), "");
  for (const [file, body] of Object.entries(extra)) writeFileSync(join(dir, file), body);
  return dir;
};
const ASTRO_OK = astroSite("astro-ok", {});
const ASTRO_CF = astroSite("astro-cf", {
  "wrangler.toml": 'name = "astro-cf"\n',
});
// the same, as a Worker: its wrangler config names `main`, so it is served by `wrangler dev`
const ASTRO_CF_WORKER = astroSite("astro-cf-worker", {
  "wrangler.toml": 'name = "astro-cf-worker"\nmain = "dist/_worker.js/index.js"\n',
});
// a site on @astrojs/cloudflare 15: cloudflare.config.ts and no Wrangler config,
// served by `astro preview`, which runs the build in workerd
const ASTRO_CF_CONFIG = astroSite("astro-cf-config", {
  "package.json": '{"dependencies":{"astro":"7","@astrojs/cloudflare":"15","wrangler":"4"}}',
  "cloudflare.config.ts": "export default {};\n",
});
// the same with a D1 database, which only its build names, and migrations for it
const CF_CONFIG_D1 = astroSite("astro-cf-config-d1", {
  "package.json": '{"dependencies":{"astro":"7","@astrojs/cloudflare":"15","wrangler":"4"}}',
  "cloudflare.config.ts": "export default {};\n",
});
mkdirSync(join(CF_CONFIG_D1, "migrations"));
const CF_BUILD = join(CF_CONFIG_D1, ".cloudflare/output/v1/workers/default");
mkdirSync(CF_BUILD, { recursive: true });
writeFileSync(
  join(CF_BUILD, "worker.config.json"),
  '{"name":"cf-d1","compatibilityDate":"2026-10-01","env":{"DB":{"type":"d1","name":"orders","id":"id-orders"}}}',
);
// a Vite Worker behind Cloudflare Access: no network
const GATED = join(TMP, "gated");
mkdirSync(GATED);
writeFileSync(join(GATED, "package.json"), '{"dependencies":{"vite":"7","wrangler":"4"}}');
writeFileSync(join(GATED, ".build-ok"), "");
writeFileSync(
  join(GATED, "wrangler.toml"),
  'name = "gated"\n[vars]\nACCESS_AUD = "aud-one,aud-two"\nPROBE_ACTS_AS = "cli_abc Probe@Example.com"\n',
);

// a Vite Worker with D1: one database with migrations, one whose migrations
// dir is missing, one bound remote; and a qa:seed script of its own
const D1APP = join(TMP, "d1app");
mkdirSync(join(D1APP, "migrations"), { recursive: true });
writeFileSync(join(D1APP, "migrations/0001_init.sql"), "CREATE TABLE notes (id INTEGER PRIMARY KEY);\n");
writeFileSync(
  join(D1APP, "package.json"),
  '{"dependencies":{"vite":"7","wrangler":"4"},"scripts":{"qa:seed":"node seed.js"}}',
);
writeFileSync(join(D1APP, ".build-ok"), "");
writeFileSync(
  join(D1APP, "wrangler.toml"),
  [
    'name = "d1app"',
    "[[d1_databases]]",
    'binding = "DB"',
    'database_id = "id-db"',
    "[[d1_databases]]",
    'binding = "CACHE_DB"',
    'database_id = "id-cache"',
    'migrations_dir = "db/cache"',
    "[[d1_databases]]",
    'binding = "PROD_DB"',
    'database_id = "id-prod"',
    "remote = true",
    "[vars]",
    'PROBE_ACTS_AS = "cli_abc Probe@Example.com"',
  ].join("\n"),
);

mkdirSync(join(TMP, "home"));
const ENV: NodeJS.ProcessEnv = {
  ...hermeticEnv(),
  HOME: join(TMP, "home"),
  PATH: `${BIN}:${process.env.PATH}`,
  STUB_SERVER_LOG: SERVER_LOG,
  STUB_D1_LOG: D1_LOG,
  QA_CF_PAGES_CACHE: join(TMP, "pages.json"),
  QA_CF_WORKERS_DOMAINS_CACHE: join(TMP, "workers.json"),
  QA_CF_ACCESS_ORG_CACHE: join(TMP, "access-org.json"),
};

function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...ENV, ...env },
    timeout: CHILD_LIMIT_MS,
  });
  return { rc: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
}
/** What `KEY` holds after bash evaluates `block` — serve.ts still shellQuotes every value for older readers that `eval` it. */
const bashValue = (block: string, key: string): string =>
  spawnSync("bash", ["-c", `eval "$1" && printf '%s' "\${${key}-}"`, "x", block], { encoding: "utf8" }).stdout;
/** A runfile value as bash reads it back. */
const rf = (key: string): string => bashValue(readFileSync(RUNFILE, "utf8"), key);
const runfileOf = (out: string) => bashValue(/^QA_RUNFILE=.*$/m.exec(out)?.[0] ?? "", "QA_RUNFILE");
const serverLog = () => (existsSync(SERVER_LOG) ? readFileSync(SERVER_LOG, "utf8") : "");
const serverLine = (n: number) => serverLog().split("\n")[n - 1] ?? "";
function down() {
  const r = run(["down", "--runfile", RUNFILE]);
  RUNFILE = "";
  return r;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// serve.ts hardcodes /tmp/qa-shots; the slug carries a cksum of this fixture's
// absolute path, so its run dirs are ours to remove. An --after worktree is under
// the run's HOME (~/.cache/workbench/qa-worktrees), which is inside TMP here.
after(() => {
  if (RUNFILE !== "" && existsSync(RUNFILE)) run(["down", "--runfile", RUNFILE]);
  for (const [root, prefix] of [
    ["/tmp/qa-shots", qaRepoSlug(SITE)],
    ["/tmp/qa-shots", qaRepoSlug(ASTRO)],
    ["/tmp/qa-shots", qaRepoSlug(ASTRO_OK)],
    ["/tmp/qa-shots", qaRepoSlug(ASTRO_CF)],
    ["/tmp/qa-shots", qaRepoSlug(ASTRO_CF_WORKER)],
    ["/tmp/qa-shots", qaRepoSlug(ASTRO_CF_CONFIG)],
    ["/tmp/qa-shots", qaRepoSlug(CF_CONFIG_D1)],
    ["/tmp/qa-shots", qaRepoSlug(GATED)],
    ["/tmp/qa-shots", qaRepoSlug(D1APP)],
    ["/tmp/qa-shots", qaRepoSlug(CLI)],
    ["/tmp/qa-shots", qaRepoSlug(NONE)],
    ["/tmp/qa-shots", qaRepoSlug(ODD_APP)],
    ["/tmp/qa-shots", qaRepoSlug(join(ODD, "apps", "new"))],
    ["/tmp/qa-shots", qaRepoSlug(DEPS)],
    ["/tmp/qa-shots", qaRepoSlug(LOCKED)],
    ["/tmp/qa-shots", qaRepoSlug(LOCKED_WT)],
    ["/tmp/qa-shots", qaRepoSlug(join(TMP, "locked-wt-fail"))],
    ["/tmp/qa-shots", qaRepoSlug(LINKED)],
    ["/tmp/qa-shots", qaRepoSlug(BROKEN)],
    ["/tmp/qa-shots", qaRepoSlug(UNBORN)],
    ["/tmp/qa-shots", qaRepoSlug(MOVED)],
  ] as const) {
    for (const d of existsSync(root) ? readdirSync(root) : []) {
      if (d.startsWith(prefix)) rmSync(join(root, d), { recursive: true, force: true });
    }
  }
  rmSync(TMP, { recursive: true, force: true });
});

// ── refusals before any server ──
test("cli target → 2", () => {
  const r = run(["up", "--repo", CLI, "--mode", "before", "--run-id", "t"]);
  assert.equal(r.rc, 2);
  assert.match(r.out, /cli target has no server/);
});
test("email target → 2", () => {
  const r = run(["up", "--repo", EMAIL, "--mode", "before", "--run-id", "t"]);
  assert.equal(r.rc, 2);
  assert.ok(r.out.includes("email target has no server"), r.out);
});
test("undetectable repo → 3 with detect-app's reason", () => {
  const r = run(["up", "--repo", NONE, "--mode", "before", "--run-id", "t"]);
  assert.equal(r.rc, 3);
  assert.match(r.out, /unknown app type/);
});
test("failed build → 4 with the log tail", () => {
  const r = run(["up", "--repo", ASTRO, "--mode", "before", "--run-id", "t"]);
  assert.equal(r.rc, 4);
  assert.match(r.out, /build failed/);
  assert.match(r.out, /build: boom/);
});
test("no server started on those paths", () => assert.equal(serverLog(), ""));

// ── up --mode before on the static site ──
let pid = 0;
let upOut = "";
test("static before → 0, runfile written", () => {
  const r = run(["up", "--repo", SITE, "--mode", "before", "--run-id", "r1"]);
  upOut = r.out;
  RUNFILE = runfileOf(r.out);
  assert.equal(r.rc, 0, r.out);
  assert.ok(existsSync(RUNFILE));
});
test("runfile under /tmp/qa-shots/<slug>/<run-id>/", () =>
  assert.match(RUNFILE, /^\/tmp\/qa-shots\/site-[^/]*\/r1\/server\.run$/));
test("default port 8813", () => {
  assert.equal(rf("QA_URL"), "http://localhost:8813");
  assert.equal(rf("QA_PORT"), "8813");
});
test("before: working tree, no worktree", () => {
  assert.equal(rf("QA_LABEL"), "working tree");
  assert.equal(rf("QA_WORKTREE"), "");
  assert.equal(rf("QA_SOURCE_REPO"), SITE);
});
test("QA_PAGES from discover-routes, %q-quoted", () => {
  assert.equal(rf("QA_PAGES"), "/ /about ");
  assert.match(readFileSync(RUNFILE, "utf8"), /^QA_PAGES=\/\\ \/about\\ $/m);
});
test("server command: the shared TypeScript static server", () =>
  assert.equal(serverLine(1), `--experimental-strip-types ${join(dirname(SCRIPT), "static-serve.ts")} . 8813`));
test("served from dist/", () => assert.equal(serverLine(2), `cwd=${SITE}/dist`));
test("progress line names type and port", () => assert.ok(upOut.includes("starting static server on :8813"), upOut));
test("QA_PID is the live server", () => {
  pid = Number(rf("QA_PID"));
  assert.ok(pid > 0 && alive(pid), `pid ${pid}`);
});
test("server.log beside the runfile", () => {
  assert.equal(rf("QA_LOGFILE"), join(dirname(RUNFILE), "server.log"));
  assert.ok(existsSync(rf("QA_LOGFILE")));
});
test("the stdout block is what bash evaluates back to the same values", () => {
  const r = spawnSync(
    "bash",
    ["-c", `set -e; source "$1"; printf '%s|' "$QA_PAGES" "$QA_LABEL" "$QA_PID"`, "x", RUNFILE],
    {
      encoding: "utf8",
    },
  );
  assert.equal(r.stdout, `/ /about |working tree|${pid}|`);
});

// ── down ──
test("down → 0, reports pid", () => {
  const r = down();
  assert.equal(r.rc, 0);
  assert.ok(r.out.includes(`torn down (pid=${pid}, worktree=none)`), r.out);
});
test("server killed", () => assert.equal(alive(pid), false, `pid ${pid} alive`));

// ── --port and the hop off a busy default ──
test("--port 9123 used", () => {
  const r = run(["up", "--repo", SITE, "--mode", "before", "--run-id", "r2", "--port", "9123"]);
  RUNFILE = runfileOf(r.out);
  assert.equal(r.rc, 0, r.out);
  assert.equal(rf("QA_PORT"), "9123");
  assert.equal(serverLine(1), `--experimental-strip-types ${join(dirname(SCRIPT), "static-serve.ts")} . 9123`);
  down();
});
test("busy 8813/8814 → 8815", () => {
  const r = run(["up", "--repo", SITE, "--mode", "before", "--run-id", "r3"], {
    STUB_BUSY: ":8813 :8814",
  });
  RUNFILE = runfileOf(r.out);
  assert.equal(r.rc, 0, r.out);
  assert.equal(rf("QA_PORT"), "8815");
  assert.ok(r.out.includes(":8813 is busy — serving on :8815 instead"), r.out);
  down();
});

// ── a server that never answers → 5 ──
test("dead server → 5", () => {
  const r = run(["up", "--repo", SITE, "--mode", "before", "--run-id", "r4"], {
    STUB_DOWN: "1",
    STUB_DIE: "1",
  });
  assert.equal(r.rc, 5);
  assert.ok(r.out.includes("did not come up on :8813"), r.out);
  assert.ok(r.out.includes("server never came up"), r.out);
});

// ── a foreign listener answers the probe → refused, 5 ──
test("foreign listener → refused, 5", () => {
  const r = run(["up", "--repo", SITE, "--mode", "before", "--run-id", "r5"], {
    STUB_BUSY: "all",
  });
  assert.equal(r.rc, 5);
  assert.ok(r.out.includes("no free port in 8813-8853"), r.out);
  assert.ok(r.out.includes("NOT this run's process group"), r.out);
  assert.ok(r.out.includes("pass --port <free-port>"), r.out);
});
// A port free when the scan read it can be taken by another session's
// server before ours binds; ours would move elsewhere, and the run would accept
// the other app on the strength of "it was free at the start".
test("a port taken between the free check and our bind → refused, 5", () => {
  const squat = join(TMP, "squat");
  const r = run(["up", "--repo", SITE, "--mode", "before", "--run-id", "r5b"], {
    STUB_SQUAT: squat,
  });
  assert.equal(r.rc, 5, r.out);
  assert.ok(r.out.includes("NOT this run's process group"), r.out);
  assert.ok(!r.out.includes("accepted (port was free at start)"), r.out);
});
test("foreign attempt's server killed", () => {
  const r = spawnSync("pgrep", ["-f", `sleep ${STUB_SLEEP.replace(".", "\\.")}$`], { encoding: "utf8" });
  assert.equal(r.stdout, "", "stub server still running");
});

// ── every emitted value survives a shell eval: a path with a space, `$`, `&`
// and parentheses comes back as itself. The app sits two levels below its git
// root, as an app in a monorepo does. ──
const ODD = join(TMP, "odd $HOME & (x)");
const ODD_APP = join(ODD, "apps", "web");
mkdirSync(join(ODD_APP, "dist"), { recursive: true });
writeFileSync(join(ODD_APP, "dist/index.html"), "<h1>odd</h1>\n");
writeFileSync(join(ODD, "README.md"), "the repository root, not an app\n");
git(ODD, "init", "-q");
git(ODD, "add", "-A");
git(ODD, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
test("a path that is shell syntax comes back through eval as itself", () => {
  const r = run(["up", "--repo", ODD_APP, "--mode", "before", "--run-id", "q1"]);
  RUNFILE = runfileOf(r.stdout);
  assert.equal(r.rc, 0, r.out);
  assert.equal(rf("QA_SOURCE_REPO"), ODD_APP);
  assert.equal(rf("QA_SRC"), ODD_APP);
  assert.equal(rf("QA_RUNFILE"), RUNFILE);
  assert.ok(existsSync(RUNFILE), RUNFILE);
  assert.equal(serverLine(2), `cwd=${ODD_APP}/dist`);
  const d = down();
  assert.equal(d.rc, 0, d.out);
});
test("after, app below its git root: served from the same app in the HEAD worktree", () => {
  const r = run(["up", "--repo", ODD_APP, "--mode", "after", "--run-id", "q2"]);
  RUNFILE = runfileOf(r.stdout);
  assert.equal(r.rc, 0, r.out);
  const tree = rf("QA_WORKTREE");
  assert.equal(serverLine(2), `cwd=${tree}/apps/web/dist`);
  assert.equal(rf("QA_SRC"), `${tree}/apps/web`);
  assert.ok(git(ODD, "worktree", "list").includes(tree));
  const d = down();
  assert.equal(d.rc, 0, d.out);
  assert.equal(existsSync(tree), false);
  assert.equal(git(ODD, "worktree", "list").includes(tree), false, "down removed the files but not the registration");
});
test("after, an app directory HEAD does not have → 2, named, no worktree left", () => {
  const fresh = join(ODD, "apps", "new");
  mkdirSync(join(fresh, "dist"), { recursive: true });
  writeFileSync(join(fresh, "dist/index.html"), "<h1>uncommitted</h1>\n");
  const r = run(["up", "--repo", fresh, "--mode", "after", "--run-id", "q3"]);
  assert.equal(r.rc, 2, r.out);
  assert.match(r.out, /apps\/new\/ is not in HEAD/);
  assert.equal(git(ODD, "worktree", "list").trim().split("\n").length, 1);
});

// ── --mode after: a detached worktree of HEAD, removed on down ──
/** Where an --after run of `repo` builds, under the HOME the run was given. */
const treeOf = (repo: string, runId: string, home = join(TMP, "home")) =>
  join(home, ".cache", "workbench", "qa-worktrees", `${qaRepoSlug(repo)}-${runId}`);
/** Neither the run's folder nor git's record of it is left. */
function assertNoTree(repo: string, runId: string, home?: string) {
  const tree = treeOf(repo, runId, home);
  assert.equal(existsSync(tree), false, `left ${tree}`);
  const list = git(repo, "worktree", "list");
  assert.equal(list.includes(`qa-worktrees/${qaRepoSlug(repo)}-${runId}`), false, `left git's record:\n${list}`);
}
let wt = "";
test("after → worktree at ~/.cache/workbench/qa-worktrees/<slug>-<run-id>", () => {
  const r = run(["up", "--repo", SITE, "--mode", "after", "--run-id", "r6"]);
  RUNFILE = runfileOf(r.out);
  wt = rf("QA_WORKTREE");
  assert.equal(r.rc, 0, r.out);
  assert.equal(wt, treeOf(SITE, "r6"));
  assert.ok(existsSync(join(wt, "dist")));
});
test("served from the worktree's dist/", () => {
  assert.equal(rf("QA_LABEL"), "HEAD worktree");
  assert.equal(serverLine(2), `cwd=${wt}/dist`);
});
test("worktree registered on the source repo", () => assert.ok(git(SITE, "worktree", "list").includes(wt)));
test("down removes the worktree", () => {
  const r = down();
  assert.equal(r.rc, 0);
  assert.equal(existsSync(wt), false);
  assert.ok(r.out.includes(`worktree=${wt}`), r.out);
});
// A runfile an earlier serve wrote double-quoted its paths (`QA_WORKTREE="…"`)
// and left QA_PID="" for --live; a down after an upgrade must still read it, or
// it reports a teardown while the worktree and its registration stay behind.
test("down reads a runfile in the earlier double-quoted format", () => {
  const old = join(TMP, "old run tree");
  git(SITE, "worktree", "add", "--detach", "-q", old, "HEAD");
  const file = join(TMP, "old.run");
  writeFileSync(file, `QA_LABEL="HEAD worktree"\nQA_PID=""\nQA_WORKTREE="${old}"\nQA_SOURCE_REPO="${SITE}"\n`);
  const r = run(["down", "--runfile", file]);
  assert.equal(r.rc, 0, r.out);
  assert.ok(r.out.includes(`torn down (pid=none, worktree=${old})`), r.out);
  assert.equal(existsSync(old), false, "down left the old run's worktree");
  assert.equal(git(SITE, "worktree", "list").includes(old), false, "down left the old run's registration");
});

// ── --mode after builds against the checkout's dependencies ──
// An app worktree may keep its packages one directory up, in a cache beside the
// worktrees; the HEAD worktree has neither, and its build found none.
const CACHE = join(TMP, "cache");
const DEPS = join(CACHE, "app");
mkdirSync(join(CACHE, "node_modules/vite"), { recursive: true });
mkdirSync(join(DEPS, "dist"), { recursive: true });
writeFileSync(join(DEPS, "dist/index.html"), "<h1>deps</h1>\n");
git(DEPS, "init", "-q");
git(DEPS, "add", "-A");
git(DEPS, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
/** Where the HEAD worktree's node_modules points, or "" when it has none. */
function upDepsLink(runId: string, env: Record<string, string> = {}): string {
  const r = run(["up", "--repo", DEPS, "--mode", "after", "--run-id", runId], env);
  RUNFILE = runfileOf(r.out);
  assert.equal(r.rc, 0, r.out);
  const link = join(rf("QA_WORKTREE"), "node_modules");
  const target = existsSync(link) && lstatSync(link).isSymbolicLink() ? readlinkSync(link) : "";
  const d = down();
  assert.equal(d.rc, 0, d.out);
  return target;
}
test("after: the worktree links the node_modules above the checkout", () => {
  assert.equal(upDepsLink("d1"), join(CACHE, "node_modules"));
});
test("after: the checkout's own node_modules wins over one above it", () => {
  mkdirSync(join(DEPS, "node_modules/vite"), { recursive: true });
  try {
    assert.equal(upDepsLink("d2"), join(DEPS, "node_modules"));
  } finally {
    rmSync(join(DEPS, "node_modules"), { recursive: true });
  }
});
test("after: a node_modules holding only a tool's cache is passed over for the one above", () => {
  mkdirSync(join(DEPS, "node_modules/.vite/deps"), { recursive: true });
  try {
    assert.equal(upDepsLink("d5"), join(CACHE, "node_modules"));
  } finally {
    rmSync(join(DEPS, "node_modules"), { recursive: true });
  }
});
test("after: the search stops short of $HOME", () => {
  assert.equal(upDepsLink("d3", { HOME: CACHE }), "");
});
test("after: down removes the link and leaves the dependencies it pointed at", () => {
  upDepsLink("d4");
  assert.ok(existsSync(join(CACHE, "node_modules")), "down followed the link into the cache");
});

// ── a build runs on the packages its worktree's lockfile names ──
// deps.ts links the worktree to the cache folder for its lockfile's hash before
// any build; the deps stub npm (fixtures/deps/npm-stub.ts) installs offline.
const DEPS_FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "deps");
const DEPS_BIN = join(TMP, "deps-bin");
mkdirSync(DEPS_BIN);
writeFileSync(
  join(DEPS_BIN, "npm"),
  `#!/bin/sh\nexec '${process.execPath}' --experimental-strip-types --no-warnings '${join(DEPS_FIX, "npm-stub.ts")}' "$@"\n`,
);
chmodSync(join(DEPS_BIN, "npm"), 0o755);
const LOCKED = astroSite("locked", {});
writeFileSync(join(LOCKED, "package-lock.json"), readFileSync(join(DEPS_FIX, "a-1.0.0", "package-lock.json")));
git(LOCKED, "init", "-q");
git(LOCKED, "add", "-A");
git(LOCKED, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
const LOCKED_WT = join(TMP, "locked-wt");
git(LOCKED, "worktree", "add", "-q", "--detach", LOCKED_WT, "HEAD");
const LOCKED_ROOT = join(TMP, "deps-root");
const LOCKED_FOLDER = join(
  LOCKED_ROOT,
  `locked-${createHash("sha256")
    .update(readFileSync(join(LOCKED, "package-lock.json")))
    .digest("hex")
    .slice(0, 12)}`,
);
/** Environment for a run whose npm is the deps stub, logging to `log`. */
const depsEnv = (log: string, extra: Record<string, string> = {}) => {
  writeFileSync(log, "");
  return { PATH: `${DEPS_BIN}:${ENV.PATH}`, STUB_NPM_LOG: log, QA_DEPS_ROOT: LOCKED_ROOT, ...extra };
};
const npmCalls = (log: string) => readFileSync(log, "utf8").split("\n").filter(Boolean);
test("deps: before on a linked worktree installs the lockfile's packages before the build", () => {
  const log = join(TMP, "npm-before.log");
  const r = run(["up", "--repo", LOCKED_WT, "--mode", "before", "--run-id", "k1"], depsEnv(log));
  RUNFILE = runfileOf(r.stdout);
  assert.equal(r.rc, 0, r.out);
  assert.ok(r.out.includes(`deps: ${LOCKED_FOLDER} (installed)`), r.out);
  const calls = npmCalls(log);
  const ci = calls.findIndex((c) => c.startsWith("ci "));
  const build = calls.findIndex((c) => c.startsWith("run build"));
  assert.ok(ci >= 0 && build > ci, `npm ci before npm run build: ${calls.join(" | ")}`);
  assert.equal(readlinkSync(join(LOCKED_WT, "node_modules")), join(LOCKED_FOLDER, "node_modules"));
  const d = down();
  assert.equal(d.rc, 0, d.out);
});
test("deps: an install that fails stops the run with 4 before any build", () => {
  const log = join(TMP, "npm-fail.log");
  const wt = join(TMP, "locked-wt-fail");
  git(LOCKED, "worktree", "add", "-q", "--detach", wt, "HEAD");
  const r = run(
    ["up", "--repo", wt, "--mode", "before", "--run-id", "k2"],
    depsEnv(log, { STUB_NPM_MODE: "fail", QA_DEPS_ROOT: join(TMP, "deps-root-fail") }),
  );
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: install failed — /);
  assert.equal(
    npmCalls(log).some((c) => c.startsWith("run build")),
    false,
    "no build ran",
  );
  assert.equal(serverLog().includes("k2"), false);
});
test("deps: after links the HEAD worktree to the lockfile's folder; down removes the link, not the folder", () => {
  const log = join(TMP, "npm-after.log");
  const r = run(["up", "--repo", LOCKED, "--mode", "after", "--run-id", "k3"], depsEnv(log));
  RUNFILE = runfileOf(r.stdout);
  assert.equal(r.rc, 0, r.out);
  const tree = rf("QA_WORKTREE");
  assert.ok(r.out.includes(`deps: ${LOCKED_FOLDER} (reused)`), r.out);
  assert.equal(readlinkSync(join(tree, "node_modules")), join(LOCKED_FOLDER, "node_modules"));
  const d = down();
  assert.equal(d.rc, 0, d.out);
  assert.equal(existsSync(tree), false);
  assert.ok(existsSync(join(LOCKED_FOLDER, "node_modules", "dep-a")), "down left the cache folder");
});

// ── --mode after builds beside the packages it links, and leaves nothing ──
// Astro 7 reads a package path that shares no top-level folder with the site as
// one inside the site, so a build in /tmp with packages linked from the home
// folder failed. LINKED_NPM's `npm run build` stands in for that rule.
/** An `up` that must be refused. One that gets through is torn down here, so a
 *  failing case leaves no server and no folder behind. */
function upRefused(args: string[], env: Record<string, string> = {}) {
  const r = run(["up", ...args], env);
  if (r.rc === 0) run(["down", "--runfile", runfileOf(r.stdout)]);
  return r;
}
/** An `up` that must serve: `check` reads the run, and it is torn down whatever `check` finds. */
async function upServed(args: string[], env: Record<string, string>, check: (tree: string) => void | Promise<void>) {
  const r = run(["up", ...args], env);
  RUNFILE = runfileOf(r.stdout);
  try {
    assert.equal(r.rc, 0, r.out);
    await check(rf("QA_WORKTREE"));
  } finally {
    if (r.rc === 0) assert.equal(down().rc, 0, "down failed");
    RUNFILE = "";
  }
}
const commit = (dir: string) => {
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init");
  return dir;
};
const LINKED = commit(
  astroSite("linked", {
    "package-lock.json": readFileSync(join(DEPS_FIX, "a-1.0.0", "package-lock.json"), "utf8"),
  }),
);
const LINKED_NPM = join(TMP, "linked-npm");
mkdirSync(LINKED_NPM);
writeFileSync(
  join(LINKED_NPM, "npm"),
  `#!/bin/sh
set -eu
[ "$1" = ci ] && exec '${join(DEPS_BIN, "npm")}' "$@"
root="$(realpath "$HOME/.cache/workbench")/"
for p in "$(realpath node_modules)" "$(pwd -P)"; do
  case "$p/" in "$root"*) ;; *) echo "build: $p is outside $root"; exit 1 ;; esac
done
echo built > dist/built.txt
`,
);
chmodSync(join(LINKED_NPM, "npm"), 0o755);
test("after: a build that needs its folder and its packages under one root passes; down keeps the packages", async () => {
  const home = join(TMP, "linked-home");
  mkdirSync(home);
  let packages = "";
  const env = { HOME: home, PATH: `${LINKED_NPM}:${ENV.PATH}` };
  await upServed(["--repo", LINKED, "--mode", "after", "--run-id", "w1"], env, (tree) => {
    assert.equal(tree, treeOf(LINKED, "w1", home));
    packages = readlinkSync(join(tree, "node_modules"));
    assert.ok(packages.startsWith(join(home, ".cache", "workbench", "deps")), packages);
    assert.ok(existsSync(join(tree, "dist/built.txt")), "the build never ran");
  });
  assertNoTree(LINKED, "w1", home);
  assert.ok(existsSync(join(packages, "dep-a")), "down removed the package folder's contents");
});
// The folder is under HOME now, so HOME reaches wrangler's command line.
for (const [shape, repo, runId] of [
  ["wrangler pages dev", ASTRO_CF, "w9"],
  ["wrangler dev", ASTRO_CF_WORKER, "w10"],
] as const) {
  commit(repo);
  test(`after: a home folder with a space reaches \`${shape}\` as one path`, async () => {
    const home = join(TMP, "home of qa user");
    mkdirSync(home, { recursive: true });
    await upServed(["--repo", repo, "--mode", "after", "--run-id", runId], { HOME: home }, (tree) => {
      assert.equal(tree, treeOf(repo, runId, home));
      const args = serverLog()
        .split("\n")
        .filter((l) => l.startsWith("arg="));
      assert.equal(args[args.indexOf("arg=--persist-to") + 1], `arg=${tree}/.wrangler/qa-state`, args.join("\n"));
    });
    assertNoTree(repo, runId, home);
  });
}
const BROKEN = astroSite("broken", {});
rmSync(join(BROKEN, ".build-ok"));
commit(BROKEN);
test("after: a failed build → 4 with the log tail, no worktree left", () => {
  const r = upRefused(["--repo", BROKEN, "--mode", "after", "--run-id", "w2"]);
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /build: boom/);
  assertNoTree(BROKEN, "w2");
});
test("after: an uncommitted edit is not in the served page", async () => {
  const page = join(SITE, "dist/index.html");
  const committed = readFileSync(page, "utf8");
  writeFileSync(page, "<h1>edited, not committed</h1>\n");
  try {
    // The real static server, port check and probe: the stubs serve no page.
    const env = { PATH: process.env.PATH ?? "" };
    await upServed(["--repo", SITE, "--mode", "after", "--run-id", "w3"], env, async () => {
      const res = await fetch(rf("QA_URL"), { headers: { Connection: "close" } });
      assert.equal(await res.text(), committed);
    });
  } finally {
    writeFileSync(page, committed);
  }
  assertNoTree(SITE, "w3");
});
test("after: a build folder that cannot be created → non-zero naming the path, no build, no server", () => {
  const home = join(TMP, "blocked-home");
  mkdirSync(join(home, ".cache"), { recursive: true });
  writeFileSync(join(home, ".cache", "workbench"), "a file, not a folder\n");
  const log = join(TMP, "npm-blocked.log");
  writeFileSync(SERVER_LOG, "");
  const r = upRefused(["--repo", LOCKED, "--mode", "after", "--run-id", "w4"], depsEnv(log, { HOME: home }));
  assert.notEqual(r.rc, 0, r.out);
  assert.ok(r.out.includes(join(home, ".cache", "workbench")), r.out);
  assert.deepEqual(npmCalls(log), []);
  assert.equal(serverLog(), "");
  assertNoTree(LOCKED, "w4", home);
});
const UNBORN = astroSite("unborn", {});
git(UNBORN, "init", "-q");
test("after: a repo with no commit → git's own refusal, no build, no folder left", () => {
  const log = join(TMP, "npm-unborn.log");
  const r = upRefused(["--repo", UNBORN, "--mode", "after", "--run-id", "w5"], depsEnv(log));
  assert.notEqual(r.rc, 0, r.out);
  assert.match(r.out, /^fatal: /m);
  assert.deepEqual(npmCalls(log), []);
  assertNoTree(UNBORN, "w5");
});
test("after: packages that cannot be installed → 4 with the deps line, no worktree left", () => {
  const log = join(TMP, "npm-after-fail.log");
  const r = upRefused(
    ["--repo", LOCKED, "--mode", "after", "--run-id", "w6"],
    depsEnv(log, { STUB_NPM_MODE: "fail", QA_DEPS_ROOT: join(TMP, "deps-root-after-fail") }),
  );
  assert.equal(r.rc, 4, r.out);
  assert.match(r.out, /deps: install failed — /);
  assertNoTree(LOCKED, "w6");
});
test("after: a server that never starts → 5, no worktree left", () => {
  const r = upRefused(["--repo", SITE, "--mode", "after", "--run-id", "w7"], { STUB_DOWN: "1", STUB_DIE: "1" });
  assert.equal(r.rc, 5, r.out);
  assert.match(r.out, /server never came up/);
  assertNoTree(SITE, "w7");
});
const MOVED = commit(astroSite("moved", {}));
test("down: git cannot remove the worktree → the folder is deleted anyway, 0", async () => {
  let folder = "";
  await upServed(["--repo", MOVED, "--mode", "after", "--run-id", "w8"], {}, (tree) => {
    folder = tree;
    assert.ok(existsSync(tree), tree);
    renameSync(MOVED, `${MOVED}-away`);
  });
  assert.equal(existsSync(folder), false, `left ${folder}`);
});

// ── --mode live from a seeded registry cache: no server, no op, no network ──
test("live: URL from the Pages registry, no pid", () => {
  writeFileSync(
    qaCfAccountCache(ENV.QA_CF_PAGES_CACHE ?? "", "test-account"),
    '{"success":true,"result":[{"name":"site","domains":["site.pages.dev","www.example.com"],"source":{"config":{"repo_name":"site"}}}]}\n',
  );
  writeFileSync(SERVER_LOG, "");
  // The Access service-token item is opt-in: QA_ACCESS_OP_ITEM names it.
  const r = run(["up", "--repo", SITE, "--mode", "live", "--run-id", "r7"], { QA_ACCESS_OP_ITEM: "<access-item>" });
  RUNFILE = runfileOf(r.out);
  assert.equal(r.rc, 0, r.out);
  assert.equal(rf("QA_URL"), "https://www.example.com");
  assert.equal(rf("QA_PID"), "");
});
test("live: the named Access item in the runfile", () => {
  assert.equal(rf("QA_AUTH_OP_ITEM"), "<access-item>");
  assert.equal(rf("QA_AUTH_ID_FIELD"), "client_id");
});
test("live starts no server", () => assert.equal(serverLog().includes("r7"), false));
test("live: status reports no owned local process", () => {
  const r = run(["status", "--runfile", RUNFILE]);
  assert.equal(r.rc, 0, r.out);
  assert.match(r.out, /QA_ALIVE=no/);
  assert.match(r.out, /QA_STATUS=live/);
});
test("no PROBE_ACTS_AS → no act-as line", () => {
  assert.equal(readFileSync(RUNFILE, "utf8").includes("QA_AUTH_ACT_AS"), false);
  RUNFILE = "";
});
test("live: a URL with & and an item title with spaces come back through eval as themselves", () => {
  const url = "https://www.example.com/app?a=1&b=$HOME";
  const item = "Cloudflare Access (QA probe) 'main'";
  const r = run(["up", "--repo", SITE, "--mode", "live", "--run-id", "r9", "--live-url", url], {
    QA_ACCESS_OP_ITEM: item,
    QA_ACCESS_ID_FIELD: "client id",
  });
  assert.equal(r.rc, 0, r.out);
  assert.equal(bashValue(r.stdout, "QA_URL"), url);
  assert.equal(bashValue(r.stdout, "QA_LABEL"), `live URL ${url}`);
  assert.equal(bashValue(r.stdout, "QA_AUTH_OP_ITEM"), item);
  assert.equal(bashValue(r.stdout, "QA_AUTH_ID_FIELD"), "client id");
});
test("live: a uuid-named linked worktree uses its Git repo identity for Pages", () => {
  const linked = join(TMP, "52768699-0000-4000-8000-000000000001");
  git(SITE, "worktree", "add", "--detach", linked, "HEAD");
  try {
    for (const [origin, name] of [
      ["", "site"],
      ["git@github.com:example-user/actual-site.git", "actual-site"],
      ["https://github.com/example-user/actual-site.git", "actual-site"],
    ]) {
      if (origin) git(SITE, "config", "remote.origin.url", origin);
      writeFileSync(
        qaCfAccountCache(ENV.QA_CF_PAGES_CACHE ?? "", "test-account"),
        JSON.stringify({
          success: true,
          result: [
            {
              name: "deployed-site",
              domains: ["www.example.com"],
              source: { config: { repo_name: name } },
            },
          ],
        }),
      );
      const r = run([
        "up",
        "--repo",
        linked,
        "--mode",
        "live",
        "--run-id",
        `linked-${name}-${origin.startsWith("https")}`,
      ]);
      const file = runfileOf(r.out);
      try {
        assert.equal(r.rc, 0, r.out);
        assert.equal(bashValue(readFileSync(file, "utf8"), "QA_URL"), "https://www.example.com");
        assert.equal(bashValue(readFileSync(file, "utf8"), "QA_PID"), "");
      } finally {
        if (file) run(["down", "--runfile", file, "--clean"]);
      }
      if (origin) git(SITE, "config", "--unset", "remote.origin.url");
    }
    writeFileSync(qaCfAccountCache(ENV.QA_CF_PAGES_CACHE ?? "", "test-account"), JSON.stringify({ success: true, result: [] }));
    const missing = run(["up", "--repo", linked, "--mode", "live", "--run-id", "linked-missing"]);
    assert.equal(missing.rc, 6, missing.out);
    assert.match(missing.out, /matched repo 'site'/);
  } finally {
    spawnSync("git", ["-C", SITE, "config", "--unset", "remote.origin.url"]);
    git(SITE, "worktree", "remove", "--force", linked);
  }
});

// the Workers registry, via the repo's wrangler.toml, with PROBE_ACTS_AS
test("live: URL from the Workers registry via wrangler name", () => {
  writeFileSync(qaCfAccountCache(ENV.QA_CF_PAGES_CACHE ?? "", "test-account"), '{"success":true,"result":[]}');
  writeFileSync(
    qaCfAccountCache(ENV.QA_CF_WORKERS_DOMAINS_CACHE ?? "", "test-account"),
    '{"success":true,"result":[{"hostname":"portal.example.com","service":"site-worker","environment":"production"}]}\n',
  );
  writeFileSync(
    join(SITE, "wrangler.toml"),
    'name = "site-worker"\n[vars]\nPROBE_ACTS_AS = "cli_abc Probe@Example.com"\n',
  );
  const r = run(["up", "--repo", SITE, "--mode", "live", "--run-id", "r8"]);
  RUNFILE = runfileOf(r.out);
  assert.equal(r.rc, 0, r.out);
  assert.equal(rf("QA_URL"), "https://portal.example.com");
});
test("live: no QA_ACCESS_OP_ITEM → no Access item", () => assert.equal(rf("QA_AUTH_OP_ITEM"), ""));
test("live: PROBE_ACTS_AS email, lower-cased", () => {
  assert.equal(rf("QA_AUTH_ACT_AS"), "probe@example.com");
  RUNFILE = "";
});

// ── astro in the foreground: Astro 7 backgrounds `preview` and `dev` when an
//    agent runs them unless `--ignore-lock` is passed, and a backgrounded server
//    is in no process group this run owns ──
test("astro: preview runs with --ignore-lock", () => {
  writeFileSync(SERVER_LOG, "");
  const r = run(["up", "--repo", ASTRO_OK, "--mode", "before", "--run-id", "a1"]);
  RUNFILE = runfileOf(r.out);
  assert.equal(r.rc, 0, r.out);
  assert.equal(serverLine(1), "astro preview --port 8813 --host --ignore-lock");
  down();
});
// ── wrangler's devtools port: left to itself wrangler probes 9229 and binds it
//    later, so two servers starting together can both pick it and the slower
//    dies with EADDRINUSE. Port 0 has the
//    system assign one at the bind ──
/** Bring a fixture up and read its server command; always tear it down with
 *  its captures, and fail when the teardown does. */
function serverCommandOf(repo: string, runId: string): string {
  writeFileSync(SERVER_LOG, "");
  const r = run(["up", "--repo", repo, "--mode", "before", "--run-id", runId]);
  RUNFILE = runfileOf(r.out);
  const runDir = RUNFILE === "" ? "" : dirname(RUNFILE);
  let cmd = "";
  let teardown: ReturnType<typeof run> | undefined;
  try {
    assert.equal(r.rc, 0, r.out);
    cmd = serverLine(1);
  } finally {
    if (RUNFILE !== "") teardown = run(["down", "--runfile", RUNFILE, "--clean"]);
    RUNFILE = "";
  }
  assert.equal(teardown?.rc, 0, teardown?.out ?? "no runfile to tear down");
  assert.equal(existsSync(runDir), false, `down --clean left ${runDir}`);
  return cmd;
}
test("astro-cf: `wrangler pages dev` asks the system for its devtools port", () => {
  assert.match(serverCommandOf(ASTRO_CF, "i1"), /^wrangler pages dev dist --port 8813 .*--inspector-port 0(?: |$)/);
});
test("astro-cf: a Worker's `wrangler dev` asks the system for its devtools port", () => {
  assert.match(serverCommandOf(ASTRO_CF_WORKER, "i2"), /^wrangler dev --port 8813 .*--inspector-port 0(?: |$)/);
});
test("astro-cf: a cloudflare.config.ts site is served by `astro preview`, not wrangler", () => {
  assert.equal(serverCommandOf(ASTRO_CF_CONFIG, "i3"), "astro preview --port 8813 --host --ignore-lock");
});
test("astro-cf: the astro dev fallback runs with --ignore-lock", () => {
  writeFileSync(SERVER_LOG, "");
  const r = run(["up", "--repo", ASTRO_CF, "--mode", "before", "--run-id", "a2"], { STUB_NPX_FAIL: "wrangler" });
  RUNFILE = runfileOf(r.out);
  assert.equal(r.rc, 0, r.out);
  assert.equal(serverLine(1), "astro dev --port 8813 --host --ignore-lock");
  assert.match(rf("QA_LABEL"), /astro dev fallback/);
  down();
});
test("astro-cf: a cloudflare.config.ts site's astro dev fallback is not labelled as having no CF bindings", () => {
  // Cloudflare's Vite plugin gives `astro dev` the Worker's bindings on adapter 15.
  writeFileSync(SERVER_LOG, "");
  const r = run(["up", "--repo", ASTRO_CF_CONFIG, "--mode", "before", "--run-id", "a3"], {
    STUB_NPX_FAIL: "astro preview",
  });
  RUNFILE = runfileOf(r.out);
  assert.equal(r.rc, 0, r.out);
  assert.equal(serverLine(1), "astro dev --port 8813 --host --ignore-lock");
  assert.match(rf("QA_LABEL"), /astro dev fallback/);
  assert.doesNotMatch(rf("QA_LABEL"), /no CF bindings/);
  down();
});

// ── a gated Worker served locally: /qa stands in for Cloudflare Access ──
const jwtPart = (jwt: string, i: number) => JSON.parse(Buffer.from(jwt.split(".")[i] ?? "", "base64url").toString());
test("gated: no Access team domain → 8, no server", () => {
  rmSync(qaCfAccountCache(ENV.QA_CF_ACCESS_ORG_CACHE ?? "", "test-account"), { force: true });
  writeFileSync(SERVER_LOG, "");
  const r = run(["up", "--repo", GATED, "--mode", "before", "--run-id", "g0"]);
  assert.equal(r.rc, 8, r.out);
  assert.match(r.out, /Cloudflare Access team domain/);
  assert.equal(serverLog(), "");
});
test("gated: signs a token for the PROBE_ACTS_AS person and names its file", () => {
  writeFileSync(
    qaCfAccountCache(ENV.QA_CF_ACCESS_ORG_CACHE ?? "", "test-account"),
    '{"success":true,"result":{"auth_domain":"team.example.com"}}',
  );
  const r = run(["up", "--repo", GATED, "--mode", "before", "--run-id", "g1"]);
  RUNFILE = runfileOf(r.out);
  assert.equal(r.rc, 0, r.out);
  const jwt = readFileSync(rf("QA_AUTH_JWT_FILE"), "utf8");
  assert.equal(statSync(rf("QA_AUTH_JWT_FILE")).mode & 0o777, 0o600);
  const claims = jwtPart(jwt, 1);
  assert.equal(claims.email, "probe@example.com");
  assert.equal(claims.iss, "https://team.example.com");
  assert.deepEqual(claims.aud, ["aud-one"]);
  assert.match(rf("QA_LABEL"), /signed in locally as probe@example.com/);
  assert.equal(r.stdout.includes(jwt), false, "the token must never reach stdout");
});
test("gated: the Worker is told where the key set is, and the key set verifies the token", async () => {
  assert.match(serverLine(1), /^vite preview --port \d+$/);
  assert.equal(serverLine(3), "INCLUDE=true");
  const url = serverLine(2).replace("ACCESS_JWKS_URL=", "");
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/jwks\.json$/);
  let keys = undefined as { keys: JsonWebKey[] } | undefined;
  await waitUntil(async () => {
    keys = await fetch(url)
      .then((x) => x.json() as Promise<{ keys: JsonWebKey[] }>)
      .catch(() => undefined);
    return keys !== undefined;
  }, "the JWKS server");
  const jwt = readFileSync(rf("QA_AUTH_JWT_FILE"), "utf8");
  const [h, p, sig] = jwt.split(".");
  const key = createPublicKey({
    key: keys?.keys[0] as JsonWebKey,
    format: "jwk",
  });
  assert.equal(verify("sha256", Buffer.from(`${h}.${p}`), key, Buffer.from(sig ?? "", "base64url")), true);
  assert.equal(jwtPart(jwt, 0).kid, (keys?.keys[0] as { kid?: string }).kid);
});
test("gated: down stops the key-set server with the rest of the group", async () => {
  const url = serverLine(2).replace("ACCESS_JWKS_URL=", "");
  down();
  await new Promise((res) => setTimeout(res, 300));
  await assert.rejects(fetch(url));
});
test("gated: ACCESS_ISSUER in the wrangler config is the issuer, with no Cloudflare account to ask", () => {
  rmSync(ENV.QA_CF_ACCESS_ORG_CACHE ?? "", { force: true });
  rmSync(qaCfAccountCache(ENV.QA_CF_ACCESS_ORG_CACHE ?? "", "test-account"), { force: true });
  const toml = readFileSync(join(GATED, "wrangler.toml"), "utf8");
  writeFileSync(
    join(GATED, "wrangler.toml"),
    toml.replace("[vars]\n", '[vars]\nACCESS_ISSUER = "https://own.example.com"\n'),
  );
  try {
    const r = run(["up", "--repo", GATED, "--mode", "before", "--run-id", "g2"], {
      CLOUDFLARE_API_TOKEN: "",
      CLOUDFLARE_ACCOUNT_ID: "",
    });
    RUNFILE = runfileOf(r.out);
    assert.equal(r.rc, 0, r.out);
    assert.equal(jwtPart(readFileSync(rf("QA_AUTH_JWT_FILE"), "utf8"), 1).iss, "https://own.example.com");
    down();
  } finally {
    writeFileSync(join(GATED, "wrangler.toml"), toml);
  }
});

// ── a fresh local D1 database gets the app's schema before the server starts ──
// Empty local databases have no tables, so every query is a 500 ("no such
// table") instead of the empty state the page shows with no rows.
test("d1: each local database with migrations gets them, into the state dir the server reads", () => {
  writeFileSync(D1_LOG, "");
  writeFileSync(SERVER_LOG, "");
  const r = run(["up", "--repo", D1APP, "--mode", "before", "--run-id", "d1"]);
  RUNFILE = runfileOf(r.stdout);
  assert.equal(r.rc, 0, r.out);
  const log = readFileSync(D1_LOG, "utf8").split("\n");
  assert.equal(log[0], `wrangler d1 migrations apply DB --local --persist-to ${D1APP}/.wrangler/state cwd=${D1APP}`);
  assert.equal(log.filter((l) => l.startsWith("wrangler")).length, 1, log.join("\n"));
  assert.match(r.out, /CACHE_DB has no db\/cache\/ — its tables are left to the app's qa:seed/);
  assert.match(r.out, /PROD_DB is remote — left alone/);
  assert.match(rf("QA_LABEL"), /local D1: schema from migrations, then the app's qa:seed, no production rows/);
  assert.match(serverLine(1), /^vite preview --port \d+$/, "the server starts after the schema");
});
test("d1: the app's qa:seed runs after the schema, told the state dir and the signed-in person", () => {
  const log = readFileSync(D1_LOG, "utf8").split("\n");
  assert.equal(log[1], `seed persist=${D1APP}/.wrangler/state act_as=probe@example.com cwd=${D1APP}`);
  down();
});
test("d1: without a qa:seed, a database with no migrations is named as starting empty", () => {
  const pkg = readFileSync(join(D1APP, "package.json"), "utf8");
  writeFileSync(join(D1APP, "package.json"), '{"dependencies":{"vite":"7","wrangler":"4"}}');
  try {
    const r = run(["up", "--repo", D1APP, "--mode", "before", "--run-id", "d1b"]);
    RUNFILE = runfileOf(r.stdout);
    assert.equal(r.rc, 0, r.out);
    assert.match(r.out, /CACHE_DB has no db\/cache\/ — its local database starts with no tables/);
    assert.match(rf("QA_LABEL"), /local D1: schema from migrations, no production rows/);
    down();
  } finally {
    writeFileSync(join(D1APP, "package.json"), pkg);
  }
});
test("d1: a failed migration → 8, no server", () => {
  writeFileSync(SERVER_LOG, "");
  const r = run(["up", "--repo", D1APP, "--mode", "before", "--run-id", "d2"], { STUB_D1_RC: "1" });
  assert.equal(r.rc, 8, r.out);
  assert.match(r.out, /DB's migrations failed/);
  assert.equal(serverLog(), "");
});
test("d1: a failed qa:seed → 8, no server", () => {
  writeFileSync(SERVER_LOG, "");
  const r = run(["up", "--repo", D1APP, "--mode", "before", "--run-id", "d3"], { STUB_SEED_RC: "1" });
  assert.equal(r.rc, 8, r.out);
  assert.match(r.out, /qa:seed failed/);
  assert.equal(serverLog(), "");
});
test("d1: no D1 binding → no wrangler d1 call", () => {
  writeFileSync(D1_LOG, "");
  const r = run(["up", "--repo", SITE, "--mode", "before", "--run-id", "d4"]);
  RUNFILE = runfileOf(r.stdout);
  assert.equal(r.rc, 0, r.out);
  assert.equal(readFileSync(D1_LOG, "utf8"), "");
  down();
});
test("d1: a cloudflare.config.ts site's database gets its migrations through a config written from its build", () => {
  writeFileSync(D1_LOG, "");
  const r = run(["up", "--repo", CF_CONFIG_D1, "--mode", "before", "--run-id", "d5"]);
  RUNFILE = runfileOf(r.stdout);
  assert.equal(r.rc, 0, r.out);
  const line = readFileSync(D1_LOG, "utf8").split("\n")[0] ?? "";
  const m = /^wrangler d1 migrations apply DB --config (\S+) --local --persist-to (\S+) cwd=/.exec(line);
  assert.equal(m?.[2], join(CF_CONFIG_D1, ".cloudflare/state"), line);
  const config = JSON.parse(readFileSync(m?.[1] ?? "", "utf8"));
  assert.deepEqual(config.d1_databases, [
    { binding: "DB", database_name: "orders", database_id: "id-orders", migrations_dir: join(CF_CONFIG_D1, "migrations") },
  ]);
  assert.match(serverLine(1), /^astro preview /);
  down();
});

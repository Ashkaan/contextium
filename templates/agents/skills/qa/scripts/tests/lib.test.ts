#!/usr/bin/env -S node --experimental-strip-types
// lib.test.ts — pin the two pure helpers: route-slug + page resolution, and
// the Playwright lookup that honours an app's own copy and falls back to
// ensure-playwright.ts; and the local-run helpers: a wrangler config's vars,
// the stand-in Access token, and the headers it becomes.
// Fixture-free apart from throwaway files, no server needed.
//
// lib.ts is a LIBRARY (every qa program imports it), so it is imported here.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/tests/lib.test.ts
//
// peers: ../lib.ts, ../ensure-playwright.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  cksum,
  qaAccessHeaders,
  qaSendsAccess,
  qaSignAccess,
  qaSignedHeaders,
  qaAccessIssuer,
  qaBrowsers,
  qaCfAccountCache,
  qaContextOptions,
  qaCfServes,
  qaCfStateDir,
  qaCfWranglerJson,
  qaD1Migrations,
  qaEnvCfAccess,
  qaInteractionStampPath,
  qaIsGoodRegistry,
  qaLocalAccess,
  qaExpectedStatuses,
  qaWranglerName,
  qaWranglerRoutes,
  qaRouteUrl,
  qaReadJwtFile,
  qaRepoSlug,
  qaResolvePages,
  qaShotSlug,
  qaSightStampPath,
  qaSlugRoute,
  qaWranglerVar,
  type QaPausedRequest,
  QA_TOUCH_BROWSER_ARGS,
  QA_TOUCH_MAX_WIDTH,
} from "../lib.ts";
import { CHILD_LIMIT_MS } from "../../../../packages/test-limits/test-limits.ts";

// ── qaContextOptions / qaBrowsers: the phone width is a touchscreen ──
test("context: touch at the phone threshold and below, a mouse above it", () => {
  assert.equal(QA_TOUCH_MAX_WIDTH, 480);
  assert.deepEqual(qaContextOptions(390), { viewport: { width: 390, height: 1600 }, hasTouch: true });
  assert.equal(qaContextOptions(480).hasTouch, true);
  assert.equal(qaContextOptions(481).hasTouch, false);
  assert.equal(qaContextOptions(1440).hasTouch, false);
});
test("browsers: one per pointer, launched once each, with the touch args only for the phone", async () => {
  const launched: string[][] = [];
  const closed: string[] = [];
  const pool = qaBrowsers(async (args) => {
    launched.push(args);
    const name = args.length ? "touch" : "mouse";
    return { name, close: async () => void closed.push(name) };
  });
  assert.equal((await pool.forWidth(390)).name, "touch");
  assert.equal((await pool.forWidth(480)).name, "touch");
  assert.equal((await pool.forWidth(481)).name, "mouse");
  assert.equal((await pool.forWidth(1440)).name, "mouse");
  assert.deepEqual(launched, [QA_TOUCH_BROWSER_ARGS, []]);
  await pool.close();
  assert.deepEqual(closed.sort(), ["mouse", "touch"]);
});
test("browsers: none launched, none closed", async () => {
  let n = 0;
  const pool = qaBrowsers(async () => {
    n++;
    return { close: async () => {} };
  });
  await pool.close();
  assert.equal(n, 0);
});
test("browsers: a launch that fails rejects forWidth and close", async () => {
  const pool = qaBrowsers(async () => {
    throw new Error("no chromium");
  });
  await assert.rejects(pool.forWidth(390), /no chromium/);
  await assert.rejects(pool.close(), /no chromium/);
});

// ── qaSlugRoute ──
test("slug root", () => assert.equal(qaSlugRoute("/"), "index"));
test("slug empty", () => assert.equal(qaSlugRoute(""), "index"));
test("slug plain", () => assert.equal(qaSlugRoute("projects"), "projects"));
test("slug leading-sl", () => assert.equal(qaSlugRoute("/apps"), "apps"));
test("slug nested", () => assert.equal(qaSlugRoute("/foo/bar"), "foo_bar"));
test("slug query", () => assert.equal(qaSlugRoute("/a?b=1"), "a_b_1"));
// distinct queries → distinct slugs (collision-free)
test("slug distinct-queries", () => assert.notEqual(qaSlugRoute("/a?b=1"), qaSlugRoute("/a?b=2")));
// length cap at 60
test("slug length-cap", () => assert.ok(qaSlugRoute(`/${"x".repeat(80)}`).length <= 60));

// ── qaShotSlug: every shot a run takes is named by route, and two routes never share a name ──
test("shot slug starts with the route slug and a dash", () => {
  for (const r of ["/", "/index", "/a/b", "/talk?x=1"]) assert.ok(qaShotSlug(r).startsWith(`${qaSlugRoute(r)}-`), r);
});
test("shot slug is twelve hex digits after the route slug", () =>
  assert.match(qaShotSlug("/"), /^index-[0-9a-f]{12}$/));
// Pinned: a changed slug or hash renames every shot and every deck slide.
test("shot slug of / is index-8a5edab28263", () => assert.equal(qaShotSlug("/"), "index-8a5edab28263"));
test("shot slug of /index is index-3f750c643c26", () => assert.equal(qaShotSlug("/index"), "index-3f750c643c26"));
test("shot slug: / and /index differ though both slug to index", () =>
  assert.notEqual(qaShotSlug("/"), qaShotSlug("/index")));
test("shot slug: the empty route and / differ though both slug to index", () =>
  assert.notEqual(qaShotSlug(""), qaShotSlug("/")));
test("shot slug: /a/b and /a_b differ though both slug to a_b", () =>
  assert.notEqual(qaShotSlug("/a/b"), qaShotSlug("/a_b")));
test("shot slug: /a?b=1 and /a?b=2 differ", () => assert.notEqual(qaShotSlug("/a?b=1"), qaShotSlug("/a?b=2")));
test("shot slug: two routes over 60 characters sharing their first 60 differ", () => {
  const a = `/${"x".repeat(61)}`;
  const b = `/${"x".repeat(60)}y`;
  assert.equal(qaSlugRoute(a), qaSlugRoute(b));
  assert.notEqual(qaShotSlug(a), qaShotSlug(b));
});
test("shot slug: two routes that slug alike past their punctuation differ", () => {
  assert.equal(qaSlugRoute("/deck~a~b/c.d/e.f/g"), qaSlugRoute("/deck.a_b_c/d~e.f_g"));
  assert.notEqual(qaShotSlug("/deck~a~b/c.d/e.f/g"), qaShotSlug("/deck.a_b_c/d~e.f_g"));
});
test("shot slug is the same for the same route", () => assert.equal(qaShotSlug("/talk"), qaShotSlug("/talk")));

// ── qaResolvePages ──
test("pages explicit", () => assert.equal(qaResolvePages("a b", "x y"), "a b"));
test("pages config", () => assert.equal(qaResolvePages("", "x y"), "x y"));
test("pages default", () => assert.equal(qaResolvePages("", ""), "/"));
test("pages ws-only", () => assert.equal(qaResolvePages("   ", ""), "/"));
// A tab- or newline-only list is empty too: it used to pass through and split to
// zero routes, so nothing was shot.
test("pages tab-only → /", () => assert.equal(qaResolvePages("\t", ""), "/"));
test("pages newline+tab-only → /", () => assert.equal(qaResolvePages("\n \t", ""), "/"));
test("pages tab-only explicit falls back to config", () => assert.equal(qaResolvePages("\t", "x y"), "x y"));

// ── cksum: the number POSIX cksum prints, which every slug and marker key was written with ──
test("cksum of empty input is 4294967295 (the change-set key of a clean tree)", () =>
  assert.equal(cksum(""), "4294967295"));
test("cksum matches POSIX cksum on a path", () => assert.equal(cksum("/tmp/foo/bar"), "3528597843"));

// ── qaPlaywrightNodeModules(app): the app's own Playwright counts ──
// A PATH with no npm, an empty HOME, an empty first-use cache with installs
// forbidden, and a browser cache holding only the app's revision — so no copy
// on the machine qualifies, and only the app's can.
const TMPL = realpathSync(mkdtempSync(join(tmpdir(), "qa-lib-test-")));
after(() => rmSync(TMPL, { recursive: true, force: true }));
for (const d of [
  "bin",
  "home",
  "browsers/chromium-9999",
  "repo/.git",
  "repo/apps/site",
  "repo/node_modules/playwright-core",
  "repo/node_modules/playwright",
  "deck/.git",
  "deck/node_modules/playwright-core",
  "deck/node_modules/playwright-chromium",
]) {
  mkdirSync(join(TMPL, d), { recursive: true });
}
writeFileSync(
  join(TMPL, "repo/node_modules/playwright-core/browsers.json"),
  '{"browsers":[{"name":"chromium","revision":"9999"}]}\n',
);
writeFileSync(
  join(TMPL, "deck/node_modules/playwright-core/browsers.json"),
  '{"browsers":[{"name":"chromium","revision":"9999"}]}\n',
);
writeFileSync(join(TMPL, "browsers/chromium-9999/INSTALLATION_COMPLETE"), "");

function pwLookup(app?: string): string {
  return lookup(app, {
    PATH: join(TMPL, "bin"),
    HOME: join(TMPL, "home"),
    PLAYWRIGHT_BROWSERS_PATH: join(TMPL, "browsers"),
    QA_PLAYWRIGHT_DIR: join(TMPL, "empty"),
    QA_NO_INSTALL: "1",
  }).out;
}

const LIB = join(dirname(fileURLToPath(import.meta.url)), "..", "lib.ts");
/**
 * qaPlaywrightNodeModules(app) in a child under `env`, so the skip line
 * ensure-playwright.ts writes to the inherited stderr is captured too.
 */
function lookup(app: string | undefined, env: NodeJS.ProcessEnv): { out: string; err: string } {
  const code = `import { qaPlaywrightNodeModules } from ${JSON.stringify(LIB)};
process.stdout.write(qaPlaywrightNodeModules(${JSON.stringify(app ?? "")}) ?? "");`;
  const r = spawnSync(
    process.execPath,
    ["--no-warnings", "--experimental-strip-types", "--input-type=module", "-e", code],
    { encoding: "utf8", env },
  );
  return { out: r.stdout ?? "", err: r.stderr ?? "" };
}

test("an app's own (hoisted) Playwright is found", () =>
  assert.equal(pwLookup(join(TMPL, "repo/apps/site")), join(TMPL, "repo/node_modules")));
test("without the app, it is not looked at", () => assert.equal(pwLookup(), ""));
// Every caller loads `playwright`; a repo holding only `playwright-chromium`
// (its core and browser, no `playwright`) is not a candidate (a deck repo
// with only playwright-chromium was picked, and screenshot.ts died on
// require("playwright")).
test("an app with playwright-core but no playwright package is not picked", () =>
  assert.equal(pwLookup(join(TMPL, "deck")), ""));

// ── no copy on the machine → ensure-playwright.ts ──
// A fake module whose "browser" exists, in the first-use cache and in an app
// that has no browsers.json (so only ensure-playwright.ts --app can see it).
function fakePw(nm: string): void {
  mkdirSync(join(nm, "playwright"), { recursive: true });
  writeFileSync(join(nm, "playwright/package.json"), '{"name":"playwright","version":"0.0.0","main":"index.js"}\n');
  writeFileSync(
    join(nm, "playwright/index.js"),
    'module.exports={chromium:{executablePath:()=>require("path").join(__dirname,"..",".browser")}};\n',
  );
  writeFileSync(join(nm, ".browser"), "");
}
fakePw(join(TMPL, "pwcache/node_modules"));
const bare = { PATH: join(TMPL, "bin"), HOME: join(TMPL, "home") };
test("playwright falls back to the first-use cache", () =>
  assert.equal(
    lookup(undefined, { ...bare, QA_PLAYWRIGHT_DIR: join(TMPL, "pwcache") }).out,
    join(TMPL, "pwcache/node_modules"),
  ));
test("no playwright and no install → undefined, and the skip line", () => {
  const r = lookup(undefined, { ...bare, QA_PLAYWRIGHT_DIR: join(TMPL, "empty"), QA_NO_INSTALL: "1" });
  assert.equal(r.out, "");
  assert.match(r.err, /qa: skipped — Playwright unavailable \(/);
});
mkdirSync(join(TMPL, "app2/.git"), { recursive: true });
fakePw(join(TMPL, "app2/node_modules"));
test("the app reaches ensure-playwright.ts as --app", () =>
  assert.equal(
    lookup(join(TMPL, "app2"), { ...bare, QA_PLAYWRIGHT_DIR: join(TMPL, "empty"), QA_NO_INSTALL: "1" }).out,
    join(TMPL, "app2/node_modules"),
  ));

// ── the service token from the environment ──
test("QA_CF_ACCESS_ID / QA_CF_ACCESS_SECRET: a pair only when both are set", () => {
  const saved = { id: process.env.QA_CF_ACCESS_ID, secret: process.env.QA_CF_ACCESS_SECRET };
  try {
    process.env.QA_CF_ACCESS_ID = "i";
    process.env.QA_CF_ACCESS_SECRET = "s";
    assert.deepEqual(qaEnvCfAccess(), { id: "i", secret: "s" });
    delete process.env.QA_CF_ACCESS_SECRET;
    assert.equal(qaEnvCfAccess(), undefined);
  } finally {
    for (const [k, v] of [
      ["QA_CF_ACCESS_ID", saved.id],
      ["QA_CF_ACCESS_SECRET", saved.secret],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("an op call that hangs reads as no pair, at its limit", () => {
  const dir = join(TMPL, "hung-op");
  mkdirSync(dir);
  writeFileSync(join(dir, "op"), "#!/bin/sh\nexec /bin/sleep 600\n");
  chmodSync(join(dir, "op"), 0o755);
  const code = `import { qaResolveCfAccess } from ${JSON.stringify(LIB)};
process.stdout.write(String(await qaResolveCfAccess("item", "id", "secret")));`;
  const r = spawnSync(
    process.execPath,
    ["--no-warnings", "--experimental-strip-types", "--input-type=module", "-e", code],
    { encoding: "utf8", env: { PATH: dir, HOME: dir, OP_CLI_TIMEOUT_MS: "200" }, timeout: CHILD_LIMIT_MS },
  );
  assert.equal(r.stdout, "undefined", r.stderr);
});

// ── local runs: vars, token ──
// The registry reads need wrangler's credentials; fake ones, and an API base
// nothing listens on, so a refresh can never reach Cloudflare.
process.env.CLOUDFLARE_API_TOKEN = "test-token";
process.env.CLOUDFLARE_ACCOUNT_ID = "test-account";
process.env.QA_CF_API = "http://127.0.0.1:9";
const LOCAL = mkdtempSync(join(tmpdir(), "qa-lib-local-"));
after(() => rmSync(LOCAL, { recursive: true, force: true }));
const repo = (name: string, file: string, text: string) => {
  const d = join(LOCAL, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, file), text);
  return d;
};

test("D1 migrations from wrangler.toml: default and named dirs, remote, env blocks left out", () => {
  const d = repo(
    "d1toml",
    "wrangler.toml",
    [
      'name = "w"',
      "[[d1_databases]]",
      'binding = "A_DB"',
      'database_id = "id-a"',
      "# [[d1_databases]] a comment is not a table",
      "[[d1_databases]]",
      "binding = 'B_DB'",
      'migrations_dir = "db/b"',
      "remote = true # reaches production",
      "[[d1_databases]]",
      'database_id = "no-binding"',
      "[vars]",
      'X = "1"',
      "[[env.staging.d1_databases]]",
      'binding = "STAGING_DB"',
    ].join("\n"),
  );
  assert.deepEqual(qaD1Migrations(d), [
    { binding: "A_DB", dir: "migrations", remote: false },
    { binding: "B_DB", dir: "db/b", remote: true },
  ]);
});
test("D1 migrations from wrangler.jsonc", () => {
  const d = repo(
    "d1jsonc",
    "wrangler.jsonc",
    '{ // a comment\n "d1_databases": [{ "binding": "A_DB", "migrations_dir": "sql", "remote": true }, { "database_id": "x" }, { "binding": "C" }], }',
  );
  assert.deepEqual(qaD1Migrations(d), [
    { binding: "A_DB", dir: "sql", remote: true },
    { binding: "C", dir: "migrations", remote: false },
  ]);
});
test("no wrangler config → no D1 databases", () => assert.deepEqual(qaD1Migrations(join(LOCAL, "none")), []));

// A site on @astrojs/cloudflare 15 has cloudflare.config.ts and no Wrangler
// config; its bindings and vars are read from the build's worker.config.json.
const cfRepo = (name: string, built: unknown) => {
  const d = repo(name, "cloudflare.config.ts", "export default { worker: {} };\n");
  if (built !== undefined) {
    const out = join(d, ".cloudflare", "output", "v1", "workers", "default");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "worker.config.json"), JSON.stringify(built));
  }
  return d;
};
const CF_BUILT = {
  name: "site-example-com",
  compatibilityDate: "2026-10-01",
  compatibilityFlags: ["nodejs_compat"],
  env: {
    SITE_DB: { type: "d1", name: "site-orders", id: "id-n" },
    ACCESS_AUD: { type: "text", value: "aud-cf" },
    ASSETS: { type: "assets" },
  },
};
test("cloudflare.config.ts repo: D1 bindings and vars come from the built worker.config.json", () => {
  const d = cfRepo("cf-built", CF_BUILT);
  assert.equal(qaCfServes(d), true);
  assert.deepEqual(qaD1Migrations(d), [{ binding: "SITE_DB", dir: "migrations", remote: false }]);
  assert.equal(qaWranglerVar(d, "ACCESS_AUD"), "aud-cf");
  assert.equal(qaWranglerVar(d, "MISSING"), "");
});
test("cloudflare.config.ts repo before its build: no bindings yet, and no Wrangler-config fallback", () => {
  const d = cfRepo("cf-unbuilt", undefined);
  assert.equal(qaCfServes(d), true);
  assert.deepEqual(qaD1Migrations(d), []);
});
test("cloudflare.config.ts repo with an old wrangler.toml beside it: every reader takes the site's own config", () => {
  const d = cfRepo("cf-stale-toml", { ...CF_BUILT, domains: ["site.example.com"] });
  writeFileSync(
    join(d, "wrangler.toml"),
    'name = "old"\nroute = "old.example.com/*"\nmain = "old.ts"\n[vars]\nACCESS_AUD = "old"\n',
  );
  assert.equal(qaWranglerName(d), CF_BUILT.name);
  assert.deepEqual(qaWranglerRoutes(d), ["site.example.com"]);
  assert.equal(qaWranglerVar(d, "ACCESS_AUD"), "aud-cf");
  assert.deepEqual(
    qaD1Migrations(d).map((b) => b.binding),
    [Object.keys(CF_BUILT.env)[0]],
  );
});
test("cloudflare.config.ts repo: a D1 binding the build marks remote is remote, in the written wrangler.json too", () => {
  const db = { type: "d1", name: "n", id: "id-n" };
  const d = cfRepo("cf-remote", {
    ...CF_BUILT,
    env: { A: { ...db, dev: { remote: true } }, B: { ...db, dev: { remote: false } }, C: { ...db, dev: {} }, D: db },
  });
  assert.deepEqual(
    qaD1Migrations(d).map((b) => [b.binding, b.remote]),
    [
      ["A", true],
      ["B", false],
      ["C", false],
      ["D", false],
    ],
  );
  const written = JSON.parse(readFileSync(qaCfWranglerJson(d, LOCAL), "utf8"));
  assert.equal(written.d1_databases[0].remote, true);
});
test("qaCfStateDir: an absolute persistState path is that folder, not one under the repo", () => {
  const d = cfRepo("cf-state-absolute", undefined);
  writeFileSync(
    join(d, "astro.config.ts"),
    'export default defineConfig({ adapter: cloudflare({ persistState: { path: "/tmp/qa-state" } }) });\n',
  );
  assert.equal(qaCfStateDir(d), "/tmp/qa-state");
});
test("qaCfStateDir: the adapter's default .cloudflare/state, or the persistState path astro.config names", () => {
  const plain = cfRepo("cf-state-default", undefined);
  assert.equal(qaCfStateDir(plain), join(plain, ".cloudflare", "state"));
  const kept = cfRepo("cf-state-kept", undefined);
  writeFileSync(
    join(kept, "astro.config.ts"),
    'export default defineConfig({\n  // persistState: { path: "commented" },\n  adapter: cloudflare({ persistState: { path: ".wrangler/state" } }),\n});\n',
  );
  assert.equal(qaCfStateDir(kept), join(kept, ".wrangler", "state"));
  const blocked = cfRepo("cf-state-block-comment", undefined);
  writeFileSync(
    join(blocked, "astro.config.ts"),
    'export default defineConfig({\n  /* persistState: { path: ".wrangler/state" } */\n  adapter: cloudflare(),\n});\n',
  );
  assert.equal(qaCfStateDir(blocked), join(blocked, ".cloudflare", "state"), "a block-commented setting is not read");
});
test("a Wrangler-config repo is not a cloudflare.config.ts repo", () => {
  assert.equal(qaCfServes(repo("wr-only", "wrangler.jsonc", "{}")), false);
});
test("qaCfWranglerJson: a wrangler.json for wrangler d1 migrations, naming the built D1 databases and the site's migrations", () => {
  const d = cfRepo("cf-json", CF_BUILT);
  const c = JSON.parse(readFileSync(qaCfWranglerJson(d, LOCAL), "utf8"));
  assert.equal(c.name, "site-example-com");
  assert.equal(c.compatibility_date, "2026-10-01");
  assert.deepEqual(c.d1_databases, [
    { binding: "SITE_DB", database_name: "site-orders", database_id: "id-n", migrations_dir: join(d, "migrations") },
  ]);
  assert.throws(() => qaCfWranglerJson(cfRepo("cf-json-unbuilt", undefined), LOCAL), /run the build first/);
});
test("a wrangler var: the first active line, not a commented one", () => {
  const d = repo("vars", "wrangler.toml", '[vars]\n# ACCESS_AUD = "old"\nACCESS_AUD = "a1,a2"\n');
  assert.equal(qaWranglerVar(d, "ACCESS_AUD"), "a1,a2");
  assert.equal(qaWranglerVar(d, "MISSING"), "");
});
test("a wrangler var: the top-level [vars] only, never an environment's or another table's", () => {
  const d = repo(
    "env-vars",
    "wrangler.toml",
    '[env.staging.vars]\nACCESS_ISSUER = "https://staging.example.com"\n[other]\nACCESS_AUD = "not-a-var"\n[vars]\nACCESS_ISSUER = "https://team.example.com"\n[env.prod.vars]\nACCESS_AUD = "prod-only"\n',
  );
  assert.equal(qaWranglerVar(d, "ACCESS_ISSUER"), "https://team.example.com");
  assert.equal(qaWranglerVar(d, "ACCESS_AUD"), "");
});
test("a wrangler var: a [vars] header with a trailing comment or quotes is still [vars]", () => {
  assert.equal(
    qaWranglerVar(repo("vars-comment", "wrangler.toml", '[vars] # local\nACCESS_AUD = "a1"\n'), "ACCESS_AUD"),
    "a1",
  );
  assert.equal(
    qaWranglerVar(repo("vars-quoted", "wrangler.toml", '[ "vars" ]\nACCESS_AUD = "a2"\n'), "ACCESS_AUD"),
    "a2",
  );
});
test("a wrangler var: a bracket line inside a multi-line string is not a header, and a quoted other name is not [vars]", () => {
  const multi = repo(
    "vars-multi",
    "wrangler.toml",
    `[vars]\nNOTE = """\n[other]\n"""\n"release notes" = """\n[other]\n"""\n"release \\"notes\\"" = """\n[other]\n"""\nsite."long key" = '''\n[x]\n'''\nACCESS_AUD = "a3"\n`,
  );
  assert.equal(qaWranglerVar(multi, "ACCESS_AUD"), "a3");
  const spaced = repo("vars-spaced", "wrangler.toml", '["v ars"]\nACCESS_AUD = "no"\n');
  assert.equal(qaWranglerVar(spaced, "ACCESS_AUD"), "");
});
test("a wrangler var: triple quotes in a comment or inside a one-line string open nothing", () => {
  const d = repo(
    "vars-tq",
    "wrangler.toml",
    '[vars]\n# """ example\n# NOTE = """\nNOTE = "say \\"\\"\\" here"\nONE = """one line"""\nACCESS_AUD = "aud-1"\n',
  );
  assert.equal(qaWranglerVar(d, "ACCESS_AUD"), "aud-1");
});

test("the local token verifies against its own key set and carries Access's claims", () => {
  const { jwks, jwt } = qaLocalAccess("a@example.com", "aud-1", "https://team.example.com", 1_000);
  const [h, p, sig] = jwt.split(".");
  const key = JSON.parse(jwks).keys[0];
  assert.equal(
    verify(
      "sha256",
      Buffer.from(`${h}.${p}`),
      createPublicKey({ key, format: "jwk" }),
      Buffer.from(sig ?? "", "base64url"),
    ),
    true,
  );
  assert.equal(JSON.parse(Buffer.from(h ?? "", "base64url").toString()).kid, key.kid);
  assert.deepEqual(JSON.parse(Buffer.from(p ?? "", "base64url").toString()), {
    email: "a@example.com",
    sub: "qa-local:a@example.com",
    iss: "https://team.example.com",
    aud: ["aud-1"],
    iat: 1_000,
    exp: 1_000 + 12 * 3600,
  });
  assert.equal(key.d, undefined, "the key set must hold the public half only");
});
test("headers: the token alone, the pair alone, and nothing", () => {
  assert.deepEqual(qaAccessHeaders(undefined, "", "J"), { "Cf-Access-Jwt-Assertion": "J" });
  assert.deepEqual(qaAccessHeaders(undefined, "probe@example.com", "J"), { "Cf-Access-Jwt-Assertion": "J" });
  assert.deepEqual(qaAccessHeaders({ id: "i", secret: "s" }, "probe@example.com"), {
    "CF-Access-Client-Id": "i",
    "CF-Access-Client-Secret": "s",
    "X-Portal-Act-As": "probe@example.com",
  });
  assert.equal(qaAccessHeaders(undefined, "probe@example.com"), undefined);
});
test("the Access headers go to the base URL's own origin only", () => {
  assert.equal(qaSendsAccess("https://dashboard.example.com/trader", "https://dashboard.example.com"), true);
  assert.equal(qaSendsAccess("https://dashboard.example.com/_astro/a.css", "https://dashboard.example.com/trader"), true);
  assert.equal(qaSendsAccess(new URL("http://localhost:8814/x"), "http://localhost:8814"), true);
  // Another host, another port or another scheme is another origin.
  assert.equal(qaSendsAccess("https://api.fontshare.com/v2/css", "https://dashboard.example.com"), false);
  assert.equal(qaSendsAccess("http://localhost:9000/f.woff2", "http://localhost:8814"), false);
  assert.equal(qaSendsAccess("http://dashboard.example.com/", "https://dashboard.example.com"), false);
  assert.equal(qaSendsAccess("https://evil.dashboard.example.com.example/", "https://dashboard.example.com"), false);
  // An unreadable URL or base sends nothing.
  assert.equal(qaSendsAccess("data:text/css,", "https://dashboard.example.com"), false);
  assert.equal(qaSendsAccess("https://dashboard.example.com/", "not a url"), false);
  // A base with no origin (file:, data:) shares it with nothing.
  assert.equal(qaSendsAccess("file:///tmp/b", "file:///tmp/a"), false);
});
test("signed headers: the request's own kept, the Access headers added once under any spelling", () => {
  assert.deepEqual(
    qaSignedHeaders(
      { accept: "*/*", "cf-access-client-id": "stale", "CF-ACCESS-CLIENT-SECRET": "old", referer: "https://s/" },
      { "CF-Access-Client-Id": "ID", "CF-Access-Client-Secret": "SECRET" },
    ),
    [
      { name: "accept", value: "*/*" },
      { name: "referer", value: "https://s/" },
      { name: "CF-Access-Client-Id", value: "ID" },
      { name: "CF-Access-Client-Secret", value: "SECRET" },
    ],
  );
  assert.deepEqual(qaSignedHeaders({}, {}), []);
});
// qaSignAccess against a recorded DevTools session: what it pauses and how it
// continues each paused request. The real-browser half, redirects included, is
// interaction-check.browser.test.ts.
async function signAccess(base: string, headers: Record<string, string> | undefined) {
  const sent: { method: string; params?: Record<string, unknown> }[] = [];
  let paused: ((e: QaPausedRequest) => void) | undefined;
  let sessions = 0;
  const cookies: unknown[] = [];
  const page = {
    context: () => ({
      addCookies: async (c: unknown[]) => void cookies.push(...c),
      newCDPSession: async (p: unknown) => {
        assert.equal(p, page);
        sessions++;
        return {
          send: async (method: string, params?: Record<string, unknown>) => void sent.push({ method, params }),
          on: (_event: string, h: (e: QaPausedRequest) => void) => void (paused = h),
        };
      },
    }),
  };
  await qaSignAccess(page, base, headers);
  const pause = async (requestId: string, url: string) => {
    paused?.({ requestId, request: { url, headers: { accept: "*/*" } } });
    await new Promise((r) => setImmediate(r));
  };
  return { sent, pause, sessions: () => sessions, cookies };
}
test("sign access: a local run's own token is also set as Access's cookie on the site; a service token is not", async () => {
  const local = await signAccess("http://127.0.0.1:8813/start", {
    "Cf-Access-Jwt-Assertion": "J.1",
    "X-Portal-Act-As": "a@b.co",
  });
  assert.deepEqual(local.cookies, [
    { name: "CF_Authorization", value: "J.1", url: "http://127.0.0.1:8813", httpOnly: true, sameSite: "Lax" },
  ]);
  const live = await signAccess("https://site.example", {
    "CF-Access-Client-Id": "ID",
    "CF-Access-Client-Secret": "S",
  });
  assert.deepEqual(live.cookies, []);
});
test("sign access: only the site's origin is paused, and its requests continue with the headers", async () => {
  const s = await signAccess("https://site.example:8443/start?x=1", { "CF-Access-Client-Id": "ID" });
  assert.deepEqual(s.sent, [
    {
      method: "Fetch.enable",
      params: { patterns: [{ urlPattern: "https://site.example:8443/*", requestStage: "Request" }] },
    },
  ]);
  await s.pause("a", "https://site.example:8443/next");
  assert.deepEqual(s.sent[1], {
    method: "Fetch.continueRequest",
    params: {
      requestId: "a",
      headers: [
        { name: "accept", value: "*/*" },
        { name: "CF-Access-Client-Id", value: "ID" },
      ],
    },
  });
});
test("sign access: a paused request off the site (a pattern wildcard's reach) continues untouched", async () => {
  const s = await signAccess("https://site.example", { "CF-Access-Client-Id": "ID" });
  await s.pause("b", "https://site.example.cdn.example/x.css");
  await s.pause("c", "http://site.example/");
  assert.deepEqual(s.sent.slice(1), [
    { method: "Fetch.continueRequest", params: { requestId: "b" } },
    { method: "Fetch.continueRequest", params: { requestId: "c" } },
  ]);
});
test("sign access: no headers opens no session; a base with no origin is refused", async () => {
  const none = await signAccess("https://site.example", undefined);
  assert.equal(none.sessions(), 0);
  assert.deepEqual(none.sent, []);
  await assert.rejects(signAccess("file:///tmp/site/", { "CF-Access-Client-Id": "ID" }), /has no origin to sign/);
});
test("sign access: a request that can no longer be continued does not throw out of the handler", async () => {
  let paused: ((e: QaPausedRequest) => void) | undefined;
  const page = {
    context: () => ({
      addCookies: async () => {},
      newCDPSession: async () => ({
        send: async (method: string) => {
          if (method === "Fetch.continueRequest") throw new Error("Invalid InterceptionId.");
        },
        on: (_e: string, h: (e: QaPausedRequest) => void) => void (paused = h),
      }),
    }),
  };
  await qaSignAccess(page, "https://site.example", { "CF-Access-Client-Id": "ID" });
  const unhandled: unknown[] = [];
  const note = (e: unknown) => void unhandled.push(e);
  process.on("unhandledRejection", note);
  paused?.({ requestId: "z", request: { url: "https://site.example/", headers: {} } });
  await new Promise((r) => setTimeout(r, 10));
  process.off("unhandledRejection", note);
  assert.deepEqual(unhandled, []);
});
test("the token file: none named, named and read, named but missing or empty", () => {
  const f = join(LOCAL, "t.jwt");
  writeFileSync(f, "TOKEN\n");
  assert.equal(qaReadJwtFile(""), "");
  assert.equal(qaReadJwtFile(f), "TOKEN");
  assert.equal(qaReadJwtFile(join(LOCAL, "absent.jwt")), undefined);
  writeFileSync(f, "");
  assert.equal(qaReadJwtFile(f), undefined);
});
test("the Access issuer comes from the account's organization, cached", async () => {
  const cache = join(LOCAL, "org.json");
  process.env.QA_CF_ACCESS_ORG_CACHE = cache;
  writeFileSync(qaCfAccountCache(cache), '{"success":true,"result":{"auth_domain":"team.example.com"}}');
  assert.equal(await qaAccessIssuer(), "https://team.example.com");
  writeFileSync(qaCfAccountCache(cache), '{"success":true,"result":{"name":"no domain"}}');
  chmodSync(qaCfAccountCache(cache), 0o644);
  assert.equal(await qaAccessIssuer(), undefined);
  delete process.env.QA_CF_ACCESS_ORG_CACHE;
});
test("without wrangler's credentials there is no issuer, even from a good cache", async () => {
  const cache = join(LOCAL, "org-nocreds.json");
  process.env.QA_CF_ACCESS_ORG_CACHE = cache;
  writeFileSync(qaCfAccountCache(cache), '{"success":true,"result":{"auth_domain":"team.example.com"}}');
  const saved = process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  try {
    assert.equal(await qaAccessIssuer(), undefined);
  } finally {
    process.env.CLOUDFLARE_ACCOUNT_ID = saved;
    delete process.env.QA_CF_ACCESS_ORG_CACHE;
  }
});

test("qaCfAccountCache: the account goes before the extension, path-safe", () => {
  assert.equal(qaCfAccountCache("/tmp/qa-cf-pages-cache.json", "abc123"), "/tmp/qa-cf-pages-cache.abc123.json");
  assert.equal(qaCfAccountCache("/tmp/cache", "abc123"), "/tmp/cache.abc123");
  assert.equal(qaCfAccountCache("/tmp/c.json", "../x y"), "/tmp/c.___x_y.json");
});
// Each account answers for itself: a cache filled for one account is never read
// for another, and switching back reads the first account's copy again.
test("registry caches are kept per Cloudflare account", async () => {
  const asked: string[] = [];
  const api = createServer((q, s) => {
    const account = /\/accounts\/([^/]+)\//.exec(q.url ?? "")?.[1] ?? "";
    asked.push(account);
    s.setHeader("content-type", "application/json");
    s.end(JSON.stringify({ success: true, result: { auth_domain: `${account}.example.com` } }));
  });
  await new Promise<void>((done) => api.listen(0, "127.0.0.1", () => done()));
  const addr = api.address();
  const saved = { account: process.env.CLOUDFLARE_ACCOUNT_ID, api: process.env.QA_CF_API };
  process.env.QA_CF_API = `http://127.0.0.1:${typeof addr === "object" && addr !== null ? addr.port : 0}`;
  process.env.QA_CF_ACCESS_ORG_CACHE = join(LOCAL, "org-per-account.json");
  try {
    process.env.CLOUDFLARE_ACCOUNT_ID = "acct-a";
    assert.equal(await qaAccessIssuer(), "https://acct-a.example.com");
    process.env.CLOUDFLARE_ACCOUNT_ID = "acct-b";
    assert.equal(await qaAccessIssuer(), "https://acct-b.example.com", "account b was answered from account a's cache");
    process.env.CLOUDFLARE_ACCOUNT_ID = "acct-a";
    assert.equal(await qaAccessIssuer(), "https://acct-a.example.com");
    assert.deepEqual(asked, ["acct-a", "acct-b"], "a fresh per-account copy is not asked for again");
  } finally {
    process.env.CLOUDFLARE_ACCOUNT_ID = saved.account;
    process.env.QA_CF_API = saved.api;
    delete process.env.QA_CF_ACCESS_ORG_CACHE;
    await new Promise<void>((done) => api.close(() => done()));
  }
});
test("the object endpoint's cache never accepts a list answer", async () => {
  const cache = join(LOCAL, "org-list.json");
  process.env.QA_CF_ACCESS_ORG_CACHE = cache;
  writeFileSync(qaCfAccountCache(cache), '{"success":true,"result":[{"auth_domain":"team.example.com"}]}');
  assert.equal(await qaAccessIssuer(), undefined);
  delete process.env.QA_CF_ACCESS_ORG_CACHE;
});
test("a registry answer must have the shape its endpoint returns", () => {
  const named = (e: unknown) => typeof (e as { name?: unknown }).name === "string";
  assert.equal(qaIsGoodRegistry({ success: true, result: [{ name: "a" }] }, named), true);
  assert.equal(
    qaIsGoodRegistry({ success: true, result: { name: "a" } }, named),
    false,
    "an object never passes for a list endpoint",
  );
  assert.equal(qaIsGoodRegistry({ success: true, result: { name: "a" } }, named, "object"), true);
  assert.equal(qaIsGoodRegistry({ success: true, result: [{ name: "a" }] }, named, "object"), false);
  assert.equal(qaIsGoodRegistry({ success: false, result: [] }, named), false);
});

// ── qaSightStampPath: the sighted review's record, beside the interaction stamp ──
test("qaSightStampPath is sighted-<slug>-<tree> under QA_DONE_DIR, apart from the interaction stamp", () => {
  const prev = process.env.QA_DONE_DIR;
  process.env.QA_DONE_DIR = "/d";
  try {
    assert.equal(qaSightStampPath("/x/app", "abc"), `/d/sighted-${qaRepoSlug("/x/app")}-abc`);
    assert.notEqual(qaSightStampPath("/x/app", "abc"), qaInteractionStampPath("/x/app", "abc"));
  } finally {
    if (prev === undefined) delete process.env.QA_DONE_DIR;
    else process.env.QA_DONE_DIR = prev;
  }
});
// One rule joins a route to the base for every script that loads pages.
test("route URLs: under the base's path, the base's query dropped, a whole or scheme-relative URL as it is", () => {
  assert.equal(qaRouteUrl("http://localhost:8813", "/about"), "http://localhost:8813/about");
  assert.equal(qaRouteUrl("http://localhost:8813/", "about"), "http://localhost:8813/about");
  assert.equal(qaRouteUrl("http://localhost:8813/qa/", "/gone"), "http://localhost:8813/qa/gone");
  assert.equal(qaRouteUrl("http://localhost:8813/qa", "gone?x=1#y"), "http://localhost:8813/qa/gone?x=1#y");
  assert.equal(qaRouteUrl("http://localhost:8813/qa/?preview=1", "/gone"), "http://localhost:8813/qa/gone");
  // ".." is resolved on the joined path, as a browser resolves the string join.
  assert.equal(qaRouteUrl("http://localhost:8813/qa/", "/nested/../../qa/gone"), "http://localhost:8813/qa/gone");
  assert.equal(qaRouteUrl("http://localhost:8813/qa/", "/nested/../gone?x=1"), "http://localhost:8813/qa/gone?x=1");
  assert.equal(qaRouteUrl("http://localhost:8813/", "/"), "http://localhost:8813/");
  assert.equal(qaRouteUrl("http://localhost:8813", "//127.0.0.1:8814/gone"), "http://127.0.0.1:8814/gone");
  assert.equal(qaRouteUrl("http://localhost:8813", "http://127.0.0.1:8814/x"), "http://127.0.0.1:8814/x");
});

// An app's not-found screen answers 404 at any unknown address, drawn in its own frame.
test("expected statuses: none, several routes each with its code, and a malformed entry throws", () => {
  assert.deepEqual([...qaExpectedStatuses("")], []);
  assert.deepEqual(
    [...qaExpectedStatuses(" /no-such-page=404\t/sales/reviews/x=404 /boom=503 ")],
    [
      ["/no-such-page", 404],
      ["/sales/reviews/x", 404],
      ["/boom", 503],
    ],
  );
  for (const bad of [
    "/ok=200",
    "/moved=301",
    "no-slash=404",
    "/x=4044",
    "/x=",
    "/x",
    "//=404",
    "//evil.example/x=404",
    "/\\=404",
    "/\\evil.example=404",
    "/a\\b=404",
  ])
    assert.throws(() => qaExpectedStatuses(bad), /--expect-status: .* is not <route>=<4xx or 5xx code>/, bad);
});

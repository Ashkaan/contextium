// npm-stub.ts — the `npm` the deps tests put first on PATH, so no test needs
// a registry. The test writes a two-line `npm` wrapper that execs this file
// with the test's own node.
//
// Every call appends `<argv> @ <cwd>` to $STUB_NPM_LOG.
//
// `npm ci` installs what the package-lock.json in its cwd names: for each
// `node_modules/<name>` entry that is not optional, a folder holding a
// package.json at the locked version, plus `node_modules/.package-lock.json`,
// npm's record of what it installed. The `optional` entries are left out, as a
// platform package for another OS is; `devOptional` ones are installed, as
// `npm ci --include=dev` installs them. $STUB_NPM_MODE changes that:
//   fail  — print an npm-style error and exit 1
//   hang  — write this pid to $STUB_NPM_PIDFILE and never finish
//   wrong — install every package at 9.9.9
//   block — read $STUB_NPM_FIFO (waits until the test writes it), then install
//
// Any other command (`npm run build`) exits 0 in a folder holding `.build-ok`,
// and prints "build: boom" and exits 1 otherwise, as serve.test.ts's npm does.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const log = process.env.STUB_NPM_LOG;
if (log) appendFileSync(log, `${args.join(" ")} @ ${process.cwd()}\n`);

if (args[0] !== "ci") {
  if (existsSync(".build-ok")) process.exit(0);
  process.stdout.write("build: boom\n");
  process.exit(1);
}

const mode = process.env.STUB_NPM_MODE ?? "";
if (mode === "fail") {
  process.stderr.write("npm error code ETARGET\nnpm error notarget No matching version found for dep-a\n");
  process.exit(1);
}
if (mode === "hang") {
  writeFileSync(process.env.STUB_NPM_PIDFILE ?? "/dev/null", String(process.pid));
  setInterval(() => {}, 1 << 30);
} else {
  if (mode === "block") readFileSync(process.env.STUB_NPM_FIFO ?? "/dev/null");
  type Entry = { version?: string; optional?: boolean; devOptional?: boolean };
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as { packages?: Record<string, Entry> };
  const installed: Record<string, Entry> = {};
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key.startsWith("node_modules/") || entry.optional) continue;
    const version = mode === "wrong" ? "9.9.9" : (entry.version ?? "");
    mkdirSync(key, { recursive: true });
    writeFileSync(join(key, "package.json"), JSON.stringify({ name: key.slice("node_modules/".length), version }));
    installed[key] = { ...entry, version };
  }
  // npm leaves no node_modules at all when the lockfile names no package.
  if (Object.keys(installed).length > 0) {
    mkdirSync("node_modules", { recursive: true });
    writeFileSync(
      "node_modules/.package-lock.json",
      JSON.stringify({ name: "stub", lockfileVersion: 3, requires: true, packages: installed }, null, 2),
    );
  }
  process.stdout.write(`added ${Object.keys(installed).length} packages\n`);
}

// cli-exit.test.ts — a program that exits through cli-exit keeps everything it
// printed, and still leaves with its status.
//
// `exit` is plain enough to test by import. Everything else ends the process
// that calls it, so each of those cases writes a tiny program into a temp dir,
// importing cli-exit by absolute path, and spawns it. The drain cases pipe the
// program into a reader that sleeps first, so the pipe is full when the program
// finishes — the condition under which process.exit() dropped the tail.
//
// Run: node --experimental-strip-types --test packages/cli-exit/cli-exit.test.ts

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Exit, exit } from "./cli-exit.ts";
import { CHILD_LIMIT_MS } from "../test-limits/test-limits.ts";

const LIB = join(dirname(fileURLToPath(import.meta.url)), "cli-exit.ts");
const TMP = mkdtempSync(join(tmpdir(), "cli-exit-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

let n = 0;
/** Write a program whose body follows the import, and return its path. */
function program(body: string): string {
  const path = join(TMP, `p${n++}.ts`);
  writeFileSync(
    path,
    `import { drainThenExit, drainThenSignal, exit, registerExitCleanup, runToExit } from ${JSON.stringify(LIB)};\n${body}\n`,
  );
  return path;
}
/** Run it with stdout (or stderr) into a reader that sleeps first; `rc=` lands on the other stream. */
function throughSlowPipe(path: string, stream: "stdout" | "stderr" = "stdout"): { out: string; rc: string } {
  const pipe = stream === "stdout" ? "" : "2>&1 >/dev/null";
  const r = spawnSync(
    "sh",
    [
      "-c",
      `{ "$0" --experimental-strip-types "$1" ${pipe}; echo "rc=$?" >&3; } 3>&2 | { sleep 1; cat; }`,
      process.execPath,
      path,
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: CHILD_LIMIT_MS },
  );
  return { out: r.stdout, rc: /rc=(\d+)/.exec(r.stderr)?.[1] ?? `none: ${r.stderr}` };
}
const LINES = 20_000; // about 300 KiB — several times a 64 KiB pipe buffer

test("exit throws an Exit carrying the status, and ends nothing itself", () => {
  assert.throws(
    () => exit(3),
    (e: unknown) => e instanceof Exit && e.code === 3,
  );
});

test("a long report and exit(1) through a slow pipe: every line, then the status", () => {
  const p = program(`await runToExit(() => {
  for (let i = 0; i < ${LINES}; i++) process.stdout.write(\`line \${i} of a long report\\n\`);
  process.stdout.write("VERDICT\\n");
  exit(1);
});`);
  const r = throughSlowPipe(p);
  assert.equal(r.out.split("\n").filter((l) => l.startsWith("line ")).length, LINES);
  assert.ok(r.out.endsWith("VERDICT\n"), "the last line written is the last line read");
  assert.equal(r.rc, "1");
});

test("stderr drains too", () => {
  const p = program(`await runToExit(() => {
  for (let i = 0; i < ${LINES}; i++) process.stderr.write(\`warning \${i}\\n\`);
  exit(2);
});`);
  const r = throughSlowPipe(p, "stderr");
  assert.equal(r.out.split("\n").filter((l) => l.startsWith("warning ")).length, LINES);
  assert.equal(r.rc, "2");
});

test("a main that returns keeps the status it set, and ends despite a live timer", () => {
  const p = program(`setInterval(() => {}, 1000);
await runToExit(() => {
  process.stdout.write("done\\n");
  process.exitCode = 5;
});`);
  const r = spawnSync(process.execPath, ["--experimental-strip-types", p], {
    encoding: "utf8",
    timeout: CHILD_LIMIT_MS,
  });
  assert.equal(r.error, undefined, "the program ended on its own, before the timeout");
  assert.equal(r.stdout, "done\n");
  assert.equal(r.status, 5);
});

test("an error that is not an Exit still crashes, with its message", () => {
  const p = program(`await runToExit(() => {
  throw new Error("boom from main");
});`);
  const r = spawnSync(process.execPath, ["--experimental-strip-types", p], {
    encoding: "utf8",
    timeout: CHILD_LIMIT_MS,
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /boom from main/);
});

test("an event callback leaves through drainThenExit with its own status", () => {
  const p = program(`setTimeout(() => {
  for (let i = 0; i < ${LINES}; i++) process.stdout.write(\`from a callback \${i}\\n\`);
  process.exitCode = 4;
  drainThenExit();
}, 10);
await runToExit(() => new Promise(() => {}));`);
  const r = throughSlowPipe(p);
  assert.equal(r.out.split("\n").filter((l) => l.startsWith("from a callback ")).length, LINES);
  assert.equal(r.rc, "4");
});

const BYTES = 2 * 1024 * 1024;
const REPORT = Buffer.concat([Buffer.alloc(BYTES, "A"), Buffer.from("\nREPORT\n")]);
const DIAGNOSTICS = Buffer.concat([Buffer.alloc(BYTES, "B"), Buffer.from("\nWARNINGS\n")]);

async function heldPipes(mode: "immediate" | "drain", broken?: "stdout" | "stderr") {
  const path = program(`
setInterval(() => {}, 1000);
let flushed = 0;
process.stdout.write(Buffer.alloc(${BYTES}, "A"), () => flushed++);
process.stdout.write("\\nREPORT\\n");
process.stderr.write(Buffer.alloc(${BYTES}, "B"), () => flushed++);
process.stderr.write("\\nWARNINGS\\n");
process.on("message", () => {
  if (${JSON.stringify(mode)} === "immediate") process.exit(2);
  process.exitCode = 2;
  drainThenExit();
  process.send("draining");
  setTimeout(() => {
    process.exitCode = 7;
    drainThenExit();
  }, 5);
});
process.send({ pending: [process.stdout.writableLength, process.stderr.writableLength], flushed });
`);
  const child = spawn(process.execPath, [path], { stdio: ["ignore", "pipe", "pipe", "ipc"] });
  const finished = once(child, "close");
  const exited = once(child, "exit");
  const watchdog = setTimeout(() => child.kill("SIGKILL"), CHILD_LIMIT_MS);
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on("data", (data: Buffer) => out.push(data)).pause();
  child.stderr.on("data", (data: Buffer) => err.push(data)).pause();

  try {
    const [ready] = await Promise.race([
      once(child, "message"),
      exited.then(() => assert.fail("child exited before filling its pipes")),
    ]);
    assert.ok(ready.pending.every((bytes: number) => bytes > 0));
    assert.equal(ready.flushed, 0);
    child.send("exit now");
    if (broken) {
      const [message] = await once(child, "message");
      assert.equal(message, "draining");
      child[broken].destroy();
    }
    if (mode === "immediate") await exited;
    if (mode === "drain") await delay(30);
    if (broken !== "stderr") child.stderr.resume();
    if (mode === "drain") await delay(30);
    if (broken !== "stdout") child.stdout.resume();
    const [status, signal] = await finished;
    assert.equal(signal, null);
    return { out: Buffer.concat(out), err: Buffer.concat(err), status };
  } finally {
    clearTimeout(watchdog);
    child.kill();
  }
}

test("immediate exit loses both queued tails under backpressure", async () => {
  const result = await heldPipes("immediate");
  assert.equal(result.status, 2);
  assert.ok(result.out.length > 0 && result.out.length < REPORT.length);
  assert.ok(result.err.length > 0 && result.err.length < DIAGNOSTICS.length);
});

test("both slow pipes drain in order and the first selected status wins", async () => {
  const result = await heldPipes("drain");
  assert.equal(result.status, 2);
  assert.ok(result.out.equals(REPORT), "stdout matched byte for byte");
  assert.ok(result.err.equals(DIAGNOSTICS), "stderr matched byte for byte");
});

for (const broken of ["stdout", "stderr"] as const) {
  test(`a closed ${broken} preserves status and drains the accepting pipe`, async () => {
    const result = await heldPipes("drain", broken);
    assert.equal(result.status, 2);
    if (broken === "stdout") {
      assert.ok(result.err.equals(DIAGNOSTICS), "stderr matched byte for byte");
    } else {
      assert.ok(result.out.equals(REPORT), "stdout matched byte for byte");
    }
  });
}

test("an explicit undefined status clears a preset status, as process.exit(undefined) does", () => {
  const path = program("process.exitCode = 7; drainThenExit(undefined);");
  assert.equal(spawnSync(process.execPath, [path], { timeout: CHILD_LIMIT_MS }).status, 0);
});

test("the selected status survives the drain deadline with both pipes stalled", async () => {
  const path = program(`
process.stdout.write(Buffer.alloc(${BYTES}));
process.stderr.write(Buffer.alloc(${BYTES}));
drainThenExit(143, 40);
`);
  const child = spawn(process.execPath, [path], { stdio: ["ignore", "pipe", "pipe"] });
  const watchdog = setTimeout(() => child.kill("SIGKILL"), CHILD_LIMIT_MS);
  try {
    assert.deepEqual(await once(child, "exit"), [143, null]);
  } finally {
    clearTimeout(watchdog);
  }
});

test("exit cleanup runs once and its own diagnostic drains too", () => {
  const path = program(`
registerExitCleanup(() => process.stderr.write("a".repeat(${BYTES}) + "\\nCLEANED\\n"));
drainThenExit(2);
`);
  const result = throughSlowPipe(path, "stderr");
  assert.equal(result.rc, "2");
  assert.ok(result.out === "a".repeat(BYTES) + "\nCLEANED\n");
});

test("exit cleanup still runs after an unexpected crash", () => {
  const path = program(`
registerExitCleanup(() => process.stderr.write("CLEANED\\n"));
throw new Error("unexpected");
`);
  const result = spawnSync(process.execPath, [path], { encoding: "utf8", timeout: CHILD_LIMIT_MS });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unexpected/);
  assert.equal(result.stderr.match(/^CLEANED$/gm)?.length, 1);
});

test("a command with natural completion lets its scheduled work finish", () => {
  const path = program(`
await runToExit(() => {
  console.log("started");
  setTimeout(() => console.log("finished"), 20);
}, { drainOnReturn: false });
`);
  const result = spawnSync(process.execPath, [path], { encoding: "utf8", timeout: CHILD_LIMIT_MS });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "started\nfinished\n");
});

test("relaying a child's signal preserves the signal and the preceding two streams", async () => {
  const path = program(`
process.on("SIGTERM", () => {});
process.stdout.write(Buffer.alloc(${BYTES}, "A"));
process.stdout.write("\\nREPORT\\n");
process.stderr.write(Buffer.alloc(${BYTES}, "B"));
process.stderr.write("\\nWARNINGS\\n");
drainThenSignal("SIGTERM");
`);
  const child = spawn(process.execPath, [path], { stdio: ["ignore", "pipe", "pipe"] });
  const done = once(child, "close");
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (bytes: Buffer) => stdout.push(bytes)).pause();
  child.stderr.on("data", (bytes: Buffer) => stderr.push(bytes)).pause();
  const watchdog = setTimeout(() => child.kill("SIGKILL"), CHILD_LIMIT_MS);
  try {
    await delay(150);
    child.stderr.resume();
    await delay(45);
    child.stdout.resume();
    assert.deepEqual(await done, [null, "SIGTERM"]);
    assert.ok(Buffer.concat(stdout).equals(REPORT));
    assert.ok(Buffer.concat(stderr).equals(DIAGNOSTICS));
  } finally {
    clearTimeout(watchdog);
  }
});

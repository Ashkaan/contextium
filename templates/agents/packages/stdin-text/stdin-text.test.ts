// stdin-text.test.ts — readStdinText reads a pipe to its end even when stdin was
// made non-blocking and the writer is slow, which is where readFileSync(0)
// fails with EAGAIN.
//
// Each case runs a tiny program as its own process (stdin is per process), fed
// by a writer that waits before writing, so the read starts on an empty pipe.
//
// Run: node --experimental-strip-types --test packages/stdin-text/stdin-text.test.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHILD_LIMIT_MS } from "../test-limits/test-limits.ts";

const LIB = join(dirname(fileURLToPath(import.meta.url)), "stdin-text.ts");
const TMP = mkdtempSync(join(tmpdir(), "stdin-text-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

let n = 0;
/** A reader program: touches process.stdin the way `import process` does, reads, prints the length and text. */
function reader(body = "process.stdout.write(JSON.stringify(readStdinText()));"): string {
  const p = join(TMP, `reader-${n++}.ts`);
  writeFileSync(
    p,
    `import process from "node:process";\nimport { readStdinText } from ${JSON.stringify(LIB)};\n${body}\n`,
  );
  return p;
}

/** A writer that sleeps, then writes `text` in two halves with a pause between. */
function slowWriter(text: string): string {
  const p = join(TMP, `writer-${n++}.ts`);
  writeFileSync(
    p,
    `const t = ${JSON.stringify(text)};
const h = Math.floor(t.length / 2);
setTimeout(() => { process.stdout.write(t.slice(0, h)); setTimeout(() => process.stdout.write(t.slice(h)), 300); }, 500);
`,
  );
  return p;
}

/** `writer | reader` through a shell pipe, as a live check runs it. */
function pipe(writer: string, readerPath: string) {
  return spawnSync(
    "bash",
    [
      "-c",
      'node --experimental-strip-types "$1" | node --experimental-strip-types "$2"; echo " exit=${PIPESTATUS[1]}"',
      "pipe",
      writer,
      readerPath,
    ],
    {
      encoding: "utf8",
    },
  );
}

test("a slow writer's whole output arrives after `import process` made stdin non-blocking", () => {
  const text = 'job: started run_x\n{"owed":1}\njob: run_x COMPLETED\n';
  const r = pipe(slowWriter(text), reader());
  assert.equal(r.stderr, "", r.stderr);
  const [out, status] = r.stdout.split(" exit=");
  assert.equal(JSON.parse(out ?? ""), text);
  assert.equal(status?.trim(), "0");
});

test("input past one 64 KiB read, with a character split across reads, stays whole", () => {
  const text = `${"a".repeat(64 * 1024 - 1)}é${"b".repeat(70_000)}\n`;
  const r = pipe(slowWriter(text), reader());
  assert.equal(r.stderr, "", r.stderr);
  assert.equal(JSON.parse(r.stdout.split(" exit=")[0] ?? ""), text);
});

test("no input reads as the empty string", () => {
  const p = reader();
  const devNull = spawnSync("bash", ["-c", 'node --experimental-strip-types "$1" < /dev/null', "devnull", p], { encoding: "utf8" });
  assert.equal(devNull.stdout, '""');
  const closedPipe = spawnSync("bash", ["-c", 'true | node --experimental-strip-types "$1"', "closed", p], { encoding: "utf8" });
  assert.equal(closedPipe.stdout, '""');
});

test("a read error other than EAGAIN is thrown, not waited on", () => {
  const p = reader(
    "try { readStdinText(987); process.stdout.write('no error'); } catch (e) { process.stdout.write((e as NodeJS.ErrnoException).code ?? 'none'); }",
  );
  const r = spawnSync("node", ["--experimental-strip-types", p], { encoding: "utf8", input: "", timeout: CHILD_LIMIT_MS });
  assert.equal(r.stdout, "EBADF");
});

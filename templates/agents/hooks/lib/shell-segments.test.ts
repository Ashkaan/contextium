// Tests for shell-segments.sh, the quote-aware lexer the write hook sources.
//
// Run: node --test --experimental-strip-types .agents/hooks/lib/shell-segments.test.ts
//
// The library stays bash — check-shared-checkout-write.sh sources it, and bash
// cannot source TypeScript — so this suite drives it the only way TypeScript
// can: a `bash -c` that sources the file and calls one function with the
// command as "$1". Every case asserts the exact lines the function prints,
// because the write hook reads them positionally.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const LIB = join(dirname(fileURLToPath(import.meta.url)), "shell-segments.sh");
assert.ok(existsSync(LIB), `library not found at ${LIB}`);

/** The lines `<fn> "$cmd"` prints, an empty line kept as "". */
function call(fn: "split_segments" | "split_words", cmd: string): string[] {
  const res = spawnSync("bash", ["-c", `source "$0"; ${fn} "$1"`, LIB, cmd], { encoding: "utf8" });
  assert.equal(res.status, 0, `${fn} exited ${res.status}: ${res.stderr}`);
  // Every printed line ends in a newline, so the split leaves one empty tail.
  const lines = res.stdout.split("\n");
  lines.pop();
  return lines;
}

test("split_segments cuts at unquoted ; & and |", () => {
  assert.deepEqual(call("split_segments", "a; b && c || d | e"), ["a", " b ", "", " c ", "", " d ", " e"]);
});

test("split_segments keeps a quoted separator inside its segment", () => {
  assert.deepEqual(call("split_segments", 'echo "one; two"; git add .'), ['echo "one; two"', " git add ."]);
  assert.deepEqual(call("split_segments", "echo 'a|b' && rm x"), ["echo 'a|b' ", "", " rm x"]);
});

test("split_segments: a backslash escapes only inside double quotes", () => {
  // Inside single quotes `\` is literal, so the quote closes and the `;` cuts.
  assert.deepEqual(call("split_segments", "echo 'a\\'; git add -A"), ["echo 'a\\'", " git add -A"]);
  // Inside double quotes `\"` does not close the string.
  assert.deepEqual(call("split_segments", 'echo "a\\"; b"; c'), ['echo "a\\"; b"', " c"]);
});

test("split_segments joins a newline inside an open quote into one segment", () => {
  assert.deepEqual(call("split_segments", 'echo "line one\nrm x"; ls'), ['echo "line one rm x"', " ls"]);
});

test("split_segments prints one line per unquoted newline", () => {
  assert.deepEqual(call("split_segments", "a\nb"), ["a", "b"]);
});

test("split_segments of empty input prints one empty segment", () => {
  assert.deepEqual(call("split_segments", ""), [""]);
});

test("split_words tags words with their quotes consumed", () => {
  assert.deepEqual(call("split_words", 'cp /tmp/a "/x/my file"'), ["W cp", "W /tmp/a", "W /x/my file"]);
  assert.deepEqual(call("split_words", "echo 'a b'c"), ["W echo", "W a bc"]);
});

test("split_words tags redirections and drops an attached descriptor", () => {
  assert.deepEqual(call("split_words", "echo x 2>> log"), ["W echo", "W x", "R >", "W log"]);
  assert.deepEqual(call("split_words", "0</tmp/in touch f"), ["L <", "W /tmp/in", "W touch", "W f"]);
  // A quoted digit is a file name, not a descriptor.
  assert.deepEqual(call("split_words", 'touch "2">log'), ["W touch", "W 2", "R >", "W log"]);
});

test("split_words: a quoted > is prose, an unquoted # at a word start is a comment", () => {
  assert.deepEqual(call("split_words", "printf '%s' '> /f'"), ["W printf", "W %s", "W > /f"]);
  assert.deepEqual(call("split_words", "touch f # note"), ["W touch", "W f"]);
  assert.deepEqual(call("split_words", "touch issue#3.ts"), ["W touch", "W issue#3.ts"]);
});

test("split_words of empty input prints nothing", () => {
  assert.deepEqual(call("split_words", ""), []);
});

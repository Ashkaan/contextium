// completion.test.ts — whether a landing still runs, read from its lock.
// completion.ts is a library: imported here.
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/completion.test.ts

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { withLock } from "../../../packages/file-lock/file-lock.ts";
import { LANDING_LOCK, landingRuns } from "./completion.ts";

const TMP = mkdtempSync(join(tmpdir(), "completion-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
const state = (name: string): string => {
  const d = join(TMP, name);
  mkdirSync(d);
  return d;
};

test("no lock file, or no state folder: no landing is running", () => {
  assert.equal(landingRuns(state("none"), 0), false);
  assert.equal(landingRuns(join(TMP, "absent"), 0), false);
});

test("a held lock is a running landing, and a released one is not", () => {
  const s = state("held");
  withLock(join(s, LANDING_LOCK), () => assert.equal(landingRuns(s, 0), true, "while it is held"));
  assert.equal(landingRuns(s, 0), false, "once it is let go");
});

test("a lock that cannot be tried throws rather than answering", () => {
  const s = state("unreadable");
  mkdirSync(join(s, LANDING_LOCK));
  assert.throws(() => landingRuns(s, 0));
});

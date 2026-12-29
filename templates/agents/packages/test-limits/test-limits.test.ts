// test-limits.test.ts — CHILD_LIMIT_MS is one generous hang limit, waitUntil
// ends a poll at its limit, naming what it waited for, and untilStarted judges
// only an attempt whose fixture started before the tested code's own limit.
//
// The waitUntil cases run on node:test's controlled clock (`mock.timers`), so
// this suite judges no real time of its own.
//
// Run: node --test --experimental-strip-types packages/test-limits/test-limits.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { CHILD_LIMIT_MS, START_LIMITS_MS, untilStarted, waitUntil, waitUntilSync } from "./test-limits.ts";

/** Lets every queued promise callback run, so a tick's effects are visible. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

test("CHILD_LIMIT_MS is a whole number of at least 300 000 ms", () => {
  assert.ok(Number.isInteger(CHILD_LIMIT_MS));
  assert.ok(CHILD_LIMIT_MS >= 300_000, String(CHILD_LIMIT_MS));
});

test("waitUntil resolves once its check turns true", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let ready = false;
  let calls = 0;
  let done = false;
  const wait = waitUntil(() => {
    calls += 1;
    return ready;
  }, "the flag").then(() => {
    done = true;
  });
  await settle();
  t.mock.timers.tick(1_000);
  await settle();
  assert.equal(done, false, "still waiting while the check is false");
  ready = true;
  t.mock.timers.tick(1_000);
  await settle();
  await wait;
  assert.equal(done, true);
  assert.ok(calls >= 2, `the check ran ${calls} time(s)`);
});

test("waitUntil accepts an async check", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  await waitUntil(async () => true, "an async flag");
});

test("waitUntil rejects at its limit, naming what it waited for", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let outcome: unknown = "pending";
  // not a hang limit: the limit under test, on the controlled clock
  const wait = waitUntil(() => false, "the pid file", 50).then(
    () => {
      outcome = "resolved";
    },
    (e: unknown) => {
      outcome = e;
    },
  );
  await settle();
  for (let ms = 0; ms < 49; ms++) {
    t.mock.timers.tick(1);
    await settle();
  }
  assert.equal(outcome, "pending", "still pending after 49 ms");
  t.mock.timers.tick(2);
  await settle();
  t.mock.timers.tick(100);
  await settle();
  await wait;
  assert.ok(outcome instanceof Error, `rejected past 50 ms, got ${String(outcome)}`);
  assert.equal(outcome.message, "the pid file did not happen within 50 ms");
});

test("an async check that never settles still ends at the limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let outcome: unknown = "pending";
  // not a hang limit: the limit under test, on the controlled clock
  const wait = waitUntil(() => new Promise<boolean>(() => {}), "a hung check", 50).then(
    () => {
      outcome = "resolved";
    },
    (e: unknown) => {
      outcome = e;
    },
  );
  await settle();
  t.mock.timers.tick(49);
  await settle();
  assert.equal(outcome, "pending", "still pending after 49 ms");
  t.mock.timers.tick(2);
  await settle();
  assert.ok(outcome instanceof Error, `rejected past 50 ms, got ${String(outcome)}`);
  assert.equal(outcome.message, "a hung check did not happen within 50 ms");
  await wait;
});

test("an async check that settles false late is looked at again until the limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let calls = 0;
  let outcome: unknown = "pending";
  const wait = waitUntil(
    () => {
      calls += 1;
      return new Promise<boolean>((done) => setTimeout(() => done(calls >= 3), 10));
    },
    "the third slow look",
    // not a hang limit: the limit under test, on the controlled clock
    1_000,
  ).then(
    () => {
      outcome = "resolved";
    },
    (e: unknown) => {
      outcome = e;
    },
  );
  for (let ms = 0; ms < 500 && outcome === "pending"; ms += 5) {
    t.mock.timers.tick(5);
    await settle();
  }
  assert.equal(outcome, "resolved");
  assert.equal(calls, 3);
  await wait;
});

test("waitUntil's default limit is CHILD_LIMIT_MS", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let outcome: unknown = "pending";
  const wait = waitUntil(() => false, "the default").catch((e: unknown) => {
    outcome = e;
  });
  await settle();
  t.mock.timers.tick(CHILD_LIMIT_MS - 1_000);
  await settle();
  assert.equal(outcome, "pending");
  t.mock.timers.tick(2_000);
  await settle();
  t.mock.timers.tick(1_000);
  await settle();
  await wait;
  assert.ok(outcome instanceof Error);
  assert.equal(outcome.message, `the default did not happen within ${CHILD_LIMIT_MS} ms`);
});

test("a check that throws rejects at once with that error", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const boom = new Error("boom");
  await assert.rejects(
    waitUntil(() => {
      throw boom;
    }, "a throwing check"),
    (e) => e === boom,
  );
});

// waitUntilSync blocks the thread between looks, so it cannot run on the
// controlled clock; its cases use a 50 ms limit and assert only lower bounds
// and outcomes, which a busy machine can never make fail.
test("waitUntilSync returns once its check turns true", () => {
  let calls = 0;
  waitUntilSync(() => ++calls >= 3, "the third look");
  assert.equal(calls, 3);
});

test("waitUntilSync throws at its limit, naming what it waited for", () => {
  const started = Date.now();
  let calls = 0;
  assert.throws(
    () =>
      waitUntilSync(
        () => {
          calls += 1;
          return false;
        },
        "the port",
        50,
      ),
    { message: "the port did not happen within 50 ms" },
  );
  assert.ok(Date.now() - started >= 50, "it waited out its limit");
  assert.ok(calls >= 2, `the check ran ${calls} time(s)`);
});

test("waitUntilSync: a check that throws throws at once with that error", () => {
  const boom = new Error("boom");
  const started = Date.now();
  assert.throws(
    () =>
      waitUntilSync(() => {
        throw boom;
      }, "a throwing check"),
    (e) => e === boom,
  );
  assert.ok(Date.now() - started < CHILD_LIMIT_MS);
});

// ── untilStarted ──────────────────────────────────────────────────────────
// The attempts here start nothing: each reports `started` from a list, so the
// cases judge which limits were tried and what came back, never real time.

/** An attempt that reports started only at the limits in <startsAt>, and
 *  records every limit it was given. */
function attemptStartingAt(startsAt: number[]): {
  tried: number[];
  attempt: (limitMs: number) => Promise<{ started: boolean; result: string }>;
} {
  const tried: number[] = [];
  return {
    tried,
    attempt: async (limitMs) => {
      tried.push(limitMs);
      return { started: startsAt.includes(limitMs), result: `run at ${limitMs}` };
    },
  };
}

test("untilStarted's default limits are 500, 2000 and 8000 ms", () => {
  assert.deepEqual([...START_LIMITS_MS], [500, 2_000, 8_000]);
});

test("untilStarted returns the first attempt when its fixture started at 500 ms", async () => {
  const a = attemptStartingAt([500, 2_000, 8_000]);
  assert.deepEqual(await untilStarted(a.attempt, "the stub op"), { limitMs: 500, result: "run at 500" });
  assert.deepEqual(a.tried, [500]);
});

test("untilStarted tries 2000 ms when the fixture had not started at 500 ms", async () => {
  const a = attemptStartingAt([2_000, 8_000]);
  assert.deepEqual(await untilStarted(a.attempt, "the stub op"), { limitMs: 2_000, result: "run at 2000" });
  assert.deepEqual(a.tried, [500, 2_000]);
});

test("untilStarted returns the last limit's attempt when only it started", async () => {
  const a = attemptStartingAt([8_000]);
  assert.deepEqual(await untilStarted(a.attempt, "the stub op"), { limitMs: 8_000, result: "run at 8000" });
  assert.deepEqual(a.tried, [500, 2_000, 8_000]);
});

test("untilStarted fails naming every limit when the fixture never started", async () => {
  const a = attemptStartingAt([]);
  await assert.rejects(untilStarted(a.attempt, "the stub op"), {
    message: "the stub op never started before the limit at 500, 2000 or 8000 ms",
  });
  assert.deepEqual(a.tried, [500, 2_000, 8_000]);
});

test("untilStarted passes an attempt's error through and tries no longer limit", async () => {
  const boom = new Error("the read did not name the limit");
  const tried: number[] = [];
  await assert.rejects(
    untilStarted(async (limitMs) => {
      tried.push(limitMs);
      throw boom;
    }, "the stub op"),
    (e) => e === boom,
  );
  assert.deepEqual(tried, [500]);
});

test("untilStarted tries a custom rising list in order", async () => {
  // not a hang limit: the limits under test; nothing here waits on them
  const a = attemptStartingAt([400]);
  // not a hang limit: the limits under test; nothing here waits on them
  assert.deepEqual(await untilStarted(a.attempt, "x", [100, 400]), { limitMs: 400, result: "run at 400" });
  assert.deepEqual(a.tried, [100, 400]);
});

test("untilStarted with one limit returns when started and names that limit when not", async () => {
  const started = attemptStartingAt([700]);
  // not a hang limit: the limit under test; nothing here waits on it
  assert.deepEqual(await untilStarted(started.attempt, "x", [700]), { limitMs: 700, result: "run at 700" });
  assert.deepEqual(started.tried, [700]);
  const never = attemptStartingAt([]);
  // not a hang limit: the limit under test; nothing here waits on it
  await assert.rejects(untilStarted(never.attempt, "the fake", [700]), {
    message: "the fake never started before the limit at 700 ms",
  });
  assert.deepEqual(never.tried, [700]);
});

test("untilStarted refuses an empty, non-whole, non-positive or non-rising list before any attempt", async () => {
  // A sparse list: forEach would skip its hole, and the loop would then try `undefined`.
  const holes: number[] = new Array(1);
  const holeAfter: number[] = [500];
  holeAfter.length = 2;
  for (const bad of [[], [0], [-500], [1.5], [Number.NaN], [500, 500], [2_000, 500], holes, holeAfter]) {
    const a = attemptStartingAt([500, 2_000]);
    await assert.rejects(untilStarted(a.attempt, "x", bad), /limits/, JSON.stringify(bad));
    assert.deepEqual(a.tried, [], `${JSON.stringify(bad)} ran an attempt`);
  }
});

// test-clock.test.ts — clockFlag pins a launched program's clock to the
// test's instant, frozen or ticking, through argv or NODE_OPTIONS.
//
// Run: node --test --experimental-strip-types --preserve-symlinks --preserve-symlinks-main packages/test-clock/test-clock.test.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { clockFlag, DAY_MS, tickingNow } from "./test-clock.ts";

const MAX = 8_640_000_000_000_000;
const NOON = "2026-12-11T20:00:00.000Z";
const NOON_MS = Date.parse(NOON);

/** Run `code` in a fresh node with `args` before `-e`, and parse its last
 *  stdout line as JSON. */
function child(args: string[], code: string, env: NodeJS.ProcessEnv = {}): Record<string, unknown> {
  const r = spawnSync(process.execPath, [...args, "-e", code], {
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: "", ...env },
  });
  assert.equal(r.status, 0, `child failed: ${r.stderr}`);
  const lines = r.stdout.trim().split("\n");
  return JSON.parse(lines[lines.length - 1]);
}

const REAL_NOW = "performance.timeOrigin + performance.now()";

test("frozen flag in argv: new Date() and Date.now() both return the instant", () => {
  const out = child(
    [clockFlag(NOON)],
    "console.log(JSON.stringify({ iso: new Date().toISOString(), now: Date.now() }))",
  );
  assert.deepEqual(out, { iso: NOON, now: NOON_MS });
});

test("a number instant is the same as its ISO string", () => {
  const out = child([clockFlag(NOON_MS)], "console.log(JSON.stringify({ iso: new Date().toISOString() }))");
  assert.equal(out.iso, NOON);
});

test("frozen flag in NODE_OPTIONS reaches a grandchild launched without flags", () => {
  const grand = `const r = require("node:child_process").spawnSync(process.execPath, ["-e", "console.log(JSON.stringify({ iso: new Date().toISOString(), now: Date.now() }))"], { encoding: "utf8" }); process.stdout.write(r.stdout); if (r.status) process.exit(r.status);`;
  const out = child([], grand, { NODE_OPTIONS: clockFlag(NOON) });
  assert.deepEqual(out, { iso: NOON, now: NOON_MS });
});

test("Date with arguments, Date.parse, Date.UTC and instanceof behave as the real Date", () => {
  const code = `const d = new Date(2020, 0, 1); const e = new Date("2021-02-03T04:05:06.000Z");
console.log(JSON.stringify({
  local: [d.getFullYear(), d.getMonth(), d.getDate()],
  iso: e.toISOString(),
  ms: new Date(5).getTime(),
  parse: Date.parse("2022-03-04T00:00:00.000Z"),
  utc: Date.UTC(2023, 4, 5),
  inst: new Date() instanceof Date && d instanceof Date,
  native: structuredClone(new Date(0)) instanceof Date && !({} instanceof Date),
  subclass: (() => { class SpecialDate extends Date {} return [new SpecialDate(0) instanceof SpecialDate, new Date(0) instanceof SpecialDate, structuredClone(new Date(0)) instanceof SpecialDate]; })(),
}))`;
  const out = child([clockFlag(NOON)], code);
  assert.deepEqual(out, {
    local: [2020, 0, 1],
    iso: "2021-02-03T04:05:06.000Z",
    ms: 5,
    parse: Date.parse("2022-03-04T00:00:00.000Z"),
    utc: Date.UTC(2023, 4, 5),
    inst: true,
    native: true,
    subclass: [true, false, false],
  });
});

test("ticking: reads in one child are ordered, never exactly equal by assumption", () => {
  const code = `const t0 = Date.now(); const d = new Date().getTime(); const t1 = Date.now();
console.log(JSON.stringify({ t0, d, t1 }))`;
  const out = child([clockFlag(NOON, { ticking: true })], code) as { t0: number; d: number; t1: number };
  assert.ok(out.t0 <= out.d && out.d <= out.t1, JSON.stringify(out));
  assert.ok(out.t0 >= NOON_MS && out.t1 < NOON_MS + 60_000, JSON.stringify(out));
});

test("ticking: two children started apart read one moving clock, and it advances within a child", () => {
  const before = performance.timeOrigin + performance.now();
  const flag = clockFlag(NOON, { ticking: true });
  const after = performance.timeOrigin + performance.now();
  // Each child reads the pinned clock between two real-time samples (r0 before,
  // ra after), waits ~60 ms by the real clock, reads again, and reports them all.
  // The bounds use the sample on the matching side of the read, so a scheduling
  // pause anywhere in the child cannot fail a correct clock.
  const code = `const r0 = ${REAL_NOW}; const a = Date.now(); const ra = ${REAL_NOW};
const until = ${REAL_NOW} + 60; while (${REAL_NOW} < until) {}
const b = Date.now(); const rb = ${REAL_NOW};
console.log(JSON.stringify({ r0, a, ra, b, rb }))`;
  type R = { r0: number; a: number; ra: number; b: number; rb: number };
  const first = child([flag], code) as R;
  const waitUntil = performance.now() + 300;
  while (performance.now() < waitUntil) {
    // ~300 ms between the two children
  }
  const second = child([flag], code) as R;
  for (const r of [first, second]) {
    // instant + real elapsed since the flag was made: the flag was made between
    // `before` and `after`, and the read between r0 and ra.
    assert.ok(r.a - NOON_MS >= Math.floor(r.r0 - after) - 2, JSON.stringify({ r, before, after }));
    assert.ok(r.a - NOON_MS <= r.ra - before + 2, JSON.stringify({ r, before, after }));
    assert.ok(r.b - r.a >= 55, `advances within a child: ${JSON.stringify(r)}`);
  }
  assert.ok(second.a - first.a >= 250, `the second child reads later: ${first.a} → ${second.a}`);
});

test("ticking composed after another clock preload reads its own instant, not both shifts", () => {
  const shift = 10 * 365 * DAY_MS;
  const shifting = `--import=data:text/javascript,${encodeURIComponent(
    `const R = Date; globalThis.Date = class extends R { constructor(...a) { super(...(a.length ? a : [R.now() + ${shift}])); } static now() { return R.now() + ${shift}; } };`,
  )}`;
  const before = performance.timeOrigin + performance.now();
  const flag = clockFlag(NOON, { ticking: true });
  const code = `console.log(JSON.stringify({ now: Date.now(), d: new Date().getTime(), r: ${REAL_NOW},
  inst: [new Date() instanceof Date, structuredClone(new Date(0)) instanceof Date, {} instanceof Date] }))`;
  const out = child([flag], code, { NODE_OPTIONS: shifting }) as { now: number; d: number; r: number; inst: boolean[] };
  assert.ok(out.now >= NOON_MS && out.now <= NOON_MS + (out.r - before) + 5, JSON.stringify(out));
  assert.ok(out.d >= out.now && out.d - out.now < 1000, JSON.stringify(out));
  assert.deepEqual(out.inst, [true, true, false], "a native Date is still a Date under both preloads");
});

test("ticking composed after a Date from another VM context still loads and reads its instant", () => {
  const foreign = `--import=data:text/javascript,${encodeURIComponent(
    `import vm from "node:vm"; const F = vm.runInNewContext("Date"); globalThis.Date = class extends F {};`,
  )}`;
  const code = `console.log(JSON.stringify({ now: Date.now(), d: new Date().getTime() }))`;
  const out = child([clockFlag(NOON, { ticking: true })], code, { NODE_OPTIONS: foreign }) as {
    now: number;
    d: number;
  };
  assert.ok(out.now >= NOON_MS && out.now < NOON_MS + 60_000, JSON.stringify(out));
  assert.ok(out.d >= out.now, JSON.stringify(out));
});

test("instant range: invalid instants throw in the caller; the ends are accepted when frozen", () => {
  assert.doesNotThrow(() => clockFlag(0));
  assert.doesNotThrow(() => clockFlag("1970-01-01T00:00:00.000Z"));
  for (const bad of [
    "not a date",
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    1.5,
    MAX + 1,
    -MAX - 1,
  ]) {
    assert.throws(() => clockFlag(bad), /clockFlag/, `should throw: ${String(bad)}`);
  }
  assert.doesNotThrow(() => clockFlag(MAX));
  assert.doesNotThrow(() => clockFlag(-MAX));
  assert.throws(() => clockFlag(MAX, { ticking: true }), /clockFlag/);
  assert.throws(() => clockFlag(-MAX, { ticking: true }), /clockFlag/);
  assert.throws(() => clockFlag(MAX - DAY_MS + 1, { ticking: true }), /clockFlag/);
  assert.doesNotThrow(() => clockFlag(MAX - DAY_MS, { ticking: true }));
  assert.doesNotThrow(() => clockFlag(-MAX + DAY_MS, { ticking: true }));
});

test("tickingNow: instant plus elapsed, never negative, capped at one day", () => {
  const a = 1_000_000;
  assert.equal(tickingNow(NOON_MS, a, a), NOON_MS);
  assert.equal(tickingNow(NOON_MS, a, a + 1234.9), NOON_MS + 1234);
  assert.equal(tickingNow(NOON_MS, a, a - 50), NOON_MS, "a real clock behind the anchor reads the instant");
  assert.equal(tickingNow(NOON_MS, a, a + DAY_MS + 5_000), NOON_MS + DAY_MS);
  assert.equal(tickingNow(MAX - DAY_MS, a, a + DAY_MS + 1), MAX);
});

test("at either accepted end the child's clock is a valid Date", () => {
  const code = `const t0 = Date.now(); const d = new Date(); const t1 = Date.now();
console.log(JSON.stringify({ t0, d: d.getTime(), t1, iso: d.toISOString() }))`;
  type R = { t0: number; d: number; t1: number; iso: string };
  for (const end of [MAX, -MAX]) {
    const out = child([clockFlag(end)], code) as R;
    assert.equal(out.d, end);
    assert.equal(out.t0, out.d);
    assert.equal(out.t1, out.d);
    assert.equal(out.iso, new Date(end).toISOString());
  }
  for (const end of [MAX - DAY_MS, -MAX + DAY_MS]) {
    const out = child([clockFlag(end, { ticking: true })], code) as R;
    assert.ok(out.t0 <= out.d && out.d <= out.t1, JSON.stringify(out));
    assert.ok(out.d >= end && out.d <= MAX, JSON.stringify(out));
    assert.equal(out.iso, new Date(out.d).toISOString());
  }
});

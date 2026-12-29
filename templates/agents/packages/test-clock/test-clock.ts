// test-clock.ts — pin a launched program's clock to the instant its test uses.
//
// For a test whose expected date must match the date a program it launches
// reads from its own clock: settle "today" from one instant, and pass
// `clockFlag(instant)` to the child as an argv `--import`, or inside
// NODE_OPTIONS when the child launches the code that reads the clock (a
// grandchild inherits NODE_OPTIONS, never argv). A run that crosses midnight
// then cannot leave the test on one day and the program on the next.
//
// - Code called in the test's own process: use node:test's
//   `mock.timers.enable({ apis: ["Date"], now })` instead; no preload needed.
// - A program that already accepts a date (a --today flag): pass that.
// - Frozen (the default) stops the clock, so a child that waits on `Date` (a
//   deadline or poll loop) would wait forever. Use `{ ticking: true }` there,
//   at a mid-day instant in the zone whose boundary matters, so a run of
//   seconds cannot reach it.
//
// Test support only; nothing in production imports it.

/** One day in milliseconds: the most a ticking clock advances. */
export const DAY_MS = 86_400_000;
const MAX_MS = 8_640_000_000_000_000; // the range new Date() accepts, either side of 0

/** The ticking clock: `instant` plus the real time elapsed since `anchor`,
 *  floored to whole milliseconds, never negative and capped at one day. The
 *  preload embeds this function's source, so it must stay self-contained. */
export function tickingNow(instant: number, anchor: number, realNow: number): number {
  return instant + Math.min(Math.max(Math.floor(realNow - anchor), 0), 86_400_000);
}

function resolveInstant(instant: string | number, ticking: boolean): number {
  const ms = typeof instant === "string" ? Date.parse(instant) : instant;
  const limit = ticking ? MAX_MS - DAY_MS : MAX_MS;
  if (typeof ms !== "number" || !Number.isInteger(ms) || Math.abs(ms) > limit) {
    throw new Error(
      `clockFlag: ${JSON.stringify(String(instant))} is not a whole-millisecond instant within ±${limit}` +
        (ticking ? " (a ticking clock needs a day of room before the end of the range)" : ""),
    );
  }
  return ms;
}

/** One `--import=data:…` argument that replaces `Date` in the process that
 *  loads it: `new Date()` and `Date.now()` return `instant` (frozen), or
 *  `instant` plus the real time since this call, capped at a day (ticking,
 *  the same moving clock in every process given this flag). Construction with
 *  arguments, `Date.parse`, `Date.UTC` and `instanceof Date` are unchanged
 *  (a native Date, such as a structuredClone, is still `instanceof Date`, and
 *  a subclass of Date keeps its own `instanceof`).
 *  Real time comes from `performance`, which no `Date` replacement shifts, so
 *  a ticking flag composed after another clock preload still reads its own
 *  instant. Throws on an instant `new Date()` could not hold. */
export function clockFlag(instant: string | number, opts: { ticking?: boolean } = {}): string {
  const ticking = opts.ticking === true;
  const ms = resolveInstant(instant, ticking);
  const now = ticking
    ? `const tickingNow = ${tickingNow.toString()};
const anchor = ${performance.timeOrigin + performance.now()};
const now = () => tickingNow(${ms}, anchor, performance.timeOrigin + performance.now());`
    : `const now = () => ${ms};`;
  const src = `${now}
const Real = Date;
// The base Date beneath any Date an earlier preload put in its place: climb
// while the parent is a constructor with a prototype of its own, which stops at
// Function.prototype in this context or any other (a Date from node:vm).
let Native = Real;
for (let p = Object.getPrototypeOf(Native); typeof p === "function" && typeof p.prototype === "object"; p = Object.getPrototypeOf(p)) Native = p;
const Pinned = class extends Real {
  constructor(...a) { if (a.length === 0) super(now()); else super(...a); }
  static now() { return now(); }
  // A native Date is a Date; a subclass of Date keeps its own check.
  static [Symbol.hasInstance](v) {
    return this === Pinned ? v instanceof Native : Function.prototype[Symbol.hasInstance].call(this, v);
  }
};
globalThis.Date = Pinned;
`;
  return `--import=data:text/javascript,${encodeURIComponent(src)}`;
}

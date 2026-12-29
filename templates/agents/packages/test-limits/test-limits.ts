// test-limits.ts — how long a test lets a program it started take,
// or waits to reach a point, before it gives up: a guard against a hang, never
// a judge of speed.
//
// A test that sets its own limit judges speed: under a full suite on a busy
// machine a 1.5 s child can take over 30 s, and a 30 s guard kills it and
// fails the suite. One limit, well past any loaded run, still ends a real hang.
//
// - A spawn option, a node:test `{ timeout }`, a `Date.now() + …` deadline or a
//   `setTimeout` guard that rejects or kills: `CHILD_LIMIT_MS` (a multiple when
//   one limit covers several programs in a row).
// - A poll that waits for something to happen: `await waitUntil(check, what)`,
//   or `waitUntilSync(check, what)` in a helper whose callers cannot await.
// - A wait that expects nothing to happen, a timeout that is the tested code's
//   own setting, or a browser or network deadline is not a hang limit: it keeps
//   its number with `// not a hang limit: <why>`. check-scripts.ts part (e)
//   refuses any other number at the close.
// - A test whose fixture must start before the tested code's own short limit
//   fires (a fake command written in Node, raced against the code's timeout)
//   runs through `untilStarted`, never a single short limit: under load Node
//   can start after the limit has fired, and that run proves nothing. The
//   helper repeats the attempt at a longer limit until the fixture started,
//   and only that run is judged.

export const CHILD_LIMIT_MS = 300_000;

/** How often waitUntil looks again. */
const POLL_MS = 50;

/** Polls <check> until it returns true, then resolves. Rejects with
 *  `<what> did not happen within <limitMs> ms` once the limit passes with the
 *  check still false, or still unsettled: an async check is raced against the
 *  time left, so one that never settles cannot outlast the limit. A check that
 *  throws or rejects rejects at once with its error. */
export async function waitUntil(
  check: () => boolean | Promise<boolean>,
  what: string,
  limitMs: number = CHILD_LIMIT_MS,
): Promise<void> {
  const deadline = Date.now() + limitMs;
  const late = (): Error => new Error(`${what} did not happen within ${limitMs} ms`);
  for (;;) {
    const result = check();
    let ok: boolean;
    if (typeof result === "boolean") {
      ok = result;
    } else {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(late()), Math.max(0, deadline - Date.now()));
      });
      try {
        ok = await Promise.race([result, limit]);
      } finally {
        clearTimeout(timer);
      }
    }
    if (ok) return;
    const left = deadline - Date.now();
    if (left <= 0) throw late();
    await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_MS, left)));
  }
}

/** waitUntil for a synchronous helper: polls <check> until it returns true,
 *  blocking the thread between looks, and throws `<what> did not happen within
 *  <limitMs> ms` once the limit passes with the check still false; a check that
 *  throws throws at once. For a helper whose callers cannot await. */
export function waitUntilSync(check: () => boolean, what: string, limitMs: number = CHILD_LIMIT_MS): void {
  const deadline = Date.now() + limitMs;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    if (check()) return;
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`${what} did not happen within ${limitMs} ms`);
    Atomics.wait(pause, 0, 0, Math.min(POLL_MS, left));
  }
}

/** The limits untilStarted tries by default, in order. Each is the tested
 *  code's own setting for one attempt, not how long the test may take. */
export const START_LIMITS_MS: readonly number[] = [
  500, // not a hang limit: the tested code's own setting; an idle machine starts a Node fake well inside it
  2_000, // not a hang limit: the tested code's own setting, tried when the fake had not started at 500 ms
  8_000, // not a hang limit: the tested code's own setting, the last try; a fake not started by then is broken
];

/** Runs <attempt> at each of <limits> in turn and returns the first attempt
 *  whose fixture started, with that attempt's limit. An attempt whose fixture
 *  had not started when the tested code's limit fired proved nothing, so the
 *  next, longer limit is tried. Rejects with `<what> never started before the
 *  limit at <a>, <b> or <c> ms` when no attempt started. An attempt that
 *  throws rejects at once with its error: a real failure is never retried.
 *  Rejects before any attempt when <limits> is empty, or holds a value that is
 *  not a positive whole number or not above the one before it. */
export async function untilStarted<T>(
  attempt: (limitMs: number) => Promise<{ started: boolean; result: T }>,
  what: string,
  limits: readonly number[] = START_LIMITS_MS,
): Promise<{ limitMs: number; result: T }> {
  if (limits.length === 0) throw new Error("untilStarted needs at least one of its limits");
  // An index loop, not forEach, so a hole in a sparse list is checked too.
  for (let i = 0; i < limits.length; i++) {
    const ms = limits[i];
    if (!Number.isSafeInteger(ms) || ms <= 0) {
      throw new Error(`untilStarted's limits must be positive whole numbers of ms, got ${ms}`);
    }
    if (i > 0 && ms <= limits[i - 1]) {
      throw new Error(`untilStarted's limits must rise, got ${ms} after ${limits[i - 1]}`);
    }
  }
  for (const limitMs of limits) {
    const { started, result } = await attempt(limitMs);
    if (started) return { limitMs, result };
  }
  const named =
    limits.length === 1 ? `${limits[0]}` : `${limits.slice(0, -1).join(", ")} or ${limits[limits.length - 1]}`;
  throw new Error(`${what} never started before the limit at ${named} ms`);
}

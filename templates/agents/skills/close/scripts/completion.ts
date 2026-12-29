// completion.ts — whether a thread's landing is still running. land.ts holds
// `landing.lock` in the thread's state folder for its whole life; the
// end-of-turn check reads it, so a turn never ends under a landing whose result
// no reply could then report.
//
// peers:
//   .agents/skills/close/scripts/completion.test.ts
//   .agents/skills/close/scripts/land.ts          (holds the lock)
//   .agents/skills/close/scripts/end-of-turn.ts   (asks, and waits)

import { existsSync } from "node:fs";
import { join } from "node:path";
import { LockError, withLock } from "../../../packages/file-lock/file-lock.ts";

/** The lock file land.ts holds in the thread's state folder for its whole life. */
export const LANDING_LOCK = "landing.lock";

/** Whether the thread's landing still holds its lock after `waitSeconds`. A
 * lock that cannot be tried throws, naming it. */
export function landingRuns(state: string, waitSeconds: number): boolean {
  const lock = join(state, LANDING_LOCK);
  if (!existsSync(lock)) return false;
  try {
    withLock(lock, () => {}, { waitSeconds });
    return false;
  } catch (e) {
    if (e instanceof LockError && e.status === 1 && e.stderr.trim() === "") return true;
    throw e;
  }
}

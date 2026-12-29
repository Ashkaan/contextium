// packages/network-cut — do a piece of page work again when this machine's
// network changed under it.
//
// WHY. Whenever an interface on the host comes or goes, Chrome fails every
// request it has open with `net::ERR_NETWORK_CHANGED`. On a Docker host that is
// every container start and stop. `page.goto` still resolves when only the page's
// scripts or styles were cut, so a check that trusts the load judges a damaged
// page: `/qa` shot one as "This page could not be displayed" and the review
// graded it P0, while the page was fine.
//
// THE DESIGN. The caller hands over the whole of one load with its judgement.
// If any request of the pages it watched was cut before the work ended, the
// result is thrown away and the work is done again, so files cut while a page
// is scrolled or photographed count too. No other error is ever retried: a
// refused connection, a timeout or a 404 is a real answer about the page.
//
// It imports nothing, so a script anywhere can load it.
//
// Import:
//   import { retakeWhenCut } from "../../../packages/network-cut/network-cut.ts";
//
// Tests only: NETWORK_CUT_TEST_ERROR names one more error text to count as a
// cut, and NETWORK_CUT_TEST_WAITS_MS ("0,0,0") replaces the waits one for one;
// it never changes how many there are.

/** The error Chrome gives a request that was open when the host's network changed. */
const NETWORK_CHANGED = "net::ERR_NETWORK_CHANGED";

/** The waits before each retake: together past the longest burst of changes seen in a week (60 s). */
export const RETAKE_WAITS_MS: readonly number[] = [2_000, 15_000, 45_000];

/** The part of a Playwright page this needs, so any build's Page satisfies it. */
interface RequestFailures {
  on(event: "requestfailed", listener: (request: { failure(): { errorText: string } | null }) => void): unknown;
}

/** What the work reports its page and its errors to. */
export interface CutWatch {
  /** Count this page's cut requests from now on. Call before its first navigation. */
  page(page: RequestFailures): void;
  /** Count an error the work caught itself, when it is a network change. */
  error(e: unknown): void;
}

export type Retaken<T> =
  | { whole: true; value: T; tries: number }
  /** Every try was cut. `value` or `error` is the last try's, and `cut` its count of cut requests. */
  | { whole: false; value?: T; error?: unknown; cut: number; tries: number };

const files = (n: number): string => `${n} ${n === 1 ? "file" : "files"}`;

/** What a caller says as it retakes: one progress line's text. */
export function retakingAfterCut(cut: number, waitMs: number): string {
  return `this machine's network changed and cut ${files(cut)}; trying again in ${waitMs / 1000}s`;
}

/** What a caller says when no try came out whole. */
export function cutOnEveryTry(r: { cut: number; tries: number }): string {
  return `this machine's network changed during all ${r.tries} tries and cut ${files(r.cut)} on the last`;
}

/**
 * Whether this is the network change. Chrome's code stands alone on a failed
 * request and opens Playwright's message ("page.goto: net::ERR_… at <url>").
 * Anywhere else it is part of an address, as in a 404 from /net::ERR_….
 */
function isCut(text: string): boolean {
  const code = /^(?:[\w.]+: )?(net::\w+)/.exec(text)?.[1];
  return code !== undefined && (code === NETWORK_CHANGED || code === process.env.NETWORK_CUT_TEST_ERROR);
}

/**
 * Runs `work`; while its load was cut and a wait is left, waits and runs it
 * again. `onRetake` runs before the wait, and is where a caller drops what the
 * discarded try left behind. Work that throws while its load was whole throws
 * on at once; the last try's error on a cut load comes back in the result, so
 * a caller has to say what an exhausted retake means.
 */
export async function retakeWhenCut<T>(
  work: (watch: CutWatch) => Promise<T>,
  opts: { waits?: readonly number[]; onRetake?: (cut: number, waitMs: number) => void | Promise<void> } = {},
): Promise<Retaken<T>> {
  const inTest = process.env.NETWORK_CUT_TEST_WAITS_MS?.split(",").map(Number) ?? [];
  const waits = (opts.waits ?? RETAKE_WAITS_MS).map((ms, i) => inTest[i] ?? ms);
  for (let tries = 1; ; tries++) {
    // Each try counts its own: a discarded page's late events reach only its own counters.
    let requests = 0;
    let caught = false;
    const watch: CutWatch = {
      page: (page) => {
        page.on("requestfailed", (request) => {
          if (isCut(request.failure()?.errorText ?? "")) requests++;
        });
      },
      error: (e) => {
        if (isCut(e instanceof Error ? e.message : String(e))) caught = true;
      },
    };
    let result: { value: T } | { error: unknown };
    try {
      result = { value: await work(watch) };
    } catch (error) {
      watch.error(error);
      result = { error };
    }
    // The page's own address fails as a request and as goto's error: one cut, not two.
    const cut = Math.max(requests, caught ? 1 : 0);
    if (cut === 0) {
      if ("error" in result) throw result.error;
      return { whole: true, value: result.value, tries };
    }
    const wait = waits[tries - 1];
    if (wait === undefined) return { whole: false, ...result, cut, tries };
    await opts.onRetake?.(cut, wait);
    await new Promise((r) => setTimeout(r, wait));
  }
}

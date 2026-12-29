// network-cut.test.ts — work whose page had a request cut by a network change
// is thrown away and run again, after 2, 15 and 45 seconds; anything else is
// run once, whatever it returns or throws.
//
// The waits run on node:test's controlled clock (`mock.timers`).
//
// Run: node --test --experimental-strip-types packages/network-cut/network-cut.test.ts

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { type CutWatch, RETAKE_WAITS_MS, cutOnEveryTry, retakeWhenCut, retakingAfterCut } from "./network-cut.ts";

const CUT = "net::ERR_NETWORK_CHANGED";

/** A page as the watch sees one: it reports failed requests by their error text. */
class FakePage {
  private listeners: ((r: { failure(): { errorText: string } | null }) => void)[] = [];
  on(_event: "requestfailed", f: (r: { failure(): { errorText: string } | null }) => void): this {
    this.listeners.push(f);
    return this;
  }
  fail(errorText: string | null): void {
    for (const f of this.listeners) f({ failure: () => (errorText === null ? null : { errorText }) });
  }
}

/** Work that fails `cuts[n]` requests with `text` on its nth try, and returns the try's number. */
function cutting(cuts: number[], text = CUT) {
  const tries: FakePage[] = [];
  const work = async (watch: CutWatch): Promise<number> => {
    const page = new FakePage();
    watch.page(page);
    const n = tries.push(page);
    for (let i = 0; i < (cuts[n - 1] ?? 0); i++) page.fail(text);
    return n;
  };
  return { work, tries };
}

const NOW = [0, 0, 0];
const saved = { error: process.env.NETWORK_CUT_TEST_ERROR, waits: process.env.NETWORK_CUT_TEST_WAITS_MS };
beforeEach(() => {
  delete process.env.NETWORK_CUT_TEST_ERROR;
  delete process.env.NETWORK_CUT_TEST_WAITS_MS;
});
afterEach(() => {
  for (const [name, value] of [
    ["NETWORK_CUT_TEST_ERROR", saved.error],
    ["NETWORK_CUT_TEST_WAITS_MS", saved.waits],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("nothing cut: one run, no wait, no retake", async () => {
  const { work, tries } = cutting([0]);
  const retakes: number[] = [];
  // No clock is moved: a wait would leave this pending.
  const r = await retakeWhenCut(work, { onRetake: (cut) => void retakes.push(cut) });
  assert.deepEqual(r, { whole: true, value: 1, tries: 1 });
  assert.equal(tries.length, 1);
  assert.deepEqual(retakes, []);
});

test("cut once, then whole: two runs, and the second value", async () => {
  const { work } = cutting([3]);
  const retakes: [number, number][] = [];
  const r = await retakeWhenCut(work, { waits: NOW, onRetake: (cut, wait) => void retakes.push([cut, wait]) });
  assert.deepEqual(r, { whole: true, value: 2, tries: 2 });
  assert.deepEqual(retakes, [[3, 0]], "the retake is told how many requests were cut, and its wait");
});

test("cut twice, then whole: the third value", async () => {
  const r = await retakeWhenCut(cutting([1, 1]).work, { waits: NOW });
  assert.deepEqual(r, { whole: true, value: 3, tries: 3 });
});

test("cut on all four: the last value, not whole, with the last run's own count", async () => {
  const { work, tries } = cutting([5, 1, 1, 2]);
  const r = await retakeWhenCut(work, { waits: NOW });
  assert.deepEqual(r, { whole: false, value: 4, cut: 2, tries: 4 });
  assert.equal(tries.length, 4);
});

test("no waits given and none left: one cut run is the last", async () => {
  assert.deepEqual(await retakeWhenCut(cutting([1]).work, { waits: [] }), { whole: false, value: 1, cut: 1, tries: 1 });
});

test("the waits are 2, 15 and 45 seconds, in that order", async (t) => {
  assert.deepEqual([...RETAKE_WAITS_MS], [2_000, 15_000, 45_000]);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { work, tries } = cutting([1, 1, 1, 1]);
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const done = retakeWhenCut(work, {});
  await settle();
  for (const [i, wait] of [2_000, 15_000, 45_000].entries()) {
    assert.equal(tries.length, i + 1);
    t.mock.timers.tick(wait - 1);
    await settle();
    assert.equal(tries.length, i + 1, `try ${i + 2} waits the whole ${wait}ms`);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(tries.length, i + 2);
  }
  assert.equal((await done).whole, false);
});

for (const text of ["net::ERR_CONNECTION_REFUSED", "net::ERR_ABORTED", "net::ERR_TIMED_OUT", null]) {
  test(`${text ?? "a failure with no text"} is not a cut`, async () => {
    const { work } = cutting([0]);
    const r = await retakeWhenCut(
      async (watch) => {
        const page = new FakePage();
        watch.page(page);
        page.fail(text);
        watch.error(new Error(`page.goto: ${text}`));
        return work(watch);
      },
      { waits: NOW },
    );
    assert.deepEqual(r, { whole: true, value: 1, tries: 1 });
  });
}

test("a caught network-change error with no event is one cut, and with its event is still one", async () => {
  const run = (events: number) =>
    retakeWhenCut(
      async (watch) => {
        const page = new FakePage();
        watch.page(page);
        for (let i = 0; i < events; i++) page.fail(CUT);
        watch.error(new Error(`page.goto: ${CUT} at http://x/`));
        return "shot";
      },
      { waits: [] },
    );
  assert.deepEqual(await run(0), { whole: false, value: "shot", cut: 1, tries: 1 });
  assert.deepEqual(await run(1), { whole: false, value: "shot", cut: 1, tries: 1 });
  assert.deepEqual(await run(4), { whole: false, value: "shot", cut: 4, tries: 1 });
});

for (const text of [
  `HTTP 404 from http://localhost/errors/${CUT}`,
  `page.goto: net::ERR_CONNECTION_REFUSED at http://localhost/errors/${CUT}`,
]) {
  test(`an address that names the error is not a cut: ${text}`, async () => {
    let runs = 0;
    const work = retakeWhenCut(
      async () => {
        runs++;
        throw new Error(text);
      },
      { waits: NOW },
    );
    await assert.rejects(work, { message: text });
    assert.equal(runs, 1);
  });
}

test("a thrown network-change error is a cut by itself, tried again", async () => {
  let n = 0;
  const r = await retakeWhenCut(
    async () => {
      if (++n === 1) throw new Error(`page.goto: ${CUT} at http://x/`);
      return "whole";
    },
    { waits: NOW },
  );
  assert.deepEqual(r, { whole: true, value: "whole", tries: 2 });
});

test("work that throws while cut is tried again, and the last error comes back", async () => {
  let n = 0;
  const boom = () => new Error(`the page is missing a part, try ${n}`);
  const r = await retakeWhenCut(
    async (watch) => {
      const page = new FakePage();
      watch.page(page);
      page.fail(CUT);
      n++;
      throw boom();
    },
    { waits: NOW },
  );
  assert.equal(n, 4);
  assert.equal(r.whole, false);
  assert.ok(!r.whole && r.value === undefined && r.cut === 1 && r.tries === 4);
  assert.equal((r.error as Error).message, "the page is missing a part, try 4");
});

test("work that throws while whole throws at once", async () => {
  let n = 0;
  await assert.rejects(
    retakeWhenCut(
      async () => {
        n++;
        throw new Error("HTTP 500");
      },
      { waits: NOW },
    ),
    /HTTP 500/,
  );
  assert.equal(n, 1);
});

test("a late event from a discarded try does not count against the next", async () => {
  const { work, tries } = cutting([1]);
  const r = await retakeWhenCut(
    async (watch) => {
      const n = await work(watch);
      if (n === 2) tries[0]?.fail(CUT);
      return n;
    },
    { waits: NOW },
  );
  assert.deepEqual(r, { whole: true, value: 2, tries: 2 });
});

test("the two sentences name the network change, the files, the tries and the wait", () => {
  assert.equal(retakingAfterCut(1, 2_000), "this machine's network changed and cut 1 file; trying again in 2s");
  assert.equal(
    cutOnEveryTry({ cut: 3, tries: 4 }),
    "this machine's network changed during all 4 tries and cut 3 files on the last",
  );
});

test("the next try starts only after onRetake has finished", async () => {
  const order: string[] = [];
  const { work } = cutting([1]);
  await retakeWhenCut(
    async (watch) => {
      order.push("try");
      return work(watch);
    },
    {
      waits: NOW,
      onRetake: async () => {
        await Promise.resolve();
        order.push("cleaned");
      },
    },
  );
  assert.deepEqual(order, ["try", "cleaned", "try"]);
});

test("two runs side by side keep their own counts", async () => {
  const [a, b] = await Promise.all([
    retakeWhenCut(cutting([1]).work, { waits: NOW }),
    retakeWhenCut(cutting([0]).work, { waits: NOW }),
  ]);
  assert.equal(a.tries, 2);
  assert.equal(b.tries, 1);
});

test("the test variables name one more error, and replace the waits without adding a try", async () => {
  process.env.NETWORK_CUT_TEST_ERROR = "net::ERR_CONTENT_LENGTH_MISMATCH";
  process.env.NETWORK_CUT_TEST_WAITS_MS = "0,0,0";
  const waits: number[] = [];
  const r = await retakeWhenCut(cutting([1, 1, 1, 1], "net::ERR_CONTENT_LENGTH_MISMATCH").work, {
    waits: [2_000, 15_000],
    onRetake: (_cut, wait) => void waits.push(wait),
  });
  assert.deepEqual(r, { whole: false, value: 3, cut: 1, tries: 3 });
  assert.deepEqual(waits, [0, 0]);
});

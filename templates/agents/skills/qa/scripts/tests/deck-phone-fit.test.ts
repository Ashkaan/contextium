// deck-phone-fit.test.ts — deck-phone-fit.ts run as a program on fixture
// decks (`fixtures/deck-phone-fit/decks.html`, one <template> each): a clean
// deck passes `fit`, each planted fault fails and is named, and `compare`
// finds 0 differing pixels between two captures of one deck and names a
// one-pixel change and a missing image.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/tests/deck-phone-fit.test.ts

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import { qaPlaywrightNodeModules, qaShotSlug } from "../lib.ts";
import { CHILD_LIMIT_MS } from "../../../../packages/test-limits/test-limits.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUBJECT = join(HERE, "..", "deck-phone-fit.ts");
const FIXTURES = join(HERE, "fixtures", "deck-phone-fit");
// This suite's browsers keep their shared-memory files in TMPDIR, and Chromium can leave one at exit;
// the suite, the programs it starts and their browsers all write in a folder it removes.
const TMP = mkdtempSync(join(tmpdir(), "deck-fit-"));
process.env.TMPDIR = TMP;
after(() => rmSync(TMP, { recursive: true, force: true }));

process.env.QA_NO_INSTALL = "1";
const PW = qaPlaywrightNodeModules();
/** Every case here walks a deck in a browser, or asks for one, so every case skips without one. */
const skip = PW === undefined ? "no Playwright with an installed chromium" : false;
const test = (name: string, fn: () => void | Promise<void>) => nodeTest(name, { skip }, fn);

function run(...args: string[]) {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SUBJECT, ...args], {
    encoding: "utf8",
    timeout: CHILD_LIMIT_MS,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

// Every fixture deck is a <template> in decks.html, chosen by the hash.
const deck = (name: string) => `file://${join(FIXTURES, "decks.html")}#${name}`;

/** `fit` on a fixture deck of three slides at one 320×300 shape. */
function fit(name: string, ...extra: string[]) {
  assert.ok(PW, "no Playwright with an installed chromium (.agents/skills/qa/scripts/lib.ts qaPlaywrightNodeModules)");
  return run("fit", PW, deck(name), "--slides", "3", "--number", ".slide .num", "--settle", "100", ...extra, "320x300");
}

test("a clean deck passes fit", () => {
  const r = fit("clean", "--exempt-moving", ".marquee");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("a deck with more slides than expected fails, rather than skipping the last", () => {
  const r = run(
    "fit",
    PW ?? "",
    deck("clean"),
    "--slides",
    "2",
    "--number",
    ".slide .num",
    "--settle",
    "100",
    "--exempt-moving",
    ".marquee",
    "320x300",
  );
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 1: the deck has 3 slides, not the 2 --slides names/);
});

for (const [name, how] of [
  ["wrapped", "display:none"],
  ["wrapped-faded", "opacity:0"],
] as const) {
  test(`a deck that hides its other slides by a ${how} parent shows one slide at a time`, () => {
    const r = fit(name);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
  });
}

for (const command of ["words", "capture"]) {
  test(`${command}: a slide half faded by the element around it is not shown`, () => {
    const out = command === "capture" ? [join(TMP, "wrapped-half")] : [];
    const r = run(command, PW ?? "", deck("wrapped-half"), "--slides", "3", "--settle", "100", ...out, "320x300");
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /320x300 slide 1: no slide is shown/);
  });
}

test("a web font that failed to load fails the walk", () => {
  const r = fit("bad-font");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 1: a web font failed to load \(Missing/);
});

test("a label running out of the box drawn around it fails", () => {
  const r = fit("chip-spill");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Unbreakable" runs out of the box drawn around it <div>/);
});

test("a highlighted label spilling out of the card around it fails", () => {
  const r = fit("highlight-spill");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Unbreakablelabel" runs out of the box drawn around it <div>/);
});

test("a rail drawn only at its left is judged only at its left: a tight line's font box above it passes", () => {
  const r = fit("rail-tight");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("a line hanging past the one side a rail draws fails", () => {
  const r = fit("rail-spill");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Hangs past the rail" runs out of the box drawn around it <div>/);
});

test("faded digits on a solid, unfaded footer still count as an opaque band", () => {
  // the walk ran and measured slide 2 (its last line is out of reach under
  // the fixed footer); the footer's solid band means nothing "sits under" it
  const r = fit("faded-digits");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "The last line of the second slide\." can't be brought wholly into view/);
  assert.match(r.out, /3 slides, 1 shapes, 1 failures/);
  assert.doesNotMatch(r.out, /sits under the slide number/);
});

test("a label wider than the card around its scroller fails", () => {
  const r = fit("scroller-in-card");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Wider than its card" runs out of the box drawn around it <div>/);
});

test("a faded solid counter gives way to the unfaded footer behind it", () => {
  const r = fit("faded-over-footer");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "The last line of the second slide\." can't be brought wholly into view/);
  assert.match(r.out, /3 slides, 1 shapes, 1 failures/);
  assert.doesNotMatch(r.out, /sits under the slide number/);
});

test("a solid counter faded to half opacity does not hide the text under it", () => {
  const r = fit("faded-number");
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /320x300 slide 2: text "The last line of the second slide\." sits under the slide number at the bottom scroll/,
  );
});

test("a counter on a solid oklch() background counts as opaque", () => {
  // its last line is still out of reach under the fixed counter; what this
  // pins is that the solid oklch() background is read as solid
  const r = fit("oklch-number");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 1 failures/);
  assert.match(r.out, /320x300 slide 2: text "The last line of the second slide\." can't be brought wholly into view/);
  assert.doesNotMatch(r.out, /sits under the slide number/);
});

test("capture of a slide that never holds still fails rather than keeping a moving frame", () => {
  const r = run(
    "capture",
    PW ?? "",
    deck("flicker"),
    "--slides",
    "3",
    "--settle",
    "100",
    join(TMP, "flicker"),
    "320x300",
  );
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 1: did not hold still across 6 screenshots/);
});

test("a 13 px paragraph fails, naming it and its size", () => {
  const r = fit("small-text");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "A thirteen pixel paragraph\." is 13\.0px, under 14px/);
});

test("a 16 px paragraph passes the default 14 px floor", () => {
  const r = fit("sixteen");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("--floor 18 fails a 16 px paragraph, naming its size and the floor in force", () => {
  const r = fit("sixteen", "--floor", "18");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "A sixteen pixel paragraph\." is 16\.0px, under 18px/);
  assert.match(r.out, /3 slides, 1 shapes, 1 failures/);
});

for (const bad of ["abc", "0", "-3", ""]) {
  test(`--floor ${JSON.stringify(bad)} is a usage error`, () => {
    // the = form, so parseArgs hands "-3" over as the value rather than refusing it as an option
    const r = fit("sixteen", `--floor=${bad}`);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /--floor <px> takes a positive number/);
  });
}

test("a line inside the slide's padding passes without --content-edge", () => {
  const r = fit("content-edge");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("--content-edge fails a line past the slide's content edge, still inside its outer edge", () => {
  const r = fit("content-edge", "--content-edge");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Pushed into the padding" runs past the slide's right content edge/);
  assert.match(r.out, /3 slides, 1 shapes, 1 failures/);
});

test("--content-edge still checks a moving frame's quotes against the content edge", () => {
  const r = fit("content-edge-moving", "--exempt-moving", ".marquee", "--content-edge");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 3: text "A quote in the margin\." runs past the slide's right content edge/);
});

test("--content-edge measures a scaled slide's padding at its drawn size", () => {
  const r = fit("content-edge-scaled", "--content-edge");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("--content-edge passes a deck whose text keeps inside the content box", () => {
  const r = fit("clean", "--exempt-moving", ".marquee", "--content-edge");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("text an SVG scales down is measured at its rendered size, foreignObject HTML included", () => {
  const r = fit("scaled-svg");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "SVG text at 12 px" is 12\.0px, under 14px/);
  assert.match(r.out, /320x300 slide 2: text "Embedded HTML at 12 px" is 12\.0px, under 14px/);
});

test("a line cut by an inner overflow:hidden box fails", () => {
  const r = fit("clipped");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "A line the box cuts off\." is cut by an overflow:hidden <div>/);
  assert.doesNotMatch(r.out, /A line that fits/);
});

test("a counter printed over a paragraph at the bottom scroll fails", () => {
  const r = fit("covered");
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /320x300 slide 2: text "The last line of the second slide\." sits under the slide number at the bottom scroll/,
  );
});

test("a counter off screen fails", () => {
  const r = fit("offscreen");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: the slide number is off screen at the top scroll/);
});

test("a slide with no counter fails", () => {
  const r = fit("missing-number");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: no slide number element \(\.slide \.num\)/);
});

test("a deck of zero slides fails", () => {
  const r = fit("zero");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 1: no slide is shown/);
});

test("a forward key that does nothing fails as a stall", () => {
  const r = fit("stall");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: the forward key did not change the slide/);
});

test("a deck with fewer slides than expected fails", () => {
  assert.ok(PW);
  const r = run(
    "fit",
    PW,
    deck("clean"),
    "--slides",
    "4",
    "--number",
    ".slide .num",
    "--exempt-moving",
    ".marquee",
    "--settle",
    "100",
    "320x300",
  );
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 1: the deck has 3 slides, not the 4 --slides names/);
});

test("a slide number that is present but hidden fails", () => {
  const r = fit("hidden-number");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: the slide number is not visible/);
});

test("a slide number is read from the digits that show, not from hidden ones beside them", () => {
  const wrong = fit("part-hidden-number");
  assert.equal(wrong.code, 1, wrong.out);
  assert.match(wrong.out, /320x300 slide 2: the slide number reads "9", not 2/);
  const right = fit("part-hidden-right-number");
  assert.equal(right.code, 0, right.out);
  // A display:contents wrapper has no box of its own, and its text is drawn.
  const wrapped = fit("contents-number");
  assert.equal(wrapped.code, 0, wrapped.out);
});

test("a slide number squeezed shut by its own overflow:hidden box fails", () => {
  const r = fit("clipped-number");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: the slide number is cut off or has no visible text/);
});

test("a counter kept outside the slides passes when its digits show and fails when they are transparent", () => {
  assert.ok(PW);
  const args = (name: string) => [
    "fit",
    PW,
    deck(name),
    "--slides",
    "3",
    "--number",
    ".counter",
    "--settle",
    "100",
    "320x300",
  ];
  const shown = run(...args("external-number"));
  assert.equal(shown.code, 0, shown.out);
  const hidden = run(...args("external-hidden-number"));
  assert.equal(hidden.code, 1, hidden.out);
  assert.match(hidden.out, /320x300 slide 1: the slide number is cut off or has no visible text/);
});

/** `fit` on a deck drawn at half size whose counter sits outside its slides. */
const fitScaled = (name: string) =>
  run("fit", PW ?? "", deck(name), "--slides", "3", "--number", ".counter", "--settle", "100", "320x300");
test("a scaled slide's scroll view is the frame as drawn: a line only its covered foot can hold fails", () => {
  const r = fitScaled("scaled-scroll-covered");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Under the counter\." can't be brought wholly into view/);
  assert.match(r.out, /320x300 slide 3: text "Tall" is taller than its scrolling frame <div>/);
  assert.match(r.out, /3 slides, 1 shapes, 2 failures/);
});
test("a scaled slide scrolls by its own pixels: lines far down it, and down a frame inside it, are reached", () => {
  const r = fitScaled("scaled-scroll");
  assert.equal(r.code, 0, r.out);
});

test("a paragraph cut by its own overflow:hidden box fails", () => {
  const r = fit("self-clipped");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "A paragraph its own box cuts\." is cut by an overflow:hidden <p>/);
});

test("text a CSS transform shrinks is measured at its drawn height", () => {
  const r = fit("transformed");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Text a transform halves\." is 8\.0px, under 14px/);
  assert.match(r.out, /320x300 slide 2: text "Text squashed upright\." is 8\.0px, under 14px/);
  assert.match(r.out, /320x300 slide 2: text "Narrowed, then turned\." is 8\.0px, under 14px/);
  assert.match(r.out, /320x300 slide 2: text "Text the scale property halves\." is 8\.0px, under 14px/);
  assert.match(r.out, /320x300 slide 2: text "A transform that cannot apply\." is 10\.0px, under 14px/);
  assert.doesNotMatch(r.out, /Text only narrowed/, "a sideways squeeze leaves the text 16px tall");
});

test("a forward key that returns to an earlier slide fails", () => {
  const r = fit("bounce");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 3: the forward key went back to slide 1/);
});

test("a slide shown scrolled half-way fails", () => {
  const r = fit("half-scroll");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: shown scrolled to \d+px, not its top/);
});

test("a moving frame is exempt only while it moves", () => {
  const unexempt = fit("clean");
  assert.equal(unexempt.code, 1, unexempt.out);
  assert.match(
    unexempt.out,
    /320x300 slide 3: text "A moving quote \w+\." is cut by an overflow:hidden <div\.marquee>/,
  );
  const still = fit("clean", "--exempt-moving", ".marquee", "--reduced-motion");
  assert.equal(still.code, 1, still.out);
  assert.match(still.out, /320x300 slide 3: text "A moving quote \w+\." is cut by an overflow:hidden <div\.marquee>/);
});

test("a still frame that scrolls makes every quote reachable", () => {
  const r = fit("still-scrolls", "--reduced-motion");
  assert.equal(r.code, 0, r.out);
});

test("compare: two captures of one deck are identical; a one-pixel change and a missing image fail", () => {
  assert.ok(PW);
  const a = join(TMP, "a");
  const b = join(TMP, "b");
  for (const [dir, settle] of [
    [a, "100"],
    [b, "300"],
  ]) {
    const c = run("capture", PW, deck("clean"), "--slides", "3", dir, "--settle", settle, "320x300", "700x400");
    assert.equal(c.code, 0, c.out);
    assert.match(c.out, /3 slides, 2 shapes, 6 images/);
  }
  const same = run("compare", a, b, join(TMP, "d0"));
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /6 pairs, 0 differing/);

  const draw = spawnSync("magick", [
    join(b, "320x300-002.png"),
    "-fill",
    "red",
    "-draw",
    "point 5,5",
    join(b, "320x300-002.png"),
  ]);
  assert.equal(draw.status, 0);
  rmSync(join(b, "700x400-003.png"));
  const differ = run("compare", a, b, join(TMP, "d1"));
  assert.equal(differ.code, 1, differ.out);
  assert.match(differ.out, /320x300-002\.png: 1 pixels differ, box 1x1\+5\+5/);
  assert.match(differ.out, /700x400-003\.png: in .* only/);
});

test("compare: images of different sizes fail even when both are blank", () => {
  const a = join(TMP, "size-a");
  const b = join(TMP, "size-b");
  for (const [dir, geo] of [
    [a, "1x1"],
    [b, "2x2"],
  ]) {
    spawnSync("mkdir", ["-p", dir]);
    assert.equal(spawnSync("magick", ["-size", geo, "xc:white", join(dir, "x.png")]).status, 0);
  }
  const r = run("compare", a, b, join(TMP, "d3"));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /x\.png: sizes differ \(1x1 against 2x2\)/);
});

test("compare refuses a diff folder that is one of its inputs, by name or by link, and leaves both as they were", () => {
  const a = join(TMP, "same-a");
  const b = join(TMP, "same-b");
  for (const dir of [a, b]) {
    mkdirSync(dir);
    assert.equal(spawnSync("magick", ["-size", "2x2", "xc:white", join(dir, "001.png")]).status, 0);
  }
  assert.equal(spawnSync("magick", ["-size", "2x2", "xc:red", join(b, "002.png")]).status, 0);
  assert.equal(spawnSync("magick", ["-size", "2x2", "xc:white", join(a, "002.png")]).status, 0);
  symlinkSync(a, join(TMP, "same-a-link"));
  symlinkSync(b, join(TMP, "same-b-link"));
  const held = () => [a, b].flatMap((d) => readdirSync(d).map((f) => readFileSync(join(d, f)).toString("base64")));
  const before = held();
  for (const diff of [a, b, `${a}/`, join(TMP, "same-a-link"), join(TMP, "same-b-link")]) {
    const r = run("compare", a, b, diff);
    assert.deepEqual(held(), before, `${diff}: an input changed`);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /the diff folder .* is one of the two folders compared/);
  }
});

test("compare never writes through a link already at an output's name", () => {
  const [a, b, d] = ["out-old", "out-new", "out-diff"].map((n) => join(TMP, n)) as [string, string, string];
  for (const dir of [a, b, d]) mkdirSync(dir);
  assert.equal(spawnSync("magick", ["-size", "2x2", "xc:white", join(a, "001.png")]).status, 0);
  assert.equal(spawnSync("magick", ["-size", "2x2", "xc:red", join(b, "001.png")]).status, 0);
  symlinkSync(join(a, "001.png"), join(d, "001.png"));
  const before = readFileSync(join(a, "001.png"));
  const r = run("compare", a, b, d);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /001\.png: 4 pixels differ/);
  assert.deepEqual(readFileSync(join(a, "001.png")), before, "the original is as it was");
  assert.notDeepEqual(readFileSync(join(d, "001.png")), before, "the difference is in the diff folder");
  assert.deepEqual(readdirSync(d), ["001.png"], "nothing else is left there");
});

test("compare reads `link/..` the way the system does, for every read, write and removal", () => {
  // From shots/, link/../old is other/old, not shots/old.
  const shots = join(TMP, "alias-shots");
  const other = join(TMP, "alias-other");
  for (const dir of [join(shots, "old"), join(shots, "new"), join(other, "old"), join(other, "child")])
    mkdirSync(dir, { recursive: true });
  for (const dir of [join(shots, "old"), join(shots, "new")])
    assert.equal(spawnSync("magick", ["-size", "2x2", "xc:white", join(dir, "001.png")]).status, 0);
  symlinkSync(join(other, "child"), join(shots, "link"));
  const r = spawnSync(process.execPath, ["--experimental-strip-types", SUBJECT, "compare", "old", "new", "link/../old"], {
    cwd: shots,
    encoding: "utf8",
  });
  assert.deepEqual(readdirSync(join(shots, "old")), ["001.png"], "the original is still there");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  // …and the same spelling of an input's own folder is refused.
  const same = spawnSync(
    process.execPath,
    ["--experimental-strip-types", SUBJECT, "compare", "link/../old", "new", join(other, "old")],
    {
      cwd: shots,
      encoding: "utf8",
    },
  );
  assert.equal(same.status, 2, same.stdout + same.stderr);
});

test("compare of two empty folders fails", () => {
  const r = run("compare", join(TMP, "none-a"), join(TMP, "none-b"), join(TMP, "d2"));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /no images to compare/);
});

test("capture of a stalling deck fails and says how many images it wrote", () => {
  assert.ok(PW);
  const r = run("capture", PW, deck("stall"), "--slides", "3", join(TMP, "stall"), "--settle", "100", "320x300");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /wrote 1 images, expected 3/);
});

test("usage errors exit 2 and say what is wrong", () => {
  const cases: [string[], RegExp][] = [
    [["fit"], /--slides <N> is required/],
    [["nope"], /unknown subcommand: nope/],
    [["compare", "a"], /compare takes <old dir> <new dir> <diff dir>/],
    [["fit", "/x", "file:///x", "--slides", "3", "320x300"], /fit needs --number <selector>/],
    [["fit", "/x", "file:///x", "--slides", "3", "--number", "n", "320by300"], /not a WxH shape: 320by300/],
  ];
  for (const [args, why] of cases) {
    const r = run(...args);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, why);
  }
});

// ---- --contrast, --number none, words ----

test("--contrast fails white at 86% on the green panel at 16 px, naming 4.25:1 (4.257, cut to two places)", () => {
  const r = fit("contrast-panel", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "A pale line on the green panel\." is 4\.25:1, under 4\.5:1/);
  assert.match(r.out, /3 slides, 1 shapes, 1 failures/);
});

test("--contrast passes the same pale line drawn at 24 px, where 3:1 applies", () => {
  const r = fit("contrast-panel-large", "--contrast");
  assert.equal(r.code, 0, r.out);
});

test("without --contrast the pale line passes: the default is unchanged", () => {
  const r = fit("contrast-panel");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("--contrast fails brick red at 16 px and passes it bold at 19 px", () => {
  const r = fit("contrast-red", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Brick red at sixteen\." is 3\.0\d:1, under 4\.5:1/);
  assert.doesNotMatch(r.out, /slide 3:/);
});

test("--contrast composites an 80%-opacity label; its solid colour passes", () => {
  const r = fit("contrast-faded", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "A faded grey label\." is 3\.\d\d:1, under 4\.5:1/);
  assert.doesNotMatch(r.out, /A solid grey label/);
});

test("--contrast measures text on a gradient ground at its worst stop", () => {
  const r = fit("contrast-gradient-ground", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "White on a grey ramp\." is 3\.54:1, under 4\.5:1/);
});

test("--contrast measures a gradient-filled headline by its stops against the ground beneath", () => {
  const r = fit("contrast-gradient-text", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.doesNotMatch(r.out, /A light gradient headline/);
  assert.match(r.out, /320x300 slide 3: text "A gradient ending in grey\." is 1\.\d\d:1, under 4\.5:1/);
});

test("--contrast reports text filled with five stacked gradients as unmeasured, before building their combinations", () => {
  const r = fit("contrast-gradient-text-five", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /slide 2: text "Five gradients deep\." contrast unmeasured \(too many gradient grounds\)/);
  assert.match(r.out, /3 slides, 1 shapes, 1 failures/);
});

test("--contrast reports text on a background image as unmeasured", () => {
  const r = fit("contrast-image", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Words on a picture\." contrast unmeasured \(a background image/);
});

test("--contrast composites stacked background layers in order: two 30% white veils over black fail white text", () => {
  const r = fit("contrast-layers", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "White on two veils\." is 3\.8\d:1, under 4\.5:1/);
});

test("--contrast samples a gradient between its stops: grey across a black-to-white ramp fails", () => {
  const r = fit("contrast-ramp", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Grey across a ramp\." is 1\.\d\d:1, under 4\.5:1/);
});

test("--contrast measures a ::before label in its own colour", () => {
  const r = fit("contrast-pseudo", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text ::before "Faint label" is 1\.\d\d:1, under 4\.5:1/);
  assert.match(r.out, /3 slides, 1 shapes, 1 failures/);
});

test("--contrast keeps a hard gradient edge hard: grey on a black|white split passes at 4.54:1", () => {
  const r = fit("contrast-hard-edge", "--contrast");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("--contrast measures a ::before label drawn visible inside a hidden host", () => {
  const r = fit("contrast-pseudo-hidden-host", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text ::before "Shown from a hidden host" is 1\.\d\d:1, under 4\.5:1/);
  assert.doesNotMatch(r.out, /Hidden host text/);
});

test("words reads a label drawn visible inside a hidden host, and not the host's own text", () => {
  assert.ok(PW);
  const r = run("words", PW, deck("contrast-pseudo-hidden-host"), "--slides", "3", "--settle", "100", "320x300");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^320x300 slide 2: Second slide\. Shown from a hidden host 2$/m);
});

test("--contrast reads a zero-length repeating gradient as its average colour: grey on it fails", () => {
  const r = fit("contrast-repeating-zero", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Grey on a repeating split\." is 1\.\d\d:1, under 4\.5:1/);
});

test("--contrast places a stop given no position before judging edges: grey across #000 50%, #000, #fff 50% passes", () => {
  const r = fit("contrast-unplaced-stop", "--contrast");
  assert.equal(r.code, 0, r.out);
});

test("--contrast keeps a hard edge given in lengths: grey across #000 100px, #fff 100px passes", () => {
  const r = fit("contrast-length-edge", "--contrast");
  assert.equal(r.code, 0, r.out);
});

test("--contrast samples inside every ramp, however narrow: grey across #000 49.1%, #fff 49.9% fails", () => {
  const r = fit("contrast-narrow-ramp", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Grey across a narrow ramp\." is 1\.\d\d:1, under 4\.5:1/);
});

test("--contrast averages a zero-length repeating gradient with its stops spaced evenly: three stops read 75% grey", () => {
  const r = fit("contrast-repeating-three", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "Grey on three stops at zero\." is 2\.4\d:1, under 4\.5:1/);
});

test("--contrast reports a stop placed by calc() as unmeasured, not as 21:1", () => {
  const r = fit("contrast-calc-stop", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /slide 2: text "White on a calculated stop\." contrast unmeasured \(a gradient stop at .*calc\(/);
});

test("--contrast reads a first stop placed by calc() as a stop, and reports it unmeasured", () => {
  const r = fit("contrast-calc-first-stop", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /slide 2: text "White on a calculated first stop\." contrast unmeasured \(a gradient stop at .*calc\(/,
  );
});

test("--contrast reports a generated label with its own transform as unmeasured", () => {
  const r = fit("contrast-scaled-label", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /slide 2: text ::before "Faint label" contrast unmeasured \(a generated label with its own transform\)/,
  );
});

test("--contrast reports a gradient mixed in another colour space as unmeasured", () => {
  const r = fit("contrast-hsl-gradient", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /slide 2: text "Cyan on a hue sweep\." contrast unmeasured \(a gradient mixed in another colour space/,
  );
});

test("--contrast places gradient stops in the element's own pixels under a transform: white across a scaled ramp fails", () => {
  const r = fit("contrast-scaled-ramp", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: text "White, scaled\." is 1\.\d\d:1, under 4\.5:1/);
});

test("--contrast reports a radial gradient off its default centre as unmeasured", () => {
  const r = fit("contrast-radial-offcentre", "--contrast");
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /slide 2: text "White off centre\." contrast unmeasured \(a radial gradient shaped or placed off its default/,
  );
});

test("--contrast measures a centred radial gradient whose first stop carries a position, rather than calling it off-default", () => {
  const passes = fit("contrast-radial-centred", "--contrast");
  assert.equal(passes.code, 0, passes.out);
  const ramp = fit("contrast-radial-centred-ramp", "--contrast");
  assert.equal(ramp.code, 1, ramp.out);
  assert.match(ramp.out, /320x300 slide 2: text "White on a centred ramp\." is 1\.\d\d:1, under 4\.5:1/);
});

test("words sets off a generated label laid out as a block, and runs a display:contents wrapper inline", () => {
  assert.ok(PW);
  const r = run("words", PW, deck("words-layout"), "--slides", "3", "--settle", "100", "320x300");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^320x300 slide 2: Before Label After Then bold-joined 2$/m);
});

test("--number none passes a deck with no counter that the default fails", () => {
  const without = fit("no-counter");
  assert.equal(without.code, 1, without.out);
  assert.match(without.out, /320x300 slide 1: no slide number element/);
  assert.ok(PW);
  const r = run("fit", PW, deck("no-counter"), "--slides", "3", "--number", "none", "--settle", "100", "320x300");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("words prints each slide's visible words as they read, inline runs joined, ::before and ::after included, aria-hidden and undrawn text left out", () => {
  assert.ok(PW);
  const r = run("words", PW, deck("words"), "--slides", "3", "--settle", "100", "320x300");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^320x300 slide 1: The first slide says hello\. 1$/m);
  assert.match(r.out, /^320x300 slide 2: Before bold-joined, Label: Shown words → 2$/m);
  assert.match(
    r.out,
    /^320x300 slide 3: Third slide\. 3$/m,
    "a <br> separates; a ::before that is not drawn says nothing",
  );
  assert.doesNotMatch(r.out, /decorative copy|Never drawn|Hidden label/);
  assert.match(r.out, /^3 slides, 1 shapes$/m);
});

test("words fails a deck that stalls", () => {
  assert.ok(PW);
  const r = run("words", PW, deck("stall"), "--slides", "3", "--settle", "100", "320x300");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /320x300 slide 2: the forward key did not change the slide/);
});

// ---- /qa step-3.8: capture --prefix, decks, --number auto, sign-in ----

test("capture --prefix names each shot <prefix><WxH>-<NNN>.png, the slide number padded to three digits", () => {
  assert.ok(PW);
  const dir = join(TMP, "prefixed");
  const r = run(
    "capture",
    PW,
    deck("clean"),
    "--slides",
    "3",
    "--prefix",
    "deck-home-",
    dir,
    "--settle",
    "100",
    "320x300",
  );
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(readdirSync(dir).sort(), [
    "deck-home-320x300-001.png",
    "deck-home-320x300-002.png",
    "deck-home-320x300-003.png",
  ]);
});

/** A manifest.json of still rows (`screenshot.ts`'s shape) in its own folder. */
function manifest(name: string, rows: Record<string, unknown>[]): string {
  const dir = join(TMP, `manifest-${name}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "manifest.json");
  writeFileSync(file, JSON.stringify(rows.map((r) => ({ width: 1280, path: "x.png", status: 200, ...r }))));
  return file;
}

test("decks prints PW= and one DECK= line per route whose rows carry slides >= 2, the largest count", () => {
  const m = manifest("one", [
    { route: "/", slides: 3 },
    { route: "/", width: 390, slides: 2 },
    { route: "/about", slides: 0 },
  ]);
  const r = run("decks", m, "--base", "http://127.0.0.1:4321");
  assert.equal(r.code, 0, r.out);
  const lines = r.out.trim().split("\n");
  assert.match(lines[0], /^PW=/);
  assert.deepEqual(lines.slice(1), [`DECK=http://127.0.0.1:4321/ SLIDES=3 SLUG=${qaShotSlug("/")}`]);
  // Pinned: deck slide names must not change now that page shots share the function.
  assert.equal(lines[1]?.split(" SLUG=")[1], "index-8a5edab28263");
});

test("decks gives two routes that slug alike two different SLUG= values", () => {
  const m = manifest("two", [
    { route: "/", slides: 3 },
    { route: "/index", slides: 4 },
  ]);
  const r = run("decks", m, "--base", "http://127.0.0.1:4321/");
  assert.equal(r.code, 0, r.out);
  const decks = r.out.split("\n").filter((l) => l.startsWith("DECK="));
  assert.deepEqual(decks, [
    `DECK=http://127.0.0.1:4321/ SLIDES=3 SLUG=${qaShotSlug("/")}`,
    `DECK=http://127.0.0.1:4321/index SLIDES=4 SLUG=${qaShotSlug("/index")}`,
  ]);
  assert.notEqual(qaShotSlug("/"), qaShotSlug("/index"));
});

test("decks prints the address the capture loaded: the route under the base's path, without the base's query", () => {
  const m = manifest("based", [{ route: "/talk", slides: 3 }]);
  const r = run("decks", m, "--base", "https://site.test/qa/?preview=1");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.out.trim().split("\n").slice(1), [
    `DECK=https://site.test/qa/talk SLIDES=3 SLUG=${qaShotSlug("/talk")}`,
  ]);
});

test("decks prints only PW= for a site with no deck: a row without slides is 0, and one slide is not a deck", () => {
  const m = manifest("none", [{ route: "/" }, { route: "/one", slides: 1 }, { route: "/zero", slides: 0 }]);
  const r = run("decks", m, "--base", "http://127.0.0.1:4321");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^PW=.*\n$/);
});

test("decks on a missing or unreadable manifest exits 2 naming it", () => {
  const missing = join(TMP, "no-such", "manifest.json");
  const a = run("decks", missing, "--base", "http://127.0.0.1:4321");
  assert.equal(a.code, 2, a.out);
  assert.ok(a.out.includes(missing), a.out);
  const bad = join(TMP, "bad-manifest.json");
  writeFileSync(bad, "{not json");
  const b = run("decks", bad, "--base", "http://127.0.0.1:4321");
  assert.equal(b.code, 2, b.out);
  assert.ok(b.out.includes(bad), b.out);
  const c = run("decks", bad);
  assert.equal(c.code, 2, c.out);
  assert.match(c.out, /--base/);
});

test("fit --number auto measures #counter when the deck has one", () => {
  assert.ok(PW);
  const r = run("fit", PW, deck("counter"), "--slides", "3", "--number", "auto", "--settle", "100", "320x300");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /number: #counter/);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("fit --number auto picks .slide footer when there is no #counter", () => {
  assert.ok(PW);
  const r = run(
    "fit",
    PW,
    deck("clean"),
    "--slides",
    "3",
    "--number",
    "auto",
    "--exempt-moving",
    ".marquee",
    "--settle",
    "100",
    "320x300",
  );
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /number: \.slide footer/);
});

test("fit --number auto on a deck with neither counter exits 2 naming --number", () => {
  assert.ok(PW);
  const r = run("fit", PW, deck("no-counter"), "--slides", "3", "--number", "auto", "--settle", "100", "320x300");
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /fit needs --number <selector>: neither #counter nor \.slide footer is on /);
});

/** Run the program without blocking, so a server in this process can answer it. */
function runAsync(...args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const p = spawn(process.execPath, ["--experimental-strip-types", SUBJECT, ...args]);
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => done({ code, out }));
  });
}

test("capture signs the deck's own origin with --auth-jwt-file, and no other origin", async () => {
  assert.ok(PW);
  const seenElsewhere: (string | undefined)[] = [];
  const cdn = createServer((q, s) => {
    seenElsewhere.push(q.headers["cf-access-jwt-assertion"]);
    s.writeHead(200, { "content-type": "text/css" }).end("p { margin: 0 16px 12px; }");
  });
  await new Promise<void>((ok) => cdn.listen(0, "localhost", ok));
  const cdnPort = (cdn.address() as AddressInfo).port;
  const site = createServer((q, s) => {
    if (q.headers["cf-access-jwt-assertion"] !== "tok-1") {
      s.writeHead(403, { "content-type": "text/html" }).end("<!doctype html><p>Sign in</p>");
      return;
    }
    const path = (q.url ?? "/").split("?")[0];
    if (path === "/deck.css") {
      s.writeHead(200, { "content-type": "text/css" }).end(readFileSync(join(FIXTURES, "deck.css")));
      return;
    }
    const html = readFileSync(join(FIXTURES, "decks.html"), "utf8").replace(
      '<link rel="stylesheet" href="deck.css">',
      `<link rel="stylesheet" href="/deck.css"><link rel="stylesheet" href="http://localhost:${cdnPort}/cdn.css">`,
    );
    s.writeHead(200, { "content-type": "text/html" }).end(html);
  });
  await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/#clean`;
  const jwt = join(TMP, "jwt");
  writeFileSync(jwt, "tok-1\n");
  try {
    const signed = await runAsync(
      "capture",
      PW,
      url,
      "--slides",
      "3",
      "--auth-jwt-file",
      jwt,
      join(TMP, "signed"),
      "--settle",
      "100",
      "320x300",
    );
    assert.equal(signed.code, 0, signed.out);
    assert.equal(readdirSync(join(TMP, "signed")).length, 3);
    assert.ok(seenElsewhere.length > 0, "the deck loaded its other-origin stylesheet");
    assert.deepEqual([...new Set(seenElsewhere)], [undefined], "no header went to the other origin");

    const unsigned = await runAsync(
      "capture",
      PW,
      url,
      "--slides",
      "3",
      join(TMP, "unsigned"),
      "--settle",
      "100",
      "320x300",
    );
    assert.equal(unsigned.code, 1, unsigned.out);
    assert.match(unsigned.out, /the page has 0 \.slide elements, not the 3 --slides names/);

    // fit --number auto on the login page reports the slide count, not a
    // missing counter: the fix is to sign in, not to name a selector.
    const login = await runAsync("fit", PW, url, "--slides", "3", "--number", "auto", "--settle", "100", "320x300");
    assert.equal(login.code, 1, login.out);
    assert.match(login.out, /the page has 0 \.slide elements, not the 3 --slides names/);
    assert.doesNotMatch(login.out, /fit needs --number/);

    const empty = join(TMP, "empty-jwt");
    writeFileSync(empty, "");
    const bad = await runAsync(
      "capture",
      PW,
      url,
      "--slides",
      "3",
      "--auth-jwt-file",
      empty,
      join(TMP, "bad"),
      "320x300",
    );
    assert.equal(bad.code, 2, bad.out);
    assert.match(bad.out, /--auth-jwt-file .* is missing or empty/);
  } finally {
    site.close();
    cdn.close();
  }
});

test("fit measures a slide once its fade-in has finished, not mid-fade", () => {
  const r = fit("slow-fade", "--contrast");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("fit waits for a line its own timer fades in after the slide shows", () => {
  const r = fit("late-fade", "--contrast");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 slides, 1 shapes, 0 failures/);
});

test("a phone shape is walked with a touchscreen, a desktop shape with a mouse", () => {
  assert.ok(PW);
  const r = run(
    "words",
    PW,
    deck("coarse"),
    "--slides",
    "3",
    "--settle",
    "100",
    "320x300",
    "600x320",
    "1024x768",
    "1650x405",
  );
  assert.equal(r.code, 0, r.out);
  for (const shape of ["320x300", "600x320", "1024x768", "1650x405"])
    assert.match(r.out, new RegExp(`^${shape} slide 1: `, "m"), `${shape} was walked`);
  assert.match(r.out, /^320x300 slide 1: .*Tap to go on\./m, "upright phone");
  assert.match(r.out, /^600x320 slide 1: .*Tap to go on\./m, "sideways phone");
  assert.doesNotMatch(r.out, /^1024x768 slide 1: .*Tap to go on/m, "desktop window");
  assert.doesNotMatch(r.out, /^1650x405 slide 1: .*Tap to go on/m, "short, wide desktop window");
});

test("capture refuses a --prefix that names another folder", () => {
  for (const prefix of ["../baseline/deck-", "sub/deck-", "..\\deck-"]) {
    const r = run("capture", "/x", "file:///x", "--slides", "3", "--prefix", prefix, join(TMP, "pass"), "320x300");
    assert.equal(r.code, 2, `${prefix}: ${r.out}`);
    assert.match(r.out, /--prefix .* is a file-name prefix: no \/ or \\ and no \.\./);
  }
});

test("fit --number auto finds each shape's own counter, touch and mouse alike", () => {
  assert.ok(PW);
  const r = run(
    "fit",
    PW,
    deck("pointer-counter"),
    "--slides",
    "3",
    "--number",
    "auto",
    "--settle",
    "100",
    "320x300",
    "1024x768",
  );
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /number: #counter/);
  assert.match(r.out, /number: \.slide footer/);
  assert.match(r.out, /3 slides, 2 shapes, 0 failures/);
});

// ── this machine's network changes while a deck is walked ──
// The server cuts a file by sending part of it and closing the connection, or
// drops a page's own address unanswered; NETWORK_CUT_TEST_ERROR counts that as
// the network change. The deck asks for an image only when slide 2 shows.
const CUT_FILE = "net::ERR_CONTENT_LENGTH_MISMATCH";
const CUT_ADDRESS = "net::ERR_EMPTY_RESPONSE";
const LATE_DECK =
  `<!doctype html><style>body{margin:0;font:16px sans-serif;background:#fff;color:#000}.slide{display:none;padding:16px}.slide.on{display:block}</style>` +
  [1, 2, 3]
    .map((n) => `<section class="slide"><p>Words of slide ${n}</p><i></i><footer>${n} / 3</footer></section>`)
    .join("") +
  `<script>const all=[...document.querySelectorAll(".slide")];let at=0;const show=()=>{all.forEach((s,i)=>s.classList.toggle("on",i===at));` +
  // A slide that lost its picture says so and is too small to read, as a damaged page would fail the check.
  `if(at===1){const i=new Image(20,20);i.onerror=()=>{all[1].querySelector("i").innerHTML='<p style="font-size:9px">The picture is missing</p>';};i.src="/late.svg";all[1].append(i);}};` +
  `addEventListener("keydown",(e)=>{if(e.key==="ArrowRight"&&at<all.length-1){at++;show();}});show();</script>`;
const LATE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#080"/></svg>`;

async function runCut(
  cut: (path: string, load: number) => boolean,
  argv: (url: string) => string[],
  error = CUT_FILE,
): Promise<{ code: number | null; out: string; err: string; loads: number }> {
  let loads = 0;
  const site = createServer((q, s) => {
    s.setHeader("connection", "close");
    const path = q.url ?? "/";
    if (path === "/") loads++;
    const body = path === "/" ? LATE_DECK : path === "/late.svg" ? LATE_SVG : undefined;
    if (body === undefined) return void s.writeHead(404).end();
    const gone = cut(path, loads);
    if (gone && path === "/") return void s.socket?.destroy();
    s.writeHead(200, {
      "content-type": path === "/" ? "text/html" : "image/svg+xml",
      "content-length": Buffer.byteLength(body),
    });
    if (!gone) return void s.end(body);
    s.write(body.slice(0, 3));
    setTimeout(() => s.socket?.destroy(), 30);
  });
  await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
  try {
    return await new Promise((done) => {
      const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
      const p = spawn(process.execPath, ["--experimental-strip-types", SUBJECT, ...argv(url), "--slides", "3", "--settle", "100"], {
        env: { ...process.env, NETWORK_CUT_TEST_ERROR: error, NETWORK_CUT_TEST_WAITS_MS: "0,0,0" },
        timeout: CHILD_LIMIT_MS,
      });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => done({ code, out, err, loads }));
    });
  } finally {
    site.closeAllConnections();
    site.close();
  }
}
const lateOnce = (path: string, load: number) => path === "/late.svg" && load === 1;
const fitAuto = (url: string) => ["fit", PW ?? "", url, "--number", "auto", "320x300", "1024x768"];

test("a file cut once on a later slide: fit walks that shape again and reports no failure", async () => {
  const r = await runCut(lateOnce, fitAuto);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(
    r.out,
    "number: .slide footer at 320x300\nnumber: .slide footer at 1024x768\n3 slides, 2 shapes, 0 failures\n",
  );
  assert.equal(r.loads, 3, "the first shape twice, the second once");
  assert.match(r.err, /deck-phone-fit: 320x300 — this machine's network changed and cut 1 file; trying again in 0s/);
});

test("a file cut once on a later slide: words prints each slide once", async () => {
  const r = await runCut(lateOnce, (url) => ["words", PW ?? "", url, "320x300"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(
    r.out,
    `${[1, 2, 3].map((n) => `320x300 slide ${n}: Words of slide ${n} ${n} / 3\n`).join("")}3 slides, 1 shapes\n`,
  );
  assert.equal(r.loads, 2);
});

test("a file cut once on a later slide: capture writes and counts one image per slide", async () => {
  const dir = join(TMP, "cut-once");
  const r = await runCut(lateOnce, (url) => ["capture", PW ?? "", url, dir, "320x300"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.out, "3 slides, 1 shapes, 3 images\n");
  assert.deepEqual(readdirSync(dir).sort(), ["320x300-001.png", "320x300-002.png", "320x300-003.png"]);
  assert.equal(r.loads, 2);
});

test("a file cut on every load of one shape: one named failure, no image of it, and the next shape is walked", async () => {
  const dir = join(TMP, "cut-always");
  const r = await runCut(
    (path, load) => path === "/late.svg" && load <= 4,
    (url) => ["capture", PW ?? "", url, dir, "320x300", "1024x768"],
  );
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /^320x300: this machine's network changed during all 4 tries and cut 1 file on the last/m);
  assert.equal(r.out.match(/320x300/g)?.length, 1, r.out);
  assert.deepEqual(readdirSync(dir).sort(), ["1024x768-001.png", "1024x768-002.png", "1024x768-003.png"]);
  assert.equal(r.loads, 5);
});

for (const [what, error, path] of [
  ["a file", CUT_FILE, "/late.svg"],
  ["the page's own address", CUT_ADDRESS, "/"],
] as const) {
  test(`${what} cut on every load: fit gives one named failure per shape and walks the second`, async () => {
    const r = await runCut((p) => p === path, fitAuto, error);
    assert.equal(r.code, 1, r.out + r.err);
    const why =
      "this machine's network changed during all 4 tries and cut 1 file on the last, so the deck was not checked";
    assert.equal(r.out, `320x300: ${why}\n1024x768: ${why}\n3 slides, 2 shapes, 2 failures\n`);
    assert.equal(r.loads, 8);
  });
}

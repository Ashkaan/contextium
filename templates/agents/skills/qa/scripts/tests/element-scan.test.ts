#!/usr/bin/env -S node --experimental-strip-types
// element-scan.test.ts — pin element-scan.ts on fixture JSX/HTML: a
// multi-line opening tag comes back flattened on one line with its start line
// number; a `>` inside an arrow-function attribute or a string does not end the
// tag; a tag named in a comment line is skipped; several tags and several files
// scan in one call. `scanElements` is imported (system-drift.ts imports it);
// the usage errors and the printed row format are pinned by spawning it.
//
// Run: node --test --experimental-strip-types .agents/skills/qa/scripts/tests/element-scan.test.ts
//
// peers: ../element-scan.ts

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { codeFrom, scanElements } from "../element-scan.ts";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "element-scan.ts");
const TMP = mkdtempSync(join(tmpdir(), "element-scan-test-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

function run(...args: string[]): { rc: number | null; out: string } {
  const r = spawnSync(process.execPath, ["--no-warnings", "--experimental-strip-types", SCRIPT, ...args], { encoding: "utf8" });
  return { rc: r.status, out: r.stdout + r.stderr };
}
/** Rows as the program prints them: FILE<TAB>LINE<TAB>TAG. */
const rows = (tags: string, ...files: string[]): string[] =>
  scanElements(tags, files).map(({ file, line, tag }) => `${file}\t${line}\t${tag}`);

// ── usage ──
test("no args → exit 2 with usage", () => {
  const r = run();
  assert.equal(r.rc, 2);
  assert.match(r.out, /usage:/);
});
test("a tag but no file → exit 2 with usage", () => {
  const r = run("input");
  assert.equal(r.rc, 2);
  assert.match(r.out, /usage:/);
});

// an unreadable file is skipped, not fatal
test("a missing file → exit 0, no output", () => {
  const r = run("input", join(TMP, "missing.tsx"));
  assert.equal(r.rc, 0);
  assert.equal(r.out, "");
});

// ── the fixture: the formatted-JSX shape a line grep misses ──
const FORM = join(TMP, "Form.tsx");
writeFileSync(
  FORM,
  `// <input type="date"> is mentioned here in a comment and must not count
export function Form({ onChange }) {
  return (
    <form>
      <input
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value > 3 ? ">" : "")}
        placeholder="a > b"
      />
      <select className="w-full"><option>x</option></select>
      <inputs-are-not-input />
      <textarea rows={3}>
        text
      </textarea>
    </form>
  );
}
`,
);

test("the program prints one FILE<TAB>LINE<TAB>TAG row per element, exit 0", () => {
  const r = run("input", FORM);
  assert.equal(r.rc, 0);
  assert.equal(r.out, `${rows("input", FORM).join("\n")}\n`);
});
test("one <input> found, comment and <inputs-…> skipped", () => assert.equal(rows("input", FORM).length, 1));
test("tag flattened to one line, closed past the > in braces and strings, start line 5", () =>
  assert.deepEqual(rows("input", FORM), [
    `${FORM}\t5\t<input type="date" value={value} onChange={(e) => onChange(e.target.value > 3 ? ">" : "")} placeholder="a > b" />`,
  ]));

// several tags in one call, in document order
test("three tags → three rows", () => assert.equal(rows("input,select,textarea", FORM).length, 3));
test("<select> row stops at its own >", () =>
  assert.equal(rows("input,select,textarea", FORM)[1], `${FORM}\t11\t<select className="w-full">`));
test("<textarea> opening tag only", () =>
  assert.ok(rows("input,select,textarea", FORM)[2].endsWith("\t13\t<textarea rows={3}>")));

// ── plain HTML, several files, an HTML comment line ──
const PAGE = join(TMP, "page.html");
writeFileSync(
  PAGE,
  `<!doctype html>
<!-- <button>ignored</button> -->
<body>
  <button
    class="primary"
    disabled>Go</button>
  <button>Two</button>
</body>
`,
);
test("html: two <button>s, comment skipped, tsx has none", () => assert.equal(rows("button", PAGE, FORM).length, 2));
test("html multi-line tag flattened, line 4", () =>
  assert.equal(rows("button", PAGE, FORM)[0], `${PAGE}\t4\t<button class="primary" disabled>`));
test("html second tag, line 7", () => assert.equal(rows("button", PAGE, FORM)[1], `${PAGE}\t7\t<button>`));

// ── comments inside a tag are stepped over, as quoted text is ──
// A button was once reported at `h-3`: the
// apostrophe in its comment "the head's …" opened a quote that ran the tag into
// the arrow icon inside it. Each case writes one file and compares whole rows.
let nth = 0;
function scanned(tags: string, body: string, name = "case.tsx"): string[] {
  const file = join(TMP, `${nth++}-${name}`);
  writeFileSync(file, body);
  return rows(tags, file).map((row) => row.slice(file.length + 1));
}

test("an apostrophe in a // comment does not run the tag into the icon inside it", () =>
  assert.deepEqual(
    scanned(
      "Button",
      `<th>
  <Button
    variant="ghost"
    // the head's own padding lines the label up with the column
    className="h-9 px-0"
  >
    The week's hours <ArrowUp className="h-3 w-3" />
  </Button>
</th>
`,
    ),
    ['2\t<Button variant="ghost" className="h-9 px-0" >'],
  ));
test("closers and every quote mark in a /* */ comment are not read", () =>
  assert.deepEqual(scanned("Button", '<Button /* a } ) " \\` b */ className="h-9">x</Button>\n'), [
    '1\t<Button className="h-9">',
  ]));
test("a comment touching both its neighbours leaves a space between them", () =>
  assert.deepEqual(scanned("Button", `<Button className="h-9"/* don't */disabled>x</Button>\n`), [
    '1\t<Button className="h-9" disabled>',
  ]));
test("a > in a // comment does not end the tag", () =>
  assert.deepEqual(scanned("Button", '<Button\n  // a > b\n  className="h-9">x</Button>\n'), [
    '1\t<Button className="h-9">',
  ]));
test("a size or a type named in a comment is not the control's", () =>
  assert.deepEqual(scanned("input", '<input /* was h-7 type="date" */ className="h-9" />\n'), [
    '1\t<input className="h-9" />',
  ]));
test("a // comment inside a handler", () =>
  assert.deepEqual(scanned("Button", `<Button onClick={() => { // don't\n  go(); }}>x</Button>\n`), [
    "1\t<Button onClick={() => { go(); }}>",
  ]));
test("a block comment straight after a colon is a comment, not an address", () =>
  assert.deepEqual(scanned("Button", "<Button style={{ width:/* don't */ 5 }}>x</Button>\n"), [
    "1\t<Button style={{ width: 5 }}>",
  ]));
for (const [what, value] of [
  ["straight after a ternary's colon", "ok ? false :// it's >\n true"],
  ["with no space on either side of the colon", "ok ? false:// it's >\n true"],
  ["touching both the colon and its own words", "ok ? false://it's >\n true"],
  ["after a key named like an address", "f({ file:// it's >\n true })"],
] as const) {
  test(`a // comment ${what} is a comment, not an address`, () =>
    assert.deepEqual(scanned("button", `<button disabled={${value}} className="x">Go</button>\n`), [
      `1\t<button disabled={${value.replace(/\/\/.*\n/, "")}} className="x">`,
    ]));
}
test("a comment before a spread", () =>
  assert.deepEqual(scanned("Button", "<Button {/* head's */...p}>x</Button>\n"), ["1\t<Button { ...p}>"]));
test("a tag holding only comments, several of them, comes back bare", () =>
  assert.deepEqual(scanned("Button", "<Button\n  // it's one\n  // > two\n  /* three's */\n>x</Button>\n"), [
    "1\t<Button >",
  ]));
test("two block comments touching each other are both skipped", () =>
  assert.deepEqual(scanned("Button", "<Button /* a's *//* b > */ disabled>x</Button>\n"), ["1\t<Button disabled>"]));
test("an empty /**/ and a bare // are comments", () =>
  assert.deepEqual(scanned("Button", "<Button /**/ a //\n b>x</Button>\n"), ["1\t<Button a b>"]));
test("a // comment ends at a Windows line ending", () =>
  assert.deepEqual(scanned("Button", "<Button\r\n  // don't\r\n  disabled\r\n>x</Button>\r\n"), [
    "1\t<Button disabled >",
  ]));

// ── a control that exists only in a comment ──
test("a <select> on the second line of a {/* */} comment is not one", () =>
  assert.deepEqual(
    scanned("select", `{/* the trigger's\n    hidden <select> after it */}\n<select className="h-9">\n`),
    ['3\t<select className="h-9">'],
  ));
test("a <button> on the second line of a <!-- --> comment is not one", () =>
  assert.deepEqual(
    scanned("button", "<!-- the page's\n  old <button> here -->\n<button class=x>Go</button>\n", "c.html"),
    ["3\t<button class=x>"],
  ));

// ── pins today: a // or /* that is not a comment ──
for (const [what, tags, body, want] of [
  ["a quoted address", "input", '<input src="https://x.y" />', ['1\t<input src="https://x.y" />']],
  [
    "an address in a template string",
    "Button",
    "<Button a={`https://${h}/x`} b>",
    ["1\t<Button a={`https://${h}/x`} b>"],
  ],
  [
    "an address in an unquoted HTML value",
    "button",
    "<button formaction=https://x.y/a//b disabled>\nGo</button>",
    ["1\t<button formaction=https://x.y/a//b disabled>"],
  ],
  [
    "three slashes in an unquoted HTML value",
    "button",
    "<button formaction=file:///a/b disabled>\nGo</button>",
    ["1\t<button formaction=file:///a/b disabled>"],
  ],
  [
    "a pattern ending in an escaped slash",
    "Button",
    '<Button onClick={() => s.replace(/\\/\\//, "")} b>\n',
    ['1\t<Button onClick={() => s.replace(/\\/\\//, "")} b>'],
  ],
  [
    "a pattern of line endings",
    "Button",
    "<Button onClick={() => s.split(/\\r?\\n/g)} b>\n",
    ["1\t<Button onClick={() => s.split(/\\r?\\n/g)} b>"],
  ],
  [
    "two image/* inputs",
    "input",
    '<input accept="image/*" />\n<input accept="image/*" />\n',
    ['1\t<input accept="image/*" />', '2\t<input accept="image/*" />'],
  ],
  [
    "an address in link text",
    "Button",
    "<Button icon={<a>see https://x.y</a>} b>\n",
    ["1\t<Button icon={<a>see https://x.y</a>} b>"],
  ],
  ["a division", "input", "<input style={{ width: a / b }} />", ["1\t<input style={{ width: a / b }} />"]],
  ["a /* that never ends", "Button", "<Button a /* b>x</Button>\n", ["1\t<Button a /* b>"]],
  ["a {/* that never ends", "select", "{/* open\n<select a>\n", ["2\t<select a>"]],
  ["a <!-- that never ends", "select", "<p><!-- open\n<select a>\n", ["2\t<select a>"]],
] as [string, string, string, string[]][]) {
  test(`kept as it is: ${what}`, () => assert.deepEqual(scanned(tags, body), want));
}

// ── a pattern in a handler is stepped over whole ──
for (const [what, pattern] of [
  ["adjacent slashes in a class", "/[//]/"],
  ["a comment's opening in a class", "/[/*]/"],
  ["an escaped bracket and a slash in a class", "/[\\]//]/"],
  ["a quote", `/["']/`],
  ["an unpaired bracket", "/[{]\\(/"],
  ["escaped slashes", "/\\/\\//"],
] as const) {
  test(`a pattern holding ${what} leaves the tag whole`, () => {
    const tag = `<button onClick={() => ${pattern}.test(x)}>`;
    assert.deepEqual(codeFrom(`${tag}Go</button>`, 0, ">"), { code: tag, end: tag.length });
    assert.deepEqual(scanned("button", `${tag}Go</button>\n`), [`1\t${tag}`]);
  });
}
test("a pattern after return, and one after a comment, are patterns", () => {
  const tag = "<button onClick={() => { return /[//]/.test(x) || /* or */ /[//]/.test(y); }}>";
  assert.equal(codeFrom(`${tag}Go`, 0, ">")?.code, tag.replace("/* or */", " "));
});
test("a division is not a pattern: a comment after one is still a comment", () =>
  assert.equal(codeFrom("<i a={b / c // it's }\n}>x", 0, ">")?.code, "<i a={b / c  \n}>"));
test("a pattern in a config with no `until`", () =>
  assert.equal(codeFrom("content: [/[//]'/], // it's\nb", 0).code, "content: [/[//]'/],  \nb"));

// ── codeFrom, the walk itself ──
test("codeFrom with no `until` returns the whole text without its comments", () => {
  const text = "// it's first\na: 1, /* } */ b: 'x // y'";
  assert.deepEqual(codeFrom(text, 0), { code: " \na: 1,   b: 'x // y'", end: text.length });
});
test("codeFrom with no `until` needs no space before a comment, nor a line after it", () =>
  assert.deepEqual(codeFrom("a();// it's }\nb:// {\nc // d", 0), { code: "a(); \nb: \nc  ", end: 27 }));
test("codeFrom on an empty text returns an empty text", () => assert.deepEqual(codeFrom("", 0), { code: "", end: 0 }));
test("codeFrom starts at `from` and ends just past `until`", () =>
  assert.deepEqual(codeFrom("ab(>)>c", 1, ">"), { code: "b(>)>", end: 6 }));
test("codeFrom returns nothing when `until` never comes", () => assert.equal(codeFrom("ab(>", 0, ">"), undefined));
test("codeFrom returns nothing when `until` comes past `limit`, comments counted", () => {
  assert.notEqual(codeFrom(`${"a".repeat(9)}>`, 0, ">", 10), undefined);
  assert.equal(codeFrom(`${"a".repeat(20)}>`, 0, ">", 10), undefined);
  assert.equal(codeFrom(`/*${"a".repeat(20)}*/>`, 0, ">", 10), undefined);
});

// a tag that never closes is not a tag
test("unclosed tag past 4000 chars → nothing", () => {
  const open = join(TMP, "open.tsx");
  writeFileSync(open, `<input type="date"\n${"x".repeat(4100)}\n`);
  assert.deepEqual(rows("input", open), []);
});

// Regression: invocation through a symlink: the harnesses reach every skill script through a
// symlink (~/.agents/skills -> workbench/skills), and an entry guard comparing
// the invoked path with the resolved module path skipped main() there, exiting
// 0 having done nothing.
test("invoked through a symlink, the script still runs", () => {
  const dir = mkdtempSync(join(TMP, "symlink-"));
  const link = join(dir, "element-scan.ts");
  symlinkSync(SCRIPT, link);

  const r = spawnSync(process.execPath, ["--no-warnings", "--experimental-strip-types", link, ...[]], { encoding: "utf8" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  assert.equal(r.status, 2, `through a symlink: exit ${r.status}, output '${out}'`);
  assert.match(out, /usage: element-scan\.ts/);
});

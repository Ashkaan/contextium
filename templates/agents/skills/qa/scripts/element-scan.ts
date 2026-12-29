#!/usr/bin/env -S node --experimental-strip-types
// element-scan.ts — flatten each JSX/HTML opening tag onto one line, so an
// attribute scan can actually see its attributes.
//
// WHY THIS EXISTS. Formatted JSX puts the tag on one line and its attributes on
// the next five. A single-line `grep '<input[^>]*type="date"'` therefore matches
// only the elements that happen to be short — it found 1 of the 35 native
// date/number/file inputs in one real portal and reported the other 34 as
// absent. Under-reporting that reads as a clean result is the exact failure the
// design-drift check exists to stop, so the scan is not allowed to be
// line-based.
//
// WHY NOT awk. Finding where an opening tag ENDS needs brace and string
// tracking: `onChange={(e) => ...}` contains a `>` that is not the end of the
// tag, and the first attempt at this in awk truncated 33 of 35 elements on
// exactly that. A character scanner is the honest tool and it is ten lines.
//
// Comments are stepped over for the same reason strings are: a tag's comment can
// hold a quote or a `>` that is not the tag's. A button carrying the
// comment "the head's …" opened a quote at the apostrophe, ran on into the arrow
// icon inside it and was reported at the icon's `h-3`; other controls like it
// were never seen at all.
//
// Usage: element-scan.ts <tag>[,<tag>...] <file>...
// Output: FILE<TAB>START_LINE<TAB>opening tag, whitespace-collapsed
//
// As a module: `scanElements(tags, files)` returns the same rows as records;
// system-drift.ts imports it. `codeFrom(text, from, until?, limit?)` is the walk
// under it, returning source text without its comments; gen-design-md.ts reads
// a Tailwind config through it.
//
// peers:
//   .agents/skills/qa/scripts/system-drift.ts
//   .agents/skills/qa/scripts/gen-design-md.ts
//   .agents/skills/qa/scripts/tests/element-scan.test.ts

import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exit, runToExit } from "../../../packages/cli-exit/cli-exit.ts";

export interface Element {
  file: string;
  line: number;
  tag: string;
}

/** Whole-line comments: a tag named in prose is not a rendered element. */
const COMMENT = /^\s*(\/\/|\*|\/\*|#|<!--)/;

/** Source text with one space in place of each comment, and the index just past where it ended. */
export interface Code {
  code: string;
  end: number;
}

/**
 * The text from `from` with its comments out, through the first `until` that is
 * outside every bracket, string, pattern and comment. Without `until`, through the end of
 * the text. Undefined when `until` does not come, or not within `limit`
 * characters (comments counted).
 *
 * A `//` or `/*` that is not a comment stays: inside a string; inside a
 * pattern (`/[//]/`, PATTERN_NEXT), stepped over whole; after a backslash; and a `/*` that never ends. In a tag
 * (`until` given) so do a `//` mid-value in unquoted HTML
 * (`href=https://x.y/a//b`), which is why one outside every bracket must follow a
 * space, a quote or a `}`, and an address in link text inside braces
 * (`https://x.y`), known by its scheme (ADDRESS) and the host touching the `//`.
 */
export function codeFrom(text: string, from: number): Code;
export function codeFrom(text: string, from: number, until: string, limit?: number): Code | undefined;
export function codeFrom(
  text: string,
  from: number,
  until?: string,
  limit = Number.POSITIVE_INFINITY,
): Code | undefined {
  let code = "";
  let kept = from; // where the text not yet copied into `code` starts
  let depth = 0;
  let quote = "";
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === "\\") i++;
    else if (c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
      // Right after another comment, what came before is the space it left.
      const before = i === kept ? " " : text[i - 1];
      const line = text[i + 1] === "/";
      const comment = until === undefined || (depth > 0 ? !(line && address(text, i)) : /[\s"'`}]/.test(before));
      let close = comment ? text.indexOf(line ? "\n" : "*/", i + 2) : -1;
      if (comment && line && close < 0) close = text.length;
      if (close >= 0) {
        code += `${text.slice(kept, i)} `;
        kept = line ? close : close + 2;
        i = kept - 1;
      }
    } else if (c === "/" && (until === undefined || depth > 0)) {
      if (PATTERN_NEXT.test(code + text.slice(kept, i))) i = patternEnd(text, i);
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
    else if (c === until && depth === 0) return { code: code + text.slice(kept, i + 1), end: i + 1 };
    if (i - from > limit) return undefined;
  }
  return until === undefined ? { code: code + text.slice(kept), end: text.length } : undefined;
}

/**
 * Code after which a `/` opens a pattern, not a division or a closing tag: an
 * operator, an opening bracket, an arrow, a word that takes a value, or nothing.
 */
const PATTERN_NEXT =
  /(?:^|[(,=:[!&|?{;+\-*%~^]|=>|(?<![\w$.])(?:return|typeof|case|in|of|void|delete|throw|new|else|do|yield|await))\s*$/;

/** The index of the `/` closing the pattern opened at `from`, one inside `[…]` not counted; `from` when its line has none. */
function patternEnd(text: string, from: number): number {
  let inClass = false;
  for (let i = from + 1; i < text.length && text[i] !== "\n"; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return i;
  }
  return from;
}

/** Whether the `//` at `at` is an address's, not a comment written straight after a `:`. */
const ADDRESS = /\b(?:https?|wss?|ftp|file):$/i;
const address = (text: string, at: number): boolean =>
  ADDRESS.test(text.slice(Math.max(0, at - 8), at)) && /\S/.test(text[at + 2] ?? "");

/** Every opening tag named in `tagArg` (comma-separated), file by file, in document order. */
export function scanElements(tagArg: string, files: readonly string[]): Element[] {
  const tags = tagArg.split(",").filter(Boolean);
  // A tag, or the start of a `{/*` or `<!--` comment, which is passed whole.
  const open = new RegExp(`<(${tags.join("|")})(?=[\\s/>])|\\{\\s*/\\*|<!--`, "g");
  const out: Element[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const lineStarts = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
    const lineOf = (index: number): number => {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= index) lo = mid;
        else hi = mid - 1;
      }
      return lo + 1;
    };
    const lines = text.split("\n");

    open.lastIndex = 0;
    for (let m = open.exec(text); m !== null; m = open.exec(text)) {
      if (m[1] === undefined) {
        const close = m[0] === "<!--" ? "-->" : "*/";
        const at = text.indexOf(close, open.lastIndex);
        if (at >= 0) open.lastIndex = at + close.length;
        continue;
      }
      const startLine = lineOf(m.index);
      if (COMMENT.test(lines[startLine - 1] ?? "")) continue;

      // The `>` that closes the OPENING tag. One that has not closed in 4000
      // characters is not a tag.
      const found = codeFrom(text, m.index, ">", 4000);
      if (!found) continue;
      out.push({ file, line: startLine, tag: found.code.replace(/\s+/g, " ") });
      open.lastIndex = found.end;
    }
  }
  return out;
}

function main(): void {
  const [tagArg, ...files] = process.argv.slice(2);
  if (!tagArg || files.length === 0) {
    process.stderr.write("usage: element-scan.ts <tag>[,<tag>...] <file>...\n");
    exit(2);
  }
  for (const { file, line, tag } of scanElements(tagArg, files)) process.stdout.write(`${file}\t${line}\t${tag}\n`);
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  await runToExit(main);
}

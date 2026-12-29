// importers.ts — the code that reads a changed shared module, followed through
// shared modules in turn. The one rule both readers of "who imports what this
// branch changed" apply: land.ts's merged-tree check and verify.ts's importer
// pass. Each kept its own copy until the Contextium v9.2.0 review found both
// short in different ways: land.ts followed a barrel but checked only apps, so
// a trunk integration calling a package whose signature this branch changed ran
// no check; verify.ts checked only an app naming the changed file's own path,
// so an app importing a package's index.ts, which re-exports the changed p.ts,
// was never verified.
//
// The files read are qa's source files (import-map.ts's SOURCE: code, and the
// .astro, .vue and .svelte formats whose script blocks import), in every folder
// but git's own and those holding installed packages (SKIP_DIRS): an app's
// .storybook/ config is its code too (Contextium v9.2.1 review).
//
// A file imports a target when one of its relative specifiers (`from`,
// `import`, `import(`, `require(`) resolves to it — a `.js`, `.mjs` or
// `.cjs` specifier also to its TypeScript forms, and an extensionless one to
// the file or `index` with any code extension — or when the file
// names the target's repo-relative path outright (`../../../integrations/x/x.ts`
// from an app holds it, and so does a script that runs it by path). An
// importer under `integrations/` or `packages/` is itself shared code, so it
// joins the targets and its own importers are found in turn; an app's file is
// a leaf. The target set only grows and is bounded by the shared files, so a
// cycle ends the walk; MAX_FILES bounds the tree it reads.
//
// THE WIDE WALK. verify.ts's
// resume asks which units that passed in its last run a change since then
// reaches, and the change is any path: a skill's SKILL.md, a project's
// fixture, the trunk's merged files. With `{ wide: true }` the walk also reads
// `.agents/skills/`, `.agents/checks/`, `.agents/generators/`, `.agents/packages/`
// and `projects/` (they import integrations and each other), seeds
// on every given path rather than only shared code, and follows every
// importer in turn, an app's file included. Without it the answer is what it
// was, so land.ts's merged-tree check is unchanged.
//
// A path named outright is found by a lookup keyed on its first folder, not by
// asking each file whether it holds each path: a merge of the trunk seeds
// hundreds of paths, and the plain search reads the whole tree once per path.

import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { CODE_EXTS, SOURCE } from "../../qa/scripts/import-map.ts";

/** The folders whose code can be shared: an importer here is followed in turn. */
export const SHARED_TOPS = ["integrations", "packages"] as const;
/** The folders searched for importers. */
export const IMPORTER_TOPS = ["apps", ...SHARED_TOPS] as const;
/** The folders the wide walk searches: the code above, and the skills, checks,
 *  generators, their shared packages and the projects that import it. */
export const WIDE_TOPS: readonly string[] = [
  ...IMPORTER_TOPS,
  ".agents/skills",
  ".agents/checks",
  ".agents/generators",
  ".agents/packages",
  "projects",
];
/** How many code files the walk reads before it refuses: a tree past this is
 *  not this repo, and a partial answer would read as "no importers". */
export const MAX_FILES = 50_000;

/** Folders never read: git's own, and those holding installed packages. */
export const SKIP_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  ".pnpm-store",
  ".yarn",
  "bower_components",
  "jspm_packages",
]);
const SPEC = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'](\.{1,2}\/[^"'?#]+)/g;
// The wide walk also reads any quoted relative path as naming the file it
// resolves to from the reading file: a test that reads a template by
// `join(dirname(SCRIPT), "../../spec/references/templates/spec.md")`, or
// `new URL("../x.json", import.meta.url)`, reads that file.
// The whole quoted string, spaces included, up to its own closing quote.
const RELATIVE = /"(\.{1,2}\/[^"\n]+)"|'(\.{1,2}\/[^'\n]+)'|`(\.{1,2}\/[^`\n]+)`/g;

/** `integrations/<name>` or `packages/<name>` for a path inside one, else null. */
export function sharedUnit(p: string): string | null {
  const f = p.split("/");
  return (SHARED_TOPS as readonly string[]).includes(f[0] ?? "") && f.length >= 3 ? `${f[0]}/${f[1]}` : null;
}

/** The unit a file belongs to: `apps/<domain>/<app>`, or its sharedUnit; null elsewhere. */
export function unitOf(p: string): string | null {
  const f = p.split("/");
  return f[0] === "apps" && f.length >= 4 ? f.slice(0, 3).join("/") : sharedUnit(p);
}

/** The repo-relative files a relative specifier in <from> can name. */
function targetsOf(from: string, spec: string): string[] {
  const r = posix.normalize(posix.join(posix.dirname(from), spec));
  const out = [r];
  const js = /\.(m|c)?js$/.exec(r);
  if (js) {
    const stem = r.slice(0, -js[0].length);
    out.push(`${stem}.${js[1] ?? ""}ts`, `${stem}.tsx`);
  }
  if (!SOURCE.test(r)) for (const e of CODE_EXTS) out.push(`${r}.${e}`, `${r}/index.${e}`);
  return out;
}

/** Whether <text> holds one of <paths> outright. Each path is looked for only
 *  where its first folder (`.agents/skills/`, or the whole name at the root) occurs,
 *  so the cost follows those occurrences rather than the number of paths. The
 *  answer is the plain substring test's. */
function namesAny(paths: string[]): (text: string) => boolean {
  const byHead = new Map<string, { lens: number[]; set: Set<string> }>();
  for (const t of paths) {
    if (t === "") continue;
    const slash = t.indexOf("/");
    const head = slash === -1 ? t : t.slice(0, slash + 1);
    const g = byHead.get(head) ?? { lens: [], set: new Set<string>() };
    if (!g.lens.includes(t.length)) g.lens.push(t.length);
    g.set.add(t);
    byHead.set(head, g);
  }
  return (text) => {
    for (const [head, { lens, set }] of byHead) {
      for (let at = text.indexOf(head); at !== -1; at = text.indexOf(head, at + 1)) {
        for (const n of lens) if (set.has(text.slice(at, at + n))) return true;
      }
    }
    return false;
  };
}

/**
 * Every code file under apps/, integrations/ and packages/ of <root> that
 * imports one of the <changed> shared files (repo-relative, under
 * integrations/ or packages/), directly or through other shared files.
 * The changed files themselves are never in the answer: their units are
 * the branch's own. Sorted. Throws when the tree cannot be read or holds more than
 * <maxFiles> code files — never a partial answer.
 *
 * With `wide`, the files under the .agents/ folders above and projects/ are read too, every

 * <changed> path is a seed, and every importer is followed in turn.
 */
export function importerClosure(
  root: string,
  changed: string[],
  maxFiles = MAX_FILES,
  { wide = false }: { wide?: boolean } = {},
): string[] {
  const seeds = wide ? [...new Set(changed)] : changed.filter((p) => sharedUnit(p) !== null);
  if (seeds.length === 0) return [];
  const tops: readonly string[] = wide ? WIDE_TOPS : IMPORTER_TOPS;
  const files = new Map<string, { text: string; to: string[] }>();
  const walk = (dir: string): void => {
    for (const e of readdirSync(`${root}/${dir}`, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && SOURCE.test(e.name)) {
        if (files.size >= maxFiles)
          throw new Error(`more than ${maxFiles} code files under ${tops.join(", ")} — refusing a partial answer`);
        const text = readFileSync(`${root}/${p}`, "utf8");
        const to = [...text.matchAll(SPEC)].flatMap((m) => targetsOf(p, m[1] ?? ""));
        if (wide)
          for (const m of text.matchAll(RELATIVE)) {
            // The whole string, and the file before a URL's `?query` or `#fragment`.
            const rel = m[1] ?? m[2] ?? m[3] ?? "";
            for (const r of new Set([rel, rel.replace(/[?#].*$/, "")]))
              to.push(posix.normalize(posix.join(posix.dirname(p), r)));
          }
        files.set(p, { text, to });
      }
    }
  };
  for (const top of tops) {
    let isDir = false;
    try {
      isDir = readdirSync(`${root}/${top}`) !== undefined;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" && (e as NodeJS.ErrnoException).code !== "ENOTDIR") throw e;
    }
    if (isDir) walk(top);
  }
  const seeded = new Set(seeds);
  const targets = new Set(seeds);
  let fresh = [...seeds];
  const found = new Set<string>();
  while (fresh.length > 0) {
    const next: string[] = [];
    const names = namesAny(fresh);
    for (const [p, f] of files) {
      if (found.has(p) || seeded.has(p)) continue;
      if (!f.to.some((t) => targets.has(t)) && !names(f.text)) continue;
      found.add(p);
      if ((wide || sharedUnit(p) !== null) && !targets.has(p)) {
        targets.add(p);
        next.push(p);
      }
    }
    fresh = next;
  }
  return [...found].sort();
}

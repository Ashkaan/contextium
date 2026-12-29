// git-scratch.ts — git's own merge scratch files, left out of what a review, a
// snapshot and a close read.
//
// While a merge driver runs, git keeps `.merge_file_XXXXXX` files, untracked, at
// the top of the repo, and removes them when the merge ends. A review that
// listed them recorded files that no longer existed at the close, so an
// approved change was refused as "changed since the review" and reviewed a
// second time.
//
// What is left out is only an untracked FILE with exactly that name in the top
// folder. A tracked or staged one, one in a subfolder, a folder of that name and
// a longer or shorter name are all changes like any other. Git does the
// filtering: a filter in code would still let `git add` open a vanishing file.
//
// One a killed merge left behind is no longer refused by the receipt, so
// land.ts asks `scratchLeft` before it commits.

import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";

const NAME = ".merge_file_??????";
/** The name as a pathspec: from the repo's top folder, `?` never a slash. */
const AT_TOP = `:(top,glob)${NAME}`;

/**
 * For `git ls-files --others --exclude-standard`. The second gives back a
 * FOLDER of that name, which the first alone hides with everything in it.
 */
export const NO_SCRATCH_LS = [`--exclude=/${NAME}`, `--exclude=!/${NAME}/`];

function run(repo: string, args: string[], index?: string, input?: string): string | null {
  const r = spawnSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env,
    input: input ?? "",
    // The close shows why it could not stage; a snapshot reports its own failure.
    stdio: ["pipe", "pipe", index ? "ignore" : "inherit"],
    maxBuffer: 256 * 1024 * 1024,
  });
  return r.status === 0 && !r.error ? r.stdout : null;
}

const paths = (z: string): string[] => z.split("\0").filter((p) => p !== "");

/** A folder that took a staged file's place is not one: the first step staged it. */
function isFileThere(p: string): boolean {
  try {
    return !lstatSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * `git add -A` over the whole tree without the scratch files, into <index> (a
 * temp index begun at HEAD) or the real one; <exclude> is more pathspecs to
 * leave out. False when any step failed: a tree missing part of the change
 * would report "nothing changed".
 */
export function stageAll(repo: string, opts: { index?: string; exclude?: string[] } = {}): boolean {
  const { index, exclude = [] } = opts;
  // First, and in one step: when it fails, the index is as it was. `:/` and not
  // `.`, which from a subfolder is that folder alone.
  if (run(repo, ["add", "-A", "--", ":/", `:(top,exclude,glob)${NAME}`, ...exclude], index) === null) return false;
  // That left out a TRACKED file of the name too: its edit or deletion.
  const named = ["ls-files", "-z", "--cached", "--", AT_TOP, ...exclude];
  const tracked = run(repo, named, index);
  if (tracked === null) return false;
  if (tracked !== "" && run(repo, ["add", "-u", "--", AT_TOP, ...exclude], index) === null) return false;
  if (index === undefined) return true;
  // One only `git add`ed is tracked in the real index and unknown to this one.
  const staged = run(repo, named);
  if (staged === null) return false;
  const there = paths(staged).filter((p) => isFileThere(join(repo, p)));
  if (there.length === 0) return true;
  // --force: it may have been force-added past a .gitignore, which a plain add refuses.
  const byName = ["--literal-pathspecs", "add", "-A", "--force", "--pathspec-from-file=-", "--pathspec-file-nul"];
  return run(repo, byName, index, there.join("\0")) !== null;
}

/** The scratch files on disk, a git-ignored one too; null when git could not list them. */
export function scratchLeft(repo: string): string[] | null {
  const out = run(repo, ["ls-files", "-z", "--others", "--", AT_TOP]);
  // A repo inside a folder of that name is listed as `<name>/`: a folder.
  return out === null ? null : paths(out).filter((p) => !p.endsWith("/"));
}

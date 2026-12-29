// retired-title.ts — the mark a retired thread's T3 title carries. A tool that
// hands a long `/implement` row to a fresh thread marks the thread it came from
// (`../../implement/scripts/handoff-note.ts`), so thread.ts can tell the two apart on
// the worktree they share. Contextium ships the reader, not such a tool.
//
// peers:
//   .agents/skills/close/scripts/thread.ts   (a retired thread is not the one running this shell)

/** The mark a retired thread's title carries, in front of the title. */
export const RETIRED_MARK = "↪ retired: ";

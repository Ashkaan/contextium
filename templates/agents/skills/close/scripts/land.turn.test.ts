// land.turn.test.ts — Case 33 of the close's suite: a landing runs inside one turn, start to finish.
//
// The cases live in tests/land-cases.ts, split over several files so that no
// one suite outruns verify.ts's per-suite timeout; that file says why and how many.
//
// Run: node --test --experimental-strip-types .agents/skills/close/scripts/land.turn.test.ts
import { runCases } from "./tests/land-cases.ts";

runCases(33, 99);

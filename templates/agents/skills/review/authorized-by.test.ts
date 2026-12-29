// authorized-by.ts: the owner's words count only quoted with a name and a date.
import assert from "node:assert/strict";
import { test } from "node:test";
import { authorizedBy, authorizedToOverrideReview } from "./authorized-by.ts";

test("the owner's words with an attribution and a date authorize", () => {
  assert.equal(authorizedBy(`"I'm overriding any further reviews" — Robin, 2026-11-19`), true);
  assert.equal(authorizedBy(`"go past the ceiling for this one" - Ana, 2026-01-02`), true);
});

test("words without a name, without a date, or too short do not", () => {
  assert.equal(authorizedBy(`"I'm overriding any further reviews" — 2026-11-19`), false);
  assert.equal(authorizedBy(`"I'm overriding any further reviews" — Robin`), false);
  assert.equal(authorizedBy("— Robin 2026-11-19"), false);
  assert.equal(authorizedBy(""), false);
});

test("only the explicit dated choice can waive review", () => {
  const dated = (words: string) => `"${words}" — Taylor, 2026-11-24`;
  const final = dated("We need to land this, so make it the final review and set of fixes and land it.");
  assert.equal(authorizedToOverrideReview(final), false);
  for (const words of [
    "One final review, then land.",
    "Run one more review, then ship.",
    "Fix the bugs and run one final review, then land.",
    "Final review, then land.",
    "One last review then ship.",
    "Do another review and land.",
    "Review it once more, then land.",
    "Do not land without one final review.",
    "If no blockers remain after one final review, land it.",
    "Don't skip the final review. Land after it.",
    "Skip the lint and run one final review, then land.",
    "One last review to check it doesn't change the schema, then land.",
    "One final review to confirm the retry isn't needed, then land.",
    "One final review of whether the retry isn't needed, then land.",
    "One more review of the code to check it won't change the schema, then land.",
    "Make sure not to forget the final review, then land.",
    "Don't let me forget the final review, then land.",
    "I'm not overriding the final review, land after it.",
    "Don't ignore the last review, then land.",
    "Never omit the final review, then land.",
    "Don't say never mind the final review, then land.",
    "Land and deploy!",
    "Skip the final review and land.",
    "I'm overriding any further reviews",
    "Don't choose Land without review",
    "Choose Land without review only after the final review",
  ]) {
    assert.equal(authorizedToOverrideReview(dated(words)), false, words);
  }
  assert.equal(authorizedToOverrideReview(dated("Land without review")), true);
  assert.equal(authorizedToOverrideReview("“land without review.” — Taylor, 2026-11-24"), true);
  assert.equal(authorizedToOverrideReview('"Land without review" — 2026-11-24'), false);
  assert.equal(authorizedToOverrideReview('"Land without review" — Taylor'), false);
  assert.equal(authorizedToOverrideReview('"Land without review" — 42, 2026-11-24'), false);
  assert.equal(authorizedToOverrideReview(dated("Land without review") + " if the final review passes"), false);
});

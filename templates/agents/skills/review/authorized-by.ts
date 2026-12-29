// Review exceptions carry the owner's own words, name and date.
// An install checks the attribution without a configured owner name.
export function authorizedBy(words: string): boolean {
  return /[—-]\s*\p{L}[\p{L}'.-]*/u.test(words) && /\b\d{4}-\d{2}-\d{2}\b/.test(words) && words.length >= 24;
}

export function quotedReviewWords(words: string): string {
  return /["“]([^"”]+)["”]/.exec(words)?.[1] ?? words;
}

// A close waives review only for the explicit choice in close/SKILL.md § 1.
export function authorizedToOverrideReview(words: string): boolean {
  const approval = /^["“]Land without review[.!]?["”]\s+[—-]\s+([^,\r\n]+),\s+\d{4}-\d{2}-\d{2}$/i.exec(words.trim());
  return approval !== null && /^\p{L}/u.test(approval[1].trim());
}

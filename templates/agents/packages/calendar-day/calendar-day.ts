// packages/calendar-day — does a YYYY-MM-DD string name a day the calendar has?
//
// WHY. The same check was written out by hand in some sixty places across the
// repo — apps, packages, integrations, skills, the toolchain and project
// scripts — in two forms that disagreed. One parses the string as midnight UTC
// and checks that it prints back the same; the other builds the day with
// `Date.UTC(y, m - 1, d)` and compares the parts. `Date.UTC` maps years 0–99
// to 1900–1999, so that form refused `0099-01-02` while the first accepted it,
// and two scripts judging the same date disagreed. This is the one rule now.
//
// THE RULE. True only for a string of exactly four digits, dash, two digits,
// dash, two digits, which `new Date(`${s}T00:00:00Z`)` parses to a valid time
// that prints back as the same ten characters. So `2024-02-29` is a day,
// `2026-02-29`, `2026-02-31` and `2026-13-01` are not, and every year from
// `0000` to `9999` is in range. It never throws: an invalid month makes an
// Invalid Date, whose `toISOString()` would throw, so validity is checked
// first. It accepts any value, and anything not a string is not a day.
//
// It returns a plain boolean, not a `s is string` type guard: a false result
// must not tell TypeScript the value is not a string, because `2026-02-31` is a
// string that fails.
//
// A caller that wants more — a plausible year range, a timestamp with a time
// part, `undefined` allowed, a named error — keeps that in its own wrapper and
// asks this for the day.
//
// Consumers: .agents/skills/close/scripts/roadmap.ts, corrections.ts,
// .agents/skills/project/scripts/check-staleness.ts and
// .agents/checks/check-decision-records.ts.
//
// Import (from an app's src/lib/):
//   import { isCalendarDay } from "../../../../../packages/calendar-day/calendar-day.ts";

const DAY_FORM = /^\d{4}-\d{2}-\d{2}$/;

/** True when `s` is a `YYYY-MM-DD` string naming a day the calendar has. Never throws. */
export function isCalendarDay(s: unknown): boolean {
  if (typeof s !== "string" || !DAY_FORM.test(s)) return false;
  const t = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s;
}

// isInstant — is this string a moment that really happened on the calendar?
//
// WHY. `Date.parse` bounds the day of the month at 31, not at the month's
// length, in every form it reads: `2026-02-30T10:00:00Z`, `+002026-02-30`,
// `Mon, 30 Feb 2026 10:00:00 -0800` and `Feb 30 2026` all come back as a time
// on March 2, so a `!Number.isNaN(Date.parse(s))` check accepts an impossible
// day and quietly moves it into the next month.
//
// THE RULE. True only for a string `Date.parse` reads as a finite time, written
// in one of two forms whose calendar day is then checked:
//   - ISO 8601: a four-digit or signed six-digit year, optionally `-MM` and
//     `-DD`, optionally a time (`T`, `t` or a space, `HH:MM`, optional seconds
//     and fraction) and an offset (`Z`, `+HH:MM` or `+HHMM`);
//   - RFC 2822 / RFC 1123 (email `Date:` headers, `toUTCString()`): optional
//     weekday, a one- or two-digit day, an English month abbreviation, a
//     four-digit year, a time, an optional numeric or named zone and an
//     optional trailing `(comment)`.
// The day must exist: four-digit ISO days through `isCalendarDay`, the others
// by month length with the Gregorian leap rule. A numeric offset must be at
// most 23:59: `Date.parse` takes `+9999` and moves the day by four. An RFC time
// must be at most 23:59:59: `Date.parse` drops a minute or second past 59 and
// reads 24:00 as the next day. Any other spelling
// `Date.parse` happens to read (`Feb 30 2026`, `2026/03/02`) is false. It never
// throws and accepts any value. A caller whose real inputs carry another form
// keeps a wrapper that checks that form's day itself.

const ISO_INSTANT =
  /^(\d{4}|[+-]\d{6})(?:-(\d{2})(?:-(\d{2}))?)?(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;
const RFC_INSTANT =
  /^(?:(?:mon|tue|wed|thu|fri|sat|sun),?\s*)?(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+(\d{4})\s+(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*(?:[+-](?:[01]\d|2[0-3])[0-5]\d|[a-z]{1,5}))?(?:\s*\([^)]*\))?$/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function dayExists(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const length = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= length;
}

/** True when `s` is an ISO 8601 or RFC 2822 time whose calendar day exists. Never throws. */
export function isInstant(s: unknown): boolean {
  if (typeof s !== "string" || !Number.isFinite(Date.parse(s))) return false;
  const iso = ISO_INSTANT.exec(s);
  if (iso) {
    const [, year, month = "01", day = "01"] = iso;
    if (year.length === 4) return isCalendarDay(`${year}-${month}-${day}`);
    // ISO 8601 forbids year -000000, and V8 reads the day-only form as 2001.
    if (year === "-000000") return false;
    return dayExists(Number(year), Number(month), Number(day));
  }
  const rfc = RFC_INSTANT.exec(s);
  if (rfc) {
    const [, day, month, year] = rfc;
    return dayExists(Number(year), MONTHS.indexOf(month.toLowerCase()) + 1, Number(day));
  }
  return false;
}

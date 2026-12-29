// calendar-day.test.ts — isCalendarDay answers "does the calendar have this
// YYYY-MM-DD", on every boundary the copies it replaced disagreed about.
//
// Run: node --experimental-strip-types --test packages/calendar-day/calendar-day.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { isCalendarDay, isInstant } from "./calendar-day.ts";

test("empty and non-string values are not days, and do not throw", () => {
  for (const v of ["", undefined, null, 20260101]) {
    assert.equal(isCalendarDay(v), false, String(v));
  }
});

test("a leap day in a leap year is a day", () => {
  assert.equal(isCalendarDay("2024-02-29"), true);
});

test("a day the month does not have is refused", () => {
  for (const bad of ["2026-02-29", "2026-02-31", "2026-11-99"]) {
    assert.equal(isCalendarDay(bad), false, bad);
  }
});

test("month 13 is refused without throwing", () => {
  assert.doesNotThrow(() => isCalendarDay("2026-13-01"));
  assert.equal(isCalendarDay("2026-13-01"), false);
});

test("the last and first days of the four-digit range are days", () => {
  assert.equal(isCalendarDay("9999-12-31"), true);
  assert.equal(isCalendarDay("0000-01-01"), true);
});

test("a day in years 0000-0099 is a day, not shifted to 19xx", () => {
  assert.equal(isCalendarDay("0099-01-02"), true);
});

test("anything but exactly YYYY-MM-DD is refused", () => {
  for (const bad of ["+02026-01-01", "2026-1-01", " 2026-01-01", "2026-01-01T00:00:00Z"]) {
    assert.equal(isCalendarDay(bad), false, bad);
  }
});

// isInstant: Date.parse moves an impossible day into the
// next month in every form it reads; isInstant refuses it.

test("isInstant: empty and non-string values are not instants, and do not throw", () => {
  for (const v of ["", undefined, null, 20260101, {}]) {
    assert.equal(isInstant(v), false, String(v));
  }
});

test("isInstant: real ISO days and times are instants", () => {
  for (const ok of [
    "2026-02-28",
    "2026-02-28T10:00:00Z",
    "2026-02-28T10:00:00.123-08:00",
    "2026-02-28 10:00:00",
    "2026-02-28T10:00:00+0000",
    "9999-12-31T23:59:59Z",
    "0099-01-02T00:00:00Z",
    "+275760-09-13T00:00:00Z",
    "+002024-02-29T00:00:00Z",
  ]) {
    assert.equal(isInstant(ok), true, ok);
  }
});

test("isInstant: real RFC 2822 email dates are instants", () => {
  for (const ok of [
    "Mon, 2 Mar 2026 10:00:00 -0800",
    "2 Mar 2026 10:00 GMT",
    "Mon, 2 Mar 2026 10:00:00 -0800 (PST)",
    "Mon, 02 Mar 2026 10:00:00 GMT",
    "Thu, 29 Feb 2024 23:59:59 +0000",
  ]) {
    assert.equal(isInstant(ok), true, ok);
  }
});

test("isInstant: an impossible day is refused in every form Date.parse moves to the next month", () => {
  for (const bad of [
    "2026-02-30",
    "2026-02-30T10:00:00Z",
    "2026-04-31T00:00:00-07:00",
    "+002026-02-30T10:00:00Z",
    "Mon, 30 Feb 2026 10:00:00 -0800",
    "Sun, 29 Feb 2026 10:00:00 +0000",
  ]) {
    assert.equal(isInstant(bad), false, bad);
  }
});

test("isInstant: month 13 is refused without throwing", () => {
  assert.doesNotThrow(() => isInstant("2026-13-01T00:00:00Z"));
  assert.equal(isInstant("2026-13-01T00:00:00Z"), false);
});

test("isInstant: one day past the largest Date is refused", () => {
  assert.equal(isInstant("+275760-09-14T00:00:00Z"), false);
});

test("isInstant: year -000000 is refused (ISO forbids it; Date.parse reads the bare day as 2001)", () => {
  for (const bad of ["-000000-01-01", "-000000-01-01T00:00:00Z", "-000000"]) {
    assert.equal(isInstant(bad), false, bad);
  }
  assert.equal(isInstant("-000001-01-01T00:00:00Z"), true);
});

test("isInstant: a form other than ISO 8601 or RFC 2822 is refused even when Date.parse reads it", () => {
  for (const bad of ["Feb 30 2026", "Mar 2 2026", "2026/03/02", "garbage"]) {
    assert.equal(isInstant(bad), false, bad);
  }
});

test("isInstant: an offset past 23:59 is refused, since Date.parse moves the day with it", () => {
  for (const bad of [
    "01 Jan 2026 10:00 +9999",
    "01 Jan 2026 10:00 -2400",
    "01 Jan 2026 10:00 +0860",
    "2026-01-01 10:00:00+9999",
    "2026-01-01 10:00:00-0860",
  ]) {
    assert.equal(isInstant(bad), false, bad);
  }
  for (const ok of ["01 Jan 2026 10:00 +2359", "01 Jan 2026 10:00 -0000", "2026-01-01 10:00:00+1400"]) {
    assert.equal(isInstant(ok), true, ok);
  }
});

test("isInstant: an RFC clock field out of range is refused, since Date.parse drops it", () => {
  for (const bad of [
    "1 Jan 2026 10:99 GMT",
    "1 Jan 2026 10:60 GMT",
    "1 Jan 2026 24:00 GMT",
    "1 Jan 2026 25:00 GMT",
    "1 Jan 2026 10:00:60 GMT",
    "Thu, 1 Jan 2026 10:99:00 -0800",
    "2026-01-01T10:99:00Z",
  ]) {
    assert.equal(isInstant(bad), false, bad);
  }
  for (const ok of ["1 Jan 2026 0:00 GMT", "1 Jan 2026 9:05 GMT", "1 Jan 2026 23:59:59 GMT"]) {
    assert.equal(isInstant(ok), true, ok);
  }
});

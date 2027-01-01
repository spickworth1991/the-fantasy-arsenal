import test from "node:test";
import assert from "node:assert/strict";
import { nflSeasonForDate } from "../scripts/lib/nflSeason.mjs";

test("NFL season spans the calendar-year rollover", () => {
  assert.equal(nflSeasonForDate(new Date("2026-12-31T23:00:00Z")), 2026);
  assert.equal(nflSeasonForDate(new Date("2027-01-01T01:15:00Z")), 2026);
  assert.equal(nflSeasonForDate(new Date("2027-02-15T12:00:00Z")), 2026);
  assert.equal(nflSeasonForDate(new Date("2027-03-01T00:00:00Z")), 2027);
});

// The strategy editor's working copy (#3).
import { describe, it, expect } from "vitest";
import { copyName, draftOf, isDirty, rampInvalid, recordOf } from "../strategy/draft";

const record = { id: "a", name: "Mine", chart: "H".repeat(340), deviations: true, betRamp: null };

describe("draftOf / recordOf", () => {
  it("round-trips a record, with and without a ramp; an unused ramp starts as the built-in one", () => {
    expect(recordOf(draftOf(record, true))).toEqual(record);
    expect(draftOf(record, true)).toMatchObject({ bet: false, unit: "25", units: ["1", "1", "2", "4", "8"] });
    const ramped = { ...record, betRamp: "10:1,2,3,4,5" };
    expect(recordOf(draftOf(ramped, true))).toEqual(ramped);
  });

  it("is dirty only while what a save would send differs from what was opened", () => {
    const draft = draftOf(record, true);
    expect(isDirty(null)).toBe(false);
    expect(isDirty(draft)).toBe(false);
    expect(isDirty({ ...draft, name: " Mine ", error: "x", unit: "99" })).toBe(false); // trimmed; the ramp is off
    expect(isDirty({ ...draft, name: "Other" })).toBe(true);
    expect(isDirty({ ...draft, bet: true })).toBe(true);
  });
});

describe("rampInvalid", () => {
  const ramp = (patch) => ({ bet: true, unit: "25", units: ["1", "1", "2", "4", "8"], ...patch });

  it("ignores the fields while there is no ramp", () => {
    expect(rampInvalid(ramp({ bet: false, unit: "x" }))).toBe(false);
  });

  it.each([["1"], ["99999"]])("takes unit %s with units 0 to 999", (unit) => {
    expect(rampInvalid(ramp({ unit, units: ["0", "1", "10", "100", "999"] }))).toBe(false);
  });

  it.each(["", "0", "00000", "100000", "-1", "1.5", "1e3", " 5"])("refuses unit %j", (unit) => {
    expect(rampInvalid(ramp({ unit }))).toBe(true);
  });

  it.each(["", "1000", "-1", "1.5", "a"])("refuses %j units", (units) => {
    expect(rampInvalid(ramp({ units: ["1", "1", units, "4", "8"] }))).toBe(true);
  });
});

describe("copyName", () => {
  it("adds 'copy' to the trimmed name", () => {
    expect(copyName(" Mine ")).toBe("Mine copy");
  });

  it("cuts the name to 35 so ' copy' fits in 40: a 40-character name's copy has a different name", () => {
    expect(copyName("a".repeat(40))).toBe(`${"a".repeat(35)} copy`);
    expect(copyName("a".repeat(35))).toBe(`${"a".repeat(35)} copy`);
  });

  it("never cuts a surrogate pair in half", () => {
    const name = `${"a".repeat(34)}\u{1F0A1}`; // the pair straddles the 35th unit
    expect(copyName(name)).toBe(`${"a".repeat(34)} copy`);
  });
});

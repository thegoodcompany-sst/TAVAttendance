import { describe, expect, it } from "vitest";
import { deferQuiet } from "./lib/planner";

const sg = (h: number, m = 0) => Date.UTC(2027, 0, 7, h - 8, m);
describe("configurable quiet hours", () => {
  it("defaults to 22:00-07:00 with leftovers at 09:00", () => {
    expect(deferQuiet(sg(22, 10))).toBe(sg(33));
    expect(deferQuiet(sg(6, 59))).toBe(sg(9));
    expect(deferQuiet(sg(21, 59))).toBe(sg(21, 59));
  });
  it("respects a custom window", () => {
    const q = { quietStart: 23 * 60 + 30, quietEnd: 7 * 60 };
    expect(deferQuiet(sg(22, 10), q)).toBe(sg(22, 10));
    expect(deferQuiet(sg(23, 45), q)).toBe(sg(33));
  });
  it("is disabled when start equals end", () => {
    expect(deferQuiet(sg(23), { quietStart: 0, quietEnd: 0 })).toBe(sg(23));
  });
  it("handles a non-wrapping window and a late end", () => {
    const q = { quietStart: 60, quietEnd: 10 * 60 };
    expect(deferQuiet(sg(2), q)).toBe(sg(10));
    expect(deferQuiet(sg(0, 30), q)).toBe(sg(0, 30));
  });
});

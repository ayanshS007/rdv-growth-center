import { describe, expect, it } from "vitest";

import { addDays, allocateByWeight } from "./allocate";
import { createRng, deriveSeed } from "./random";

describe("allocateByWeight", () => {
  it("splits a total into whole parts that add up exactly", () => {
    expect(allocateByWeight(10, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(allocateByWeight(188_465, [29.7, 35.0, 49.4, 28.7, 45.8])).toEqual([29_679, 34_975, 49_365, 28_679, 45_767]);
    const parts = allocateByWeight(11_930, [1_720, 1_750, 3_430, 1_010, 680]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(11_930);
  });

  it("handles zero totals and zero weights", () => {
    expect(allocateByWeight(0, [0, 0])).toEqual([0, 0]);
    expect(allocateByWeight(0, [])).toEqual([]);
    expect(allocateByWeight(5, [0, 2, 0])).toEqual([0, 5, 0]);
    expect(() => allocateByWeight(5, [0, 0])).toThrow();
    expect(() => allocateByWeight(1.5, [1])).toThrow();
  });
});

describe("addDays", () => {
  it("does calendar arithmetic on ISO dates", () => {
    expect(addDays("2026-09-28", -56)).toBe("2026-08-03");
    expect(addDays("2026-09-30", 1)).toBe("2026-10-01");
  });
});

describe("seeded random", () => {
  it("repeats the same sequence for the same seed", () => {
    const a = createRng(42);
    const b = createRng(42);
    expect(Array.from({ length: 5 }, () => a.next())).toEqual(Array.from({ length: 5 }, () => b.next()));
  });

  it("gives each named stream its own seed", () => {
    expect(deriveSeed(1, "people")).not.toBe(deriveSeed(1, "checkins"));
    expect(deriveSeed(1, "people")).toBe(deriveSeed(1, "people"));
  });

  it("picks by weight and stays in range", () => {
    const rng = createRng(7);
    const counts = [0, 0, 0];
    for (let i = 0; i < 3_000; i++) counts[rng.weightedIndex([1, 0, 3])]++;
    expect(counts[1]).toBe(0);
    expect(counts[2]).toBeGreaterThan(counts[0] * 2);
    for (let i = 0; i < 100; i++) {
      const n = rng.int(3, 5);
      expect(n >= 3 && n <= 5).toBe(true);
    }
  });
});

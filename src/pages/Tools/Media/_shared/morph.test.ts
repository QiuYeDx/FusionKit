import { describe, expect, it } from "vitest";
import { geometry, retarget, steady } from "./morph";

const whole = [{ start: 0, end: 100 }];
const cut = [{ start: 0, end: 20 }, { start: 50, end: 100 }];

describe("timeline moves", () => {
  it("closes a removed stretch without moving what is before it", () => {
    const move = retarget(steady(whole), 1, cut);
    expect(move).toEqual([
      { start: 0, end: 20, from: 1, to: 1 }, { start: 20, end: 50, from: 1, to: 0 }, { start: 50, end: 100, from: 1, to: 1 },
    ]);
    expect([0, 0.5, 1].map(p => geometry(move, p).total)).toEqual([100, 85, 70]);
    expect([0, 0.5, 1].map(p => geometry(move, p).at(50))).toEqual([50, 35, 20]);
    expect(geometry(move, 0.5).at(10)).toBe(10);
  });

  it("turns round midway from where it is, with no jump", () => {
    const closing = retarget(steady(whole), 1, cut);
    const back = retarget(closing, 0.4, whole);
    for (const source of [0, 20, 35, 50, 99]) expect(geometry(back, 0).at(source)).toBeCloseTo(geometry(closing, 0.4).at(source));
    expect(geometry(back, 1).total).toBe(100);
  });

  it("keeps both ends of a kept middle and puts lost points at the seam", () => {
    const move = retarget(steady(whole), 1, [{ start: 30, end: 60 }]);
    expect(geometry(move, 1).at(30)).toBe(0);
    expect(geometry(move, 1).at(10)).toBe(0);
    expect(geometry(move, 1).at(80)).toBe(30);
    expect(geometry(move, 1).total).toBe(30);
  });

  it("does not move for a split", () => {
    const move = retarget(steady(whole), 1, [{ start: 0, end: 40 }, { start: 40, end: 100 }]);
    expect(move).toEqual([{ start: 0, end: 100, from: 1, to: 1 }]);
  });
});

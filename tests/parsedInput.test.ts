import { describe, expect, it } from "vitest";
import {
  parseStrictClampedFloat,
  parseStrictFloat,
  parseStrictHexColor,
  parseStrictInt,
} from "../src/utils/parsedInput";

describe("parsedInput strict parsers", () => {
  it("parses valid integers and rejects intermediate/invalid inputs", () => {
    expect(parseStrictInt("0")).toBe(0);
    expect(parseStrictInt("-0")).toBe(0);
    expect(parseStrictInt("42")).toBe(42);
    expect(parseStrictInt(" -120 ")).toBe(-120);
    expect(parseStrictInt("+7")).toBe(7);

    expect(parseStrictInt("")).toBeNull();
    expect(parseStrictInt("   ")).toBeNull();
    expect(parseStrictInt("-")).toBeNull();
    expect(parseStrictInt("+")).toBeNull();
    expect(parseStrictInt("1.5")).toBeNull();
    expect(parseStrictInt("0.")).toBeNull();
    expect(parseStrictInt("12abc")).toBeNull();
    expect(parseStrictInt("你好")).toBeNull();
  });

  it("parses valid floats and rejects incomplete/invalid inputs", () => {
    expect(parseStrictFloat("0")).toBe(0);
    expect(parseStrictFloat("-0")).toBe(0);
    expect(parseStrictFloat("3.14")).toBe(3.14);
    expect(parseStrictFloat("-0.25")).toBe(-0.25);
    expect(parseStrictFloat(".5")).toBe(0.5);
    expect(parseStrictFloat("1e-3")).toBe(0.001);

    expect(parseStrictFloat("")).toBeNull();
    expect(parseStrictFloat("-")).toBeNull();
    expect(parseStrictFloat(".")).toBeNull();
    expect(parseStrictFloat("0.")).toBeNull();
    expect(parseStrictFloat("-0.")).toBeNull();
    expect(parseStrictFloat("1e")).toBeNull();
    expect(parseStrictFloat("3.14px")).toBeNull();
    expect(parseStrictFloat("NaN")).toBeNull();
    expect(parseStrictFloat("Infinity")).toBeNull();
  });

  it("clamps valid floats within range and rejects invalid inputs", () => {
    expect(parseStrictClampedFloat("0.5", 0, 1)).toBe(0.5);
    expect(parseStrictClampedFloat("1.5", 0, 1)).toBe(1);
    expect(parseStrictClampedFloat("-0.2", 0, 1)).toBe(0);
    expect(parseStrictClampedFloat("", 0, 1)).toBeNull();
    expect(parseStrictClampedFloat("-", 0, 1)).toBeNull();
    expect(parseStrictClampedFloat("abc", 0, 1)).toBeNull();
  });

  it("parses 3-digit and 6-digit hex colors and rejects malformed values", () => {
    expect(parseStrictHexColor("#FFFFFF")).toEqual([1, 1, 1]);
    expect(parseStrictHexColor("000000")).toEqual([0, 0, 0]);
    expect(parseStrictHexColor("#f0a")).toEqual([1, 0, Number((170 / 255).toFixed(4))]);

    expect(parseStrictHexColor("")).toBeNull();
    expect(parseStrictHexColor("#")).toBeNull();
    expect(parseStrictHexColor("#12345")).toBeNull();
    expect(parseStrictHexColor("#GGGGGG")).toBeNull();
    expect(parseStrictHexColor("red")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { parseSizeChart, sizeChartToText } from "./size-chart";

describe("size chart text", () => {
  it("[CO-OS-001] parses a header and rows, and writes the same text back", () => {
    const parsed = parseSizeChart("Size, Chest\nM, 40\nL, 42\n");
    expect(parsed).toEqual({
      chart: {
        cols: ["Size", "Chest"],
        rows: [
          ["M", "40"],
          ["L", "42"],
        ],
      },
    });
    expect(sizeChartToText((parsed as any).chart)).toBe(
      "Size, Chest\nM, 40\nL, 42",
    );
    expect(sizeChartToText(null)).toBe("");
  });

  it("[CO-OS-002] says which row does not match the header, and refuses empty, wide, long or oversized charts", () => {
    expect(parseSizeChart("Size, Chest\nM")).toEqual({
      error: "Row 1 has 1 values but the header has 2.",
    });
    expect(parseSizeChart("  ")).toMatchObject({ error: expect.any(String) });
    expect(parseSizeChart("a,b,c,d,e,f,g,h,i")).toEqual({
      error: "Use at most 8 columns.",
    });
    expect(parseSizeChart(`a\n${Array(31).fill("x").join("\n")}`)).toEqual({
      error: "Use at most 30 rows.",
    });
    expect(parseSizeChart(`a\n${"x".repeat(41)}`)).toEqual({
      error: "Each value can have at most 40 characters.",
    });
  });
});

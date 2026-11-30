export interface SizeChart {
  cols: string[];
  rows: string[][];
}

const split = (line: string) => line.split(",").map((cell) => cell.trim());

/** The text box form of a size chart: one line per row, cells separated by commas, the first line is the header. */
export const sizeChartToText = (chart: SizeChart | null): string =>
  chart ? [chart.cols, ...chart.rows].map((r) => r.join(", ")).join("\n") : "";

/** Parses the text box. Returns an error sentence the user can act on instead of a chart when it does not fit. */
export function parseSizeChart(
  text: string,
): { chart: SizeChart } | { error: string } {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return { error: "Add a header line such as Size, Chest." };
  const cols = split(lines[0]);
  const rows = lines.slice(1).map(split);
  if (cols.length > 8) return { error: "Use at most 8 columns." };
  if (rows.length > 30) return { error: "Use at most 30 rows." };
  const bad = rows.findIndex((row) => row.length !== cols.length);
  if (bad >= 0) {
    return {
      error: `Row ${bad + 1} has ${rows[bad].length} values but the header has ${cols.length}.`,
    };
  }
  if ([...cols, ...rows.flat()].some((cell) => cell.length > 40)) {
    return { error: "Each value can have at most 40 characters." };
  }
  return { chart: { cols, rows } };
}

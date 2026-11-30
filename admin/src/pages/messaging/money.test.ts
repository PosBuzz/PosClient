import { describe, expect, it } from "vitest";
import {
  clockToMinutes,
  formatTaka,
  minutesToClock,
  newIdempotencyKey,
  poishaToTakaText,
  takaToPoisha,
} from "./money";

describe("messaging money and time", () => {
  it("[AD-SMS-001] formats poisha as taka and reads typed taka back to whole poisha", () => {
    expect(formatTaka(3125)).toBe("৳31.25");
    expect(formatTaka(-50)).toBe("-৳0.50");
    expect(poishaToTakaText(1250)).toBe("12.50");
    expect(takaToPoisha("31.25")).toBe(3125);
    expect(takaToPoisha("7")).toBe(700);
    expect(takaToPoisha("1.234")).toBeNull();
    expect(takaToPoisha("abc")).toBeNull();
    expect(takaToPoisha("")).toBeNull();
    expect(takaToPoisha("-5")).toBeNull();
    expect(takaToPoisha("-5", { allowNegative: true })).toBe(-500);
  });

  it("[AD-SMS-002] reads clock times as minutes after midnight, allowing 24:00 only as an end", () => {
    expect(minutesToClock(540)).toBe("09:00");
    expect(minutesToClock(1440)).toBe("24:00");
    expect(clockToMinutes("09:30")).toBe(570);
    expect(clockToMinutes("24:00")).toBeNull();
    expect(clockToMinutes("24:00", 1440)).toBe(1440);
    expect(clockToMinutes("9:75")).toBeNull();
    expect(clockToMinutes("nine")).toBeNull();
  });

  it("[AD-SMS-003] every submit of a money form gets its own idempotency key", () => {
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
  });
});

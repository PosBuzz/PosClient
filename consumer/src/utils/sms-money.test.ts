import { describe, expect, it } from "vitest";
import {
  formatPoisha,
  formatPoishaSigned,
  poishaToTakaInput,
  takaToPoisha,
} from "./sms-money";

describe("SMS money", () => {
  it("[CO-SMS-001] formats whole poisha as taka with two decimals, thousands and a sign in front", () => {
    expect(formatPoisha(3125)).toBe("৳31.25");
    expect(formatPoisha(123456)).toBe("৳1,234.56");
    expect(formatPoisha(5)).toBe("৳0.05");
    expect(formatPoisha(-500)).toBe("-৳5.00");
    expect(formatPoisha(null)).toBe("৳0.00");
    expect(formatPoishaSigned(50000)).toBe("+৳500.00");
    expect(formatPoishaSigned(-75)).toBe("-৳0.75");
    expect(formatPoishaSigned(0)).toBe("৳0.00");
  });

  it("[CO-SMS-002] reads typed taka to poisha and refuses anything that is not a plain amount", () => {
    expect(takaToPoisha("100")).toBe(10000);
    expect(takaToPoisha("12.5")).toBe(1250);
    expect(takaToPoisha(" 0.05 ")).toBe(5);
    expect(takaToPoisha(7)).toBe(700);
    expect(takaToPoisha("1.234")).toBeNull();
    expect(takaToPoisha("-3")).toBeNull();
    expect(takaToPoisha("abc")).toBeNull();
    expect(takaToPoisha("")).toBeNull();
    expect(takaToPoisha(undefined)).toBeNull();
    expect(takaToPoisha("9".repeat(20))).toBeNull();
  });

  it("[CO-SMS-003] shows poisha as a taka input value without trailing zeros", () => {
    expect(poishaToTakaInput(10000)).toBe("100");
    expect(poishaToTakaInput(1250)).toBe("12.5");
    expect(poishaToTakaInput(5)).toBe("0.05");
    expect(poishaToTakaInput(0)).toBe("0");
  });
});

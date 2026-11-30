import { describe, expect, it } from "vitest";
import { countSegments } from "./sms-segments";

// The same cases as backend/src/sms/sms-segments.spec.ts: the editor and the server must agree.
describe("SMS segment counter", () => {
  it("[CO-SMS-004] plain English fits one part up to 160 characters, then 153 per part", () => {
    expect(countSegments("a".repeat(160))).toEqual({
      encoding: "GSM-7",
      units: 160,
      segments: 1,
      perSegment: 160,
    });
    expect(countSegments("a".repeat(161)).segments).toBe(2);
    expect(countSegments("a".repeat(306)).segments).toBe(2);
    expect(countSegments("a".repeat(307)).segments).toBe(3);
    expect(countSegments("a".repeat(161)).perSegment).toBe(153);
    expect(countSegments("")).toMatchObject({ segments: 1, units: 0 });
  });

  it("[CO-SMS-005] GSM-7 escape characters take two places", () => {
    expect(countSegments("{}").units).toBe(4);
    expect(countSegments("€".repeat(80)).segments).toBe(1);
    expect(countSegments("€".repeat(81)).segments).toBe(2);
  });

  it("[CO-SMS-006] one Bangla letter or an emoji switches the whole message to UCS-2: 70 then 67 per part", () => {
    expect(countSegments("আপনার অর্ডার").encoding).toBe("UCS-2");
    expect(countSegments("a".repeat(69) + "ক")).toMatchObject({
      encoding: "UCS-2",
      segments: 1,
    });
    expect(countSegments("a".repeat(70) + "ক").segments).toBe(2);
    expect(countSegments("ক".repeat(134)).segments).toBe(2);
    expect(countSegments("ক".repeat(135)).segments).toBe(3);
    expect(countSegments("ক".repeat(71)).perSegment).toBe(67);
    expect(countSegments("😀")).toMatchObject({ encoding: "UCS-2", units: 2 });
    expect(countSegments("😀".repeat(36)).segments).toBe(2);
  });
});

/**
 * SMS segment counter for the Send SMS editor. A port of backend/src/sms/sms-segments.ts (docs/online-store/PLAN.md
 * section 22.4); the two must give the same answer for every text (sms-segments.test.ts holds the shared cases). The
 * server's quote is the price the shop is charged for; this counter only makes the editor respond while typing.
 *
 * - GSM-7: 160 characters in one segment, 153 per segment when longer. `^ { } \ [ ] ~ | €` and form feed take two places.
 * - UCS-2 (any other character, one Bangla letter or an emoji is enough): 70 / 67 per segment. Emoji take two UTF-16 units.
 */
export type SmsEncoding = "GSM-7" | "UCS-2";

export interface SegmentCount {
  encoding: SmsEncoding;
  units: number;
  segments: number;
  perSegment: number;
}

const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXTENDED = "\f^{}\\[~]|€";

const BASIC = new Set([...GSM_BASIC]);
const EXTENDED = new Set([...GSM_EXTENDED]);

function build(
  encoding: SmsEncoding,
  units: number,
  single: number,
  multi: number,
): SegmentCount {
  if (units <= single) {
    return { encoding, units, segments: 1, perSegment: single };
  }
  return {
    encoding,
    units,
    segments: Math.ceil(units / multi),
    perSegment: multi,
  };
}

export function countSegments(text: string): SegmentCount {
  let septets = 0;
  for (const char of text) {
    if (BASIC.has(char)) septets += 1;
    else if (EXTENDED.has(char)) septets += 2;
    else return build("UCS-2", text.length, 70, 67);
  }
  return build("GSM-7", septets, 160, 153);
}

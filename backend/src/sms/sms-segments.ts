/**
 * How many SMS segments a text takes (docs/online-store/PLAN.md section 22.4).
 *
 * - GSM-7 (plain English text): 160 characters in one segment, 153 per segment when the text needs more than one. A few
 *   characters (`^ { } \ [ ] ~ | €` and form feed) take two places because they travel as an escape pair.
 * - UCS-2 (any character outside GSM-7, such as one Bangla letter or an emoji): 70 characters in one segment, 67 per
 *   segment when longer. Characters outside the Basic Multilingual Plane (emoji) take two UTF-16 units.
 *
 * One Bangla character or emoji switches the WHOLE message to UCS-2. MiMSMS reports the real `sms_Count` it billed, and
 * that number is what shops are charged; this function is the estimate used to reserve credit and to show a cost preview.
 */

export type SmsEncoding = 'GSM-7' | 'UCS-2';

export interface SegmentCount {
  encoding: SmsEncoding;
  /** Places used: GSM-7 septets (escape characters count 2) or UTF-16 units */
  units: number;
  segments: number;
  /** Capacity of one segment of this message (the single-segment size when it fits in one, else the concatenated size) */
  perSegment: number;
}

const GSM_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXTENDED = '\f^{}\\[~]|€';

const BASIC = new Set([...GSM_BASIC]);
const EXTENDED = new Set([...GSM_EXTENDED]);

export function countSegments(text: string): SegmentCount {
  let septets = 0;
  let gsm = true;
  for (const char of text) {
    if (BASIC.has(char)) septets += 1;
    else if (EXTENDED.has(char)) septets += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) {
    return build('GSM-7', septets, 160, 153);
  }
  // `text.length` counts UTF-16 units, which is what UCS-2 billing counts (an emoji is two)
  return build('UCS-2', text.length, 70, 67);
}

function build(
  encoding: SmsEncoding,
  units: number,
  single: number,
  multi: number,
): SegmentCount {
  if (units <= single) {
    // An empty text still needs one segment on the wire
    return { encoding, units, segments: 1, perSegment: single };
  }
  return {
    encoding,
    units,
    segments: Math.ceil(units / multi),
    perSegment: multi,
  };
}

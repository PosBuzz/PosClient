/**
 * Pure rules of PLAN section 22.4 (Bangladesh compliance), kept apart from the database so each can be tested alone.
 */

/** A promotional message may carry this many per customer per week unless the shop sets another (PLAN 27.4 Q12b) */
export const DEFAULT_PROMO_CAP_PER_WEEK = 2;
/** The cap counts promotional messages in the last 7 days (a rolling week) */
export const PROMO_CAP_WINDOW_MS = 7 * 24 * 3600 * 1000;

const BANGLA = /[ঀ-৿]/g;
const LATIN = /[A-Za-z]/g;
const URL_LIKE = /(https?:\/\/\S+|www\.\S+)/gi;
const HAS_DIGIT_TOKEN = /\S*\d\S*/g;

export type ContentWarningCode = 'english_promotional';

export interface ContentWarning {
  code: ContentWarningCode;
  message: string;
}

/**
 * BTRC wants promotional SMS in Bangla, with English only for brand names, codes and URLs. A text whose letters are mostly
 * English (once URLs and tokens with digits, such as codes, are set aside) earns a warning. It is advice for the editor, not a
 * block: a short English brand line is fine.
 */
export function analyzeContent(body: string): ContentWarning[] {
  const prose = body.replace(URL_LIKE, ' ').replace(HAS_DIGIT_TOKEN, ' ');
  const bangla = (prose.match(BANGLA) ?? []).length;
  const latin = (prose.match(LATIN) ?? []).length;
  if (latin > bangla && latin >= 8) {
    return [
      {
        code: 'english_promotional',
        message:
          'Promotional SMS should be written in Bangla; English is allowed for brand names, codes and links.',
      },
    ];
  }
  return [];
}

export interface BannedKeyword {
  keyword: string;
  category: string;
}

const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The first banned keyword the text contains, or null. English keywords match whole words (so "casino" does not match
 * inside another word); Bangla keywords match as text, because Bangla words attach endings to the stem.
 */
export function findBannedKeyword(
  body: string,
  keywords: readonly BannedKeyword[],
): BannedKeyword | null {
  const text = body.toLowerCase();
  for (const entry of keywords) {
    const keyword = entry.keyword.trim().toLowerCase();
    if (!keyword) continue;
    const latin = /^[\x20-\x7e]+$/.test(keyword);
    const hit = latin
      ? new RegExp(`(^|[^a-z0-9])${escapeRegex(keyword)}($|[^a-z0-9])`).test(
          text,
        )
      : text.includes(keyword);
    if (hit) return entry;
  }
  return null;
}

/** Dhaka is UTC+6 all year (no daylight saving) */
const DHAKA_OFFSET_MINUTES = 6 * 60;

export interface SendingWindow {
  enabled: boolean;
  /** Minutes after midnight, Dhaka time */
  startMinute: number;
  endMinute: number;
}

/**
 * How long a promotional message must wait before the platform sending window is open. 0 when the window is off or open
 * now. The window may not wrap past midnight (start < end).
 */
export function msUntilWindowOpens(now: Date, window: SendingWindow): number {
  if (!window.enabled) return 0;
  const minuteOfDay =
    (((Math.floor(now.getTime() / 60_000) + DHAKA_OFFSET_MINUTES) % 1440) +
      1440) %
    1440;
  if (minuteOfDay >= window.startMinute && minuteOfDay < window.endMinute) {
    return 0;
  }
  const minutesToWait =
    minuteOfDay < window.startMinute
      ? window.startMinute - minuteOfDay
      : 1440 - minuteOfDay + window.startMinute;
  const secondsPast = Math.floor(now.getTime() / 1000) % 60;
  return Math.max(minutesToWait * 60_000 - secondsPast * 1000, 1000);
}

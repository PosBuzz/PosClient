/** Money and time helpers for the Messaging screens. The server speaks whole poisha and minutes after midnight (Dhaka). */

const TAKA = /^(-?)(\d{1,9})(?:\.(\d{1,2}))?$/;

/** 3125 -> "৳31.25"; -50 -> "-৳0.50" */
export function formatTaka(poisha: number): string {
  const sign = poisha < 0 ? "-" : "";
  const abs = Math.abs(poisha);
  return `${sign}৳${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** 3125 -> "31.25" (no symbol, for form fields) */
export function poishaToTakaText(poisha: number): string {
  return formatTaka(poisha).replace("৳", "");
}

/**
 * "31.25" -> 3125. Whole poisha only: more than two decimals, letters or an empty field return null, so a float never
 * reaches the API. A minus sign is accepted only when `allowNegative` is true.
 */
export function takaToPoisha(
  text: string,
  options: { allowNegative?: boolean } = {},
): number | null {
  const match = TAKA.exec(text.trim());
  if (!match) return null;
  const [, sign, whole, fraction = ""] = match;
  if (sign && !options.allowNegative) return null;
  const poisha = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return sign ? -poisha : poisha;
}

/** 540 -> "09:00"; 1440 -> "24:00" */
export function minutesToClock(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return `${String(hours).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** "09:00" -> 540. Null when it is not HH:MM or is past `max` minutes (the end of a window may be 24:00 = 1440). */
export function clockToMinutes(text: string, max = 1439): number | null {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(text.trim());
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes <= max ? minutes : null;
}

/** A fresh key for one submit of a money form: a repeated request (double click, retry) credits once. */
export function newIdempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}

/** SMS money is whole poisha (100 poisha = ৳1), the same unit the server stores. */

/** 3125 -> "৳31.25"; 123456 -> "৳1,234.56"; negative amounts keep their sign in front: "-৳5.00". */
export function formatPoisha(poisha: number | null | undefined): string {
  const value = Math.round(Number(poisha) || 0);
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  const taka = Math.floor(abs / 100).toLocaleString("en-US");
  return `${sign}৳${taka}.${String(abs % 100).padStart(2, "0")}`;
}

/** A signed amount for the statement: "+৳500.00" / "-৳0.75". Zero has no sign. */
export function formatPoishaSigned(poisha: number): string {
  return poisha > 0 ? `+${formatPoisha(poisha)}` : formatPoisha(poisha);
}

/**
 * Taka typed by a person ("100", "12.5", "12.50") to whole poisha. Returns null for anything that is not a plain
 * non-negative amount with at most two decimals, so the form can show an error instead of sending a wrong number.
 */
export function takaToPoisha(input: string | number | null | undefined) {
  const text = String(input ?? "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const poisha = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(poisha) ? poisha : null;
}

/** 10000 -> "100" ; 1250 -> "12.5" (for an input box showing taka) */
export function poishaToTakaInput(poisha: number): string {
  const text = (poisha / 100).toFixed(2);
  return text.replace(/\.?0+$/, "");
}

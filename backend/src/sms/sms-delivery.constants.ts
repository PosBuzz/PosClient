/** MiMSMS makes a delivery report available about 5 minutes after sending (PLAN 22.1) */
export const DLR_FIRST_DELAY_MS = 5 * 60_000;
/** Polling goes on for up to 48 hours after sending, with growing gaps (PLAN 22.1) */
export const DLR_WINDOW_MS = 48 * 3600_000;
/** The longest gap between two polls of one message */
export const DLR_MAX_GAP_MS = 6 * 3600_000;
/**
 * A message in UNKNOWN that MiMSMS never gave a tracking id for cannot be checked (the delivery-report call needs one). Its
 * reservation is held this long, then released and the message ends as FAILED, "not confirmed": we cannot tell whether it
 * was sent, and the shop is not charged for something nobody can prove.
 */
export const UNCONFIRMED_RELEASE_MS = 24 * 3600_000;
/** A message in SENDING for longer than this belongs to a worker that died: it becomes UNKNOWN */
export const SENDING_STALE_MS = 10 * 60_000;

/** Gap before the next poll after `attempts` polls so far: 5 min, 10, 20, 40 ... up to 6 hours */
export function nextPollGapMs(attempts: number): number {
  return Math.min(
    DLR_FIRST_DELAY_MS * 2 ** Math.max(attempts, 0),
    DLR_MAX_GAP_MS,
  );
}

import {
  DLR_FIRST_DELAY_MS,
  DLR_MAX_GAP_MS,
  nextPollGapMs,
} from './sms-delivery.constants';

describe('delivery report polling gaps (PLAN 22.1)', () => {
  it('[BE-SMS-310] the gap starts at 5 minutes, doubles each poll and stops at 6 hours', () => {
    expect(nextPollGapMs(0)).toBe(DLR_FIRST_DELAY_MS);
    expect(nextPollGapMs(1)).toBe(10 * 60_000);
    expect(nextPollGapMs(2)).toBe(20 * 60_000);
    expect(nextPollGapMs(3)).toBe(40 * 60_000);
    expect(nextPollGapMs(30)).toBe(DLR_MAX_GAP_MS);
  });

  it('[BE-SMS-311] a negative count is treated as the first poll', () => {
    expect(nextPollGapMs(-4)).toBe(DLR_FIRST_DELAY_MS);
  });
});

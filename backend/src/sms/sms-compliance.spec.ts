import {
  DEFAULT_PROMO_CAP_PER_WEEK,
  PROMO_CAP_WINDOW_MS,
  analyzeContent,
  findBannedKeyword,
  msUntilWindowOpens,
} from './sms-compliance';

describe('SMS compliance rules (PLAN 22.4)', () => {
  it('[BE-SMS-300] the platform default is 2 promotional messages per customer over a rolling week', () => {
    expect(DEFAULT_PROMO_CAP_PER_WEEK).toBe(2);
    expect(PROMO_CAP_WINDOW_MS).toBe(7 * 24 * 3600 * 1000);
  });

  it('[BE-SMS-301] Bangla promotional text passes; mostly English prose earns a warning; links, codes and short brand lines do not', () => {
    expect(analyzeContent('আপনার জন্য বিশেষ ছাড় PosBuzz এ')).toEqual([]);
    expect(analyzeContent('Big sale this weekend for all members')).toEqual([
      expect.objectContaining({ code: 'english_promotional' }),
    ]);
    expect(analyzeContent('Shop now https://example.com/sale-today')).toEqual(
      [],
    );
    expect(analyzeContent('Code SAVE20 ব্যবহার করুন')).toEqual([]);
    expect(analyzeContent('Hello')).toEqual([]);
    expect(analyzeContent('')).toEqual([]);
  });

  it('[BE-SMS-302] English banned words match whole words in any case; Bangla ones match inside words; empty entries are ignored', () => {
    const list = [
      { keyword: ' ', category: 'x' },
      { keyword: 'casino', category: 'gambling' },
      { keyword: 'জুয়া', category: 'gambling' },
      { keyword: 'a+b', category: 'regex' },
    ];
    expect(findBannedKeyword('Visit CASINO today', list)?.category).toBe(
      'gambling',
    );
    expect(findBannedKeyword('casino!', list)).toBe(list[1]);
    expect(findBannedKeyword('casinos', list)).toBeNull();
    expect(findBannedKeyword('xcasino', list)).toBeNull();
    expect(findBannedKeyword('জুয়াড়ি', list)).toBe(list[2]);
    expect(findBannedKeyword('try a+b now', list)).toBe(list[3]);
    expect(findBannedKeyword('nothing here', list)).toBeNull();
    expect(findBannedKeyword('anything', [])).toBeNull();
  });

  describe('sending window (Dhaka, UTC+6)', () => {
    const window = { enabled: true, startMinute: 540, endMinute: 1200 };
    // 09:00 Dhaka is 03:00 UTC
    const at = (hhmmss: string) => new Date(`2026-11-30T${hhmmss}Z`);

    it('[BE-SMS-303] a window that is off never waits', () => {
      expect(
        msUntilWindowOpens(at('00:00:00'), { ...window, enabled: false }),
      ).toBe(0);
    });

    it('[BE-SMS-304] inside the window there is no wait; the end is exclusive', () => {
      expect(msUntilWindowOpens(at('03:00:00'), window)).toBe(0);
      expect(msUntilWindowOpens(at('10:00:00'), window)).toBe(0);
      // 20:00 Dhaka = 14:00 UTC is the end
      expect(msUntilWindowOpens(at('14:00:00'), window)).toBeGreaterThan(0);
    });

    it('[BE-SMS-305] before opening it waits until the start; after closing it waits until tomorrow’s start', () => {
      // 08:30 Dhaka (02:30 UTC): 30 minutes
      expect(msUntilWindowOpens(at('02:30:00'), window)).toBe(30 * 60_000);
      // seconds already gone are not waited again
      expect(msUntilWindowOpens(at('02:30:20'), window)).toBe(
        30 * 60_000 - 20_000,
      );
      // 21:00 Dhaka (15:00 UTC): 12 hours to 09:00
      expect(msUntilWindowOpens(at('15:00:00'), window)).toBe(12 * 3600_000);
    });

    it('[BE-SMS-306] the wait is never less than a second', () => {
      expect(
        msUntilWindowOpens(at('02:59:59'), { ...window, startMinute: 540 }),
      ).toBe(1000);
    });

    it('[BE-SMS-307] the Dhaka clock wraps past midnight UTC', () => {
      // 23:00 UTC = 05:00 Dhaka next day: 4 hours to 09:00
      expect(msUntilWindowOpens(at('23:00:00'), window)).toBe(4 * 3600_000);
    });
  });
});

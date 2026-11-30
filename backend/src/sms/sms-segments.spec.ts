import { countSegments } from './sms-segments';

describe('SMS segment counter', () => {
  it('[BE-SMS-001] plain English fits one segment up to 160 characters, then 153 per segment', () => {
    expect(countSegments('a'.repeat(160))).toEqual({
      encoding: 'GSM-7',
      units: 160,
      segments: 1,
      perSegment: 160,
    });
    expect(countSegments('a'.repeat(161)).segments).toBe(2);
    expect(countSegments('a'.repeat(306)).segments).toBe(2);
    expect(countSegments('a'.repeat(307)).segments).toBe(3);
    expect(countSegments('a'.repeat(161)).perSegment).toBe(153);
  });

  it('[BE-SMS-002] an empty text still takes one segment', () => {
    expect(countSegments('')).toMatchObject({ segments: 1, units: 0 });
  });

  it('[BE-SMS-003] GSM-7 escape characters count two places', () => {
    expect(countSegments('{}').units).toBe(4);
    expect(countSegments('€').units).toBe(2);
    // 80 euro signs are 160 places: exactly one segment; 81 are 162: two
    expect(countSegments('€'.repeat(80)).segments).toBe(1);
    expect(countSegments('€'.repeat(81)).segments).toBe(2);
  });

  it('[BE-SMS-004] one Bangla letter switches the whole message to UCS-2: 70 per segment, then 67', () => {
    const bangla = 'আপনার অর্ডার';
    expect(countSegments(bangla).encoding).toBe('UCS-2');
    expect(countSegments('a'.repeat(69) + 'ক')).toMatchObject({
      encoding: 'UCS-2',
      segments: 1,
    });
    expect(countSegments('a'.repeat(70) + 'ক').segments).toBe(2);
    expect(countSegments('ক'.repeat(134)).segments).toBe(2);
    expect(countSegments('ক'.repeat(135)).segments).toBe(3);
    expect(countSegments('ক'.repeat(71)).perSegment).toBe(67);
  });

  it('[BE-SMS-005] an emoji is two UTF-16 units and forces UCS-2', () => {
    expect(countSegments('😀')).toMatchObject({ encoding: 'UCS-2', units: 2 });
    expect(countSegments('😀'.repeat(36)).segments).toBe(2);
  });
});

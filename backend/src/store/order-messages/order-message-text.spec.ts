import {
  itemsText,
  paidEmail,
  paidSms,
  placedEmail,
  placedSms,
  SMS_ITEMS_MAX,
  takaText,
} from './order-message-text';
import { countSegments } from '../../sms/sms-segments';

const lines = [
  { name: 'Red shirt', quantity: 2 },
  { name: 'Cap', quantity: 1 },
];

describe('order message text', () => {
  it('[BE-OMSG-001] money is written Tk 1,234.50 with two decimals, so the SMS stays in plain GSM characters', () => {
    expect(takaText(1234.5)).toBe('Tk 1,234.50');
    expect(takaText('80')).toBe('Tk 80.00');
    expect(takaText(0)).toBe('Tk 0.00');
  });

  it('[BE-OMSG-002] the item list reads "2 x Red shirt, 1 x Cap" and is shortened with "+N more" instead of growing the SMS', () => {
    expect(itemsText(lines)).toBe('2 x Red shirt, 1 x Cap');
    const many = Array.from({ length: 30 }, (_, i) => ({
      name: `Product number ${i}`,
      quantity: 1,
    }));
    const text = itemsText(many);
    expect(text.length).toBeLessThanOrEqual(SMS_ITEMS_MAX);
    expect(text).toMatch(/, \+\d+ more$/);
    expect(text.startsWith('1 x Product number 0, 1 x Product number 1')).toBe(
      true,
    );
    // one very long name is cut, and the others are still counted
    const cut = itemsText([{ name: 'x'.repeat(300), quantity: 1 }, ...lines]);
    expect(cut.length).toBeLessThanOrEqual(SMS_ITEMS_MAX + 15);
    expect(cut).toContain('...');
    expect(cut).toMatch(/\+2 more$/);
  });

  it('[BE-OMSG-003] the cash on delivery SMS names the order, the items, the total and the amount to pay on delivery, in one part for an ordinary order', () => {
    const text = placedSms({
      shop: 'Flamingo',
      number: 'W-1042',
      lines,
      total: 1850,
      payOnDelivery: 1850,
    });
    expect(text).toBe(
      'Flamingo: order W-1042 received. 2 x Red shirt, 1 x Cap. Total Tk 1,850.00. Pay Tk 1,850.00 on delivery.',
    );
    expect(countSegments(text).segments).toBe(1);
  });

  it('[BE-OMSG-004] the payment SMS names the amount, the reference and what is still due; a part payment says so', () => {
    expect(
      paidSms({
        shop: 'Flamingo',
        number: 'W-1042',
        amount: 1850,
        reference: 'SSLCommerz BNK123',
        due: 0,
      }),
    ).toBe(
      'Flamingo: Tk 1,850.00 received for order W-1042. Ref SSLCommerz BNK123. Paid in full. Thank you.',
    );
    const part = paidSms({
      shop: 'Flamingo',
      number: 'W-1042',
      amount: 400,
      reference: null,
      due: 600,
    });
    expect(part).toContain('Still due Tk 600.00');
    expect(part).not.toContain('Ref ');
  });

  it('[BE-OMSG-005] the emails carry the same facts: subject with the shop and order, items, total, what to pay, and the transaction', () => {
    const placed = placedEmail({
      shop: 'Flamingo',
      number: 'W-1042',
      lines,
      total: 1850,
      payOnDelivery: 1850,
    });
    expect(placed.subject).toBe('Flamingo: we received your order W-1042');
    expect(placed.paragraphs).toEqual(
      expect.arrayContaining([
        '2 x Red shirt',
        '1 x Cap',
        'Total: Tk 1,850.00',
        'Please pay Tk 1,850.00 to the courier when your order arrives.',
      ]),
    );
    const paid = paidEmail({
      shop: 'Flamingo',
      number: 'W-1042',
      amount: 1850,
      reference: 'BNK123',
      due: 0,
    });
    expect(paid.subject).toBe('Flamingo: payment received for order W-1042');
    expect(paid.paragraphs).toEqual(
      expect.arrayContaining([
        'Transaction: BNK123',
        'Your order is paid in full. Thank you.',
      ]),
    );
  });
});

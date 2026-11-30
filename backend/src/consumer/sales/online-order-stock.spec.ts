import { desiredStockState, HOLDING_STATUSES } from './online-order-stock';

describe('online order stock state', () => {
  const expired = new Date('2026-01-01T00:00:00Z');

  it('[BE-OSTK-050] {desiredStockState} Pending to Ready hold, Out for delivery and Delivered are out, Cancelled and Returned hold nothing', () => {
    for (const status of ['PENDING', 'CONFIRMED', 'PROCESSING', 'READY']) {
      expect(desiredStockState(status, null)).toBe('HELD');
    }
    for (const status of ['OUT_FOR_DELIVERY', 'DELIVERED']) {
      expect(desiredStockState(status, null)).toBe('OUT');
    }
    for (const status of ['CANCELLED', 'RETURNED']) {
      expect(desiredStockState(status, null)).toBe('NONE');
    }
  });

  it('[BE-OSTK-051] {desiredStockState} an expired hold holds nothing, whatever the status says about going out; an unknown status holds', () => {
    expect(desiredStockState('PENDING', expired)).toBe('NONE');
    expect(desiredStockState('READY', expired)).toBe('NONE');
    expect(desiredStockState('OUT_FOR_DELIVERY', expired)).toBe('OUT');
    expect(desiredStockState('CANCELLED', expired)).toBe('NONE');
    expect(desiredStockState(null, null)).toBe('HELD');
    expect(desiredStockState(undefined, null)).toBe('HELD');
  });

  it('[BE-OSTK-052] the holding statuses are the four before Out for delivery', () => {
    expect([...HOLDING_STATUSES]).toEqual([
      'PENDING',
      'CONFIRMED',
      'PROCESSING',
      'READY',
    ]);
  });
});

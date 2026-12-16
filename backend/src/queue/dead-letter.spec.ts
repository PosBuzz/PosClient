import { UnrecoverableError } from 'bullmq';
import { deadLetterKey, deadLetterRecord, isFinalFailure } from './dead-letter';

describe('dead-letter helpers', () => {
  it('[BE-QUE-010] a failure is final when attempts are used up, not before', () => {
    const error = new Error('boom');
    expect(
      isFinalFailure({ attemptsMade: 1, opts: { attempts: 3 } }, error),
    ).toBe(false);
    expect(
      isFinalFailure({ attemptsMade: 3, opts: { attempts: 3 } }, error),
    ).toBe(true);
    expect(isFinalFailure({ attemptsMade: 1, opts: {} }, error)).toBe(true);
  });

  it('[BE-QUE-011] an UnrecoverableError is final on the first attempt', () => {
    expect(
      isFinalFailure(
        { attemptsMade: 1, opts: { attempts: 5 } },
        new UnrecoverableError('never retry'),
      ),
    ).toBe(true);
  });

  it('[BE-QUE-012] the dead-letter record keeps what is needed to find and replay the job', () => {
    const now = new Date('2026-11-30T00:00:00.000Z');
    expect(
      deadLetterRecord(
        'sms.transactional',
        { id: '9', name: 'send', data: { to: 'x' }, attemptsMade: 5 },
        new Error('x'.repeat(2000)),
        now,
      ),
    ).toEqual({
      queue: 'sms.transactional',
      job_id: '9',
      job_name: 'send',
      attempts_made: 5,
      failed_reason: 'x'.repeat(1000),
      failed_at: '2026-11-30T00:00:00.000Z',
      data: { to: 'x' },
    });
    expect(
      deadLetterRecord(
        'dlr.poll',
        { id: undefined, name: 'poll', data: {}, attemptsMade: 1 },
        new Error('y'),
      ).job_id,
    ).toBeNull();
  });

  it('[BE-QUE-013] one dead-letter key per failed job', () => {
    expect(deadLetterKey('dlr.poll', '7')).toBe('dead:dlr.poll:7');
    expect(deadLetterKey('dlr.poll', undefined)).toBe('dead:dlr.poll:unknown');
  });
});

import { SmsRoute } from '@prisma/client';
import { SmsTransactionType } from './sms.types';

export const SMS_ROUTES: readonly SmsRoute[] = [
  'MASKED_TRANSACTIONAL',
  'MASKED_PROMOTIONAL',
  'NONMASKED_TRANSACTIONAL',
  'NONMASKED_PROMOTIONAL',
];

/**
 * The price route of a message. The type (`T` or `P`) comes from what the message is, never from the user (PLAN section
 * 22.4): marketing text on the transactional route puts the master account at risk for every shop.
 */
export function routeFor(
  masked: boolean,
  transactionType: SmsTransactionType,
): SmsRoute {
  const kind = transactionType === 'T' ? 'TRANSACTIONAL' : 'PROMOTIONAL';
  return `${masked ? 'MASKED' : 'NONMASKED'}_${kind}` as SmsRoute;
}

/** Queue of a transaction type: transactional traffic is always on its own, higher-priority queue (PLAN section 20.2) */
export function queueFor(
  transactionType: SmsTransactionType,
): 'sms.transactional' | 'sms.promotional' {
  return transactionType === 'T' ? 'sms.transactional' : 'sms.promotional';
}

/** Whole poisha as taka text for messages, for example 3125 -> "৳31.25" */
export function formatTaka(poisha: number): string {
  const sign = poisha < 0 ? '-' : '';
  const abs = Math.abs(poisha);
  return `${sign}৳${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** The largest amount one balance can hold (Int column), with room to spare */
export const MAX_BALANCE_POISHA = 2_000_000_000;

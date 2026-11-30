import { countSegments } from '../sms-segments';
import {
  SMS_MAX_BATCH,
  SmsBalance,
  SmsBatchResult,
  SmsDeliveryReport,
  SmsProvider,
  SmsSendError,
  SmsSendRequest,
  SmsTransactionType,
} from '../sms.types';

export interface SentSms {
  trxnId: string;
  trackingId: string;
  to: string;
  senderId: string;
  transactionType: SmsTransactionType;
  message: string;
  smsCount: number;
  langType: 'English' | 'Unicode';
  /** `one`, `many` or `personalised`: which MiMSMS call it stands for */
  call: 'one' | 'many' | 'personalised';
}

const BD_MOBILE = /^8801[3-9]\d{8}$/;

/**
 * A provider that keeps messages in an array and does no network. It is the MiMSMS mock of docs/online-store/PLAN.md
 * section 27.2: the default for development and tests (SMS_PROVIDER=mock), and what unit and integration tests inject.
 * It bills like MiMSMS does (segments from the same counter) so credit tests see realistic `sms_Count` values, and it can
 * be told to fail in each way the real API can.
 */
export class InMemorySmsProvider implements SmsProvider {
  readonly name = 'mock';
  readonly sent: SentSms[] = [];
  /** Balance this fake reports, in poisha */
  balancePoisha = 100_000_00;
  balanceExpiresAt: Date | null = null;
  /** Delivery state `deliveryReport` answers for every tracking id, unless `deliveries` has one for it */
  defaultDelivery: SmsDeliveryReport = {
    state: 'DELIVERED',
    detail: 'Delivered',
  };
  readonly deliveries = new Map<string, SmsDeliveryReport>();
  /**
   * Make the next call fail this way, once (or always with `failAlways`). `unknownAfterSend` records the message and
   * then fails with `unknown`, the way a real timeout can after MiMSMS accepted the call.
   */
  failNext?: SmsSendError;
  failAlways = false;
  unknownAfterSend = false;
  /** Segments billed per message, to imitate MiMSMS counting differently from our estimate */
  smsCountOverride?: number;
  private counter = 0;

  sendOne(request: SmsSendRequest): Promise<SmsBatchResult> {
    return this.run(request.senderId, request.transactionType, 'one', [
      { to: request.to, message: request.message },
    ]);
  }

  sendOneToMany(request: {
    senderId: string;
    transactionType: SmsTransactionType;
    to: string[];
    message: string;
  }): Promise<SmsBatchResult> {
    return this.run(
      request.senderId,
      request.transactionType,
      'many',
      request.to.map((to) => ({ to, message: request.message })),
    );
  }

  sendPersonalised(request: {
    senderId: string;
    transactionType: SmsTransactionType;
    items: { to: string; message: string }[];
  }): Promise<SmsBatchResult> {
    return this.run(
      request.senderId,
      request.transactionType,
      'personalised',
      request.items,
    );
  }

  balance(): Promise<SmsBalance> {
    const failure = this.takeFailure();
    if (failure) return Promise.reject(failure);
    return Promise.resolve({
      balancePoisha: this.balancePoisha,
      expiresAt: this.balanceExpiresAt,
    });
  }

  deliveryReport(_to: string, trackingId: string): Promise<SmsDeliveryReport> {
    const failure = this.takeFailure();
    if (failure) return Promise.reject(failure);
    return Promise.resolve(
      this.deliveries.get(trackingId) ?? this.defaultDelivery,
    );
  }

  /** The newest message to `to` */
  lastTo(to: string): SentSms | undefined {
    return [...this.sent].reverse().find((sms) => sms.to === to);
  }

  reset(): void {
    this.sent.length = 0;
    this.deliveries.clear();
    this.failNext = undefined;
    this.failAlways = false;
    this.unknownAfterSend = false;
    this.smsCountOverride = undefined;
    this.counter = 0;
    this.balancePoisha = 100_000_00;
    this.balanceExpiresAt = null;
  }

  private takeFailure(): SmsSendError | undefined {
    const failure = this.failNext;
    if (!this.failAlways) this.failNext = undefined;
    return failure;
  }

  private run(
    senderId: string,
    transactionType: SmsTransactionType,
    call: SentSms['call'],
    items: { to: string; message: string }[],
  ): Promise<SmsBatchResult> {
    const failure = this.takeFailure();
    if (failure) return Promise.reject(failure);
    if (items.length < 1 || items.length > SMS_MAX_BATCH) {
      return Promise.reject(
        new SmsSendError(
          `The mock takes 1 to ${SMS_MAX_BATCH} recipients per call`,
          'rejected',
        ),
      );
    }
    const trxnId = `mock-trx-${++this.counter}`;
    const result: SmsBatchResult = { trxnId, accepted: [], rejected: [] };
    for (const item of items) {
      if (!BD_MOBILE.test(item.to)) {
        result.rejected.push({ to: item.to, error: 'Invalid mobile number' });
        continue;
      }
      const counted = countSegments(item.message);
      const smsCount = this.smsCountOverride ?? counted.segments;
      const langType = counted.encoding === 'GSM-7' ? 'English' : 'Unicode';
      const trackingId = `mock-trk-${this.counter}-${result.accepted.length + 1}`;
      this.sent.push({
        trxnId,
        trackingId,
        to: item.to,
        senderId,
        transactionType,
        message: item.message,
        smsCount,
        langType,
        call,
      });
      result.accepted.push({ to: item.to, trackingId, smsCount, langType });
    }
    if (this.unknownAfterSend) {
      return Promise.reject(
        new SmsSendError('The mock timed out after accepting', 'unknown'),
      );
    }
    return Promise.resolve(result);
  }
}

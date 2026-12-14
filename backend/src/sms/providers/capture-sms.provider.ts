import { CapturedMessageStore } from '../../capture/captured-message.store';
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

const BD_MOBILE = /^8801[3-9]\d{8}$/;

/**
 * The staging SMS provider (SMS_PROVIDER=capture, D-140). It sends nothing. Each accepted message is written to
 * `captured_messages`, so the super-admin "Message preview" page shows exactly what production would send, and the shop is
 * charged and told "delivered" the way MiMSMS would (the segments come from the same counter the real adapter's billing is
 * estimated with). Numbers MiMSMS would refuse are refused here too. Unlike the in-memory mock it keeps the text across restarts.
 */
export class CaptureSmsProvider implements SmsProvider {
  readonly name = 'capture';
  private counter = 0;
  /** Unique across restarts: a tracking id never repeats, so the delivery poll cannot match another message */
  private readonly runId = Date.now().toString(36);

  constructor(private readonly store: CapturedMessageStore) {}

  sendOne(request: SmsSendRequest): Promise<SmsBatchResult> {
    return this.run(request.senderId, request.transactionType, [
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
      request.to.map((to) => ({ to, message: request.message })),
    );
  }

  sendPersonalised(request: {
    senderId: string;
    transactionType: SmsTransactionType;
    items: { to: string; message: string }[];
  }): Promise<SmsBatchResult> {
    return this.run(request.senderId, request.transactionType, request.items);
  }

  /** A balance that never runs out, so the master-balance alert stays quiet on staging */
  balance(): Promise<SmsBalance> {
    return Promise.resolve({ balancePoisha: 100_000_00, expiresAt: null });
  }

  deliveryReport(): Promise<SmsDeliveryReport> {
    return Promise.resolve({ state: 'DELIVERED', detail: 'Captured' });
  }

  private async run(
    senderId: string,
    transactionType: SmsTransactionType,
    items: { to: string; message: string }[],
  ): Promise<SmsBatchResult> {
    if (items.length < 1 || items.length > SMS_MAX_BATCH) {
      throw new SmsSendError(
        `The capture provider takes 1 to ${SMS_MAX_BATCH} recipients per call`,
        'rejected',
      );
    }
    const trxnId = `cap-trx-${this.runId}-${++this.counter}`;
    const result: SmsBatchResult = { trxnId, accepted: [], rejected: [] };
    for (const item of items) {
      if (!BD_MOBILE.test(item.to)) {
        result.rejected.push({ to: item.to, error: 'Invalid mobile number' });
        continue;
      }
      const counted = countSegments(item.message);
      const langType = counted.encoding === 'GSM-7' ? 'English' : 'Unicode';
      const trackingId = `cap-trk-${this.runId}-${this.counter}-${result.accepted.length + 1}`;
      await this.store.record({
        channel: 'SMS',
        recipient: item.to,
        bodyText: item.message,
        fromAddress: senderId,
        kind: transactionType,
        providerMessageId: trackingId,
        smsSegments: counted.segments,
        smsEncoding: counted.encoding,
      });
      result.accepted.push({
        to: item.to,
        trackingId,
        smsCount: counted.segments,
        langType,
      });
    }
    return result;
  }
}

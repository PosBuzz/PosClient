import { DelayedError, Job, Processor, UnrecoverableError } from 'bullmq';
import { EmailService } from '../email/email.service';
import { EmailJobData, EmailSendError } from '../email/email.types';
import { AutomationEngineService } from '../campaigns/automation-engine.service';
import { CampaignRunnerService } from '../campaigns/campaign-runner.service';
import { InvoiceDispatchService } from '../invoice/invoice-dispatch.service';
import { OrderMessageService } from '../store/order-messages/order-message.service';
import { OnlineOrderStockService } from '../consumer/sales/online-order-stock.service';
import { StoreDomainSyncService } from '../store/domains/store-domain-sync.service';
import { OutboxRetentionService } from '../outbox/outbox-retention.service';
import {
  AnyQueueName,
  OutboxJobData,
  QUEUE_NAMES,
} from '../queue/queue-registry';
import {
  dhakaMonth,
  SmsFreeCreditService,
} from '../sms/sms-free-credit.service';
import { SMS_PAUSE_RECHECK_MS, SmsService } from '../sms/sms.service';
import { SmsDeliveryService } from '../sms/sms-delivery.service';
import { SmsLogService } from '../sms/sms-log.service';
import { SmsMonitorService } from '../sms/sms-monitor.service';
import { SmsJobData, SmsSendError } from '../sms/sms.types';
import { PaymentPipelineService } from '../store/payments/payment-pipeline.service';
import { PaymentRefundService } from '../store/payments/payment-refund.service';
import { ConversionSenderService } from '../store/tracking/conversion-sender.service';

/** The queue → processor table of the worker. Later steps add their real processors here, one queue at a time. */
export type ProcessorMap = Partial<Record<AnyQueueName, Processor>>;
export const WORKER_PROCESSORS = Symbol('WORKER_PROCESSORS');

/** Name of the scheduled job on `system.maintenance` that deletes old published outbox events */
export const OUTBOX_RETENTION_JOB = 'outbox.retention';

/** Name of the scheduled job on `system.maintenance` that grants each shop its monthly free SMS credit (PLAN section 22.2) */
export const SMS_FREE_CREDIT_JOB = 'sms.monthly-free-credit';

/** Scheduled jobs on `system.maintenance` for the SMS log and credit (PLAN 20.3 and 22.2, Step 3b) */
export const SMS_MASTER_MONITOR_JOB = 'sms.master-monitor';
export const SMS_VERIFY_LEDGER_JOB = 'sms.verify-ledger';
export const SMS_DAILY_STATS_JOB = 'sms.daily-stats';
export const SMS_LOG_RETENTION_JOB = 'sms.log-retention';
/** The scheduled job on `system.maintenance` that gives back the stock hold of web orders left PENDING too long (PLAN 27.9) */
export const ONLINE_HOLD_EXPIRY_JOB = 'online.release-expired-holds';
/** The scheduled job on `system.maintenance` that starts due campaigns, fires date-based automations and sends the automation messages whose delay has passed (PLAN 23, Step 7) */
export const CAMPAIGN_TICK_JOB = 'campaigns.tick';
/** The scheduled job on `system.maintenance` that asks gateways about payments still open and clears old webhook logs (PLAN 13.2 step 7, D-096) */
export const PAYMENT_RECONCILE_JOB = 'payments.reconcile';
/** The scheduled job on `system.maintenance` that reads each custom domain's state at Cloudflare (PLAN 4.3 step 3, Step 8) */
export const DOMAIN_POLL_JOB = 'store.domains-poll';
/** The job on `dlr.poll` that settles delivery reports and sweeps stuck messages */
export const DLR_POLL_JOB = 'dlr.poll';

/** What the SMS housekeeping jobs need; every part works without a provider (the monitor then only counts what shops hold) */
export interface SmsOperations {
  delivery: Pick<SmsDeliveryService, 'run'>;
  monitor: Pick<SmsMonitorService, 'check' | 'verifyLedger'>;
  log: Pick<SmsLogService, 'rollup' | 'purgeOld'>;
  retentionMonths: number;
}

/**
 * Consumes a job and does nothing with it. It exists so the local stack and the tests can watch an outbox event travel
 * Postgres → relay → queue → worker end to end before any real processor exists. It is registered only when
 * WORKER_NOOP_PROCESSORS=true; a worker without it leaves business jobs waiting in their queue.
 */
export const noopProcessor: Processor = async (job: Job) => ({
  noop: true,
  queue: job.queueName,
  job_id: job.id ?? null,
});

export function buildProcessors(options: {
  noop: boolean;
  retention: Pick<OutboxRetentionService, 'purgePublished'>;
  /** Present when a mail provider is configured: the `email.transactional` queue then sends for real */
  email?: Pick<EmailService, 'deliver'>;
  /** Present when an SMS provider is configured: `sms.transactional` and `sms.promotional` then send for real */
  sms?: Pick<SmsService, 'processMessage'>;
  /** Present with the SMS provider: the monthly free-credit job on `system.maintenance` */
  freeCredit?: Pick<SmsFreeCreditService, 'grantForAllShops'>;
  /** Present with the SMS or email provider: `sale.created` and `sale.returned` on `automation.evaluate` then send the digital invoice (PLAN 24) */
  invoices?: Pick<InvoiceDispatchService, 'onSaleCreated' | 'onSaleReturned'>;
  /** Present with the SMS or email provider: `online_order.placed` and `payment.paid` on `automation.evaluate` then send the order messages (D-111) */
  orderMessages?: Pick<OrderMessageService, 'onOrderPlaced' | 'onPaymentPaid'>;
  /** Releases the holds of PENDING online orders older than the shop's hold_expiry_hours */
  onlineHolds?: Pick<OnlineOrderStockService, 'releaseExpiredHolds'>;
  /** Reads custom domains at Cloudflare */
  domains?: Pick<StoreDomainSyncService, 'pollDue'>;
  /** Present with the SMS provider: `campaign.expand` sends a campaign run, and the tick job starts due runs */
  campaigns?: Pick<CampaignRunnerService, 'processRun' | 'tick'>;
  /** Present with the SMS provider: automation events, the daily scan and the delayed messages */
  automations?: Pick<
    AutomationEngineService,
    'onEvent' | 'scanDueShops' | 'processDue'
  >;
  /** Re-checks online payments that are still open (customer closed the browser, gateway without IPN) */
  payments?: Pick<
    PaymentPipelineService,
    'reconcile' | 'purgeOldWebhookLogs' | 'purgeOldChecks'
  >;
  /** Refunds a gateway only started (SSLCommerz) are asked about until they are done */
  refunds?: Pick<PaymentRefundService, 'reconcilePending'>;
  /** Sends the server-side Purchase of web orders to Meta (`conversion.send`) */
  conversions?: Pick<ConversionSenderService, 'send'>;
  /** Delivery reports, the hourly master-balance monitor, the nightly ledger check, the daily roll-up and log retention */
  smsOps?: SmsOperations;
}): ProcessorMap {
  const processors: ProcessorMap = {
    'system.maintenance': async (job: Job) => {
      if (job.name === OUTBOX_RETENTION_JOB) {
        return { deleted: await options.retention.purgePublished() };
      }
      if (job.name === SMS_FREE_CREDIT_JOB && options.freeCredit) {
        return options.freeCredit.grantForAllShops(dhakaMonth(new Date()));
      }
      if (job.name === CAMPAIGN_TICK_JOB) {
        // No SMS provider (or the no-op worker): nothing to start
        if (!options.campaigns) return { skipped: true };
        const now = new Date();
        return {
          campaigns: await options.campaigns.tick(now),
          scan: options.automations
            ? await options.automations.scanDueShops(now)
            : null,
          automations: options.automations
            ? await options.automations.processDue(now)
            : null,
        };
      }
      if (job.name === DOMAIN_POLL_JOB) {
        return options.domains ? options.domains.pollDue() : { skipped: true };
      }
      if (options.onlineHolds && job.name === ONLINE_HOLD_EXPIRY_JOB) {
        return options.onlineHolds.releaseExpiredHolds();
      }
      if (options.payments && job.name === PAYMENT_RECONCILE_JOB) {
        const reconciled = await options.payments.reconcile();
        const purged = await options.payments.purgeOldWebhookLogs();
        const history = await options.payments.purgeOldChecks();
        const refunds = options.refunds
          ? await options.refunds.reconcilePending()
          : undefined;
        return {
          ...reconciled,
          purged: purged.deleted,
          purged_checks: history.deleted,
          refunds,
        };
      }
      const ops = options.smsOps;
      if (ops && job.name === SMS_MASTER_MONITOR_JOB) {
        return (await ops.monitor.check()).newAlerts;
      }
      if (ops && job.name === SMS_VERIFY_LEDGER_JOB) {
        return ops.monitor.verifyLedger();
      }
      if (ops && job.name === SMS_DAILY_STATS_JOB) {
        return { rows: await ops.log.rollup() };
      }
      if (ops && job.name === SMS_LOG_RETENTION_JOB) {
        return { deleted: await ops.log.purgeOld(ops.retentionMonths) };
      }
      throw new UnrecoverableError(`Unknown maintenance job: ${job.name}`);
    },
  };
  const ops = options.smsOps;
  if (ops) {
    processors['dlr.poll'] = async (job: Job) => {
      if (job.name !== DLR_POLL_JOB) {
        throw new UnrecoverableError(`Unknown dlr.poll job: ${job.name}`);
      }
      return ops.delivery.run();
    };
  }
  const email = options.email;
  if (email) {
    const deliver = async (job: Job) => {
      const data = job.data as EmailJobData;
      try {
        return await email.deliver(data.message, data.idempotency_key);
      } catch (error) {
        // A permanent refusal (bad address, rejected sender) cannot succeed on a retry: go straight to the dead letters
        if (error instanceof EmailSendError && !error.retryable) {
          throw new UnrecoverableError(error.message);
        }
        throw error;
      }
    };
    processors['email.transactional'] = deliver;
    // Campaign mail is delivered the same way, on its own queue (D-112)
    processors['email.campaign'] = deliver;
  }
  const invoices = options.invoices;
  const automations = options.automations;
  const orderMessages = options.orderMessages;
  if (invoices || automations || orderMessages) {
    // One queue carries every outbox event for now (OUTBOX_EVENT_QUEUE); this routes by event type. The invoice and the
    // shop's automations both listen to a sale; each is idempotent, so a retry after one failed repeats nothing. An event
    // nobody handles yet finishes without doing anything.
    processors['automation.evaluate'] = async (job: Job) => {
      const data = job.data as OutboxJobData;
      const payload = data.payload;
      let result: unknown = { handled: false, event_type: data.event_type };
      if (invoices && data.event_type === 'sale.created') {
        result = await invoices.onSaleCreated(
          data.consumer_id,
          Number(payload.sale_id),
        );
      } else if (invoices && data.event_type === 'sale.returned') {
        return invoices.onSaleReturned(
          data.consumer_id,
          Number(payload.sale_id),
          Number(payload.return_id),
        );
      }
      // The order messages (D-111): after the invoice branch, before the automations, which also hear `online_order.placed`.
      // A failure is thrown after the automations ran, so the queue retries and the keys keep every message once.
      let orderMessageError: Error | null = null;
      if (orderMessages && data.event_type === 'online_order.placed') {
        try {
          result = await orderMessages.onOrderPlaced(
            data.consumer_id,
            Number(payload.sale_id),
          );
        } catch (error) {
          orderMessageError =
            error instanceof Error ? error : new Error(String(error));
        }
      } else if (orderMessages && data.event_type === 'payment.paid') {
        try {
          result = await orderMessages.onPaymentPaid(
            data.consumer_id,
            Number(payload.sale_id),
            Number(payload.payment_id),
          );
        } catch (error) {
          orderMessageError =
            error instanceof Error ? error : new Error(String(error));
        }
      }
      if (automations) {
        const queued = await automations.onEvent(
          data.consumer_id,
          data.event_type,
          payload,
        );
        if (queued.queued > 0 && !invoices && !orderMessages) result = queued;
      }
      if (orderMessageError) throw orderMessageError;
      return result;
    };
  }
  if (options.campaigns) {
    const runner = options.campaigns;
    processors['campaign.expand'] = async (job: Job) => {
      const data = job.data as { run_id?: number };
      if (!Number.isInteger(data.run_id)) {
        throw new UnrecoverableError('A campaign job needs a run_id.');
      }
      return runner.processRun(data.run_id as number);
    };
  }
  const conversions = options.conversions;
  if (conversions) {
    // A retryable failure is thrown by the sender and BullMQ backs off; on the last attempt it records FAILED instead
    processors['conversion.send'] = async (job: Job) => {
      const data = job.data as OutboxJobData;
      const id = Number(data.payload?.conversion_id);
      if (!Number.isInteger(id)) {
        throw new UnrecoverableError('A conversion job needs a conversion_id.');
      }
      return conversions.send(data.consumer_id, id, {
        lastAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
      });
    };
  }
  const sms = options.sms;
  if (sms) {
    processors['sms.transactional'] = smsProcessor(sms);
    processors['sms.promotional'] = smsProcessor(sms);
  }
  if (options.noop) {
    // A real processor wins; the no-op only fills the queues that have none
    for (const queue of QUEUE_NAMES) processors[queue] ??= noopProcessor;
  }
  return processors;
}

/**
 * Sends one SMS job. The service decides what each outcome means for the shop's credit (see SmsService); this wrapper only
 * maps it to the queue:
 * - a platform kill switch, the sending window or the provider rate limit holds the job: it is moved back to "delayed" without using an attempt;
 * - a request that never reached MiMSMS (`transient`) is thrown, so BullMQ retries it with backoff;
 * - everything else (sent, rejected, unknown, blocked) is final for the queue and returns normally. A timeout is never
 *   retried: MiMSMS has no idempotency key, so the message is marked UNKNOWN and checked with the delivery report.
 */
function smsProcessor(sms: Pick<SmsService, 'processMessage'>): Processor {
  return async (job: Job, token?: string) => {
    const data = job.data as SmsJobData;
    const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    try {
      const outcome = await sms.processMessage(data.message_id, {
        lastAttempt,
      });
      if (outcome.result === 'paused') {
        await job.moveToDelayed(
          Date.now() + (outcome.delayMs ?? SMS_PAUSE_RECHECK_MS),
          token,
        );
        throw new DelayedError();
      }
      return outcome;
    } catch (error) {
      if (error instanceof SmsSendError && lastAttempt) {
        throw new UnrecoverableError(error.message);
      }
      throw error;
    }
  };
}

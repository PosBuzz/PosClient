import { Inject, Injectable, Logger } from '@nestjs/common';
import { errorMessage } from '../common/utils/error.util';
import { PrismaService } from '../prisma/prisma.service';
import { SmsCreditService } from './sms-credit.service';
import { SMS_PROVIDER, SmsProvider } from './sms.types';

/** The master balance may expire: warn this long before */
export const EXPIRY_WARNING_MS = 7 * 24 * 3600_000;
const SNAPSHOT_KEEP_MS = 30 * 24 * 3600_000;

export type MasterAlert =
  | 'shop_balances_exceed_master'
  | 'master_balance_expiring'
  | 'master_balance_expired'
  | 'master_balance_unavailable';

/**
 * The hourly watch over what we hold at MiMSMS (PLAN 20.5 and 22.2). It compares the master balance with what we owe shops
 * (every shop's spendable balance plus what is reserved for messages in flight) and with the balance's expiry date, writes
 * one snapshot row per run, and logs an error the first time each alert appears. The log line is what the existing
 * alerting (Healthchecks, Telegram) picks up at deploy time; the snapshot feeds the super-admin screen.
 */
@Injectable()
export class SmsMonitorService {
  private readonly logger = new Logger(SmsMonitorService.name);

  constructor(
    @Inject(SMS_PROVIDER) private readonly provider: SmsProvider | null,
    private readonly prisma: PrismaService,
    private readonly credit: SmsCreditService,
  ) {}

  async check(now: Date = new Date()) {
    const owed = await this.prisma.$queryRaw<{ total: number }[]>`
      SELECT COALESCE(SUM(balance_poisha + reserved_poisha), 0)::int AS total
      FROM credit_balances WHERE channel = 'SMS'`;
    const shopsTotal = owed[0]?.total ?? 0;
    let master: number | null = null;
    let expiresAt: Date | null = null;
    const alerts: MasterAlert[] = [];
    if (this.provider) {
      try {
        const balance = await this.provider.balance();
        master = balance.balancePoisha;
        expiresAt = balance.expiresAt;
      } catch (error) {
        this.logger.warn(`Master balance check failed: ${errorMessage(error)}`);
        alerts.push('master_balance_unavailable');
      }
    }
    if (master !== null && shopsTotal > master) {
      alerts.push('shop_balances_exceed_master');
    }
    if (expiresAt) {
      if (expiresAt.getTime() <= now.getTime()) {
        alerts.push('master_balance_expired');
      } else if (expiresAt.getTime() - now.getTime() < EXPIRY_WARNING_MS) {
        alerts.push('master_balance_expiring');
      }
    }
    const previous = await this.latest();
    const fresh = alerts.filter((alert) => !previous?.alerts.includes(alert));
    const snapshot = await this.prisma.smsMasterSnapshot.create({
      data: {
        checked_at: now,
        master_balance_poisha: master,
        master_expires_at: expiresAt,
        shops_total_poisha: shopsTotal,
        alerts,
      },
    });
    await this.prisma.smsMasterSnapshot.deleteMany({
      where: { checked_at: { lt: new Date(now.getTime() - SNAPSHOT_KEEP_MS) } },
    });
    for (const alert of fresh) {
      this.logger.error(
        `SMS ALERT ${alert}: master ${master ?? 'unknown'} poisha, shops hold ${shopsTotal} poisha, expires ${expiresAt?.toISOString() ?? 'unknown'}`,
      );
    }
    return { snapshot, newAlerts: fresh };
  }

  latest() {
    return this.prisma.smsMasterSnapshot.findFirst({
      orderBy: { id: 'desc' },
    });
  }

  /** The nightly invariant of PLAN 20.3: every balance equals the sum of its ledger. An empty list is healthy. */
  async verifyLedger() {
    const mismatches = await this.credit.verifyLedger();
    if (mismatches.length) {
      this.logger.error(
        `SMS ALERT ledger_mismatch: ${mismatches.length} balance(s) disagree with the credit ledger: ${JSON.stringify(mismatches)}`,
      );
    }
    return { mismatches };
  }
}

import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthChallengePurpose, AuthSubjectType } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'crypto';
import { ConfigService } from '../../config/config.service';
import { EmailService } from '../../email/email.service';
import {
  codeEmail,
  securityNoticeEmail,
} from '../../email/templates/auth-emails';
import { errorMessage } from '../../common/utils/error.util';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CHALLENGE_MAX_LIFE_MS,
  CODE_LENGTH,
  CODE_NOT_SENT_MESSAGE,
  CODE_TTL_MINUTES,
  CODE_TTL_MS,
  INVALID_CODE_MESSAGE,
  MAX_ATTEMPTS,
  MAX_CODES_PER_HOUR,
  RESEND_COOLDOWN_SECONDS,
} from './two-factor.constants';

export interface Subject {
  type: AuthSubjectType;
  id: number;
}

interface SubjectInfo {
  email: string;
  emailConfirmed: boolean;
  /** The account's own switch; always true for a super-admin */
  enabled: boolean;
  isAdmin: boolean;
  password: string;
}

export interface TwoFactorStatus {
  /** What the person set (always true for a super-admin) */
  enabled: boolean;
  /** True when the platform forces it on for this account (super-admin, or an Admin under the force setting) */
  forced: boolean;
  emailConfirmed: boolean;
  /** Whether the server can send mail at all; without it nothing is enforced */
  emailConfigured: boolean;
  /** Whether a sign-in code is required right now */
  enforced: boolean;
  email: string;
  /** Super-admins cannot turn it off */
  canDisable: boolean;
}

/**
 * Two-step login by email code (docs/online-store/PLAN.md section 21.2).
 *
 * Decisions where the plan leaves room (the safer option each time):
 * - A code is only demanded once the account's email is CONFIRMED, and only when the server can send mail. Until then
 *   sign-in works as before and the app asks the person to confirm their email ("Before enforcing").
 * - Super-admins are always on and have no switch (owner answer Q10c). Shop Admins are on by default and follow the
 *   platform "force" setting; other users follow their own switch (Q10a).
 * - A code that cannot be emailed (provider down, address suppressed) refuses the sign-in with a clear message instead of
 *   letting the person in without it.
 * - Codes are 6 digits from a CSPRNG, stored as an HMAC keyed by the JWT secret and the challenge id, valid 10 minutes,
 *   single use, killed after 5 wrong tries. Comparison is constant-time.
 * - "Trust this device for 30 days" (Q10b) is NOT built in this step; it is recorded as a follow-up.
 */
@Injectable()
export class TwoFactorService {
  private readonly logger = new Logger(TwoFactorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
  ) {}

  // ---------- policy ----------

  private async info(subject: Subject): Promise<SubjectInfo | null> {
    if (subject.type === 'SUPER_ADMIN') {
      const row = await this.prisma.superAdmin.findUnique({
        where: { id: subject.id },
      });
      return row
        ? {
            email: row.email,
            emailConfirmed: row.email_confirmed_at !== null,
            enabled: true,
            isAdmin: true,
            password: row.password,
          }
        : null;
    }
    const row = await this.prisma.user.findUnique({
      where: { id: subject.id },
      include: { role: { select: { is_admin: true } } },
    });
    return row
      ? {
          email: row.email,
          emailConfirmed: row.email_confirmed_at !== null,
          enabled: row.two_factor_enabled,
          isAdmin: row.role.is_admin,
          password: row.password,
        }
      : null;
  }

  async forceAdminSetting(): Promise<boolean> {
    const row = await this.prisma.securitySetting.findUnique({
      where: { id: 1 },
    });
    return row?.force_admin_two_factor ?? true;
  }

  async status(subject: Subject): Promise<TwoFactorStatus> {
    const info = await this.info(subject);
    if (!info) throw new UnauthorizedException('Please sign in again.');
    const force = await this.forceAdminSetting();
    const forced = subject.type === 'SUPER_ADMIN' || (info.isAdmin && force);
    const effective = info.enabled || forced;
    return {
      enabled: effective,
      forced,
      emailConfirmed: info.emailConfirmed,
      emailConfigured: this.email.isConfigured(),
      enforced: effective && info.emailConfirmed && this.email.isConfigured(),
      email: info.email,
      canDisable: !forced,
    };
  }

  /** Whether sign-in must stop at the code step */
  async isRequired(subject: Subject): Promise<boolean> {
    return (await this.status(subject)).enforced;
  }

  // ---------- codes ----------

  private hash(challengeId: string, code: string): string {
    return createHmac('sha256', this.config.jwtSecret)
      .update(`${challengeId}:${code}`)
      .digest('base64url');
  }

  private newCode(): string {
    // Staging only (D-140): the config refuses FIXED_OTP_CODE unless STAGING_MODE=true, and STAGING_MODE refuses real providers
    const fixed = this.config.fixedOtpCode;
    if (fixed) return fixed;
    return randomInt(0, 10 ** CODE_LENGTH)
      .toString()
      .padStart(CODE_LENGTH, '0');
  }

  private sameHash(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
  }

  private mailPurpose(purpose: AuthChallengePurpose) {
    return purpose === 'LOGIN'
      ? 'login'
      : purpose === 'CONFIRM_EMAIL'
        ? 'confirm-email'
        : 'toggle-two-factor';
  }

  /** Emails a code; fails closed (503) when it cannot be sent */
  private async sendCode(
    to: string,
    purpose: AuthChallengePurpose,
    challengeId: string,
    code: string,
    sendCount: number,
  ): Promise<void> {
    const rendered = codeEmail(
      this.mailPurpose(purpose),
      code,
      CODE_TTL_MINUTES,
    );
    try {
      const outcome = await this.email.send(
        {
          to,
          ...rendered,
          kind: `code-${this.mailPurpose(purpose)}`,
        },
        { direct: true, idempotencyKey: `code:${challengeId}:${sendCount}` },
      );
      if (outcome.status === 'sent' || outcome.status === 'queued') return;
      this.logger.warn(`A ${purpose} code was not sent: ${outcome.status}`);
    } catch (error) {
      this.logger.warn(
        `A ${purpose} code failed to send: ${errorMessage(error)}`,
      );
    }
    throw new ServiceUnavailableException(CODE_NOT_SENT_MESSAGE);
  }

  /** Creates a challenge and emails its first code. Returns the challenge id. */
  async startChallenge(
    subject: Subject,
    purpose: AuthChallengePurpose,
    ip?: string,
  ): Promise<string> {
    // A server with no mail set up cannot send codes; say so plainly (a client error, not a failure)
    if (!this.email.isConfigured()) {
      throw new BadRequestException(
        'Email sending is not set up on this server, so codes cannot be sent.',
      );
    }
    const info = await this.info(subject);
    if (!info) throw new UnauthorizedException('Please sign in again.');
    const id = randomUUID();
    const code = this.newCode();
    await this.prisma.authChallenge.create({
      data: {
        id,
        subject_type: subject.type,
        subject_id: subject.id,
        purpose,
        code_hash: this.hash(id, code),
        expires_at: new Date(Date.now() + CODE_TTL_MS),
      },
    });
    await this.audit(
      `challenge.${purpose.toLowerCase()}.sent`,
      subject,
      subject,
      ip,
    );
    try {
      await this.sendCode(info.email, purpose, id, code, 1);
    } catch (error) {
      await this.prisma.authChallenge.update({
        where: { id },
        data: { consumed_at: new Date() },
      });
      await this.audit(
        `challenge.${purpose.toLowerCase()}.send_failed`,
        subject,
        subject,
        ip,
      );
      throw error;
    }
    return id;
  }

  /** Sends a new code for a challenge: 60 s apart, at most 5 per hour, never beyond the challenge's hour of life. */
  async resend(
    challengeId: string,
    ip?: string,
  ): Promise<{ resendAfterSeconds: number }> {
    const challenge = await this.prisma.authChallenge.findUnique({
      where: { id: challengeId },
    });
    const now = Date.now();
    if (
      !challenge ||
      challenge.consumed_at ||
      now - challenge.first_sent_at.getTime() > CHALLENGE_MAX_LIFE_MS
    ) {
      throw new UnauthorizedException(INVALID_CODE_MESSAGE);
    }
    const waited = Math.floor((now - challenge.last_sent_at.getTime()) / 1000);
    if (waited < RESEND_COOLDOWN_SECONDS) {
      throw new HttpException(
        {
          statusCode: 429,
          message: `Please wait ${RESEND_COOLDOWN_SECONDS - waited} seconds before asking for another code.`,
          error: 'Too Many Requests',
          retryAfterSeconds: RESEND_COOLDOWN_SECONDS - waited,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (challenge.send_count >= MAX_CODES_PER_HOUR) {
      await this.audit(
        'challenge.resend.limit',
        { type: challenge.subject_type, id: challenge.subject_id },
        { type: challenge.subject_type, id: challenge.subject_id },
        ip,
      );
      throw new HttpException(
        {
          statusCode: 429,
          message: 'Too many codes were sent. Please sign in again later.',
          error: 'Too Many Requests',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const subject = { type: challenge.subject_type, id: challenge.subject_id };
    const info = await this.info(subject);
    if (!info) throw new UnauthorizedException(INVALID_CODE_MESSAGE);
    const code = this.newCode();
    // Claim the slot first (compare-and-swap on send_count), so two quick requests cannot both send
    const claimed = await this.prisma.authChallenge.updateMany({
      where: {
        id: challengeId,
        send_count: challenge.send_count,
        consumed_at: null,
      },
      data: {
        code_hash: this.hash(challengeId, code),
        expires_at: new Date(now + CODE_TTL_MS),
        attempts: 0,
        send_count: { increment: 1 },
        last_sent_at: new Date(now),
      },
    });
    if (claimed.count !== 1) {
      throw new HttpException(
        {
          statusCode: 429,
          message: 'A code was just sent. Please wait a moment.',
          error: 'Too Many Requests',
          retryAfterSeconds: RESEND_COOLDOWN_SECONDS,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    await this.sendCode(
      info.email,
      challenge.purpose,
      challengeId,
      code,
      challenge.send_count + 1,
    );
    await this.audit('challenge.resend', subject, subject, ip);
    return { resendAfterSeconds: RESEND_COOLDOWN_SECONDS };
  }

  /**
   * Checks a code and uses the challenge up. Always the same 401 for an unknown, expired, used, locked or wrong
   * challenge, so the answer reveals nothing about accounts. `expected` pins purpose and, when given, the subject.
   */
  async consume(
    challengeId: string,
    code: string,
    purpose: AuthChallengePurpose,
    expectedSubject?: Subject,
    ip?: string,
  ): Promise<Subject> {
    const challenge = await this.prisma.authChallenge.findUnique({
      where: { id: challengeId },
    });
    const dummy = this.hash(challengeId, code);
    const subject = challenge
      ? { type: challenge.subject_type, id: challenge.subject_id }
      : undefined;
    const usable =
      challenge !== null &&
      challenge.purpose === purpose &&
      !challenge.consumed_at &&
      challenge.expires_at.getTime() > Date.now() &&
      challenge.attempts < MAX_ATTEMPTS &&
      (!expectedSubject ||
        (expectedSubject.type === challenge.subject_type &&
          expectedSubject.id === challenge.subject_id));
    const matches = this.sameHash(challenge?.code_hash ?? dummy, dummy);
    if (!usable || !challenge || !subject || !matches) {
      if (usable && challenge && subject) {
        const attempts = challenge.attempts + 1;
        await this.prisma.authChallenge.update({
          where: { id: challengeId },
          data: {
            attempts,
            ...(attempts >= MAX_ATTEMPTS ? { consumed_at: new Date() } : {}),
          },
        });
        await this.audit(
          attempts >= MAX_ATTEMPTS
            ? 'challenge.locked'
            : 'challenge.wrong_code',
          subject,
          subject,
          ip,
        );
      } else if (subject) {
        await this.audit('challenge.rejected', subject, subject, ip);
      }
      throw new UnauthorizedException(INVALID_CODE_MESSAGE);
    }
    const used = await this.prisma.authChallenge.updateMany({
      where: { id: challengeId, consumed_at: null },
      data: { consumed_at: new Date() },
    });
    if (used.count !== 1) throw new UnauthorizedException(INVALID_CODE_MESSAGE);
    await this.audit('challenge.verified', subject, subject, ip);
    return subject;
  }

  // ---------- own email and switch ----------

  async confirmEmail(
    subject: Subject,
    challengeId: string,
    code: string,
    ip?: string,
  ) {
    await this.consume(challengeId, code, 'CONFIRM_EMAIL', subject, ip);
    if (subject.type === 'SUPER_ADMIN') {
      await this.prisma.superAdmin.update({
        where: { id: subject.id },
        data: { email_confirmed_at: new Date() },
      });
    } else {
      await this.prisma.user.update({
        where: { id: subject.id },
        data: { email_confirmed_at: new Date() },
      });
    }
    await this.audit('email.confirmed', subject, subject, ip);
    return this.status(subject);
  }

  /** Turns the person's own switch on or off. Needs their password and a fresh code (owner answer Q10a). */
  async setOwn(
    subject: Subject,
    input: {
      enabled: boolean;
      password: string;
      challengeId: string;
      code: string;
    },
    ip?: string,
  ) {
    if (subject.type === 'SUPER_ADMIN' && !input.enabled) {
      throw new ForbiddenException(
        'Two-step login cannot be turned off for super-admin accounts.',
      );
    }
    const info = await this.info(subject);
    if (!info) throw new UnauthorizedException('Please sign in again.');
    if (!(await bcrypt.compare(input.password, info.password))) {
      await this.audit('two_factor.toggle.bad_password', subject, subject, ip);
      throw new UnauthorizedException('The password is wrong.');
    }
    await this.consume(
      input.challengeId,
      input.code,
      'TOGGLE_TWO_FACTOR',
      subject,
      ip,
    );
    if (subject.type === 'USER') {
      await this.prisma.user.update({
        where: { id: subject.id },
        data: { two_factor_enabled: input.enabled },
      });
    }
    await this.audit(
      input.enabled ? 'two_factor.enabled' : 'two_factor.disabled',
      subject,
      subject,
      ip,
    );
    await this.notify(info.email, {
      kind: input.enabled ? 'two-factor-enabled' : 'two-factor-disabled',
      by: 'you',
    });
    return this.status(subject);
  }

  // ---------- super-admin recovery ----------

  /**
   * A super-admin resets a shop user's two-step setup (PLAN 21.2 Recovery): optionally a new email, and optionally the
   * switch. The email is marked unconfirmed, so the person signs in with their password and confirms again. Audited,
   * and the person is told (the old address, and the new one when it changed).
   */
  async resetUser(
    actorId: number,
    userId: number,
    input: { email?: string; disable?: boolean },
    ip?: string,
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new HttpException('User not found', HttpStatus.NOT_FOUND);
    const email = input.email?.trim().toLowerCase();
    const changed = email !== undefined && email !== user.email.toLowerCase();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          email_confirmed_at: null,
          ...(changed ? { email } : {}),
          ...(input.disable ? { two_factor_enabled: false } : {}),
          // Signing in must not stay blocked by a challenge opened before the reset
          refresh_token: null,
        },
      });
      await tx.authChallenge.updateMany({
        where: { subject_type: 'USER', subject_id: userId, consumed_at: null },
        data: { consumed_at: new Date() },
      });
    });
    await this.audit(
      'two_factor.reset',
      { type: 'SUPER_ADMIN', id: actorId },
      { type: 'USER', id: userId },
      ip,
      {
        email_changed: changed,
        disabled: Boolean(input.disable),
      },
      user.consumer_id,
    );
    await this.notify(user.email, {
      kind: 'two-factor-reset',
      by: 'an administrator',
    });
    if (changed && email) {
      await this.notify(email, { kind: 'email-changed', newEmail: email });
    }
    return { reset: true, email_changed: changed };
  }

  /** Another super-admin resets a locked-out super-admin: the email must be confirmed again before codes are asked. */
  async resetSuperAdmin(actorId: number, targetId: number, ip?: string) {
    if (actorId === targetId) {
      throw new ForbiddenException(
        'Ask another super-admin to reset your two-step login.',
      );
    }
    const target = await this.prisma.superAdmin.findUnique({
      where: { id: targetId },
    });
    if (!target) {
      throw new HttpException('Super-admin not found', HttpStatus.NOT_FOUND);
    }
    await this.prisma.$transaction([
      this.prisma.superAdmin.update({
        where: { id: targetId },
        data: { email_confirmed_at: null, refresh_token: null },
      }),
      this.prisma.authChallenge.updateMany({
        where: {
          subject_type: 'SUPER_ADMIN',
          subject_id: targetId,
          consumed_at: null,
        },
        data: { consumed_at: new Date() },
      }),
    ]);
    await this.audit(
      'two_factor.reset',
      { type: 'SUPER_ADMIN', id: actorId },
      { type: 'SUPER_ADMIN', id: targetId },
      ip,
    );
    await this.notify(target.email, {
      kind: 'two-factor-reset',
      by: 'an administrator',
    });
    return { reset: true };
  }

  async setForceAdmins(actorId: number, force: boolean, ip?: string) {
    const row = await this.prisma.securitySetting.upsert({
      where: { id: 1 },
      create: { id: 1, force_admin_two_factor: force },
      update: { force_admin_two_factor: force },
    });
    await this.audit(
      'security.force_admin_two_factor',
      { type: 'SUPER_ADMIN', id: actorId },
      undefined,
      ip,
      { force },
    );
    return { force_admin_two_factor: row.force_admin_two_factor };
  }

  // ---------- helpers ----------

  private async notify(
    to: string,
    notice: Parameters<typeof securityNoticeEmail>[0],
  ) {
    try {
      await this.email.send({
        to,
        ...securityNoticeEmail(notice),
        kind: 'security-notice',
      });
    } catch (error) {
      // A notice that cannot be sent must not undo the change it reports
      this.logger.warn(`Security notice not sent: ${errorMessage(error)}`);
    }
  }

  async audit(
    action: string,
    actor: Subject | { type: 'CLI' | 'SYSTEM'; id?: number },
    target?: Subject,
    ip?: string,
    detail?: Record<string, unknown>,
    consumerId?: number,
  ): Promise<void> {
    try {
      await this.prisma.securityAuditLog.create({
        data: {
          action,
          actor_type: actor.type,
          actor_id: actor.id ?? null,
          target_type: target?.type ?? null,
          target_id: target?.id ?? null,
          shop_id: consumerId ?? null,
          ip: ip ?? null,
          detail: detail as never,
        },
      });
    } catch (error) {
      this.logger.warn(`Audit write failed: ${errorMessage(error)}`);
    }
  }
}

import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/** Same 5-per-minute budget as login, tracked per client IP and challenge (the body carries no email) */
@Injectable()
export class TwoFactorThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(
    req: Record<string, any>,
  ): Promise<string> {
    const id =
      typeof req.body?.challengeId === 'string' ? req.body.challengeId : '';
    return `${req.ip}:2fa:${id}`;
  }
}

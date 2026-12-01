import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '../config/config.service';

/**
 * Cloudflare Turnstile on web checkout (PLAN 9, D-095). Off while `TURNSTILE_SECRET_KEY` is unset. When on, a missing or
 * refused token, an unreachable verifier and a malformed answer all fail the same way (closed), so an outage never lets
 * unchecked orders through. The verifier URL is configurable so tests and QA run against a mock.
 */
@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);

  constructor(private readonly config: ConfigService) {}

  get enabled(): boolean {
    return this.config.turnstileSecret !== '';
  }

  async verify(token: string | undefined, ip: string): Promise<boolean> {
    if (!this.enabled) return true;
    if (!token || token.length > 2048) return false;
    try {
      const body = new URLSearchParams({
        secret: this.config.turnstileSecret,
        response: token,
        remoteip: ip,
      });
      const response = await fetch(this.config.turnstileVerifyUrl, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return false;
      const answer = (await response.json()) as { success?: unknown };
      return answer.success === true;
    } catch (error) {
      this.logger.warn(
        `Turnstile check failed to run: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }
}

import {
  Controller,
  HttpCode,
  Logger,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { SkipThrottle } from '@nestjs/throttler';
import { ConfigService } from '../config/config.service';
import { EmailSuppressionService } from './email-suppression.service';
import { verifySvixSignature } from './svix-signature';

interface ResendEvent {
  type?: string;
  data?: {
    email_id?: string;
    to?: string[];
    bounce?: { type?: string; subType?: string; message?: string };
  };
}

/**
 * Receives Resend's delivery webhook (PLAN section 21.1): `email.delivered`, `email.bounced`, `email.complained`.
 * Resend calls it without cookies or a CSRF token, so the route is excluded in app.setup.ts and is protected by the
 * request signature alone, checked against the RAW body (the app is created with `rawBody: true`).
 * Resend retries a non-2xx answer, so an event we do not use still gets 200.
 */
@Controller('webhooks')
export class EmailWebhookController {
  private readonly logger = new Logger(EmailWebhookController.name);

  constructor(
    private readonly config: ConfigService,
    private readonly suppression: EmailSuppressionService,
  ) {}

  @SkipThrottle()
  @HttpCode(200)
  @Post('resend')
  async resend(@Req() req: Request & { rawBody?: Buffer }) {
    const secret = this.config.resendWebhookSecret;
    if (!secret) {
      throw new ServiceUnavailableException(
        'The email webhook is not configured.',
      );
    }
    const header = (name: string) => {
      const value = req.headers[name];
      return Array.isArray(value) ? value[0] : value;
    };
    const verified =
      req.rawBody !== undefined &&
      verifySvixSignature(secret, req.rawBody, {
        id: header('svix-id'),
        timestamp: header('svix-timestamp'),
        signature: header('svix-signature'),
      });
    if (!verified) {
      this.logger.warn('Rejected a Resend webhook with a bad signature');
      throw new UnauthorizedException('Invalid webhook signature.');
    }

    const event = JSON.parse(req.rawBody!.toString('utf8')) as ResendEvent;
    const type: string = event.type ?? '';
    const data = event.data ?? {};
    const common = {
      providerMessageId: data.email_id ?? null,
      recipients: Array.isArray(data.to) ? data.to : [],
    };
    // `type` comes from the request body, so it can be anything: the default branch is the answer for events we do not use
    switch (type) {
      case 'email.delivered':
        await this.suppression.handleDeliveryEvent({
          type: 'delivered',
          ...common,
        });
        break;
      case 'email.bounced':
        await this.suppression.handleDeliveryEvent({
          type: 'bounced',
          ...common,
          bounceType: data.bounce?.type,
          detail: [data.bounce?.type, data.bounce?.subType]
            .filter(Boolean)
            .join(' / '),
        });
        break;
      case 'email.complained':
        await this.suppression.handleDeliveryEvent({
          type: 'complained',
          ...common,
          detail: 'Spam complaint',
        });
        break;
      default:
        break;
    }
    return { received: true };
  }
}

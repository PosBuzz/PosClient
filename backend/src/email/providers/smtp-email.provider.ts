import { createTransport, Transporter } from 'nodemailer';
import { errorMessage } from '../../common/utils/error.util';
import {
  EmailMessage,
  EmailProvider,
  EmailSendError,
  ProviderSendResult,
} from '../email.types';

export interface SmtpSettings {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  password?: string;
}

/**
 * Plain SMTP through nodemailer. It exists for local development: Mailpit (docker-compose.e2e.yml) accepts anything on
 * port 1025 and shows it on its web page and API. Production uses Resend; this adapter is not a second production path.
 */
export class SmtpEmailProvider implements EmailProvider {
  readonly name = 'smtp';
  private readonly transport: Transporter;

  constructor(settings: SmtpSettings, transport?: Transporter) {
    this.transport =
      transport ??
      createTransport({
        host: settings.host,
        port: settings.port,
        secure: settings.secure,
        auth: settings.user
          ? { user: settings.user, pass: settings.password }
          : undefined,
        connectionTimeout: 5000,
        socketTimeout: 10000,
      });
  }

  async send(
    message: EmailMessage & { from: string },
  ): Promise<ProviderSendResult> {
    try {
      const info = (await this.transport.sendMail({
        from: message.from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        replyTo: message.replyTo,
        headers: message.headers,
      })) as { messageId?: string };
      return { providerMessageId: info.messageId ?? null };
    } catch (error) {
      const code = (error as { responseCode?: number }).responseCode;
      // 5xx replies from an SMTP server are permanent refusals; anything else (connection errors, 4xx) can pass
      const permanent = typeof code === 'number' && code >= 500;
      throw new EmailSendError(
        `SMTP send failed: ${errorMessage(error)}`,
        !permanent,
      );
    }
  }
}

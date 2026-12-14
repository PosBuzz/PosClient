import { Module } from '@nestjs/common';
import { CapturedMessageStore } from '../capture/captured-message.store';
import { ConfigService } from '../config/config.service';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { QueueModule } from '../queue/queue.module';
import { EmailAdminController } from './email-admin.controller';
import { EmailWebhookController } from './email.controller';
import { EmailService } from './email.service';
import { EMAIL_PROVIDER, EmailProvider } from './email.types';
import { EmailSuppressionService } from './email-suppression.service';
import { CaptureEmailProvider } from './providers/capture-email.provider';
import { ResendEmailProvider } from './providers/resend-email.provider';
import { SmtpEmailProvider } from './providers/smtp-email.provider';

/** Chooses the provider from EMAIL_PROVIDER. `none` yields `null`, and EmailService then sends nothing. `capture` is staging only (D-140). */
export function createEmailProvider(
  config: ConfigService,
  prisma: PrismaService,
): EmailProvider | null {
  switch (config.emailProvider) {
    case 'resend':
      return new ResendEmailProvider(config.resendApiKey ?? '');
    case 'smtp':
      return new SmtpEmailProvider({
        host: config.smtpHost,
        port: config.smtpPort,
        secure: config.smtpSecure,
        user: config.smtpUser,
        password: config.smtpPassword,
      });
    case 'capture':
      return new CaptureEmailProvider(new CapturedMessageStore(prisma));
    case 'none':
      return null;
  }
}

@Module({
  imports: [PrismaModule, QueueModule],
  controllers: [EmailWebhookController, EmailAdminController],
  providers: [
    {
      provide: EMAIL_PROVIDER,
      inject: [ConfigService, PrismaService],
      useFactory: createEmailProvider,
    },
    EmailSuppressionService,
    EmailService,
  ],
  exports: [EmailService, EmailSuppressionService],
})
export class EmailModule {}

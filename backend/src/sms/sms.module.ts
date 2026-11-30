import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SmsAdminComplianceController } from './sms-admin-compliance.controller';
import { SmsAdminController } from './sms-admin.controller';
import { SmsAdminSendersController } from './sms-admin-senders.controller';
import { SmsShopController } from './sms-shop.controller';
import { SmsCoreModule } from './sms-core.module';
import { SmsController } from './sms.controller';

/** The HTTP side of SMS: the shop's credit routes and the super-admin routes (the worker imports SmsCoreModule instead) */
@Module({
  imports: [PrismaModule, SmsCoreModule],
  controllers: [
    SmsController,
    SmsShopController,
    SmsAdminController,
    SmsAdminSendersController,
    SmsAdminComplianceController,
  ],
})
export class SmsModule {}

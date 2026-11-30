import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SmsAdminController } from './sms-admin.controller';
import { SmsCoreModule } from './sms-core.module';
import { SmsController } from './sms.controller';

/** The HTTP side of SMS: the shop's credit routes and the super-admin routes (the worker imports SmsCoreModule instead) */
@Module({
  imports: [PrismaModule, SmsCoreModule],
  controllers: [SmsController, SmsAdminController],
})
export class SmsModule {}

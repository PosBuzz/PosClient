import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CaptureAdminController } from './capture-admin.controller';
import { CaptureAdminService } from './capture-admin.service';

/** The super-admin "Message preview" routes (D-140). The capture providers themselves live in the SMS and email modules. */
@Module({
  imports: [PrismaModule],
  controllers: [CaptureAdminController],
  providers: [CaptureAdminService],
})
export class CaptureModule {}

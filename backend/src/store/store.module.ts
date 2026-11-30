import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { StoreController } from './store.controller';
import { StorePublicController } from './store-public.controller';
import { StorePublicService } from './store-public.service';
import { StoreService } from './store.service';
import { StoreSignatureGuard } from './store-signature.guard';

/** The Online Store's backend (docs/online-store/PLAN.md, Step 5). The worker does not need it yet. */
@Module({
  imports: [PrismaModule],
  controllers: [StoreController, StorePublicController],
  providers: [StoreService, StorePublicService, StoreSignatureGuard],
  exports: [StoreService, StorePublicService],
})
export class StoreModule {}

import { Module } from '@nestjs/common';
import { AdminModule } from './admin/admin.module';
import { AiServicesModule } from './ai-services/ai-services.module';
import { CampaignsModule } from './campaigns/campaigns.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { CaptureModule } from './capture/capture.module';
import { CommonModule } from './common/common.module';
import { EmailModule } from './email/email.module';
import { InvoiceModule } from './invoice/invoice.module';
import { SmsModule } from './sms/sms.module';
import { StoreModule } from './store/store.module';
import { FeaturesModule } from './common/features/features.module';
import { ConfigModule } from './config/config.module';
import { ConsumerModule } from './consumer/consumer.module';
import { PortfolioModule } from './portfolio/portfolio.module';
import { PrismaModule } from './prisma/prisma.module';
import { QueueModule } from './queue/queue.module';

@Module({
  imports: [
    ConfigModule,
    CommonModule,
    PrismaModule,
    QueueModule,
    EmailModule,
    SmsModule,
    CaptureModule,
    InvoiceModule,
    CampaignsModule,
    StoreModule,
    FeaturesModule,
    AdminModule,
    AuthModule,
    ConsumerModule,
    AiServicesModule,
    PortfolioModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}

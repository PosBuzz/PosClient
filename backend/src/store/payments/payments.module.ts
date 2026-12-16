import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ConversionModule } from '../tracking/conversion.module';
import { GatewayTokenService } from './gateway-token.service';
import { PaymentGatewaysService } from './payment-gateways.service';
import { PaymentOrdersService } from './payment-orders.service';
import { PaymentPipelineService } from './payment-pipeline.service';
import { PaymentRefundService } from './payment-refund.service';

/**
 * The payment pipeline of the Online Store (PLAN 13.2, D-096): gateway settings with sealed credentials, payment attempts,
 * the verify-then-record pipeline, refunds and the payment side of web orders. It has no controllers of its own: the store
 * module (public routes, which need the signature guard and the store limiter) and the admin module register them.
 * It depends on the global features and config modules only, so the Returns module and the worker can use it too.
 */
@Module({
  imports: [PrismaModule, ConversionModule],
  providers: [
    GatewayTokenService,
    PaymentGatewaysService,
    PaymentPipelineService,
    PaymentRefundService,
    PaymentOrdersService,
  ],
  exports: [
    GatewayTokenService,
    PaymentGatewaysService,
    PaymentPipelineService,
    PaymentRefundService,
    PaymentOrdersService,
  ],
})
export class PaymentsModule {}

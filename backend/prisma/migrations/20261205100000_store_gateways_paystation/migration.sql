-- Online Store: PayStation joins the payment gateways (additive only)
ALTER TYPE "PaymentGatewayId" ADD VALUE IF NOT EXISTS 'PAYSTATION';

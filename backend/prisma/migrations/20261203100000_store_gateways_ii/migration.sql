-- Online Store step 9: aamarPay, ShurjoPay, PortWallet and EPS join the payment gateways (additive only)
ALTER TYPE "PaymentGatewayId" ADD VALUE IF NOT EXISTS 'AAMARPAY';
ALTER TYPE "PaymentGatewayId" ADD VALUE IF NOT EXISTS 'SHURJOPAY';
ALTER TYPE "PaymentGatewayId" ADD VALUE IF NOT EXISTS 'PORTWALLET';
ALTER TYPE "PaymentGatewayId" ADD VALUE IF NOT EXISTS 'EPS';

-- An IPN that names only the gateway's own reference (PortWallet's invoice id) is matched to our attempt through this
CREATE INDEX "payment_attempts_consumer_id_gateway_gateway_ref_idx" ON "payment_attempts"("consumer_id", "gateway", "gateway_ref");

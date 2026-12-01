import { startBkashMock } from './bkash-mock';
import { startSslcommerzMock } from './sslcommerz-mock';

/**
 * Runs both gateway mocks for local QA and the Playwright journey:
 * `npx tsx test/payment-mocks/run.ts <sslcommerzPort> <bkashPort>`. Point the backend at them with
 * SSLCOMMERZ_SANDBOX_URL and BKASH_SANDBOX_URL. Stops on SIGTERM. Logs nothing but the two addresses.
 */
async function main() {
  const [sslPort, bkashPort] = process.argv.slice(2).map(Number);
  const ssl = await startSslcommerzMock({ port: sslPort || undefined });
  const bkash = await startBkashMock({ port: bkashPort || undefined });
  console.log(
    `Payment mocks ready: sslcommerz ${ssl.origin} bkash ${bkash.origin}`,
  );
  const stop = async () => {
    await Promise.all([ssl.close(), bkash.close()]);
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
}
void main();

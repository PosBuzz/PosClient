import { startAamarpayMock } from './aamarpay-mock';
import { startBkashMock } from './bkash-mock';
import { startEpsMock } from './eps-mock';
import { startPaystationMock } from './paystation-mock';
import { startPortwalletMock } from './portwallet-mock';
import { startShurjopayMock } from './shurjopay-mock';
import { startSslcommerzMock } from './sslcommerz-mock';

/**
 * Runs the gateway mocks for local QA and the Playwright journeys:
 * `npx tsx test/payment-mocks/run.ts <sslcommerzPort> <bkashPort> <aamarpayPort> <shurjopayPort> <portwalletPort> <epsPort> <paystationPort>`. Point the
 * backend at them with SSLCOMMERZ_SANDBOX_URL, BKASH_SANDBOX_URL, AAMARPAY_SANDBOX_URL, SHURJOPAY_SANDBOX_URL,
 * PORTWALLET_SANDBOX_URL, EPS_SANDBOX_URL and PAYSTATION_SANDBOX_URL. Stops on SIGTERM. Logs nothing but the addresses.
 */
async function main() {
  const [
    sslPort,
    bkashPort,
    aamarPort,
    shurjoPort,
    portPort,
    epsPort,
    paystationPort,
  ] = process.argv.slice(2).map(Number);
  const ssl = await startSslcommerzMock({ port: sslPort || undefined });
  const bkash = await startBkashMock({ port: bkashPort || undefined });
  const aamar = await startAamarpayMock({ port: aamarPort || undefined });
  const shurjo = await startShurjopayMock({ port: shurjoPort || undefined });
  const port = await startPortwalletMock({ port: portPort || undefined });
  const eps = await startEpsMock({ port: epsPort || undefined });
  const paystation = await startPaystationMock({
    port: paystationPort || undefined,
  });
  console.log(
    `Payment mocks ready: sslcommerz ${ssl.origin} bkash ${bkash.origin} aamarpay ${aamar.origin} shurjopay ${shurjo.origin} portwallet ${port.origin} eps ${eps.origin} paystation ${paystation.origin}`,
  );
  const stop = async () => {
    await Promise.all(
      [ssl, bkash, aamar, shurjo, port, eps, paystation].map((mock) =>
        mock.close(),
      ),
    );
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
}
void main();

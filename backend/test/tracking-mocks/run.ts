import { startMetaMock } from './meta-mock';

/**
 * Runs the Meta mock for local QA and the Playwright journey: `npx tsx test/tracking-mocks/run.ts <port>`. Point the API
 * and the worker at it with META_GRAPH_URL. Stops on SIGTERM. Logs nothing but its address.
 */
async function main() {
  const [port] = process.argv.slice(2).map(Number);
  const meta = await startMetaMock({ port: port || undefined });
  console.log(`Meta mock ready: ${meta.origin}`);
  const stop = async () => {
    await meta.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop());
  process.on('SIGINT', () => void stop());
}
void main();

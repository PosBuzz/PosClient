import './timezone';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker/worker.module';
import { WorkerRuntimeService } from './worker/worker-runtime.service';

/**
 * Entry point of the background worker: the same codebase and image as the API, a different process (PLAN section 20.1).
 * No HTTP listener. SIGTERM / SIGINT stop it gracefully: it finishes the running jobs and the relay's batch, then exits.
 */
async function bootstrap() {
  const logger = new Logger('Worker');
  const app = await NestFactory.createApplicationContext(WorkerModule);
  const runtime = app.get(WorkerRuntimeService);
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.log(`${signal} received.`);
    // Drain first: Nest would otherwise close Prisma before the relay's last batch commits.
    runtime
      .drain()
      .then(() => app.close())
      .then(() => process.exit(0))
      .catch((error) => {
        logger.error(`Shutdown failed: ${String(error)}`);
        process.exit(1);
      });
  };
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.once('SIGINT', () => stop('SIGINT'));
}

bootstrap().catch((error) => {
  new Logger('Worker').error(`Could not start: ${String(error)}`);
  process.exit(1);
});

import { Test } from '@nestjs/testing';
import { InjectionToken, Type } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp } from '../../src/app.setup';
import { ConfigService } from '../../src/config/config.service';
import { PrismaService } from '../../src/prisma/prisma.service';

export async function createTestApp(opts?: {
  overrides?: [InjectionToken, unknown][];
  /** Extra controllers, for tests that probe a decorator on a route that exists only in the test */
  controllers?: Type<unknown>[];
}) {
  // Import only after setupFiles / optional-infrastructure tests set their flags.
  const { AppModule } = await import('../../src/app.module');
  const builder = Test.createTestingModule({
    imports: [AppModule],
    controllers: opts?.controllers,
  });
  for (const [token, value] of opts?.overrides ?? []) {
    builder.overrideProvider(token).useValue(value);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    rawBody: true,
  });
  app.useLogger(false);
  configureApp(app, app.get(ConfigService));
  try {
    await app.init();
    // One listener on 127.0.0.1 for supertest. Left to itself it listens on a wildcard port for every request, and on
    // macOS that can be a port another local program already holds on 127.0.0.1, which then receives the request (random
    // 404s, "socket hang up", timeouts).
    await app.listen(0, '127.0.0.1');
    return { app, moduleRef, prisma: app.get(PrismaService) };
  } catch (error) {
    await app.close();
    throw error;
  }
}

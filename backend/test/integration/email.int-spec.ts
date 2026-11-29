import * as request from 'supertest';
import { AdminPermission } from '../../src/auth/enums/adminPermissions.enum';
import { api } from '../helpers/http';
import { EMAIL_PROVIDER } from '../../src/email/email.types';
import { InMemoryEmailProvider } from '../../src/email/providers/in-memory-email.provider';
import { EmailService } from '../../src/email/email.service';
import { signSvix } from '../../src/email/svix-signature';
import { createAdmin, createTenant } from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';

const SECRET = `whsec_${Buffer.from('integration-test-webhook-secret!').toString('base64')}`;

describe('email: provider, suppression and the Resend webhook (real Postgres)', () => {
  const db = getPrisma();
  const provider = new InMemoryEmailProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;

  beforeAll(async () => {
    process.env.RESEND_WEBHOOK_SECRET = SECRET;
    context = await createTestApp({ overrides: [[EMAIL_PROVIDER, provider]] });
  });
  afterAll(async () => {
    await context.app.close();
    delete process.env.RESEND_WEBHOOK_SECRET;
    await disconnect();
  });
  beforeEach(async () => {
    await resetDb();
    provider.reset();
  });

  const post = (
    body: object,
    opts: { secret?: string; id?: string; ts?: number; badSig?: boolean } = {},
  ) => {
    const raw = JSON.stringify(body);
    const id = opts.id ?? `msg_${Math.random().toString(36).slice(2)}`;
    const ts = opts.ts ?? Math.floor(Date.now() / 1000);
    const signature = opts.badSig
      ? 'v1,AAAA'
      : signSvix(opts.secret ?? SECRET, id, ts, raw);
    return request(context.app.getHttpServer())
      .post('/api/v1/webhooks/resend')
      .set('Host', 'localhost')
      .set('Content-Type', 'application/json')
      .set('svix-id', id)
      .set('svix-timestamp', String(ts))
      .set('svix-signature', signature)
      .send(raw);
  };

  const event = (type: string, to: string, extra: object = {}) => ({
    type,
    created_at: new Date().toISOString(),
    data: { email_id: 'em_1', to: [to], from: 'x@y.z', subject: 's', ...extra },
  });

  it('[BE-EMAIL-060] a signed bounce event suppresses the address, with no CSRF token or cookie', async () => {
    const response = await post(
      event('email.bounced', 'Gone@Example.com', {
        bounce: { type: 'Permanent', subType: 'General', message: 'x' },
      }),
    );
    expect(response.status).toBe(200);
    const row = await db.emailSuppression.findUniqueOrThrow({
      where: { email: 'gone@example.com' },
    });
    expect(row.reason).toBe('BOUNCED');
    expect(row.detail).toBe('Permanent / General');
  });

  it('[BE-EMAIL-061] a bad signature, a wrong secret and a stale timestamp are refused and change nothing', async () => {
    const body = event('email.complained', 'a@example.com');
    expect((await post(body, { badSig: true })).status).toBe(401);
    expect(
      (
        await post(body, {
          secret: `whsec_${Buffer.from('some-other-secret-some-other-sec').toString('base64')}`,
        })
      ).status,
    ).toBe(401);
    expect(
      (await post(body, { ts: Math.floor(Date.now() / 1000) - 3600 })).status,
    ).toBe(401);
    const unsigned = await request(context.app.getHttpServer())
      .post('/api/v1/webhooks/resend')
      .set('Host', 'localhost')
      .send(body);
    expect(unsigned.status).toBe(401);
    expect(await db.emailSuppression.count()).toBe(0);
  });

  it('[BE-EMAIL-062] a complaint suppresses; a transient bounce and a delivered event do not; unknown events still answer 200', async () => {
    expect(
      (await post(event('email.complained', 'spam@example.com'))).status,
    ).toBe(200);
    expect(
      (
        await post(
          event('email.bounced', 'soft@example.com', {
            bounce: { type: 'Transient', subType: 'MailboxFull' },
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (await post(event('email.delivered', 'ok@example.com'))).status,
    ).toBe(200);
    expect((await post(event('email.opened', 'ok@example.com'))).status).toBe(
      200,
    );
    const emails = (await db.emailSuppression.findMany()).map(
      (row) => row.email,
    );
    expect(emails).toEqual(['spam@example.com']);
  });

  it('[BE-EMAIL-063] a delivered or bounced event updates the send log row of that message', async () => {
    const service = context.app.get(EmailService);
    await service.send({
      to: 'dest@example.com',
      subject: 'S',
      html: '<p>x</p>',
      text: 'x',
      kind: 'test',
    });
    const row = await db.emailLog.findFirstOrThrow({
      where: { to_email: 'dest@example.com' },
    });
    expect(row.status).toBe('SENT');
    await post(
      event('email.delivered', 'dest@example.com', {
        email_id: row.provider_message_id,
      }),
    );
    expect(
      (await db.emailLog.findUniqueOrThrow({ where: { id: row.id } })).status,
    ).toBe('DELIVERED');
  });

  it('[BE-EMAIL-064] after a bounce, EmailService.send refuses that address, in any letter case, and sends to others', async () => {
    const service = context.app.get(EmailService);
    await post(
      event('email.bounced', 'dead@example.com', {
        bounce: { type: 'Permanent', subType: 'General' },
      }),
    );
    await expect(
      service.send({
        to: 'DEAD@example.com',
        subject: 'S',
        html: 'x',
        text: 'x',
        kind: 'test',
      }),
    ).resolves.toEqual({ status: 'suppressed' });
    expect(provider.sent).toHaveLength(0);
    await expect(
      service.send({
        to: 'live@example.com',
        subject: 'S',
        html: 'x',
        text: 'x',
        kind: 'test',
      }),
    ).resolves.toMatchObject({ status: 'sent' });
    const logged = await db.emailLog.findMany({ orderBy: { id: 'asc' } });
    expect(logged.map((row) => row.status)).toEqual(['SUPPRESSED', 'SENT']);
  });

  it('[BE-EMAIL-065] {EmailSuppressionService.listFlaggedAdmins} lists shop admins and super-admins on the list, not other staff or other addresses', async () => {
    const tenant = await createTenant(db, { maxBranches: 1 });
    const staff = await tenant.user([]);
    const admin = await createAdmin(db, { email: 'boss@example.com' });
    await db.emailSuppression.createMany({
      data: [
        { email: tenant.adminUser.email.toLowerCase(), reason: 'BOUNCED' },
        { email: staff.email, reason: 'BOUNCED' },
        { email: admin.email.toLowerCase(), reason: 'COMPLAINED' },
        { email: 'nobody@example.com', reason: 'BOUNCED' },
      ],
    });
    const { EmailSuppressionService } = await import(
      '../../src/email/email-suppression.service'
    );
    const flagged = await context.app
      .get(EmailSuppressionService)
      .listFlaggedAdmins();
    expect(flagged.map((row) => [row.kind, row.email.toLowerCase()])).toEqual([
      ['super_admin', admin.email.toLowerCase()],
      ['shop_admin', tenant.adminUser.email.toLowerCase()],
    ]);
  });

  it('[BE-EMAIL-066] the flagged-admins and suppression-list routes need the super-admin `security` permission', async () => {
    const tenant = await createTenant(db, { maxBranches: 1 });
    const allowed = await createAdmin(db);
    const without = await createAdmin(db, {}, [AdminPermission.show_consumers]);
    await db.emailSuppression.create({
      data: { email: tenant.adminUser.email.toLowerCase(), reason: 'BOUNCED' },
    });
    const http = api(context.app);
    const ok = await http.asAdmin(allowed).get('/admin/email/flagged-admins');
    expect(ok.status).toBe(200);
    expect(ok.body).toHaveLength(1);
    expect(
      (await http.asAdmin(allowed).get('/admin/email/suppressions')).body,
    ).toHaveLength(1);
    expect(
      (await http.asAdmin(without).get('/admin/email/flagged-admins')).status,
    ).toBe(403);
    expect(
      (await http.as(tenant.adminUser).get('/admin/email/flagged-admins'))
        .status,
    ).toBe(401);
    expect(
      (await http.anonymous().get('/admin/email/suppressions')).status,
    ).toBe(401);
  });
});

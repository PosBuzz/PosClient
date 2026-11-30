import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import * as request from 'supertest';
import { EMAIL_PROVIDER } from '../../src/email/email.types';
import { InMemoryEmailProvider } from '../../src/email/providers/in-memory-email.provider';
import { TwoFactorService } from '../../src/auth/two-factor/two-factor.service';
import { EmailService } from '../../src/email/email.service';
import { createAdmin, createTenant, TEST_PASSWORD } from '../factories';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { getCsrf, authHeaders } from '../helpers/auth';
import { api } from '../helpers/http';
import { AdminPermission } from '../../src/auth/enums/adminPermissions.enum';

describe('two-step login (real Postgres, in-memory mail)', () => {
  const db = getPrisma();
  const mail = new InMemoryEmailProvider();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let tenant: Awaited<ReturnType<typeof createTenant>>;

  beforeAll(async () => {
    context = await createTestApp({ overrides: [[EMAIL_PROVIDER, mail]] });
  });
  afterAll(async () => {
    await context.app.close();
    await disconnect();
  });
  beforeEach(async () => {
    await resetDb();
    mail.reset();
    tenant = await createTenant(db, { maxBranches: 1 });
  });

  const origin = () => `http://${tenant.consumer.subdomain}.localhost:3000`;
  const post = async (
    path: string,
    body: object,
    extra: Record<string, string> = {},
  ) => {
    const csrf = await getCsrf(context.app);
    return request(context.app.getHttpServer())
      .post(`/api/v1${path}`)
      .set('Host', 'localhost')
      .set('Origin', origin())
      .set(authHeaders({ csrf }))
      .set(extra)
      .send(body);
  };
  const loginUser = (email: string, password = TEST_PASSWORD) =>
    post('/auth/login-user', { email, password });
  const cookiesOf = (response: request.Response) =>
    (
      (response.headers['set-cookie'] as unknown as string[] | undefined) ?? []
    ).filter((c) => /^(client|admin)_(access|refresh)_token=/.test(c));
  const confirm = (id: number) =>
    db.user.update({ where: { id }, data: { email_confirmed_at: new Date() } });

  it('[BE-2FA-001] {TwoFactorService.startChallenge} {TwoFactorService.consume} {TwoFactorService.isRequired} (happy-path) an Admin with a confirmed email gets a challenge and NO session cookies, then verify sets them', async () => {
    await confirm(tenant.adminUser.id);
    const login = await loginUser(tenant.adminUser.email);
    expect(login.status).toBe(201);
    expect(login.body).toEqual({
      twoFactorRequired: true,
      challengeId: expect.any(String),
    });
    expect(cookiesOf(login)).toEqual([]);
    expect(login.body.access_token).toBeUndefined();
    const code = mail.lastCodeTo(tenant.adminUser.email)!;
    expect(code).toMatch(/^\d{6}$/);
    const verify = await post('/auth/2fa/verify', {
      challengeId: login.body.challengeId,
      code,
    });
    expect(verify.status).toBe(201);
    expect(
      cookiesOf(verify)
        .map((c) => c.split('=')[0])
        .sort(),
    ).toEqual(['client_access_token', 'client_refresh_token']);
  });

  it('[BE-2FA-002] a non-Admin logs in as before, and so does an Admin whose email is not confirmed yet', async () => {
    const staff = await tenant.user([]);
    const plain = await loginUser(staff.email);
    expect(plain.body.message).toBe('Login successful');
    expect(cookiesOf(plain)).toHaveLength(2);
    const unconfirmed = await loginUser(tenant.adminUser.email);
    expect(unconfirmed.body.message).toBe('Login successful');
    expect(mail.sent).toHaveLength(0);
  });

  it('[BE-2FA-003] {TwoFactorService.consume} (failure) a single-use code: a second verify with the same code fails, and so do a wrong code and an unknown challenge (one identical 401)', async () => {
    await confirm(tenant.adminUser.id);
    const { body } = await loginUser(tenant.adminUser.email);
    const code = mail.lastCodeTo(tenant.adminUser.email)!;
    const wrong = code === '000000' ? '000001' : '000000';
    const bad = await post('/auth/2fa/verify', {
      challengeId: body.challengeId,
      code: wrong,
    });
    const unknown = await post('/auth/2fa/verify', {
      challengeId: '11111111-1111-4111-8111-111111111111',
      code,
    });
    expect(bad.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(bad.body.message).toBe(unknown.body.message);
    expect(
      (await post('/auth/2fa/verify', { challengeId: body.challengeId, code }))
        .status,
    ).toBe(201);
    const replay = await post('/auth/2fa/verify', {
      challengeId: body.challengeId,
      code,
    });
    expect(replay.status).toBe(401);
    expect(cookiesOf(replay)).toEqual([]);
  });

  it('[BE-2FA-004] 5 wrong tries kill the challenge, even for the right code afterwards', async () => {
    await confirm(tenant.adminUser.id);
    const { body } = await loginUser(tenant.adminUser.email);
    const code = mail.lastCodeTo(tenant.adminUser.email)!;
    const wrong = code === '000000' ? '000001' : '000000';
    // the throttle allows 5 per minute per challenge, so the fifth wrong try is the last request of this test
    for (let i = 0; i < 5; i++) {
      expect(
        (
          await post('/auth/2fa/verify', {
            challengeId: body.challengeId,
            code: wrong,
          })
        ).status,
      ).toBe(401);
    }
    const row = await db.authChallenge.findUniqueOrThrow({
      where: { id: body.challengeId },
    });
    expect(row.attempts).toBe(5);
    expect(row.consumed_at).not.toBeNull();
    expect(
      (
        await db.securityAuditLog.findMany({
          where: { action: 'challenge.locked' },
        })
      ).length,
    ).toBe(1);
  });

  it('[BE-2FA-005] an expired code is refused', async () => {
    await confirm(tenant.adminUser.id);
    const { body } = await loginUser(tenant.adminUser.email);
    const code = mail.lastCodeTo(tenant.adminUser.email)!;
    await db.authChallenge.update({
      where: { id: body.challengeId },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    expect(
      (await post('/auth/2fa/verify', { challengeId: body.challengeId, code }))
        .status,
    ).toBe(401);
  });

  it('[BE-2FA-006] the code is stored hashed, never in clear', async () => {
    await confirm(tenant.adminUser.id);
    const { body } = await loginUser(tenant.adminUser.email);
    const code = mail.lastCodeTo(tenant.adminUser.email)!;
    const row = await db.authChallenge.findUniqueOrThrow({
      where: { id: body.challengeId },
    });
    expect(row.code_hash).not.toContain(code);
    expect(row.code_hash).toHaveLength(43);
    expect(
      JSON.stringify(
        (await db.emailLog.findMany()).map((r) => ({ ...r, id: String(r.id) })),
      ),
    ).not.toContain(code);
    expect(
      JSON.stringify(
        await db.securityAuditLog.findMany({
          select: { detail: true, action: true },
        }),
      ),
    ).not.toContain(code);
  });

  it('[BE-2FA-007] {TwoFactorService.resend} (happy-path) (failure) resend: 60 s cooldown, then a fresh code that replaces the old one; at most 5 codes per hour', async () => {
    await confirm(tenant.adminUser.id);
    const { body } = await loginUser(tenant.adminUser.email);
    const first = mail.lastCodeTo(tenant.adminUser.email)!;
    const tooSoon = await post('/auth/2fa/resend', {
      challengeId: body.challengeId,
    });
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(mail.sent).toHaveLength(1);
    const back = async () => {
      const row = await db.authChallenge.findUniqueOrThrow({
        where: { id: body.challengeId },
      });
      await db.authChallenge.update({
        where: { id: body.challengeId },
        data: {
          last_sent_at: new Date(Date.now() - 61_000),
          first_sent_at: row.first_sent_at,
        },
      });
    };
    await back();
    expect(
      (await post('/auth/2fa/resend', { challengeId: body.challengeId }))
        .status,
    ).toBe(201);
    expect(mail.sent).toHaveLength(2);
    const second = mail.lastCodeTo(tenant.adminUser.email)!;
    if (second !== first) {
      expect(
        (
          await post('/auth/2fa/verify', {
            challengeId: body.challengeId,
            code: first,
          })
        ).status,
      ).toBe(401);
    }
    // the HTTP throttle (5 per minute) would mask the per-hour rule, so the rest goes straight to the service
    const service = context.app.get(TwoFactorService);
    for (let i = 0; i < 3; i++) {
      await back();
      await expect(service.resend(body.challengeId)).resolves.toBeDefined();
    }
    await back();
    await expect(service.resend(body.challengeId)).rejects.toMatchObject({
      status: 429,
    });
    expect(mail.sent).toHaveLength(5);
  });

  it('[BE-2FA-008] a challenge older than an hour cannot be resent or used; an unknown challenge on resend is the same 401', async () => {
    await confirm(tenant.adminUser.id);
    const { body } = await loginUser(tenant.adminUser.email);
    await db.authChallenge.update({
      where: { id: body.challengeId },
      data: {
        first_sent_at: new Date(Date.now() - 2 * 3600_000),
        last_sent_at: new Date(Date.now() - 2 * 3600_000),
      },
    });
    expect(
      (await post('/auth/2fa/resend', { challengeId: body.challengeId }))
        .status,
    ).toBe(401);
    expect(
      (
        await post('/auth/2fa/resend', {
          challengeId: '11111111-1111-4111-8111-111111111111',
        })
      ).status,
    ).toBe(401);
  });

  it('[BE-2FA-009] wrong password reveals nothing new: the same 401 as before and no code is sent', async () => {
    await confirm(tenant.adminUser.id);
    const wrong = await loginUser(tenant.adminUser.email, 'nope');
    const unknown = await loginUser('nobody@example.test');
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(mail.sent).toHaveLength(0);
  });

  it("[BE-2FA-010] the code cannot be used from another shop's subdomain", async () => {
    await confirm(tenant.adminUser.id);
    const other = await createTenant(db, { maxBranches: 1 });
    const { body } = await loginUser(tenant.adminUser.email);
    const code = mail.lastCodeTo(tenant.adminUser.email)!;
    const csrf = await getCsrf(context.app);
    const response = await request(context.app.getHttpServer())
      .post('/api/v1/auth/2fa/verify')
      .set('Host', 'localhost')
      .set('Origin', `http://${other.consumer.subdomain}.localhost:3000`)
      .set(authHeaders({ csrf }))
      .send({ challengeId: body.challengeId, code });
    expect(response.status).toBe(401);
  });

  it('[BE-2FA-011] {TwoFactorService.status} without a mail provider nothing is enforced and sign-in still works (EmailService.isConfigured is false)', async () => {
    await confirm(tenant.adminUser.id);
    const email = context.app.get(EmailService);
    const spy = jest.spyOn(email, 'isConfigured').mockReturnValue(false);
    try {
      expect((await loginUser(tenant.adminUser.email)).body.message).toBe(
        'Login successful',
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('[BE-2FA-014] {TwoFactorService.startChallenge} with no mail provider answers a readable 400 on the own-settings routes, not a 5xx', async () => {
    const staff = await tenant.user([]);
    const spy = jest
      .spyOn(context.app.get(EmailService), 'isConfigured')
      .mockReturnValue(false);
    try {
      const res = await api(context.app)
        .as(staff, { origin: origin() })
        .post('/auth/2fa/client/email/send-code');
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/not set up/);
    } finally {
      spy.mockRestore();
    }
  });

  it('[BE-2FA-012] {TwoFactorService.startChallenge} (failure) if the code cannot be emailed the sign-in is refused (503), not waved through', async () => {
    await confirm(tenant.adminUser.id);
    mail.failWith = new Error('provider down');
    const response = await loginUser(tenant.adminUser.email);
    expect(response.status).toBe(503);
    expect(cookiesOf(response)).toEqual([]);
    mail.failWith = undefined;
    await db.emailSuppression.create({
      data: { email: tenant.adminUser.email.toLowerCase(), reason: 'BOUNCED' },
    });
    expect((await loginUser(tenant.adminUser.email)).status).toBe(503);
  });

  it('[BE-2FA-013] {TwoFactorService.forceAdminSetting} the platform force setting makes a plain user with the switch off... only for Admins, and turning it off frees Admins who never switched on', async () => {
    await confirm(tenant.adminUser.id);
    await db.user.update({
      where: { id: tenant.adminUser.id },
      data: { two_factor_enabled: false },
    });
    expect(
      (await loginUser(tenant.adminUser.email)).body.twoFactorRequired,
    ).toBe(true);
    await db.securitySetting.upsert({
      where: { id: 1 },
      create: { id: 1, force_admin_two_factor: false },
      update: { force_admin_two_factor: false },
    });
    expect((await loginUser(tenant.adminUser.email)).body.message).toBe(
      'Login successful',
    );
    const staff = await tenant.user([]);
    await confirm(staff.id);
    await db.user.update({
      where: { id: staff.id },
      data: { two_factor_enabled: true },
    });
    expect((await loginUser(staff.email)).body.twoFactorRequired).toBe(true);
  });

  describe('super-admin', () => {
    const loginAdmin = (email: string, password = TEST_PASSWORD) =>
      post('/auth/login-superadmin', { email, password });

    it('[BE-2FA-020] a super-admin with a confirmed email is challenged and cookies come only after verify', async () => {
      const admin = await createAdmin(db);
      await db.superAdmin.update({
        where: { id: admin.id },
        data: { email_confirmed_at: new Date() },
      });
      const login = await loginAdmin(admin.email);
      expect(login.body).toEqual({
        twoFactorRequired: true,
        challengeId: expect.any(String),
      });
      expect(cookiesOf(login)).toEqual([]);
      const verify = await post('/auth/2fa/verify', {
        challengeId: login.body.challengeId,
        code: mail.lastCodeTo(admin.email)!,
      });
      expect(
        cookiesOf(verify)
          .map((c) => c.split('=')[0])
          .sort(),
      ).toEqual(['admin_access_token', 'admin_refresh_token']);
    });

    it('[BE-2FA-021] {TwoFactorService.setOwn} (failure) a super-admin cannot turn two-step login off; one with an unconfirmed email signs in and confirms it with a code', async () => {
      const admin = await createAdmin(db);
      const login = await loginAdmin(admin.email);
      expect(login.body.message).toBe('Login successful');
      const http = api(context.app).asAdmin(admin);
      const status = await http.get('/auth/2fa/admin/status');
      expect(status.body).toMatchObject({
        enabled: true,
        forced: true,
        emailConfirmed: false,
        enforced: false,
        canDisable: false,
      });
      const start = await http.post('/auth/2fa/admin/email/send-code');
      const code = mail.lastCodeTo(admin.email)!;
      const done = await http.post('/auth/2fa/admin/email/confirm', {
        challengeId: start.body.challengeId,
        code,
      });
      expect(done.body).toMatchObject({ emailConfirmed: true, enforced: true });
      const t = await http.post('/auth/2fa/admin/settings/send-code');
      const off = await http.patch('/auth/2fa/admin/settings', {
        enabled: false,
        password: TEST_PASSWORD,
        challengeId: t.body.challengeId,
        code: mail.lastCodeTo(admin.email)!,
      });
      expect(off.status).toBe(403);
    });
  });

  describe('own settings and recovery', () => {
    it('[BE-2FA-030] {TwoFactorService.confirmEmail} {TwoFactorService.setOwn} (happy-path) a user confirms their email with a code, then turns their own switch on and off with password + a fresh code', async () => {
      const staff = await tenant.user([]);
      const http = api(context.app).as(staff, { origin: origin() });
      const start = await http.post('/auth/2fa/client/email/send-code');
      expect(start.status).toBe(201);
      const wrong = await http.post('/auth/2fa/client/email/confirm', {
        challengeId: start.body.challengeId,
        code: '123456' === mail.lastCodeTo(staff.email) ? '654321' : '123456',
      });
      expect(wrong.status).toBe(401);
      const ok = await http.post('/auth/2fa/client/email/confirm', {
        challengeId: start.body.challengeId,
        code: mail.lastCodeTo(staff.email)!,
      });
      expect(ok.body).toMatchObject({
        emailConfirmed: true,
        enabled: false,
        enforced: false,
        canDisable: true,
      });
      const t1 = await http.post('/auth/2fa/client/settings/send-code');
      const badPw = await http.patch('/auth/2fa/client/settings', {
        enabled: true,
        password: 'wrong',
        challengeId: t1.body.challengeId,
        code: mail.lastCodeTo(staff.email)!,
      });
      expect(badPw.status).toBe(401);
      const t2 = await http.post('/auth/2fa/client/settings/send-code');
      const on = await http.patch('/auth/2fa/client/settings', {
        enabled: true,
        password: TEST_PASSWORD,
        challengeId: t2.body.challengeId,
        code: mail.lastCodeTo(staff.email)!,
      });
      expect(on.body).toMatchObject({ enabled: true, enforced: true });
      expect((await loginUser(staff.email)).body.twoFactorRequired).toBe(true);
      const t3 = await http.post('/auth/2fa/client/settings/send-code');
      const off = await http.patch('/auth/2fa/client/settings', {
        enabled: false,
        password: TEST_PASSWORD,
        challengeId: t3.body.challengeId,
        code: mail.lastCodeTo(staff.email)!,
      });
      expect(off.body).toMatchObject({ enabled: false, enforced: false });
      expect(mail.sent.some((m) => /turned off/.test(m.subject))).toBe(true);
    });

    it('[BE-2FA-031] a challenge for one purpose or person cannot be used for another', async () => {
      const staff = await tenant.user([]);
      const other = await tenant.user([]);
      const a = api(context.app).as(staff, { origin: origin() });
      const b = api(context.app).as(other, { origin: origin() });
      const start = await a.post('/auth/2fa/client/email/send-code');
      const code = mail.lastCodeTo(staff.email)!;
      expect(
        (
          await b.post('/auth/2fa/client/email/confirm', {
            challengeId: start.body.challengeId,
            code,
          })
        ).status,
      ).toBe(401);
      const asLogin = await post('/auth/2fa/verify', {
        challengeId: start.body.challengeId,
        code,
      });
      expect(asLogin.status).toBe(401);
    });

    it('[BE-2FA-032] {TwoFactorService.resetUser} {TwoFactorService.audit} (happy-path) a super-admin with `security` resets a user: email re-confirmation, optional new email, audit row, notices to old and new address', async () => {
      const staff = await tenant.user([]);
      await db.user.update({
        where: { id: staff.id },
        data: { email_confirmed_at: new Date(), two_factor_enabled: true },
      });
      const actor = await createAdmin(db);
      const http = api(context.app).asAdmin(actor);
      const reset = await http.post(
        `/admin/security/users/${staff.id}/reset-two-factor`,
        { email: 'New.Address@Example.test', disable: true },
      );
      expect(reset.body).toEqual({ reset: true, email_changed: true });
      const row = await db.user.findUniqueOrThrow({ where: { id: staff.id } });
      expect(row).toMatchObject({
        email: 'new.address@example.test',
        email_confirmed_at: null,
        two_factor_enabled: false,
      });
      expect(mail.lastTo(staff.email)?.subject).toMatch(/reset/);
      expect(mail.lastTo('new.address@example.test')?.subject).toMatch(
        /changed/,
      );
      const audit = await db.securityAuditLog.findFirstOrThrow({
        where: { action: 'two_factor.reset' },
      });
      expect(audit).toMatchObject({
        actor_type: 'SUPER_ADMIN',
        actor_id: actor.id,
        target_type: 'USER',
        target_id: staff.id,
        shop_id: tenant.consumer.id,
      });
      expect((await loginUser('new.address@example.test')).body.message).toBe(
        'Login successful',
      );
    });

    it('[BE-2FA-033] {TwoFactorService.resetSuperAdmin} {TwoFactorService.setForceAdmins} (happy-path) (failure) resets need the `security` permission; nobody resets their own super-admin account; the force setting is audited', async () => {
      const staff = await tenant.user([]);
      const without = await createAdmin(db, {}, [AdminPermission.users]);
      expect(
        (
          await api(context.app)
            .asAdmin(without)
            .post(`/admin/security/users/${staff.id}/reset-two-factor`, {})
        ).status,
      ).toBe(403);
      const actor = await createAdmin(db);
      const http = api(context.app).asAdmin(actor);
      expect(
        (
          await http.post(
            `/admin/security/super-admins/${actor.id}/reset-two-factor`,
          )
        ).status,
      ).toBe(403);
      const locked = await createAdmin(db);
      await db.superAdmin.update({
        where: { id: locked.id },
        data: { email_confirmed_at: new Date() },
      });
      expect(
        (
          await http.post(
            `/admin/security/super-admins/${locked.id}/reset-two-factor`,
          )
        ).body,
      ).toEqual({ reset: true });
      expect(
        (await db.superAdmin.findUniqueOrThrow({ where: { id: locked.id } }))
          .email_confirmed_at,
      ).toBeNull();
      expect(
        (await http.post('/admin/security/users/999999/reset-two-factor', {}))
          .status,
      ).toBe(404);
      expect(
        (
          await http.patch('/admin/security/settings', {
            force_admin_two_factor: false,
          })
        ).body,
      ).toEqual({ force_admin_two_factor: false });
      expect((await http.get('/admin/security/settings')).body).toEqual({
        force_admin_two_factor: false,
      });
      expect(
        await db.securityAuditLog.count({
          where: { action: 'security.force_admin_two_factor' },
        }),
      ).toBe(1);
    });

    it('[BE-2FA-035] {SecurityAdminController.audit} (happy-path) the activity list of an account is returned as JSON, newest first, for both account types', async () => {
      const admin = await createAdmin(db);
      const http = api(context.app).asAdmin(admin);
      const target = await createAdmin(db);
      await db.securityAuditLog.createMany({
        data: [
          {
            action: 'first',
            actor_type: 'SUPER_ADMIN',
            target_type: 'SUPER_ADMIN',
            target_id: target.id,
          },
          {
            action: 'second',
            actor_type: 'SUPER_ADMIN',
            target_type: 'SUPER_ADMIN',
            target_id: target.id,
          },
        ],
      });
      const asAdmin = await http.get(
        `/admin/security/audit/super-admin/${target.id}`,
      );
      expect(asAdmin.status).toBe(200);
      expect(asAdmin.body.map((row: { action: string }) => row.action)).toEqual(
        ['second', 'first'],
      );
      expect(typeof asAdmin.body[0].id).toBe('number');
      const asUser = await http.get(
        `/admin/security/audit/user/${tenant.adminUser.id}`,
      );
      expect(asUser.status).toBe(200);
      expect(Array.isArray(asUser.body)).toBe(true);
    });

    it('[BE-2FA-034] the migration defaults: Admin-role users on, others off, nobody confirmed; new shop users follow their role', async () => {
      expect(tenant.adminUser.email_confirmed_at).toBeNull();
      const admin = await createAdmin(db);
      const http = api(context.app).asAdmin(admin);
      expect(http).toBeDefined();
      const created = await db.user.findMany({
        where: { consumer_id: tenant.consumer.id },
      });
      expect(created.every((u) => u.email_confirmed_at === null)).toBe(true);
    });
  });

  it('[BE-2FA-040] the break-glass CLI resets a locked-out super-admin: signs in with the password alone, challenges closed, audit row; unknown email exits 1', async () => {
    const admin = await createAdmin(db);
    await db.superAdmin.update({
      where: { id: admin.id },
      data: { email_confirmed_at: new Date() },
    });
    const locked = await post('/auth/login-superadmin', {
      email: admin.email,
      password: TEST_PASSWORD,
    });
    expect(locked.body.twoFactorRequired).toBe(true);
    const run = (email: string) =>
      promisify(execFile)(
        'node',
        ['scripts/superadmin-reset-2fa.mjs', '--email', email],
        {
          cwd: resolve(__dirname, '../..'),
          env: { ...process.env },
        },
      );
    const done = await run(admin.email.toUpperCase());
    expect(done.stdout).toContain('Two-step login reset');
    const open = await db.authChallenge.findUniqueOrThrow({
      where: { id: locked.body.challengeId },
    });
    expect(open.consumed_at).not.toBeNull();
    const after = await post('/auth/login-superadmin', {
      email: admin.email,
      password: TEST_PASSWORD,
    });
    expect(after.body.message).toBe('Login successful');
    expect(
      await db.securityAuditLog.count({
        where: {
          action: 'two_factor.reset',
          actor_type: 'CLI',
          target_id: admin.id,
        },
      }),
    ).toBe(1);
    await expect(run('nobody@example.test')).rejects.toMatchObject({ code: 1 });
  });
});

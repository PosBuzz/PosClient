import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEmail, resetTwoFactor } from './superadmin-reset-2fa.mjs';

test('parseEmail reads --email in both forms, lower-cases, and rejects junk', () => {
  assert.equal(parseEmail(['--email', ' Boss@Example.com ']), 'boss@example.com');
  assert.equal(parseEmail(['--email=a@b.co']), 'a@b.co');
  assert.equal(parseEmail([]), null);
  assert.equal(parseEmail(['--email', 'not-an-email']), null);
  assert.equal(parseEmail(['--email']), null);
});

test('resetTwoFactor clears the confirmation, closes challenges and audits; unknown email returns null', async () => {
  const calls = [];
  const op = (name) => (arg) => (calls.push([name, arg]), { name });
  const prisma = {
    superAdmin: { findFirst: async ({ where }) => (where.email.equals === 'a@b.co' ? { id: 7, email: 'a@b.co' } : null), update: op('update') },
    authChallenge: { updateMany: op('challenges') },
    securityAuditLog: { create: op('audit') },
    $transaction: async (ops) => ops,
  };
  assert.equal(await resetTwoFactor(prisma, 'x@y.co'), null);
  assert.deepEqual(calls, []);
  assert.deepEqual(await resetTwoFactor(prisma, 'a@b.co'), { id: 7, email: 'a@b.co' });
  assert.deepEqual(calls.map((c) => c[0]), ['update', 'challenges', 'audit']);
  assert.equal(calls[0][1].data.email_confirmed_at, null);
  assert.equal(calls[2][1].data.actor_type, 'CLI');
});

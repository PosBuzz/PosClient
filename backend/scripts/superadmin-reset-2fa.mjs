// Break-glass recovery for a super-admin locked out of two-step login (docs/online-store/PLAN.md section 21.2):
//
//   npm run superadmin:reset-2fa -- --email someone@example.com
//
// Needs shell access to the server (that is the point: it is the only path that does not go through the app). It marks the
// account's email as unconfirmed, so the next sign-in needs only the password and the person confirms the email again
// (which switches the code step back on); it also closes any open code challenges and sessions, and writes an audit row.
// It never prints or changes the password. DATABASE_URL comes from the environment or backend/.env.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function parseEmail(argv) {
  const index = argv.indexOf('--email');
  const value = index >= 0 ? argv[index + 1] : undefined;
  const inline = argv.find((arg) => arg.startsWith('--email='))?.slice('--email='.length);
  const email = (inline ?? value ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function loadDotenv() {
  if (process.env.DATABASE_URL) return;
  try {
    const file = resolve(fileURLToPath(new URL('..', import.meta.url)), '.env');
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (match && process.env[match[1]] === undefined) {
        process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
      }
    }
  } catch {
    // no .env: DATABASE_URL must be in the environment
  }
}

export async function resetTwoFactor(prisma, email) {
  const admin = await prisma.superAdmin.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { id: true, email: true },
  });
  if (!admin) return null;
  await prisma.$transaction([
    prisma.superAdmin.update({
      where: { id: admin.id },
      data: { email_confirmed_at: null, refresh_token: null },
    }),
    prisma.authChallenge.updateMany({
      where: { subject_type: 'SUPER_ADMIN', subject_id: admin.id, consumed_at: null },
      data: { consumed_at: new Date() },
    }),
    prisma.securityAuditLog.create({
      data: {
        action: 'two_factor.reset',
        actor_type: 'CLI',
        target_type: 'SUPER_ADMIN',
        target_id: admin.id,
        detail: { via: 'superadmin:reset-2fa' },
      },
    }),
  ]);
  return admin;
}

async function main() {
  const email = parseEmail(process.argv.slice(2));
  if (!email) {
    console.error('Usage: npm run superadmin:reset-2fa -- --email <super-admin email>');
    process.exit(2);
  }
  loadDotenv();
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient();
  try {
    const admin = await resetTwoFactor(prisma, email);
    if (!admin) {
      console.error(`No super-admin with the email ${email}.`);
      process.exit(1);
    }
    console.log(
      `Two-step login reset for ${admin.email} (id ${admin.id}). They can sign in with the password; ` +
        'the app will ask them to confirm their email again, which turns the code step back on.',
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

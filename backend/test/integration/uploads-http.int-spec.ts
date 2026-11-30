import { ConsumerPermission } from '../../src/auth/enums/consumerPermissions.enum';
import { signCloudinaryParams } from '../../src/consumer/uploads/cloudinary-signature.util';
import { ConfigService } from '../../src/config/config.service';
import { createTestApp } from '../helpers/app';
import { disconnect, getPrisma, resetDb } from '../helpers/db';
import { api } from '../helpers/http';
import { findViolations } from '../helpers/invariants';
import { createTenant } from '../factories';

const SECRET = 'integration-test-secret-not-real';
const ENV = {
  CLOUDINARY_CLOUD_NAME: 'demo-cloud',
  CLOUDINARY_API_KEY: '123456',
  CLOUDINARY_API_SECRET: SECRET,
};

describe('signed Cloudinary uploads over HTTP', () => {
  const db = getPrisma();
  let context: Awaited<ReturnType<typeof createTestApp>>;
  let shopA: Awaited<ReturnType<typeof createTenant>>;
  let shopB: Awaited<ReturnType<typeof createTenant>>;

  beforeAll(async () => {
    Object.assign(process.env, ENV);
    context = await createTestApp();
  });
  afterAll(async () => {
    await context.app.close();
    for (const key of Object.keys(ENV)) delete process.env[key];
    await disconnect();
  });
  beforeEach(async () => {
    await resetDb();
    shopA = await createTenant(db);
    shopB = await createTenant(db);
  });
  afterEach(async () => {
    expect(await findViolations(db)).toEqual([]);
  });

  const as = async (tenant: typeof shopA, permissions: ConsumerPermission[]) =>
    api(context.app).as(await tenant.user(permissions));

  it('[BE-UPL-020] POST /consumer/uploads/signature returns a signature that verifies against the API secret, for the caller’s own folder', async () => {
    const session = await as(shopA, [ConsumerPermission.companyProfile]);
    const response = await session.post('/consumer/uploads/signature', {
      purpose: 'shop_logo',
    });
    expect(response.status).toBe(201);
    const body = response.body;
    expect(body).toMatchObject({
      cloud_name: 'demo-cloud',
      api_key: '123456',
      folder: `consumers/${shopA.consumer.id}/brand`,
      allowed_formats: 'jpg,jpeg,png,webp',
      max_bytes: 3 * 1024 * 1024,
      upload_url: 'https://api.cloudinary.com/v1_1/demo-cloud/image/upload',
    });
    expect(body.signature).toBe(
      signCloudinaryParams(
        {
          allowed_formats: body.allowed_formats,
          folder: body.folder,
          timestamp: body.timestamp,
        },
        SECRET,
      ),
    );
    expect(body.expires_at).toBe(body.timestamp + 3600);
    expect(Math.abs(body.timestamp - Date.now() / 1000)).toBeLessThan(60);
    expect(JSON.stringify(body)).not.toContain(SECRET);
  });

  it('[BE-UPL-021] a folder or shop id sent by the browser is ignored: shop B’s user can never obtain shop A’s folder', async () => {
    const session = await as(shopB, [ConsumerPermission.add_product]);
    const response = await session.post('/consumer/uploads/signature', {
      purpose: 'product_image',
      folder: `consumers/${shopA.consumer.id}/products`,
      consumer_id: shopA.consumer.id,
    });
    expect(response.status).toBe(201);
    expect(response.body.folder).toBe(
      `consumers/${shopB.consumer.id}/products`,
    );
    expect(response.body.folder).not.toContain(`/${shopA.consumer.id}/`);
  });

  it('[BE-UPL-022] the permission is checked per purpose; anonymous is 401; an unknown purpose is a readable 400', async () => {
    const withoutPermission = await as(shopA, [ConsumerPermission.sales]);
    const denied = await withoutPermission.post('/consumer/uploads/signature', {
      purpose: 'brand_logo',
    });
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({
      statusCode: 403,
      message: 'You do not have permission to upload this kind of image.',
      error: 'Forbidden',
    });

    const profileOnly = await as(shopA, [ConsumerPermission.companyProfile]);
    expect(
      (
        await profileOnly.post('/consumer/uploads/signature', {
          purpose: 'product_image',
        })
      ).status,
    ).toBe(403);

    const editor = await as(shopA, [ConsumerPermission.edit_product]);
    expect(
      (
        await editor.post('/consumer/uploads/signature', {
          purpose: 'brand_logo',
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await api(context.app)
          .anonymous()
          .post('/consumer/uploads/signature', { purpose: 'shop_logo' })
      ).status,
    ).toBe(401);

    const unknown = await profileOnly.post('/consumer/uploads/signature', {
      purpose: 'documents',
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.message).toBe(
      'Purpose must be one of: shop_logo, brand_logo, product_image, store_media, masking_document.',
    );
    const missing = await profileOnly.post('/consumer/uploads/signature', {});
    expect(missing.status).toBe(400);
  });

  it('[BE-UPL-023] without the Cloudinary settings the endpoint answers a readable 503 (and signs nothing)', async () => {
    const config = context.app.get(ConfigService, { strict: false });
    const secret = jest
      .spyOn(config, 'cloudinaryApiSecret', 'get')
      .mockReturnValue(undefined);
    try {
      const session = await as(shopA, [ConsumerPermission.companyProfile]);
      const response = await session.post('/consumer/uploads/signature', {
        purpose: 'shop_logo',
      });
      expect(response.status).toBe(503);
      expect(response.body).toEqual({
        statusCode: 503,
        message:
          'Image uploads are not set up yet. Please contact PosBuzz support.',
        error: 'Service Unavailable',
      });
    } finally {
      secret.mockRestore();
    }
  });
});

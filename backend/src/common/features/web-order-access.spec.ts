import { webOrderAccess } from './web-order-access';

const features = (has: boolean) => ({ has: jest.fn().mockResolvedValue(has) });

describe('web order access', () => {
  it('[BE-PERM-001] with the Online Store, seeing needs orders.view or orders, changing needs orders, and nothing needs neither', async () => {
    const store = features(true);
    expect(await webOrderAccess(store, 1, ['sales'])).toEqual({
      view: false,
      manage: false,
    });
    expect(
      await webOrderAccess(store, 1, ['sales', 'online_store.orders.view']),
    ).toEqual({
      view: true,
      manage: false,
    });
    expect(
      await webOrderAccess(store, 1, ['sales', 'online_store.orders']),
    ).toEqual({
      view: true,
      manage: true,
    });
    expect(await webOrderAccess(store, 1, undefined)).toEqual({
      view: false,
      manage: false,
    });
  });

  it('[BE-PERM-002] a shop without the Online Store keeps full access with Sales, as before: its roles cannot hold the new keys', async () => {
    expect(await webOrderAccess(features(false), 1, ['sales'])).toEqual({
      view: true,
      manage: true,
    });
  });
});

import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FeatureGuard } from './feature.guard';
import { REQUIRED_FEATURE } from './feature-metadata';

function setup(
  required: string | string[] | undefined,
  user: unknown,
  has = true,
) {
  const reflector = new Reflector();
  const getAllAndOverride = jest.fn().mockReturnValue(required);
  reflector.getAllAndOverride = getAllAndOverride;
  const features: any = { has: jest.fn().mockResolvedValue(has) };
  const context: any = {
    getHandler: () => 'handler',
    getClass: () => 'class',
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  };
  return {
    getAllAndOverride,
    features,
    context: context as ExecutionContext,
    guard: new FeatureGuard(reflector, features),
  };
}

describe('FeatureGuard', () => {
  it('[BE-FEAT-006] a route without @RequireFeature is not checked', async () => {
    const { guard, context, features } = setup(undefined, undefined);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(features.has).not.toHaveBeenCalled();
  });

  it('[BE-FEAT-007] a shop with the feature passes; the metadata is read from the handler first, then the class', async () => {
    const { guard, context, features, getAllAndOverride } = setup(
      'online_store',
      {
        consumer_id: '7',
      },
    );
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(features.has).toHaveBeenCalledWith(7, 'online_store');
    expect(getAllAndOverride).toHaveBeenCalledWith(REQUIRED_FEATURE, [
      'handler',
      'class',
    ]);
  });

  it("[BE-FEAT-008] a shop without it gets a 403 that names the feature: Your plan doesn't include <label>.", async () => {
    const { guard, context } = setup('online_store', { consumer_id: 7 }, false);
    const error = await guard.canActivate(context).catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.message).toBe("Your plan doesn't include Online Store.");
    const other = setup('messaging.sms', { consumer_id: 7 }, false);
    await expect(other.guard.canActivate(other.context)).rejects.toThrow(
      "Your plan doesn't include SMS messaging.",
    );
  });

  it('[BE-FEAT-039] several features are any-of: one the shop has lets the request through, none gives a 403 naming them all', async () => {
    const any = setup(['messaging.sms', 'messaging.email'], { consumer_id: 7 });
    any.features.has.mockImplementation(async (_id: number, key: string) => {
      return key === 'messaging.email';
    });
    await expect(any.guard.canActivate(any.context)).resolves.toBe(true);
    expect(any.features.has).toHaveBeenCalledWith(7, 'messaging.sms');
    expect(any.features.has).toHaveBeenCalledWith(7, 'messaging.email');

    const none = setup(
      ['messaging.sms', 'messaging.email'],
      { consumer_id: 7 },
      false,
    );
    const error = await none.guard.canActivate(none.context).catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.message).toBe(
      "Your plan doesn't include SMS messaging or Email messaging.",
    );
  });

  it('[BE-FEAT-009] reaching the feature check without a signed-in shop user is a 401, never a pass', async () => {
    const { guard, context, features } = setup('online_store', undefined);
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(features.has).not.toHaveBeenCalled();
  });
});

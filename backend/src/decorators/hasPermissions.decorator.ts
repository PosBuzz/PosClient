import { SetMetadata } from '@nestjs/common';
import { AdminPermission } from 'src/auth/enums/adminPermissions.enum';
import { ConsumerPermission } from 'src/auth/enums/consumerPermissions.enum';
import { GroupPermissionKey } from 'src/common/features/permission-catalog';

export const HasPermissions = (
  permissions: AdminPermission[] | (ConsumerPermission | GroupPermissionKey)[],
) => SetMetadata('permissions', permissions);

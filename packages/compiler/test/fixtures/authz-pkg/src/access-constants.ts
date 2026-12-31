import { BaseController, BasePath, Get } from '@spinajs/http';
import { Access } from '@spinajs/authz-http';
import { BaseSocketController, Command, SocketAccess, SocketController } from '@spinajs/http-socket';
import { SCHEDULER_PERMISSIONS } from '@spinajs/scheduler';

const NOTES = { read: 'notes:read', edit: 'notes:edit' } as const;
const BOTH = [NOTES.read, NOTES.edit];
declare function permissionOf(): string;

@BasePath('permissions')
export class PermissionConstantsController extends BaseController {
  @Get('member')
  @Access(NOTES.read)
  public async member(): Promise<void> {}

  @Get('imported')
  @Access(SCHEDULER_PERMISSIONS.read)
  public async imported(): Promise<void> {}

  @Get('list')
  @Access([SCHEDULER_PERMISSIONS.read, 'notes:read'])
  public async list(): Promise<void> {}

  @Get('spread')
  @Access([...BOTH])
  public async spread(): Promise<void> {}

  @Get('unread')
  @Access(permissionOf())
  public async unread(): Promise<void> {}

  @Get('partly')
  @Access(['notes:read', permissionOf()], { fields: 'none' })
  public async partly(): Promise<void> {}
}

@SocketController('permissions')
export class PermissionConstantsSocket extends BaseSocketController {
  @Command('member')
  @SocketAccess(NOTES.read)
  public async member(): Promise<void> {}

  @Command('list')
  @SocketAccess([SCHEDULER_PERMISSIONS.read, 'notes:read'])
  public async list(): Promise<void> {}

  @Command('unread')
  @SocketAccess(permissionOf())
  public async unread(): Promise<void> {}

  @Command('partly')
  @SocketAccess(['notes:read', permissionOf()])
  public async partly(): Promise<void> {}
}

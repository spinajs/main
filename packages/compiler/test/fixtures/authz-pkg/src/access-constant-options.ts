import { BaseController, BasePath, Get } from '@spinajs/http';
import { Access, fromParam } from '@spinajs/authz-http';
import { BaseSocketController, Command, SocketAccess, SocketController } from '@spinajs/http-socket';
import { OwnerPolicy } from './socket-access.js';

const ALSO = [OwnerPolicy];
const DOC_OPTIONS = { resource: fromParam('id', 'doc'), also: ALSO };

@BasePath('constant')
export class ConstantOptionsController extends BaseController {
  @Get('options/:id')
  @Access('doc:read', DOC_OPTIONS)
  public async options(): Promise<void> {}

  @Get('spread/:id')
  @Access('doc:read', { ...DOC_OPTIONS })
  public async spread(): Promise<void> {}

  @Get('also')
  @Access('doc:read', { also: ALSO })
  public async also(): Promise<void> {}
}

@BasePath('constantclass')
@Access('doc:read', DOC_OPTIONS)
export class ConstantClassOptionsController extends BaseController {
  @Get('plain')
  public async plain(): Promise<void> {}
}

const SOCKET_OPTIONS = { also: ALSO };

@SocketController('constantsocket')
export class ConstantOptionsSocket extends BaseSocketController {
  @Command('ping')
  @SocketAccess('doc:read', SOCKET_OPTIONS)
  public async ping(): Promise<void> {}
}

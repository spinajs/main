import { BaseController, BasePath, Get } from '@spinajs/http';
import { Access } from '@spinajs/authz-http';
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';
import { Share } from './socket-access.js';

const SIGNED = { unfilteredInput: 'the payload is a signed blob' };
const optionsOf = () => ({ unfilteredInput: 'decided when the module loads' });

@SocketController('options')
export class ReasonOptionsSocket extends BaseSocketController {
  @Command('constant')
  @SocketAccess('doc:share', SIGNED)
  public async constant(@Payload() payload: Share): Promise<void> { void payload; }

  @Command('spread')
  @SocketAccess('doc:share', { ...SIGNED })
  public async spread(@Payload() payload: Share): Promise<void> { void payload; }

  @Command('quoted')
  @SocketAccess('doc:share', { 'unfilteredInput': 'checked by the issuer' })
  public async quoted(@Payload() payload: Share): Promise<void> { void payload; }

  @Command('computed')
  @SocketAccess('doc:share', optionsOf())
  public async computed(@Payload() payload: Share): Promise<void> { void payload; }
}

const routeOptionsOf = () => ({ also: [] });

/** `@Access` has no unfilteredInput option, so options it cannot read say nothing about the input filter. */
@BasePath('options')
export class OptionsController extends BaseController {
  @Get('computed')
  @Access('doc:share', routeOptionsOf())
  public async computed(): Promise<void> {}
}

@SocketController('signed')
@SocketAccess('doc:share', SIGNED)
export class SignedSocket extends BaseSocketController {
  @Command('upload')
  public async upload(@Payload() payload: Share): Promise<void> { void payload; }
}

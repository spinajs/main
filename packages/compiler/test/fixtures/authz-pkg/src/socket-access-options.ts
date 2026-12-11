import { BaseController, BasePath, Get } from '@spinajs/http';
import { Access } from '@spinajs/authz-http';
import { BaseSocketController, Command, Payload, SocketAccess, SocketController, fromPayload } from '@spinajs/http-socket';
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

/** `@Access` written above `@SocketAccess` guards nothing on a socket handler (AUTHZ013); the options are those of `@SocketAccess`. */
@SocketController('stacked')
export class StackedAccessSocket extends BaseSocketController {
  @Command('above')
  @Access('doc:read')
  @SocketAccess('doc:share', { unfilteredInput: 'checked by the issuer' })
  public async above(@Payload() payload: Share): Promise<void> { void payload; }
}

@SocketController('stackedclass')
@Access('doc:read')
@SocketAccess('doc:share', SIGNED)
export class StackedClassSocket extends BaseSocketController {
  @Command('upload')
  public async upload(@Payload() payload: Share): Promise<void> { void payload; }
}

/** The subclass's own `@Access` guards nothing; http-socket inherits the base's `@SocketAccess` with its options. */
@SocketController('stackedsub')
@Access('doc:read')
export class StackedSubSocket extends SignedSocket {}

const OPEN = { allowAnonymous: true };
let maybeOpen = { allowAnonymous: false };
const SHARED_DOC = { resource: fromPayload('docId', 'doc') };

@SocketController('anon')
export class AnonymousOptionsSocket extends BaseSocketController {
  @Command('constant')
  @SocketAccess('doc:share', OPEN)
  public async constant(@Payload() payload: Share): Promise<void> { void payload; }

  @Command('spread')
  @SocketAccess('doc:share', { ...OPEN })
  public async spread(@Payload() payload: Share): Promise<void> { void payload; }

  @Command('quoted')
  @SocketAccess('doc:share', { 'allowAnonymous': true })
  public async quoted(@Payload() payload: Share): Promise<void> { void payload; }

  @Command('closed')
  @SocketAccess('doc:share', { allowAnonymous: false })
  public async closed(@Payload() payload: Share): Promise<void> { void payload; }

  @Command('unread')
  @SocketAccess('doc:share', maybeOpen)
  public async unread(@Payload() payload: Share): Promise<void> { void payload; }

  @Command('resource')
  @SocketAccess('doc:share', SHARED_DOC)
  public async resource(@Payload() payload: Share): Promise<void> { void payload; }
}

@SocketController('anonclass')
@SocketAccess('doc:share', OPEN)
export class AnonymousClassSocket extends BaseSocketController {
  @Command('ping')
  public async ping(@Payload() payload: Share): Promise<void> { void payload; }
}

maybeOpen = { allowAnonymous: true };

const RAW_ARGS = ['doc:share', { unfilteredInput: 'raw', allowAnonymous: true, resource: fromPayload('docId', 'doc') }] as const;
const argsOf = (): [string, { unfilteredInput?: string }] => ['doc:share', {}];
const UNREAD_ARGS = argsOf();
const optsOf = (): [{ unfilteredInput?: string }] => [{}];
const UNREAD_OPTS = optsOf();
const NESTED_ARGS = ['doc:share', ...UNREAD_OPTS] as const;

@SocketController('spreadargs')
export class SpreadArgsSocket extends BaseSocketController {
  @Command('tuple')
  @SocketAccess(...RAW_ARGS)
  public async tuple(@Payload() payload: Share): Promise<void> { void payload; }

  @Command('unread')
  @SocketAccess(...UNREAD_ARGS)
  public async unread(@Payload() payload: Share): Promise<void> { void payload; }

  @Command('mixed')
  @SocketAccess('doc:share', ...UNREAD_OPTS)
  public async mixed(@Payload() payload: Share): Promise<void> { void payload; }

  @Command('nested')
  @SocketAccess(...NESTED_ARGS)
  public async nested(@Payload() payload: Share): Promise<void> { void payload; }
}

@SocketController('spreadclass')
@SocketAccess(...UNREAD_ARGS)
export class SpreadArgsClassSocket extends BaseSocketController {
  @Command('ping')
  public async ping(@Payload() payload: Share): Promise<void> { void payload; }
}

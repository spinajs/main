import { BaseController, BasePath, Get } from '@spinajs/http';
import { BaseSocketController, Command, OnEvent, Payload, SocketController, SocketMiddleware, SocketPolicyGroup as Group, UseSocketMiddleware as Mount } from '@spinajs/http-socket';

/** An application's own decorators that happen to be named like the http-socket ones. */
function SocketPolicyGroup(_group: unknown): () => void {
  return () => undefined;
}
function UseSocketMiddleware(..._args: unknown[]): () => void {
  return () => undefined;
}

export class Trace extends SocketMiddleware {}

@SocketController('look')
@UseSocketMiddleware(Trace)
export class LookSocket extends BaseSocketController {
  @Command('ping')
  @SocketPolicyGroup([{ Type: 'OwnerPolicy', Options: [] }])
  @UseSocketMiddleware(Trace)
  @Mount(Trace, 1)
  public async ping(@Payload() payload: string): Promise<void> { void payload; }

  @OnEvent('tick')
  @Mount(Trace)
  public async tick(@Payload() payload: string): Promise<void> { void payload; }
}

@BasePath('pages')
export class PagesController extends BaseController {
  @Get()
  @Group([{ Type: 'OwnerPolicy', Options: [] }])
  public async list(): Promise<void> {}
}

const SHARED_GROUP = [{ Type: 'OwnerPolicy', Options: [2] }];
let reassigned = [{ Type: 'OwnerPolicy', Options: [3] }];

@SocketController('shared')
export class SharedGroupSocket extends BaseSocketController {
  @Command('one')
  @Group(SHARED_GROUP)
  public async one(@Payload() payload: string): Promise<void> { void payload; }

  @Command('two')
  @Group(reassigned)
  public async two(@Payload() payload: string): Promise<void> { void payload; }
}

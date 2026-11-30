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

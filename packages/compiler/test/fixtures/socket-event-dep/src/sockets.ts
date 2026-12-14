import { BaseSocketController, OnEvent, SocketAccess, SocketController } from '@spinajs/http-socket';

@SocketController('feed')
export class FeedSocket extends BaseSocketController {
  @OnEvent('x')
  @SocketAccess('doc:update')
  public async onX(): Promise<void> {}
}

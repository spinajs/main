import { OnEvent, SocketController } from '@spinajs/http-socket';
import { FeedSocket } from '../../socket-event-dep/types/sockets.js';

// http-socket serves `y` with onX and the base guard, `x` with other and none.
@SocketController('app')
export class AppFeed extends FeedSocket {
  @OnEvent('y')
  public override async onX(): Promise<void> {}

  @OnEvent('x')
  public async other(): Promise<void> {}
}

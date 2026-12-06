import { BaseSocketController, OnEvent, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';

export class StrayMessage { public text: string }

@SocketController('stray')
export class StraySocket extends BaseSocketController {
  @OnEvent('note')
  @SocketAccess('chat:write', { allowAnonymous: true })
  public async note(@Payload() payload: StrayMessage): Promise<void> { void payload; }
}

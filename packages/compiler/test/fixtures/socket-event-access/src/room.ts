import { BaseSocketController, Command, OnEvent, Payload, SocketAccess, SocketController, fromPayload } from '@spinajs/http-socket';

export class RoomMessage { public room: string; public text: string }

@SocketController('room')
export class RoomSocket extends BaseSocketController {
  @Command('join')
  @SocketAccess('chat:write', { allowAnonymous: true, resource: fromPayload('room', 'room') })
  public async join(@Payload() payload: RoomMessage): Promise<void> { void payload; }

  @OnEvent('typing')
  @SocketAccess('chat:write', { allowAnonymous: true, resource: fromPayload('room', 'room') })
  public async typing(@Payload() payload: RoomMessage): Promise<void> { void payload; }

  @OnEvent('relay')
  @SocketAccess('chat:relay', { unfilteredInput: 'the payload is relayed as it came' })
  public async relay(@Payload() payload: RoomMessage): Promise<void> { void payload; }

  @OnEvent('seen')
  @SocketAccess('chat:read')
  public async seen(@Payload() payload: RoomMessage): Promise<void> { void payload; }
}

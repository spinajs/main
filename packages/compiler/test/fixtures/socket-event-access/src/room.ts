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

  @OnEvent('left')
  @SocketAccess('chat:read', { allowAnonymous: true })
  public async onLeave(@Payload() payload: RoomMessage): Promise<void> { void payload; }
}

export abstract class LobbyBase extends BaseSocketController {
  @OnEvent('ping')
  @SocketAccess('chat:read', { allowAnonymous: true })
  public async ping(@Payload() payload: RoomMessage): Promise<void> { void payload; }
}

@SocketController('lobby')
export class LobbySocket extends LobbyBase {}

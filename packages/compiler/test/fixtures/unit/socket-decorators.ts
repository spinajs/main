import { BasePolicy } from '@spinajs/http';
import { BaseSocketController, Command, OnEvent, Payload, SocketController, SocketMiddleware, SocketPolicyGroup, UseSocketMiddleware } from '@spinajs/http-socket';

export class StaffPolicy extends BasePolicy { public isEnabled(): boolean { return true; } public async execute(): Promise<void> {} }
export class Quota extends SocketMiddleware {}
export class Audit extends SocketMiddleware {}
export class Move { public id: string }

const MOVE_SCHEMA = { type: 'object', properties: { id: { type: 'string', minLength: 1 } }, required: ['id'] };

@SocketController('board')
@SocketPolicyGroup([{ Type: StaffPolicy, Options: ['board'] }])
@UseSocketMiddleware(Audit)
export class BoardSocket extends BaseSocketController {
  @Command('move')
  @SocketPolicyGroup([{ Type: StaffPolicy, Options: [] }, { Type: 'OwnerPolicy', Options: [1] }])
  @UseSocketMiddleware(Quota, { perMinute: 60 })
  public async move(@Payload(MOVE_SCHEMA) payload: Move): Promise<void> { void payload; }

  @OnEvent('seen')
  @SocketPolicyGroup([])
  public async seen(@Payload({ type: 'object' }) payload: Move): Promise<void> { void payload; }
}

import { Log, Logger } from '@spinajs/log';
import { Argument, Command, InvalidArgumentError } from '@spinajs/cli';
import { RbacCliCommand } from './RbacCliCommand.js';
import { ban, unban } from '../actions.js';

function minutes(value: string): number {
  if (!/^[1-9][0-9]*$/.test(value)) throw new InvalidArgumentError('Expected a whole number of minutes, such as 120.');
  return Number(value);
}

@Command('rbac:user-ban', 'Bans or unbans user')
@Argument('idOrUuid', true, 'numeric id or uuid')
@Argument({ name: 'ban', required: true, description: 'true bans, false unbans', choices: ['true', 'false'], parser: (value) => value === 'true' })
@Argument('duration', false, 'how long should ban last ( in minutes )', 24 * 60, minutes)
@Argument('reason', false, 'reason for ban')
export class BanUser extends RbacCliCommand {
  @Logger('rbac')
  protected Log: Log;

  public async execute(idOrUuid: string, banOrUnban: boolean, duration: number, reason: string): Promise<void> {
    // ban() takes seconds
    await (banOrUnban ? ban(idOrUuid, reason, duration * 60) : unban(idOrUuid));

    this.Log.success({ user: idOrUuid }, banOrUnban ? 'User ${user} banned' : 'User ${user} unbanned');
  }
}

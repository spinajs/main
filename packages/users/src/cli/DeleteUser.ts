import { Log, Logger } from '@spinajs/log';
import { Argument, Command } from '@spinajs/cli';
import { RbacCliCommand } from './RbacCliCommand.js';
import { deleteUser } from '../actions.js';

@Command('rbac:user-delete', 'Soft-deletes user and ends its sessions and tokens')
@Argument('idOrUuid',true, 'numeric id or uuid')
export class DeleteUser extends RbacCliCommand {
  @Logger('rbac')
  protected Log: Log;
  public async execute(idOrUuid: string): Promise<void> {
    await deleteUser(idOrUuid);
    this.Log.success({ user: idOrUuid }, 'User ${user} deleted');
  }
}

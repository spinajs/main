import { Log, Logger } from '@spinajs/log';
import { Argument, Command } from '@spinajs/cli';
import { RbacCliCommand } from './RbacCliCommand.js';
import { activate, deactivate } from '../actions.js';

@Command('rbac:user-activate', 'Sets active or inactive user')
@Argument('idOrUuid', true, 'numeric id or uuid')
@Argument({ name: 'active', required: true, description: 'true activates, false deactivates', choices: ['true', 'false'], parser: (value) => value === 'true' })
export class ActivateUser extends RbacCliCommand {
  @Logger('rbac')
  protected Log: Log;

  public async execute(idOrUuid: string, active: boolean): Promise<void> {
    await (active ? activate(idOrUuid) : deactivate(idOrUuid));

    this.Log.success({ user: idOrUuid }, active ? 'User ${user} activated' : 'User ${user} deactivated');
  }
}

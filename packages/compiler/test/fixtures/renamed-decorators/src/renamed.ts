import { Access as Can, AllowAnonymous as Open, fromParam } from '@spinajs/authz-http';
import { BaseController, BasePath, Get, Policy as Guard } from '@spinajs/http';
import { BaseSocketController, Command, SocketAccess as SocketCan, SocketController, SocketPolicy as SocketGuard } from '@spinajs/http-socket';
import { Hidden as Secret, Model, ModelBase, Primary } from '@spinajs/orm';
import { Schema as Shape } from '@spinajs/validation';
import { OwnerPolicy } from './policy.js';

@Model('accounts')
export class Account extends ModelBase<Account> {
  @Primary() public Id: number;
  @Secret() public Password: string;
}

@Shape({ type: 'object', properties: { Name: { type: 'string', maxLength: 5 } } })
export class AccountFilter {
  public Name: string;
}

@BasePath('renamed')
export class RenamedController extends BaseController {
  @Get('guarded/:id')
  @Can('account:read', { resource: fromParam('id', 'account'), fields: 'filter' })
  public async guarded(): Promise<Account> { return new Account(); }

  @Get('open')
  @Can('account:read')
  @Open()
  public async open(): Promise<AccountFilter> { return new AccountFilter(); }

  @Get('policy')
  @Guard(OwnerPolicy)
  public async policy(): Promise<void> {}
}

@Can('account:read')
export abstract class GuardedBase extends BaseController {}

@SocketController('renamed')
@SocketGuard(OwnerPolicy)
export class RenamedSocket extends BaseSocketController {
  @Command('guarded')
  @SocketCan('account:read', { allowAnonymous: true, fields: 'filter' })
  public async guarded(): Promise<void> {}
}

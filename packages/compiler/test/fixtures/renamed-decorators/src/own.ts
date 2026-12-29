import { BaseController, BasePath, Get } from '@spinajs/http';
import { BaseSocketController, Command, SocketController } from '@spinajs/http-socket';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { Schema as FrameworkSchema } from '@spinajs/validation';

/** The application's own decorators, named like the framework's. */
const own = (..._args: unknown[]): any => () => undefined;
function Access(...args: unknown[]) { return own(...args); }
function AllowAnonymous() { return own(); }
function Policy(...args: unknown[]) { return own(...args); }
function SocketAccess(...args: unknown[]) { return own(...args); }
function SocketPolicy(...args: unknown[]) { return own(...args); }
function Hidden() { return own(); }
function Schema(schema: object) { return FrameworkSchema(schema); }

@Model('labels')
export class Label extends ModelBase<Label> {
  @Primary() public Id: number;
  @Hidden() public Text: string;
}

@Schema({ type: 'object', properties: { Text: { type: 'string', maxLength: 5 } } })
export class LabelFilter {
  public Text: string;
}

@BasePath('own')
export class OwnController extends BaseController {
  @Get('label')
  @Access('label:read', { fields: 'filter' })
  @Policy(LabelFilter)
  public async label(): Promise<Label> { return new Label(); }

  @Get('filter')
  @AllowAnonymous()
  public async filter(): Promise<LabelFilter> { return new LabelFilter(); }
}

@Access('label:read')
export abstract class OwnBase extends BaseController {}

@SocketController('own')
export class OwnSocket extends BaseSocketController {
  @Command('label')
  @Access('label:read')
  @SocketAccess('label:read')
  @SocketPolicy(LabelFilter)
  public async label(): Promise<void> {}
}

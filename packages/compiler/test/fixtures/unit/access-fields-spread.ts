declare function Get(p?: string): MethodDecorator;
declare function Access(permission: string, options?: object): ClassDecorator & MethodDecorator;
declare function accessArgs(): [string, object];
declare function accessOptions(): [object];
declare class BaseController {}
declare class OwnerPolicy {}

const UNREAD_ARGS = accessArgs();
const UNREAD_OPTIONS = accessOptions();
const FILTER_ARGS = ['doc:update', { fields: 'filter', also: [OwnerPolicy] }] as const;
const PLAIN_ARGS = ['doc:read'] as const;

export class SpreadAccessController extends BaseController {
  @Get('tuple') @Access(...FILTER_ARGS) public tuple(): void {}
  @Get('plainTuple') @Access(...PLAIN_ARGS) public plainTuple(): void {}
  @Get('unread') @Access(...UNREAD_ARGS) public unread(): void {}
  @Get('mixed') @Access('doc:read', ...UNREAD_OPTIONS) public mixed(): void {}
}

@Access(...UNREAD_ARGS)
export class UnreadClassController extends BaseController {
  @Get('x') public x(): void {}
}

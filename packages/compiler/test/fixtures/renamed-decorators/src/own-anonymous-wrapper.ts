import { Access, AllowAnonymous as FrameworkAllowAnonymous } from '@spinajs/authz-http';
import { BaseController, BasePath, Get } from '@spinajs/http';

function AllowAnonymous() { return FrameworkAllowAnonymous(); }

@AllowAnonymous()
export abstract class OwnAnonymousBase extends BaseController {}

@BasePath('own-wrapper')
export class OwnWrapperController extends OwnAnonymousBase {
  @Get('wrapped')
  @Access('label:read')
  @AllowAnonymous()
  public async wrapped(): Promise<string> { return ''; }

  @Get('inherited')
  @Access('label:read')
  public async inherited(): Promise<string> { return ''; }
}

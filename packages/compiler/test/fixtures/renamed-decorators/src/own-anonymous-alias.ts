import { Access, AllowAnonymous as FrameworkAllowAnonymous } from '@spinajs/authz-http';
import { BaseController, BasePath, Get } from '@spinajs/http';

const AllowAnonymous = FrameworkAllowAnonymous;

@BasePath('own-alias')
export class OwnAliasController extends BaseController {
  @Get('aliased')
  @Access('label:read')
  @AllowAnonymous()
  public async aliased(): Promise<string> { return ''; }
}

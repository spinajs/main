import { BaseController, BasePath, Post } from '@spinajs/http';
import { Access, UnfilteredInput } from '@spinajs/authz-http';

@BasePath('admin')
@Access('user:create')
@UnfilteredInput('an admin sets the password of a new user')
export class AdminController extends BaseController {
  @Post('users')
  public async create(): Promise<void> {}

  @Post('import')
  @Access('user:import')
  @UnfilteredInput('the import file carries every column')
  public async importUsers(): Promise<void> {}
}

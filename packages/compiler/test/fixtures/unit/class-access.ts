declare function BasePath(p: string): ClassDecorator;
declare function Get(p?: string): MethodDecorator;
import { Access } from '@spinajs/authz-http';
import { AllowAnonymous } from '@spinajs/authz-http';

@BasePath('open')
@Access('admin:all')
@AllowAnonymous()
export class OpenController {
  @Get('ping')
  public ping(): void {}
}

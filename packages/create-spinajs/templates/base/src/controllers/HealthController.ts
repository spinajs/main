import { BaseController, BasePath, Get, Ok, Public } from '@spinajs/http';

@BasePath('health')
@Public('Liveness probe for load balancers and orchestrators')
export class HealthController extends BaseController {
  @Get('/')
  public check() {
    return new Ok({ status: 'ok' });
  }
}

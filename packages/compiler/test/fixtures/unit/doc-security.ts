import { BaseController, BasePath, Get, Ok, Public } from '@spinajs/http';

@BasePath('session')
export class SessionController extends BaseController {
  /**
   * Who is signed in
   * @security cookieAuth
   */
  @Get('whoami')
  @Public('answers an empty identity without a session')
  public whoami(): Ok {
    return new Ok();
  }

  /** @security cookieAuth, bearerAuth */
  @Get('either')
  public either(): Ok {
    return new Ok();
  }

  /** @security [] */
  @Get('open')
  public open(): Ok {
    return new Ok();
  }

  /** @security */
  @Get('blank')
  public blank(): Ok {
    return new Ok();
  }
}

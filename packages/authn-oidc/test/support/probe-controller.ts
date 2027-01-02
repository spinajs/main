import type { ProbeBody } from '@spinajs/authn-testing';
import { BaseController, BasePath, Get, Ok, Req } from '@spinajs/http';
import type { Request } from '@spinajs/http';

export const PROBE_PATH = 'authn-oidc-probe';

/** Answers who the request is for the app, as `@spinajs/authn-testing` asks it. */
@BasePath(PROBE_PATH)
export class ProbeController extends BaseController {
  protected hits = 0;

  @Get('/')
  public probe(@Req() req: Request) {
    const principal = req.storage.AuthnPrincipal;
    this.hits += 1;
    return new Ok({ principal: principal ? { type: principal.type, id: principal.id, authn: principal.authn } : null, clientIp: req.storage.ClientIp ?? null, hits: this.hits } as unknown as ProbeBody);
  }
}

import { BaseController, BasePath, Get, Ok, Policy, Post, Req } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import type { SessionHandle } from '@spinajs/authn/contracts';

import { Authenticated, AuthnSession, FreshAuth, FreshMfaIfEnrolled, FromSession, Identity, MfaSatisfied, NoImpersonationPolicy, NoSession, NoTokenAuthPolicy, NotLoggedPolicy, PendingMfaEnrolment, SessionId } from '../../src/v3/index.js';
import type { AuthnIdentity } from '../../src/v3/index.js';

// The controller scan takes a file's first export, so this file exports nothing else.
/** Test-only routes behind the 3.0 policies, and one that echoes the 3.0 route args. */
@BasePath('authn-policy-probe')
export class AuthnPolicyProbeController extends BaseController {
  @Get('authenticated')
  @Policy(Authenticated)
  public authenticated() {
    return new Ok({ ok: true });
  }

  @Post('fresh')
  @Policy(FreshAuth)
  public fresh(@Req() req: Request) {
    const raw = (req as { rawBody?: Buffer }).rawBody;
    return new Ok({ ok: true, bodyKeys: Object.keys((req.body as object | undefined) ?? {}), rawBody: raw ? raw.toString('utf8') : null });
  }

  @Post('fresh-600')
  @Policy(FreshAuth, 600)
  public fresh600() {
    return new Ok({ ok: true });
  }

  @Get('mfa')
  @Policy(MfaSatisfied)
  public mfa() {
    return new Ok({ ok: true });
  }

  @Get('enrol')
  @Policy(PendingMfaEnrolment)
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy, FreshMfaIfEnrolled])
  public enrol() {
    return new Ok({ ok: true });
  }

  @Get('no-session')
  @Policy(NoSession)
  public noSession() {
    return new Ok({ ok: true });
  }

  @Get('not-logged')
  @Policy(NotLoggedPolicy)
  public notLogged() {
    return new Ok({ ok: true });
  }

  @Get('no-token')
  @Policy(NoTokenAuthPolicy)
  public noToken() {
    return new Ok({ ok: true });
  }

  @Get('no-impersonation')
  @Policy(NoImpersonationPolicy)
  public noImpersonation() {
    return new Ok({ ok: true });
  }

  @Get('args')
  public args(@Identity() identity: AuthnIdentity | null, @AuthnSession() session: SessionHandle | null, @SessionId() sessionId: string | null, @FromSession('cart') cart: unknown) {
    return new Ok({ identity, session, sessionId, cart: cart === undefined ? '<undefined>' : cart });
  }
}

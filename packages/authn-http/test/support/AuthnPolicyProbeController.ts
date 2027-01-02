import { BaseController, BasePath, Get, Ok, Policy, Post, Req } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import type { SessionHandle } from '@spinajs/authn/contracts';

import { Authenticated, AuthnSession, FreshMfa, FromSession, Identity, MfaSatisfied, NoImpersonationPolicy, NoSession, NoTokenAuthPolicy, NotLoggedPolicy, SessionId } from '../../src/v3/index.js';
import type { AuthnIdentity } from '../../src/v3/index.js';
import { POLICY_PROBE_PATH, SuiteFreshAuth, SuiteMfaSatisfied } from '../v3/policy-probe.js';

// The controller scan takes a file's first export, so this file exports nothing else.
/** Test-only routes behind the 3.0 policies, and one that echoes the 3.0 route args. */
@BasePath(POLICY_PROBE_PATH)
export class AuthnPolicyProbeController extends BaseController {
  @Get('authenticated')
  @Policy(Authenticated)
  public authenticated() {
    return new Ok({ ok: true });
  }

  @Post('fresh')
  @Policy(SuiteFreshAuth)
  public fresh(@Req() req: Request) {
    const raw = (req as { rawBody?: Buffer }).rawBody;
    return new Ok({ ok: true, bodyKeys: Object.keys((req.body as object | undefined) ?? {}), rawBody: raw ? raw.toString('utf8') : null });
  }

  @Post('fresh-600')
  @Policy(SuiteFreshAuth, 600)
  public fresh600() {
    return new Ok({ ok: true });
  }

  @Get('mfa')
  @Policy(SuiteMfaSatisfied)
  public mfa() {
    return new Ok({ ok: true });
  }

  /** The gate a step-up opens (A34). */
  @Get('mfa-satisfied')
  @Policy([Authenticated, MfaSatisfied])
  public mfaSatisfied() {
    return new Ok({ ok: true });
  }

  @Get('fresh-mfa')
  @Policy([Authenticated, FreshMfa])
  public freshMfa() {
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

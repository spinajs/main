import { LazyInject, PerChildInstance } from '@spinajs/di';
import { AuthnService } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, Principal } from '@spinajs/authn/contracts';
import type { Request } from '@spinajs/http';

import { AuthnPrincipalResolver } from '../api.js';

/** Authenticates the request by the credentials it carries, when they are of a kind the resolver takes. */
abstract class CredentialPrincipalResolver extends AuthnPrincipalResolver {
  // Lazy: an eager AuthnService builds its checked neighbours, missing in apps without them.
  @LazyInject(AuthnService)
  protected Authn!: Promise<AuthnService>;

  protected abstract readonly kinds: readonly Credentials['kind'][];

  public async resolve(_req: Request, credentials: Credentials | null, ctx: AuthnContext): Promise<Principal | null | undefined> {
    if (!credentials || !this.kinds.includes(credentials.kind)) return undefined;
    const authn = await this.Authn;
    const result = await authn.authenticate(credentials, { ...ctx, purpose: 'request' });
    return result.status === 'success' ? authn.principalOf(result) : null;
  }
}

/** Order 45: jws-assertion and http-signature credentials. The key owner (user, service or agent per the key record) with the key's scope as ceiling (§22.10). */
@PerChildInstance()
export class KeyPrincipalResolver extends CredentialPrincipalResolver {
  public readonly order: number = 45;

  protected readonly kinds = ['jws-assertion', 'http-signature'] as const;
}

/**
 * Order 50: bearer credentials. An spt_ token gives its owner with ceiling.roles = the token's roles plus its Scope ceiling;
 * Scope.agent gives an agent principal, onBehalfOf the owner, delegation 'inherit', ceiling reason 'out_of_scope' (A15).
 * A JWT gives the linked user (§22.9).
 */
@PerChildInstance()
export class TokenPrincipalResolver extends CredentialPrincipalResolver {
  public readonly order: number = 50;

  protected readonly kinds = ['bearer'] as const;
}

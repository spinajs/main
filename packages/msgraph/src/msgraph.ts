import type { IdentityRef, Principal } from '@spinajs/authn/contracts';
import { ProviderTokens, principalIdentity } from '@spinajs/authn-oidc';
import { Config } from '@spinajs/configuration';
import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';

import { GraphClient } from './client.js';
import { ClientSecretGraphTokenSource, DelegatedGraphTokenSource } from './token-source.js';
import type { ClientSecretOptions, GraphTokenSource } from './token-source.js';
import { GraphTransport } from './transport.js';

export interface MsGraphOptions {
  /** The authn.oidc provider whose tokens reach Graph (an entra preset). */
  readonly provider: string | null;
  readonly baseUrl: string;
  readonly retry: { readonly maxAttempts: number; readonly maxWaitMs: number };
  readonly timeoutMs: number;
  readonly files: { readonly maxBytes: number };
}

/** Entry point: a GraphClient acting as a user (delegated) or as the application itself. */
@PerChildInstance()
export class MsGraph extends AsyncService {
  @Config('msgraph')
  protected Options: MsGraphOptions;

  @Autoinject(GraphTransport)
  protected Transport: GraphTransport;

  @Autoinject(ProviderTokens)
  protected Tokens: ProviderTokens;

  public forUser(identity: IdentityRef, opts: { readonly action?: string } = {}): GraphClient {
    const provider = this.Options?.provider;
    if (!provider) throw new InvalidOption('msgraph.provider is not set: name the authn.oidc provider whose tokens reach Microsoft Graph');
    return this.clientOf(new DelegatedGraphTokenSource(this.Tokens, identity, provider, opts.action));
  }

  /** Refuses impersonation, services and anonymous callers (ProviderTokensRefused). */
  public forPrincipal(principal: Principal | undefined, opts: { readonly action?: string } = {}): GraphClient {
    return this.forUser(principalIdentity(principal), opts);
  }

  /** App-only, for code that brings its own client secret; no HTTP route uses it: the permissions are tenant-wide. */
  public appOnly(o: ClientSecretOptions): GraphClient {
    return this.clientOf(new ClientSecretGraphTokenSource(this.Transport, o));
  }

  protected clientOf(tokens: GraphTokenSource): GraphClient {
    return new GraphClient({
      transport: this.Transport,
      tokens,
      baseUrl: this.Options?.baseUrl,
      maxAttempts: this.Options?.retry?.maxAttempts,
      maxWaitMs: this.Options?.retry?.maxWaitMs,
      maxBytes: this.Options?.files?.maxBytes,
      timeoutMs: this.Options?.timeoutMs,
    });
  }
}

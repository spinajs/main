import { Autoinject, Injectable, PerChildInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import './register-schema.js';
import { InvalidOperation } from '@spinajs/exceptions';
import { SessionIssuer, TokenService } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef, PrincipalRef } from '@spinajs/authn/contracts';

/** Ends what an identity is signed in with after a set, a reset or an expiry of its password. A voluntary change keeps the tokens. */
@Injectable()
@PerChildInstance()
export class CredentialRevocation {
  @Config('authn.local.reset.revokeTokens')
  protected RevokeTokens: boolean;

  /** Set once authn-token is installed, whether or not this process imports it. */
  @Config('authn.token.generation.service')
  protected InstalledTokenService: unknown;

  @Autoinject(SessionIssuer, { optional: true })
  protected Sessions: SessionIssuer | undefined;

  @Autoinject(TokenService, { optional: true })
  protected Tokens: TokenService | undefined;

  /** Called before a password is stored: a process that cannot end the sessions and tokens changes nothing. */
  public assertRevocable(): void {
    this.sessions();
    if (this.RevokeTokens) this.tokens();
  }

  /** Ends every session, incl. those where the identity is the impersonator, and with `reset.revokeTokens` every token. */
  public async revoke(id: IdentityRef, ctx: AuthnContext, actor?: PrincipalRef): Promise<void> {
    await this.revokeSessions(id);
    if (this.RevokeTokens) {
      await this.tokens()?.revokeAllFor(id, ctx, actor ? { actor } : undefined);
    }
  }

  public async revokeSessions(id: IdentityRef): Promise<void> {
    await this.sessions().revokeAll(id, { includeImpersonations: true });
  }

  public sessions(): SessionIssuer {
    if (!this.Sessions) {
      throw new InvalidOperation('The sessions of the identity cannot be ended: no SessionIssuer is registered. Import @spinajs/authn-session; for a command, in a module that system.cli.imports lists');
    }
    return this.Sessions;
  }

  protected tokens(): TokenService | undefined {
    if (!this.Tokens && this.InstalledTokenService) {
      throw new InvalidOperation('The tokens of the identity cannot be ended: @spinajs/authn-token is installed but not imported. Import it; for a command, in a module that system.cli.imports lists. To keep tokens, set authn.local.reset.revokeTokens to false');
    }
    return this.Tokens;
  }
}

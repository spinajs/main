import { Autoinject, Container, Injectable, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, AfterContext } from '@spinajs/hooks';

import type { OidcProvider } from '../provider.js';
import { OidcProviders } from '../providers.js';
import type { ProviderTokenKeeper } from './keeper.js';

/** Runs first among the after hooks, so later ones (plan 3's group sync) can ask ProviderTokens for the fresh set. */
export const PROVIDER_TOKEN_KEEP_ORDER = 1000;

@Injectable(ActionHook)
@PerChildInstance()
export class ProviderTokenLoginHook extends ActionHook<'authn.login.identified'> {
  public readonly actions: readonly ActionPattern[] = ['authn.login.identified'];
  public override readonly order = PROVIDER_TOKEN_KEEP_ORDER;

  @Autoinject(Container)
  protected Container: IContainer | undefined;

  /** Tests pass both; in an app both come from OidcProviders. */
  constructor(
    protected readonly keeper?: ProviderTokenKeeper,
    protected readonly providers?: ReadonlyMap<string, OidcProvider>,
  ) {
    super();
  }

  public async after(ctx: AfterContext<'authn.login.identified'>): Promise<void> {
    // After hooks also run when the core refused the login after identifying it (MFA policy, a refusing authn.session.start hook).
    if (ctx.output.status !== 'success' && ctx.output.status !== 'mfa_required') return;
    const app = this.keeper ? undefined : this.appProviders();
    const keeper = this.keeper ?? app?.tokenKeeper;
    if (!keeper) return;
    await keeper.keepHeld(ctx.input, ctx.input.ctx, this.providers ?? app?.providerMap() ?? new Map());
  }

  /**
   * An OIDC login resolved OidcProviders to get its strategy; the hook never builds one, so a container without OIDC
   * (an app that only imports the package) pays nothing and boots nothing here.
   */
  protected appProviders(): OidcProviders | undefined {
    return this.Container?.isResolved(OidcProviders) ? (this.Container.get(OidcProviders) ?? undefined) : undefined;
  }
}

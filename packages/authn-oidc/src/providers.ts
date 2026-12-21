import { Autoinject, AsyncService, Container, DI, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';
import '@spinajs/authn/register-schema';
import '@spinajs/authn-http/register-schema';
import { AuthnAudit } from '@spinajs/authn';
import { AuthenticationStrategy, IdentityLinkStore, IdentityStore, NonceStore, ProviderTokenStore } from '@spinajs/authn/contracts';
import { Log, Logger } from '@spinajs/log';
import { appEnvOf } from '@spinajs/authn-session';
import { publicOriginOf } from '@spinajs/authn-http';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';

import { buildOidcOptions } from './options/options.js';
import type { ConfiguredOidc, OidcOptions } from './options/options.js';
import { OidcHttpClient } from './http/client.js';
import { OidcProvider } from './provider.js';
import { OidcStrategy } from './strategy.js';
import { isRelaxedEnv } from './support.js';
import { OidcIssuerTenants } from './tenants.js';
import { ProviderTokenKeeper } from './tokens/keeper.js';

/**
 * The configured providers (`authn.oidc`) of a container's Configuration, read and checked at boot, each with its
 * OidcProvider (one discovery and one JWKS cache while the container lives) and its OidcStrategy. One per container,
 * as the core's services (D11). Boot fails on any invalid provider.
 */
@PerChildInstance()
export class OidcProviders extends AsyncService {
  @Logger('authn-oidc')
  protected Log: Log;

  @Autoinject(Configuration)
  protected Configuration!: Configuration;

  @Autoinject(OidcHttpClient)
  protected Http!: OidcHttpClient;

  @Autoinject(NonceStore)
  protected Nonces!: NonceStore;

  @Autoinject(IdentityLinkStore)
  protected Links!: IdentityLinkStore;

  @Autoinject(IdentityStore, { optional: true })
  protected Identities: IdentityStore | undefined;

  @Autoinject(OidcIssuerTenants)
  protected Tenants!: OidcIssuerTenants;

  @Config('authn.oidc')
  protected Oidc: ConfiguredOidc;

  @Config('authn.linking')
  protected GlobalLinking: { jit: boolean; byVerifiedEmail: boolean } | undefined;

  @Config('authn.http.publicOrigin')
  protected PublicOrigin: string | null | undefined;

  @Autoinject(Container)
  protected Container: IContainer;

  public options!: OidcOptions;
  public env: string | undefined;
  public linking = { jit: false, byVerifiedEmail: false };
  /** Set at boot when a provider has an `access` block. */
  public tokenKeeper: ProviderTokenKeeper | null = null;
  protected readonly byName = new Map<string, OidcStrategy>();

  public async resolve(): Promise<void> {
    // A @Config read needs the container's Configuration resolved; the env needs the object itself (SR-16).
    this.env = appEnvOf(this.Configuration);
    // === true: the strategy reads these as truthy, and a value set at runtime never went through the schema.
    this.linking = { jit: this.GlobalLinking?.jit === true, byVerifiedEmail: this.GlobalLinking?.byVerifiedEmail === true };
    this.options = buildOidcOptions(this.Oidc, this.env, {
      linking: this.linking,
      log: { warn: (...args: unknown[]) => this.Log?.warn(...(args as Parameters<Log['warn']>)) },
    });
    this.tokenKeeper = await this.buildTokenKeeper();
    if (this.options.providers.size > 0) {
      const identities = this.Identities ?? null;
      const relaxed = isRelaxedEnv(this.env);
      for (const [name, options] of this.options.providers) {
        this.byName.set(name, new OidcStrategy({ provider: new OidcProvider(options, this.Http, this.Nonces, relaxed), links: this.Links, identities, linking: this.linking, tenants: this.Tenants, tokens: this.tokenKeeper }));
      }
    }
    this.warnRequestOrigins();
    await super.resolve();
  }

  /** Null without a provider that has `access`; boot fails when one has it and no ProviderTokenStore is registered. */
  protected async buildTokenKeeper(): Promise<ProviderTokenKeeper | null> {
    const withAccess = [...this.options.providers.values()].filter((o) => o.access !== null);
    if (withAccess.length === 0) return null;
    if (!this.Container.hasRegistered(ProviderTokenStore)) {
      throw new InvalidOption(`authn-oidc: authn.oidc.providers.${withAccess[0].name}.access needs a ProviderTokenStore (register @spinajs/authn-orm's DbProviderTokenStore)`);
    }
    return new ProviderTokenKeeper({
      store: await this.Container.resolve(ProviderTokenStore),
      identities: this.Identities ?? (await this.Container.resolve(IdentityStore)),
      audit: await this.Container.resolve(AuthnAudit),
      log: { warn: (...args: unknown[]) => this.Log?.warn(...(args as Parameters<Log['warn']>)) },
    });
  }

  /**
   * Outside development and test, warns for each provider whose redirect_uri comes from the request's Host, which the
   * client chooses: only the provider's exact match of the registered URI guards it then.
   */
  protected warnRequestOrigins(): void {
    if (isRelaxedEnv(this.env) || publicOriginOf(this.PublicOrigin) !== undefined) return;
    for (const [name, options] of this.options.providers) {
      if (options.redirectUri !== null) continue;
      this.Log?.warn(
        { provider: name },
        'authn-oidc: provider ${provider} builds its redirect_uri (and the default post_logout_redirect_uri) from the request Host; set authn.http.publicOrigin or authn.oidc.providers.${provider}.redirectUri',
      );
    }
  }

  public strategies(): ReadonlyMap<string, OidcStrategy> {
    return this.byName;
  }

  /** Each provider by its `authn.oidc.providers` key. */
  public providerMap(): ReadonlyMap<string, OidcProvider> {
    return new Map([...this.byName].map(([name, s]) => [name, s.provider]));
  }

  /** The strategy of a provider name; throws for an unknown one. */
  public strategy(name: string): OidcStrategy {
    const s = this.byName.get(name);
    if (!s) throw new InvalidArgument(`authn-oidc: no provider named ${JSON.stringify(name)} in authn.oidc.providers`);
    return s;
  }
}

/**
 * Registers one AuthenticationStrategy factory per provider name, named 'oidc:<name>', so `authn.strategies` lists
 * `{ name: 'oidc:<name>', service: 'oidc:<name>' }` (D4). The core's registry finds services by registration name, and
 * one class cannot carry several names, hence one factory per provider. A name already registered in `container` is
 * left as it is.
 */
export function registerOidcStrategies(names: Iterable<string>, container: IContainer = DI.RootContainer): void {
  for (const name of names) {
    const service = `oidc:${name}`;
    if ((container.getRegisteredTypes(AuthenticationStrategy, false) ?? []).some((t) => (t as { name?: unknown }).name === service)) continue;
    const factory = async (c: IContainer) => (await c.resolve(OidcProviders)).strategy(name);
    Object.defineProperty(factory, 'name', { value: service });
    container.register(factory).as(AuthenticationStrategy);
  }
}

/** The provider names of an `authn.oidc` value the schema has validated. */
export function providerNamesOf(config: { readonly providers?: Readonly<Record<string, unknown>> } | undefined): string[] {
  return Object.keys(config?.providers ?? {});
}

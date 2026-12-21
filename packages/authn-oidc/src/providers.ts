import { Autoinject, AsyncService, DI, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';
import '@spinajs/authn/register-schema';
import '@spinajs/authn-http/register-schema';
import { AuthenticationStrategy, IdentityLinkStore, IdentityStore, NonceStore } from '@spinajs/authn/contracts';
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

  @Config('authn.oidc')
  protected Oidc: ConfiguredOidc;

  @Config('authn.linking')
  protected GlobalLinking: { jit: boolean; byVerifiedEmail: boolean } | undefined;

  @Config('authn.http.publicOrigin')
  protected PublicOrigin: string | null | undefined;

  public options!: OidcOptions;
  public env: string | undefined;
  public linking = { jit: false, byVerifiedEmail: false };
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
    if (this.options.providers.size > 0) {
      const nonces = this.requiredNonces();
      const links = this.requiredLinks();
      const identities = this.Identities ?? null;
      const relaxed = isRelaxedEnv(this.env);
      for (const [name, options] of this.options.providers) {
        this.byName.set(name, new OidcStrategy({ provider: new OidcProvider(options, this.Http, nonces, relaxed), links, identities, linking: this.linking }));
      }
    }
    this.warnRequestOrigins();
    await super.resolve();
  }

  /** Every callback claims its state there, so without a store no flow of any provider can complete. */
  protected requiredNonces(): NonceStore {
    // An unregistered NonceStore resolves to the abstract class; an optional inject would miss a store bound as a value.
    if (typeof this.Nonces?.claim !== 'function') {
      const [name] = this.options.providers.keys();
      throw new InvalidOption(`authn-oidc: authn.oidc.providers.${name} needs a NonceStore: import @spinajs/authn-orm (DbNonceStore) or register your own NonceStore`);
    }
    return this.Nonces;
  }

  /** Every login and re-authentication looks its subject up there; without a store each one fails as a wrong credential. */
  protected requiredLinks(): IdentityLinkStore {
    if (typeof this.Links?.find !== 'function') {
      const [name] = this.options.providers.keys();
      throw new InvalidOption(`authn-oidc: authn.oidc.providers.${name} needs an IdentityLinkStore: import @spinajs/authn-orm (DbIdentityLinkStore) or register your own IdentityLinkStore`);
    }
    return this.Links;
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

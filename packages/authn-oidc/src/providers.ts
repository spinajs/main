import { Autoinject, AsyncService, DI, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';
import '@spinajs/authn/register-schema';
import '@spinajs/authn-http/register-schema';
import { AuthenticationStrategy, NonceStore } from '@spinajs/authn/contracts';
import { parseOrigin, requestOrigin, requestProxyTrust } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';
import { appEnvOf } from '@spinajs/authn-session';
import { publicOriginOf } from '@spinajs/authn-http';
import { InvalidArgument } from '@spinajs/exceptions';

import { buildOidcOptions } from './options/options.js';
import type { ConfiguredOidc, OidcOptions } from './options/options.js';
import { OidcHttpClient } from './http/client.js';
import { OidcProvider } from './provider.js';
import { OidcStrategy } from './strategy.js';
import { isDevOrTestEnv } from '@spinajs/configuration-common';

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

  @Config('authn.oidc')
  protected Oidc: ConfiguredOidc;

  @Config('authn.linking')
  protected GlobalLinking: { jit: boolean; byVerifiedEmail: boolean };

  @Config('authn.http.publicOrigin')
  protected PublicOrigin: string | null | undefined;

  public options!: OidcOptions;
  public env: string | undefined;
  protected readonly byName = new Map<string, OidcStrategy>();

  public async resolve(): Promise<void> {
    // A @Config read needs the container's Configuration resolved; the env needs the object itself (SR-16).
    this.env = appEnvOf(this.Configuration);
    this.options = buildOidcOptions(this.Oidc, this.env, {
      linking: this.GlobalLinking,
      log: { warn: (...args: unknown[]) => this.Log?.warn(...(args as Parameters<Log['warn']>)) },
    });
    const relaxed = isDevOrTestEnv(this.env);
    for (const [name, options] of this.options.providers) {
      this.byName.set(name, new OidcStrategy(new OidcProvider(options, this.Http, this.Nonces, relaxed)));
    }
    this.warnRequestOrigins();
    await super.resolve();
  }

  /**
   * Outside development and test, warns for each provider whose redirect_uri comes from the request's Host, which the
   * client chooses: only the provider's exact match of the registered URI guards it then.
   */
  protected warnRequestOrigins(): void {
    if (isDevOrTestEnv(this.env) || publicOriginOf(this.PublicOrigin) !== undefined) return;
    for (const [name, options] of this.options.providers) {
      if (options.redirectUri !== null) continue;
      this.Log?.warn(
        { provider: name },
        'authn-oidc: provider ${provider} builds its redirect_uri (and the default post_logout_redirect_uri) from the request Host; set authn.http.publicOrigin or authn.oidc.providers.${provider}.redirectUri',
      );
    }
  }

  /**
   * `origin` is where browsers reach the app: `authn.http.publicOrigin`, else the request's own origin, `ownOrigin`. That
   * one follows the proxy trust of the request and is undefined for a `Host` that is no origin. A forged but well-formed
   * `Host` passes: the redirect URIs registered at the provider, or `authn.http.publicOrigin`, guard against it.
   */
  public originsOf(req: Request): { readonly origin: string | undefined; readonly ownOrigin: string | undefined } {
    const ownOrigin = parseOrigin(requestOrigin(req, requestProxyTrust(req)));
    const configured = publicOriginOf(this.PublicOrigin);
    const origin = configured ?? ownOrigin;
    if (origin?.startsWith('http:') && !isDevOrTestEnv(this.env)) {
      this.Log.warnOnce(
        'authn-oidc.http-origin',
        configured === undefined
          ? 'authn-oidc: the default redirect_uri has an http origin; set authn.http.publicOrigin, or behind a TLS proxy authn.http.trustProxy (or http.trustProxy), or the provider redirectUri'
          : 'authn-oidc: authn.http.publicOrigin is an http origin, and so is the default redirect_uri; set it to the https origin the browser uses',
      );
    }
    return { origin, ownOrigin };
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

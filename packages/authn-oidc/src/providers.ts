import { Autoinject, AsyncService, Container, DI, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';
import '@spinajs/authn/register-schema';
import '@spinajs/authn-http/register-schema';
import { AuthenticationStrategy } from '@spinajs/authn/contracts';
import { parseOrigin, requestOrigin, requestProxyTrust } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log-common';
import { authnAppEnv } from '@spinajs/authn/env';
import { publicOriginOf } from '@spinajs/authn-http';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';
import { deepFreeze, omitUndefined } from '@spinajs/util';

import type { OidcClaimPath, OidcClaimsMapping, OidcPreset } from './contracts.js';
import type { ConfiguredOidc, ConfiguredProvider, OidcProviderOptions } from './options/options.js';
import { GENERIC_PRESET, OIDC_PRESETS, resolveEndpoints, resolveIssuer } from './presets.js';
import { OidcProvider } from './provider.js';
import { OidcStrategy } from './strategy.js';
import { checkedUrl, redacted } from './support.js';
import { isDevOrTestEnv } from '@spinajs/configuration-common';

/** nOAuth: claims a user or a tenant admin can change, so they never identify an account. */
const MUTABLE_SUBJECT_CLAIMS = new Set(['email', 'upn', 'preferred_username', 'login', 'name']);

const lastSegment = (p: OidcClaimPath): string => (typeof p === 'string' ? p : p[p.length - 1]);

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

  @Autoinject(Container)
  protected Container!: IContainer;

  @Config('authn.oidc')
  protected Oidc: ConfiguredOidc;

  @Config('authn.linking')
  protected GlobalLinking: { jit: boolean; byVerifiedEmail: boolean };

  @Config('authn.http.publicOrigin')
  protected PublicOrigin: string | null | undefined;

  public env: string | undefined;
  protected readonly byName = new Map<string, OidcStrategy>();

  public async resolve(): Promise<void> {
    // A @Config read needs the container's Configuration resolved; the env needs the object itself (SR-16).
    this.env = authnAppEnv(this.Configuration);
    const relaxed = isDevOrTestEnv(this.env);
    for (const [name, provider] of Object.entries(this.Oidc.providers)) {
      this.byName.set(name, new OidcStrategy(await this.Container.resolve(OidcProvider, [this.optionsOf(name, provider), relaxed])));
    }
    this.warnRequestOrigins();
    await super.resolve();
  }

  /**
   * The preset under the configured values, and what the schema cannot judge: the scheme of a URL depends on the app env.
   * Throws InvalidOption naming the provider and the key; a message never carries a configured value.
   */
  protected optionsOf(name: string, provider: ConfiguredProvider): OidcProviderOptions {
    const at = `authn.oidc.providers.${name}`;
    const preset = provider.preset === undefined ? GENERIC_PRESET : OIDC_PRESETS[provider.preset];
    const { idToken } = preset;
    this.checkUrls(at, provider);
    this.checkRequiredClaims(at, provider);
    const claims = this.claimsOf(at, provider, preset.claims);
    this.warnUnusedLinking(at, provider);

    const scopes = provider.scopes ?? preset.scopes;
    return deepFreeze({
      name,
      strategy: `oidc:${name}` as const,
      preset: provider.preset ?? null,
      idToken,
      issuer: idToken ? resolveIssuer(provider) : null,
      issuerAliases: [...(preset.issuerAliases ?? [])],
      endpoints: idToken ? null : resolveEndpoints(provider),
      clientId: provider.clientId,
      clientSecret: redacted(provider.clientSecret.secret),
      tokenEndpointAuth: provider.tokenEndpointAuth ?? preset.tokenEndpointAuth,
      redirectUri: provider.redirectUri ?? null,
      scopes: idToken && !scopes.includes('openid') ? ['openid', ...scopes] : [...scopes],
      claims,
      algorithms: [...provider.algorithms],
      clockSkewSeconds: provider.clockSkewSeconds,
      // The subject of a plain OAuth2 provider comes from userinfo, so it is always on.
      userinfo: idToken ? (provider.userinfo ?? 'auto') : true,
      requiredClaims: { ...provider.requiredClaims },
      authorizationParams: { ...provider.authorizationParams },
      linking: { ...provider.linking },
      logout: { storeIdToken: provider.logout.storeIdToken, postLogoutRedirectUri: provider.logout.postLogoutRedirectUri ?? null },
    });
  }

  /** Every URL is https outside development and test. */
  protected checkUrls(at: string, provider: ConfiguredProvider): void {
    const relaxed = isDevOrTestEnv(this.env);
    const scheme = relaxed ? 'http or https' : 'https';
    const identifiers = { issuer: 'issuer' in provider ? provider.issuer : undefined, baseUrl: 'baseUrl' in provider ? provider.baseUrl : undefined };
    for (const [key, url] of Object.entries(identifiers)) {
      if (url !== undefined && !checkedUrl(url, { relaxed })) throw new InvalidOption(`${at}.${key} must be an absolute ${scheme} URL without credentials, query or fragment`);
    }
    for (const [key, url] of Object.entries({ redirectUri: provider.redirectUri, 'logout.postLogoutRedirectUri': provider.logout.postLogoutRedirectUri })) {
      if (url !== undefined && !checkedUrl(url, { relaxed, query: true })) throw new InvalidOption(`${at}.${key} must be an absolute ${scheme} URL without credentials or fragment`);
    }
  }

  /** The schema's typeof passes NaN and Infinity, which a JS config file can hold; no claim ever equals them. */
  protected checkRequiredClaims(at: string, { requiredClaims }: ConfiguredProvider): void {
    for (const [k, v] of Object.entries(requiredClaims)) {
      if (typeof v === 'number' && !Number.isFinite(v)) throw new InvalidOption(`${at}.requiredClaims.${k} must be a finite number`);
    }
  }

  protected claimsOf(at: string, provider: ConfiguredProvider, preset: OidcPreset['claims']): OidcClaimsMapping {
    // A member a JS config file set to undefined never overrides the preset's.
    const claims: OidcClaimsMapping = { ...preset, ...omitUndefined(provider.claims ?? {}) };
    if (MUTABLE_SUBJECT_CLAIMS.has(lastSegment(claims.subject).toLowerCase())) {
      throw new InvalidOption(`${at}.claims.subject must be an immutable subject, never email, upn, preferred_username, login or name`);
    }
    return claims;
  }

  protected warnUnusedLinking(at: string, { linking }: ConfiguredProvider): void {
    for (const k of ['jit', 'byVerifiedEmail'] as const) {
      if (linking[k] && !this.GlobalLinking[k]) {
        this.Log.warn({ configPath: at, linkingSwitch: k }, '${configPath}.linking.${linkingSwitch} is on but authn.linking.${linkingSwitch} is off, so it has no effect');
      }
    }
  }

  /**
   * Outside development and test, warns for each provider whose redirect_uri comes from the request's Host, which the
   * client chooses: only the provider's exact match of the registered URI guards it then.
   */
  protected warnRequestOrigins(): void {
    if (isDevOrTestEnv(this.env) || publicOriginOf(this.PublicOrigin) !== undefined) return;
    for (const [name, { provider }] of this.strategies()) {
      if (provider.options.redirectUri !== null) continue;
      this.Log.warn(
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

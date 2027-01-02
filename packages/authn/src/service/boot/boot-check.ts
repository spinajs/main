import { AsyncService, Autoinject, Container, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config, Configuration, FrameworkConfiguration, InvalidConfiguration, explicitAppEnv, isDevOrTestEnv, resolveNamedService } from '@spinajs/configuration';
import { InvalidOption } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { isDefined } from '@spinajs/util';

import { MfaPolicy } from '../../contracts/mfa.js';
import { AuthenticationStrategy } from '../../contracts/strategy.js';
import { AuthnThrottle } from '../../contracts/throttle.js';
import { MfaEnrolments } from '../../flow/mfa-enrolments.js';
import { MFA_POLICY_SERVICE } from '../../flow/select-policy.js';
import type { StrategyEntry } from '../../registry/strategy-registry.js';
import { AUTHN_CONFIGURATION_SCHEMA } from '../../schemas/authn.configuration.js';
import { q } from '../../support/format.js';
import { AUTHN_THROTTLE_SERVICE } from '../../throttle/select.js';
import { clientAddressFindings } from './client-address.js';
import { AUTHN_PUBLIC_COOKIE_SECRET } from './env.js';
import { safeMessage } from './finding.js';
import type { AuthnConfigFinding } from './finding.js';

/** Logged at boot and reported by authn:check-config (topic `env`) when no source names the app env. */
export const AUTHN_ENV_FALLBACK_WARNING = 'No app env is set (--env, APP_ENV or NODE_ENV): the configuration fell back to "development", but authn treats the deployment as production and its secret checks are strict; name the env';

type Topic = AuthnConfigFinding['topic'];

const error = (topic: Topic, message: string): AuthnConfigFinding => ({ topic, level: 'error', message });
const warning = (topic: Topic, message: string): AuthnConfigFinding => ({ topic, level: 'warning', message });

/** The violations a refused configuration names (path and rule, never a value); any other error is thrown on. */
function schemaFindings(e: unknown): AuthnConfigFinding[] {
  if (!(e instanceof InvalidConfiguration)) throw e;
  return e.violations.map((v) => error('schema', `${v.path} ${v.message}`));
}

/**
 * The checks of the authn configuration that a schema cannot express. The boot asks `enforce()`, `authn:check-config`
 * asks `findings()`. Messages name keys, never values.
 */
@PerChildInstance()
export class AuthnBootCheck extends AsyncService {
  // The Configuration and the services are resolved per check, as each may refuse to resolve, which is a finding.
  @Autoinject(Container)
  protected Container: IContainer;

  @Config('authn.strategies')
  protected Strategies: readonly StrategyEntry[];

  @Config('authn.mfa.steps')
  protected MfaSteps: readonly { readonly name: string }[];

  @Config('authn.mfa.policy.service')
  protected PolicyService: string;

  @Config('authn.mfa.encryptionKey')
  protected MfaKey: { readonly secret?: string | null } | undefined;

  @Config('http.cookie.secret')
  protected CookieSecret: string | null | undefined;

  @Config('authn.http.trustProxy')
  protected AuthnTrustProxy: unknown;

  @Config('http.trustProxy')
  protected HttpTrustProxy: unknown;

  @Logger('authn-boot')
  protected Log: Log;

  /** Fails the boot with every error, after it logged the warnings, each once per process. */
  public async enforce(): Promise<void> {
    const config = await this.Container.resolve(Configuration);
    const found = [...this.envFindings(config), ...clientAddressFindings(config), ...(await this.secretFindings(config, await this.policy()))];
    for (const f of found) if (f.level === 'warning') this.Log.warnOnce(f.message, f.message);
    const errors = found.filter((f) => f.level === 'error');
    if (errors.length > 0) throw new InvalidOption(`authn boot refused: ${errors.map((f) => f.message).join('; ')}`);
  }

  /**
   * What the configuration gets wrong, by topic: what the boot refuses, and what it accepts but an operator should fix.
   * Only this asks the MfaEnrolments sources: with authn-orm loaded it opens the authn store (the app database) to look
   * for enrolled MFA steps.
   */
  public async findings(): Promise<AuthnConfigFinding[]> {
    // First, as a read of a refused module throws.
    const refused = await this.refusedBySchema();
    if (refused.length > 0) return refused;

    const config = await this.Container.resolve(Configuration);
    const out = [...this.envFindings(config), ...this.strategyFindings()];
    let policy: MfaPolicy | undefined;
    try {
      policy = await this.policy();
    } catch (e) {
      out.push(error('mfa', safeMessage(e, 'resolving the MFA policy')));
    }
    out.push(...(await this.secretFindings(config, policy)), ...(await this.throttleFindings(config)), ...(await this.enrolmentFindings()));
    if (!isDefined(this.AuthnTrustProxy) && !isDefined(this.HttpTrustProxy)) {
      out.push(warning('proxy', 'Neither authn.http.trustProxy nor http.trustProxy is set: behind a proxy every client has the proxy address, so per-IP throttling and audit see one client (0 says there is no proxy)'));
    }
    out.push(...clientAddressFindings(config));
    return out;
  }

  /**
   * In a CLI process the root Configuration resolves before the authn packages are imported, so their schemas were
   * never applied, or only logged what they refused.
   */
  private async refusedBySchema(): Promise<AuthnConfigFinding[]> {
    let config: Configuration;
    try {
      config = await this.Container.resolve(Configuration);
    } catch (e) {
      return schemaFindings(e);
    }
    if (!(config instanceof FrameworkConfiguration)) return [];
    const out: AuthnConfigFinding[] = [];
    const parts = config.schemasOfLineage().filter((s) => s.$configurationModule.startsWith('authn.'));
    for (const schema of [AUTHN_CONFIGURATION_SCHEMA, ...parts]) {
      try {
        config.validateModule(schema);
      } catch (e) {
        out.push(...schemaFindings(e));
      }
    }
    return out;
  }

  private policy(): Promise<MfaPolicy> {
    return resolveNamedService(this.Container, 'authn.mfa.policy.service', MfaPolicy, MFA_POLICY_SERVICE);
  }

  private envFindings(config: Configuration): AuthnConfigFinding[] {
    return explicitAppEnv(config) === undefined ? [warning('env', AUTHN_ENV_FALLBACK_WARNING)] : [];
  }

  private strategyFindings(): AuthnConfigFinding[] {
    if (this.Strategies.length === 0) return [warning('strategies', 'authn.strategies lists no strategy: nothing can authenticate')];
    const registered = this.Container.getRegisteredNames(AuthenticationStrategy);
    const missing = this.Strategies.filter((e) => !registered.includes(e.service));
    if (missing.length === 0) return [];
    const names = missing.map((e) => `${q(e.name)} (service ${q(e.service)})`).join(', ');
    return [error('strategies', `authn.strategies: no AuthenticationStrategy is registered for ${names}; install the package that provides it`)];
  }

  /**
   * A missing, empty or public secret is an error outside development and test and a warning there; its shape is the
   * schema's. MFA steps that cannot be resolved count as a missing key.
   */
  private async secretFindings(config: Configuration, policy: MfaPolicy | undefined): Promise<AuthnConfigFinding[]> {
    const env = explicitAppEnv(config);
    const weak = (message: string) => (isDevOrTestEnv(env) ? warning('secrets', message) : error('secrets', `${message} (env ${q(env ?? 'unset')})`));
    const out: AuthnConfigFinding[] = [];
    if (!this.CookieSecret) out.push(weak('http.cookie.secret is not set: signed cookies and sessions cannot be trusted'));
    else if (this.CookieSecret === AUTHN_PUBLIC_COOKIE_SECRET) out.push(weak('http.cookie.secret is the public default @spinajs/http ships; set your own'));
    if (this.MfaKey?.secret || !policy) return out;
    try {
      const storing = [...(await policy.steps()).values()].filter((s) => s.storesSecrets).map((s) => q(s.name));
      if (storing.length > 0) out.push(weak(`authn.mfa.encryptionKey.secret is not set, but the MFA step(s) ${storing.join(', ')} store secrets`));
    } catch (e) {
      out.push(weak(`authn.mfa.encryptionKey.secret is not set and the MFA steps cannot be resolved to tell whether they store secrets: ${safeMessage(e, 'resolving the MFA steps')}`));
    }
    return out;
  }

  // What boot refuses: a throttle that cannot be selected, or what the selected one refuses.
  private async throttleFindings(config: Configuration): Promise<AuthnConfigFinding[]> {
    let during = 'selecting the throttle';
    try {
      const throttle = await resolveNamedService(this.Container, 'authn.throttle.service', AuthnThrottle, AUTHN_THROTTLE_SERVICE);
      during = 'checking the throttle configuration';
      await throttle.checkConfiguration?.(config);
      return [];
    } catch (e) {
      return [error('throttle', safeMessage(e, during))];
    }
  }

  /**
   * Confirmed steps of any MfaEnrolments source that authn.mfa.steps does not list: DefaultMfaPolicy refuses the
   * password logins of their users; another authn.mfa.policy.service decides for itself. Names steps only, never an
   * identity.
   */
  private async enrolmentFindings(): Promise<AuthnConfigFinding[]> {
    let sources: readonly MfaEnrolments[];
    try {
      sources = await this.Container.resolve(Array.chainOf(MfaEnrolments));
    } catch (e) {
      return [error('mfa', safeMessage(e, 'resolving the MFA enrolment sources'))];
    }
    const listed = new Set(this.MfaSteps.map((e) => e.name));
    const out: AuthnConfigFinding[] = [];
    const unlisted = new Set<string>();
    for (const source of sources) {
      try {
        for (const name of await source.stepNames()) if (!listed.has(name)) unlisted.add(name);
      } catch (e) {
        out.push(error('mfa', `${safeMessage(e, `reading the enrolled MFA steps from ${source.constructor?.name ?? 'an MfaEnrolments source'}`)}; the password logins it would be asked about are refused while it fails`));
      }
    }
    if (unlisted.size > 0) {
      const names = [...unlisted].map(q).join(', ');
      const effect =
        this.PolicyService === 'DefaultMfaPolicy'
          ? 'their password logins are refused until each is listed'
          : `DefaultMfaPolicy refuses their password logins, but authn.mfa.policy.service names ${q(this.PolicyService)}, which decides; list each step`;
      out.push(error('mfa', `users are enrolled in ${unlisted.size} MFA step(s) authn.mfa.steps does not list (${names}): ${effect}, e.g. for totp install @spinajs/authn-totp and list { name: 'totp', service: 'TotpMfaStep' }`));
    }
    return out;
  }
}

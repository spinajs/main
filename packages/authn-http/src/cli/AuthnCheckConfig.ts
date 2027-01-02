import '@spinajs/authn/register-schema';
import '@spinajs/authn-session/register-schema';
import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { CliCommand, Command } from '@spinajs/cli';
import { Config, Configuration } from '@spinajs/configuration';
import { importIfInstalled } from '@spinajs/util';
import type { AuthnConfigFinding } from '@spinajs/authn/boot';

// The authn packages whose roots register strategies and MFA steps. A CLI process loads no package root, so without
// these the check would report every listed strategy as missing.
const PROVIDER_PACKAGES = ['@spinajs/authn-local', '@spinajs/authn-token', '@spinajs/authn-keys', '@spinajs/authn-oidc', '@spinajs/authn-totp', '@spinajs/authn-webauthn'];

/**
 * Prints one line per finding of authn's AuthnBootCheck, `<level> <topic>: <message>`, to stdout (a report, like
 * migrate-status, not log output). The messages name keys, never values. Sets exit code 1 when any finding is an error.
 * It opens the authn store (the app database, when authn-orm is loaded) to look for enrolled MFA steps.
 */
@Command('authn:check-config', 'Reports what the authn configuration gets wrong; prints key names, never secret values')
export class AuthnCheckConfig extends CliCommand {
  @Config('authn.session.service')
  protected SessionService: string;

  @Config('authn.http.trustProxy')
  protected TrustProxy: unknown;

  @Autoinject(Container)
  protected Container!: IContainer;

  public async execute(): Promise<void> {
    await this.loadProviders();
    // Loaded here, not at module load: the cli dir ships scanned, and the @spinajs/authn root registers its services in
    // every process that imports it.
    await import('@spinajs/authn');
    // The authn.http schema, so the check covers that subtree too, and MemorySessionStore.
    await import('../register-schema.js');
    await import('@spinajs/authn-session');
    const { AuthnBootCheck } = await import('@spinajs/authn/boot');
    const findings = await (await this.Container.resolve(AuthnBootCheck)).findings();
    const store = await this.sessionStoreFinding(findings);
    if (store) findings.push(store);
    const realIp = await this.realIpFinding();
    if (realIp) findings.push(realIp);
    if (findings.length === 0) {
      console.log('authn:check-config: no findings');
      return;
    }
    for (const f of findings) console.log(`${f.level} ${f.topic}: ${f.message}`);
    if (findings.some((f) => f.level === 'error')) process.exitCode = 1;
  }

  /** What the boot refuses of the session store. A store this process did not load cannot be asked and gives no finding. */
  protected async sessionStoreFinding(found: readonly AuthnConfigFinding[]): Promise<AuthnConfigFinding | undefined> {
    // A configuration the schema refuses may not resolve.
    if (found.some((f) => f.topic === 'schema')) return undefined;
    const { SessionProvider } = await import('@spinajs/authn-session');
    const { SessionIssuer } = await import('@spinajs/authn/contracts');
    const { safeMessage } = await import('@spinajs/authn/boot');
    if (!this.Container.getRegisteredNames(SessionProvider).includes(this.SessionService)) return undefined;
    try {
      // As the boot asks: the issuer builds its store with the options of `authn.session`.
      const issuer = await this.Container.resolve(SessionIssuer);
      await issuer.checkConfiguration?.(await this.Container.resolve(Configuration));
      return undefined;
    } catch (e) {
      return { topic: 'session', level: 'error', message: safeMessage(e, 'checking the session store') };
    }
  }

  /** A RealIp replacement that ignores authn.http.trustProxy; judged only when this process registered AuthnRealIp. */
  protected async realIpFinding(): Promise<AuthnConfigFinding | undefined> {
    const { realIpOverrideFinding } = await import('../middleware/client-ip.js');
    if (!realIpOverrideFinding(this.Container, undefined)) return undefined;
    let authnTrust: unknown;
    try {
      authnTrust = this.TrustProxy;
    } catch {
      // A configuration the schema refuses is reported as schema findings; the override is then reported as a warning.
    }
    return realIpOverrideFinding(this.Container, authnTrust);
  }

  /** Registers the strategies and steps of the installed authn packages; an app may install only some of them. */
  protected async loadProviders(): Promise<void> {
    for (const specifier of PROVIDER_PACKAGES) await importIfInstalled(specifier, () => import(specifier));
  }
}

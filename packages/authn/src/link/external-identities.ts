import { Config } from '@spinajs/configuration';
import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { asciiLower, isNonEmptyString } from '@spinajs/util';

import { AuthnAudit } from '../audit/authn-audit.js';
import type { AuthnContext, ExternalSubject, IdentityRef } from '../contracts/credentials.js';
import { IdentityStore } from '../contracts/identity.js';
import { IdentityLinkStore } from '../contracts/link.js';
import type { AuthenticationStrategy, ExternalLinkingSwitches } from '../contracts/strategy.js';

export interface Found {
  readonly id: IdentityRef | null;
  readonly link?: ExternalSubject;
  readonly provisioned?: boolean;
}

const sameEmail = (stored: unknown, verified: string): boolean => isNonEmptyString(stored) && asciiLower(stored) === asciiLower(verified);

/** Which identity an external subject logs in as. AccountLinkService links and unlinks on purpose. */
@PerChildInstance()
export class AuthnExternalIdentities extends AsyncService {
  @Autoinject(IdentityStore, { check: true })
  protected Identities: IdentityStore;

  @Autoinject(IdentityLinkStore, { optional: true })
  protected Links: IdentityLinkStore | undefined;

  @Autoinject(AuthnAudit)
  protected Auditor: AuthnAudit;

  @Config('authn.linking')
  protected Linking!: ExternalLinkingSwitches;

  public async linkedTo(external: ExternalSubject): Promise<IdentityRef | undefined> {
    return (await this.Links?.find(external.provider, external.subject))?.identity;
  }

  /**
   * A linked identity, or one found by verified email or provisioned (then `link` is the subject to link). Each way past
   * an existing link needs the global switch and the strategy's own switch for the provider (K6).
   */
  public async find(s: AuthenticationStrategy, external: ExternalSubject): Promise<Found> {
    if (!this.Links) return { id: null };
    const identity = await this.linkedTo(external);
    if (identity) return { id: identity };
    const global = { jit: this.Linking.jit, byVerifiedEmail: this.Linking.byVerifiedEmail };
    const own = global.jit || global.byVerifiedEmail ? this.linkingOf(s, external) : { jit: false, byVerifiedEmail: false };
    if (global.byVerifiedEmail && own.byVerifiedEmail && external.emailVerified === true && isNonEmptyString(external.email)) {
      // findByLogin also matches login names; only the identity's own stored email may decide.
      const id = await this.Identities.findByLogin(external.email);
      if (id && sameEmail((await this.Identities.display(id))?.email, external.email)) return { id, link: external, provisioned: false };
    }
    if (global.jit && own.jit && typeof this.Identities.provision === 'function') {
      return { id: await this.Identities.provision(external), link: external, provisioned: true };
    }
    return { id: null };
  }

  /** Off when the strategy has no switches, answers anything but booleans, or throws. */
  private linkingOf(s: AuthenticationStrategy, external: ExternalSubject): ExternalLinkingSwitches {
    try {
      const own = s.linkingFor?.(external);
      return { jit: own?.jit === true, byVerifiedEmail: own?.byVerifiedEmail === true };
    } catch {
      return { jit: false, byVerifiedEmail: false };
    }
  }

  public async link(ctx: AuthnContext, s: AuthenticationStrategy, id: IdentityRef, external: ExternalSubject): Promise<void> {
    await this.Links!.link(id, external);
    await this.Auditor.publishIn(ctx, { type: 'identity.link', outcome: 'success', strategy: s.name, identity: id, data: { provider: external.provider } });
  }
}

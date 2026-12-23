import { Config } from '@spinajs/configuration';
import { Injectable, PerChildInstance } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';

import { ExternalSubjectAdmission } from '../contracts/admission.js';
import type { AdmissionVerdict } from '../contracts/admission.js';
import type { AuthnContext, ExternalSubject } from '../contracts/credentials.js';
import { COMPANY_MODE_UNKNOWN, registrationOf } from './registration.js';

/**
 * The default admission: `company` asks `company()` (a subclass's directory; none here), then `open` provisions,
 * else a link by verified email may still happen and nothing is created. Per container, like the authn service, so it
 * reads the same configuration.
 */
@PerChildInstance()
@Injectable(ExternalSubjectAdmission)
export class DefaultExternalSubjectAdmission extends ExternalSubjectAdmission {
  @Config('authn.registration')
  protected Registration: unknown;

  @Config('authn.linking')
  protected Linking: unknown;

  @Logger('authn-boot')
  protected Log: Log;

  /** True in a subclass whose `company()` can find a directory. */
  protected readonly knowsCompanies: boolean = false;

  public async admit(external: ExternalSubject, ctx: AuthnContext): Promise<AdmissionVerdict> {
    const { modes } = registrationOf(this.Registration, this.Linking);
    if (modes.has('company')) {
      const verdict = await this.company(external, ctx);
      if (verdict) return verdict;
    }
    return modes.has('open') ? { allow: true, provision: true, hints: { via: 'open' } } : { allow: true, provision: false };
  }

  public checkConfiguration(): void {
    if (registrationOf(this.Registration, this.Linking).modes.has('company') && !this.knowsCompanies) this.Log.warnOnce(COMPANY_MODE_UNKNOWN, COMPANY_MODE_UNKNOWN);
  }

  /** The verdict of the company directory that knows the subject, or null when none does. */
  protected company(_external: ExternalSubject, _ctx: AuthnContext): Promise<AdmissionVerdict | null> {
    return Promise.resolve(null);
  }
}

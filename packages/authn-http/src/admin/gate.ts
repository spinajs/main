import { Config } from '@spinajs/configuration';
import '@spinajs/authn/register-schema';
import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import type { IController, IRoute, Request } from '@spinajs/http';
import { CredentialAdminRule, SessionIssuer } from '@spinajs/authn/contracts';

import { mfaEnrolmentOn } from '../mfa/gate.js';
import { notFound } from '../policies/v3/errors.js';
import { GroupGate, serviceRegistered } from '../policies/v3/groups.js';

// Not exported by the package barrel; nothing here registers at import.

/** 404 `not_found` while no CredentialAdminRule is registered: without one nobody can tell who may administer whom, so the group is off. */
export class CredentialAdminRuleRegistered extends serviceRegistered(CredentialAdminRule, 'the credential admin routes are off') {}

/** 404 `not_found` while no SessionIssuer is registered: the admin sessions revoke is off. */
export class SessionIssuerRegistered extends serviceRegistered(SessionIssuer, 'the admin sessions route is off') {}

/** 404 `not_found` unless `mfaEnrolmentOn`, as for the enrolment routes: an MFA that login never asks for has nothing to reset. */
export class AdminMfaResetOn extends GroupGate {
  @Autoinject(Container)
  protected Container!: IContainer;

  @Config('authn.mfa.policy.service')
  protected MfaPolicyService: string;

  public async execute(_req: Request, _action: IRoute, _instance: IController): Promise<void> {
    if (!(await mfaEnrolmentOn(this.Container, this.MfaPolicyService))) throw notFound('not_found', 'the admin MFA reset route is off');
  }
}

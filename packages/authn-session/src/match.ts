import { sameRef } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { isDefined } from '@spinajs/util';
import type { ISession } from './contracts.js';

/** Matching rule of deleteBySubject / listBySubject. */
export function belongsTo(session: ISession, subject: IdentityRef, includeImpersonations = false): boolean {
  const owners = includeImpersonations ? [session.Subject, session.Impersonator] : [session.Subject];
  return owners.some((owner) => isDefined(owner) && sameRef(owner, subject));
}

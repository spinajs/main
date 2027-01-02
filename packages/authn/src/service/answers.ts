import { errorClassOf } from '@spinajs/exceptions';

import type { AuthenticationResult, AuthnFailure, IdentityRef } from '../contracts/credentials.js';
import type { AuthnFacts } from '../contracts/principal.js';
import { mfaEnrolmentRefusal } from '../flow/mfa-enrolments.js';

export type Success = Extract<AuthenticationResult, { status: 'success' }>;
export type Failure = Extract<AuthenticationResult, { status: 'failure' }>;

/** Whom an audit event of a login or a second factor is about; `session` is the listed handle. */
export type MfaAbout = { readonly identity: IdentityRef; readonly strategy: string; readonly session?: string };

export const fail = (reason: AuthnFailure): Failure => ({ status: 'failure', reason });

export const throttled = (retryAfterSeconds: number): Failure => ({ status: 'failure', reason: 'throttled', retryAfterSeconds });

export const aboutOf = (identity: IdentityRef, facts: Pick<AuthnFacts, 'strategy' | 'sessionHandle'>): MfaAbout => ({ identity, strategy: facts.strategy, session: facts.sessionHandle });

/** The audit reason and data of an MFA policy that threw: the step names of a refusal over stored enrolments, else the error class. */
export const policyRefusal = (err: unknown, otherwise: string): { reason: string; data: Readonly<Record<string, unknown>> } => {
  const refusal = mfaEnrolmentRefusal(err);
  return refusal ? { reason: refusal.reason, data: { steps: [...refusal.steps] } } : { reason: otherwise, data: { error: errorClassOf(err) } };
};

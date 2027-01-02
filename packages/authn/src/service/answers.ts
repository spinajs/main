import { isNonEmptyString } from '@spinajs/util';

import type { AuthenticationResult, AuthnFailure, IdentityRef } from '../contracts/credentials.js';
import type { AuthnFacts } from '../contracts/principal.js';

export type Success = Extract<AuthenticationResult, { status: 'success' }>;
export type Failure = Extract<AuthenticationResult, { status: 'failure' }>;

/** Whom an audit event of a login or a second factor is about; `session` is the listed handle. */
export type MfaAbout = { readonly identity: IdentityRef; readonly strategy: string; readonly session?: string };

export const fail = (reason: AuthnFailure): Failure => ({ status: 'failure', reason });

export const aboutOf = (identity: IdentityRef, facts: Pick<AuthnFacts, 'strategy' | 'sessionHandle'>): MfaAbout => ({ identity, strategy: facts.strategy, ...(isNonEmptyString(facts.sessionHandle) ? { session: facts.sessionHandle } : {}) });

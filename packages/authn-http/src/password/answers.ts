import { BadRequestResponse } from '@spinajs/http';
import { PASSWORD_HARD_CAP } from '@spinajs/authn/contracts';
import type { PasswordViolation } from '@spinajs/authn/contracts';

import type { InputAnswer } from '../validation/answers.js';
import { NO_STORE, badRequest, throttled } from '../v3/responses.js';

// Answers of the 3.0 password routes. The DTOs cap every string at PASSWORD_HARD_CAP before a service sees it; no
// answer and no error message carries a password, a secret or a login.

/** 400 `invalid_login`: no login, or one longer than any account has. */
export const invalidLogin = (): BadRequestResponse => badRequest('invalid_login', `login must be a non-empty string of at most ${PASSWORD_HARD_CAP} characters`);

/** 400 with the policy violations; they say nothing about the account. */
export const passwordRejected = (violations: readonly PasswordViolation[]): BadRequestResponse =>
  new BadRequestResponse({ error: 'password_rejected', message: 'the new password does not meet the password policy', violations: [...violations] }, { Headers: [NO_STORE] });

export const passwordMismatch = (): BadRequestResponse => badRequest('password_mismatch', 'the password and its confirmation differ');

/** A refused new `password`: one over PASSWORD_HARD_CAP breaks the policy's `too_long`, anything else is no password. */
export const newPasswordRefused: InputAnswer = (input) => (input.rules.get('password') === 'maxLength' ? passwordRejected(['too_long']) : badRequest('invalid_password', 'password must be a non-empty string'));

/** 429 for a throttled reset request. Its keys are the normalised login and the client ip, whether or not the account exists. */
export const resetRequestThrottled = throttled('too many reset requests, try again later');

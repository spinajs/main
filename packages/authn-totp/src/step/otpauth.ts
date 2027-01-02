import * as OTPAuth from 'otpauth';
import { InvalidArgument } from '@spinajs/exceptions';
import { _check_arg, _is_string, _non_empty, _trim } from '@spinajs/util';
import type { TotpOptions } from './options.js';

type OtpAuthOptions = Pick<TotpOptions, 'issuer' | 'algorithm' | 'digits' | 'period'> & { readonly label: string };

/** `secret` is base32. */
export function totpOf(secret: string, { issuer, label, algorithm, digits, period }: OtpAuthOptions): OTPAuth.TOTP {
  return new OTPAuth.TOTP({ issuer, label, algorithm, digits, period, secret: OTPAuth.Secret.fromBase32(secret) });
}

/**
 * Turns a raw base32 TOTP secret into a full `otpauth://` url that
 * authenticator apps ( eg. google authenticator ) understand. A value that is
 * already an `otpauth://` url is passed through untouched, so callers can
 * accept either form. Whitespace and case in the secret are normalized —
 * secrets are often shared in `jbsw y3dp ...` form.
 */
export function buildOtpAuthUrl(secretOrUrl: string, options: OtpAuthOptions): string {
  const input: string = _check_arg(_is_string(_trim(), _non_empty(new InvalidArgument('2fa secret or otpauth url is empty'))))(secretOrUrl, 'secretOrUrl');

  if (input.toLowerCase().startsWith('otpauth://')) {
    return input;
  }

  return totpOf(input.replace(/\s+/g, '').toUpperCase(), options).toString();
}

import { createHash } from 'node:crypto';
import { Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { errorClassOf } from '@spinajs/exceptions';
import './register-schema.js';
import { Log, Logger } from '@spinajs/log-common';
import type { PasswordPolicyContext } from '@spinajs/authn/contracts';

import { PasswordBlocklist } from './policy.js';

/**
 * Refuses passwords listed by the Have I Been Pwned range API (k-anonymity: only the first five hex characters of the SHA-1
 * leave the process, and every answer is padded). Fails open: a timeout, a network error or an error answer lets the password
 * through and logs a warning.
 */
@Injectable(PasswordBlocklist)
export class HibpPasswordBlocklist extends PasswordBlocklist {
  @Config('authn.local.hibp.url')
  protected Url: string;

  @Config('authn.local.hibp.timeoutMs')
  protected TimeoutMs: number;

  @Logger('authn-local')
  protected Log: Log;

  public async isBlocked(password: string, _ctx?: PasswordPolicyContext): Promise<boolean> {
    const hash = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
    const suffix = hash.slice(5);
    let body: string;
    try {
      const response = await fetch(`${this.Url}${hash.slice(0, 5)}`, {
        headers: { 'Add-Padding': 'true' },
        redirect: 'manual',
        signal: AbortSignal.timeout(this.TimeoutMs),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return this.passUnchecked(`HTTP ${response.status}`);
      }
      body = await response.text();
    } catch (err) {
      return this.passUnchecked(errorClassOf(err));
    }
    // Padding rows carry a count of 0.
    return body.split(/\r?\n/).some((line) => {
      const [listed, count] = line.trim().split(':');
      return listed?.toUpperCase() === suffix && Number(count) > 0;
    });
  }

  protected passUnchecked(reason: string): false {
    this.Log.warn({ reason }, 'The breached-password check failed (${reason}); the password was accepted without it');
    return false;
  }
}

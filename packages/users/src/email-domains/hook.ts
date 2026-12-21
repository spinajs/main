import { DI, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { ActionHook } from '@spinajs/hooks';
import type { ActionName, ActionPattern, BeforeContext } from '@spinajs/hooks';
import { EmailVerification } from '@spinajs/email-verification';

import './schema.js';

export interface EmailDomainApply {
  registration: boolean;
  usersCreate: boolean;
  emailChange: boolean;
}

interface EmailInput {
  email?: unknown;
  data?: { Email?: unknown };
  user?: { Email?: unknown };
}

const DEFAULT_APPLY: EmailDomainApply = { registration: true, usersCreate: true, emailChange: true };

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * Refuses an email address whose domain `EmailVerification` rejects, with the code it returns (`emailVerification.refuseCode`).
 * `users.emailDomains.apply` switches each path: `registration` (`authn.registration`), `usersCreate` (`users.create`) and
 * `emailChange` (`users.email.change`, and `users.update` only when `data.Email` changes). The check itself is off until `emailVerification.enabled`.
 */
@Injectable(ActionHook)
export class EmailDomainHook extends ActionHook {
  // authn.registration is declared by authn-http, which users does not depend on.
  readonly actions: readonly ActionPattern[] = ['authn.registration', 'users.create', 'users.update', 'users.email.change'] as unknown as ActionPattern[];

  @Config('users.emailDomains.apply', { defaultValue: DEFAULT_APPLY })
  protected Apply: EmailDomainApply;

  // Read here so that a disabled check never resolves EmailVerification, which needs the emailVerification config.
  @Config('emailVerification.enabled', { defaultValue: false })
  protected Enabled: boolean;

  protected Verification?: EmailVerification;

  public async before(ctx: BeforeContext<ActionName>): Promise<void> {
    if (this.Enabled !== true) return;
    const email = this.emailOf(ctx);
    if (email === null) return;
    this.Verification ??= await DI.resolve(EmailVerification);
    const result = await this.Verification.check(email);
    if (!result.allowed) ctx.refuse(result.code);
  }

  private emailOf(ctx: BeforeContext<ActionName>): string | null {
    const input = ctx.input as unknown as EmailInput;
    const apply = { ...DEFAULT_APPLY, ...this.Apply };
    switch (ctx.action as string) {
      case 'authn.registration':
        return apply.registration ? text(input.email) : null;
      case 'users.create':
        return apply.usersCreate ? text(input.data?.Email) : null;
      case 'users.update': {
        const next = text(input.data?.Email);
        return apply.emailChange && next !== input.user?.Email ? next : null;
      }
      case 'users.email.change':
        return apply.emailChange ? text(input.email) : null;
      default:
        return null;
    }
  }
}

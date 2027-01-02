import { AddressVerificationService, AuthnEventListener, PasswordResetService, PasswordService } from '@spinajs/authn/contracts';
import type { AddressVerificationResult, AuthnContext, IdentityRef, InviteLink, MailRequestResult, PasswordChangeResult, PasswordExpiry, PasswordPolicy, PasswordResetResult, PasswordSetResult, PasswordViolation, PrincipalRef } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

import { testHasher } from './hasher.js';
import { User } from '../../src/models/User.js';

export interface PasswordCall {
  readonly method: 'set' | 'invite' | 'inviteLink' | 'requestReset' | 'redeemReset' | 'expire' | 'requestVerification' | 'requestAddressChange' | 'notifyAccountExists';
  readonly id?: IdentityRef;
  readonly login?: string;
  readonly secret?: string;
  readonly password?: string;
  readonly expiry?: PasswordExpiry;
  readonly ctx: AuthnContext;
  readonly actor?: PrincipalRef;
  readonly newIdentity?: boolean;
}

export const INVITE_LINK: InviteLink = { url: 'https://app.test/reset?token=s3cret-link&email=x', expiresAt: new Date('2030-01-01T00:00:00.000Z'), mailed: false };

/** Every call since the last {@link resetPasswordCalls}. */
export const passwordCalls: PasswordCall[] = [];

export function resetPasswordCalls(): void {
  passwordCalls.length = 0;
}

/**
 * The PasswordService users calls in the suites: the test config's rule (8+ characters with a digit); `set` hashes
 * with the test hasher into users.Password, where the login tests read it; `expire` writes
 * authn-local's marker and publishes its event to the registered sinks, as authn-local does.
 */
export class TestPasswordService extends PasswordService {
  public async check(password: string): Promise<readonly PasswordViolation[]> {
    return /^(?=.*\d).{8,}$/.test(password) ? [] : ['rule'];
  }

  public async set(id: IdentityRef, newPassword: string, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef; readonly newIdentity?: boolean }): Promise<PasswordSetResult> {
    passwordCalls.push({ method: 'set', id, password: newPassword, ctx, ...opts });
    const violations = await this.check(newPassword);
    if (violations.length > 0) {
      return { status: 'rejected', violations };
    }

    const hash = await testHasher.hash(newPassword);
    await User.query().Driver.update().in(User.getModelDescriptor().TableName).update({ Password: hash }).where('Uuid', id.id);
    return { status: 'set' };
  }

  public policy(): PasswordPolicy {
    return { minLength: 8, maxLength: 128 };
  }

  public change(): Promise<PasswordChangeResult> {
    throw new Error('TestPasswordService.change is not used by users');
  }

  public async expire(id: IdentityRef, expiry: PasswordExpiry, ctx: AuthnContext): Promise<void> {
    passwordCalls.push({ method: 'expire', id, expiry, ctx });
    await User.query().Driver.update().in(User.getModelDescriptor().TableName).update({ Password: '!expired' }).where('Uuid', id.id);

    const actor = expiry.cause === 'admin' ? { actor: expiry.actor } : {};
    for (const sink of await DI.resolve(Array.ofType(AuthnEventListener))) {
      await sink.on({ type: 'password.change', outcome: 'success', at: ctx.now, identity: id, ...actor, data: { cause: expiry.cause, expired: true } });
    }
  }
}

/** Records its calls among the password calls, in order; tests stub the answers. */
export class TestPasswordResetService extends PasswordResetService {
  public async invite(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<void> {
    passwordCalls.push({ method: 'invite', id, ctx, ...(opts?.actor ? { actor: opts.actor } : {}) });
  }

  public async inviteLink(id: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<InviteLink> {
    passwordCalls.push({ method: 'inviteLink', id, ctx, ...(opts?.actor ? { actor: opts.actor } : {}) });
    return INVITE_LINK;
  }

  public assertInviteLinkUrl(): void {}

  public async requestReset(login: string, ctx: AuthnContext): Promise<MailRequestResult> {
    passwordCalls.push({ method: 'requestReset', login, ctx });
    return { status: 'accepted' };
  }

  public async redeemReset(login: string, secret: string, newPassword: string, ctx: AuthnContext): Promise<PasswordResetResult> {
    passwordCalls.push({ method: 'redeemReset', login, secret, password: newPassword, ctx });
    return { status: 'invalid' };
  }

  public async notifyAccountExists(id: IdentityRef, ctx: AuthnContext): Promise<void> {
    passwordCalls.push({ method: 'notifyAccountExists', id, ctx });
  }
}

/** Records the requests among the password calls, in order; tests stub their answers. */
export class TestAddressVerificationService extends AddressVerificationService {
  public async requestVerification(id: IdentityRef, ctx: AuthnContext): Promise<MailRequestResult> {
    passwordCalls.push({ method: 'requestVerification', id, ctx });
    return { status: 'accepted' };
  }

  public async requestAddressChange(id: IdentityRef, ctx: AuthnContext): Promise<MailRequestResult> {
    passwordCalls.push({ method: 'requestAddressChange', id, ctx });
    return { status: 'accepted' };
  }

  public async redeemVerification(): Promise<AddressVerificationResult> {
    throw new Error('TestAddressVerificationService.redeemVerification is not used by users');
  }
}

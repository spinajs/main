import { AddressVerificationService, PasswordResetService, PasswordService } from '@spinajs/authn/contracts';
import type { AddressVerificationResult, AuthnContext, IdentityRef, InviteLink, MailRequestResult, PasswordChangeResult, PasswordExpiry, PasswordPolicy, PasswordResetResult, PasswordSetResult, PasswordViolation, PrincipalRef } from '@spinajs/authn/contracts';
import { User } from '@spinajs/users';

import { testHasher } from './hasher.js';

export interface PasswordCall {
  readonly method: 'set' | 'invite' | 'inviteLink' | 'requestReset' | 'redeemReset' | 'expire' | 'requestVerification' | 'requestAddressChange' | 'notifyAccountExists';
  readonly id?: IdentityRef;
  readonly login?: string;
  readonly expiry?: PasswordExpiry;
  readonly actor?: PrincipalRef;
}

/** Every call since the last {@link resetPasswordCalls}. */
export const passwordCalls: PasswordCall[] = [];

export function resetPasswordCalls(): void {
  passwordCalls.length = 0;
}

/**
 * The PasswordService users calls in the admin suites: `set` hashes with authn-local's hasher into users.Password,
 * `expire` writes authn-local's marker.
 */
export class TestPasswordService extends PasswordService {
  public async check(password: string): Promise<readonly PasswordViolation[]> {
    return /^(?=.*\d).{8,}$/.test(password) ? [] : ['rule'];
  }

  public async set(id: IdentityRef, newPassword: string, _ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<PasswordSetResult> {
    passwordCalls.push({ method: 'set', id, ...(opts?.actor ? { actor: opts.actor } : {}) });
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
    throw new Error('TestPasswordService.change is not used by users-http');
  }

  public async expire(id: IdentityRef, expiry: PasswordExpiry): Promise<void> {
    passwordCalls.push({ method: 'expire', id, expiry, ...(expiry.cause === 'admin' && expiry.actor ? { actor: expiry.actor } : {}) });
    await User.query().Driver.update().in(User.getModelDescriptor().TableName).update({ Password: '!expired' }).where('Uuid', id.id);
  }
}

/** Records its calls among the password calls, in order. */
export class TestPasswordResetService extends PasswordResetService {
  public async invite(id: IdentityRef, _ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<void> {
    passwordCalls.push({ method: 'invite', id, ...(opts?.actor ? { actor: opts.actor } : {}) });
  }

  public async inviteLink(id: IdentityRef, _ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<InviteLink> {
    passwordCalls.push({ method: 'inviteLink', id, ...(opts?.actor ? { actor: opts.actor } : {}) });
    return { url: 'https://app.test/reset?token=s3cret-link&email=x', expiresAt: new Date('2030-01-01T00:00:00.000Z'), mailed: false };
  }

  public assertInviteLinkUrl(): void {}

  public async requestReset(login: string): Promise<MailRequestResult> {
    passwordCalls.push({ method: 'requestReset', login });
    return { status: 'accepted' };
  }

  public async redeemReset(login: string): Promise<PasswordResetResult> {
    passwordCalls.push({ method: 'redeemReset', login });
    return { status: 'invalid' };
  }

  public async notifyAccountExists(id: IdentityRef): Promise<void> {
    passwordCalls.push({ method: 'notifyAccountExists', id });
  }
}

/** Records the requests among the password calls, in order. */
export class TestAddressVerificationService extends AddressVerificationService {
  public async requestVerification(id: IdentityRef): Promise<MailRequestResult> {
    passwordCalls.push({ method: 'requestVerification', id });
    return { status: 'accepted' };
  }

  public async requestAddressChange(id: IdentityRef): Promise<MailRequestResult> {
    passwordCalls.push({ method: 'requestAddressChange', id });
    return { status: 'accepted' };
  }

  public async redeemVerification(): Promise<AddressVerificationResult> {
    throw new Error('TestAddressVerificationService.redeemVerification is not used by users-http');
  }
}

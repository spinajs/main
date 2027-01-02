import * as OTPAuth from 'otpauth';
import { Config } from '@spinajs/configuration';
import '@spinajs/authn/register-schema';
import '../schema.js';
import { Autoinject, Injectable } from '@spinajs/di';
import { InvalidOperation, UnexpectedServerError } from '@spinajs/exceptions';
import { IdentityStore, MfaStep } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { cipherKeyRingFrom } from '@spinajs/util/crypto';
import type { CipherKeyOptions, CipherKeyRing } from '@spinajs/util/crypto';
import { MfaSecretStore } from '../store/store.js';
import type { MfaRecord } from '../store/store.js';
import { identityKey } from '@spinajs/authn-orm/identity';
import { TotpAlreadyEnrolled, TotpEnrolmentChanged, TotpInvalidCode, TotpNotBegun, TotpNotEnrolled, TotpRecoveryCodesNotIssued } from './errors.js';
import { newRecoveryCodeSet, normaliseRecoveryCode, showRecoveryCode } from '@spinajs/authn-orm/recovery-codes';
import { totpOf } from './otpauth.js';
import type { TotpOptions } from './options.js';

/** RFC 4226 recommends at least 160 bits. */
const SECRET_BYTES = 20;

/**
 * TOTP (RFC 6238) on `otpauth`. Secrets are stored AES-256-GCM encrypted with their key id; each accepted code spends its
 * time step and every older one.
 */
@Injectable(MfaStep)
export class TotpMfaStep extends MfaStep {
  readonly name = 'totp';
  readonly storesSecrets = true;

  @Config('authn.mfa.totp')
  protected TotpConfig: TotpOptions;

  @Config('authn.mfa.encryptionKey')
  protected EncryptionKey: CipherKeyOptions | undefined;

  @Autoinject(MfaSecretStore, { optional: true })
  protected MfaSecretStore: MfaSecretStore | undefined;

  @Autoinject(IdentityStore, { optional: true })
  protected IdentityStore: IdentityStore | undefined;

  private keyRing: CipherKeyRing | undefined;

  async enrolled(id: IdentityRef): Promise<boolean> {
    return (await this.enrolment(id)) === 'confirmed';
  }

  /** For admin resets and diagnostics; never exposes the secret. */
  async enrolment(id: IdentityRef): Promise<'none' | 'pending' | 'confirmed'> {
    const row = await this.store().get(id, this.name);
    return !row ? 'none' : row.confirmedAt ? 'confirmed' : 'pending';
  }

  /** Throws `TotpAlreadyEnrolled` when the identity is enrolled. */
  async beginEnrolment(id: IdentityRef): Promise<{ provisioning: string }> {
    identityKey(id);
    const store = this.store();
    const secret = new OTPAuth.Secret({ size: SECRET_BYTES }).base32;
    const { enc, keyId } = this.keys().encrypt(this.cipherContext(id), secret);
    const totp = totpOf(secret, { ...this.TotpConfig, label: await this.label(id) });
    // Only the conditional put protects a confirmation that completes meanwhile; this check just fails early.
    if ((await store.get(id, this.name))?.confirmedAt || !(await store.put(id, this.name, enc, keyId))) {
      throw new TotpAlreadyEnrolled('TOTP is already enrolled for this identity; disable it first');
    }
    return { provisioning: totp.toString() };
  }

  /**
   * Throws `TotpNotBegun` without a pending row, `TotpInvalidCode` for a wrong or spent code, `TotpAlreadyEnrolled`
   * when the enrolment is (or just got) confirmed, `TotpRecoveryCodesNotIssued` when this call confirmed it but storing
   * the codes failed, and `TotpEnrolmentChanged` when a begin replaced the secret.
   */
  async confirmEnrolment(id: IdentityRef, response: string): Promise<{ recoveryCodes?: readonly string[] }> {
    const store = this.store();
    const row = await store.get(id, this.name);
    if (!row) {
      throw new TotpNotBegun('no pending TOTP enrolment for this identity');
    }
    if (row.confirmedAt) {
      throw new TotpAlreadyEnrolled('TOTP is already confirmed for this identity');
    }
    const token = this.normalise(response);
    const timeStep = token === null ? null : await this.match(id, row, token);
    if (timeStep === null || !(await store.acceptStep(id, this.name, timeStep))) {
      throw new TotpInvalidCode('the TOTP code does not match');
    }
    // Fails when a begin replaced the secret this code proves, or another confirmation won; only the winner issues codes.
    if (!(await store.confirm(id, this.name, undefined, row.secretEnc))) {
      const now = await store.get(id, this.name);
      if (now?.confirmedAt && now.secretEnc === row.secretEnc) {
        throw new TotpAlreadyEnrolled('TOTP is already confirmed; regenerate the recovery codes if you did not see them');
      }
      throw new TotpEnrolmentChanged('the TOTP enrolment changed during confirmation; begin again');
    }
    let codes: readonly string[];
    try {
      codes = await this.issueRecoveryCodes(id);
    } catch (err) {
      throw new TotpRecoveryCodesNotIssued('TOTP is confirmed but the recovery codes could not be issued; regenerate them', err);
    }
    return codes.length > 0 ? { recoveryCodes: codes } : {};
  }

  async verify(id: IdentityRef, response: string): Promise<boolean> {
    const store = this.store();
    const token = this.normalise(response);
    if (token === null) {
      return false;
    }
    const row = await store.get(id, this.name);
    if (!row?.confirmedAt) {
      return false;
    }
    const timeStep = await this.match(id, row, token);
    return timeStep !== null && (await store.acceptStep(id, this.name, timeStep));
  }

  /** Takes a recovery code only; single use. */
  async verifyRecovery(id: IdentityRef, code: string): Promise<boolean> {
    const store = this.store();
    const normalised = normaliseRecoveryCode(code);
    if (normalised === null || !(await this.enrolled(id))) {
      return false;
    }
    return store.redeemRecoveryCode(id, normalised);
  }

  /** Voids the old set; the new codes are returned once. */
  async regenerateRecoveryCodes(id: IdentityRef): Promise<readonly string[]> {
    if (!(await this.enrolled(id))) {
      throw new TotpNotEnrolled('no confirmed TOTP enrolment for this identity');
    }
    return this.issueRecoveryCodes(id);
  }

  async disable(id: IdentityRef): Promise<void> {
    const store = this.store();
    await store.remove(id, this.name);
    await store.removeRecoveryCodes(id);
  }

  /** Replaces the identity's codes with a fresh set and returns it in the shown form. */
  private async issueRecoveryCodes(id: IdentityRef): Promise<readonly string[]> {
    const codes = newRecoveryCodeSet(this.TotpConfig.recoveryCodes);
    await this.store().replaceRecoveryCodes(id, codes);
    return Object.freeze(codes.map(showRecoveryCode));
  }

  /** The time step `token` belongs to, or null when it matches none inside the window. */
  private async match(id: IdentityRef, row: MfaRecord, token: string): Promise<number | null> {
    let secret: string;
    try {
      secret = this.keys().decrypt(this.cipherContext(id), row.secretEnc, row.keyId);
    } catch (err) {
      // A wrong key or a damaged row is a server fault, never a wrong code.
      throw new UnexpectedServerError(`TotpMfaStep: the stored TOTP secret does not decrypt (key id ${JSON.stringify(row.keyId)})`, err);
    }
    const { period, window } = this.TotpConfig;
    const timestamp = Date.now();
    const delta = totpOf(secret, { ...this.TotpConfig, label: '' }).validate({ token, timestamp, window });
    return delta === null ? null : OTPAuth.TOTP.counter({ period, timestamp }) + delta;
  }

  /** Stored rows are bound to this text. The step name has no "|", so it names exactly one identity and step. */
  private cipherContext(id: IdentityRef): string {
    return `${identityKey(id)}|${this.name}`;
  }

  /** Exactly `digits` ASCII digits once whitespace is gone, so a recovery code never reaches the store. */
  private normalise(response: unknown): string | null {
    if (typeof response !== 'string') {
      return null;
    }
    const token = response.replace(/\s+/g, '');
    return token.length === this.TotpConfig.digits && /^[0-9]+$/.test(token) ? token : null;
  }

  private async label(id: IdentityRef): Promise<string> {
    const shown = await this.IdentityStore?.display(id);
    return shown?.email || shown?.name || id.id;
  }

  private keys(): CipherKeyRing {
    return (this.keyRing ??= cipherKeyRingFrom(this.EncryptionKey, 'authn.mfa.encryptionKey'));
  }

  /** Every call goes through here first, so the step refuses as a whole without a store or a key. */
  private store(): MfaSecretStore {
    if (!this.MfaSecretStore) {
      throw new InvalidOperation('TotpMfaStep: no MfaSecretStore is registered; import "@spinajs/authn-totp/db" (DbMfaSecretStore) or register another MfaSecretStore');
    }
    this.keys();
    return this.MfaSecretStore;
  }
}

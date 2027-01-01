import { Config } from '@spinajs/configuration';
import '../schema.js';
import { Autoinject, Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { MfaStep } from '@spinajs/authn/contracts';
import type { IdentityRef, PasskeyCeremony } from '@spinajs/authn/contracts';
import { isPlainObject } from '@spinajs/util';

import { assertionJson, registrationJson } from '../ceremony.js';
import { WebAuthnCredentialExists, WebAuthnCredentialStore } from '../contracts.js';
import { WebAuthnCeremonyService } from '../service/ceremony-service.js';
import { NAME_MAX } from '../store/checks.js';
import { WebAuthnInvalidResponse, WebAuthnNotEnrolled } from './errors.js';
import { newRecoveryCodeSet, normaliseRecoveryCode, showRecoveryCode } from '@spinajs/authn-orm/recovery-codes';
import { WebAuthnRecoveryCodeStore } from './recovery.js';

/** Longer step strings are refused unparsed; an attestation with its certificate chain fits well below this. */
const RESPONSE_MAX = 64 * 1024;

function parsed(response: unknown): Record<string, unknown> | null {
  if (typeof response !== 'string' || response === '' || response.length > RESPONSE_MAX) return null;
  try {
    const v: unknown = JSON.parse(response);
    return isPlainObject(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * WebAuthn as a second factor. The step's strings are JSON: `beginEnrolment` gives `{ challengeId, options }`
 * (PublicKeyCredentialCreationOptionsJSON), `confirmEnrolment` takes `{ challengeId, response, name? }` and `verify`
 * `{ challengeId, response }` for a challenge from `challenge(id)`. Every credential of the identity counts, passkeys
 * included. Stores public keys only, so it keeps no secret (`storesSecrets` false).
 */
@Injectable(MfaStep)
export class WebAuthnMfaStep extends MfaStep {
  readonly name = 'webauthn';

  @Config('authn.webauthn.recoveryCodes')
  protected RecoveryCodeCount: number;

  @Autoinject(WebAuthnCeremonyService)
  protected Ceremonies: WebAuthnCeremonyService;

  @Autoinject(WebAuthnCredentialStore, { optional: true })
  protected Credentials: WebAuthnCredentialStore | undefined;

  @Autoinject(WebAuthnRecoveryCodeStore, { optional: true })
  protected RecoveryCodes: WebAuthnRecoveryCodeStore | undefined;

  /**
   * Without a credential store nothing can be enrolled, so false rather than a throw: TotpService asks every registered
   * MfaStep, also in apps that load this package but use only TOTP.
   */
  async enrolled(id: IdentityRef): Promise<boolean> {
    return !!this.Credentials && (await this.Credentials.listFor(id)).length > 0;
  }

  /** A later begin does not void an earlier one: each challenge stays good until it is used or expires. */
  async beginEnrolment(id: IdentityRef): Promise<{ provisioning: string }> {
    return { provisioning: JSON.stringify(await this.Ceremonies.beginRegistration(id, new Date(), false)) };
  }

  /** Throws `WebAuthnInvalidResponse` for a response that does not register a new credential of `id`. */
  async confirmEnrolment(id: IdentityRef, response: string): Promise<{ recoveryCodes?: readonly string[] }> {
    const body = parsed(response);
    const name: unknown = body?.name;
    const attestation = registrationJson(body?.response);
    if (!body || !attestation || (name !== undefined && (typeof name !== 'string' || [...name].length > NAME_MAX))) throw new WebAuthnInvalidResponse('not a WebAuthn registration response');
    const credential = await this.Ceremonies.verifyRegistration(id, body.challengeId, attestation, new Date(), name);
    if (!credential) throw new WebAuthnInvalidResponse('the WebAuthn registration does not verify');
    try {
      await this.Ceremonies.credentials.add(credential);
    } catch (err) {
      if (err instanceof WebAuthnCredentialExists) throw new WebAuthnInvalidResponse('the WebAuthn credential is registered already');
      throw err;
    }
    if (!this.RecoveryCodes || this.RecoveryCodeCount === 0) return {};
    return { recoveryCodes: await this.issueRecoveryCodes(id) };
  }

  /** Assertion options for the identity's own credentials, for `verify`. */
  challenge(id: IdentityRef): Promise<PasskeyCeremony> {
    return this.Ceremonies.beginAssertion(new Date(), id);
  }

  async verify(id: IdentityRef, response: string): Promise<boolean> {
    const body = parsed(response);
    const assertion = assertionJson(body?.response);
    return !!body && !!assertion && (await this.Ceremonies.verifyAssertion('mfa', body.challengeId, assertion, new Date(), id)) !== null;
  }

  /** Takes a recovery code only; single use. */
  async verifyRecovery(id: IdentityRef, code: string): Promise<boolean> {
    const normalised = normaliseRecoveryCode(code);
    if (!this.RecoveryCodes || normalised === null || !(await this.enrolled(id))) return false;
    return this.RecoveryCodes.redeem(id, normalised);
  }

  /** Voids the old set; the new codes are returned once. */
  async regenerateRecoveryCodes(id: IdentityRef): Promise<readonly string[]> {
    if (!(await this.enrolled(id))) throw new WebAuthnNotEnrolled('no WebAuthn credential is registered for this identity');
    return this.issueRecoveryCodes(id);
  }

  async disable(id: IdentityRef): Promise<void> {
    const { credentials } = this.Ceremonies;
    for (const c of await credentials.listFor(id)) await credentials.remove(id, c.credentialId);
    await this.RecoveryCodes?.remove(id);
  }

  private async issueRecoveryCodes(id: IdentityRef): Promise<readonly string[]> {
    if (!this.RecoveryCodes) throw new InvalidOperation('WebAuthnMfaStep: no WebAuthnRecoveryCodeStore is registered; import "@spinajs/authn-webauthn/db" or register one');
    const codes = newRecoveryCodeSet(this.RecoveryCodeCount);
    await this.RecoveryCodes.replace(id, codes);
    return Object.freeze(codes.map(showRecoveryCode));
  }
}

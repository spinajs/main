import { Config } from '@spinajs/configuration';
import '../schema.js';
import { Autoinject, Injectable } from '@spinajs/di';
import { Hooks } from '@spinajs/hooks';
import { hookRefusalOf, runHookedAction } from '@spinajs/authn/hooks';
import { AuthnAudit } from '@spinajs/authn/audit';
import { PasskeyService } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef, PasskeyCeremony, PasskeyEntry, PasskeyRegisterResult, PasskeyRegistration } from '@spinajs/authn/contracts';

import { registrationJson } from '../ceremony.js';
import { WebAuthnCredentialExists } from '../contracts.js';
import type { WebAuthnCredential } from '../contracts.js';
import { NAME_MAX } from '../store/checks.js';
import { WebAuthnCeremonyService } from './ceremony-service.js';
import '../hooks.js';

const entryOf = (c: WebAuthnCredential): PasskeyEntry => ({
  id: c.credentialId,
  ...(c.name !== undefined ? { name: c.name } : {}),
  ...(c.transports ? { transports: [...c.transports] } : {}),
  createdAt: new Date(c.createdAt.getTime()),
  ...(c.lastUsedAt ? { lastUsedAt: new Date(c.lastUsedAt.getTime()) } : {}),
});

/**
 * PasskeyService on the WebAuthn stores: discoverable credentials, `none` attestation, audited as passkey.register and
 * passkey.remove. No event carries a challenge, a key or an attestation.
 */
@Injectable(PasskeyService)
export class WebAuthnPasskeyService extends PasskeyService {
  @Config('authn.webauthn.challenges.maxRows')
  protected MaxChallenges: number;

  @Autoinject(WebAuthnCeremonyService)
  protected Ceremonies: WebAuthnCeremonyService;

  @Autoinject(AuthnAudit)
  protected Audit: AuthnAudit;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  challenge(ctx: AuthnContext, identity?: IdentityRef): Promise<PasskeyCeremony> {
    return this.Ceremonies.beginAssertion(ctx.now, identity, this.MaxChallenges);
  }

  registrationOptions(id: IdentityRef, ctx: AuthnContext): Promise<PasskeyCeremony> {
    return this.Ceremonies.beginRegistration(id, ctx.now, true);
  }

  async register(id: IdentityRef, registration: PasskeyRegistration, ctx: AuthnContext): Promise<PasskeyRegisterResult> {
    const name = registration?.name;
    const named = name === undefined || (typeof name === 'string' && name !== '' && [...name].length <= NAME_MAX);
    const credential = await this.Ceremonies.verifyRegistration(id, registration?.challengeId, named ? registrationJson(registration?.response) : null, ctx.now, name);
    if (!credential) {
      await this.Audit.publishIn(ctx, { type: 'passkey.register', outcome: 'failure', reason: 'invalid_response', identity: id });
      return { ok: false, code: 'invalid_response' };
    }
    // The contract's result has no member for a refusal: ActionRefused and ActionHookFailed reach the caller.
    try {
      return await runHookedAction(this.Hooks, 'authn.passkey.register', { identity: id, credentialId: credential.credentialId, ctx }, () => this.addCredential(credential, id, ctx), { mutable: [] });
    } catch (err) {
      const reason = hookRefusalOf(err, 'authn.passkey.register')?.reason;
      if (reason) await this.Audit.publishIn(ctx, { type: 'passkey.register', outcome: 'failure', reason, identity: id });
      throw err;
    }
  }

  private async addCredential(credential: WebAuthnCredential, id: IdentityRef, ctx: AuthnContext): Promise<PasskeyRegisterResult> {
    try {
      await this.Ceremonies.credentials.add(credential);
    } catch (err) {
      if (!(err instanceof WebAuthnCredentialExists)) throw err;
      await this.Audit.publishIn(ctx, { type: 'passkey.register', outcome: 'failure', reason: 'duplicate', identity: id });
      return { ok: false, code: 'duplicate' };
    }
    await this.Audit.publishIn(ctx, { type: 'passkey.register', outcome: 'success', identity: id, data: { aaguid: credential.aaguid ?? null } });
    return { ok: true, passkey: entryOf(credential) };
  }

  async list(id: IdentityRef): Promise<readonly PasskeyEntry[]> {
    return (await this.Ceremonies.credentials.listFor(id)).map(entryOf);
  }

  async remove(id: IdentityRef, credentialId: string, ctx: AuthnContext): Promise<boolean> {
    if (typeof credentialId !== 'string' || credentialId === '') return false;
    try {
      return await runHookedAction(
        this.Hooks,
        'authn.passkey.revoke',
        { identity: id, credentialId, ctx },
        async () => {
          const removed = await this.Ceremonies.credentials.remove(id, credentialId);
          if (removed) await this.Audit.publishIn(ctx, { type: 'passkey.remove', outcome: 'success', identity: id });
          return removed;
        },
        { mutable: [] },
      );
    } catch (err) {
      const reason = hookRefusalOf(err, 'authn.passkey.revoke')?.reason;
      if (reason) await this.Audit.publishIn(ctx, { type: 'passkey.remove', outcome: 'failure', reason, identity: id });
      throw err;
    }
  }
}

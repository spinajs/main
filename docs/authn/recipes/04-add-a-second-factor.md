# Add a second factor of your own

Implement `MfaStep` for a factor the shipped steps do not cover, list it in `authn.mfa.steps`, and the MFA policy, `completeMfa`, `stepUp`, the throttle and the audit use it like TOTP. The example sends a one-time code by SMS when a pending login asks for it.

## When to use

- A factor such as an SMS code, a push approval or a hardware device of your own.
- A factor that delivers its code out of band and must send it only when the login reaches the second step.

## What you need

- Packages: `@spinajs/authn`, and `@spinajs/authn-orm` for `DbMfaEnrolmentMarks`, which keeps the enrolment of a step without a secret as a confirmed `authn_mfa` row.
- Your own phone-number and code store (`PhoneCodes` below) and an SMS gateway.

## Steps

1. Extend `MfaStep`, register it with `@Injectable(MfaStep)` and give it a `name`. `recovery` is reserved.
2. Keep the enrolment in `MfaEnrolmentMarks`. The policy's stored-enrolment check then sees it: a user enrolled in `sms` never logs in with the password alone, even when the step drops out of the list.
3. Implement `challenge(id, ctx)` to send the code. `POST /auth/mfa/challenge` of `@spinajs/authn-http` calls it for a pending login and for a step-up.
4. Make `verify` accept each code once.
5. List the step.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { MfaEnrolmentMarks, MfaStep } from '@spinajs/authn';
import type { AuthnContext, IdentityRef } from '@spinajs/authn';

export abstract class PhoneCodes {
  /** The number the user entered in the profile. */
  abstract phoneOf(id: IdentityRef): Promise<string | null>;
  abstract removePhone(id: IdentityRef): Promise<void>;
  /** A new code, or null when one was issued less than a minute ago: the step throttles its own sends. */
  abstract issueCode(id: IdentityRef): Promise<string | null>;
  /** True once per issued code. */
  abstract consumeCode(id: IdentityRef, code: string): Promise<boolean>;
}

export abstract class SmsGateway {
  abstract send(phone: string, text: string): Promise<void>;
}

@Injectable(MfaStep)
export class SmsCodeStep extends MfaStep {
  readonly name = 'sms';

  @Autoinject(PhoneCodes)
  protected Codes: PhoneCodes;

  @Autoinject(SmsGateway)
  protected Sms: SmsGateway;

  @Autoinject(MfaEnrolmentMarks)
  protected Marks: MfaEnrolmentMarks;

  async enrolled(id: IdentityRef): Promise<boolean> {
    return this.Marks.has(id, this.name);
  }

  async beginEnrolment(id: IdentityRef): Promise<{ provisioning: string }> {
    await this.sendCode(id);
    return { provisioning: 'code-sent' };
  }

  async confirmEnrolment(id: IdentityRef, response: string): Promise<{ recoveryCodes?: readonly string[] }> {
    if (!(await this.Codes.consumeCode(id, response))) throw new Error('invalid confirmation code');
    await this.Marks.mark(id, this.name);
    return {};
  }

  async verify(id: IdentityRef, response: string): Promise<boolean> {
    return this.Codes.consumeCode(id, response);
  }

  async disable(id: IdentityRef): Promise<void> {
    await this.Marks.unmark(id, this.name);
    await this.Codes.removePhone(id);
  }

  async challenge(id: IdentityRef, _ctx: AuthnContext): Promise<void> {
    await this.sendCode(id);
  }

  private async sendCode(id: IdentityRef): Promise<void> {
    const phone = await this.Codes.phoneOf(id);
    const code = phone ? await this.Codes.issueCode(id) : null;
    if (phone && code) await this.Sms.send(phone, `Your sign-in code is ${code}`);
  }
}
```

```ts
export default {
  authn: {
    mfa: {
      steps: [
        { name: 'totp', service: 'TotpMfaStep' },
        { name: 'sms', service: 'SmsCodeStep' },
      ],
    },
  },
};
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant H as authn-http routes
  participant S as DefaultAuthnService
  participant St as SmsCodeStep
  participant G as SmsGateway
  C->>H: POST /auth/login {login, password}
  H->>S: authenticate(credentials, ctx)
  S-->>H: mfa_required, steps sms
  H-->>C: 200 MfaRequired sms, pending cookie
  C->>H: POST /auth/mfa/challenge {step: sms}
  H->>St: challenge(identity, ctx)
  St->>G: send(phone, code)
  H-->>C: 202 Ok
  C->>H: POST /auth/mfa/verify {step: sms, code}
  H->>S: completeMfa(pending, sms, code, ctx)
  S->>St: enrolled(identity), verify(identity, code)
  S-->>H: success, aal2 session under a new id
  H-->>C: 200 and the new session cookie
```

- `ConfiguredMfaPolicy` finds each entry of `authn.mfa.steps` by class name when the policy resolves, and fails the boot on an unknown service, a `name` that differs from the entry, or a class that is not a step.
- `completeMfa` counts the attempt in the `mfa` throttle flow before `verify` runs, checks that the step is one of the required ones and that the identity is enrolled, and elevates the session to `aal2` with `facts.mfa = ['sms']`.
- `POST /auth/mfa/challenge` answers 202 whether a code went out or not, so it tells nothing about the account. Your step does its own send throttling.

See [MFA policy and steps](../04-mfa-policy-and-steps.md#the-mfastep-contract) for the full contract.

## Variations

- **Recovery codes.** Implement `verifyRecovery(id, code)` and `regenerateRecoveryCodes(id)` and return the codes once from `confirmEnrolment`. Inject `RecoveryCodeStore` for them: `issue`, `redeem` and `remove`. An identity has one set, so new codes of your step void those of the others. `completeMfa(pending, 'recovery', code, ctx)` asks the first enrolled step that has `verifyRecovery`.
- **A step that stores secrets** (a seed, a device key). Set `storesSecrets = true`: outside development and test the boot then requires `authn.mfa.encryptionKey.secret`. Encrypt with that key and bind each cipher text to its identity and step, as in [The stored secret](../../authn-orm/05-mfa-store.md#the-stored-secret).
- **Step-up with SMS.** `AuthnService.stepUp(session, 'sms', code, ctx)` raises an active session with any enrolled step. Over HTTP the client calls `POST /auth/mfa/challenge`, then `POST /auth/mfa/step-up`.

## Pitfalls

- **Enrolment over the `/user/mfa` routes.** Those routes of `@spinajs/authn-http` enrol TOTP only, through `MfaEnrolmentService`. Call `beginEnrolment` and `confirmEnrolment` from your own route, and check fresh authentication with `FreshAuthCheck` first, for an enrolled user `lacksRecentMfa` too ([Another second factor for an enrolled identity](../09-fresh-authentication.md#another-second-factor-for-an-enrolled-identity)).
- **A reusable code.** `verify` must accept a code once, or a code read over a shoulder works twice.
- **Checking a recovery code in `verify`.** `verify` takes step codes only; recovery codes go through `verifyRecovery`.
- **An entry name that differs from `name`.** The boot fails.

## See also

- [MFA policy and steps](../04-mfa-policy-and-steps.md)
- [Decide who must pass a second factor](03-require-a-second-factor.md)
- [Login, logout and MFA routes](../../authn-http/08-login-logout-and-mfa-routes.md#post-authmfachallenge)
- [MFA store of `@spinajs/authn-orm`](../../authn-orm/05-mfa-store.md)

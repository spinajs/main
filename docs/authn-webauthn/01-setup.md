# Setup and configuration

## What importing the package registers

`import '@spinajs/authn-webauthn'` registers, each under its contract:

| Class | Registered as | Used when |
| --- | --- | --- |
| `PasskeyStrategy` | `AuthenticationStrategy` | `authn.strategies` lists `{ name: 'passkey', service: 'PasskeyStrategy' }` |
| `WebAuthnMfaStep` | `MfaStep` | `authn.mfa.steps` lists `{ name: 'webauthn', service: 'WebAuthnMfaStep' }` |
| `WebAuthnPasskeyService` | `PasskeyService` | the passkey routes of `@spinajs/authn-http` |

It also registers the schema of `authn.webauthn`, which checks the section and fills its defaults.

Registered strategies and steps never run until the configuration lists them.

`import '@spinajs/authn-webauthn/db'` registers the ORM stores (`DbWebAuthnCredentialStore`, `DbWebAuthnChallengeStore`) and the `AuthnWebauthn_2026_10_21_00_00_00` migration, and loads `@spinajs/authn-orm`, which brings the [recovery code store](../authn-orm/05-mfa-store.md#recovery-code-store). Without it, or another registration of the two stores, a ceremony fails with an error naming the missing store. Tests register the memory stores instead (see [Stores](05-stores.md)).

## `authn.webauthn`

| Key | Default | Meaning |
| --- | --- | --- |
| `rpId` | `'localhost'` | The registrable domain credentials are scoped to, e.g. `example.com`. Changing it orphans every registered credential. |
| `rpName` | `'SpinaJS'` | Shown by the authenticator. |
| `origins` | `[]` | Exact origins (scheme, host, port) a ceremony may come from. With none, asking for options throws `InvalidOption` that names the key: the routes answer 500 and the log has the message. |
| `userVerification` | `'preferred'` | Asked of the authenticator. Only `'required'` refuses an assertion without user verification. |
| `challengeTtlSeconds` | `300` | How long a challenge stays usable (1 to 3600). |
| `recoveryCodes` | `10` | Recovery codes issued when the second factor is confirmed (0 to 100). |
| `challenges.maxRows` | `100000` | Stored challenges past which `POST /auth/passkeys/challenge` answers 503, for a login and for a second factor (1 to 16000000). `WebAuthnPasskeyService.challenge` throws `PasskeyChallengesFull` then. Registration options and `WebAuthnMfaStep.challenge` are not capped. |

An unknown key under `authn.webauthn` or `authn.webauthn.challenges` fails the boot, so a typing error cannot leave a default in place.

## Assurance (D7)

A passkey proves possession of the authenticator, and with user verification (PIN or biometrics) also something the user knows or is. So a passkey login with user verification yields `assurance: 'aal2'`, and one without it `aal1`. `PasskeyStrategy` reports the value in `StrategyOutcome.assurance`, and with user verification the time in `mfaAt`; `DefaultAuthnService` writes both into the session facts. So a verified passkey login also passes the [`FreshMfa` policy](../authn-http/05-policies.md#a-recent-second-factor) while it is recent. The default MFA policy asks no further step for a passkey login (its method is `webauthn`, not `password`).

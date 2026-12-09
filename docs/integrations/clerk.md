# Sign users in with Clerk

Let Clerk run sign-up and sign-in in the frontend, and accept its session tokens in the API. A small authentication strategy verifies the token with `@clerk/backend` and hands the Clerk user id to `@spinajs/authn`, which maps it to an identity like any external sign-in. Policies, `@Access` and the audit work as for every other login method.

## When to use

- The frontend uses Clerk's components or SDK, and sends the session token as `Authorization: Bearer <token>`.
- You want SpinaJS authorization (`@Access`, policies, roles) on top of Clerk's sign-in.

## What you need

- Packages: `@clerk/backend`, `@spinajs/authn`, `@spinajs/authn-http` (it turns the `Authorization` header into a `bearer` credential) and an identity link store such as `@spinajs/authn-orm`.
- Clerk's secret key, its Frontend API URL (the `iss` of its session tokens) and the origins of your frontend in the configuration, and the strategy in `authn.strategies`:

  ```ts
  export default {
    clerk: {
      secretKey: process.env.CLERK_SECRET_KEY,
      issuer: 'https://clerk.app.example.com',
      authorizedParties: ['https://app.example.com'],
    },
    authn: {
      strategies: [{ name: 'clerk', service: 'ClerkStrategy' }],
    },
  };
  ```

## Steps

1. The strategy. `accepts` takes only JWTs whose unverified `iss` is Clerk's, so another bearer strategy keeps its own tokens. `verify` lets `verifyToken` check the signature, the lifetime, the issuer and the `azp` claim, and answers the Clerk user id as an external subject.

   ```ts sample title="src/auth/clerk-strategy.ts"
   import { createHash } from 'node:crypto';
   import { verifyToken } from '@clerk/backend';
   import { TokenVerificationError, TokenVerificationErrorReason } from '@clerk/backend/errors';
   import { AuthenticationStrategy } from '@spinajs/authn';
   import type { AuthnContext, CredentialSelector, Credentials, StrategyOutcome, ThrottleKey } from '@spinajs/authn';
   import { Config, InvalidConfiguration } from '@spinajs/configuration';
   import { Injectable } from '@spinajs/di';

   function tokenOf(c: Credentials): string | null {
     return c.kind === 'bearer' && typeof c.token === 'string' ? c.token : null;
   }

   function issuerOf(token: string): unknown {
     try {
       return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).iss;
     } catch {
       return undefined;
     }
   }

   @Injectable(AuthenticationStrategy)
   export class ClerkStrategy extends AuthenticationStrategy implements CredentialSelector {
     readonly name = 'clerk';
     readonly kinds = ['bearer'];
     readonly interactive = false;

     @Config('clerk.secretKey')
     protected SecretKey: string;

     @Config('clerk.issuer')
     protected Issuer: string;

     @Config('clerk.authorizedParties')
     protected AuthorizedParties: string[];

     public override async resolve() {
       const parties = this.AuthorizedParties;
       if (!this.SecretKey || !this.Issuer || !Array.isArray(parties) || parties.length === 0) {
         throw new InvalidConfiguration('clerk.secretKey, clerk.issuer and a non-empty clerk.authorizedParties are required');
       }
       await super.resolve();
     }

     accepts(c: Credentials): boolean {
       const token = tokenOf(c);
       return token !== null && token.length <= 8192 && token.split('.').length === 3 && issuerOf(token) === this.Issuer;
     }

     throttleKeys(c: Credentials, _ctx: AuthnContext): readonly ThrottleKey[] {
       const token = tokenOf(c);
       return token ? [{ kind: 'account', value: `clerk:${createHash('sha256').update(token).digest('hex').slice(0, 32)}` }] : [];
     }

     async verify(c: Credentials, _ctx: AuthnContext): Promise<StrategyOutcome> {
       const token = tokenOf(c);
       if (!token) return { ok: false, reason: 'unsupported_credentials' };
       try {
         const claims = await verifyToken(token, { secretKey: this.SecretKey, issuer: this.Issuer, authorizedParties: this.AuthorizedParties });
         return { ok: true, method: 'clerk', external: { provider: 'clerk', subject: claims.sub, claims } };
       } catch (err) {
         const expired = err instanceof TokenVerificationError && err.reason === TokenVerificationErrorReason.TokenExpired;
         return { ok: false, reason: expired ? 'expired' : 'invalid_credentials' };
       }
     }
   }
   ```

2. Import the strategy in the app entry before the boot, so it is registered when `authn.strategies` is read:

   ```ts
   import './auth/clerk-strategy.js';
   ```

3. Link Clerk users to identities. `DefaultAuthnService` maps `(clerk, <user id>)` through the identity link store. An unlinked user fails as `not_linked`; link users when they first appear (see [Account linking](../authn/10-account-linking.md)), or provision them on the fly (below).

## How it works

- `@spinajs/authn-http` turns `Authorization: Bearer a.b.c` into `{ kind: 'bearer', token }` and asks the listed strategies whose `accepts` is `true`.
- `verifyToken` fetches Clerk's JSON Web Key Set with the secret key and caches it; it refuses an expired token, a bad signature, another `iss` and an `azp` outside `authorizedParties`.
- `resolve()` runs when the strategy is resolved at start. Each of the three settings fails open when it is empty (`verifyToken` skips the `azp` check for an empty list and the issuer check without `issuer`), so a missing one stops the start instead.
- The strategy is per request (`interactive: false`): no session is created; each request carries its token.
- The throttle counts failures per token hash, never per raw token.

## Variations

- **No network on verify.** Pass `jwtKey` (the PEM public key from the Clerk Dashboard) instead of `secretKey`; `verifyToken` then checks the signature locally.
- **Provision unknown users.** Implement `linkingFor(external)` from `ExternalLinkingStrategy` and answer `{ jit: true, byVerifiedEmail: false }`, and turn on `authn.linking.jit`.
- **Roles from Clerk.** Copy claims you configured in the Clerk session token template into `attributes` of the outcome; they reach `Principal.attributes`.

## Pitfalls

- **Why not `JwtBearerStrategy`?** It requires an `aud` claim, and Clerk session tokens carry none unless you add one in a JWT template; it also does not check `azp`.
- **List `authorizedParties`.** Without it `verifyToken` does not check `azp`, so a token issued for another origin of the same Clerk instance passes. The `resolve()` above refuses an empty list; keep that check.
- **Put `clerk` before `jwt`.** `JwtBearerStrategy` accepts every JWT while it has an issuer configured and fails an unknown issuer as `invalid_credentials`, a final answer. Listed first, it would refuse every Clerk token before `clerk` is asked.

## See also

- [Strategies](../authn/03-strategies.md): the `AuthenticationStrategy` contract.
- [Credential extractors](../authn-http/02-credential-extractors.md): how the bearer credential is built.
- [Principal resolvers](../authn-http/03-principal-resolvers.md).
- [Integrations](README.md).

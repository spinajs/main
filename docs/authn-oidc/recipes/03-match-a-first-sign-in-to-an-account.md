# Match a first sign-in to an existing account by verified email

Let users who already have an account sign in with the company identity provider without linking it first: the first sign-in finds the account by the email the provider verified, and links the provider subject to it for every later sign-in. The example turns this on for a Keycloak realm and mails the user when a provider is linked to their account.

## When to use

- You move existing password users to single sign-on and do not want each of them to connect the provider by hand.
- The provider verifies email addresses and you trust it to: your own Keycloak, Okta or Auth0 tenant, or Google Workspace limited to your domain.

Do not use it for providers that never mark an email verified: the `entra` and `github` presets map no verified flag, so their users never match. Use [Connect a sign-in provider to an account](02-connect-a-sign-in-provider-to-an-account.md) for them.

## What you need

- Packages: `@spinajs/authn-oidc`, `@spinajs/authn`, `@spinajs/authn-orm` (`DbIdentityLinkStore`), `@spinajs/users` (`UserIdentityStore`, which finds an account by email and reports its stored email).
- A provider set up as in [Add "Sign in with Google" and "Sign in with Microsoft"](01-sign-in-with-google-and-microsoft.md).

## Steps

1. Turn on email matching twice: globally with `authn.linking.byVerifiedEmail`, and on the provider with `linking.byVerifiedEmail`. Either switch alone does nothing, so adding a provider never opens email matching by accident.
2. Narrow who can match with `requiredClaims`: a claim the login must carry with an exact value, checked before the core looks at any account.
3. Tell users when a provider was linked to their account. Matching by email is safe only while nobody else controls that address at the provider; a mail on every new link lets the owner notice one they did not make.

```ts sample
import { AuthnEventListener } from '@spinajs/authn';
import type { AuthnEvent, IdentityRef } from '@spinajs/authn';
import type { OidcConfig } from '@spinajs/authn-oidc';
import { Autoinject, Injectable } from '@spinajs/di';

export abstract class SecurityMail {
  /** Queues the mail; the listener does not wait for delivery. */
  abstract queueNewSignInMethod(id: IdentityRef, provider: string, at: Date): Promise<void>;
}

@Injectable(AuthnEventListener)
export class NewSignInMethodMail extends AuthnEventListener {
  @Autoinject(SecurityMail)
  protected Mail: SecurityMail;

  async on(e: AuthnEvent): Promise<void> {
    const provider = e.data?.provider;
    if (e.type !== 'identity.link' || e.outcome !== 'success' || !e.identity || typeof provider !== 'string') return;
    await this.Mail.queueNewSignInMethod(e.identity, provider, e.at);
  }
}

const oidc: OidcConfig = {
  providers: {
    corp: {
      preset: 'keycloak',
      baseUrl: 'https://sso.example.com',
      realm: 'corp',
      clientId: 'reports-app',
      clientSecret: { secret: 'env://OIDC_CORP_SECRET' },
      requiredClaims: { email_verified: true },
      linking: { byVerifiedEmail: true },
    },
  },
  redirects: { success: '/app', failure: '/login?sso=failed' },
};

// config/authn.ts
export default {
  authn: {
    strategies: [
      { name: 'local', service: 'LocalPasswordStrategy' },
      { name: 'oidc:corp', service: 'OidcStrategy' },
    ],
    linking: { jit: false, byVerifiedEmail: true },
    oidc,
  },
};
```

## How it works

1. The callback maps the claims. The email and its verified flag come from the same document (the ID token, else userinfo), and only a boolean `true` counts as verified.
2. `OidcStrategy` looks up the link `(oidc:corp, <sub>)`. With a link, the user is in, whatever the email says now.
3. Without a link, both switches on and a verified email, it asks `IdentityStore.findByLogin(email)` and then compares the found account's own stored email (`IdentityStore.display()`) with the verified one, ASCII case-insensitive. A login name that happens to equal the email does not count.
4. The core repeats the decision with the provider's switches, checks the account status and runs the `authn.login.identified` hooks. Only when they all pass does it write the link and publish `identity.link`, so a refused sign-in leaves no link behind.
5. Every later sign-in finds the link in step 2. Changing the email at the provider or in your app no longer matters.

The decision is drawn step by step on [Identity linking](../05-identity-linking.md).

## Variations

- **Google Workspace.** `{ preset: 'google', requiredClaims: { hd: 'example.com' }, linking: { byVerifiedEmail: true } }`. Without `hd`, any Google account that verified an address of yours could match.
- **Create accounts on first sign-in (JIT).** Set `authn.linking.jit` and the provider's `linking.jit`, and register an `IdentityStore` with a `provision(external)` method. `UserIdentityStore` of `@spinajs/users` has none, so with it a JIT sign-in ends in `not_linked`. [Identity linking](../05-identity-linking.md#create-accounts-on-first-login-for-the-company-idp-only) has a complete store; pair it with `requiredClaims` so only your organisation gets accounts.
- **Refuse some matches.** A `before` hook on `authn.login.identified` runs before the link is written; `ctx.refuse(code)` stops both the sign-in and the link. See [Map IdP claims and sync groups on every sign-in](04-map-claims-and-sync-groups.md).

## Pitfalls

- **Only the provider switch.** It has no effect without `authn.linking.byVerifiedEmail`, and the boot logs a warning.
- **Trusting `email_verified` from a provider that lets users set it.** Email matching hands the account to whoever controls the address at the provider. Turn it on only for providers you administer or that verify addresses themselves.
- **Expecting a match for Entra or GitHub users.** Their presets never mark the email verified, by design (nOAuth). Link them explicitly instead.
- **Mapping `subject` to the email.** The boot refuses `claims.subject` ending in `email`, `upn`, `preferred_username`, `login` or `name`: those change or get reassigned, the `sub` does not.
- **No `IdentityStore` registered.** `AuthnService` cannot be built, and an app that loads the OIDC routes does not start.

## See also

- [Identity linking](../05-identity-linking.md)
- [Claims mapping](../04-claims-mapping.md)
- [`@spinajs/authn` account linking](../../authn/10-account-linking.md)
- [React to authentication events](../../authn/recipes/06-react-to-authentication-events.md)
- [Identity and password stores](../../users/07-identity-and-password-stores.md)

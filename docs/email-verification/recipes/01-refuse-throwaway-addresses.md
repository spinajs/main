# Refuse throwaway and dead email domains

Turn the check on, pick a shared store and call `EmailVerification.check()` wherever a person types an email address. Addresses on disposable-mail domains, on domains with no mail server and on domains that do not exist are refused with one stable code; the reason stays in your logs. With `@spinajs/users` the sign-up, account creation and email change paths are covered by config alone.

## When to use

- Sign-ups from throwaway addresses create accounts nobody can reach.
- A newsletter, a contact form or a trial signup collects addresses outside the user accounts.
- Users can change their email address and must not switch to a throwaway one after signing up.

## What you need

- Packages: `@spinajs/email-verification`; a shared store as soon as more than one process runs, or you use the CLI, such as [`@spinajs/email-verification-redis`](../../email-verification-redis/README.md)
- For the reason of a refusal in your logs: `@spinajs/log`, imported once in the app
- For your own routes: `@spinajs/http`
- For accounts: `@spinajs/users`, and `@spinajs/authn-http` for `POST /auth/register`

## Steps

1. Enable the check in a config module of the app. Import the store package from the same file, so the `spinajs` CLI process registers it too ([why](../05-cli.md#the-store-package-in-the-cli-process)).

```js
// src/config/email-verification.js of your app
import '@spinajs/email-verification-redis';

export default {
  emailVerification: {
    enabled: true,
    store: 'RedisEmailVerificationStore',
    verifiers: [{ service: 'ListVerifier' }, { service: 'DnsVerifier' }],
    redis: { host: '10.0.0.12', port: 6379, password: process.env.REDIS_PASSWORD },
  },
};
```

2. Download the disposable-domain list once. Until the first sync the store holds no list entries, so only `DnsVerifier` refuses anything. [Keep the domain lists up to date](02-keep-domain-lists-up-to-date.md) makes it a scheduled job.

```sh
npx spinajs email-verification:sync
```

3. With `@spinajs/users`, you are done. Its `EmailDomainHook` checks the address on `authn.registration` (`POST /auth/register`), `users.create` (invites, the registrar, OIDC provisioning), `users.email.change` (a user asks for a new address) and `users.update` when the email changes. A refused sign-up answers `400 { "error": "action_refused", "code": "email_domain_refused" }`. Each path can be switched off:

```ts sample
const config = {
  users: {
    emailDomains: {
      apply: { registration: true, usersCreate: true, emailChange: true },
    },
  },
};

export default config;
```

4. In your own routes, call `check()` and answer with `code` only. `source` and `reason` tell which check refused; send them to logs, not to the client.

```ts sample
import { Autoinject } from '@spinajs/di';
import { EmailVerification } from '@spinajs/email-verification';
import { BaseController, BasePath, Body, CodedHttpException, Ok, Post } from '@spinajs/http';

interface SubscribeBody {
  email: string;
}

@BasePath('newsletter')
export class NewsletterController extends BaseController {
  @Autoinject(EmailVerification)
  protected Verification: EmailVerification;

  /** POST /newsletter/subscribe */
  @Post('subscribe')
  public async subscribe(@Body() body: SubscribeBody) {
    const result = await this.Verification.check(body.email);
    if (!result.allowed) {
      throw new CodedHttpException(400, result.code, 'Use an address you can receive mail at');
    }

    // Store the subscription and send the confirmation mail here.
    return new Ok({ subscribed: true, domain: result.domain });
  }
}
```

   A subscription from a disposable address answers 400 with `"code": "email_domain_refused"` in the problem body; [Return consistent API errors](../../http/recipes/02-return-consistent-errors.md) shows the whole shape.

## How it works

```mermaid
sequenceDiagram
  participant Route as Route or hook
  participant Service as EmailVerification
  participant List as ListVerifier
  participant Dns as DnsVerifier
  Route->>Service: check(email)
  Service->>Service: emailDomain(email)
  Service->>List: verify(domain)
  alt on an allow or block list
    List-->>Service: allow or refuse
  else unknown
    Service->>Dns: verify(domain), cached
    Dns-->>Service: refuse or unknown
  end
  Service-->>Route: allowed, or code + source + reason
```

- `check()` takes the part after the last `@`, normalises it (lower case, punycode) and refuses an unusable one with reason `invalid_domain`. Only the domain ever leaves the process.
- Verifiers run in `emailVerification.verifiers` order. The first `allow` or `refuse` wins; when all answer `unknown`, the address is allowed.
- `DnsVerifier` refuses `domain_not_found`, `no_mail_host` (no MX and no A or AAAA), `null_mx` and `disposable_mx`. Its verdicts are cached per domain in an in-process LRU and in the store, so a burst of sign-ups from one domain costs one DNS lookup.
- Concurrent checks of the same domain share one run.
- Every refusal is logged at info on the `email-verification` logger with the domain, `source` and `reason`, never the full address.

Details: [Checking an email](../01-checking-an-email.md), [Verifiers](../03-verifiers.md) and [Email domains](../../users/19-email-domains.md) in `@spinajs/users`.

## Variations

- **Another client code.** `emailVerification.refuseCode` (default `email_domain_refused`) is the `code` of every refusal, for example `'signup.email_rejected'`.
- **Fail closed.** `emailVerification.onError: 'refuse'` refuses an address when a verifier throws or exceeds `timeoutMs` (reason `verifier_error`). Use it only when a missed check costs more than a refused customer.
- **Stricter checks.** Add `RdapVerifier` and `HttpDomainVerifier` to `verifiers`: [Refuse new domains and ask a domain-check API](03-refuse-new-domains-and-ask-an-api.md).
- **Your own rule**, such as refusing a competitor's domains: write a `DomainVerifier` ([Custom verifiers and stores](../07-custom-verifiers-and-stores.md#custom-domainverifier)).

## Pitfalls

- **`enabled` defaults to `false`.** `check()` then allows everything without asking a verifier, and `EmailDomainHook` does not run the check.
- **A domain check is no ownership check.** An allowed domain can still hold a mistyped or foreign mailbox. Prove ownership with a mailed link: [Address verification](../../authn-local/14-address-verification.md) in `@spinajs/authn-local`, and `authn.login.requireVerifiedAddress` to block sign-in until then.
- **The memory store is per process.** With `MemoryEmailVerificationStore` each process caches and syncs on its own, and the CLI edits a store the app never sees.
- **Do not return `reason` or `source`.** They reveal which checks you run and make them easier to get around.

## See also

- [Checking an email](../01-checking-an-email.md)
- [Configuration](../02-configuration.md)
- [Registration route](../../authn-http/22-registration-route.md) of `@spinajs/authn-http`
- [Return consistent API errors](../../http/recipes/02-return-consistent-errors.md)
- [Find out why an address was refused](04-find-out-why-an-address-was-refused.md)

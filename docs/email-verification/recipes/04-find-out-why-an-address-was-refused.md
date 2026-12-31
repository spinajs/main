# Find out why an address was refused and let it through

A customer writes to support: "your sign-up says my address is not accepted". The client only saw `email_domain_refused`; find the verifier and the reason in the log or with a live check, then fix it with an `allow` entry that every process applies within seconds.

## When to use

- Support must answer a refused sign-up without a developer.
- A partner's or customer's company domain is on a public block list, or was registered last week.
- You build an admin page that shows why a domain is refused and lets an operator override it.

## What you need

- Packages: `@spinajs/email-verification` with a shared store, so that the CLI and the app see the same lists (see [Choosing a store](../06-choosing-a-store.md))
- For step 1: `@spinajs/log`, imported once in the app; without a log package a refusal leaves no log line
- The check set up: [Refuse throwaway and dead email domains](01-refuse-throwaway-addresses.md)

## Steps

1. Find the refusal in the log. Every refusal is logged at info on the `email-verification` logger with the domain, the `source` that decided and the `reason` as fields, never the full address. The message reads:

```text
Email domain partner-shop.example refused by list:disposable-email-domains: listed
```

2. Or ask every verifier live, without touching any cache:

```sh
npx spinajs email-verification:check anna@partner-shop.example
```

```text
domain partner-shop.example
list refuse listed list:disposable-email-domains
dns unknown resolves
```

3. Pick the fix from the source and the reason:

| Source and reason | Cause | Fix |
| --- | --- | --- |
| `list:<synced source>`, `listed` | A downloaded list has the domain | `email-verification:allow <domain>` |
| `list:admin`, `listed` | Someone blocked it by hand | `email-verification:unlist --kind block <domain>` |
| `dns`, `domain_not_found`, `no_mail_host`, `null_mx` | The domain receives no mail, or the address is mistyped | Usually none; ask for another address |
| `dns`, `disposable_mx` | Its mail server is on a `block-mx` list | `email-verification:allow <domain>`, or unlist the MX host |
| `rdap`, `domain_too_new` | Registered less than `rdap.minAgeDays` ago | `email-verification:allow <domain>` |
| `http:<provider>`, the provider's `reason` | An external service flags it | `email-verification:allow <domain>` |
| `address`, `invalid_domain` | No usable domain after the `@` | None; the address is malformed |
| `<verifier>`, `verifier_error` | A verifier failed while `onError` is `'refuse'` | Find the warning logged just before it |

4. Allow the domain. An `allow` entry covers the domain and its subdomains, beats every block entry and ends the chain before the cached verifiers run.

```sh
npx spinajs email-verification:allow partner-shop.example
npx spinajs email-verification:check anna@partner-shop.example
```

```text
domain partner-shop.example
list allow list:admin
dns unknown resolves
```

5. For an admin page, do the same from code: `explain()` gives the live answers, and the store takes the override, as the CLI commands do.

```ts sample
import { AutoinjectService } from '@spinajs/configuration';
import { Autoinject, Injectable } from '@spinajs/di';
import { ADMIN_SOURCE, EmailVerification, EmailVerificationStore, normalizeDomain } from '@spinajs/email-verification';
import { InvalidArgument } from '@spinajs/exceptions';

@Injectable()
export class EmailDomainSupport {
  @Autoinject(EmailVerification)
  protected Verification: EmailVerification;

  @AutoinjectService('emailVerification.store', EmailVerificationStore)
  protected Store: EmailVerificationStore;

  /** One line per verifier, for example `rdap refuse domain_too_new`. */
  public async why(email: string): Promise<string[]> {
    const { domain, outcomes } = await this.Verification.explain(email);
    if (domain === null) return ['no usable domain in this address'];
    return outcomes.map((o) => [o.verifier, o.verdict.result, o.verdict.reason, o.verdict.source, o.error].filter((x) => x !== undefined).join(' '));
  }

  public async allow(rawDomain: string): Promise<void> {
    const domain = normalizeDomain(rawDomain);
    if (domain === null) throw new InvalidArgument(`not a domain: ${rawDomain}`);
    await this.Store.upsertEntries([{ domain, kind: 'allow', source: ADMIN_SOURCE }]);
  }
}
```

## How it works

- `check()` stops at the first `allow` or `refuse`; `explain()` asks every verifier in config order, reads no cache, writes none and reports a thrown error as `unknown` with its `error`.
- The CLI commands write to the store under the source `admin`. The write changes `listVersion`, and `ListVerifier` in every process reloads within `lists.refreshSeconds` (30 s by default).
- `ListVerifier` is never cached and runs first, so an `allow` entry wins even while a `dns`, `rdap` or `http` refusal of the same domain is still cached.
- A sync never touches `admin` entries, so the override survives every list update.

Details: [Checking an email](../01-checking-an-email.md#explainemail), [Domain lists and sync](../04-domain-lists-and-sync.md) and [CLI](../05-cli.md).

## Variations

- **Review all overrides**: `npx spinajs email-verification:list --kind allow --source admin` prints `<kind> <source> <domain>` lines, sorted.
- **Block instead of allow**, for a domain the lists miss: `npx spinajs email-verification:block <domain>`, or `--mx` for the mail host of a throwaway service.
- **Take an override back**: `npx spinajs email-verification:unlist --kind allow partner-shop.example`.

## Pitfalls

- **An `allow` entry wins only when `ListVerifier` runs first.** With `ListVerifier` later in `emailVerification.verifiers`, an earlier verifier's refusal ends the chain before the list is read.
- **Do not unlist a synced entry.** `unlist --source disposable-email-domains` removes it until the next sync that downloads the list puts it back. Allow the domain instead.
- **A removed `block-mx` host keeps refusing for a while.** The `disposable_mx` verdict stays cached for up to `dns.ttl.negative` (1 h by default). An `allow` entry applies at once.
- **With the memory store, the CLI changes nothing the app sees.** The `spinajs` process has its own empty store. Use a shared store.
- **`explain()` is not free.** It calls every verifier live, DNS, RDAP and the HTTP providers included. Keep it behind an admin route, not on a public one.

## See also

- [CLI](../05-cli.md)
- [Checking an email](../01-checking-an-email.md)
- [Keep the domain lists up to date](02-keep-domain-lists-up-to-date.md)

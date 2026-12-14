# Refuse new domains and ask a domain-check API

Add `RdapVerifier` to refuse domains registered a few days ago, and `HttpDomainVerifier` to ask one or more external domain-check services. Both cache their answers per domain, so each domain costs one outside call per TTL, however many people sign up with it.

## When to use

- Fraud sign-ups come from domains registered the same week, which no public list knows yet.
- You pay for, or trust, a domain reputation service and want its verdict in the same check.
- Lists and DNS alone let too many throwaway addresses through.

## What you need

- Packages: `@spinajs/email-verification` and a shared store, so the cached answers are shared by every process (see [Choosing a store](../06-choosing-a-store.md))
- The basic setup: [Refuse throwaway and dead email domains](01-refuse-throwaway-addresses.md)
- For a paid service: its URL, the JSON field that holds the verdict, and an API key in your secret config

## Steps

1. Add both verifiers after the cheap ones. `ListVerifier` and `DnsVerifier` decide most addresses locally, so RDAP and the API only see domains that exist and are on no list.

```ts sample
const config = {
  emailVerification: {
    enabled: true,
    verifiers: [{ service: 'ListVerifier' }, { service: 'DnsVerifier' }, { service: 'RdapVerifier' }, { service: 'HttpDomainVerifier' }],
    timeoutMs: 3000,
    rdap: {
      minAgeDays: 14,
    },
  },
};

export default config;
```

2. Describe each API as a provider: a URL template with `{domain}`, the dot path of the value to test, and the values that mean refuse. Put the key into `headers`, never into the URL.

```ts sample
const config = {
  emailVerification: {
    http: {
      providers: [
        {
          name: 'kickbox-open',
          url: 'https://open.kickbox.com/v1/disposable/{domain}',
          resultPath: 'disposable',
          refuseWhen: [true],
          reason: 'disposable',
        },
        {
          name: 'domain-risk',
          url: 'https://domain-risk.example.com/v2/domains/{domain}',
          headers: { Authorization: `Bearer ${process.env.DOMAIN_RISK_API_KEY}` },
          resultPath: 'risk.level',
          refuseWhen: ['high', 'critical'],
          reason: 'risky_domain',
          ttlSeconds: 43200,
        },
      ],
    },
  },
};

export default config;
```

3. Try it on one address before you deploy. `email-verification:check` asks every verifier live, reads and writes no cache, and prints one line per verifier:

```sh
npx spinajs email-verification:check someone@brand-new-shop.example
```

```text
domain brand-new-shop.example
list unknown
dns unknown resolves
rdap refuse domain_too_new
http unknown clean
```

## How it works

**`RdapVerifier`**

1. Loads the IANA bootstrap file (`rdap.bootstrapUrl`) once and refreshes it every 24 h, to find the RDAP server of the domain's TLD. A TLD without one answers `unknown`.
2. Asks for the domain, then each parent down to two labels, at most `rdap.maxLookups` requests. A `404` moves to the parent and never refuses.
3. Reads the earliest `registration` event. Younger than `rdap.minAgeDays`: `refuse` with reason `domain_too_new`, cached for `rdap.ttl.negative` (1 h). Older: cached for `rdap.ttl.positive` (30 days).
4. A `429` answers `unknown` and is cached for `rdap.rateLimitedTtlSeconds`, so a busy registry is not asked again at once.

**`HttpDomainVerifier`**

1. Asks the providers in order; the first refusal wins, with source `http:<name>` and the provider's `reason`.
2. A non-`200` status, a body that is not JSON, or a value at `resultPath` of another type than the `refuseWhen` items answers `unknown` for that provider.
3. A refusal is cached for that provider's `ttlSeconds`. A clean answer from all providers is cached for the lowest `ttlSeconds`. An answer where any provider failed is not cached, so the next check asks again.

Every call goes through `SafeFetch`: `https://` only, no redirects, a size cap. Header values and response bodies are never logged. Details: [Verifiers](../03-verifiers.md) and [Configuration](../02-configuration.md#http-providers).

## Variations

- **Debug a provider from code.** `explain(email)` returns `{ domain, outcomes }` with every verifier's live answer and its `error`, the same data the CLI prints: see [Find out why an address was refused](04-find-out-why-an-address-was-refused.md).
- **Only domain age, no API.** Leave `HttpDomainVerifier` out of `verifiers`; it runs only when listed.
- **A check no provider fits**, such as a lookup in your own fraud database: write a `DomainVerifier` with `cacheable: true` and a `ttlFor()` ([Custom verifiers and stores](../07-custom-verifiers-and-stores.md#custom-domainverifier)).
- **Bound the extra latency.** `timeoutMs` limits each verifier call (default 3000 ms); `rdap.requestTimeoutMs` limits one RDAP request (default 2000 ms). A verifier over `timeoutMs` counts as an error and its answer is not cached.

## Pitfalls

- **Every provider sees the domain of each new address.** Only the domain is sent, never the address, but check that this is allowed by your privacy terms.
- **`refuseWhen` compares types too.** `refuseWhen: [true]` never matches the string `"true"`; the answer is then `unknown` for that provider.
- **Errors allow by default.** A provider that is down answers `unknown`, so the address passes. `onError: 'refuse'` covers only verifiers that throw or time out, not a provider that answers `503`.
- **Keep `timeoutMs` above the slowest verifier.** RDAP may make up to `maxLookups` requests in one call.
- **Set `http.providers` in one config file.** A second file's array replaces the first one whole.

## See also

- [Verifiers](../03-verifiers.md)
- [Configuration](../02-configuration.md)
- [Refuse throwaway and dead email domains](01-refuse-throwaway-addresses.md)

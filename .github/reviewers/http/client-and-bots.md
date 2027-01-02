---
area: http
paths:
  - 'packages/http/src/middlewares/RealIp.ts'
  - 'packages/http/src/bot/**'
  - 'packages/http-bot/src/**'
  - 'packages/*/src/controllers/**'
  - 'packages/*/src/policies/**'
  - '**/config/http*'
imports:
  - '@spinajs/http'
  - '@spinajs/http-bot'
  - '@spinajs/authn-http'
  - '@spinajs/util'
symbols:
  - BaseController
  - BasePolicy
  - RealIp
  - AuthnRealIp
  - Ip
  - realIp
  - requestOrigin
  - requestProxyTrust
  - trustedClientAddress
  - parseTrustProxy
  - remoteAddress
  - hostname
  - cidrMatcher
  - publicOrigin
  - BotCheck
  - BotVerifier
---

# HTTP reviewer: the address of the client, and bot checks

This file covers where the address of a client and the origin of the application come from, which proxies are trusted, and
`@BotCheck` with its verifiers. Policies, CORS and CSRF are in `guards.md`, other headers in `raw-input.md`, rate limits in
`limits.md`.

## Read first

- `../_common.md`
- `packages/http/CLAUDE.md`, and `packages/http-bot/CLAUDE.md` for bot checks, as they were before the pull request
- `.claude/skills/using-http/SKILL.md`, "Rules"
- by feature, in `docs/http/`: `17-client-ip-and-trust-proxy.md`, `25-untrusted-headers.md`, `23-bot-check.md`; in
  `docs/http-bot/`: `README.md`. Bot checks on sign-in routes: `docs/authn-http/23-bot-checks.md`

## The address of the client

### HTTP-CLIENTIP-01 (block): the client address comes from `@Ip()` or `req.storage.realIp`, and a range from `cidrMatcher`

**Why:** Any other source gives the address of the proxy, or one that the client wrote itself. As text, `10.1` is also the start of
`10.100.0.1`, and a range such as `172.16.0.0/12` has no text that all its addresses start with.
**Find:** Look for code that needs an address: limits, audit entries, network policies, calls to a provider. Follow the value back.
Look for `startsWith`, `split('.')`, a regular expression or an IP package near it.
**Break:**
- A header of a CDN, such as `cf-connecting-ip` or `true-client-ip`, or the `Forwarded` header, is read directly.
- The request has another name than `req`, and `ip`, `ips` or `hostname` is read from it.
- An own parser for trusted proxies, in place of `parseTrustProxy` and `trustedClientAddress`.
- `realIp` is missing, and the code goes on as if the address were allowed. On a Unix socket it can be `undefined`.
- A prefix that does not end at a dot, a regular expression, or a list of prefixes in place of a range.
- `cidrMatcher(...)` returns `null` for a malformed entry, and the code treats `null` as "no limits".
**Not a break:** `req.storage.realIp ?? req.socket.remoteAddress` for a log line; `realIp.startsWith('10.')`, a prefix of whole
octets, as some pages of the docs have it. `realIp` holds no `::ffff:` form.
**Lint covers:** `no-unchecked-client-address`: `req.ip`, `req.ips`, `req.secure`, `.remoteAddress` without `??`, and the literals
`x-forwarded-for`, `-proto`, `-host`, `-port` and `x-real-ip`.
**Source:** `docs/http/17-client-ip-and-trust-proxy.md`, "Best practices", "Important behaviour";
`docs/http/22-header-and-cookie-helpers.md`, "IP ranges"; `packages/http/CLAUDE.md`, "Invariants".

    if (ip.startsWith('10.1')) return;                                // bad

    const inside = cidrMatcher(ranges);                               // good: once, in the constructor or resolve()
    if (!inside) throw new InvalidOption('bad network list');
    if (!ip || !inside(ip)) throw new Forbidden('network not allowed');

### HTTP-CLIENTIP-02 (block): the trust in proxies says how many, or which ones

**Why:** With more trust than there are proxies, a client writes its own address and passes limits and network checks. With too
little, all clients share the address of the proxy.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| A list of ranges or names, `['uniquelocal']` | The proxy addresses are known | A proxy behind a Unix socket |
| A hop count, `1` | A socket, or a fixed chain of proxies with unknown addresses | An application that clients can also reach directly |
| `authn.http.trustProxy` | Existing applications | New ones: it wins over `http.trustProxy`, so set only the shared key |
| Subclass of `RealIp`, `clientAddress(req)` | A CDN that sends the address in its own header | A usual `X-Forwarded-For` chain |
| Subclass of `RealIp`, `proxyTrust()` | A package that has a trust setting of its own | A fixed value |

**Find:** Look for changes of these keys and for subclasses of `RealIp` or `AuthnRealIp`.
**Break:**
- A hop count that is higher than the number of proxies that the pull request or the docs name.
- The pull request says that the application runs behind a proxy, new code uses the client address, and no configuration sets
  `http.trustProxy`. When only a part of the configuration is visible, this goes under "Not seen".
- `clientAddress(req)` uses the header of the CDN without a check that the direct peer is trusted (`isTrustedPeer` with
  `this.effectiveTrust()`), or without `isIP` on the value.
- `onBefore` is overridden and no longer stores the trust, so `requestOrigin()` and the CSRF guard trust no proxy.
- The subclass is registered with `@Injectable(ServerMiddleware)`, not with `DI.register(Mine).as(RealIp)`. With
  `@spinajs/authn-http` the parent to extend is `AuthnRealIp`.
**Source:** `docs/http/17-client-ip-and-trust-proxy.md`, "Configuration", "`RealIp`: custom implementation", "`RealIp`: trust from
another setting", "Important behaviour".

### HTTP-CLIENTIP-03 (block): a link that others follow is not built from the `Host` of the request

**Why:** A client can send any `Host`, and a forged one is still a well-formed origin. A reset link built from it carries the token
of the victim to the site of the attacker.
**Choices:**

| Source of the first part | Fits | Does not fit |
| --- | --- | --- |
| `authn.local.reset.url`, `authn.local.verify.url` | The account mails of `@spinajs/authn-local` | Other mails |
| `authn.http.publicOrigin` | The address that an OIDC provider calls back, signed requests | A front end on another host |
| An own configuration key with an absolute URL | Links in other mails, in messages and in stored records | An address per tenant |
| `requestOrigin(req, requestProxyTrust(req))` | A comparison with `Origin`, a link in the answer to the same client | Anything that leaves this exchange |

**Find:** Look for absolute links in mails, messages, jobs, stored records, cached replies and redirects to a provider. Follow their
first part back to its source.
**Break:**
- The first part comes from `requestOrigin()`, `Host`, `req.hostname` or `X-Forwarded-Host`, and the link goes into a mail, a
  message, a job or a stored record.
- The same in a reply of `@ResponseCache` that several callers share, without the host in `vary`. One caller then plants its links
  in the reply of all.
- An own sign-in flow sends such an address to a provider as the place to come back to.
**Not a break:** a host that was found in a list of known hosts, such as the domain of a tenant; `@spinajs/authn-oidc` without
`publicOrigin`, which falls back to the request and warns at boot.
**Source:** `docs/http/25-untrusted-headers.md`, "Decisions"; `docs/authn-oidc/09-security.md`;
`docs/authn-local/06-reset-and-invite.md`, "Best practices"; `docs/cache-http/README.md`, "What the key leaves out".

    const url = `${requestOrigin(req, requestProxyTrust(req))}/reset?token=${token}`;   // bad: in a mail

    @Config('app.publicUrl')                                                          // good
    protected PublicUrl: string;

## Bot checks

### HTTP-BOT-01 (block): `@BotCheck(name)` has an entry with its name and a verifier

**Why:** An unknown name is off, and nothing says so. The route then looks protected and lets every bot in.
**Find:** For each `@BotCheck('name')`, look for `http.bot.checks.<name>` in the configuration of the package, for the verifier it
names and for the import of `@spinajs/http-bot` in the application.
**Break:**
- No entry `http.bot.checks.<name>` with this exact name. A package ships one with `enabled: false`.
- An own call to a captcha provider in an action, a policy or an argument.
- The name of the check has a `-` and the entry has no `action`. reCAPTCHA v3 allows only letters, digits, `/` and `_`.
**Not a break:** a check that ships disabled. An unknown verifier or fallback of an enabled check stops the boot.
**Source:** `docs/http/23-bot-check.md`, "How it works", "Configuration"; `docs/authn-http/23-bot-checks.md`.

### HTTP-BOT-02 (block): a check fails closed on a route that guards an account

**Why:** With `onUnavailable: 'allow'` an outage opens the route. A wrong secret gives the same verdict as an outage, so one typo
switches the check off for good.
**Find:** Read `onUnavailable`, `fallback`, `expectedHostnames` and the secret of each new check and verifier.
**Break:**
- `onUnavailable: 'allow'` for a login, a registration, a password reset or a code request.
- The bot check is the only limit on a route that checks a secret. See `HTTP-THROTTLE-01` of `limits.md`.
- The verifier in `fallback` is not strong enough alone. A client may pick it at once with `x-bot-verifier`.
- `expectedHostnames` is empty in a production example or configuration. A token from any host of the key is then accepted.
- The secret is a literal in the repository.
**Not a break:** `'allow'` on a newsletter or a contact form.
**Source:** `docs/http-bot/README.md`, "Options", "Verdicts"; `docs/http-bot/recipes/02-fall-back-to-a-v2-challenge.md`, "Pitfalls";
`docs/http-bot/recipes/03-handle-recaptcha-outages.md`, "Pitfalls".

### HTTP-BOT-03 (block): an own verifier gives one of three verdicts and has the two decorators

**Why:** An outage that is reported as `failed` locks real users out, and `onUnavailable` never decides. Without `@NewInstance()`
two entries of the configuration share one secret.
**Find:** For each class that extends `BotVerifier`, read its decorators, its constructor and each `catch`.
**Break:**
- `@Injectable(BotVerifier)` or `@NewInstance()` is missing.
- The class reads options that no `@OptionsSchema` describes. A missing secret or a wrong number is then found at the first request.
- A network error, a timeout, an answer that cannot be read or a refused secret ends as `failed`, or is thrown.
- `passed` is the result of a path that did not see a positive answer of the provider, such as a default at the end.
- The options, the form, the token or the raw error is logged.
- The address sent to the provider is not `input.ip`. The service has taken it from `storage.realIp`.
**Source:** `docs/http/23-bot-check.md`, "Services and extension points"; `packages/http-bot/CLAUDE.md`, "Invariants".

### HTTP-BOT-04 (fix): `@BotCheck` stands above the other middlewares of the route

**Why:** Decorators apply from the bottom up, so the lowest one runs first. A check that runs before the rate limit pays for a
call to the provider, and uses up the token of the client, for a request that is refused anyway.
**Find:** Read the order of the decorators on each route with `@BotCheck`.
**Break:** a limit or another middleware that can refuse stands above `@BotCheck`.
**Source:** `docs/http/23-bot-check.md`, "How it works".

    @BotCheck('newsletter')      // good: runs last
    @RateLimit(10, 60)
    public async subscribe(@Body() body: SubscribeDto) { ... }

## Changes inside the package

These rules are for a pull request that changes `packages/http/src` or `packages/http-bot/src`. Skip them for other changes.

### HTTP-CLIENTIP-20 (block): `true` means one proxy, and the walk stops at a bad entry

**Why:** With `true` as "trust all", a client can write its own address in every application that uses it.
**Find:** Read changes of `src/middlewares/RealIp.ts` and of the trust helpers. Compare each setting with the docs page.
**Break:**
- `http.trustProxy: true` accepts more than one hop.
- An entry of `X-Forwarded-For` that is no address is skipped, and the walk goes on to entries that the client wrote.
- `requestOrigin()` takes another value than the first one of `X-Forwarded-Proto` and `X-Forwarded-Host`.
**Source:** `packages/http/CLAUDE.md`, "Invariants"; `docs/http/17-client-ip-and-trust-proxy.md`, "Important behaviour".

### HTTP-BOT-20 (block): calls to a provider keep their limits, and the secret stays in the form

**Why:** A redirect or a plain `http` address can carry the secret to another host. An error with the form in it lands in a log.
**Find:** In `packages/http-bot/src`, list every network call and every place that builds an error or a log line.
**Break:**
- A call that does not go through `postFormForJson`, or a change there that drops https only, no redirect, the timeout or the size
  cap.
- `BotHttpError` gets a field with the address, the body or the original error. It carries only `failure` and `status`.
- The reason of the verifier is sent to the client.
- A verifier class is renamed, and the pull request does not call it breaking. `service` in configurations names the class.
**Source:** `packages/http-bot/CLAUDE.md`, "Invariants"; `docs/http/23-bot-check.md`, "Answers".

## Features without a rule

- Malformed values in `http.trustProxy` and `http.bot`, and an unknown verifier of an enabled check: the boot refuses them.
- `minScore` and `maxAgeSeconds` of a verifier: a schema checks them, and the operator picks the value.
- The 400 and 503 answers of a bot check: fixed in the package. An own answer is an exception handler, see `errors.md`.
- The tenant that is taken from a host: belongs to `@spinajs/tenancy-http`.

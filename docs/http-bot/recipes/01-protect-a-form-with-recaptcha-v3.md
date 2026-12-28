# Protect a form with reCAPTCHA v3

Stop scripts from posting to an anonymous form without showing people a puzzle. The page asks Google's reCAPTCHA v3 for a token, sends it in a header, and `@BotCheck` asks `RecaptchaV3Verifier` to check it before the route reads its body. Missing tokens, low scores, stale or reused tokens and tokens from hosts you did not list are refused with 400.

## When to use

- A sign-up, contact or newsletter form gets bot submissions.
- A route is anonymous and costs you something per call: a mail, a database row, a call to a paid API.
- You want the check off in development and on in production, with no code change.

## What you need

- Packages: `@spinajs/http`, `@spinajs/http-bot`
- A reCAPTCHA v3 key pair from the reCAPTCHA admin console, with your domains added. The site key goes to the page, the secret key to the server configuration.
- `http.trustProxy` set when the app runs behind a proxy, so `siteverify` gets the client's address ([Client IP](../../http/17-client-ip-and-trust-proxy.md)).

## Steps

1. Import the package once in the app entry, so its verifiers register in DI:

```ts
import '@spinajs/http-bot';
```

2. Guard the route with `@BotCheck(name)`. The name is the key of the check in `http.bot.checks`.

```ts sample
import { BaseController, BasePath, Body, BotCheck, Ok, Post, Public } from '@spinajs/http';

@BasePath('newsletter')
export class NewsletterController extends BaseController {
  @Post('subscribe')
  @Public('anyone may subscribe; the bot check is the guard')
  @BotCheck('newsletter')
  public subscribe(@Body() form: object) {
    return new Ok({ subscribed: true, form });
  }
}
```

   `@BotCheck` on the class guards every route of the controller.

3. Name a verifier and turn the check on. Both switches must be true, `http.bot.enabled` and the check's `enabled`; otherwise the route lets every request through and no verifier is built.

```js title="config/http.js"
export default {
  http: {
    bot: {
      enabled: true,
      verifiers: [
        {
          service: 'RecaptchaV3Verifier',
          name: 'recaptcha-v3',
          secret: process.env.RECAPTCHA_V3_SECRET,
          minScore: 0.5,
          expectedHostnames: ['app.example.com'],
        },
      ],
      checks: {
        newsletter: { enabled: true, verifier: 'recaptcha-v3' },
      },
    },
  },
};
```

   `service` is the class name, `name` is what the checks refer to. The check sends its name, `newsletter`, as the expected action; set `action` on the check to send another one.

4. On the page, ask for a token right before the submit, with the same action, and send it in `x-bot-token`:

```js
const token = await grecaptcha.execute(V3_SITE_KEY, { action: 'newsletter' });
const res = await fetch('/newsletter/subscribe', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-bot-token': token },
  body: JSON.stringify({ email }),
});
```

5. Try it without a token:

```sh
curl -i -X POST -H 'content-type: application/json' -d '{"email":"ann@example.com"}' localhost:3000/newsletter/subscribe
# HTTP/1.1 400 Bad Request
# Cache-Control: no-store
# {"error":"bot_check_failed","reason":"missing"}
```

## How it works

- `@BotCheck('newsletter')` attaches `BotCheckMiddleware`. It runs after the policies and before the route arguments are extracted, so a refused request never reaches validation or the action.
- `BotCheckService` reads the token from `x-bot-token` (`http.bot.header`). A missing token, or one over 2048 characters, is `missing` without a call to Google.
- `RecaptchaV3Verifier` POSTs `secret`, `response` (the token) and `remoteip` to `siteverify`. A token passes when Google answers `success: true` and:
  - `hostname` is in `expectedHostnames` (when the list is set);
  - `challenge_ts` is at most `maxAgeSeconds` (default 120) old;
  - `action` equals the check's action;
  - `score` is at least `minScore` (default 0.5).
- Any other answer is `failed`: 400 `{ "error": "bot_check_failed", "reason": "failed" }`. The verifier's own reason (`low_score`, `action_mismatch`, `stale_token`, `hostname_mismatch` or Google's first error code) is logged at debug level and never sent to the client.
- With the check on, the verifiers are built at startup. A missing or empty `secret`, a non-https `endpoint` or another [bad option](../README.md#options) throws `InvalidConfiguration`, and a check naming a verifier that is not in `http.bot.verifiers` throws `InvalidOption`; the app does not start. With every check off the entries are not looked at.

Details: [`@spinajs/http-bot`](../README.md#verdicts) and [Bot checks](../../http/23-bot-check.md).

## Variations

- **A stricter form.** Add a second entry of the same class with its own threshold; each entry is its own instance. Point each check at the entry it needs:

```js
verifiers: [
  { service: 'RecaptchaV3Verifier', name: 'recaptcha-v3', secret: process.env.RECAPTCHA_V3_SECRET },
  { service: 'RecaptchaV3Verifier', name: 'recaptcha-v3-strict', secret: process.env.RECAPTCHA_V3_SECRET, minScore: 0.7 },
],
checks: {
  newsletter: { enabled: true, verifier: 'recaptcha-v3' },
  signup: { enabled: true, verifier: 'recaptcha-v3-strict' },
},
```

- **Watch the scores before you pick `minScore`.** Subclass the verifier, log what Google answers, and name your class in `service`. The subclass keeps the options, defaults and bounds of `RecaptchaV3Verifier`. Start with a low `minScore`, read the logs for a while, then raise it.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { BotVerifier } from '@spinajs/http';
import type { BotCheckInput, BotVerdict } from '@spinajs/http';
import { RecaptchaV3Verifier } from '@spinajs/http-bot';

@Injectable(BotVerifier)
@NewInstance()
export class ScoreLoggingRecaptchaVerifier extends RecaptchaV3Verifier {
  public async verify(input: BotCheckInput): Promise<BotVerdict> {
    const verdict = await super.verify(input);
    if (verdict.result !== 'unavailable') {
      this.Log.info({ action: input.action, result: verdict.result, score: verdict.score }, 'reCAPTCHA ${action}: ${result}, score ${score}');
    }
    return verdict;
  }
}
```

```js
verifiers: [{ service: 'ScoreLoggingRecaptchaVerifier', name: 'recaptcha-v3', secret: process.env.RECAPTCHA_V3_SECRET, minScore: 0.1 }],
```

- **Turn it on per environment.** Keep `http.bot.enabled: false` in the base config and set it to `true` in the production config ([values per environment](../../configuration/recipes/02-values-per-environment.md)).
- **Login and other auth routes.** `@spinajs/authn-http` already puts `@BotCheck` on login, registration, password reset, code login and the passkey challenge, shipped off. Turn them on with `checks.login.enabled: true` and so on ([bot checks on the anonymous routes](../../authn-http/23-bot-checks.md)).

## Pitfalls

- A token is valid for two minutes and only once. Get it at submit time, not on page load, and get a new one for each retry: a reused token comes back as Google's `timeout-or-duplicate` and fails.
- The action on the page must equal the check's action, and reCAPTCHA v3 allows only letters, digits, `/` and `_` in it. A check named `newsletter-signup` needs `action: 'newsletter_signup'` on the check and on the page.
- `expectedHostnames` is empty by default and then accepts a token issued on any of the key's domains. Set it in production.
- A cross-origin page must be allowed to send `x-bot-token`: add it to `http.cors.allowedHeaders` when that list is set ([CORS](../../http/16-cors.md)).
- The secret belongs in the environment or a secret store, never in a committed file or the page ([keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md)).
- `@BotCheck` does not count requests. Put a [rate limit](../../http/recipes/06-rate-limit-routes.md) on the route too: a client with a valid token can still post as often as it gets tokens.

## See also

- [`@spinajs/http-bot` options and verdicts](../README.md)
- [Bot checks in `@spinajs/http`](../../http/23-bot-check.md)
- [Show a v2 challenge when the v3 score is low](02-fall-back-to-a-v2-challenge.md)
- [Choose what happens when reCAPTCHA is unreachable](03-handle-recaptcha-outages.md)

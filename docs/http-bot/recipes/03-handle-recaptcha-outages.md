# Choose what happens when reCAPTCHA is unreachable

When `siteverify` times out, answers an error or the secret is wrong, the verifier cannot judge the token. Each check decides what that means: refuse the request with 503 (the default), or let it through with a warning. Pick per route, keep the wait short, and know which log line tells you why.

## When to use

- A login must stay closed to bots even when Google is down, but a newsletter form should keep working.
- Your servers reach `www.google.com` slowly or not at all.
- You need to tell an outage from a wrong secret in the logs.

## What you need

- Packages: `@spinajs/http`, `@spinajs/http-bot`
- A check that uses a reCAPTCHA verifier ([Protect a form with reCAPTCHA v3](01-protect-a-form-with-recaptcha-v3.md)).

## Steps

1. Set `onUnavailable` per check. `refuse` (default) answers 503; `allow` lets the request through.

```js title="config/http.js"
export default {
  http: {
    bot: {
      enabled: true,
      verifiers: [
        { service: 'RecaptchaV3Verifier', name: 'recaptcha-v3', secret: process.env.RECAPTCHA_V3_SECRET, timeoutMs: 2000 },
      ],
      checks: {
        signup: { enabled: true, verifier: 'recaptcha-v3', onUnavailable: 'refuse' },
        newsletter: { enabled: true, verifier: 'recaptcha-v3', onUnavailable: 'allow' },
      },
    },
  },
};
```

   `timeoutMs` (default 3000) caps how long a request waits for `siteverify`. A timeout is an unavailable verdict, not a failed token.

2. When your servers cannot reach `www.google.com`, point the verifier at Google's `recaptcha.net` mirror. The `endpoint` must be https, or the app does not start.

```js
{ service: 'RecaptchaV3Verifier', name: 'recaptcha-v3', secret: process.env.RECAPTCHA_V3_SECRET, endpoint: 'https://www.recaptcha.net/recaptcha/api/siteverify' },
```

3. On the page, treat 503 as "try again later", not as "you are a bot":

```js
const res = await fetch('/accounts', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bot-token': token }, body });
if (res.status === 503 && (await res.clone().json()).error === 'bot_check_unavailable') {
  const seconds = Number(res.headers.get('retry-after') ?? 30);
  showNotice(`The sign-up check is down. Try again in ${seconds} seconds.`);
}
```

4. Read the reason in the logs. The verifier logs on the `http-bot` logger, the check on the `http` logger:

| Log line | Level | Meaning |
| --- | --- | --- |
| `reCAPTCHA verifier recaptcha-v3 is unavailable: timeout` | warn | No answer within `timeoutMs`. Also `network`, `status` (non-2xx), `redirect`, `not_json`, `too_large` (over 64 KiB). |
| `reCAPTCHA verifier recaptcha-v3 got an answer without success` | warn | A JSON answer without a boolean `success` (`invalid_answer`). |
| `reCAPTCHA verifier recaptcha-v3 is misconfigured: invalid-input-secret; check its secret` | error | Google rejected the secret. Every request of the check is unavailable until you fix it. |
| `Bot check signup refused: verifier recaptcha-v3 is unavailable (timeout)` | warn | `onUnavailable: 'refuse'`; the client got 503. |
| `Bot check newsletter let requests through: verifier recaptcha-v3 is unavailable (timeout)` | warn | `onUnavailable: 'allow'`; logged at most once a minute per check. |

## How it works

- `RecaptchaV3Verifier` and `RecaptchaV2Verifier` return `{ result: 'unavailable', reason }` for every call that gives no usable answer. They never throw for an outage, and the secret never appears in a log line or an error.
- The call follows no redirect, uses the timeout and reads at most 64 KiB of a 2xx JSON answer; anything else is unavailable.
- Google's `missing-input-secret` and `invalid-input-secret` are unavailable too (`misconfigured`): a bad secret is your fault, not the client's, so it does not count as a failed token.
- `BotCheckService` turns an unavailable verdict into 503 `{ "error": "bot_check_unavailable" }` with `Retry-After: 30` and `Cache-Control: no-store`, or, with `allow`, runs the route. A verifier that throws counts as unavailable with reason `error`.

Details: [verdicts of the reCAPTCHA verifiers](../README.md#verdicts) and [Bot checks](../../http/23-bot-check.md#how-it-works).

## Variations

- **Keep the bots out while the check is open.** On an `allow` route, a [rate limit](../../http/recipes/06-rate-limit-routes.md) is what still stops a flood during an outage.
- **Your own answers.** Register a response with `@HandleException(BotCheckFailed)` to change the 400 and 503 bodies ([Bot checks](../../http/23-bot-check.md#services-and-extension-points)).

## Pitfalls

- `allow` on a login or a password reset opens it to bots for as long as Google is unreachable, or as long as the secret is wrong. Keep `refuse` there.
- A wrong secret with `allow` looks like a working check: every request passes. Alert on the error-level `misconfigured` line.
- `maxAgeSeconds` and `timeoutMs` are separate: a slow `siteverify` does not make a token stale, an old token does.

## See also

- [Protect a form with reCAPTCHA v3](01-protect-a-form-with-recaptcha-v3.md)
- [Show a v2 challenge when the v3 score is low](02-fall-back-to-a-v2-challenge.md)
- [`@spinajs/http-bot` options](../README.md#options)
- [Bot checks in `@spinajs/http`](../../http/23-bot-check.md)

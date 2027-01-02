# Show a v2 challenge when the v3 score is low

reCAPTCHA v3 sometimes scores a real person low: a VPN, a new browser, a privacy extension. Instead of refusing them, tell the page to show the v2 "I'm not a robot" challenge and accept its token on the retry. The server names the fallback in the 400 answer; the client sends the challenge token with `x-bot-verifier`.

## When to use

- A false refusal costs you a customer: a sign-up, a checkout, a login.
- You want v3's invisible check for most people and a puzzle only for the doubtful ones.

## What you need

- Packages: `@spinajs/http`, `@spinajs/http-bot`
- A reCAPTCHA v3 key and a v2 key (checkbox or invisible v2), each with your domains added.
- A route guarded with `@BotCheck` and a check that uses reCAPTCHA v3 ([Protect a form with reCAPTCHA v3](01-protect-a-form-with-recaptcha-v3.md)).

## Steps

1. Add a `RecaptchaV2Verifier` entry and name it as the check's `fallback`:

```js title="config/http.js"
export default {
  http: {
    bot: {
      enabled: true,
      verifiers: [
        { service: 'RecaptchaV3Verifier', name: 'recaptcha-v3', secret: process.env.RECAPTCHA_V3_SECRET, expectedHostnames: ['app.example.com'] },
        { service: 'RecaptchaV2Verifier', name: 'recaptcha-v2', secret: process.env.RECAPTCHA_V2_SECRET, expectedHostnames: ['app.example.com'] },
      ],
      checks: {
        signup: { enabled: true, verifier: 'recaptcha-v3', fallback: 'recaptcha-v2' },
      },
    },
  },
};
```

2. Guard the route as usual. Nothing in the controller knows about the fallback.

```ts sample
import { BaseController, BasePath, Body, BotCheck, Ok, Post, Public } from '@spinajs/http';

@BasePath('accounts')
export class SignupController extends BaseController {
  @Post('/')
  @Public('anyone may sign up; the bot check is the guard')
  @BotCheck('signup')
  public signup(@Body() form: object) {
    return new Ok({ created: true, form });
  }
}
```

3. On the page, send the v3 token first. When the answer names `next`, show the v2 widget and send its token with `x-bot-verifier`:

```js
async function signup(body) {
  const post = (headers) =>
    fetch('/accounts', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  const token = await grecaptcha.execute(V3_SITE_KEY, { action: 'signup' });
  const res = await post({ 'x-bot-token': token });
  const answer = res.status === 400 ? await res.clone().json() : null;
  if (answer?.error !== 'bot_check_failed' || answer.next !== 'recaptcha-v2') return res;

  const challenge = await showV2Challenge(); // renders the v2 widget, resolves with its response token
  return post({ 'x-bot-token': challenge, 'x-bot-verifier': 'recaptcha-v2' });
}
```

   The v2 widget uses the v2 site key, not the v3 one.

```mermaid
sequenceDiagram
  participant Page
  participant App as SpinaJS route
  participant Google as reCAPTCHA siteverify
  Page->>App: POST /accounts, x-bot-token (v3)
  App->>Google: v3 token
  Google-->>App: score 0.2
  App-->>Page: 400 bot_check_failed, next recaptcha-v2
  Page->>Page: user solves the v2 challenge
  Page->>App: POST /accounts, x-bot-token (v2), x-bot-verifier recaptcha-v2
  App->>Google: v2 token
  Google-->>App: success
  App-->>Page: 200
```

## How it works

- `BotCheckService` picks the verifier from `x-bot-verifier` (`http.bot.verifierHeader`). No header, or the check's own `verifier`: the v3 entry. The check's `fallback`: the v2 entry. Any other name fails the check without a call to Google.
- When the check's own verifier fails the token, the answer carries `next`: 400 `{ "error": "bot_check_failed", "reason": "failed", "next": "recaptcha-v2" }`. When the fallback fails it, or the token is missing, there is no `next`.
- `RecaptchaV2Verifier` runs the same `siteverify` call and the same `expectedHostnames` and `maxAgeSeconds` checks as v3. It ignores `score` and `action`: a v2 token passes on Google's `success: true`.
- At startup, a `fallback` that names no `http.bot.verifiers` entry throws `InvalidOption` naming `http.bot.checks.signup.fallback`.

Details: [Bot checks](../../http/23-bot-check.md#how-it-works).

## Variations

- **The login route of `@spinajs/authn-http`.** Its `login` check ships with `verifier: 'recaptcha-v3'`, and its action is its name, `login`. Name your entries `recaptcha-v3` and `recaptcha-v2` and only switch it on:

```js
checks: {
  login: { enabled: true, fallback: 'recaptcha-v2' },
},
```

   A refused login answers the bot check's 400, not the uniform 401, so the page knows to show the challenge ([bot checks on the anonymous routes](../../authn-http/23-bot-checks.md)).

- **Other header names.** `http.bot.header` and `http.bot.verifierHeader` rename `x-bot-token` and `x-bot-verifier` for every check.

## Pitfalls

- The fallback is accepted on the first request too: a client may skip v3 and send a v2 token straight away. That is by design, so the v2 check must be strong enough on its own.
- Reset the v2 widget after a refused retry. Its token is single-use, and a second post with it fails with Google's `timeout-or-duplicate`.
- A cross-origin page must be allowed to send both headers: add `x-bot-token` and `x-bot-verifier` to `http.cors.allowedHeaders` when that list is set ([CORS](../../http/16-cors.md)).
- Each entry needs its own key's secret. An unset environment variable leaves `secret` out, and the app does not start (`InvalidConfiguration`: `http.bot.verifiers.1.secret must have required property 'secret'`).

## See also

- [Protect a form with reCAPTCHA v3](01-protect-a-form-with-recaptcha-v3.md)
- [Choose what happens when reCAPTCHA is unreachable](03-handle-recaptcha-outages.md)
- [`@spinajs/http-bot`](../README.md)
- [Bot checks in `@spinajs/http`](../../http/23-bot-check.md)

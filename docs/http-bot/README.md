# `@spinajs/http-bot`

Bot verification adapters for the [`@BotCheck`](../http/23-bot-check.md) route guard of `@spinajs/http`. It ships Google reCAPTCHA:

- `RecaptchaV3Verifier`: reCAPTCHA v3, the invisible score check. A token passes at `score >= minScore` for the check's action.
- `RecaptchaV2Verifier`: reCAPTCHA v2, the challenge captcha ("I'm not a robot" or invisible v2). It has no score or action.

Both call the legacy `siteverify` endpoint, which keeps working for keys migrated to Google Cloud projects. The free tier is 10,000 assessments a month; above that, billing must be enabled. For another provider, extend `BotVerifier` ([custom implementation](../http/23-bot-check.md#services-and-extension-points)).

It does **not** render the captcha: the page loads Google's script and sends the token. It does **not** turn a check on: see `http.bot` in [bot checks](../http/23-bot-check.md).

## Install

```sh
npm install @spinajs/http-bot
```

Import the package once (eg. `import '@spinajs/http-bot';` in the app entry) so its verifiers register in DI. It uses the global `fetch` (Node 18 or later) and adds no dependency.

## Setup

1. In the reCAPTCHA admin console, create a v3 key, and a v2 key if you want a challenge fallback. Add your domains.
2. Put the secret keys in configuration (from the environment or a secret store, never in the client).
3. Name the verifiers and turn the checks on:

```ts
export default {
  http: {
    bot: {
      enabled: true,
      verifiers: [
        { service: 'RecaptchaV3Verifier', name: 'recaptcha-v3', secret: process.env.RECAPTCHA_V3_SECRET, minScore: 0.5, expectedHostnames: ['app.example.com'] },
        { service: 'RecaptchaV2Verifier', name: 'recaptcha-v2', secret: process.env.RECAPTCHA_V2_SECRET, expectedHostnames: ['app.example.com'] },
      ],
      checks: {
        // @spinajs/authn-http ships this check with enabled: false, verifier: 'recaptcha-v3', action: 'login'.
        login: { enabled: true, fallback: 'recaptcha-v2' },
      },
    },
  },
};
```

   A verifier is built at startup only when `http.bot.enabled` and at least one check are on. Until then a wrong option goes unnoticed, and every request passes. Set `expectedHostnames` in production, and give `minScore`, `maxAgeSeconds` and `timeoutMs` as numbers: parse a value that comes from the environment.

4. On the page, get a token with the check's action and send it in `x-bot-token`:

```js
const token = await grecaptcha.execute(V3_SITE_KEY, { action: 'login' });
await fetch('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bot-token': token }, body });
```

When the answer is 400 `{ error: 'bot_check_failed', next: 'recaptcha-v2' }`, render the v2 widget and send its token with `x-bot-verifier: recaptcha-v2`.

## Options

| Option | Verifier | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `service` | both | required | non-empty string | `RecaptchaV3Verifier`, `RecaptchaV2Verifier` or your subclass. |
| `name` | both | required | non-empty string | The name the checks use in `verifier` and `fallback`. |
| `secret` | both | required | non-empty string | The secret key. It is sent only in the `siteverify` form and never logged. |
| `minScore` | v3 | `0.5` | number, 0 to 1 | Lowest passing score, 0.0 (bot) to 1.0 (human). |
| `expectedHostnames` | both | `[]` | array of non-empty strings | Hostnames the token may come from; empty accepts any. |
| `maxAgeSeconds` | both | `120` | number, 1 to 3600 | Oldest accepted token, by its `challenge_ts`. reCAPTCHA tokens are valid for two minutes. |
| `timeoutMs` | both | `3000` | integer, 1 to 2147483647 | Timeout of the `siteverify` call. |
| `endpoint` | both | `https://www.google.com/recaptcha/api/siteverify` | URL starting with `https://` | Eg. `https://www.recaptcha.net/recaptcha/api/siteverify`. |

Each verifier class carries these rules as an [options schema](../configuration/06-schema-validation.md#options-schemas), checked just before the instance is created:

- A missing or bad option throws `InvalidConfiguration` and the app does not start, eg. `Invalid configuration: http.bot.verifiers.0.secret must have required property 'secret' ( entry recaptcha-v3, class RecaptchaV3Verifier )`. The message never holds a value.
- An option left out, `undefined` or `null` gets its default.
- A number may be a string, as an environment variable gives it.
- An option no schema declares, eg. a misspelt one or `minScore` on a v2 entry, is logged as a warning.
- Verifiers are created only once `http.bot.enabled` and at least one check are on. **While the checks are off, a bad entry goes unnoticed**: it fails the first start with a check on. Start the app once with the check on before you rely on the configuration.

`IRecaptchaOptions` types the common options, `IRecaptchaV3Options` adds `minScore`, and `RECAPTCHA_SITEVERIFY_URL` is the default `endpoint`.

## Verdicts

The verifier POSTs `secret`, `response` (the token) and `remoteip` (the client address, when known) as a form. The call follows no redirect, has a timeout, and reads at most 64 KiB of a 2xx JSON answer.

| `siteverify` outcome | Verdict | Reason (logged, not sent) |
| --- | --- | --- |
| `success: true`, every check below passes | `passed` | |
| `hostname` not in `expectedHostnames` (when set) | `failed` | `hostname_mismatch` |
| `challenge_ts` older than `maxAgeSeconds`, or not a date | `failed` | `stale_token` |
| v3: `action` differs from the check's action | `failed` | `action_mismatch` |
| v3: no `score` | `failed` | `no_score` |
| v3: `score < minScore` | `failed` | `low_score` |
| `success: false` with `timeout-or-duplicate`, `invalid-input-response` or other codes | `failed` | the first error code, or `rejected` |
| `invalid-input-secret` or `missing-input-secret` | `unavailable` | `misconfigured`, logged at error level |
| Non-2xx answer, redirect, timeout, network error, non-JSON or over 64 KiB, no `success` | `unavailable` | `status`, `redirect`, `timeout`, `network`, `not_json`, `too_large`, `invalid_answer` |

v2 ignores `score` and `action`.

A bot is a request with a `failed` token or without one: the route answers 400. `unavailable` means that the verifier cannot tell. The check's `onUnavailable` then decides: `refuse`, the default, answers 503, and `allow` runs the route with a warning in the log. A wrong secret is `unavailable` as well, so with `allow` it lets every request through: alert on the error line ([outages](recipes/03-handle-recaptcha-outages.md)).

## Services and extension points

| Service | DI token and lifetime | How to replace or extend |
| --- | --- | --- |
| `RecaptchaV3Verifier` | `@Injectable(BotVerifier)`, new instance per `http.bot.verifiers` entry | Subclass, register with `@Injectable(BotVerifier)` and `@NewInstance()`, name your class in `service`. Override `judge(answer, input)` to change the score and action rules. |
| `RecaptchaV2Verifier` | `@Injectable(BotVerifier)`, new instance per entry | As above. |

A subclass inherits the options, their defaults and their bounds, with or without a schema of its own. When it takes an option of its own, declare that one with `@OptionsSchema`; it may also give an inherited option another default:

```ts sample
import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, NewInstance } from '@spinajs/di';
import { BotVerifier } from '@spinajs/http';
import type { BotCheckInput, BotVerdict } from '@spinajs/http';
import { RecaptchaV3Verifier } from '@spinajs/http-bot';
import type { IRecaptchaV3Options } from '@spinajs/http-bot';

interface OfficeRecaptchaOptions extends IRecaptchaV3Options {
  readonly officeIp: string;
}

// { service: 'OfficeRecaptchaVerifier', name: 'recaptcha-v3', secret: process.env.RECAPTCHA_V3_SECRET, officeIp: '203.0.113.7' }
@Injectable(BotVerifier)
@NewInstance()
@OptionsSchema({
  type: 'object',
  required: ['officeIp'],
  properties: {
    officeIp: { type: 'string', format: 'ipv4' },
    minScore: { type: 'number', default: 0.7 },
  },
})
export class OfficeRecaptchaVerifier extends RecaptchaV3Verifier {
  protected readonly OfficeIp: string;

  // Required<>: the defaults are filled in before the constructor runs.
  constructor(options: Required<OfficeRecaptchaOptions>) {
    super(options);
    this.OfficeIp = options.officeIp;
  }

  public async verify(input: BotCheckInput): Promise<BotVerdict> {
    return input.ip === this.OfficeIp ? { result: 'passed' } : super.verify(input);
  }
}
```

The constructors fill in no defaults. Code that creates a verifier itself, eg. a test, passes the options through `checkOptions()` first: `new RecaptchaV3Verifier(checkOptions(RecaptchaV3Verifier, options))`.

## Recipes

Task-by-task guides with working code: [http-bot recipes](recipes/README.md).

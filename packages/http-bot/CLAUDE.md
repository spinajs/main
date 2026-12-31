# @spinajs/http-bot

For editing this package. Behaviour and API: [docs/http-bot/README.md](../../docs/http-bot/README.md). The check
itself (`BotCheckService`, headers, answers) is in `packages/http`. A mistake here opens a login to bots or locks
people out.

## Test

From `packages/http-bot`, one test (without `--no-config` the whole suite runs):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/recaptcha.test.ts --grep "<name>" --bail`.
`fetch` is stubbed: never call Google.

## Invariants

- **Three verdicts, not two.** `failed` only when the provider judged the token. An outage, an unusable answer and a
  refused secret are `unavailable`, so that `onUnavailable` decides. `verify` does not throw for them.
- **The secret goes into the request form and nowhere else.** `BotHttpError` carries only `failure` and `status`; no
  log line gets the form, the options or the raw error.
- **Every provider call goes through `postFormForJson`**: https only, no redirect, a timeout, a size cap.
- **A verifier class has `@Injectable(BotVerifier)` and `@NewInstance()`**: each `http.bot.verifiers` entry is its own
  instance. `service` names the class, so renaming one breaks configurations.

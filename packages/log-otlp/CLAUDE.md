# @spinajs/log-otlp

For editing this package. Behaviour and API: [docs/log-otlp/README.md](../../docs/log-otlp/README.md). Read
[03-delivery-retry-and-buffering](../../docs/log-otlp/03-delivery-retry-and-buffering.md) before changing `send()`.

## Test

From `packages/log-otlp`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. Tests stub the HTTP client or listen on localhost; never use a real
endpoint.

## Invariants

- **`send()` never rejects.** `write()` does not wait for a flush it starts, so a rejection is an unhandled one and
  ends the process; the batch is lost.
- **`write()` skips entries of the logger `LogOtlpTarget`.** Each export logs a line; without the check that line is
  exported, which logs the next one, forever.
- **An entry goes to `OnDropped` once, and only when it is given up.** A requeued batch does not go there, or the
  fallback writes it twice. After `dispose()` the queue is stopped, so a failed batch goes to `OnDropped` instead of
  `requeueFront`.
- **Never log or keep the axios error.** Its `config` holds the endpoint and the `headers` with the API key. Use
  `loggableExportError` and `loggableEndpoint`; `test/endpoint-redacted.test.ts` checks both.
- **Cap a delay from `DelayGenerator` yourself**: it bypasses `MaxDelay`, and one long `Retry-After` blocks every later
  export and `dispose()`.
- **Options come flat or under `options`.** A new option is read from `this.Options` after the constructor merged both;
  `__checkInstance__` gets the raw definition and has to look in both places.

## Where a change reaches further

- **`packages/log-source-graphana-loki/src/index.ts` is a sibling with the same queue, retry and drop rules.** Check
  whether a fix here is needed there. It does not skip its own logger and does not use `OnDropped` after `dispose()`.
- `BatchQueue` and `LogLevelToSeverityNumber` live in `packages/log-common`, the retry classification in
  `packages/util`; file and Loki targets use them too.

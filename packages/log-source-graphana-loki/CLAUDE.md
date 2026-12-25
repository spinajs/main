# @spinajs/log-source-graphana-loki

For editing this package. Behaviour and API:
[docs/log-source-graphana-loki/README.md](../../docs/log-source-graphana-loki/README.md).

## Test

From `packages/log-source-graphana-loki`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. Tests use a stub or localhost; never a real Loki.

## Invariants

- **`send()` never rejects.** `write()` does not wait for a flush it starts, so a rejection ends the process.
- **After `dispose()` a failed batch goes to `OnDropped`**, not to `requeueFront`: the queue is stopped.
- **`write()` skips entries of the logger `LogLokiTarget`.** Each push logs a line; without the check that line is
  pushed, which logs the next one, forever.
- **`write()` copies the entry before it adds `n_timestamp`.** The logger hands the same object to every target.
- **Never log or keep the axios error**: it holds the host and the `Authorization` header. `loggableHttpError` of
  `packages/util` builds the record that is logged and kept in `Error`; `test/redaction.test.ts` checks it.
- **`logger` and `level` of the entry win over a label of the same name**, so they are spread after `labels`.
- **No new label from entry data.** Each distinct label set is a Loki stream, which costs memory and money there.
- **The spelling `Graphana` stays** in the package, class and `GraphanaLogTarget`; configurations name it.

## Where a change reaches further

- **`packages/log-otlp/src/index.ts` is a sibling with the same queue and drop rules.** Check whether a fix here
  is needed there. The retry policy of both is `httpPushRetry` in `packages/util`.

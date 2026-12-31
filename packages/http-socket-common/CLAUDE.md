# @spinajs/http-socket-common

For editing this package. Behaviour and API:
[docs/http-socket-common/README.md](../../docs/http-socket-common/README.md). Deployed servers and browsers of
different releases speak this protocol to each other: a change must work with a peer that does not have it, or raise
`PROTOCOL_VERSION`, which refuses every old client.

## Test

From `packages/http-socket-common`, one test (without `--no-config` the whole suite runs):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/common.test.ts --grep "<name>" --bail`.

## Invariants

- **No dependency and no Node global**: it is part of browser bundles.
- **A new frame field is optional.** The guards ignore fields they do not know; a required one refuses old peers.
- **A new `ErrorCode` is a breaking change.** An older client fails `isSocketError` on it and reports `internal`. Use
  `details` instead.
- **Guards check the shape, never throw, and leave meaning to the server** (`after` without a key, a `deadline` of 0,
  a huge `credits`). `ID_PATTERN` and `NAME_PATTERN` keep unsafe text out of log lines and metric labels: do not
  widen.
- **`toWire()` never sends `cause`.**

## Where a change reaches further

- `http-socket` and `http-socket-client` re-export everything: a new name must be free in both.
- `STREAM_FRAMES` in `packages/asyncapi` repeats three `WIRE_EVENTS`. The compiler finds contracts by the name
  `defineContract` and this package's name; `packages/client` prints that import into generated code.
- A new key of `ContractShape` is read by name in `manifest` (`SocketContractEntry`, `src/diff.ts`), `compiler`
  (`extractors/socket.ts`), `client` (`generate/socket.ts`) and `asyncapi`. A reader without it drops it silently.

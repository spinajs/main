# Replay against the rule version a computation ran on

A quote was priced with the price list of its day; the list has been republished ten times since. Record the hash of the list each quote used, serve old lists by hash through an `ArtifactSource`, and the replayer prices the quote again with exactly that version. A missing or tampered list becomes a named verdict, not a wrong price.

## When to use

- A computation runs on a versioned artifact: a price list, a rule set, a compiled policy, a tax table, a model configuration.
- You must prove which version produced an answer, and that the stored version was not changed afterwards.
- You want to show that the inputs the replay used are the ones the computation saw.

## What you need

- Packages: `@spinajs/replay`, `@spinajs/di`, `@spinajs/orm` (for the stores below; any store works)
- Artifacts stored by content hash and never overwritten.
- One `StateSource` in the process, even when this replayer reads no state: the service requires exactly one. `@spinajs/replay-orm` registers it ([Make a decision replayable from the ORM history](01-make-a-decision-replayable.md)).

## Steps

1. Store each published version under the hash of its content.
2. Record the hash in the recording's `versions` (artifact kind to hash), and a hash of the inputs in `inputsHash`.
3. Add an `ArtifactSource` for the kind: `load(hash)` returns what is stored under the hash, or `undefined`.
4. In the replayer, load the version the recording names and check it:
   - nothing stored: `missing` input `artifact:<kind>`, verdict `unreplayable`;
   - content that does not hash to its key: divergence `part: 'artifact-hash'`, verdict `divergent`;
   - otherwise recompute the inputs hash and the answer.

```ts sample
import { createHash, randomUUID } from 'node:crypto';

import { DI, Injectable } from '@spinajs/di';
import { Model, ModelBase, Primary } from '@spinajs/orm';
import { ArtifactSource, RecordingSource, RecordingUnreadable, Replayer } from '@spinajs/replay';
import type { Recording, ReplayDivergence, ReplayOutcome, StateView } from '@spinajs/replay';

/** SKU to unit price in cents. */
type Prices = Record<string, number>;

interface QuoteItem {
  sku: string;
  quantity: number;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export const totalOf = (prices: Prices, items: readonly QuoteItem[]): number => items.reduce((sum, i) => sum + (prices[i.sku] ?? 0) * i.quantity, 0);

@Model('price_list')
export class PriceList extends ModelBase<PriceList> {
  @Primary()
  public Hash: string;

  public Body: string;
}

@Model('quote')
export class Quote extends ModelBase<Quote> {
  @Primary()
  public Id: string;

  public PriceListHash: string;
  public Items: string;
  public InputsHash: string;
  public Total: number;
  public QuotedAt: string;
  public DurationMs: number;
}

export async function publishPriceList(prices: Prices): Promise<string> {
  const body = JSON.stringify(prices);
  const hash = sha256(body);
  if ((await PriceList.where('Hash', hash).first()) === undefined) await PriceList.insert({ Hash: hash, Body: body });
  return hash;
}

export async function priceQuote(priceListHash: string, items: QuoteItem[]): Promise<number> {
  const started = Date.now();
  const list = await PriceList.where('Hash', priceListHash).first();
  if (list === undefined) throw new Error(`no price list ${priceListHash}`);
  const total = totalOf(JSON.parse(list.Body) as Prices, items);
  const quotedAt = Date.now();
  const itemsText = JSON.stringify(items);
  await Quote.insert({ Id: randomUUID(), PriceListHash: priceListHash, Items: itemsText, InputsHash: sha256(itemsText), Total: total, QuotedAt: new Date(quotedAt).toISOString(), DurationMs: quotedAt - started });
  return total;
}

@Injectable(ArtifactSource)
export class PriceLists extends ArtifactSource {
  readonly kind = 'price-list';

  async load(hash: string): Promise<unknown> {
    return (await PriceList.where('Hash', hash).first())?.Body;
  }
}

interface QuotePayload {
  itemsText: string;
}

@Injectable(RecordingSource)
export class QuoteRecordings extends RecordingSource {
  readonly domain = 'quote';

  async load(id: string): Promise<Recording | undefined> {
    const row = await Quote.where('Id', id).first();
    if (row === undefined) return undefined;
    const at = new Date(row.QuotedAt);
    if (Number.isNaN(at.getTime())) throw new RecordingUnreadable(`quote ${id} has no valid QuotedAt`);
    const payload: QuotePayload = { itemsText: row.Items };
    return { id, domain: 'quote', at, now: at, durationMs: row.DurationMs, outcome: Number(row.Total), versions: { 'price-list': row.PriceListHash }, inputsHash: row.InputsHash, payload };
  }
}

@Injectable(Replayer)
export class QuoteReplayer extends Replayer {
  readonly domain = 'quote';

  async replay(recording: Recording, _view: StateView, signal: AbortSignal): Promise<ReplayOutcome> {
    const hash = recording.versions['price-list'];
    const sources = await DI.resolve(Array.ofType(ArtifactSource));
    const source = sources.find((s) => s.kind === 'price-list');
    const body = hash === undefined || source === undefined ? undefined : await source.load(hash);
    signal.throwIfAborted();

    if (typeof body !== 'string') {
      return { outcome: 'unknown', missing: [{ input: 'artifact:price-list', key: hash, reason: 'no price list is stored under this hash' }], divergences: [] };
    }
    if (sha256(body) !== hash) {
      return { outcome: 'unknown', missing: [], divergences: [{ part: 'artifact-hash', key: 'price-list', recorded: hash, replayed: sha256(body) }] };
    }

    const { itemsText } = recording.payload as QuotePayload;
    const inputsHash = sha256(itemsText);
    const divergences: ReplayDivergence[] = inputsHash === recording.inputsHash ? [] : [{ part: 'inputs-hash', recorded: recording.inputsHash ?? 'none', replayed: inputsHash }];
    const outcome = totalOf(JSON.parse(body) as Prices, JSON.parse(itemsText) as QuoteItem[]);
    return { outcome, missing: [], divergences, evidence: divergences.length === 0 ? 'inputs-hash' : 'outcome' };
  }
}
```

What the report says:

| Situation | `replay` | Detail |
| --- | --- | --- |
| The stored list and items price the quote the same | `faithful` | `evidence: 'inputs-hash'` |
| The price list under the hash was deleted | `unreplayable` | `missing: [{ input: 'artifact:price-list', key: <hash>, ... }]` |
| Someone edited the stored price list | `divergent` | `divergences: [{ part: 'artifact-hash', key: 'price-list', ... }]` |
| The list is intact, the total differs (a pricing bug fixed since) | `divergent` | `{ part: 'outcome', recorded: '1200', replayed: '1150' }` |
| The stored items no longer hash to the recorded inputs hash | `divergent` | `{ part: 'inputs-hash', ... }` |

## How it works

- `ReplayService` does not read `versions` or resolve `ArtifactSource`s. The replayer does, here through `DI.resolve(Array.ofType(ArtifactSource))`, the list of every class registered with `@Injectable(ArtifactSource)`.
- `verdictOf` checks artifacts first: a `missing` input starting with `artifact:` makes the replay `unreplayable`, and a divergence with `part: 'artifact-hash'` makes it `divergent` with only those divergences, whatever the outcome.
- Then an `'unknown'` outcome is `unreplayable`, a different outcome is `divergent` (`part: 'outcome'`), and any other divergence the replayer reports is `divergent` too.
- A `faithful` report takes `evidence` from the replayer: `'inputs-hash'` says the replayer recomputed the inputs hash and found it equal.

See the full rule table in [Replay service](../03-replay-service.md#verdict-rules-verdictofrecorded-outcome).

## Variations

- **Several artifacts.** `versions` holds one hash per kind: `{ 'price-list': h1, 'tax-table': h2 }`. Register one `ArtifactSource` per kind and name each missing one as `artifact:<kind>`.
- **Artifacts and state together.** A replayer can read both: the rule version from an `ArtifactSource`, the customer's tier at the instant from `view.keys(...)` ([Make a decision replayable from the ORM history](01-make-a-decision-replayable.md)).
- **Bounded evaluators.** A replayer that interprets a rule set can read its depth and call limits from `replayLimits(domain).maxDepth` and `.maxCalls` (`replay.domains.<domain>.maxDepth`, `maxCalls`). The service does not apply them.

## Pitfalls

- **Overwriting a version in place.** An artifact store keyed by a name or "current" cannot replay anything older. Key it by content hash and never update a row.
- **Hashing a different text than you store.** The hash must be computed over the exact bytes `load` returns, or every replay reports `artifact-hash`.
- **A numeric column read back as text.** Some drivers return decimals as strings; `'1200'` never equals `1200`. Convert in `load`, as `Number(row.Total)` does above.
- **No `StateSource` in the process.** The service refuses every replay with `InvalidOperation` until exactly one is registered, even for a domain that never reads state.

## See also

- [Replay service](../03-replay-service.md): `Recording.versions`, `inputsHash`, `ReplayOutcome.evidence`
- [A replayable domain](../04-replayable-domain.md): the services table, `ArtifactSource` included
- [Replay a batch of recordings and sort them by verdict](02-replay-a-batch-by-verdict.md)

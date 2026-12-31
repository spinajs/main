import { randomUUID } from 'node:crypto';
import { ConditionalCheckFailedException, DeleteItemCommand, DynamoDBClient, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import type { AttributeValue, DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable } from '@spinajs/di';
import { DynamoDbTables } from '@spinajs/dynamodb';
import { EmailVerificationStore } from '@spinajs/email-verification';
import type { CachedVerdict, DynamoDbStoreOptions, ListEntry, ListKind } from '@spinajs/email-verification';
import { InvalidOperation } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { BackoffType, PredicateBuilder, ResiliencePipelineBuilder } from '@spinajs/util';
import type { ResiliencePipeline } from '@spinajs/util';

class DamagedListError extends InvalidOperation {}

type Item = Record<string, AttributeValue>;

interface Condition {
  ConditionExpression: string;
  ExpressionAttributeNames: Record<string, string>;
  ExpressionAttributeValues?: Item;
}

interface Generation {
  gen: string;
  chunks: number;
}

// DynamoDB caps an item at 400 KB; the rest is headroom for the key and attribute names.
const CHUNK_BYTES = 300_000;
const INDEX_PK = 'S#index';
const VERSION_PK = 'L#version';
const MAX_ATTEMPTS = 5;
const BACKOFF_MS = 20;

const notExists: Condition = { ConditionExpression: 'attribute_not_exists(#pk)', ExpressionAttributeNames: { '#pk': 'pk' } };

/**
 * DynamoDB store (AWS SDK v3), one table with the string hash key `pk`. It uses no Scan.
 * Each list source is a manifest (`S#<kind>#<source>`: live `Gen` and `Chunks` count, the
 * replaced `PrevGen` and `PrevChunks`) over chunk items of newline-joined domains, plus an
 * index item of the sources. A write puts a new generation of chunks, compare-and-sets the
 * manifest, then deletes the replaced generation and the one before it, so the next write
 * reclaims what a writer that died after its swap left behind. An emptied source keeps a
 * manifest of zero chunks and its index member: removing either could race a writer
 * re-creating the source. A reader that finds a chunk missing has raced a write, and reads
 * the manifest again.
 */
@Injectable(EmailVerificationStore)
export class DynamoDbEmailVerificationStore extends EmailVerificationStore {
  @Config('emailVerification.dynamodb')
  protected Options: DynamoDbStoreOptions;

  @Logger('email-verification')
  protected Log: Log;

  @Autoinject()
  protected Tables: DynamoDbTables;

  protected Client: DynamoDBClient;

  private readonly Writes = this.retryRace<boolean>(false);

  private readonly Reads = this.retryRace<string[] | null>(null);

  public async resolve(): Promise<void> {
    this.Client = this.createClient(this.Options.config);
    if (this.Options.createTable) await this.Tables.ensure(this.Client, { name: this.Options.table, key: 'pk', ttl: 'ExpiresAt' });
    await super.resolve();
  }

  public async dispose(): Promise<void> {
    this.Client?.destroy();
  }

  public async getVerdict(verifier: string, domain: string): Promise<CachedVerdict | null> {
    const item = await this.get(`V#${verifier}#${domain}`, false);
    if (!item || Number(item.ExpiresAt.N) * 1000 <= Date.now()) return null;
    return JSON.parse(item.Verdict.S!) as CachedVerdict;
  }

  public async setVerdict(verifier: string, domain: string, verdict: CachedVerdict, ttlSeconds: number): Promise<void> {
    if (ttlSeconds <= 0) return;
    await this.put({ pk: { S: `V#${verifier}#${domain}` }, Verdict: { S: JSON.stringify(verdict) }, ExpiresAt: { N: String(Math.floor((Date.now() + ttlSeconds * 1000) / 1000)) } });
  }

  public async getMeta(key: string): Promise<string | null> {
    return (await this.get(`M#${key}`))?.Value?.S ?? null;
  }

  public async setMeta(key: string, value: string): Promise<void> {
    await this.put({ pk: { S: `M#${key}` }, Value: { S: value } });
  }

  public async listVersion(): Promise<string> {
    return (await this.get(VERSION_PK))?.Value?.S ?? '0';
  }

  public async loadLists(): Promise<ListEntry[]> {
    const entries: ListEntry[] = [];
    for (const m of await this.indexMembers()) {
      const at = m.indexOf('#');
      const kind = m.slice(0, at) as ListKind;
      const source = m.slice(at + 1);
      let domains: string[] | null;
      try {
        domains = await this.readSource(kind, source);
      } catch (err) {
        if (!(err instanceof DamagedListError)) throw err;
        this.Log.warn(`${err.message}; skipped`);
        continue;
      }
      if (domains === null) {
        this.Log.warn(`Email domain list ${kind}#${source} stayed unreadable through ${MAX_ATTEMPTS} reads; skipped`);
        continue;
      }
      for (const domain of domains) entries.push({ domain, kind, source });
    }
    return entries;
  }

  public async upsertEntries(entries: readonly ListEntry[]): Promise<void> {
    const groups = new Map<string, { kind: ListKind; source: string; domains: string[] }>();
    for (const e of entries) {
      const key = `${e.kind}#${e.source}`;
      const group = groups.get(key) ?? { kind: e.kind, source: e.source, domains: [] };
      group.domains.push(e.domain);
      groups.set(key, group);
    }
    for (const g of groups.values()) await this.mutateSource(g.kind, g.source, (current) => new Set([...current, ...g.domains]));
  }

  public async removeEntries(kind: ListKind, domains: readonly string[], source: string): Promise<void> {
    await this.mutateSource(kind, source, (current) => {
      domains.forEach((d) => current.delete(d));
      return current;
    });
  }

  public async replaceSource(source: string, kind: ListKind, domains: readonly string[]): Promise<void> {
    await this.mutateSource(kind, source, () => new Set(domains), false);
  }

  protected createClient(cfg: DynamoDBClientConfig): DynamoDBClient {
    return new DynamoDBClient(cfg);
  }

  protected async mutateSource(kind: ListKind, source: string, change: (current: Set<string>) => Set<string>, readCurrent = true): Promise<void> {
    const done = await this.Writes.execute(async () => {
      const manifest = await this.get(this.sourcePk(kind, source));
      let current: string[] = [];
      if (manifest && readCurrent) {
        const read = await this.readChunks(kind, source, manifest);
        if (read === null) return false;
        current = read;
      }
      const chunks = this.chunksOf([...change(new Set(current))]);
      const gen = randomUUID();
      await this.putChunks(kind, source, gen, chunks);
      if (!(await this.swapManifest(kind, source, manifest, gen, chunks.length))) {
        await this.dropGenerations(kind, source, [{ gen, chunks: chunks.length }]);
        return false;
      }
      await this.settleSwap(kind, source, manifest, chunks.length > 0);
      return true;
    });
    if (!done) throw new InvalidOperation(`email domain list ${kind}#${source} kept changing during ${MAX_ATTEMPTS} writes`);
  }

  // A crash during these puts leaks the generation: no manifest names it yet.
  protected async putChunks(kind: ListKind, source: string, gen: string, chunks: string[][]): Promise<void> {
    for (const [i, part] of chunks.entries()) {
      try {
        await this.put({ pk: { S: this.chunkPk(kind, source, gen, i) }, Domains: { S: part.join('\n') } });
      } catch (err) {
        await this.dropGenerations(kind, source, [{ gen, chunks: i + 1 }]);
        throw err;
      }
    }
  }

  /**
   * true when the manifest now names `gen` (or named it before a later writer replaced it).
   * A failure with an unknown outcome is rethrown and keeps the chunks, as the put may still land.
   */
  protected async swapManifest(kind: ListKind, source: string, old: Item | undefined, gen: string, chunks: number): Promise<boolean> {
    if (!old && chunks === 0) return true;
    const item: Item = { pk: { S: this.sourcePk(kind, source) }, Gen: { S: gen }, Chunks: { N: String(chunks) }, ...(old ? { PrevGen: old.Gen, PrevChunks: old.Chunks } : {}) };
    try {
      await this.put(item, old ? this.equals('Gen', old.Gen) : notExists);
      return true;
    } catch (err) {
      // The put can commit while the client sees an error, e.g. a retry failing on the put's own effect.
      let now: Item | undefined;
      try {
        now = await this.get(this.sourcePk(kind, source));
      } catch {
        throw err;
      }
      // Two or more writers can swap between our committed put and this read: our change is then replayed on top of theirs.
      if (now?.Gen.S === gen || now?.PrevGen?.S === gen) return true;
      if (err instanceof ConditionalCheckFailedException) return false;
      throw err;
    }
  }

  /** Runs every step even when one fails, then rethrows the first failure. */
  protected async settleSwap(kind: ListKind, source: string, replaced: Item | undefined, live: boolean): Promise<void> {
    const failures: unknown[] = [];
    // The index goes first: an instance that sees the new version must find the source in it.
    if (live) await this.addToIndex(`${kind}#${source}`).catch((err: unknown) => failures.push(err));
    await this.put({ pk: { S: VERSION_PK }, Value: { S: randomUUID() } }).catch((err: unknown) => failures.push(err));
    if (replaced) await this.dropGenerations(kind, source, this.generationsOf(replaced));
    if (failures.length > 0) throw failures[0];
  }

  /** null when the source stayed unreadable through every retry. */
  protected async readSource(kind: ListKind, source: string): Promise<string[] | null> {
    return this.Reads.execute(async () => {
      const manifest = await this.get(this.sourcePk(kind, source));
      return manifest ? this.readChunks(kind, source, manifest) : [];
    });
  }

  /** null when a chunk is gone because a writer replaced this generation during the read; throws when the manifest is unchanged, i.e. the data is damaged. */
  protected async readChunks(kind: ListKind, source: string, manifest: Item): Promise<string[] | null> {
    const domains: string[] = [];
    for (let i = 0; i < Number(manifest.Chunks.N); i++) {
      const chunk = await this.get(this.chunkPk(kind, source, manifest.Gen.S!, i));
      if (!chunk) {
        const now = await this.get(this.sourcePk(kind, source));
        if (now?.Gen.S !== manifest.Gen.S) return null;
        throw new DamagedListError(`email domain list ${this.sourcePk(kind, source)} is damaged (chunk ${i} of generation ${manifest.Gen.S} is missing); delete that item to reset the source`);
      }
      domains.push(...chunk.Domains.S!.split('\n'));
    }
    return domains;
  }

  /** Best effort: a generation left behind here is reclaimed by a later write to the source. */
  protected async dropGenerations(kind: ListKind, source: string, generations: Generation[]): Promise<void> {
    for (const { gen, chunks } of generations) {
      try {
        for (let i = 0; i < chunks; i++) {
          await this.Client.send(new DeleteItemCommand({ TableName: this.Options.table, Key: { pk: { S: this.chunkPk(kind, source, gen, i) } } }));
        }
      } catch (err) {
        this.Log.warn(err as Error, `Could not drop generation ${gen} of email domain list ${kind}#${source}`);
      }
    }
  }

  protected async indexMembers(): Promise<string[]> {
    const index = await this.get(INDEX_PK);
    return index ? (JSON.parse(index.Sources.S!) as string[]) : [];
  }

  protected async addToIndex(member: string): Promise<void> {
    const done = await this.Writes.execute(async () => {
      const index = await this.get(INDEX_PK);
      const members = new Set<string>(index ? (JSON.parse(index.Sources.S!) as string[]) : []);
      if (members.has(member)) return true;
      members.add(member);
      try {
        await this.put({ pk: { S: INDEX_PK }, Sources: { S: JSON.stringify([...members].sort()) }, Ver: { S: randomUUID() } }, index ? this.equals('Ver', index.Ver) : notExists);
        return true;
      } catch (err) {
        if (err instanceof ConditionalCheckFailedException) return false;
        throw err;
      }
    });
    if (!done) throw new InvalidOperation(`email domain list index kept changing during ${MAX_ATTEMPTS} writes`);
  }

  protected async get(pk: string, consistent = true): Promise<Item | undefined> {
    return (await this.Client.send(new GetItemCommand({ TableName: this.Options.table, Key: { pk: { S: pk } }, ConsistentRead: consistent }))).Item;
  }

  protected async put(item: Item, condition?: Condition): Promise<void> {
    await this.Client.send(new PutItemCommand({ TableName: this.Options.table, Item: item, ...condition }));
  }

  /** Repeats a step that answers `lost`, never one that throws: a write that failed may have landed. */
  private retryRace<T>(lost: T): ResiliencePipeline<T> {
    return new ResiliencePipelineBuilder<T>()
      .addRetry({ ShouldHandle: new PredicateBuilder<T>().handleResultValue(lost), MaxRetryAttempts: MAX_ATTEMPTS - 1, Delay: BACKOFF_MS, BackoffType: BackoffType.Linear })
      .build();
  }

  private sourcePk(kind: ListKind, source: string): string {
    return `S#${kind}#${source}`;
  }

  private chunkPk(kind: ListKind, source: string, gen: string, i: number): string {
    return `C#${kind}#${source}#${gen}#${i}`;
  }

  private equals(name: string, value: AttributeValue): Condition {
    return { ConditionExpression: '#a = :v', ExpressionAttributeNames: { '#a': name }, ExpressionAttributeValues: { ':v': value } };
  }

  /** The live generation of a manifest and the one it replaced. */
  private generationsOf(manifest: Item): Generation[] {
    const live = { gen: manifest.Gen.S!, chunks: Number(manifest.Chunks.N) };
    return manifest.PrevGen ? [live, { gen: manifest.PrevGen.S!, chunks: Number(manifest.PrevChunks.N) }] : [live];
  }

  private chunksOf(domains: readonly string[]): string[][] {
    const chunks: string[][] = [];
    let current: string[] = [];
    let size = 0;
    for (const d of domains) {
      const bytes = Buffer.byteLength(d) + 1;
      if (current.length > 0 && size + bytes > CHUNK_BYTES) {
        chunks.push(current);
        current = [];
        size = 0;
      }
      current.push(d);
      size += bytes;
    }
    if (current.length > 0) chunks.push(current);
    return chunks;
  }
}

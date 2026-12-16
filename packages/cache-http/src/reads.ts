import type { Cache } from '@spinajs/cache';
import { RESPONSE_CACHE_DEFAULT_TIMEOUT_MS } from './schema.js';

declare module '@spinajs/http' {
  interface IActionLocalStoregeContext {
    /** The reads of a response `@ResponseCache` is collecting; set by ResponseValidatorMiddleware before the action. */
    responseReads?: ResponseReads;
  }
}

/** What one select read, as the ORM collector of `@spinajs/cache-http/orm` describes it. */
export interface CollectedRead {
  readonly tags: readonly string[];
  readonly untracked: readonly string[];
  readonly opaque: boolean;
  readonly principalScoped: boolean;
  readonly uncommitted: boolean;
}

export type ReadRefusal = 'failed' | 'replayed' | 'uncommitted' | 'principal' | 'unseen' | 'opaque' | 'untracked' | 'empty' | 'moved';

export interface KeepOptions {
  readonly ttl: number | string;
  readonly swr?: number | string;
}

/** The tags one response depends on, with the version each had before the first rows that depend on it were read. */
export class ResponseReads {
  private readonly firstVersions = new Map<string, Promise<string | undefined>>();
  private readonly untracked = new Set<string>();
  private started = 0;
  private described = 0;
  private opaque = false;
  private principalScoped = false;
  private uncommitted = false;
  private failed = false;
  private fromStore = false;

  // the first reading of the named tags, started here so a hit pays no wait for it
  private readonly named: Promise<unknown>;

  constructor(
    public readonly cache: Cache,
    public readonly key: string,
    public readonly explicitTags: readonly string[],
    /** How long record() waits for the store (cache.http.timeout); past it nothing is kept for the response. */
    private readonly timeoutMs: number = RESPONSE_CACHE_DEFAULT_TIMEOUT_MS,
  ) {
    this.named = Promise.all(this.watch(explicitTags));
  }

  /** Waits for the versions of the named tags: like a reported select's (H3), they must be read before the action reads anything. */
  public ready(): Promise<void> {
    return this.bounded(this.named);
  }

  /** Whether the action read anything through the ORM. */
  public get seen(): boolean {
    return this.started > 0 || this.described > 0;
  }

  public selectStarted(): void {
    this.started += 1;
  }

  /**
   * Called before the select reads its rows, which must wait for the versions (H3); a store that does not answer within
   * the timeout must not hold the action, so the response is then given up instead.
   */
  public async record(read: CollectedRead): Promise<void> {
    this.described += 1;
    this.opaque ||= read.opaque;
    this.principalScoped ||= read.principalScoped;
    this.uncommitted ||= read.uncommitted;
    for (const table of read.untracked) this.untracked.add(table);
    await this.bounded(Promise.all(this.watch(read.tags)));
  }

  public fail(): void {
    this.described += 1;
    this.failed = true;
  }

  /** The body cache answered from its store: the action did not run, so nothing was collected. */
  public replayed(): void {
    this.fromStore = true;
  }

  /** The action read rows filtered by who is asking, through a select that was not recorded: nothing is kept. */
  public scopedByPrincipal(): void {
    this.principalScoped = true;
  }

  public refusal(): ReadRefusal | undefined {
    if (this.failed) return 'failed';
    if (this.fromStore) return 'replayed';
    if (this.uncommitted) return 'uncommitted';
    // before the named-tags rule: tags name tables, not the grants a filter by principal depends on
    if (this.principalScoped) return 'principal';
    const named = this.explicitTags.length > 0;
    if (!named && this.started > this.described) return 'unseen';
    if (!named && this.opaque) return 'opaque';
    if (!named && this.untracked.size > 0) return 'untracked';
    return this.firstVersions.size === 0 ? 'empty' : undefined;
  }

  public tags(): string[] {
    return [...this.firstVersions.keys()].sort();
  }

  /**
   * Stores `value` under every tag, unless a tag was bumped after its first reading (decision H4). A fresh entry that
   * another request stored meanwhile is left alone, or deleted when `differs` says the value contradicts it.
   */
  public async keep<T>(key: string, options: KeepOptions, value: T, differs?: (held: T) => boolean): Promise<ReadRefusal | undefined> {
    const refusal = this.refusal();
    if (refusal !== undefined) return refusal;
    const tags = this.tags();
    const found = await this.cache.lookup<T>(key, { ttl: options.ttl, swr: options.swr, tags, layer: 'http' });
    if (found.hit && !found.stale) {
      // an entry whose value this run contradicts depends on more than its key and tags: no longer vouched for
      if (differs?.(found.value) === true) await this.cache.delete(key, { layer: 'http' });
      return undefined;
    }
    const first = await this.firstOf(tags);
    const now = await this.cache.versions(tags, { layer: 'http' });
    if (first === undefined || now === undefined || first.some((version, i) => version !== now.at(i))) return 'moved';
    // a miss, or a stale hit (swr), whose fill stores under the versions this lookup read (plan A, K20)
    await found.fill?.(value);
    return undefined;
  }

  private async bounded(reading: Promise<unknown>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), this.timeoutMs);
    });
    try {
      if ((await Promise.race([reading.then(() => 'read' as const), late])) === 'late') this.fail();
    } finally {
      clearTimeout(timer);
    }
  }

  private async firstOf(tags: readonly string[]): Promise<string[] | undefined> {
    const versions = await Promise.all(tags.map((tag) => this.firstVersions.get(tag) ?? Promise.resolve(undefined)));
    return versions.every((version): version is string => version !== undefined) ? versions : undefined;
  }

  /** One store read for the tags not seen before; a select naming a tag whose reading is in flight waits for it. */
  private watch(tags: readonly string[]): Array<Promise<string | undefined>> {
    const fresh = [...new Set(tags)].filter((tag) => !this.firstVersions.has(tag));
    if (fresh.length > 0) {
      const reading = this.cache.versions(fresh, { layer: 'http' }).catch(() => undefined);
      fresh.forEach((tag, i) => this.firstVersions.set(tag, reading.then((versions) => versions?.at(i))));
    }
    return tags.map((tag) => this.firstVersions.get(tag) ?? Promise.resolve(undefined));
  }
}

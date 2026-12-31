import { InvalidOperation } from '@spinajs/exceptions';
import { BackoffType, PredicateBuilder, ResiliencePipelineBuilder } from '@spinajs/util';
import type { ResiliencePipeline } from '@spinajs/util';
import { EmailVerificationStore } from '../contracts.js';
import type { ListEntry, ListKind } from '../contracts.js';

/**
 * Base of a store that cannot replace a list in one step. Each source has a pointer `P` to a generation of its
 * domains. A write fills a new generation, moves the pointer with a compare-and-set, and starts again when
 * another writer moved it first.
 */
export abstract class GenerationListStore<P> extends EmailVerificationStore {
  protected readonly MaxAttempts = 5;

  /** Repeats a step that answers false because another writer was first. */
  protected readonly Writes = this.retryRace<boolean>(false);

  public async upsertEntries(entries: readonly ListEntry[]): Promise<void> {
    for (const group of Map.groupBy(entries, (e) => `${e.kind}|${e.source}`).values()) {
      const { kind, source } = group[0];
      await this.mutateSource(kind, source, (current) => current.union(new Set(group.map((e) => e.domain))));
    }
  }

  public async removeEntries(kind: ListKind, domains: readonly string[], source: string): Promise<void> {
    await this.mutateSource(kind, source, (current) => current.difference(new Set(domains)));
  }

  public async replaceSource(source: string, kind: ListKind, domains: readonly string[]): Promise<void> {
    await this.mutateSource(kind, source, () => new Set(domains), false);
  }

  protected async mutateSource(kind: ListKind, source: string, change: (current: Set<string>) => Set<string>, readCurrent = true): Promise<void> {
    const done = await this.Writes.execute(async () => {
      const old = await this.pointer(kind, source);
      const current = old && readCurrent ? await this.domainsAt(kind, source, old) : [];
      if (current === null) return false;
      const domains = [...change(new Set(current))];
      if (!(await this.swap(kind, source, old, domains))) return false;
      await this.settle(kind, source, old, domains.length > 0);
      return true;
    });
    if (!done) throw new InvalidOperation(`email domain list ${kind}#${source} kept changing during ${this.MaxAttempts} writes`);
  }

  /** Repeats a step that answers `lost`, never one that throws: a write that failed may have landed. Without jitter, writers that collided collide again. */
  protected retryRace<T>(lost: T): ResiliencePipeline<T> {
    return new ResiliencePipelineBuilder<T>().addRetry({ ShouldHandle: new PredicateBuilder<T>().handleResultValue(lost), MaxRetryAttempts: this.MaxAttempts - 1, Delay: 20, BackoffType: BackoffType.Linear, UseJitter: true }).build();
  }

  protected abstract pointer(kind: ListKind, source: string): Promise<P | undefined>;

  /** The domains `pointer` names; null when a writer replaced that generation during the read. */
  protected abstract domainsAt(kind: ListKind, source: string, pointer: P): Promise<string[] | null>;

  /**
   * Fills a new generation with `domains` and moves the pointer from `old` to it. False, with the new generation
   * dropped, when another writer moved the pointer first. After an error with an unknown outcome it throws and
   * keeps the new generation: the pointer may name it.
   */
  protected abstract swap(kind: ListKind, source: string, old: P | undefined, domains: string[]): Promise<boolean>;

  /** Follows a won swap: writes the new list version, then drops the generation of `old`. `live` is false for an emptied source. */
  protected abstract settle(kind: ListKind, source: string, old: P | undefined, live: boolean): Promise<void>;
}

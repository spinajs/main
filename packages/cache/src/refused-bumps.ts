import type { TagBump } from './contracts.js';

/** At most this many tags are kept per store; past it the store waits out maxTtl instead. */
export const REFUSED_BUMPS_CAP = 10_000;

/** The bumps a store refused, one per tag; the store is not used until they were sent. */
export class RefusedBumps {
  private readonly kept = new Map<string, TagBump>();
  private droppedAt: number | undefined;

  constructor(
    private readonly maxTtlMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  public get pending(): boolean {
    return this.kept.size > 0 || this.droppedAt !== undefined;
  }

  /** Nothing is left to send, but entries built before a dropped bump may still be there. */
  public get waiting(): boolean {
    return this.kept.size === 0 && this.droppedAt !== undefined && this.now() - this.droppedAt < this.maxTtlMs;
  }

  public keep(bumps: readonly TagBump[]): void {
    for (const bump of bumps) {
      if (this.kept.size < REFUSED_BUMPS_CAP || this.kept.has(bump.tag)) this.kept.set(bump.tag, bump);
      else this.droppedAt = this.now();
    }
  }

  /** Sends what is kept; true when the store may be used again. Rejects, keeping everything, when the store refuses. */
  public async replay(send: (bumps: readonly TagBump[]) => Promise<void>): Promise<boolean> {
    if (this.kept.size > 0) {
      const sending = [...this.kept.values()];
      await send(sending);
      // A later bump of the same tag, kept while this one was on its way, waits for the next send.
      for (const sent of sending) if (this.kept.get(sent.tag) === sent) this.kept.delete(sent.tag);
    }
    // A dropped bump is not known by tag; every entry built on versions read before it is gone maxTtl later.
    if (this.droppedAt !== undefined && this.now() - this.droppedAt >= this.maxTtlMs) this.droppedAt = undefined;
    return !this.pending;
  }
}

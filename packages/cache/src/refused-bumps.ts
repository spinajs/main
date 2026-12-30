/** At most this many tags are kept per store; past it the store waits out maxTtl instead. */
export const REFUSED_BUMPS_CAP = 10_000;

/** The tags whose bump a store refused; the store is not used until they were sent. */
export class RefusedBumps {
  /** Each tag with the number of the keep() that brought it last. */
  private readonly kept = new Map<string, number>();
  private turn = 0;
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

  public keep(tags: readonly string[]): void {
    this.turn += 1;
    for (const tag of tags) {
      if (this.kept.size < REFUSED_BUMPS_CAP || this.kept.has(tag)) this.kept.set(tag, this.turn);
      else this.droppedAt = this.now();
    }
  }

  /** Sends what is kept; true when the store may be used again. Rejects, keeping everything, when the store refuses. */
  public async replay(send: (tags: readonly string[]) => Promise<void>): Promise<boolean> {
    if (this.kept.size > 0) {
      const sending = [...this.kept];
      await send(sending.map(([tag]) => tag));
      // A later bump of the same tag, kept while this one was on its way, waits for the next send.
      for (const [tag, turn] of sending) if (this.kept.get(tag) === turn) this.kept.delete(tag);
    }
    // A dropped bump is not known by tag; every entry built on versions read before it is gone maxTtl later.
    if (this.droppedAt !== undefined && this.now() - this.droppedAt >= this.maxTtlMs) this.droppedAt = undefined;
    return !this.pending;
  }
}

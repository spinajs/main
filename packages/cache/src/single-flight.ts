interface Flight<V> {
  readonly reading: string;
  readonly done: Promise<V>;
}

/**
 * The newest running computation of each key; a caller joins only one that began from the same reading. singleFlight() of
 * the util package cannot tell an older computation that a newer one of its key took its place, and only the newest may store.
 */
export class SingleFlight<V> {
  private readonly flights = new Map<string, Flight<V>>();

  /** The running computation of `key`, when it began from `reading`. */
  public running(key: string, reading: string): Promise<V> | undefined {
    const flight = this.flights.get(key);
    return flight?.reading === reading ? flight.done : undefined;
  }

  /** The computation of `key` is no longer the newest: nobody joins it, and it does not store. */
  public forget(key: string): void {
    this.flights.delete(key);
  }

  /** Runs `compute` in place of an older computation of `key`. `newest()`, for use once something was awaited, turns false when a later one took its place or it was forgotten. */
  public start<T extends V>(key: string, reading: string, compute: (newest: () => boolean) => Promise<T>): Promise<T> {
    const newest = (): boolean => this.flights.get(key)?.done === done;
    const done: Promise<T> = compute(newest);
    this.flights.set(key, { reading, done });
    const settled = (): void => {
      if (newest()) this.flights.delete(key);
    };
    void done.then(settled, settled);
    return done;
  }
}

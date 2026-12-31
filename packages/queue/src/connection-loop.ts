import { UnexpectedServerError } from '@spinajs/exceptions';
import { withTimeout } from '@spinajs/util';

/**
 * Whether one broker connection is up, who waits for it, and the one redial that runs after a drop.
 * A transport holds one for its whole life and reports to it; how to dial, and how long to wait between two attempts, stays with the transport.
 */
export class ConnectionLoop {
  private readonly lifetime = new AbortController();

  private live = false;

  private ready = this.newReady();

  constructor(private readonly name: string) {}

  public get IsUp(): boolean {
    return this.live;
  }

  /** Aborted by {@link end}, with its reason. */
  public get Signal(): AbortSignal {
    return this.lifetime.signal;
  }

  /** Connected, for the first time or again. */
  public up(): void {
    if (this.Signal.aborted) return;
    this.live = true;
    this.ready.resolve();
    // whoever waited was refused already when nothing redialled; the ones who ask from now on are not
    this.ready = this.newReady();
    this.ready.resolve();
  }

  /**
   * The connection dropped. Ignored unless it was up, so two close events start one redial.
   *
   * @param redial - dials until the connection is up, and calls {@link up} then; left out when reconnect is off
   */
  public lost(redial?: (signal: AbortSignal) => Promise<void>): void {
    if (!this.live) return;
    this.live = false;

    const ready = this.newReady();
    this.ready = ready;
    const stayDown = (cause?: unknown): void => ready.reject(new UnexpectedServerError(`Queue connection ${this.name} is down and does not reconnect`, cause));
    if (redial) redial(this.Signal).catch(stayDown);
    else stayDown();
  }

  /**
   * Resolves once the connection is up, at once when it is. Rejects when nothing brings it back, or after {@link end}.
   *
   * @param timeoutMs - the longest wait; 0 or nothing waits without a limit
   */
  public whenReady(timeoutMs?: number): Promise<void> {
    const { promise } = this.ready;
    return timeoutMs ? withTimeout(promise, timeoutMs, () => new UnexpectedServerError(`Timeout waiting for queue connection ${this.name} to become ready`)) : promise;
  }

  /** Stops the redial and rejects everybody who waits or will ask. */
  public end(reason: Error): void {
    this.live = false;
    this.lifetime.abort(reason);
    this.ready.reject(reason);
    this.ready = this.newReady();
    this.ready.reject(reason);
  }

  private newReady(): PromiseWithResolvers<void> {
    const ready = Promise.withResolvers<void>();
    // a rejection nobody waits for is no unhandled one
    ready.promise.catch(() => undefined);
    return ready;
  }
}

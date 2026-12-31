import { AsyncService, Injectable, Singleton } from '@spinajs/di';

/** What travels between processes. A receiver ignores fields it does not know, so a later version may add some. */
export interface BusEnvelope {
  /** The id of the MessageBus that sent it. A bus drops its own when the transport hands them back. */
  readonly origin: string;
  readonly tags: readonly string[];
}

/** One connection of a transport. A message sent on it belongs to the transaction that is open there. */
export interface BusChannel {
  send(message: BusEnvelope): Promise<void>;

  /** Runs `work` after the commit, never after a rollback; at once without a transaction. */
  afterCommit(work: () => Promise<void>): Promise<void>;
}

/** Carries messages to the other processes. The bus owns the retry, the echo and the end; a transport only sends and listens. */
export abstract class MessageTransport extends AsyncService {
  abstract send(message: BusEnvelope): Promise<void>;

  /**
   * Resolves once messages arrive, with the function that stops listening. Rejects when it cannot listen: the bus tries
   * again. `gap` reports that messages may have been lost since, for example after a reconnect.
   */
  abstract listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void>;

  /** Runs `work` after the commit when send() joins a transaction in scope; without one it does nothing. */
  public afterCommit(_work: () => Promise<void>): Promise<void> {
    return Promise.resolve();
  }
}

/** One process: nothing leaves it. */
@Singleton()
@Injectable(MessageTransport)
export class InProcessTransport extends MessageTransport {
  public send(): Promise<void> {
    return Promise.resolve();
  }

  public listen(): Promise<() => void> {
    return Promise.resolve(() => undefined);
  }
}

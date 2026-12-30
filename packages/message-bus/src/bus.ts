import { AsyncResource } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { Config } from '@spinajs/configuration';
import { AsyncService, Autoinject, Container, Injectable, Singleton, SyncService } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidOperation, InvalidOption } from '@spinajs/exceptions';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { ListenerSet, onceAsync } from '@spinajs/util';
import { InProcessTransport, MessageTransport } from './transport.js';
import type { BusChannel } from './transport.js';

export interface BusMessage {
  readonly tags: readonly string[];
  /** Who published it in this process, as given to publish(); undefined for a message of another process. */
  readonly from?: object;
}

export interface PublishOptions {
  readonly from?: object;
}

/** A service that must hear the first message, also in a process that never uses it otherwise. Register it with `@Injectable(BusMember)`. */
export abstract class BusMember extends AsyncService {}

// Made at module load, outside every request and transaction: what the first publish starts must not keep its context.
const DETACHED = new AsyncResource('message-bus');

/** Tells every process of one application that something changed. A change is a list of tags, such as `authn:token:42`. */
@Singleton()
@Injectable()
export class MessageBus extends SyncService {
  @Autoinject(Container)
  protected Container: IContainer;

  @Logger('message-bus')
  protected Log: Log;

  @Config('messageBus.transport')
  protected Transport: string | undefined;

  protected retryMs = 5000;

  /** Resolved at the first use and not injected, or the bus itself would resolve to a promise. */
  public readonly transport: () => Promise<MessageTransport> = onceAsync(() =>
    DETACHED.runInAsyncScope(async () => this.Container.resolveNamed(MessageTransport, this.transportName())),
  );

  private readonly id = randomBytes(8).toString('hex');
  private readonly members = onceAsync(async () => DETACHED.runInAsyncScope(() => this.Container.resolve(Array.chainOf(BusMember))));
  private readonly listeners = new ListenerSet<BusMessage>((error) => this.logError(error, 'a listener failed'));
  private readonly gapFailed = (error: unknown): void => this.logError(error, 'a gap listener failed');
  private readonly gaps = new ListenerSet<void>(this.gapFailed);
  private connection: Promise<void> | undefined;
  private leave: (() => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  private disposed = false;

  /** Refuses a wrong setting here: found at the first use, a service that listens would only log it, and miss every message. */
  public override resolve(): void {
    this.transportName();
    super.resolve();
  }

  public get Disposed(): boolean {
    return this.disposed;
  }

  /**
   * Resolves once the listeners of this process handled the tags and the transport took them. Inside a transaction of the
   * transport the listeners hear them now and again after its commit: now, because the change may be committed already on
   * another connection. Rejects when the transport refuses, and after dispose.
   */
  public async publish(tags: readonly string[], options: PublishOptions = {}): Promise<void> {
    if (this.disposed) throw new InvalidOperation('the message bus is disposed');
    const message: BusMessage = { tags, from: options.from };
    // Not awaited before the send: a listener that hangs must not keep the message from the other processes.
    const delivered = this.deliver(message);
    try {
      const transport = await this.transport();
      await transport.afterCommit(() => this.deliver(message));
      await transport.send({ origin: this.id, tags });
    } catch (error) {
      Perf.count('messageBus.publishFailed', 1);
      throw error;
    } finally {
      await delivered;
    }
  }

  /**
   * Sends on the connection that made the change; the listeners of this process hear it once, after its commit. Works
   * after dispose too: the message belongs to the transaction of the change, which may still commit during a shutdown.
   */
  public async publishThrough(channel: BusChannel, tags: readonly string[]): Promise<void> {
    try {
      await channel.send({ origin: this.id, tags });
    } catch (error) {
      Perf.count('messageBus.publishFailed', 1);
      throw error;
    } finally {
      await channel.afterCommit(() => this.deliver({ tags }));
    }
  }

  /** `onGap` runs when this listener may have missed messages, also once as soon as it is sure to hear them. */
  public subscribe(listener: (message: BusMessage) => unknown, onGap: () => void): () => void {
    if (this.disposed) return () => undefined;
    const remove = [this.listeners.add(listener), this.gaps.add(onGap)];
    if (this.leave === undefined) this.connect();
    else void (async () => onGap())().catch(this.gapFailed);
    return () => remove.forEach((off) => off());
  }

  public override async dispose(): Promise<void> {
    this.disposed = true;
    clearTimeout(this.timer);
    try {
      this.leave?.();
    } catch (error) {
      this.logError(error, 'the transport failed when the bus left it');
    }
    await super.dispose();
  }

  /** The one named by `messageBus.transport`; unset, the only one that leaves the process, else the one that stays in it. */
  private transportName(): string {
    const registered = this.Container.getRegisteredNames(MessageTransport);
    const remote = registered.filter((name) => name !== InProcessTransport.name);
    const listed = registered.join(', ');
    if (!this.Transport && remote.length > 1) throw new InvalidOption(`messageBus.transport is not set and several transports are registered (${listed}); name one`);
    const name = this.Transport || (remote[0] ?? InProcessTransport.name);
    if (!registered.includes(name)) throw new InvalidOption(`messageBus.transport names '${name}', which is not registered (registered: ${listed}); import its module in the entry file, and in system.cli.imports for the spinajs bin`);
    return name;
  }

  private connect(): void {
    // The catch is inside, or the retry would run in the context of the first subscriber.
    this.connection ??= DETACHED.runInAsyncScope(() =>
      this.listen().catch((error: unknown) => {
        if (this.disposed) return;
        this.timer = setTimeout(() => {
          this.connection = undefined;
          this.connect();
        }, this.retryMs);
        this.timer.unref();
        this.logError(error, 'cannot listen to the other processes, trying again');
      }),
    );
  }

  private async listen(): Promise<void> {
    const transport = await this.transport();
    if (this.disposed) return;
    const leave = await transport.listen(
      ({ origin, tags }) => {
        if (origin !== this.id) this.listeners.emit({ tags });
      },
      () => this.gaps.emit(),
    );
    if (this.disposed) return leave();
    this.leave = leave;
    this.gaps.emit();
  }

  private async deliver(message: BusMessage): Promise<void> {
    await this.members().catch((error: unknown) => this.logError(error, 'a member did not start and does not hear this message'));
    await this.listeners.emitAndWait(message);
  }

  private logError(error: unknown, text: string): void {
    try {
      this.Log.error({ error }, `message bus: ${text}`);
    } catch {
      // A log target is built at its first line, so a log call can throw: that must not keep a message from a listener.
    }
  }
}

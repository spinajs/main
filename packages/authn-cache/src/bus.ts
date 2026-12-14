import { Autoinject, Container, DI, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
// Registers InProcessCredentialChangeBus before the class below, so this bus is the last registration and the one resolved.
import '@spinajs/authn/bus';
import { CredentialChangeBus } from '@spinajs/authn/contracts';
import type { CredentialChange } from '@spinajs/authn/contracts';
import { CACHE_METRICS, CacheService, stampBumps } from '@spinajs/cache';
import type { TagBus, TagBump } from '@spinajs/cache';
import { Log, Logger, Perf } from '@spinajs/log-common';

import { credentialBusTags, readCredentialBusTag } from './tags.js';

/** The part of the cache the bus uses: its tag bus, and the apply of bumps to this process's stores. CacheService is one. */
export interface TagTransport {
  readonly bus: TagBus;
  apply(bumps: readonly TagBump[]): Promise<void>;
}

/** Stamps of published bumps whose echo has not come back; past this count the oldest is forgotten. */
export const MAX_REMEMBERED_STAMPS = 10_000;

/**
 * A CredentialChangeBus on the cache tag bus (CacheService.bus): the credential caches of every process that tag bus
 * reaches evict a revoked token or key, or a changed identity. Importing `@spinajs/authn-cache` selects it. Listeners of
 * this process hear a change at once; the copy that comes back from the tag bus is recognised by its stamp and skipped.
 */
@Singleton()
@Injectable(CredentialChangeBus)
export class TagBusCredentialChangeBus extends CredentialChangeBus {
  @Logger('authn-cache')
  protected Log: Log;

  /** The container that resolved the bus; undefined when it was built with new. */
  @Autoinject(Container)
  protected Container: IContainer | undefined;

  protected retryMs = 5000;

  private readonly listeners = new Set<(change: CredentialChange) => void>();
  private readonly sent = new Set<string>();
  private connection?: Promise<TagTransport>;
  private unsubscribe?: () => void;
  private stopGaps?: () => void;
  private watching = false;
  private disposed = false;
  private timer?: NodeJS.Timeout;

  public async publish(change: CredentialChange): Promise<void> {
    this.deliver(change);
    const tags = credentialBusTags(change);
    // { kind: 'all' } has no tag: it empties the caches of this process only.
    if (tags.length === 0) return;
    const bumps = stampBumps(tags);
    for (const bump of bumps) this.remember(bump.version);
    try {
      // After dispose a connection would join the tag bus again with nothing left to end it.
      if (this.disposed) throw new Error('the credential change bus is disposed');
      const transport = await this.connect();
      // Applied here first, so this process's stores drop the tags even when the tag bus refuses the bumps.
      await transport.apply(bumps).catch((err: unknown) => this.report(err, 'Bumping a credential change in the cache stores of this process failed'));
      await transport.bus.publish(bumps);
    } catch (err) {
      Perf.count(CACHE_METRICS.error, 1, { op: 'publish' });
      this.report(err, 'Publishing a credential change on the cache tag bus failed; other processes evict it when their cache TTL ends');
    }
  }

  public subscribe(listener: (change: CredentialChange) => void): () => void {
    // Wrapped, so the same function subscribed twice holds two subscriptions.
    const entry = (change: CredentialChange) => listener(change);
    this.listeners.add(entry);
    this.listen();
    return () => {
      this.listeners.delete(entry);
    };
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.listeners.clear();
    const connected = this.connection;
    this.connection = undefined;
    if (connected) await connected.catch(() => undefined);
    const unsubscribe = this.unsubscribe;
    const stopGaps = this.stopGaps;
    this.unsubscribe = undefined;
    this.stopGaps = undefined;
    try {
      stopGaps?.();
      unsubscribe?.();
    } catch (err) {
      // On di.dispose the tag bus may already be disposed; nobody awaits that dispose() to handle a rejection.
      this.report(err, 'Leaving the cache tag bus failed');
    }
  }

  /** Resolved per attempt, not injected: a cache that cannot start yet must not fail the bus, which retries. */
  protected async transport(): Promise<TagTransport> {
    // The container that built the bus: an application in a child container has its own CacheService and tag bus.
    // Awaited: once the service is resolved, the container hands back the instance itself, not a promise.
    const service: CacheService = await (this.Container ?? DI.RootContainer).resolve(CacheService);
    return service;
  }

  /** The transport, subscribed to once; a failed attempt is made again by the next call. */
  protected connect(): Promise<TagTransport> {
    if (this.connection === undefined) {
      // Here and not in subscribe: a bus that only publishes joins the tag bus too.
      this.watchDispose();
      const connecting = this.transport().then((transport) => {
        if (this.unsubscribe === undefined) {
          this.unsubscribe = transport.bus.subscribe((bumps) => this.receive(bumps));
          // In the same step as subscribe: a pub/sub bus may report a gap right after it.
          this.stopGaps ??= transport.bus.onGap(() => this.deliver({ kind: 'all' }));
          // The credential caches may have stored a check before this subscription was live, and a change made
          // elsewhere meanwhile was not heard: at start, and after a failed start.
          if (this.listeners.size > 0) this.deliver({ kind: 'all' });
        }
        return transport;
      });
      this.connection = connecting;
      connecting.catch(() => {
        if (this.connection === connecting) this.connection = undefined;
      });
    }
    return this.connection;
  }

  /** Never throws: a failure here must not reach the revocation that published. */
  protected report(error: unknown, message: string): void {
    try {
      this.Log.error({ error }, message);
    } catch {
      // Built with new, outside a container with a logger.
    }
  }

  /** The caches subscribe once, when they are built: a cache that cannot start yet must not leave this process deaf. */
  private listen(): void {
    if (this.disposed) return;
    this.connect().catch((err: unknown) => {
      this.report(err, 'Cannot listen on the cache tag bus, retrying; once it listens, this process drops every cached credential check');
      if (this.disposed || this.timer) return;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        if (!this.disposed) this.listen();
      }, this.retryMs);
      this.timer.unref?.();
    });
  }

  /** Container.dispose() disposes Services only; this bus is a plain singleton and would keep its tag bus subscription. */
  private watchDispose(): void {
    if (this.watching || this.Container === undefined) return;
    this.watching = true;
    this.Container.once('di.dispose', () => void this.dispose());
  }

  private receive(bumps: readonly TagBump[]): void {
    const seen = new Set<string>();
    for (const bump of bumps) {
      if (this.sent.delete(bump.version) || seen.has(bump.tag)) continue;
      seen.add(bump.tag);
      const change = readCredentialBusTag(bump.tag);
      if (change !== undefined) this.deliver(change);
    }
  }

  private deliver(change: CredentialChange): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(change);
      } catch (err) {
        this.report(err, `A credential change listener failed on a ${change.kind} change`);
      }
    }
  }

  private remember(stamp: string): void {
    this.sent.add(stamp);
    if (this.sent.size <= MAX_REMEMBERED_STAMPS) return;
    const oldest = this.sent.values().next();
    if (oldest.done !== true) this.sent.delete(oldest.value);
  }
}

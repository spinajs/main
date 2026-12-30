import type { IContainer } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { MessageTransport } from '@spinajs/message-bus';
import type { BusEnvelope } from '@spinajs/message-bus';
import { ListenerSet } from '@spinajs/util';
import { CacheStore, MemoryCacheStore } from '../../src/index.js';
import type { CacheEntry, CacheStoreRead, TagBump } from '../../src/index.js';

/** The network between the test processes: every WireTransport sends here; while held, a message waits for deliver(). */
class Wire {
  public sent: BusEnvelope[] = [];
  public dropping = false;
  public receivers = new ListenerSet<BusEnvelope>(() => undefined);
  public gap = (): void => undefined;
  private held: BusEnvelope[] | undefined;

  public reset(): void { Object.assign(this, { sent: [], dropping: false, held: undefined, receivers: new ListenerSet<BusEnvelope>(() => undefined) }); }

  public hold(): void { this.held = []; }

  public deliver(): void {
    const held = this.held ?? [];
    this.held = undefined;
    for (const message of held) this.receivers.emit(message);
  }

  public send(message: BusEnvelope): void {
    this.sent.push(message);
    if (this.dropping) return;
    if (this.held) this.held.push(message);
    else this.receivers.emit(message);
  }
}

export const wire = new Wire();

export class WireTransport extends MessageTransport {
  public async send(message: BusEnvelope): Promise<void> { wire.send(message); }
  public async listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void> {
    wire.gap = gap;
    return wire.receivers.add(receive);
  }
}

/** The tier every process reaches (Redis in production): `down` rejects every call, `refusing` rejects bumps only, a bump waits for `gate`. */
export class SharedTier extends CacheStore {
  public static store = new MemoryCacheStore();
  public static down = false;
  public static refusing = false;
  public static gate = Promise.resolve();

  public static reset(): void {
    Object.assign(SharedTier, { store: new MemoryCacheStore(), down: false, refusing: false, gate: Promise.resolve() });
  }

  private static reach(refused = false): MemoryCacheStore {
    if (SharedTier.down || refused) throw new Error('shared tier down');
    return SharedTier.store;
  }

  public async get(key: string): Promise<CacheStoreRead | undefined> { return SharedTier.reach().get(key); }
  public async set(key: string, entry: CacheEntry): Promise<void> { await SharedTier.reach().set(key, entry); }
  public async delete(key: string): Promise<void> { await SharedTier.reach().delete(key); }
  public async versions(tags: readonly string[]): Promise<readonly string[]> { return SharedTier.reach().versions(tags); }
  public async bump(bumps: readonly TagBump[]): Promise<void> { await SharedTier.gate.then(() => SharedTier.reach(SharedTier.refusing).bump(bumps)); }
}

/** A process of its own: a child container with its own CacheService, on the wire and the shared tier. */
export async function startProcess(caches: Record<string, Record<string, unknown>>, register?: (container: IContainer) => void, bootstrap = true): Promise<TestApp> {
  return createTestApp({
    scope: 'child',
    bootstrap,
    config: { cache: { ttlJitter: 0, maxTtl: '10m', caches } },
    register: (container) => {
      container.register(WireTransport).as(MessageTransport);
      container.register(SharedTier).as(CacheStore);
      register?.(container);
    },
  });
}

// The stores here are in memory, so every promise chain a call starts has run once the macrotask queue is reached.
export const drain = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

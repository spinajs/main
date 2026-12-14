import { CacheService } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { TransactionalTagBus } from './transactional-tag-bus.js';

const LIMIT = 50_000;

/** When this process last saw each tag bumped, for the replica guard. */
export class RecentBumps {
  private readonly at = new Map<string, number>();

  private service: CacheService | undefined;

  private unsubscribe: (() => void) | undefined;

  /** Records every bump the service's bus delivers to this process; another service (a new app) starts afresh. */
  public watch(service: CacheService): void {
    if (this.service === service) return;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.at.clear();
    this.service = service;
    // A TransactionalTagBus records what it delivers itself; a subscription here would keep its tail running.
    if (service.bus instanceof TransactionalTagBus) return;
    this.unsubscribe = service.bus.subscribe((bumps) => this.record(bumps));
  }

  public record(bumps: readonly TagBump[]): void {
    const now = Date.now();
    for (const bump of bumps) {
      this.at.delete(bump.tag);
      this.at.set(bump.tag, now);
    }
    // Re-inserted on every bump, so the first keys are the oldest.
    for (const tag of this.at.keys()) {
      if (this.at.size <= LIMIT) break;
      this.at.delete(tag);
    }
  }

  public within(tags: readonly string[], windowMs: number): boolean {
    if (windowMs <= 0) return false;
    const since = Date.now() - windowMs;
    return tags.some((tag) => (this.at.get(tag) ?? Number.NEGATIVE_INFINITY) >= since);
  }
}

export const recentBumps = new RecentBumps();

// Armed as the service starts (after its resolve(), so its bus is set), before any bump reaches this process. The
// watch() of a write or a cached read stays for a service resolved in a child container, whose events stop there.
DI.on('di.resolved.CacheService', (_container: unknown, service: unknown) => {
  if (service instanceof CacheService) recentBumps.watch(service);
});

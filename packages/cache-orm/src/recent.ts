import { CacheService } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { Autoinject, DI, Injectable, Singleton, SyncService } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

const LIMIT = 50_000;

/** When this process last saw each tag bumped, by any process, for the replica guard. */
@Singleton()
@Injectable()
export class RecentBumps extends SyncService {
  @Autoinject(CacheService)
  protected Cache: CacheService;

  private readonly at = new Map<string, number>();

  private unsubscribe: (() => void) | undefined;

  public resolve(): void {
    super.resolve();
    this.unsubscribe = this.Cache.bus.subscribe((bumps) => this.record(bumps));
  }

  public async dispose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    await super.dispose();
  }

  public within(tags: readonly string[], windowMs: number): boolean {
    if (windowMs <= 0) return false;
    const since = Date.now() - windowMs;
    return tags.some((tag) => (this.at.get(tag) ?? Number.NEGATIVE_INFINITY) >= since);
  }

  protected record(bumps: readonly TagBump[]): void {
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
}

// It has to listen before the first bump arrives, so it starts with the cache service and not at its first use.
DI.on('di.resolved.CacheService', (container: IContainer) => container.resolve(RecentBumps));

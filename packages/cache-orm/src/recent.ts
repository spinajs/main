import { CacheService } from '@spinajs/cache';
import { Autoinject, DI, Injectable, Singleton, SyncService } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { MessageBus } from '@spinajs/message-bus';

const LIMIT = 50_000;

/** When this process last saw each tag bumped, by any process, for the replica guard. */
@Singleton()
@Injectable()
export class RecentBumps extends SyncService {
  @Autoinject(CacheService)
  protected Cache: CacheService;

  @Autoinject(MessageBus)
  protected Bus: MessageBus;

  private readonly at = new Map<string, number>();

  private leave: (() => void)[] = [];

  public resolve(): void {
    super.resolve();
    this.leave = [
      this.Cache.bus.subscribe((bumps) => this.record(bumps.map((bump) => bump.tag))),
      this.Bus.subscribe(({ tags }) => this.record(tags), () => undefined),
    ];
  }

  public async dispose(): Promise<void> {
    this.leave.forEach((off) => off());
    await super.dispose();
  }

  public within(tags: readonly string[], windowMs: number): boolean {
    if (windowMs <= 0) return false;
    const since = Date.now() - windowMs;
    return tags.some((tag) => (this.at.get(tag) ?? Number.NEGATIVE_INFINITY) >= since);
  }

  protected record(tags: readonly string[]): void {
    const now = Date.now();
    for (const tag of tags) {
      this.at.delete(tag);
      this.at.set(tag, now);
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

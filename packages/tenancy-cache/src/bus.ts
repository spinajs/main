import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { MessageBus } from '@spinajs/message-bus';
import { InProcessTenantChangeBus, TenantChangeBus, isTenantId } from '@spinajs/tenancy';
import type { TenantChange } from '@spinajs/tenancy';
import { settleWithin } from '@spinajs/util';

const TAG_PREFIX = 'tenancy:registry:';

// Never a tenant id: ids are a-z, 0-9, '_' and '-'.
const EVERY_TENANT = '*';

/** The tag a change of `tenant` sends, or of every tenant without one: a cache entry that carries it is dropped by that change. */
export function tenantChangeTag(tenant?: string): string {
  return TAG_PREFIX + (tenant ?? EVERY_TENANT);
}

function changeOf(tag: string): TenantChange | undefined {
  if (!tag.startsWith(TAG_PREFIX)) return undefined;
  const rest = tag.slice(TAG_PREFIX.length);
  if (rest === EVERY_TENANT) return {};
  return isTenantId(rest) ? { tenant: rest } : undefined;
}

/**
 * Carries tenant changes over the message bus, so the registry cache of every process forgets a changed tenant.
 * Listeners of this process may hear one change several times, also again once a transaction that announced it is
 * committed. When this process may have missed a change, they are told that every tenant changed.
 */
@Singleton()
@Injectable(TenantChangeBus)
export class MessageBusTenantChangeBus extends InProcessTenantChangeBus {
  @Autoinject(MessageBus)
  protected Bus: MessageBus;

  /** The longest wait of one publish: a cache that hangs must not hold a request. */
  protected waitMs = 5000;

  private leave?: () => void;

  /** Does not wait until the bus listens: its first gap makes up for what was missed until then. */
  public override async resolve(): Promise<void> {
    this.leave = this.Bus.subscribe(
      ({ tags }) => this.receive(tags),
      () => this.deliver({}),
    );
    await super.resolve();
  }

  public override async dispose(): Promise<void> {
    this.leave?.();
    await super.dispose();
  }

  /** A message that is refused or not answered does not fail the change: it is stored already. */
  public override async publish(change: TenantChange): Promise<void> {
    // At once: the message bus may first have to start its members.
    await super.publish(change);
    const sent = await settleWithin(this.Bus.publish([tenantChangeTag(change.tenant)]), this.waitMs);
    if (sent.status === 'fulfilled') return;
    const error = sent.status === 'rejected' ? sent.reason : new Error(`the message bus did not answer within ${this.waitMs} ms`);
    this.Log.error({ error }, 'tenancy-cache: a tenant change may not have reached the other processes; they see it after tenancy.registryCacheMs');
  }

  private receive(tags: readonly string[]): void {
    for (const tag of new Set(tags)) {
      const change = changeOf(tag);
      if (change !== undefined) this.deliver(change);
    }
  }
}

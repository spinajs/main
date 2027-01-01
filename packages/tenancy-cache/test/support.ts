import { MemoryTenantRegistry, TenantRegistry } from '@spinajs/tenancy';
import type { TenantRecord, TenantState } from '@spinajs/tenancy';

/** A cacheable registry of acme and globex that counts the lookups reaching it. */
export class CountingTenantRegistry extends TenantRegistry {
  public static calls = 0;

  private readonly memory = new MemoryTenantRegistry();

  constructor() {
    super();
    this.memory.add({ id: 'acme' });
    this.memory.add({ id: 'globex' });
  }

  public async get(id: string): Promise<TenantRecord | undefined> {
    CountingTenantRegistry.calls += 1;
    return this.memory.get(id);
  }

  public async find(by: { slug?: string; domain?: string }): Promise<TenantRecord | undefined> {
    CountingTenantRegistry.calls += 1;
    return this.memory.find(by);
  }

  public list(filter?: { states?: TenantState[] }): AsyncIterable<TenantRecord> {
    return this.memory.list(filter);
  }
}

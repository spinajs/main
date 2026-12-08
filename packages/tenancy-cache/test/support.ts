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

const restores: Array<() => void> = [];

/** Records the arguments of every call of `target[name]`; the package has no sinon. Undone by restoreCalls(). */
export function recordCalls<T extends object>(target: T, name: keyof T & string): unknown[][] {
  const slots = target as Record<string, unknown>;
  const original = slots[name] as (...args: unknown[]) => unknown;
  const own = Object.hasOwn(target, name);
  const calls: unknown[][] = [];
  slots[name] = function recorded(this: unknown, ...args: unknown[]): unknown {
    calls.push(args);
    return original.apply(this, args);
  };
  restores.push(() => {
    if (own) slots[name] = original;
    else delete slots[name];
  });
  return calls;
}

export function restoreCalls(): void {
  for (const restore of restores.splice(0).reverse()) restore();
}

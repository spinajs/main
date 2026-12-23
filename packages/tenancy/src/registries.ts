import { Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';
import { TenantRegistry } from './contracts.js';
import type { TenantRecord, TenantRef, TenantState } from './contracts.js';
import './schema.js';
import { tenantRef } from './scope.js';

/** A complete, frozen record: the slug and the name default to the id, the state to 'active'; domains are lower-cased. */
export function tenantRecord(input: Partial<TenantRecord> & TenantRef): TenantRecord {
  const { id } = tenantRef(input);
  const record: TenantRecord = {
    id,
    slug: input.slug ?? id,
    name: input.name ?? id,
    state: input.state ?? 'active',
    domains: Object.freeze((input.domains ?? []).map((domain) => domain.toLowerCase())),
    ...(input.placement ? { placement: Object.freeze({ ...input.placement }) } : {}),
    settings: Object.freeze({ ...(input.settings ?? {}) }),
  };
  return Object.freeze(record);
}

function matches(record: TenantRecord, by: { slug?: string; domain?: string }): boolean {
  if (by.slug === undefined && by.domain === undefined) return false;
  if (by.slug !== undefined && record.slug !== by.slug) return false;
  return by.domain === undefined || record.domains.includes(by.domain.toLowerCase());
}

function iterate<T>(items: readonly T[]): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]: (): AsyncIterator<T> => {
      let index = 0;
      return {
        next: (): Promise<IteratorResult<T>> => {
          const result: IteratorResult<T> = index < items.length ? { done: false, value: items[index++] } : { done: true, value: undefined };
          return Promise.resolve(result);
        },
      };
    },
  };
}

/** A registry that holds every tenant in memory, so it needs no cache in front of it. */
export abstract class ListedTenantRegistry extends TenantRegistry {
  public override get cacheable(): boolean {
    return false;
  }

  protected abstract records(): readonly TenantRecord[];

  public get(id: string): Promise<TenantRecord | undefined> {
    return Promise.resolve(this.records().find((record) => record.id === id));
  }

  public find(by: { slug?: string; domain?: string }): Promise<TenantRecord | undefined> {
    return Promise.resolve(this.records().find((record) => matches(record, by)));
  }

  public list(filter?: { states?: TenantState[] }): AsyncIterable<TenantRecord> {
    const states = filter?.states;
    return iterate(states ? this.records().filter((record) => states.includes(record.state)) : this.records());
  }
}

type ListedTenant = Partial<TenantRecord> & TenantRef;

function listedTenants(listed: readonly ListedTenant[]): TenantRecord[] {
  const owners = new Map<string, number>();
  return listed.map((entry, index) => {
    const record = tenantRecord(entry);
    const keys = [`id ${JSON.stringify(record.id)}`, `slug ${JSON.stringify(record.slug)}`, ...record.domains.map((domain) => `domains ${JSON.stringify(domain)}`)];
    for (const key of keys) {
      const owner = owners.get(key) ?? index;
      if (owner !== index) throw new InvalidOption(`tenancy.tenants[${index}].${key} is already used by tenancy.tenants[${owner}]`);
      owners.set(key, index);
    }
    return record;
  });
}

/** The tenants listed under `tenancy.tenants`, parsed again whenever the configured list is replaced. */
@Injectable(TenantRegistry)
export class ConfigTenantRegistry extends ListedTenantRegistry {
  @Config('tenancy.tenants')
  protected Listed!: readonly ListedTenant[];

  private parsedFrom: readonly ListedTenant[] | undefined;

  private parsed: readonly TenantRecord[] = [];

  protected records(): readonly TenantRecord[] {
    const listed = this.Listed;
    if (listed !== this.parsedFrom) {
      this.parsed = listedTenants(listed);
      this.parsedFrom = listed;
    }
    return this.parsed;
  }
}

/** Tenants kept in the process: tests and single-process setups. */
@Injectable(TenantRegistry)
export class MemoryTenantRegistry extends ListedTenantRegistry {
  private readonly byId = new Map<string, TenantRecord>();

  protected records(): readonly TenantRecord[] {
    return [...this.byId.values()];
  }

  public add(record: Partial<TenantRecord> & TenantRef): TenantRecord {
    const added = tenantRecord(record);
    this.byId.set(added.id, added);
    return added;
  }

  public set(id: string, patch: Partial<TenantRecord>): TenantRecord {
    const current = this.byId.get(id);
    if (!current) {
      throw new InvalidArgument(`MemoryTenantRegistry has no tenant "${id}"`, 'id');
    }
    return this.add({ ...current, ...patch, id });
  }
}

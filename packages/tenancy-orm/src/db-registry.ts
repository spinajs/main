import { DI, Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import { TenantRegistry, isTenantId } from '@spinajs/tenancy';
import type { TenantRecord, TenantState } from '@spinajs/tenancy';

import { TenantModel } from './models/TenantModel.js';
import { toTenantRecord } from './records.js';

// Lower-case host names only: such a value holds neither the delimiter of a @Set() column nor a wildcard.
const DOMAIN = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

export const isTenantDomain = (value: string): boolean => DOMAIN.test(value);

// The model's query methods exist once the Orm resolved; a `--tenant` CLI hook asks the registry before anything else resolved it.
async function tenants(): Promise<typeof TenantModel> {
  await DI.resolve(Orm);
  return TenantModel;
}

/** The tenant table as the tenant registry: `tenancy.registry: 'DbTenantRegistry'`. */
@Injectable(TenantRegistry)
export class DbTenantRegistry extends TenantRegistry {
  protected pageSize = 200;

  /** A value that is not a tenant id finds nothing: MySQL and MSSQL would match `t1 ` to `t1`. */
  public async get(id: string): Promise<TenantRecord | undefined> {
    if (!isTenantId(id)) return undefined;
    const row = await (await tenants()).where('id', id).first();
    return row ? toTenantRecord(row) : undefined;
  }

  /** By slug when one is given, else by domain; both are compared for equality, never as a pattern. */
  public async find(by: { slug?: string; domain?: string }): Promise<TenantRecord | undefined> {
    // Before the branch: a subclass's byDomain that queries TenantModel itself is covered too.
    const model = await tenants();
    if (by.slug !== undefined) {
      const row = await model.where('slug', by.slug).first();
      return row ? toTenantRecord(row) : undefined;
    }
    return by.domain === undefined ? undefined : this.byDomain(by.domain.trim().toLowerCase());
  }

  public async *list(filter?: { states?: TenantState[] }): AsyncIterable<TenantRecord> {
    const states = filter?.states;
    const model = await tenants();
    let after = '';
    // spinajs-orm-ignore ORM102: deliberate paging, one query per pageSize tenants
    for (;;) {
      const page = model.where('id', '>', after).orderBy('id').take(this.pageSize);
      if (states !== undefined) page.whereIn('state', states);
      const rows = await page;
      for (const row of rows) yield toTenantRecord(row);
      const last = rows.at(-1);
      if (last === undefined || rows.length < this.pageSize) return;
      after = last.id;
    }
  }

  protected async byDomain(domain: string): Promise<TenantRecord | undefined> {
    if (!isTenantDomain(domain)) return undefined;
    const [first, second] = await (await tenants()).query().whereInSet('domains', [domain]).orderBy('id').take(2);
    // The table cannot make a domain unique, so a duplicate is refused here instead of picking a tenant.
    if (second !== undefined) throw new InvalidOperation(`tenancy-orm: domain "${domain}" is listed by tenants "${first.id}" and "${second.id}"; a domain belongs to one tenant`);
    return first === undefined ? undefined : toTenantRecord(first);
  }
}

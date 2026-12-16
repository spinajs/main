import { DI, Injectable } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, ResourceDuplicated } from '@spinajs/exceptions';
import type { TenantRecord } from '@spinajs/tenancy';
import { DateTime } from 'luxon';

import { isTenantDomain } from '../db-registry.js';
import { TENANT_MODEL } from '../models/TenantModel.js';
import { toTenantRecord } from '../records.js';
import { announce, refuseTenantScope } from './announce.js';
import { requireRow } from './record.js';

/** Lower-cased, without duplicates; anything that is not a host name is refused. */
export function normalizeDomains(domains: readonly unknown[]): string[] {
  const out = new Set<string>();
  for (const raw of domains) {
    const domain = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!isTenantDomain(domain)) throw new InvalidArgument(`tenancy-orm: "${String(raw)}" is not a host name a tenant can answer to`, 'domains');
    out.add(domain);
  }
  return [...out];
}

/** The table cannot make a domain unique (it is a list column), so a write checks it here. */
export async function assertDomainsFree(id: string, domains: readonly string[]): Promise<void> {
  // spinajs-orm-ignore ORM102: one lookup per domain of one tenant, a handful
  for (const domain of domains) {
    const [holder] = await DI.resolve(TENANT_MODEL).query().whereInSet('domains', [domain]).where('id', '!=', id).where('state', '!=', 'deleted').take(1);
    if (holder !== undefined) throw new ResourceDuplicated(`tenancy-orm: the domain "${domain}" belongs to tenant "${holder.id}"`);
  }
}

/** Changes the host names of a tenant after it was provisioned. */
@Injectable()
export class TenantDomainService {
  public async set(id: string, domains: readonly string[]): Promise<TenantRecord> {
    refuseTenantScope('setting domains');
    const list = normalizeDomains(domains);
    const row = await requireRow(id);
    if (row.state === 'deleting' || row.state === 'deleted') throw new InvalidOperation(`tenancy-orm: tenant "${id}" is ${row.state}; its domains are not changed any more`);
    await assertDomainsFree(id, list);
    row.domains = list;
    row.updated_at = DateTime.utc();
    await row.update();
    await announce(id);
    return toTenantRecord(row);
  }
}
